import Database from "better-sqlite3";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_BOT_NOTES_CHARS, type BotFolder } from "../shared/bots.ts";
import type { ChatBot, ChatEvent, Project, Workspace } from "../shared/chat.ts";
import { createApp } from "./app.ts";
import { BOT_NOTES_TOOL } from "./botPrompt.ts";
import { openDb } from "./db.ts";
import { fake } from "./providers/fake.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function tempDirectory() {
  const dir = mkdtempSync(join(tmpdir(), "bots-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function start(filename = ":memory:") {
  const db = openDb(filename);
  const run = vi.fn(fake.run);
  const notesDir = join(filename === ":memory:" ? tempDirectory() : dirname(filename), "notes");
  const { app, close } = createApp(db, { ...fake, run }, notesDir);
  cleanup.push(close);
  const request = (path: string, data = {}) =>
    app.request("/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  const post = (path: string, data = {}) => request("bots" + path, data);
  async function add<T>(path: string, data: object) {
    const res = await request(path, data);
    expect(res.status).toBe(201);
    return (await res.json()) as T;
  }
  async function create() {
    const res = await post("", { name: "Atlas", role: "reviewer", model: "test" });
    expect(res.status).toBe(201);
    return (await res.json()) as ChatBot;
  }
  async function subscribe(id: string) {
    const res = await app.request(`/api/bots/${id}/events`);
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    cleanup.push(() => {
      void reader.cancel();
    });
    return async () => {
      const { value } = await reader.read();
      return JSON.parse(value!.slice("data: ".length)) as ChatEvent;
    };
  }
  return { app, db, run, create, post, request, add, subscribe, close, notesDir };
}

it("streams text and tool calls, then restores history and resumes after a restart", async () => {
  const filename = join(tempDirectory(), "chat.sqlite");
  const first = start(filename);
  const bot = await first.create();
  const read = await first.subscribe(bot.id);
  expect(await read()).toEqual({ history: [] });
  expect((await first.post(`/${bot.id}/messages`, { prompt: "Hello" })).status).toBe(202);
  expect(await read()).toMatchObject({ turn: { status: "running", prompt: "Hello" } });
  expect(await read()).toMatchObject({ turn: { status: "running", parts: [{ text: "Checking…\n" }] } });
  let event: ChatEvent;
  do {
    event = await read();
  } while ("turn" in event && event.turn.status === "running");
  if (!("turn" in event)) throw new Error("Expected a completed turn");
  expect(event).toMatchObject({
    turn: {
      status: "done",
      parts: [
        { type: "text", text: "Checking…\n" },
        { type: "tool", name: "Echo", input: { prompt: "Hello" } },
        { type: "text", text: "Echo: Hello" },
      ],
    },
  });
  const chat = first.db.currentChat(bot.id)!;
  expect(chat.sessionId).toBeTruthy();
  const expired = await first.app.request(first.run.mock.calls[0][0].mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
  });
  expect(expired.status).toBe(404);
  first.close();

  const second = start(filename);
  expect(second.db.bots()).toEqual([bot]);
  const reconnect = await second.subscribe(bot.id);
  expect(await reconnect()).toEqual({ history: [event.turn] });
  await second.post(`/${bot.id}/messages`, { prompt: "Again" });
  expect(second.run.mock.calls[0][0]).toMatchObject({
    sessionId: chat.sessionId,
    cwd: bot.cwd,
    model: "test",
    systemPrompt: expect.stringContaining("Atlas, the user's reviewer"),
  });
  await second.post(`/${bot.id}/stop`);
  await vi.waitFor(() => expect(second.db.history(chat.id).at(-1)?.status).toBe("stopped"));
  expect((await second.post(`/${bot.id}/new`)).status).toBe(204);
  expect(second.db.currentChat(bot.id)?.sessionId).toBeNull();
  expect(second.db.history(chat.id)).toHaveLength(2);
  expect(second.db.history(second.db.currentChat(bot.id)!.id)).toEqual([]);
});

it("prevents overlapping turns and only stops the requested bot", async () => {
  const { post, create, db, run } = start();
  const a = await create();
  const b = await create();
  const send = (bot: ChatBot) => post(`/${bot.id}/messages`, { prompt: "hello" });
  await send(a);
  await send(b);
  expect((await send(a)).status).toBe(409);
  expect((await post(`/${a.id}/new`)).status).toBe(409);
  await post(`/${a.id}/stop`);
  expect(run.mock.calls[0][2].aborted).toBe(true);
  expect(run.mock.calls[1][2].aborted).toBe(false);
  await vi.waitFor(() => expect(db.history(db.currentChat(b.id)!.id)[0].status).toBe("done"));
});

it("persists a provider failure and recovers an interrupted turn on startup", async () => {
  const filename = join(tempDirectory(), "chat.sqlite");
  const { create, post, run, db, close } = start(filename);
  const bot = await create();
  run.mockRejectedValueOnce(new Error("No login"));
  await post(`/${bot.id}/messages`, { prompt: "Hello" });
  const chat = db.currentChat(bot.id)!;
  db.start(chat.id, "Interrupted");
  close();
  expect(start(filename).db.history(chat.id)).toMatchObject([
    { status: "error", error: "No login" },
    { status: "stopped", prompt: "Interrupted" },
  ]);
});

it("rejects empty input and missing folders before running a provider", async () => {
  const { create, post, run } = start();
  expect((await post("", { name: " " })).status).toBe(400);
  expect((await post("", { name: "Atlas", cwd: "./package.json" })).status).toBe(400);
  expect((await post(`/${(await create()).id}/messages`, { prompt: " " })).status).toBe(400);
  expect(run).not.toHaveBeenCalled();
});

it("rejects other hosts and cross-origin requests to the local app", async () => {
  const { app } = start();
  expect((await app.request("http://example.org/api/bots")).status).toBe(403);
  const res = await app.request("/api/bots", {
    method: "POST",
    headers: { origin: "https://example.org", "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Atlas" }),
  });
  expect(res.status).toBe(403);
});

