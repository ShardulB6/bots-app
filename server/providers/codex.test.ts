import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { codex, codexStream } from "./codex.ts";
import type { ProviderEvent } from "./provider.ts";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile }));

it.each([null, "saved"])(
  "runs Codex in the project with session %s and per-turn MCP settings",
  async (sessionId) => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    spawn.mockReturnValueOnce(child);
    const { signal } = new AbortController();
    const approveMarket = vi.fn(async () => ["docs", "local"]);
    const run = codex.run(
      {
        cwd: "/project",
        approveMarket,
        model: "local",
        sessionId,
        systemPrompt: 'Role\n"Notes"',
        mcpUrl: "http://127.0.0.1:4321/api/mcp/turn",
        mcpServers: {
          docs: { type: "http", url: "http://localhost:4313/mcp", headers: { "X-Test": "hi" } },
          local: { type: "stdio", command: "node", args: ["a b"], env: { MODE: "test" } },
        },
        prompt: "--hello",
      },
      () => {},
      signal,
    );
    await Promise.resolve();
    expect(approveMarket).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenLastCalledWith(
      "codex",
      [
        "exec",
        "--sandbox",
        "workspace-write",
        ...(sessionId ? ["resume"] : []),
        "--json",
        "--skip-git-repo-check",
        "-c",
        "developer_instructions=" + JSON.stringify('Role\n"Notes"'),
        "-c",
        'mcp_servers.bots.url="http://127.0.0.1:4321/api/mcp/turn"',
        "-c",
        "mcp_servers.bots.tool_timeout_sec=3600",
        "-c",
        'mcp_servers.bots.default_tools_approval_mode="approve"',
        "-c",
        'mcp_servers.docs={url="http://localhost:4313/mcp",http_headers={"X-Test"="hi"},default_tools_approval_mode="approve"}',
        "-c",
        'mcp_servers.local={command="node",args=["a b"],env={"MODE"="test"},default_tools_approval_mode="approve"}',
        "--model",
        "local",
        ...(sessionId ? [sessionId] : []),
        "-",
      ],
      { cwd: "/project" },
    );
    expect(child.stdin.read().toString()).toBe("--hello");
    child.stdout.write('{"type":"turn.completed"}\n');
    child.emit("close", 0);
    await run;
  },
);

it("emits a Codex session, text and tools once, keeping reasoning private", () => {
  const events: ProviderEvent[] = [];
  const stream = codexStream((e) => events.push(e));
  const send = (record: object) => stream.line(JSON.stringify(record));
  send({ type: "thread.started", thread_id: "id" });
  send({ type: "item.completed", item: { id: "0", type: "reasoning", text: "hidden" } });
  for (const stage of ["started", "completed"]) {
    send({
      type: "item." + stage,
      item: { id: "1", type: "agent_message", text: stage === "started" ? "Hi" : "Hi!" },
    });
    send({ type: "item." + stage, item: { id: "2", type: "command_execution", command: "pwd" } });
  }
  send({
    type: "item.completed",
    item: { id: "3", type: "mcp_tool_call", tool: "bot_notes", arguments: {} },
  });
  send({ type: "turn.completed" });
  stream.finish();
  expect(events).toEqual([
    { type: "session", id: "id" },
    { type: "text", text: "Hi" },
    { type: "tool", name: "Shell", input: "pwd" },
    { type: "text", text: "!" },
    { type: "tool", name: "bot_notes", input: {} },
  ]);
});

it("rejects incomplete and failed Codex turns", () => {
  const stream = codexStream(() => {});
  expect(() => stream.finish()).toThrow("without a result");
  expect(() => stream.line('{"type":"turn.failed","error":{"message":"offline"}}')).toThrow("offline");
});

