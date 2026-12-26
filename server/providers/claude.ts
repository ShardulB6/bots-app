import {
  SessionUnavailable,
  type TurnRequest,
  probe,
  runJsonLines,
  type Provider,
  type ProviderEvent,
} from "./provider.ts";

// Partial text is repeated in assistant records. Use those records for tools
// and for replies where Claude didn't send any deltas.
export function claudeStream(
  emit: (event: ProviderEvent) => void,
  { approve, onSteerable, promptId }: Partial<TurnRequest> & { promptId?: string } = {},
) {
  // Messages Claude has been given but hasn't read. It holds them until the current step ends.
  const unread = new Set<string>();
  let answered = false;
  let streamed = "";
  let hasText = false;
  let complete = false;
  return {
    interactive: true,
    get finished() {
      return complete;
    },
    line(line: string, respond?: (data: object) => void) {
      if (!line.trim()) return;
      const record = JSON.parse(line);
      if (record.type === "control_request" && respond) {
        const { request, request_id } = record;
        if (request.subtype !== "can_use_tool") {
          respond({
            type: "control_response",
            response: { subtype: "error", request_id, error: "Unsupported request" },
          });
          return;
        }
        // A permission click cannot supply answers to a questionnaire.
        const question = request.tool_name === "AskUserQuestion";
        void Promise.resolve(!question && approve?.(request.tool_name, request.input)).then(
          (allowed) => {
            const response = allowed
              ? { behavior: "allow", updatedInput: request.input }
              : {
                  behavior: "deny",
                  message: question
                    ? "Ask the user directly in chat and wait for their next message."
                    : "Permission declined.",
                };
            respond({
              type: "control_response",
              response: { subtype: "success", request_id, response },
            });
          },
        );
        return;
      }
      if (record.type === "command_lifecycle") {
        const { command_uuid: id, state } = record;
        // Older versions don't report on messages, so there would be no way to know one was read.
        if (id === promptId && state === "started" && respond) {
          onSteerable?.((message) => {
            if (complete) return;
            unread.add(message.id);
            respond(userMessage(message.text, message.id, { priority: "next" }));
          });
        } else if (unread.has(id) && state !== "queued") {
          unread.delete(id);
          if (state === "started") {
            answered = hasText = false;
            streamed = "";
            emit({ type: "steered", id });
          } else if (answered && !unread.size) complete = true;
        }
        return;
      }
      if (record.parent_tool_use_id) return;
      if (record.type === "system" && record.subtype === "init" && record.session_id) {
        emit({ type: "session", id: record.session_id });
      } else if (record.type === "system" && record.subtype === "compact_boundary") {
        emit({ type: "notice", notice: "summarized" });
      } else if (record.type === "stream_event") {
        const delta = record.event?.delta;
        if (delta?.type === "text_delta" && delta.text) {
          streamed += delta.text;
          hasText = true;
          emit({ type: "text", text: delta.text });
        }
      } else if (record.type === "assistant") {
        for (const block of record.message.content) {
          if (block.type === "tool_use") {
            emit({ type: "tool", name: block.name, input: block.input });
          } else if (block.type === "text") {
            const text = block.text.slice(streamed.length);
            streamed = streamed.slice(block.text.length);
            if (text) emit({ type: "text", text });
            hasText = true;
          }
        }
      } else if (record.type === "result") {
        if (record.is_error || record.subtype !== "success") {
          throw new Error(record.result || record.errors?.join("\n") || "Claude Code failed.");
        }
        if (!hasText && record.result) emit({ type: "text", text: record.result });
        // Claude answers an unread message in another turn of the same process.
        if (unread.size) answered = true;
        else complete = true;
      }
    },
    finish() {
      if (!complete) throw new Error("Claude Code exited without a result.");
    },
  };
}

const userMessage = (text: string, uuid: string, extra = {}) => ({
  type: "user",
  uuid,
  session_id: "",
  parent_tool_use_id: null,
  message: { role: "user", content: text },
  ...extra,
});

export const claude: Provider = {
  id: "claude",
  name: "Claude Code",
  async check() {
    const auth = await probe("claude", ["auth", "status", "--json"]);
    if (auth.code === "ENOENT")
      return {
        state: "missing",
        detail: "Install Claude Code and make claude available on PATH.",
        models: [],
      };
    const loggedIn = JSON.parse(auth.stdout || "{}").loggedIn;
    if (loggedIn === false)
      return { state: "signed-out", detail: "Run claude auth login in your terminal.", models: [] };
    if (!loggedIn)
      return { state: "error", detail: "Check claude auth status in your terminal.", models: [] };

    // Ask for the CLI's model menu without starting a conversation.
    const { stdout } = await probe(
      "claude",
      [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--strict-mcp-config",
      ],
      JSON.stringify({
        type: "control_request",
        request_id: "models",
        request: { subtype: "initialize" },
      }) + "\n",
    );
    const response = stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((record) => record.type === "control_response");
    const models =
      response?.response?.response?.models
        ?.map((model: { value: string }) => model.value)
        .filter((id: string) => id !== "default") ?? [];
    return { state: "ready", detail: "Signed in", models };
  },
  async run(turn, emit, signal) {
    const { prompt, systemPrompt, mcpUrl, mcpServers, cwd, sessionId, model, scheduled } = turn;
    const args = [
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--permission-mode",
      scheduled ? "manual" : "acceptEdits",
      "--input-format",
      "stream-json",
      "--permission-prompt-tool",
      "stdio",
      "--append-system-prompt",
      systemPrompt,
      // Refresh saved notes even when resuming an existing conversation.
      "--system-prompt-snapshot",
      "off",
      "--mcp-config",
      JSON.stringify({ mcpServers: { ...mcpServers, bots: { type: "http", url: mcpUrl } } }),
      "--allowedTools",
      "mcp__bots__bot_notes",
      "mcp__bots__bot_message",
      "mcp__bots__bot_schedule",
      "mcp__bots__bot_history",
    ];
    // Saved "always allow" rules and hooks could act without asking, and so can some
    // commands and web pages by default.
    if (scheduled) {
      const ask = ["Bash", "WebFetch", "WebSearch", "ReadMcpResourceTool"];
      args.push("--setting-sources=", "--settings", JSON.stringify({ permissions: { ask } }));
    }
    if (model) args.push("--model", model);
    if (sessionId) args.push("--resume", sessionId);

    const promptId = crypto.randomUUID();
    const input =
      JSON.stringify(userMessage(prompt, promptId, { session_id: sessionId ?? "" })) + "\n";
    try {
      const stream = claudeStream(emit, { ...turn, promptId });
      await runJsonLines("claude", args, cwd, input, signal, stream);
    } catch (error) {
      if (
        sessionId &&
        /no conversation found|session (?:not found|does not exist)/i.test((error as Error).message)
      )
        throw new SessionUnavailable("Claude could not reopen the saved conversation.");
      throw error;
    }
  },
};
