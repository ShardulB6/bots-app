import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("bridges HTTP MCP headers, sessions, notifications and SSE replies to stdio-only agents", async () => {
  const received: string[][] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method } = JSON.parse(body);
    received.push([method, String(req.headers["x-test"]), String(req.headers["mcp-session-id"])]);
    if (method === "initialize") {
      res.setHeader("Mcp-Session-Id", "abc");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18" } }));
    } else if (!id) res.writeHead(202).end();
    else {
      res.setHeader("Content-Type", "text/event-stream");
      res.end(
        `: keep-alive\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result: { tools: [] } })}\n\n`,
      );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const port = (server.address() as { port: number }).port;
    const output = await new Promise<string>((complete, reject) => {
      const child = execFile(
        process.execPath,
        ["--experimental-strip-types", resolve("server/mcpStdio.ts"), `http://127.0.0.1:${port}/mcp`],
        { timeout: 3000, env: { ...process.env, BOTS_MCP_HEADERS: '{"X-Test":"yes"}' } },
        (error, stdout) => (error ? reject(error) : complete(stdout)),
      );
      const requests = [
        { id: 1, method: "initialize" },
        { method: "notifications/initialized" },
        { id: 2, method: "tools/list" },
      ];
      child.stdin!.end(requests.map((r) => JSON.stringify({ jsonrpc: "2.0", ...r }) + "\n").join(""));
    });
    expect(received).toEqual([
      ["initialize", "yes", "undefined"],
      ["notifications/initialized", "yes", "abc"],
      ["tools/list", "yes", "abc"],
    ]);
    expect(
      output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toMatchObject([{ id: 1 }, { id: 2, result: { tools: [] } }]);
  } finally {
    server.close();
  }
});
