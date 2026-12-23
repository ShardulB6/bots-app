import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type McpServer,
  type NewSessionRequest,
  type SessionConfigOption,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import type { TurnServers } from "../../shared/market.ts";
import type { ProviderInfo, ProviderStatus } from "../../shared/chat.ts";
import {
  terminate,
  SessionUnavailable,
  type Provider,
  type ProviderEvent,
  type TurnRequest,
} from "./provider.ts";

function mcpServers(turn: TurnRequest, http?: boolean): McpServer[] {
  const pairs = (record: Record<string, string>) =>
    Object.entries(record).map(([name, value]) => ({ name, value }));
  const servers: TurnServers = {
    bots: { type: "http", url: turn.mcpUrl, headers: {} },
    ...turn.mcpServers,
  };
  return Object.entries(servers).map(([name, t]): McpServer => {
    if (t.type === "stdio") return { name, command: t.command, args: t.args, env: pairs(t.env) };
    if (http) return { type: "http", name, url: t.url, headers: pairs(t.headers) };
    return {
      name,
      command: process.execPath,
      args: ["--experimental-strip-types", resolve("server/mcpStdio.ts"), t.url],
      env: [{ name: "BOTS_MCP_HEADERS", value: JSON.stringify(t.headers) }],
    };
  });
}

function modelMenu(session: {
  configOptions?: SessionConfigOption[] | null;
  models?: { availableModels: { modelId: string }[] };
}) {
  const option = session.configOptions?.find((o) => o.category === "model" || o.id === "model");
  if (option?.type === "select") {
    const models = option.options.flatMap((o) =>
      "options" in o ? o.options.map((item) => item.value) : [o.value],
    );
    return { configId: option.id, models };
  }
  // Older agents use session/set_model and advertise availableModels.
  return { models: session.models?.availableModels.map((m) => m.modelId) ?? [] };
}

function streamUpdates(emit: (event: ProviderEvent) => void) {
  const tools = new Set<string>();
  const summaries = new Set<string>();
  return (update: SessionUpdate) => {
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      emit({ type: "text", text: update.content.text });
    } else if (
      (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") &&
      update.title &&
      !tools.has(update.toolCallId)
    ) {
      tools.add(update.toolCallId);
      emit({ type: "tool", name: update.title, input: update.rawInput ?? update.kind });
    } else if (
      update.sessionUpdate === "compaction_update" &&
      update.status === "completed" &&
      !summaries.has(update.compactionId)
    ) {
      summaries.add(update.compactionId);
      emit({ type: "notice", notice: "summarized" });
    }
  };
}

