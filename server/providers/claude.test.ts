import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { claude, claudeStream } from "./claude.ts";
import type { ProviderEvent, Steer } from "./provider.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

it("resumes the saved session and sends the message on stdin", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(child);
  const { signal } = new AbortController();
  const emit = vi.fn();
  const reply = claude.run(
    {
      cwd: "/project",
      model: "test",
      sessionId: "saved",
      systemPrompt: "You are Atlas.",
      mcpUrl: "http://127.0.0.1:4321/api/mcp/turn",
      mcpServers: {
        docs: { type: "http", url: "http://localhost:4313/mcp", headers: { "X-Test": "hi" } },
        local: { type: "stdio", command: "node", args: ["a b"], env: { MODE: "test" } },
      },
      prompt: "--help\nHello",
    },
    emit,
    signal,
  );
  expect(spawn).toHaveBeenCalledWith(
    "claude",
    [
      "-p",
      "--verbose",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--permission-mode",
      "acceptEdits",
      "--input-format",
      "stream-json",
      "--permission-prompt-tool",
      "stdio",
      "--append-system-prompt",
      "You are Atlas.",
      "--system-prompt-snapshot",
      "off",
      "--mcp-config",
      JSON.stringify({
        mcpServers: {
          docs: { type: "http", url: "http://localhost:4313/mcp", headers: { "X-Test": "hi" } },
          local: { type: "stdio", command: "node", args: ["a b"], env: { MODE: "test" } },
          bots: { type: "http", url: "http://127.0.0.1:4321/api/mcp/turn" },
        },
      }),
      "--allowedTools",
      "mcp__bots__bot_notes",
      "mcp__bots__bot_message",
      "mcp__bots__bot_schedule",
      "mcp__bots__bot_history",
      "--model",
      "test",
      "--resume",
      "saved",
    ],
    { cwd: "/project" },
  );
  expect(JSON.parse(child.stdin.read().toString())).toMatchObject({
    type: "user",
    message: { role: "user", content: "--help\nHello" },
  });
  child.stdout.write('{"type":"result","subtype":"success","result":"Hi"}\n');
  child.emit("close", 0);
  await reply;
  expect(emit).toHaveBeenCalledWith({ type: "text", text: "Hi" });
});

it("reads Claude's stream without repeating partial text or nested tool replies", () => {
  const events: ProviderEvent[] = [];
  const stream = claudeStream((event) => events.push(event));
  const send = (record: unknown) => stream.line(JSON.stringify(record));
  send({ type: "system", subtype: "init", session_id: "session" });
  for (const text of ["Look", "ing"]) {
    send({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
  }
  send({
    type: "assistant",
    message: {
      content: [
        { type: "text", text: "Looking" },
        { type: "tool_use", name: "Read", input: { file_path: "SPEC.md" } },
      ],
    },
  });
  send({
    type: "assistant",
    parent_tool_use_id: "nested",
    message: { content: [{ type: "text", text: "Hidden" }] },
  });
  send({ type: "assistant", message: { content: [{ type: "text", text: "Found it" }] } });
  send({ type: "result", subtype: "success", result: "Found it" });
  stream.finish();
  expect(events).toEqual([
    { type: "session", id: "session" },
    { type: "text", text: "Look" },
    { type: "text", text: "ing" },
    { type: "tool", name: "Read", input: { file_path: "SPEC.md" } },
    { type: "text", text: "Found it" },
  ]);
});

it("reports unsuccessful or incomplete responses", () => {
  const stream = claudeStream(() => {});
  expect(() => stream.line('{"type":"result","is_error":true,"result":"Sign in"}')).toThrow("Sign in");
  expect(() => stream.finish()).toThrow("without a result");
});

it.each([true, false])("returns a one-time Claude Market tool decision (%s)", async (allow) => {
  const respond = vi.fn();
  const approve = vi.fn(async () => allow);
  const stream = claudeStream(() => {}, { approve });
  const input = { query: "example" };
  stream.line(
    JSON.stringify({
      type: "control_request",
      request_id: "req",
      request: { subtype: "can_use_tool", tool_name: "mcp__docs__search", input },
    }),
    respond,
  );
  await Promise.resolve();
  expect(approve).toHaveBeenCalledWith("mcp__docs__search", input);
  expect(respond).toHaveBeenCalledWith({
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "req",
      response: allow
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: expect.any(String) },
    },
  });
});

