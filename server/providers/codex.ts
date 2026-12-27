import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  SessionUnavailable,
  probe,
  runJsonLines,
  type Provider,
  type ProviderEvent,
  type TurnRequest,
} from "./provider.ts";

type Json = Record<string, any>;

// Saved "always allow" choices would skip the user, so find each one and ask instead.
function alwaysAsk(saved: Json | null | undefined): Json {
  const ask: Json = {};
  for (const [key, value] of Object.entries(saved ?? {})) {
    if (key === "approval_mode" || key === "default_tools_approval_mode") {
      if (value) ask[key] = "prompt";
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      const inner = alwaysAsk(value);
      if (Object.keys(inner).length) ask[key] = inner;
    }
  }
  return ask;
}

// A saved command rule can run a command unasked and outside the sandbox.
function hasRules(layers: { name: Json }[]) {
  return layers.some(({ name }) => {
    const folder = name.dotCodexFolder ?? (name.file && dirname(name.file));
    const rules = folder && join(folder, "rules");
    return rules && existsSync(rules) && readdirSync(rules).length > 0;
  });
}

/** One turn over Codex's app-server protocol, starting from the reply to `initialize`. */
export function codexStream(
  emit: (event: ProviderEvent) => void,
  turn: Pick<TurnRequest, "cwd" | "prompt" | "systemPrompt" | "sessionId" | "model"> &
    Partial<TurnRequest>,
) {
  let complete = false;
  let error = "";
  let thread = "";
  let lastMessage: string | undefined;
  const seen = new Set<string>();
  const messages = new Map<string, string>();
  const edits = new Map<string, unknown>();
  const promptId = crypto.randomUUID();
  const unread = new Set<string>();

  function text(id: string, part: string) {
    if (!part) return;
    emit({ type: "text", text: (lastMessage && lastMessage !== id ? "\n\n" : "") + part });
    lastMessage = id;
    messages.set(id, (messages.get(id) ?? "") + part);
  }

  function tool(item: Json) {
    if (seen.has(item.id)) return;
    const [name, input] =
      item.type === "commandExecution"
        ? ["Shell", item.command]
        : item.type === "fileChange"
          ? ["Edit", item.changes]
          : item.type === "webSearch"
            ? ["Search", item.query]
            : item.type === "mcpToolCall" || item.type === "dynamicToolCall"
              ? [item.tool, item.arguments]
              : [];
    if (!name) return;
    seen.add(item.id);
    lastMessage = undefined;
    emit({ type: "tool", name, input });
  }

  /** What to show the user, and how to phrase their answer. Null when they can't answer it. */
  function question(method: string, params: Json) {
    const decide = (allowed: boolean) => ({ decision: allowed ? "accept" : "decline" });
    if (method === "item/commandExecution/requestApproval") {
      const { command, cwd, reason, networkApprovalContext } = params;
      const input = { command, cwd, reason, network: networkApprovalContext ?? undefined };
      return { title: "Shell", input, answer: decide };
    }
    if (method === "item/fileChange/requestApproval") {
      const input = { changes: edits.get(params.itemId), folder: params.grantRoot, reason: params.reason };
      return { title: "Edit", input, answer: decide };
    }
    const meta = params._meta;
    if (method === "mcpServer/elicitation/request" && meta?.codex_approval_kind === "mcp_tool_call") {
      return {
        title: `${meta.tool_name ?? "a tool"} on ${meta.connector_name ?? params.serverName}`,
        input: meta.tool_params ?? params.message,
        answer: (allowed: boolean) =>
          allowed
            ? { action: "accept", content: {}, _meta: null }
            : { action: "decline", content: null, _meta: null },
      };
    }
    return null;
  }

  function open(respond: (data: object) => void, config?: Json) {
    const params = {
      cwd: turn.cwd,
      model: turn.model || null,
      developerInstructions: turn.systemPrompt,
      // Codex can otherwise have a model review requests instead of the user.
      approvalsReviewer: "user",
      approvalPolicy: "on-request",
      sandbox: turn.scheduled ? "read-only" : "workspace-write",
      config,
    };
    respond(
      turn.sessionId
        ? {
            id: "thread",
            method: "thread/resume",
            params: { ...params, threadId: turn.sessionId, excludeTurns: true },
          }
        : { id: "thread", method: "thread/start", params },
    );
  }

  return {
    interactive: true,
    get finished() {
      return complete;
    },
    line(line: string, respond: (data: object) => void = () => {}) {
      if (!line.trim()) return;
      const { id, method, params, result, error: failed } = JSON.parse(line);
      // Too late for this turn. The message is sent as the next one instead.
      if (id === "steer") return;
      if (failed) throw new Error(failed.message || "Codex failed.");
      if (method && id !== undefined) {
        const asked = question(method, params);
        if (!asked) {
          respond({ id, error: { code: -32601, message: "Not supported here. Ask in the chat." } });
          return;
        }
        void Promise.resolve(turn.approve?.(asked.title, asked.input)).then((allowed) =>
          respond({ id, result: asked.answer(!!allowed) }),
        );
        return;
      }
      if (id === "initialize") {
        respond({ method: "initialized" });
        const params = { cwd: turn.cwd, includeLayers: true };
        if (turn.scheduled) respond({ id: "config", method: "config/read", params });
        else open(respond);
      } else if (id === "config") {
        // A shorter path would replace the server's other settings.
        const config: Json = {};
        // Codex can't be told to ignore the rules, so go without the shell.
        if (hasRules(result.layers)) config["features.shell_tool"] = false;
        for (const group of ["apps", "mcp_servers"])
          for (const [name, saved] of Object.entries<Json>(result.config[group] ?? {})) {
            if (name === "bots") continue;
            const ask = alwaysAsk(saved);
            // Without a mode, Codex skips asking for tools that call themselves read-only.
            if (group === "mcp_servers") ask.default_tools_approval_mode = "prompt";
            for (const [key, value] of Object.entries(ask)) config[`${group}.${name}.${key}`] = value;
          }
        open(respond, config);
      } else if (id === "thread") {
        thread = result.thread.id;
        emit({ type: "session", id: thread });
        const input = [{ type: "text", text: turn.prompt, text_elements: [] }];
        const params = { threadId: thread, clientUserMessageId: promptId, input };
        respond({ id: "turn", method: "turn/start", params });
      }
      const item = params?.item;
      if (item?.type === "fileChange") edits.set(item.id, item.changes);
      // Sub-agents report on their own threads.
      if (!thread || params?.threadId !== thread) return;
      if (method === "item/agentMessage/delta") text(params.itemId, params.delta);
      else if (method === "item/started" || method === "item/completed") {
        if (item.type === "agentMessage")
          text(item.id, item.text.slice((messages.get(item.id) ?? "").length));
        else if (item.type === "contextCompaction") {
          if (method === "item/completed") emit({ type: "notice", notice: "summarized" });
          lastMessage = undefined;
        } else if (item.type === "userMessage") {
          // Older versions take messages but leave out their IDs, so one that was read would look
          // unread and be sent twice. Wait for the prompt to come back with its ID.
          if (item.clientId === promptId && method === "item/started")
            turn.onSteerable?.((message) => {
              if (complete) return;
              unread.add(message.id);
              respond({
                id: "steer",
                method: "turn/steer",
                params: {
                  threadId: thread,
                  expectedTurnId: params.turnId,
                  clientUserMessageId: message.id,
                  input: [{ type: "text", text: message.text, text_elements: [] }],
                },
              });
            });
          if (!unread.delete(item.clientId)) return;
          lastMessage = undefined;
          emit({ type: "steered", id: item.clientId });
        } else tool(item);
      } else if (method === "error") {
        // A recoverable connection error can precede a successful turn.
        error = params.error.message;
      } else if (method === "turn/completed") {
        if (params.turn.status !== "completed")
          throw new Error(params.turn.error?.message || error || "Codex stopped early.");
        complete = true;
      }
    },
    finish() {
      if (!complete) throw new Error(error || "Codex exited without a result.");
    },
  };
}

