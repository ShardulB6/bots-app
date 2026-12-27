import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { codex, codexStream } from "./codex.ts";
import { SessionUnavailable, type ProviderEvent, type Steer, type TurnRequest } from "./provider.ts";

const { spawn, execFile } = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile }));

const turn: TurnRequest = {
  cwd: "/project",
  model: "local",
  sessionId: null,
  systemPrompt: 'Role\n"Notes"',
  mcpUrl: "http://app/turn",
  mcpServers: {
    docs: { type: "http", url: "http://docs/mcp", headers: { "X-Test": "hi" } },
    local: { type: "stdio", command: "node", args: ["a b"], env: { MODE: "test" } },
  },
  prompt: "--hello",
};

// Plays Codex's side of one turn.
function start(changes: Partial<TurnRequest> = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(child);
  const events: ProviderEvent[] = [];
  const done = codex.run({ ...turn, ...changes }, (e) => events.push(e), new AbortController().signal);
  const sent: any[] = [];
  child.stdin.on("data", (data) => {
    for (const line of String(data).trim().split("\n")) sent.push(JSON.parse(line));
  });
  return {
    done,
    child,
    events,
    sent,
    args: () => spawn.mock.lastCall![1] as string[],
    say: (message: object) => child.stdout.write(JSON.stringify(message) + "\n"),
    async until(match: object) {
      await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining(match)));
      return sent.findLast((m) => Object.entries(match).every(([k, v]) => m[k] === v));
    },
    finish() {
      this.say({
        method: "turn/completed",
        params: { threadId: "id", turn: { status: "completed" } },
      });
      child.emit("close", 0);
      return done;
    },
  };
}

it.each([null, "id"])("runs a Codex turn with session %s and per-turn MCP settings", async (sessionId) => {
  const approveMarket = vi.fn(async () => ["local"]);
  const run = start({ sessionId, approveMarket });
  await run.until({ method: "initialize" });
  expect(run.args()).toEqual([
    "app-server",
    "-c",
    'mcp_servers.bots.url="http://app/turn"',
    "-c",
    "mcp_servers.bots.tool_timeout_sec=3600",
    "-c",
    'mcp_servers.bots.default_tools_approval_mode="approve"',
    // Declined, so its address and credentials stay out.
    "-c",
    'mcp_servers.docs={enabled=false,url="http://127.0.0.1"}',
    "-c",
    'mcp_servers.local={command="node",args=["a b"],env={"MODE"="test"},default_tools_approval_mode="approve"}',
  ]);
  run.say({ id: "initialize", result: {} });
  const opened = await run.until({ id: "thread" });
  expect(opened).toMatchObject({
    method: sessionId ? "thread/resume" : "thread/start",
    params: {
      cwd: "/project",
      model: "local",
      developerInstructions: 'Role\n"Notes"',
      approvalsReviewer: "user",
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
    },
  });
  expect(opened.params.threadId).toBe(sessionId ?? undefined);
  run.say({ id: "thread", result: { thread: { id: "id" } } });
  expect((await run.until({ id: "turn" })).params).toMatchObject({
    threadId: "id",
    input: [{ type: "text", text: "--hello" }],
  });
  await run.finish();
  expect(run.events).toEqual([{ type: "session", id: "id" }]);
});

it("asks about every action in a scheduled run, even ones saved as always allowed", async () => {
  const approveMarket = vi.fn(async () => ["docs", "local"]);
  const run = start({ scheduled: true, approveMarket });
  await run.until({ method: "initialize" });
  expect(approveMarket).not.toHaveBeenCalled();
  const args = run.args();
  expect(args).toContain('web_search="disabled"');
  expect(args).toContain('apps._default.default_tools_approval_mode="prompt"');
  for (const name of ["docs", "local"])
    expect(args.find((a) => a.startsWith(`mcp_servers.${name}=`))).toContain(
      'default_tools_approval_mode="prompt"',
    );
  run.say({ id: "initialize", result: {} });
  await run.until({ id: "config" });
  run.say({
    id: "config",
    result: {
      config: {
        apps: {
          mail: { enabled: true, tools: { "mail.send": { enabled: null, approval_mode: "approve" } } },
        },
        mcp_servers: { bots: { default_tools_approval_mode: "approve" }, plain: { command: "x" } },
      },
      layers: [{ name: { type: "sessionFlags" } }, { name: { type: "user", file: "/none/config.toml" } }],
    },
  });
  const { params } = await run.until({ id: "thread" });
  expect(params.sandbox).toBe("read-only");
  expect(params.config).toEqual({
    "apps.mail.tools": { "mail.send": { approval_mode: "prompt" } },
    "mcp_servers.plain.default_tools_approval_mode": "prompt",
  });
  run.say({ id: "thread", result: { thread: { id: "id" } } });
  await run.finish();
});

