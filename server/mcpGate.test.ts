import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";

// Replies to every request with the message it received.
const echo = `require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { got: m, mode: process.env.MODE } }));
})`;

it("forwards a tool call only once the user approves it", async () => {
  const asked: { title: string; input: { to: string } }[] = [];
  const answers: ((status: number) => void)[] = [];
  const app = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    asked.push(JSON.parse(body));
    answers.push((status) => res.writeHead(status).end());
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const { port } = app.address() as { port: number };
  const gate = spawn(
    process.execPath,
    ["--experimental-strip-types", resolve("server/mcpGate.ts"), `http://127.0.0.1:${port}/approve`, "mail"],
    {
      env: {
        ...process.env,
        BOTS_GATE: JSON.stringify({ command: process.execPath, args: ["-e", echo], env: { MODE: "test" } }),
      },
    },
  );
  try {
    const replies: { id: number; result: any }[] = [];
    createInterface({ input: gate.stdout }).on("line", (line) => replies.push(JSON.parse(line)));
    const send = (message: unknown) => gate.stdin.write(JSON.stringify(message) + "\n");
    const call = (id: number, to: string) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "send", arguments: { to } },
    });
    send(call(1, "sam"));
    await expect.poll(() => asked).toEqual([{ title: "send on mail", input: { to: "sam" } }]);
    // Listing tools needs no answer. A batched call is dropped, not forwarded.
    send([call(9, "batched")]);
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await expect.poll(() => replies.map((r) => r.id)).toEqual([2]);
    answers[0](204);
    await expect.poll(() => replies.map((r) => r.id)).toEqual([2, 1]);
    expect(replies[1].result).toEqual({ got: call(1, "sam"), mode: "test" });

    send(call(3, "eve"));
    await expect.poll(() => asked.length).toBe(2);
    answers[1](403);
    await expect.poll(() => replies.length).toBe(3);
    expect(replies[2]).toMatchObject({ id: 3, result: { isError: true } });

    send({ jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: "mail://1" } });
    await expect.poll(() => asked.length).toBe(3);
    expect(asked[2]).toEqual({ title: "read on mail", input: { uri: "mail://1" } });
    answers[2](403);
    await expect.poll(() => replies.length).toBe(4);

    // Without the app there is nobody to ask.
    app.close();
    app.closeAllConnections();
    send(call(4, "eve"));
    await expect.poll(() => replies.length).toBe(5);
    expect(replies[4]).toMatchObject({ id: 4, result: { isError: true } });
  } finally {
    gate.kill();
    app.close();
  }
});
