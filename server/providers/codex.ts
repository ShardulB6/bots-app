import {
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
  async run({ cwd, prompt, model, sessionId, systemPrompt, mcpUrl, mcpServers, approve }, emit, signal) {
    const args = ["exec", "--sandbox", "workspace-write"];
    if (sessionId) args.push("resume");
    args.push(
      "--json",
      "--skip-git-repo-check",
      "-c",
      `developer_instructions=${JSON.stringify(systemPrompt)}`,
      "-c",
      `mcp_servers.bots.url=${JSON.stringify(mcpUrl)}`,
      "-c",
      "mcp_servers.bots.tool_timeout_sec=3600",
      "-c",
      'mcp_servers.bots.default_tools_approval_mode="approve"',
    );
    // exec cannot ask mid-turn. Limit the grant to the configured servers for this invocation.
    const market = Object.entries(mcpServers ?? {});
    const allowed =
      market.length &&
      (await approve?.(
        "all tools on these Market servers for this turn",
        market.map(([name]) => name),
      ));
    for (const [name, t] of market) {
      if (!allowed) {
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