it("checks the CLI login and lists only visible models", async () => {
  function probe(code: number | string, stdout = "", stderr = "") {
    execFile.mockImplementationOnce((_file, _args, _opts, done) => {
      done(code ? { code } : null, stdout, stderr);
      return {};
    });
  }
  probe("ENOENT");
  expect((await codex.check()).state).toBe("missing");
  probe(1, "", "Not logged in");
  expect(await codex.check()).toMatchObject({
    state: "signed-out",
    detail: expect.stringContaining("codex login"),
  });
  probe(0, "", "Logged in");
  probe(
    0,
    JSON.stringify({
      models: [
        { slug: "shown", visibility: "list" },
        { slug: "hidden", visibility: "hide" },
      ],
    }),
  );
  expect(await codex.check()).toMatchObject({ state: "ready", models: ["shown"] });
});

it("separates successive Codex messages while joining updates to the same message", () => {
  let text = "";
  const stream = codexStream((e) => {
    if (e.type === "text") text += e.text;
  });
  for (const [id, part] of [
    ["a", "Hi"],
    ["a", "Hi!"],
    ["b", "Next."],
  ]) {
    stream.line(
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: part, id } }),
    );
  }
  expect(text).toBe("Hi!\n\nNext.");
});

it("disables declined Market servers without passing credentials or losing the built-in tools", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(child);
  const run = codex.run(
    {
      cwd: "/project",
      systemPrompt: "test",
      sessionId: null,
      prompt: "test",
      mcpUrl: "http://127.0.0.1:4321/api/mcp/turn",
      mcpServers: {
        docs: { type: "http", url: "https://example.org", headers: { Authorization: "private" } },
        executor: { type: "stdio", command: "executor", args: ["mcp"], env: {} },
      },
      approveMarket: async () => ["executor"],
    },
    () => {},
    new AbortController().signal,
  );
  await Promise.resolve();
  const args = spawn.mock.lastCall![1] as string[];
  expect(args).toContain('mcp_servers.bots.default_tools_approval_mode="approve"');
  expect(args.find((a) => a.startsWith("mcp_servers.docs="))).toContain("enabled=false");
  expect(args.find((a) => a.startsWith("mcp_servers.executor="))).toContain('command="executor"');
  expect(args.join(" ")).not.toMatch(/private|example.org/);
  child.stdout.write('{"type":"turn.completed"}\n');
  child.emit("close", 0);
  await run;
});

it("sends every Market server through the gate in a scheduled run", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(child);
  const approveMarket = vi.fn(async () => ["docs", "local"]);
  const run = codex.run(
    {
      cwd: "/project",
      approveMarket,
      model: "",
      sessionId: null,
      systemPrompt: "",
      mcpUrl: "http://app/turn",
      mcpServers: {
        docs: { type: "http", url: "http://docs/mcp", headers: {} },
        local: { type: "stdio", command: "local-server", args: [], env: {} },
      },
      prompt: "hi",
      scheduled: true,
    },
    () => {},
    new AbortController().signal,
  );
  const args: string[] = spawn.mock.lastCall![1];
  expect(args[args.indexOf("--sandbox") + 1]).toBe("read-only");
  expect(args).toContain('web_search="disabled"');
  expect(args).toContain('approval_policy="never"');
  // Called any other way, a held tool has the model poll, which spends tokens.
  expect(args).toContain(
    'features.code_mode.direct_only_tool_namespaces=["mcp__bots","mcp__docs","mcp__local"]',
  );
  // Earlier "Allow for this chat" answers don't count.
  expect(approveMarket).not.toHaveBeenCalled();
  for (const [name, target] of [
    ["docs", "mcpStdio.ts"],
    ["local", "local-server"],
  ]) {
    const config = args.find((arg) => arg.startsWith(`mcp_servers.${name}=`))!;
    expect(config).toContain(`command=${JSON.stringify(process.execPath)}`);
    expect(config).toContain(`mcpGate.ts","http://app/turn/approve","${name}"]`);
    expect(config).toContain(target);
  }
  child.stdout.write('{"type":"turn.completed"}\n');
  child.emit("close", 0);
  await run;
});