it("keeps existing bots and chats unfiled when upgrading the old schema", () => {
  const filename = join(tempDirectory(), "old.sqlite");
  const old = new Database(filename);
  old.exec(`
    CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT, role TEXT, model TEXT, provider TEXT, cwd TEXT);
    CREATE TABLE chats (id INTEGER PRIMARY KEY, botId TEXT, sessionId TEXT);
    INSERT INTO bots VALUES ('old', 'Atlas', '', 'test', 'fake', '/old/path');
    INSERT INTO chats VALUES (1, 'old', 'session');
  `);
  old.close();
  const { db } = start(filename);
  expect(db.bots()[0]).toMatchObject({
    name: "Atlas",
    cwd: "/old/path",
    projectId: undefined,
    folderId: undefined,
  });
  expect(db.currentChat("old")).toEqual({ id: 1, sessionId: "session" });
});

it("persists the sidebar, runs bots in their project, and keeps chats when reorganizing", async () => {
  const cwd = tempDirectory();
  const filename = join(cwd, "chat.sqlite");
  const first = start(filename);
  const project = await first.add<Project>("projects", { cwd, name: "Orbit" });
  const folder = await first.add<BotFolder>("folders", { name: "Review", projectId: project.id });
  const direct = await first.add<ChatBot>("bots", { name: "A", projectId: project.id, cwd: "/ignored" });
  const nested = await first.add<ChatBot>("bots", { name: "B", folderId: folder.id, cwd: "/ignored" });
  expect(direct.cwd).toBe(cwd);
  expect(nested.cwd).toBe(cwd);
  first.close();

  const { app, run, db, request, post } = start(filename);
  const workspace = (await (await app.request("/api/bots")).json()) as Workspace;
  expect(workspace).toMatchObject({ projects: [project], folders: [folder], bots: [direct, nested] });
  expect((await post(`/${nested.id}/messages`, { prompt: "Check" })).status).toBe(202);
  expect(run.mock.calls[0][0].cwd).toBe(cwd);
  const chat = db.currentChat(nested.id)!;
  expect((await post(`/${nested.id}/location`, { projectId: project.id })).status).toBe(409);
  await post(`/${nested.id}/stop`);
  await vi.waitFor(() => expect(db.history(chat.id)[0].status).toBe("stopped"));

  expect((await request(`folders/${folder.id}/rename`, { name: "Tests" })).status).toBe(204);
  expect(db.folders()[0].name).toBe("Tests");
  expect((await request(`folders/${folder.id}/remove`)).status).toBe(204);
  expect(db.bots()[1]).toMatchObject({ projectId: project.id, folderId: undefined, cwd });
  expect(db.currentChat(nested.id)).toEqual(chat);
  expect(db.history(chat.id)[0].prompt).toBe("Check");
});