it("leaves out the shell in a scheduled run when saved rules could skip asking", async () => {
  const folder = mkdtempSync(join(tmpdir(), "codex-"));
  mkdirSync(join(folder, "rules"));
  writeFileSync(join(folder, "rules", "default.rules"), "");
  try {
    for (const name of [
      { type: "user", file: join(folder, "config.toml") },
      { type: "project", dotCodexFolder: folder },
    ]) {
      const run = start({ scheduled: true });
      run.say({ id: "initialize", result: {} });
      expect((await run.until({ id: "config" })).params.includeLayers).toBe(true);
      run.say({ id: "config", result: { config: {}, layers: [{ name }] } });
      const { params } = await run.until({ id: "thread" });
      expect(params.config).toEqual({ "features.shell_tool": false });
      run.say({ id: "thread", result: { thread: { id: "id" } } });
      await run.finish();
    }
  } finally {
    rmSync(folder, { recursive: true });
  }
});

it("shows the user each action and passes on their answer", async () => {
  const asked: [string, unknown][] = [];
  const replies: object[] = [];
  let allow = true;
  const stream = codexStream(() => {}, {
    ...turn,
    approve: async (title, input) => {
      asked.push([title, input]);
      return allow;
    },
  });
  const send = async (message: object) => {
    stream.line(JSON.stringify(message), (reply) => replies.push(reply));
    await new Promise((resolve) => setImmediate(resolve));
    return replies.at(-1);
  };
  const email = { to: "sam", body: "hi" };
  const mail = {
    id: 0,
    method: "mcpServer/elicitation/request",
    params: {
      serverName: "codex_apps",
      _meta: {
        codex_approval_kind: "mcp_tool_call",
        connector_name: "Gmail",
        tool_name: "gmail.send_email",
        tool_params: email,
      },
    },
  };
  expect(await send(mail)).toMatchObject({ id: 0, result: { action: "accept" } });
  allow = false;
  expect(await send({ ...mail, id: 1 })).toMatchObject({ id: 1, result: { action: "decline" } });
  const command = { command: "rm x", cwd: "/project", reason: "clean up" };
  expect(
    await send({ id: 2, method: "item/commandExecution/requestApproval", params: command }),
  ).toEqual({ id: 2, result: { decision: "decline" } });
  const changes = [{ path: "a.txt", diff: "hello" }];
  await send({ method: "item/started", params: { item: { type: "fileChange", id: "e", changes } } });
  await send({ id: 3, method: "item/fileChange/requestApproval", params: { itemId: "e" } });
  expect(asked).toEqual([
    ["gmail.send_email on Gmail", email],
    ["gmail.send_email on Gmail", email],
    ["Shell", command],
    ["Edit", { changes }],
  ]);
  // Anything else needs more than a yes or no.
  for (const [id, method] of [
    [4, "item/tool/requestUserInput"],
    [5, "mcpServer/elicitation/request"],
  ])
    expect(await send({ id, method, params: {} })).toMatchObject({ id, error: {} });
  expect(asked).toHaveLength(4);
});

function open(emit: (event: ProviderEvent) => void) {
  const stream = codexStream(emit, turn);
  const send = (message: object) => stream.line(JSON.stringify(message));
  send({ id: "thread", result: { thread: { id: "id" } } });
  const item = (stage: string, item: object, threadId = "id") =>
    send({ method: "item/" + stage, params: { threadId, item } });
  return { stream, send, item };
}

