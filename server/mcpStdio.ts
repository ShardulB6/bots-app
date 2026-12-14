// ACP agents with only stdio MCP support launch a bridge per HTTP server.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

const lifetime = new AbortController();
// stdin can close while initialization is still waiting for the HTTP peer.
process.stdin.once("end", () => lifetime.abort());
process.stdin.once("close", () => lifetime.abort());
const url = new URL(process.argv[2]);
if (!["http:", "https:"].includes(url.protocol)) throw new Error("Invalid MCP URL.");
const headers = new Headers(JSON.parse(process.env.BOTS_MCP_HEADERS || "{}"));
headers.set("Content-Type", "application/json");
headers.set("Accept", "application/json, text/event-stream");

function relay(data: string) {
  const message = JSON.parse(data);
  if (message.result?.protocolVersion)
    headers.set("MCP-Protocol-Version", message.result.protocolVersion);
  console.log(JSON.stringify(message));
  return message.id;
}

async function forward(line: string, request: { id?: number | string }) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: line,
      redirect: "error",
      signal: lifetime.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`MCP request failed (${response.status}).`);
    }
    const session = response.headers.get("Mcp-Session-Id");
    if (session) headers.set("Mcp-Session-Id", session);
    if (response.status === 202 || !response.body) return;
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
      const input = Readable.from(response.body);

      let data: string[] = [];
      for await (const row of createInterface({ input })) {
        if (row.startsWith("data:")) data.push(row.slice(5).trimStart());
        if (!row && data.length) {
          const payload = data.join("\n");
          if (payload && relay(payload) === request.id) {
            input.destroy();
            return;
          }
          data = [];
        }
      }
      if (request.id !== undefined) throw new Error("MCP stream ended without a reply.");
    } else relay(await response.text());
  } catch (error) {
    if (!lifetime.signal.aborted && request.id !== undefined)
      console.log(
        JSON.stringify({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32000, message: (error as Error).message },
        }),
      );
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  if (lifetime.signal.aborted) break;
  if (!line.trim()) continue;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    console.log(
      JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }),
    );
    continue;
  }
  if (!request || typeof request !== "object") continue;
  const pending = forward(line, request);
  // Finish session negotiation in order. Long tool calls can then overlap.
  if (request.method === "initialize" || request.method === "notifications/initialized") await pending;
}
