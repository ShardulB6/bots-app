// ACP agents with only stdio MCP support launch a bridge per HTTP server.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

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

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const response = await fetch(url, { method: "POST", headers, body: line, redirect: "error" });
  if (!response.ok) throw new Error(`MCP request failed (${response.status}).`);
  const session = response.headers.get("Mcp-Session-Id");
  if (session) headers.set("Mcp-Session-Id", session);
  if (response.status === 202 || !response.body) continue;
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const input = Readable.from(response.body);
    const request = JSON.parse(line);
    let data: string[] = [];
    for await (const row of createInterface({ input })) {
      if (row.startsWith("data:")) data.push(row.slice(5).trimStart());
      if (!row && data.length) {
        const payload = data.join("\n");
        if (payload && relay(payload) === request.id) {
          input.destroy();
          break;
        }
        data = [];
      }
    }
  } else relay(await response.text());
}
