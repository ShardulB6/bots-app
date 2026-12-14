import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import { BOT_MESSAGE_TOOL, BOT_NOTES_TOOL } from "./botPrompt.ts";
import type { botNotes } from "./notes.ts";

export type McpRequest = {
  jsonrpc: string;
  id?: number | string;
  method: string;
  params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> };
};

// Stateless Streamable HTTP. Each turn has its own URL and caller identity.
export async function botMcp(
  c: Context,
  message: McpRequest | null,
  name: string,
  notes: ReturnType<typeof botNotes>,
  send: (bot: string, message: string, signal: AbortSignal) => Promise<{ bot: string; reply: string }>,
) {
  if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return c.json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } },
      400,
    );
  }
  const { id, method, params } = message;
  if (id === undefined) return c.body(null, 202);
  const reply = (result: object) => c.json({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) =>
    c.json({ jsonrpc: "2.0", id, error: { code, message } });

  switch (method) {
    case "initialize": {
      const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
      return reply({
        protocolVersion: versions.find((v) => v === params?.protocolVersion) ?? versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: "bots", version: "1.0.0" },
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: [BOT_NOTES_TOOL, BOT_MESSAGE_TOOL] });
    case "tools/call": {
      const args = params?.arguments === undefined ? {} : params.arguments;
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        return fail(-32602, "Expected an object of tool arguments.");
      }
      const result = (value: object) =>
        reply({ content: [{ type: "text", text: JSON.stringify(value) }] });
      try {
        if (params?.name === BOT_MESSAGE_TOOL.name) {
          const { bot, message } = args;
          if (
            Object.keys(args).some((key) => key !== "bot" && key !== "message") ||
            typeof bot !== "string" ||
            !bot.trim() ||
            typeof message !== "string" ||
            !message.trim() ||
            message.length > BOT_MESSAGE_TOOL.inputSchema.properties.message.maxLength
          ) {
            return fail(-32602, "Expected a bot name and a message of up to 120,000 characters.");
          }
          if (!c.req.header("accept")?.includes("text/event-stream"))
            return result(await send(bot.trim(), message, c.req.raw.signal));
          // Flush headers immediately, then keep the connection alive during a long delegation.
          return streamSSE(c, async (stream) => {
            const ping = () => stream.write(": waiting\n\n");
            const keepalive = setInterval(() => void ping(), 15_000);
            const call = new AbortController();
            stream.onAbort(() => {
              clearInterval(keepalive);
              call.abort();
            });
            try {
              await ping();
              const response = await send(
                bot.trim(),
                message,
                AbortSignal.any([call.signal, c.req.raw.signal]),
              ).then(
                (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] }),
                (error: Error) => ({ isError: true, content: [{ type: "text", text: error.message }] }),
              );
              await stream.writeSSE({ data: JSON.stringify({ jsonrpc: "2.0", id, result: response }) });
            } finally {
              clearInterval(keepalive);
            }
          });
        }
        if (params?.name !== BOT_NOTES_TOOL.name) return fail(-32602, "Unknown tool");
        if (
          Object.keys(args).some((key) => key !== "notes") ||
          ("notes" in args && typeof args.notes !== "string")
        ) {
          return fail(-32602, "Expected an optional notes string.");
        }
        const text = typeof args.notes === "string" ? notes.save(args.notes) : notes.read();
        return result({ bot: name, notes: text });
      } catch (error) {
        return reply({ isError: true, content: [{ type: "text", text: (error as Error).message }] });
      }
    }
    default:
      return fail(-32601, "Method not found");
  }
}