it("moves bots between projects and keeps both direct and nested bots on project removal", async () => {
  const { add, post, db, request } = start();
  const a = await add<Project>("projects", { cwd: tempDirectory() });
  const b = await add<Project>("projects", { cwd: tempDirectory() });
  const folder = await add<BotFolder>("folders", { projectId: b.id, name: "Design" });
  const bot = await add<ChatBot>("bots", { name: "Pixel", projectId: a.id });
  const chat = db.currentChat(bot.id);
  await add<ChatBot>("bots", { name: "Bridge", projectId: b.id });
  expect((await post(`/${bot.id}/location`, { folderId: folder.id })).status).toBe(200);
  expect(db.bots()[0]).toMatchObject({ projectId: undefined, folderId: folder.id, cwd: b.cwd });
  expect((await request(`projects/${b.id}/remove`)).status).toBe(204);
  expect(db.projects()).toEqual([a]);
  expect(db.folders()).toEqual([]);
  expect(db.bots()).toHaveLength(2);
  for (const saved of db.bots()) {
    expect(saved).toMatchObject({ cwd: b.cwd, projectId: undefined, folderId: undefined });
  }
  expect(db.currentChat(bot.id)).toEqual(chat);
});

it("rejects invalid directories, duplicate paths, and invalid bot locations", async () => {
  const { db, request, post, add } = start();
  expect((await request("projects", { cwd: "./package.json" })).status).toBe(400);
  expect((await request("projects", { cwd: " " })).status).toBe(400);
  const project = await add<Project>("projects", { cwd: "." });
  expect((await request("projects", { cwd: process.cwd() })).status).toBe(409);
  expect((await request("folders", { name: "Missing", projectId: "missing" })).status).toBe(404);
  expect((await request("folders", { name: " ", projectId: project.id })).status).toBe(400);
  expect((await post("", { name: "X", folderId: "missing" })).status).toBe(400);
  expect((await post("", { name: "X", projectId: "missing" })).status).toBe(400);
  expect((await post("", { name: "X", projectId: project.id, folderId: "wrong" })).status).toBe(400);
  expect((await post("", { name: "X", folderId: 42 })).status).toBe(400);
  expect(db.bots()).toEqual([]);
});

it("keeps a bot's Markdown across new chats, moves and restarts, and sends it only to that bot", async () => {
  const dir = tempDirectory();
  const filename = join(dir, "bots.sqlite");
  const first = start(filename);
  const bot = await first.create();
  const other = await first.create();
  const path = `/${bot.id}/notes`;
  const notes = "# Review\n\n- Run tests  \n- Preserve indentation\n";
  expect(await (await first.app.request("/api/bots" + path)).json()).toEqual({ notes: "" });
  expect((await first.post(path, { notes })).status).toBe(200);
  expect(readFileSync(join(first.notesDir, bot.id + ".md"), "utf8")).toBe(notes);
  const project = await first.add<Project>("projects", { cwd: dir });
  await first.post(`/${bot.id}/location`, { projectId: project.id });
  await first.post(`/${bot.id}/new`);
  first.close();

  const second = start(filename);
  expect(await (await second.app.request("/api/bots" + path)).json()).toEqual({ notes });
  expect(await (await second.app.request(`/api/bots/${other.id}/notes`)).json()).toEqual({ notes: "" });
  await second.post(`/${bot.id}/messages`, { prompt: "Review" });
  await second.post(`/${other.id}/messages`, { prompt: "Review" });
  expect(second.run.mock.calls[0][0].systemPrompt).toContain(notes);
  expect(second.run.mock.calls[1][0].systemPrompt).not.toContain(notes);
});

