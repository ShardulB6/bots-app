import { resolve } from "node:path";
import {
  httpBridge,
  SessionUnavailable,
  probe,
  runJsonLines,
  type Provider,
  type ProviderEvent,
} from "./provider.ts";

export function codexStream(emit: (event: ProviderEvent) => void) {
  let complete = false;
  let lastMessage: string | undefined;
  let error = "";
  const seen = new Set<string>();
  const messages = new Map<string, string>();
  return {
    line(line: string) {
      if (!line.trim()) return;
      const record = JSON.parse(line);
      if (record.type === "thread.started") emit({ type: "session", id: record.thread_id });
      if (record.type === "turn.completed") complete = true;
      // A recoverable connection error can precede a successful turn.
      if (record.type === "error") error = record.message;
      if (record.type === "turn.failed")
        throw new Error(record.error?.message || error || "Codex failed.");
      const item = record.item;
      if (!item || !record.type.startsWith("item.")) return;
      if (item.type === "agent_message") {
        const previous = messages.get(item.id) ?? "";
        const text = item.text?.slice(previous.length);
        if (text) {
          emit({ type: "text", text: (lastMessage && lastMessage !== item.id ? "\n\n" : "") + text });
          lastMessage = item.id;
        }
        messages.set(item.id, item.text);
        return;
      }
      if (seen.has(item.id)) return;
      seen.add(item.id);
      if (
        [
          "command_execution",
          "mcp_tool_call",
          "file_change",
          "web_search",
          "dynamic_tool_call",
        ].includes(item.type)
      )
        lastMessage = undefined;
      switch (item.type) {
        case "command_execution":
          emit({ type: "tool", name: "Shell", input: item.command });
          break;
        case "mcp_tool_call":
          emit({ type: "tool", name: item.tool, input: item.arguments });
          break;
        case "file_change":
          emit({ type: "tool", name: "Edit", input: item.changes });
          break;
        case "web_search":
          emit({ type: "tool", name: "Search", input: item.query });
          break;
        case "dynamic_tool_call":
          emit({ type: "tool", name: item.tool, input: item.arguments });
          break;
      }
    },
    finish() {
      if (!complete) throw new Error(error || "Codex exited without a result.");
    },
  };
}

// Ways to act that exec cannot ask about and the sandbox does not cover.
const UNATTENDED_OFF = [
  "apps",
  "plugins",
  "remote_plugin",
  "hooks",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "in_app_browser",
  "computer_use",
  "in_app_local_automation",
  "skill_mcp_dependency_install",
];
const WEEK = 7 * 24 * 60 * 60;

// Each -c override is a TOML inline table, scoped to this exec process.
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
    const { cwd, prompt, model, sessionId, systemPrompt } = turn;
    const { mcpUrl, mcpServers, approveMarket, scheduled } = turn;
    const args = ["exec", "--sandbox", scheduled ? "read-only" : "workspace-write"];
    if (scheduled) {
      args.push("--ignore-user-config", "--ignore-rules");
      args.push("-c", 'approval_policy="never"', "-c", 'web_search="disabled"');
      for (const feature of UNATTENDED_OFF) args.push("--disable", feature);
    }
    if (sessionId) args.push("resume");
    args.push(
      "--json",
      "--skip-git-repo-check",
      "-c",
      `developer_instructions=${JSON.stringify(systemPrompt)}`,
      "-c",
      `mcp_servers.bots.url=${JSON.stringify(mcpUrl)}`,
      "-c",
      `mcp_servers.bots.tool_timeout_sec=${scheduled ? WEEK : 3600}`,
      "-c",
      'mcp_servers.bots.default_tools_approval_mode="approve"',
    );
    // exec cannot ask mid-turn. Only enable servers approved for this invocation.
    const market = Object.entries(mcpServers ?? {});
    if (scheduled) {
      // Codex's script wrapper gives up on a call after 30 seconds and has the model poll.
      // Called directly, a tool costs nothing while it waits for the user.
      const direct = ["bots", ...market.map(([name]) => name)].map((name) => `mcp__${name}`);
      args.push("-c", `features.code_mode.direct_only_tool_namespaces=${JSON.stringify(direct)}`);
    }
    const allowed = market.length && !scheduled ? await approveMarket?.() : [];
    for (const [name, t] of market) {
      if (scheduled) {
        const { command, args: rest, env } = t.type === "http" ? httpBridge(t.url, t.headers) : t;
        const gate = [
          "--experimental-strip-types",
          resolve("server/mcpGate.ts"),
          mcpUrl + "/approve",
          name,
        ];
        const fields = [
          `command=${JSON.stringify(process.execPath)}`,
          `args=${JSON.stringify(gate)}`,
          `env=${table({ BOTS_GATE: JSON.stringify({ command, args: rest, env }) })}`,
          `tool_timeout_sec=${WEEK}`,
          // Fail the run visibly rather than start it without its tools.
          "required=true",
          "startup_timeout_sec=60",
          'default_tools_approval_mode="approve"',
        ];
        args.push("-c", `mcp_servers.${name}={${fields.join(",")}}`);
        continue;
      }
      if (!allowed?.includes(name)) {
        args.push("-c", `mcp_servers.${name}={enabled=false,url="http://127.0.0.1"}`);
        continue;
      }
      const fields =
        t.type === "http"
          ? `url=${JSON.stringify(t.url)},http_headers=${table(t.headers)}`
          : `command=${JSON.stringify(t.command)},args=${JSON.stringify(t.args)},env=${table(t.env)}`;
      args.push("-c", `mcp_servers.${name}={${fields},default_tools_approval_mode="approve"}`);
    }
    if (model) args.push("--model", model);
    if (sessionId) args.push(sessionId);
    args.push("-");
    try {
      await runJsonLines("codex", args, cwd, prompt, signal, codexStream(emit));
    } catch (error) {
      if (
        sessionId &&
        /no (?:rollout|session|thread) found|(?:thread|session) (?:not found|does not exist)/i.test(
          (error as Error).message,
        )
      )
        throw new SessionUnavailable("Codex could not reopen the saved thread.");
      throw error;
    }
  },
};
