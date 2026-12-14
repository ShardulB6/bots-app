import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Provider, ProviderEvent } from "./provider.ts";

// Partial text is repeated in assistant records. Use those records for tools
// and for replies where Claude didn't send any deltas.
export function claudeStream(emit: (event: ProviderEvent) => void) {
  let streamed = "";
  let hasText = false;
  let complete = false;
  return {
    line(line: string) {
      if (!line.trim()) return;
      const record = JSON.parse(line);
      if (record.parent_tool_use_id) return;
      if (record.type === "system" && record.subtype === "init" && record.session_id) {
        emit({ type: "session", id: record.session_id });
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
        complete = true;
      }
    },
    finish() {
      if (!complete) throw new Error("Claude Code exited without a result.");
    },
  };
}

export const claude: Provider = {
  id: "claude",
  name: "Claude Code",
  async run({ prompt, systemPrompt, mcpUrl, cwd, sessionId, model }, emit, signal) {
    const args = [
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--append-system-prompt",
      systemPrompt,
      // Refresh saved notes even when resuming an existing conversation.
      "--system-prompt-snapshot",
      "off",
      "--mcp-config",
      JSON.stringify({ mcpServers: { bots: { type: "http", url: mcpUrl } } }),
      "--allowedTools",
      "mcp__bots__bot_notes",
      "mcp__bots__bot_message",
    ];
    if (model) args.push("--model", model);
    if (sessionId) args.push("--resume", sessionId);

    const child = spawn("claude", args, { cwd, signal });
    const stream = claudeStream(emit);
    let stderr = "";
    let failure: Error | undefined;
    child.stderr.setEncoding("utf8").on("data", (text) => {
      stderr = (stderr + text).slice(-4000);
    });
    child.on("error", (error) => {
      failure ??=
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error(
              "Could not start Claude Code. Check the working folder and that claude is on PATH.",
            )
          : error;
    });
    child.stdin.on("error", (error) => {
      failure ??= error;
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (failure || signal.aborted) return;
      try {
        stream.line(line);
      } catch (error) {
        failure =
          error instanceof SyntaxError ? new Error("Invalid JSON from Claude Code.") : (error as Error);
        child.kill();
      }
    });
    const exited = new Promise<number | null>((resolve) => child.once("close", resolve));
    child.stdin.end(prompt);
    const code = await exited;
    if (failure) throw failure;
    if (code !== 0) throw new Error(stderr.trim() || `Claude Code exited with code ${code}.`);
    stream.finish();
  },
};