it("emits a Codex session, text and tools once, keeping reasoning private", () => {
  const events: ProviderEvent[] = [];
  const { stream, send, item } = open((e) => events.push(e));
  item("completed", { id: "0", type: "reasoning", summary: ["hidden"] });
  item("started", { id: "1", type: "agentMessage", text: "" });
  const delta = { threadId: "id", itemId: "1", delta: "Hi" };
  send({ method: "item/agentMessage/delta", params: delta });
  item("completed", { id: "1", type: "agentMessage", text: "Hi!" });
  item("completed", { id: "2", type: "agentMessage", text: "Next." });
  for (const stage of ["started", "completed"])
    item(stage, { id: "3", type: "commandExecution", command: "pwd" });
  item("completed", { id: "4", type: "mcpToolCall", tool: "bot_notes", arguments: {} });
  item("completed", { id: "5", type: "agentMessage", text: "From a sub-agent" }, "other");
  send({ method: "turn/completed", params: { threadId: "other", turn: { status: "completed" } } });
  expect(stream.finished).toBe(false);
  send({ method: "turn/completed", params: { threadId: "id", turn: { status: "completed" } } });
  stream.finish();
  expect(events).toEqual([
    { type: "session", id: "id" },
    { type: "text", text: "Hi" },
    { type: "text", text: "!" },
    { type: "text", text: "\n\nNext." },
    { type: "tool", name: "Shell", input: "pwd" },
    { type: "tool", name: "bot_notes", input: {} },
  ]);
});

it("rejects incomplete, failed and unavailable Codex turns", async () => {
  const { stream, send } = open(() => {});
  expect(() => stream.finish()).toThrow("without a result");
  const failed = { status: "failed", error: { message: "offline" } };
  expect(() => send({ method: "turn/completed", params: { threadId: "id", turn: failed } })).toThrow(
    "offline",
  );
  const run = start({ sessionId: "gone", mcpServers: {} });
  const rejected = expect(run.done).rejects.toThrow(SessionUnavailable);
  await run.until({ method: "initialize" });
  run.say({ id: "thread", error: { code: -32600, message: "no rollout found for thread id gone" } });
  await vi.waitFor(() => expect(run.child.stdout.destroyed).toBe(true));
  run.child.emit("close", null);
  await rejected;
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

it("reports once when Codex summarizes the thread", async () => {
  const run = start({ sessionId: "id" });
  run.say({ id: "thread", result: { thread: { id: "id" } } });
  await run.until({ id: "turn" });
  const item = { type: "contextCompaction", id: "c" };
  for (const method of ["item/started", "item/completed"])
    run.say({ method, params: { threadId: "id", item } });
  run.say({ method: "item/completed", params: { threadId: "sub-agent", item } });
  await run.finish();
  expect(run.events.slice(1)).toEqual([{ type: "notice", notice: "summarized" }]);
});

it("sends a message into the running Codex turn, and leaves it when Codex refuses", async () => {
  let steer!: Steer;
  const run = start({ onSteerable: (s) => (steer = s) });
  run.say({ id: "thread", result: { thread: { id: "id" } } });
  const { clientUserMessageId } = (await run.until({ id: "turn" })).params;
  const item = (item: object, method = "item/completed") =>
    run.say({ method, params: { threadId: "id", turnId: "t1", item } });
  expect(steer).toBeUndefined();
  item({ type: "userMessage", id: "0", clientId: clientUserMessageId }, "item/started");
  await vi.waitFor(() => expect(steer).toBeDefined());
  item({ type: "agentMessage", id: "1", text: "First." });
  steer({ id: "a", text: "Also this" });
  expect((await run.until({ method: "turn/steer" })).params).toEqual({
    threadId: "id",
    expectedTurnId: "t1",
    clientUserMessageId: "a",
    input: [{ type: "text", text: "Also this", text_elements: [] }],
  });
  run.say({ id: "steer", result: { turnId: "t1" } });
  for (const method of ["item/started", "item/completed"])
    item({ type: "userMessage", id: "2", clientId: "a" }, method);
  item({ type: "agentMessage", id: "3", text: "Second." });
  steer({ id: "b", text: "Too late" });
  run.say({ id: "steer", error: { code: -32600, message: "no active turn to steer" } });
  await run.finish();
  expect(run.events.slice(1)).toEqual([
    { type: "text", text: "First." },
    { type: "steered", id: "a" },
    { type: "text", text: "Second." },
  ]);
});

it("does not offer to send into a turn when Codex leaves out message IDs", async () => {
  const onSteerable = vi.fn();
  const run = start({ onSteerable });
  run.say({ id: "thread", result: { thread: { id: "id" } } });
  await run.until({ id: "turn" });
  run.say({ id: "turn", result: { turn: { id: "t1" } } });
  const item = { type: "userMessage", id: "0" };
  run.say({ method: "item/started", params: { threadId: "id", turnId: "t1", item } });
  await run.finish();
  expect(onSteerable).not.toHaveBeenCalled();
});
