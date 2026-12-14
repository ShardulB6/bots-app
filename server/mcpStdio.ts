// ACP agents with only stdio MCP support launch this bridge for the current turn.
import { createInterface } from "node:readline";

const url = process.argv[2];
if (!/^http:\/\/127\.0\.0\.1:\d+\/api\/mcp\/[\w-]+$/.test(url)) throw new Error("Invalid bot tool URL.");
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: line,
    redirect: "error",
  });
  if (!response.ok) break;
  if (response.status !== 202) console.log(JSON.stringify(await response.json()));
}