it("directs Claude questions to chat without treating a permission click as an answer", async () => {
  const approve = vi.fn();
  const respond = vi.fn();
  claudeStream(() => {}, { approve }).line(
    JSON.stringify({
      type: "control_request",
      request_id: "q",
      request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input: { questions: [] } },
    }),
    respond,
  );
  await Promise.resolve();
  expect(approve).not.toHaveBeenCalled();
  expect(respond.mock.calls[0][0].response.response).toMatchObject({
    behavior: "deny",
    message: expect.stringContaining("chat"),
  });
});

it("asks before every action in a scheduled run, whatever the user's settings allow", async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValueOnce(child);
  const run = claude.run(
    { cwd: "/project", model: "", sessionId: null, systemPrompt: "", mcpUrl: "http://x", prompt: "hi", scheduled: true },
    () => {},
    new AbortController().signal,
  );
  const args: string[] = spawn.mock.lastCall![1];
  expect(args[args.indexOf("--permission-mode") + 1]).toBe("manual");
  expect(args).toContain("--setting-sources=");
  expect(JSON.parse(args[args.indexOf("--settings") + 1]).permissions.ask).toContain("Bash");
  child.stdout.write('{"type":"result","subtype":"success","result":"ok"}\n');
  child.emit("close", 0);
  await run;
});

it("reports when Claude summarizes the conversation", () => {
  const emit = vi.fn();
  claudeStream(emit).line('{"type":"system","subtype":"compact_boundary","compact_metadata":{}}');
  expect(emit.mock.calls).toEqual([[{ type: "notice", notice: "summarized" }]]);
});

// Shapes recorded from Claude Code 2.1.346.
function steerable() {
  const events: ProviderEvent[] = [];
  const respond = vi.fn();
  let steer!: Steer;
  const stream = claudeStream((e) => events.push(e), {
    promptId: "prompt",
    onSteerable: (s) => (steer = s),
  });
  const send = (record: object) => stream.line(JSON.stringify(record), respond);
  const lifecycle = (command_uuid: string, state: string) =>
    send({ type: "command_lifecycle", command_uuid, state });
  const text = (text: string) => {
    send({ type: "stream_event", event: { delta: { type: "text_delta", text } } });
    send({ type: "assistant", message: { content: [{ type: "text", text }] } });
  };
  const result = () => send({ type: "result", subtype: "success", result: "done" });
  expect(steer).toBeUndefined();
  lifecycle("prompt", "started");
  return { stream, events, respond, steer, lifecycle, text, result };
}

it("waits for Claude to read and answer a message sent while it was writing", () => {
  const { stream, events, respond, steer, lifecycle, text, result } = steerable();
  text("First.");
  steer({ id: "a", text: "Also this" });
  expect(respond).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "user",
      uuid: "a",
      priority: "next",
      message: { role: "user", content: "Also this" },
    }),
  );
  lifecycle("a", "queued");
  result();
  expect(stream.finished).toBe(false);
  lifecycle("a", "started");
  text("Second.");
  lifecycle("a", "completed");
  expect(stream.finished).toBe(false);
  result();
  expect(stream.finished).toBe(true);
  steer({ id: "late", text: "Too late" });
  expect(respond).toHaveBeenCalledTimes(1);
  expect(events).toEqual([
    { type: "text", text: "First." },
    { type: "steered", id: "a" },
    { type: "text", text: "Second." },
  ]);
});

it("finishes when Claude reads a message mid-turn or drops it", () => {
  const read = steerable();
  read.steer({ id: "a", text: "Also this" });
  read.lifecycle("a", "started");
  read.text("Both.");
  read.result();
  expect(read.stream.finished).toBe(true);

  const dropped = steerable();
  dropped.text("First.");
  dropped.steer({ id: "a", text: "Also this" });
  dropped.result();
  dropped.lifecycle("a", "cancelled");
  expect(dropped.stream.finished).toBe(true);
  expect(dropped.events).toEqual([{ type: "text", text: "First." }]);
});
