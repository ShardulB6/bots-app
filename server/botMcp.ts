import type { Context } from "hono";
import { BOT_NOTES_TOOL } from "./botPrompt.ts";
import type { botNotes } from "./notes.ts";

export type McpRequest = {
  jsonrpc: string;
  id?: number | string;
  method: string;
  params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> };
};

// Stateless Streamable HTTP. Each turn has its own URL and can only see its bot.
export function botMcp(
  c: Context,
  message: McpRequest | null,
  name: string,
  notes: ReturnType<typeof botNotes>,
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
      return reply({ tools: [BOT_NOTES_TOOL] });
    case "tools/call": {
      if (params?.name !== BOT_NOTES_TOOL.name) return fail(-32602, "Unknown tool");
      const args = params.arguments === undefined ? {} : params.arguments;
      if (
        !args ||
        typeof args !== "object" ||
        Array.isArray(args) ||
        Object.keys(args).some((key) => key !== "notes") ||
        ("notes" in args && typeof args.notes !== "string")
      ) {
        return fail(-32602, "Expected an optional notes string.");
      }
      try {
        const text = typeof args.notes === "string" ? notes.save(args.notes) : notes.read();
        return reply({ content: [{ type: "text", text: JSON.stringify({ bot: name, notes: text }) }] });
      } catch (error) {
        return reply({ isError: true, content: [{ type: "text", text: (error as Error).message }] });
      }
    }
    default:
      return fail(-32601, "Method not found");
  }
}
