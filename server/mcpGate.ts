// Codex cannot ask before each tool call, so its scheduled runs reach Market servers through here.
// The exact call the user sees is the one forwarded, and only after they approve it.
import { spawn } from "node:child_process";
import { request } from "node:http";
import { createInterface } from "node:readline";

const [approveUrl, server] = process.argv.slice(2);
const { command, args, env } = JSON.parse(process.env.BOTS_GATE!);
delete process.env.BOTS_GATE;
const child = spawn(command, args, {
  env: { ...process.env, ...env },
  stdio: ["pipe", "pipe", "inherit"],
});
child.on("error", () => process.exit(1));
child.on("exit", (code) => process.exit(code ?? 1));
child.stdin.on("error", () => {});
createInterface({ input: child.stdout }).on("line", (line) => console.log(line));

// node:http has no response timeout. fetch gives up after five minutes.
function approved(tool: string, input: unknown) {
  return new Promise<boolean>((resolve) => {
    const req = request(
      approveUrl,
      { method: "POST", headers: { "Content-Type": "application/json" } },
      (res) => {
        res.resume();
        resolve(res.statusCode === 204);
      },
    );
    req.on("error", () => resolve(false));
    req.end(JSON.stringify({ title: `${tool} on ${server}`, input }));
  });
}

const lines = createInterface({ input: process.stdin });
lines.on("line", async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  // A batch could hide a tool call, and MCP no longer uses them.
  if (!message || typeof message !== "object" || Array.isArray(message)) return;
  const { name, arguments: input, uri } = message.params ?? {};
  const reads = message.method === "resources/read";
  if (reads || message.method === "tools/call") {
    if (!(await approved(reads ? "read" : String(name), reads ? { uri } : (input ?? {})))) {
      console.log(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            isError: true,
            content: [{ type: "text", text: "The user did not approve this action." }],
          },
        }),
      );
      return;
    }
  }
  child.stdin.write(JSON.stringify(message) + "\n");
});
lines.on("close", () => {
  child.stdin.end();
  setTimeout(() => child.kill(), 1000).unref();
});