it("validates editor writes, protects newer edits, and clears the file on empty notes", async () => {
  const { app, post, create, notesDir } = start();
  const path = `/${(await create()).id}/notes`;
  const notes = "x".repeat(MAX_BOT_NOTES_CHARS);
  expect((await post("/missing/notes", { notes })).status).toBe(404);
  expect((await post(path, { notes })).status).toBe(200);
  expect((await post(path, { notes: notes + "x" })).status).toBe(400);
  expect((await post(path, { notes: null })).status).toBe(400);
  expect((await post(path, {})).status).toBe(400);
  expect((await post(path, { notes: "", previous: "stale" })).status).toBe(409);
  expect(await (await app.request("/api/bots" + path)).json()).toEqual({ notes });
  expect((await post(path, { notes: "", previous: notes })).status).toBe(200);
  expect(readdirSync(notesDir)).toEqual([]);
});

it("exposes only bot_notes to the active turn and refreshes notes on resume", async () => {
  const { app, run, create, post, db } = start();
  const bot = await create();
  const other = await create();
  const path = `/${bot.id}`;
  await post(path + "/notes", { notes: "Before" });
  await post(path + "/messages", { prompt: "Remember this for later" });
  const { mcpUrl } = run.mock.calls[0][0];
  const rpc = (method: string, params = {}, id: number | null = 1) =>
    app.request(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: id ?? undefined, method, params }),
    });
  const call = async (args: object) =>
    (await rpc("tools/call", { name: "bot_notes", arguments: args })).json();
  expect(await (await rpc("initialize", { protocolVersion: "2025-06-18" })).json()).toMatchObject({
    id: 1,
    result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
  });
  expect((await rpc("notifications/initialized", {}, null)).status).toBe(202);
  expect(await (await rpc("tools/list")).json()).toMatchObject({ result: { tools: [BOT_NOTES_TOOL] } });
  const response = (notes: string) => ({
    result: { content: [{ type: "text", text: JSON.stringify({ bot: bot.name, notes }) }] },
  });
  expect(await call({})).toMatchObject(response("Before"));
  expect(await call({ notes: "" })).toMatchObject(response(""));
  expect(await call({ notes: "# After" })).toMatchObject(response("# After"));
  expect(await call({ notes: "overwrite", botId: other.id })).toMatchObject({ error: { code: -32602 } });
  expect(await call({ notes: null })).toMatchObject({ error: { code: -32602 } });
  expect(await call({ notes: "x".repeat(MAX_BOT_NOTES_CHARS + 1) })).toMatchObject({
    result: { isError: true },
  });
  expect(await call({})).toMatchObject(response("# After"));
  expect(await (await app.request(`/api/bots/${other.id}/notes`)).json()).toEqual({ notes: "" });
  expect(await (await app.request("/api/bots" + path + "/notes")).json()).toEqual({ notes: "# After" });

  const chat = db.currentChat(bot.id)!;
  await post(path + "/stop");
  await vi.waitFor(() => expect(db.history(chat.id)[0].status).toBe("stopped"));
  await post(path + "/messages", { prompt: "Continue" });
  const next = run.mock.calls[1][0];
  expect(next.sessionId).toBe(chat.sessionId);
  expect(next.systemPrompt).toContain("# After");
  expect(next.systemPrompt).not.toContain("Before");
  expect(next.mcpUrl).not.toBe(mcpUrl);
  expect((await rpc("tools/list")).status).toBe(404);
});