export function acp(info: ProviderInfo & { command: string[] }): Provider {
  const [file, ...args] = info.command;
  const signedOut: ProviderStatus = {
    state: "signed-out",
    detail: `Sign in to ${info.name} in your terminal, then refresh.`,
    models: [],
  };
  async function session(
    turn?: TurnRequest,
    emit?: (event: ProviderEvent) => void,
    signal?: AbortSignal,
  ): Promise<ProviderStatus> {
    const cwd = turn?.cwd ?? process.cwd();
    const child = spawn(file, args, { cwd });
    child.stderr.resume();
    await once(child, "spawn");
    let active: string | undefined;
    const update = emit && streamUpdates(emit);
    const connection = client({ name: "bots" })
      .onRequest("session/request_permission", async ({ params }) => {
        const allow = params.options.find((o) => o.kind === "allow_once");
        const reject = params.options.find((o) => o.kind === "reject_once");
        const approved =
          allow &&
          turn?.approve &&
          params.sessionId === active &&
          !signal?.aborted &&
          (await turn.approve(
            params.toolCall.title ?? "Agent tool",
            params.toolCall.rawInput ?? params.toolCall.locations,
          ));
        const choice = approved ? allow : reject;
        // Never substitute a permanent decision if a one-time choice is unavailable.
        if (signal?.aborted || !choice) return { outcome: { outcome: "cancelled" as const } };
        return { outcome: { outcome: "selected" as const, optionId: choice.optionId } };
      })
      .onNotification("session/update", ({ params }) => {
        // session/load may replay the entire chat before returning.
        if (active && params.sessionId === active) update?.(params.update);
      })
      .connect(
        ndJsonStream(
          Writable.toWeb(child.stdin),
          Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
        ),
      );
    const stop = () => {
      connection.close();
      if (!child.killed) terminate(child);
    };
    let timedOut = false;
    let resuming = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        stop();
      },
      turn ? 180_000 : 15_000,
    );
    signal?.addEventListener("abort", stop, { once: true });
    try {
      signal?.throwIfAborted();
      const init = await connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { session: { compaction: {} } },
      });
      if (init.protocolVersion !== PROTOCOL_VERSION) throw new Error("Unsupported ACP version.");
      const caps = init.agentCapabilities;
      const sessions = caps?.sessionCapabilities;
      let detail: string | undefined;
      if (!turn && caps?.auth?.status) {
        const { state } = await connection.agent.request("auth/status", {});
        if (state === "unauthenticated") return signedOut;
        if (state === "authenticated") detail = "Signed in";
        if (state === "not_required") detail = "No sign-in required";
      }
      if (!turn && sessions?.options) {
        const options = await connection.agent.request("session/options", { cwd });
        return {
          state: "ready",
          detail: detail ?? "Agent available",
          models: modelMenu(options).models,
        };
      }
      const params: NewSessionRequest = {
        cwd,
        mcpServers: turn ? mcpServers(turn, caps?.mcpCapabilities?.http) : [],
        systemPrompt:
          turn && sessions?.systemPrompt
            ? { mode: "append", content: [{ type: "text", text: turn.systemPrompt }] }
            : undefined,
      };
      const existing = turn?.sessionId ?? "";
      const resume = existing && (sessions?.resume || caps?.loadSession);
      resuming = !!resume;
      const result = resume
        ? await connection.agent.request(sessions?.resume ? "session/resume" : "session/load", {
            ...params,
            sessionId: existing,
          })
        : await connection.agent.request("session/new", params);
      resuming = false;
      const { models, configId } = modelMenu(result);
      if (turn) {
        const sessionId = "sessionId" in result ? result.sessionId : existing;
        if (typeof sessionId !== "string" || !sessionId)
          throw new Error("The agent did not return a session ID.");
        emit?.({ type: "session", id: sessionId });
        if (turn.model && models.length) {
          if (!models.includes(turn.model))
            throw new Error(
              `${info.name} does not offer model “${turn.model}”. Choose an available model in settings or clear it to use the default.`,
            );
          if (configId)
            await connection.agent.request("session/set_config_option", {
              sessionId,
              configId,
              value: turn.model,
            });
          else await connection.agent.request("session/set_model", { sessionId, modelId: turn.model });
        }
        const blocks = [];
        if (!sessions?.systemPrompt) blocks.push(turn.systemPrompt);
        // Some agents cannot re-open a session after their process exits.
        const recap = existing && !resume && turn.recap?.();
        if (recap) blocks.push(recap);
        blocks.push(turn.prompt);
        active = sessionId;
        clearTimeout(timer);
        const { stopReason } = await connection.agent.request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text: blocks.join("\n\n") }],
        });
        if (stopReason !== "end_turn") throw new Error(`${info.name} stopped (${stopReason}).`);
      }
      return { state: "ready", detail: detail ?? "Session available", models };
    } catch (error) {
      if (timedOut)
        throw new Error(
          `${info.name} timed out while preparing the session. Check the agent and its MCP servers.`,
        );
      if (resuming && error instanceof RequestError && error.code === -32002)
        throw new SessionUnavailable("The agent could not reopen the saved session.");
      if (error instanceof RequestError && error.code === -32000) {
        if (!turn) return signedOut;
        throw new Error(signedOut.detail);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      stop();
    }
  }
  return {
    ...info,
    async check() {
      try {
        return await session();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return {
            state: "missing",
            detail: `Install ${info.name} or correct the executable path.`,
            models: [],
          };
        return {
          state: "error",
          detail: "Check the command and confirm that it starts an ACP agent over stdio.",
          models: [],
        };
      }
    },
    async run(request, emit, signal) {
      await session(request, emit, signal);
    },
  };
}