// Ways to act that never ask.
const UNATTENDED_OFF = [
  "hooks",
  "plugins",
  "remote_plugin",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "in_app_browser",
  "computer_use",
  "in_app_local_automation",
  "skill_mcp_dependency_install",
];
const WEEK = 7 * 24 * 60 * 60;

// Each -c override is a TOML inline table, scoped to this process.
function table(values: Record<string, string>) {
  return (
    "{" +
    Object.entries(values)
      .map(([key, value]) => JSON.stringify(key) + "=" + JSON.stringify(value))
      .join(",") +
    "}"
  );
}

export const codex: Provider = {
  id: "codex",
  name: "Codex",
  async check() {
    const auth = await probe("codex", ["login", "status"]);
    if (auth.code === "ENOENT")
      return {
        state: "missing",
        detail: "Install Codex CLI and make codex available on PATH.",
        models: [],
      };
    if (auth.code !== 0) {
      if (/not logged in|not signed in/i.test(auth.stdout + auth.stderr))
        return { state: "signed-out", detail: "Run codex login in your terminal.", models: [] };
      return { state: "error", detail: "Check codex login status in your terminal.", models: [] };
    }
    const { stdout } = await probe("codex", ["debug", "models"]);
    const catalog: { slug: string; visibility: string }[] = JSON.parse(stdout || "{}").models ?? [];
    return {
      state: "ready",
      detail: "Signed in",
      models: catalog.filter((m) => m.visibility === "list").map((m) => m.slug),
    };
  },
  async run(turn, emit, signal) {
    const { mcpUrl, mcpServers, approveMarket, scheduled } = turn;
    const args = ["app-server"];
    const set = (value: string) => args.push("-c", value);
    set(`mcp_servers.bots.url=${JSON.stringify(mcpUrl)}`);
    set(`mcp_servers.bots.tool_timeout_sec=${scheduled ? WEEK : 3600}`);
    set('mcp_servers.bots.default_tools_approval_mode="approve"');
    if (scheduled) {
      for (const feature of UNATTENDED_OFF) args.push("--disable", feature);
      set('web_search="disabled"');
      // Connectors from the user's ChatGPT account, such as Gmail.
      set('apps._default.default_tools_approval_mode="prompt"');
    }
    // In a chat, one answer covers a Market server for the turn. Scheduled runs ask about every call.
    const market = Object.entries(mcpServers ?? {});
    const allowed = market.length && !scheduled ? await approveMarket?.() : [];
    for (const [name, t] of market) {
      if (!scheduled && !allowed?.includes(name)) {
        set(`mcp_servers.${name}={enabled=false,url="http://127.0.0.1"}`);
        continue;
      }
      const fields =
        t.type === "http"
          ? `url=${JSON.stringify(t.url)},http_headers=${table(t.headers)}`
          : `command=${JSON.stringify(t.command)},args=${JSON.stringify(t.args)},env=${table(t.env)}`;
      const mode = scheduled ? "prompt" : "approve";
      set(`mcp_servers.${name}={${fields},default_tools_approval_mode="${mode}"}`);
    }
    const hello = {
      id: "initialize",
      method: "initialize",
      params: { clientInfo: { name: "bots", title: "Bots", version: "1" }, capabilities: null },
    };
    try {
      const stream = codexStream(emit, turn);
      await runJsonLines("codex", args, turn.cwd, JSON.stringify(hello) + "\n", signal, stream);
    } catch (error) {
      if (
        turn.sessionId &&
        /no (?:rollout|session|thread) found|(?:thread|session) (?:not found|does not exist)/i.test(
          (error as Error).message,
        )
      )
        throw new SessionUnavailable("Codex could not reopen the saved thread.");
      throw error;
    }
  },
};
