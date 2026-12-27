import { executorDraft } from "../web/market/mcpServerForm.ts";
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MAX_BOT_NOTES_CHARS, type BotFolder } from "../shared/bots.ts";
import {
  applyUpdate,
  type ChatBot,
  type ChatEvent,
  type HistoryEvent,
  type Project,
  type Workspace,
  type LiveUpdate,
  type Snapshot,
} from "../shared/chat.ts";
import { createApp } from "./app.ts";
import { BOT_HISTORY_TOOL, BOT_MESSAGE_TOOL, BOT_NOTES_TOOL, BOT_SCHEDULE_TOOL } from "./botPrompt.ts";
import { openDb } from "./db.ts";
import { nextRun } from "./schedules.ts";
import { fake } from "./providers/fake.ts";
import { SessionUnavailable } from "./providers/provider.ts";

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
  const other = vi.fn(fake.run);
  const dataDir = filename === ":memory:" ? tempDirectory() : dirname(filename);
  const notesDir = join(dataDir, "notes");
  const workspacesDir = join(dataDir, "workspaces");
  const { app, close, runDue } = createApp(
    db,
    [
      { ...fake, run },
      { ...fake, id: "other", name: "Other", run: other },
    ],
    { notesDir, workspacesDir },
  );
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
  async function create(name = "Atlas") {
    const res = await post("", { name, cwd: tempDirectory(), role: "reviewer", model: "test" });
    expect(res.status).toBe(201);
    return (await res.json()) as ChatBot;
  }
  async function subscribe(id: string) {
    const res = await app.request("/api/live");
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    cleanup.push(() => {
      void reader.cancel();
    });
    const snapshot: Snapshot = await (await app.request("/api/snapshot?bot=" + id)).json();
    let initial = true;
    return async (): Promise<ChatEvent> => {
      if (initial) {
        initial = false;
        return { history: snapshot.history };
      }
      for (;;) {
        const { value } = await reader.read();
        const update: LiveUpdate = JSON.parse(value!.slice("data: ".length));
        if ("botId" in update && update.botId === id && update.version > snapshot.version)
          return update.event;
      }
    };
  }
  return { app, db, run, other, create, post, request, add, subscribe, close, runDue, notesDir, workspacesDir };
}

it("streams text and tool calls, then restores history and resumes after a restart", async () => {
  const filename = join(tempDirectory(), "chat.sqlite");
  const first = start(filename);
  const bot = await first.create();
  const read = await first.subscribe(bot.id);
  expect(await read()).toEqual({ history: [] });
  expect((await first.post(`/${bot.id}/messages`, { prompt: "Hello" })).status).toBe(202);
  expect(await read()).toMatchObject({ turn: { status: "running", prompt: "Hello" } });
  expect(await read()).toMatchObject({ delta: { parts: [{ text: "Checking…\n" }] } });
  let event: ChatEvent;
  do {
    event = await read();
  } while ("delta" in event || ("turn" in event && event.turn.status === "running"));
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
  const b = await create("Beta");
  const send = (bot: ChatBot) => post(`/${bot.id}/messages`, { prompt: "hello" });
  await send(a);
  await send(b);
  expect((await send(a)).status).toBe(202);
  expect(run).toHaveBeenCalledTimes(2);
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

it("keeps existing folders at the top level and allows one level of subfolders per project", async () => {
  const filename = join(tempDirectory(), "old.sqlite");
  const old = new Database(filename);
  old.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, cwd TEXT UNIQUE);
    CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT, projectId TEXT REFERENCES projects(id));
    INSERT INTO projects VALUES ('a', 'Orbit', '/old/path');
    INSERT INTO folders VALUES ('parent', 'Design', 'a');
  `);
  old.close();
  const { db, add, request } = start(filename);
  expect(db.folders()[0]).toMatchObject({ name: "Design", parentId: null });
  const draft = { projectId: "a", parentId: "parent", name: "Icons" };
  const child = await add<BotFolder>("folders", draft);
  const other = await add<Project>("projects", { name: "Other" });
  expect((await request("folders", { ...draft, parentId: child.id })).status).toBe(400);
  expect((await request("folders", { ...draft, parentId: "missing" })).status).toBe(404);
  expect((await request("folders", { ...draft, projectId: other.id })).status).toBe(404);
  expect(db.folders()).toHaveLength(2);
});

it("preserves subfolder contents and sessions when removing either level", async () => {
  const filename = join(tempDirectory(), "chat.sqlite");
  const first = start(filename);
  const project = await first.add<Project>("projects", { name: "Orbit" });
  const projectId = project.id;
  const parent = await first.add<BotFolder>("folders", { projectId, name: "Design" });
  const nested = { projectId, parentId: parent.id };
  const a = await first.add<BotFolder>("folders", { ...nested, name: "Icons" });
  const b = await first.add<BotFolder>("folders", { ...nested, name: "Logos" });
  const bot = await first.add<ChatBot>("bots", { name: "Pixel", folderId: a.id });
  const group = await first.add<ChatBot>("bots", { name: "Studio", members: [bot.id], folderId: b.id });
  first.db.setSession(first.db.currentChat(bot.id)!.id, "existing");
  first.close();

  const { db, request, post } = start(filename);
  expect(db.folders()).toEqual([parent, a, b]);
  expect((await request(`folders/${a.id}/remove`)).status).toBe(204);
  expect(db.bots()[0]).toMatchObject({ folderId: parent.id, cwd: project.cwd });
  expect((await request(`folders/${parent.id}/remove`)).status).toBe(204);
  expect(db.folders()).toEqual([{ ...b, parentId: null }]);
  expect(db.bots()[0]).toMatchObject({ projectId, folderId: undefined });
  expect(db.bots()[1]).toMatchObject({ id: group.id, folderId: b.id, cwd: project.cwd });
  expect((await post(`/${bot.id}/location`, { folderId: b.id })).status).toBe(200);
  expect(db.currentChat(bot.id)?.sessionId).toBe("existing");
});

it("moves bots between projects and keeps both direct and nested bots on project removal", async () => {
  const { add, post, db, request } = start();
  const a = await add<Project>("projects", { cwd: tempDirectory() });
  const b = await add<Project>("projects", { cwd: tempDirectory() });
  const parent = await add<BotFolder>("folders", { projectId: b.id, name: "Design" });
  const folder = await add<BotFolder>("folders", { projectId: b.id, parentId: parent.id, name: "UI" });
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

it("creates a folder in app storage for a named project and shares it with the project's bots", async () => {
  const { add, request, workspacesDir } = start();
  const name = "../My Project";
  const project = await add<Project>("projects", { name });
  expect(project.name).toBe(name);
  expect(dirname(project.cwd)).toBe(workspacesDir);
  expect(readdirSync(project.cwd)).toEqual([]);
  const bot = await add<ChatBot>("bots", { name: "Atlas", projectId: project.id });
  expect(bot.cwd).toBe(project.cwd);
  const file = join(project.cwd, "work.txt");
  writeFileSync(file, "saved work");
  expect((await request(`projects/${project.id}/remove`)).status).toBe(204);
  expect(readFileSync(file, "utf8")).toBe("saved work");
  const next = await add<Project>("projects", { name });
  expect(next.cwd).not.toBe(project.cwd);
});

it("keeps whole Unicode characters when shortening workspace directory names", async () => {
  const { add } = start();
  const prefix = "a".repeat(47) + "𠀀";
  const project = await add<Project>("projects", { name: prefix + "more" });
  expect(basename(project.cwd).startsWith(prefix + "-")).toBe(true);
});

it("does not fall back to another directory when app storage is unavailable", async () => {
  const { db, request, workspacesDir } = start();
  writeFileSync(workspacesDir, "blocked");
  expect((await request("projects", { name: "Orbit" })).status).toBe(500);
  expect((await request("bots", { name: "Atlas" })).status).toBe(500);
  expect(db.projects()).toEqual([]);
  expect(db.bots()).toEqual([]);
});

it("requires a name for app storage and never creates a missing external folder", async () => {
  const { db, request } = start();
  const parent = tempDirectory();
  const cwd = join(parent, "missing");
  expect((await request("projects", { name: " " })).status).toBe(400);
  expect((await request("projects", { name: "Example", cwd })).status).toBe(400);
  expect((await request("bots", { name: "Atlas", cwd })).status).toBe(400);
  expect(readdirSync(parent)).toEqual([]);
  expect(db.projects()).toEqual([]);
  expect(db.bots()).toEqual([]);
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
  const other = await first.create("Other");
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

it("exposes the bot tools to the active turn and refreshes notes on resume", async () => {
  const { app, run, create, post, db } = start();
  const bot = await create();
  const other = await create("Other");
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
  expect(await (await rpc("tools/list")).json()).toMatchObject({
    result: { tools: [BOT_NOTES_TOOL, BOT_MESSAGE_TOOL, BOT_SCHEDULE_TOOL, BOT_HISTORY_TOOL] },
  });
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

async function callTool(
  app: ReturnType<typeof start>["app"],
  url: string,
  args: object,
  name = "bot_message",
) {
  const res = await app.request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as {
    error?: { code: number };
    result: { content: { text: string }[]; isError?: boolean };
  };
}

it("restores the selected lead, keeps a separate group session, and delegates into the member's chat", async () => {
  const filename = join(tempDirectory(), "bots.sqlite");
  const initial = start(filename);
  const member = await initial.add<ChatBot>("bots", {
    name: "Scout",
    model: "worker",
    provider: "other",
    cwd: tempDirectory(),
  });
  const lead = await initial.create();
  const group = await initial.add<ChatBot>("bots", {
    name: "Crew",
    members: [lead.id, member.id],
    role: "the launch",
    model: "ignored",
    cwd: tempDirectory(),
  });
  for (const [name, botIds] of Object.entries({
    global: null,
    personal: [lead.id],
    team: [group.id],
    worker: [member.id],
  })) {
    await initial.add("market", { draft: { ...executorDraft("cli"), name }, botIds });
  }
  await initial.post(`/${lead.id}/notes`, { notes: "Team conventions" });
  await initial.post(`/${member.id}/notes`, { notes: "Private to Scout" });
  initial.db.setSession(initial.db.currentChat(lead.id)!.id, "lead-solo");
  initial.db.setSession(initial.db.currentChat(member.id)!.id, "scout-session");
  initial.close();

  const { db, app, post, run, other, subscribe } = start(filename);
  expect(db.bots().at(-1)).toEqual(group);
  const history = (id: string) => db.history(db.currentChat(id)!.id);
  const read = await subscribe(member.id);
  await read();
  run.mockImplementationOnce(async (request, emit) => {
    emit({ type: "session", id: "crew-session" });
    const { result } = await callTool(app, request.mcpUrl, { bot: " sCoUt ", message: "Review" });
    const answer = JSON.parse(result.content[0].text);
    emit({ type: "text", text: `${answer.bot} says ${answer.reply}` });
  });
  expect((await post(`/${group.id}/messages`, { prompt: "Prepare" })).status).toBe(202);
  expect(await read()).toMatchObject({ turn: { prompt: "Review", sender: "Crew", status: "running" } });
  await vi.waitFor(() => expect(history(group.id)[0].status).toBe("done"));
  const [[leader]] = run.mock.calls;
  const [[worker]] = other.mock.calls;
  expect(Object.keys(leader.mcpServers!)).toEqual(["global", "personal", "team"]);
  expect(Object.keys(worker.mcpServers!)).toEqual(["global", "worker"]);
  expect(leader).toMatchObject({
    model: lead.model,
    cwd: group.cwd,
    sessionId: null,
    prompt: "Prepare",
  });
  expect(leader.systemPrompt).toContain(
    'Atlas, the user\'s reviewer, leading the "Crew" group chat about the launch with Scout',
  );
  expect(leader.systemPrompt).toContain("Team conventions");
  expect(leader.systemPrompt).not.toContain("Private to Scout");
  expect(worker).toMatchObject({ model: "worker", cwd: member.cwd, sessionId: "scout-session" });
  expect(worker.systemPrompt).toContain("Private to Scout");
  expect(worker.systemPrompt).toContain("Crew");
  expect(history(group.id)[0].parts).toEqual([
    { type: "text", text: "Scout says Checking…\n\nEcho: Review" },
  ]);
  expect(history(member.id)[0]).toMatchObject({ sender: "Crew", prompt: "Review", status: "done" });
  expect(history(lead.id)).toEqual([]);
  expect(db.currentChat(lead.id)?.sessionId).toBe("lead-solo");
  expect(db.currentChat(group.id)?.sessionId).toBe("crew-session");
});

it("messages a group by name, shares the lead's notes, and reports cycles and stopped turns", async () => {
  const { app, add, create, run, post } = start();
  const caller = await add<ChatBot>("bots", { cwd: tempDirectory(), name: "Bridge" });
  const lead = await create();
  const group = await add<ChatBot>("bots", { name: "Crew", members: [lead.id, caller.id] });
  await post(`/${caller.id}/messages`, { prompt: "Wait for the team's report" });
  const origin = run.mock.calls[0][0].mcpUrl;
  const pending = callTool(app, origin, { bot: "Crew", message: "Report" });
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  const active = run.mock.calls[1][0];
  expect(active.systemPrompt).toContain('leading the "Crew"');
  const cycle = await callTool(app, active.mcpUrl, { bot: "Bridge", message: "Ask again" });
  expect(cycle.result).toMatchObject({
    isError: true,
    content: [{ text: "Bridge is already replying." }],
  });
  await callTool(app, active.mcpUrl, { notes: "Remember this" }, "bot_notes");
  for (const id of [lead.id, group.id]) {
    expect(await (await app.request(`/api/bots/${id}/notes`)).json()).toEqual({
      notes: "Remember this",
    });
  }
  await post(`/${group.id}/stop`);
  expect((await pending).result.isError).toBe(true);
  expect(run.mock.calls[0][2].aborted).toBe(false);
});

it("rejects empty, duplicate, unknown, nested, and other-project group members", async () => {
  const { post, add, create } = start();
  const lead = await create();
  const group = await add<ChatBot>("bots", { name: "Crew", members: [lead.id] });
  const project = await add<Project>("projects", { cwd: "." });
  for (const members of [[], [lead.id, lead.id], ["missing"], [group.id], "bad", [null]]) {
    expect((await post("", { name: "Invalid", members })).status).toBe(400);
  }
  expect((await post("", { name: "Invalid", projectId: project.id, members: [lead.id] })).status).toBe(
    400,
  );
});

it("rejects bad tool arguments, self-messages and ambiguous targets without spawning another turn", async () => {
  const { app, db, create, add, run, post } = start();
  const bot = await add<ChatBot>("bots", { cwd: tempDirectory(), name: "Sender" });
  const legacy = await create();
  db.createBot({ ...legacy, id: crypto.randomUUID(), name: "aTLAS" });
  await post(`/${bot.id}/messages`, { prompt: "Send" });
  const call = (args: object) => callTool(app, run.mock.calls[0][0].mcpUrl, args);
  for (const args of [
    {},
    { bot: "Atlas", message: " " },
    { bot: "Atlas", message: "x".repeat(120001) },
    { bot: "Atlas", message: "Hi", extra: true },
  ]) {
    expect((await call(args)).error?.code).toBe(-32602);
  }
  for (const bot of ["sender", "Missing", "Atlas"]) {
    expect((await call({ bot, message: "Hi" })).result.isError).toBe(true);
  }
  expect(run).toHaveBeenCalledTimes(1);
});

it("persists ACP commands, rejects invalid providers and protects agents in use", async () => {
  const file = join(tempDirectory(), "chat.db");
  const first = start(file);
  expect((await first.request("providers", { name: "Bad", command: [] })).status).toBe(400);
  expect(
    (await first.post("", { name: "Mistake", cwd: tempDirectory(), provider: "missing" })).status,
  ).toBe(400);
  const command = [join(tempDirectory(), "absent"), "a b"];
  const agent = await first.add<{ id: string }>("providers", { name: "Local", command });
  const bot = await first.add<ChatBot>("bots", {
    cwd: tempDirectory(),
    name: "Bot",
    provider: agent.id,
  });
  first.close();
  const { app, request, post } = start(file);
  const workspace = (await (await app.request("/api/bots")).json()) as Workspace;
  expect(workspace.providers).toContainEqual({ id: agent.id, name: "Local", command });
  expect(await (await app.request("/api/providers/" + agent.id + "/status")).json()).toMatchObject({
    state: "missing",
  });
  const remove = "providers/" + agent.id + "/remove";
  expect((await request(remove)).status).toBe(409);
  expect((await post("/" + bot.id + "/provider", { provider: "fake" })).status).toBe(204);
  expect((await request(remove)).status).toBe(204);
});

it("switches a lead and its groups together without passing old session IDs to another provider", async () => {
  const { db, create, add, post, other } = start();
  const lead = await create();
  const group = await add<ChatBot>("bots", { name: "Crew", members: [lead.id] });
  for (const bot of [lead, group]) db.setSession(db.currentChat(bot.id)!.id, "old");
  const chatId = db.currentChat(group.id)!.id;
  await add("market", { draft: executorDraft("cli"), botIds: null });
  db.approveServers(chatId, db.servers());
  const past = db.start(chatId, "private to the first provider");
  db.save({ ...past, status: "done" });
  const change = "/" + lead.id + "/provider";
  expect((await post(change, { provider: "fake", model: "new" })).status).toBe(204);
  expect(db.currentChat(group.id)?.sessionId).toBe("old");
  expect(db.approvedServers(chatId)).toEqual(["executor"]);
  expect((await post(change, { provider: "other", model: "test2" })).status).toBe(204);
  expect(db.approvedServers(chatId)).toEqual([]);
  for (const bot of db.bots()) {
    expect(bot).toMatchObject({ provider: "other", model: "test2" });
    expect(db.currentChat(bot.id)?.sessionId).toBeNull();
  }
  await post("/" + group.id + "/messages", { prompt: "Hello" });
  expect(other.mock.calls[0][0]).toMatchObject({ model: "test2", sessionId: null });
  expect(db.history(chatId)).toHaveLength(2);
  expect(other.mock.calls[0][0]).toMatchObject({ prompt: "Hello" });
  expect(other.mock.calls[0][0].recap?.()).toBe("");
  expect((await post(change, { provider: "fake" })).status).toBe(409);
  await post("/" + group.id + "/stop");
});

it("saves avatar changes and the automatic choice across restarts", async () => {
  const file = join(tempDirectory(), "bots.db");
  const first = start(file);
  const bot = await first.add<ChatBot>("bots", { cwd: tempDirectory(), name: "Scout", avatar: "Glim" });
  const path = `/${bot.id}/avatar`;
  expect(first.db.bots()[0].avatar).toBe("Glim");
  expect((await first.post(path, { avatar: "unknown" })).status).toBe(400);
  expect((await first.post(path, { avatar: "Bean" })).status).toBe(204);
  first.close();
  const second = start(file);
  expect(second.db.bots()[0].avatar).toBe("Bean");
  expect((await second.post(path, { avatar: null })).status).toBe(204);
  expect(second.db.bots()[0].avatar).toBeUndefined();
});

it("validates Market drafts and preserves disabled status on edit and restart", async () => {
  const file = join(tempDirectory(), "bots.db");
  const { request, db, close } = start(file);
  const draft = {
    ...executorDraft("cli"),
    name: "local",
    commandLine: 'node "path with spaces" --flag',
    variables: [{ name: "MODE", value: "test" }],
  };
  for (const name of ["bots", "Bad", "a.b", ""]) {
    expect((await request("market", { draft: { ...draft, name }, botIds: null })).status).toBe(400);
  }
  for (const body of [
    { draft, botIds: [] },
    { draft, botIds: ["bad"] },
    { draft: {}, botIds: null },
    { draft: { ...executorDraft("app"), url: "http://?" }, botIds: null },
  ])
    expect((await request("market", body)).status).toBe(400);
  expect((await request("market", { draft, botIds: null })).status).toBe(201);
  expect((await request("market", { draft, botIds: null })).status).toBe(400);
  expect(db.servers()[0].transport).toEqual({
    type: "stdio",
    command: "node",
    args: ["path with spaces", "--flag"],
    env: { MODE: "test" },
  });
  await request("market/local/enabled", { enabled: false });
  const edited = await request("market", {
    draft: executorDraft("app"),
    previous: "local",
    botIds: null,
  });
  expect(edited.status).toBe(200);
  close();
  const second = start(file);
  expect(await (await second.app.request("/api/market")).json()).toEqual([
    {
      name: "executor",
      botIds: null,
      enabled: false,
      transport: { type: "http", url: "http://127.0.0.1:4312/mcp", headers: {} },
    },
  ]);
  expect((await second.request("market/executor/remove")).status).toBe(204);
  expect(second.db.servers()).toEqual([]);
});

it("updates the available servers between turns of the same chat", async () => {
  const { create, post, request, run, db } = start();
  const bot = await create();
  const turn = async () => {
    run.mockImplementationOnce(async (_, emit) => emit({ type: "session", id: "saved" }));
    await post(`/${bot.id}/messages`, { prompt: "hi" });
    return run.mock.calls.at(-1)![0];
  };
  expect((await turn()).mcpServers).toEqual({});
  await request("market", { draft: executorDraft("cli"), botIds: null });
  expect(await turn()).toMatchObject({
    sessionId: "saved",
    mcpServers: { executor: { command: "executor" } },
  });
  await request("market/executor/enabled", { enabled: false });
  expect((await turn()).mcpServers).toEqual({});
  expect(db.history(db.currentChat(bot.id)!.id)).toHaveLength(3);
});

it("edits names and roles without changing identity, notes or the ongoing session", async () => {
  const file = join(tempDirectory(), "settings.sqlite");
  const first = start(file);
  const bot = await first.create();
  const group = await first.add<ChatBot>("bots", { name: "Team", members: [bot.id] });
  const path = "/" + bot.id + "/settings";
  const chat = first.db.currentChat(bot.id)!;
  first.db.setSession(chat.id, "session");
  await first.post("/" + bot.id + "/notes", { notes: "Keep this" });
  for (const bad of [
    { name: "  ", role: "ok" },
    { name: "Atlas", role: 5 },
  ])
    expect((await first.post(path, bad)).status).toBe(400);
  expect(first.db.bots()[0]).toEqual(bot);
  const result = await first.post(path, {
    name: "  Sage  ",
    role: "  editor  ",
    provider: "other",
    members: ["oops"],
  });
  expect(await result.json()).toEqual({ ...bot, name: "Sage", role: "editor" });
  await first.post("/" + group.id + "/settings", { name: "Writers", role: "release notes" });
  first.close();
  const { post, db, run } = start(file);
  expect(db.bots()[1]).toEqual({ ...group, name: "Writers", role: "release notes" });
  run.mockImplementation(async () => {});
  await post("/" + bot.id + "/messages", { prompt: "first" });
  expect(run.mock.calls[0][0]).toMatchObject({
    sessionId: "session",
    systemPrompt: expect.stringContaining("You are Sage, the user's editor"),
  });
  expect(run.mock.calls[0][0].systemPrompt).toContain("Keep this");
  await post("/" + group.id + "/messages", { prompt: "second" });
  expect(run.mock.calls[1][0].systemPrompt).toContain(
    'Sage, the user\'s editor, leading the "Writers" group chat about release notes',
  );
  await post(path, { name: "Sage", role: " " });
  expect(db.bots()[0].role).toBe("");
});

it("deletes a bot with its current and earlier chats, leaving other bots and notes alone", async () => {
  const file = join(tempDirectory(), "archive.sqlite");
  const first = start(file);
  const bot = await first.create();
  const path = "/" + bot.id;
  const earlier = first.db.currentChat(bot.id)!;
  const old = first.db.start(earlier.id, "Earlier");
  first.db.save({ ...old, status: "done" });
  await first.post(path + "/new");
  const latest = first.db.currentChat(bot.id)!;
  first.db.setSession(latest.id, "preserve");
  const recent = first.db.start(latest.id, "Latest");
  first.db.save({ ...recent, status: "done", parts: [{ type: "text", text: "Reply" }] });
  first.db.append(recent.id, [{ type: "text", text: "chunk" }]);
  first.db.setSchedule(bot.id, { message: "Check", everyHours: 5, nextRun: Date.now() + 1e8 });
  await first.request("bots" + path + "/notes", { notes: "Keep me" });
  const beta = await first.create("Beta");
  const kept = first.db.start(first.db.currentChat(beta.id)!.id, "Kept");
  first.db.save({ ...kept, status: "done" });
  expect(await (await first.post(path + "/remove")).json()).toMatchObject([{ id: beta.id }]);
  first.close();
  const { db, app, post, notesDir } = start(file);
  expect(db.bots().map((b) => b.id)).toEqual([beta.id]);
  expect(readFileSync(join(notesDir, bot.id + ".md"), "utf8")).toBe("Keep me");
  const raw = new Database(file, { readonly: true });
  const count = (table: string) => raw.prepare(`SELECT count(*) AS n FROM ${table}`).get();
  for (const [table, n] of Object.entries({ bots: 1, chats: 1, turns: 1, turnChunks: 0, schedules: 0 }))
    expect([table, count(table)]).toEqual([table, { n }]);
  raw.close();
  expect(db.currentChat(bot.id)).toBeUndefined();
  expect(db.history(db.currentChat(beta.id)!.id)[0].prompt).toBe("Kept");
  expect(db.archives()).toEqual([]);
  expect((await app.request("/api/bots" + path + "/notes")).status).toBe(404);
  expect((await app.request("/api/snapshot?bot=" + bot.id)).status).toBe(404);
  for (const suffix of ["/new", "/remove", "/messages", "/settings"])
    expect((await post(path + suffix, { prompt: "Hello", name: "Bad", role: "" })).status).toBe(404);
  const again = await post("", { name: "Atlas", cwd: tempDirectory() });
  const created = (await again.json()) as ChatBot;
  expect(created.id).not.toBe(bot.id);
  expect(db.history(db.currentChat(created.id)!.id)).toEqual([]);
});

it("promotes a remaining lead, deletes empty groups and narrows Market access", async () => {
  const { db, create, post, request, add, other } = start();
  const lead = await create();
  const scout = await add<ChatBot>("bots", {
    cwd: tempDirectory(),
    name: "Scout",
    provider: "other",
    model: "small",
  });
  const crew = await add<ChatBot>("bots", { name: "Crew", members: [lead.id, scout.id] });
  const solo = await add<ChatBot>("bots", { name: "Solo", members: [lead.id] });
  const team = await add<ChatBot>("bots", { name: "Team", members: [scout.id, lead.id] });
  const crewChat = db.currentChat(crew.id)!;
  const turn = db.start(crewChat.id, "Before");
  db.save({ ...turn, status: "done" });
  db.save({ ...db.start(db.currentChat(lead.id)!.id, "Newest message"), status: "done" });
  db.setSession(crewChat.id, "old-lead");
  db.setSession(db.currentChat(team.id)!.id, "same-lead");
  await add("market", { draft: executorDraft("cli"), botIds: [lead.id, solo.id] });
  await add("market", {
    draft: { ...executorDraft("cli"), name: "shared" },
    botIds: [crew.id, lead.id],
  });
  // The dialog must have named every group that goes too.
  const before = db.bots();
  const refused = await post("/" + lead.id + "/remove", { groups: [crew.id] });
  expect([refused.status, (await refused.json()).error]).toEqual([409, expect.stringContaining("Solo")]);
  expect(db.bots()).toEqual(before);
  await post("/" + lead.id + "/remove", { groups: [solo.id] });
  expect(db.bots()).toEqual([
    scout,
    { ...crew, members: [scout.id], provider: "other", model: "small" },
    { ...team, members: [scout.id] },
  ]);
  expect(db.currentChat(solo.id)).toBeUndefined();
  expect(db.currentChat(crew.id)?.sessionId).toBeNull();
  expect(db.history(crewChat.id)).toHaveLength(1);
  expect(db.currentChat(team.id)?.sessionId).toBe("same-lead");
  expect(db.servers()).toMatchObject([
    { enabled: false, botIds: [] },
    { enabled: true, botIds: [crew.id] },
  ]);
  expect((await request("market/executor/enabled", { enabled: true })).status).toBe(400);
  other.mockImplementation(async () => {});
  await post("/" + crew.id + "/messages", { prompt: "After" });
  const [requestToScout] = other.mock.calls[0];
  expect(requestToScout.systemPrompt).toContain("You are Scout");
  // The new lead is not shown what the old one said.
  expect(requestToScout.prompt).toBe("After");
  // It reuses the turn ID freed by the deleted lead, and must still count as new.
  expect(db.allHistory(crew.id).map((turn) => turn.prompt)).toEqual(["After"]);
  expect(Object.keys(requestToScout.mcpServers!)).toEqual(["shared"]);
  await post("/" + crew.id + "/remove");
  expect(db.bots().map((b) => b.id)).toEqual([scout.id, team.id]);
  expect(db.currentChat(scout.id)).toBeDefined();
});

it("refuses deletion while a bot or affected group is replying", async () => {
  const { db, create, post, add } = start();
  const bot = await create();
  const group = await add<ChatBot>("bots", { name: "Busy", members: [bot.id] });
  for (const id of [bot.id, group.id]) {
    await post("/" + id + "/messages", { prompt: "Working" });
    expect((await post("/" + bot.id + "/remove")).status).toBe(409);
    expect(db.bots()).toEqual([bot, group]);
    await post("/" + id + "/stop");
    await vi.waitFor(() => expect(db.history(db.currentChat(id)!.id)[0].status).toBe("stopped"));
  }
  expect((await post("/" + bot.id + "/remove", { groups: [group.id] })).status).toBe(200);
});

it("does not open or delete another bot's archive when its chat ID is reused", async () => {
  const { app, create, post, request, db } = start();
  const say = (id: string) =>
    db.save({ ...db.start(db.currentChat(id)!.id, "Private"), status: "done" });
  const old = await create();
  const { id } = db.currentChat(old.id)!;
  await post(`/${old.id}/remove`);
  const beta = await create("Beta");
  expect(db.currentChat(beta.id)!.id).toBe(id);
  say(beta.id);
  await post(`/${beta.id}/new`);
  expect((await app.request(`/api/archives/${id}?bot=${old.id}`)).status).toBe(404);
  expect((await request(`archives/${id}/remove`, { botId: old.id })).status).toBe(404);
  expect((await request(`archives/${id}/remove`)).status).toBe(404);
  expect(db.archives()).toMatchObject([{ id, botId: beta.id }]);
});

it("gives new unfiled bots separate folders in app storage and keeps them across restarts", async () => {
  const filename = join(tempDirectory(), "chat.sqlite");
  const { add, workspacesDir, close } = start(filename);
  const a = await add<ChatBot>("bots", { name: "Atlas" });
  const b = await add<ChatBot>("bots", { name: "/tmp/Scout" });
  expect(dirname(a.cwd)).toBe(workspacesDir);
  expect(dirname(b.cwd)).toBe(workspacesDir);
  expect(b.cwd).not.toBe(a.cwd);
  expect(readdirSync(a.cwd)).toEqual([]);
  const group = await add<ChatBot>("bots", { name: "Crew", members: [a.id, b.id] });
  expect(group.cwd).toBe(a.cwd);
  close();
  expect(start(filename).db.bots().map((bot) => bot.cwd)).toEqual([a.cwd, b.cwd, a.cwd]);
});

it("validates explicitly chosen working folders for unfiled bots", async () => {
  const { post, db } = start();
  for (const cwd of ["", "  ", 123, "./package.json"]) {
    const result = await post("", { name: "Alone", cwd });
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: "Choose an existing working folder." });
  }
  expect(db.bots()).toEqual([]);
  const cwd = tempDirectory();
  expect(await (await post("", { name: "Alone", cwd })).json()).toMatchObject({ cwd });
  expect(readdirSync(cwd)).toEqual([]);
});
it("enforces active bot and group names", async () => {
  const { create, post, add } = start();
  const atlas = await create();
  const other = await create("Other");
  expect((await post("", { name: " atlas " })).status).toBe(409);
  const group = await add<ChatBot>("bots", { name: "Crew", members: [atlas.id] });
  expect((await post("/" + atlas.id + "/settings", { name: "ATLAS", role: "" })).status).toBe(200);
  expect((await post("/" + other.id + "/settings", { name: "crew", role: "" })).status).toBe(409);
  await post("/" + group.id + "/remove");
  expect((await post("", { name: "crew", cwd: tempDirectory() })).status).toBe(201);
});

it("keeps members in their project and resets context only when the lead or directory changes", async () => {
  const { create, add, post, db } = start();
  const a = await create();
  const b = await create("Member");
  const project = await add<Project>("projects", { cwd: tempDirectory() });
  const group = await add<ChatBot>("bots", { name: "Crew", members: [a.id, b.id] });
  const chat = db.currentChat(a.id)!;
  const groupChat = db.currentChat(group.id)!;
  await add("market", { draft: executorDraft("cli"), botIds: null });
  db.approveServers(groupChat.id, db.servers());
  db.approveServers(chat.id, db.servers());
  db.setSession(groupChat.id, "old-lead");
  db.setSession(chat.id, "old");
  db.save({ ...db.start(chat.id, "past"), status: "done" });
  const move = (bot: ChatBot, body: object) => post("/" + bot.id + "/location", body);
  expect((await move(a, { cwd: a.cwd })).status).toBe(200);
  expect(db.currentChat(a.id)?.sessionId).toBe("old");
  for (const bot of [a, group]) expect((await move(bot, { projectId: project.id })).status).toBe(409);
  const settings = (members: string[]) =>
    post("/" + group.id + "/settings", { name: "Crew", role: "", members });
  expect((await settings([b.id])).status).toBe(200);
  expect(db.currentChat(group.id)?.sessionId).toBeNull();
  expect(db.approvedServers(groupChat.id)).toEqual([]);
  expect(db.approvedServers(chat.id)).toEqual(["executor"]);
  expect((await move(a, { projectId: project.id })).status).toBe(200);
  expect(db.approvedServers(chat.id)).toEqual([]);
  expect((await settings([a.id])).status).toBe(400);
  expect(db.currentChat(a.id)?.sessionId).toBeNull();
  expect(db.history(chat.id, true)).toEqual([]);
  expect(db.history(chat.id)).toHaveLength(1);
});

it("streams a keepalive and stops delegated turns without stopping unrelated work", async () => {
  const { app, create, post, add, run, db } = start();
  run.mockImplementation(
    async (_req, _emit, signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
  );
  const a = await create();
  const b = await create("Member");
  const c = await create("Other");
  const group = await add<ChatBot>("bots", { name: "Crew", members: [a.id, b.id] });
  for (const bot of [group, c]) await post("/" + bot.id + "/messages", { prompt: "hello" });
  const res = await app.request(run.mock.calls[0][0].mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "bot_message", arguments: { bot: b.name, message: "Help" } },
    }),
  });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toContain(": waiting");
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
  const nested = callTool(app, run.mock.calls[2][0].mcpUrl, { bot: a.name, message: "More help" });
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(4));
  await post("/" + group.id + "/stop");
  expect((await reader.read()).value).toContain("Member was stopped");
  expect((await nested).result.isError).toBe(true);
  const status = (bot: ChatBot) => db.history(db.currentChat(bot.id)!.id)[0].status;
  expect([group, b, a, c].map(status)).toEqual(["stopped", "stopped", "stopped", "running"]);
  await post("/" + c.id + "/stop");
});

it("offers one-time approvals and rejects pending requests on Stop", async () => {
  const { app, request, create, post, run } = start();
  const bot = await create();
  const decisions: boolean[] = [];
  run.mockImplementation(async (req) => {
    decisions.push(await req.approve!("Shell", { command: "pwd" }));
    decisions.push(await req.approve!("Other", {}));
  });
  const snapshot = async () => (await app.request("/api/snapshot?bot=" + bot.id)).json();
  await post("/" + bot.id + "/messages", { prompt: "hi" });
  const first = (await snapshot()).approvals[0];
  expect(first).toMatchObject({ bot: "Atlas", cwd: bot.cwd, title: "Shell", input: { command: "pwd" } });
  const path = "approvals/" + first.id;
  expect((await request(path, { allow: "yes" })).status).toBe(400);
  expect((await request(path, { allow: true, forChat: true })).status).toBe(400);
  expect((await request(path, { allow: true })).status).toBe(204);
  expect((await request(path, { allow: true })).status).toBe(404);
  expect((await snapshot()).approvals[0].title).toBe("Other");
  await post("/" + bot.id + "/stop");
  expect(decisions).toEqual([true, false]);
  expect(await snapshot()).toMatchObject({
    approvals: [],
    running: [],
    history: [{ status: "stopped" }],
  });
});

it("remembers only approved Market servers in the current chat across restarts", async () => {
  const file = join(tempDirectory(), "chat.sqlite");
  let server = start(file);
  const bot = await server.create();
  const other = await server.create("Scout");
  const decisions: string[][] = [];
  async function turn(id = bot.id) {
    server.run.mockImplementationOnce(async (req) => {
      decisions.push(await req.approveMarket!());
    });
    expect((await server.post("/" + id + "/messages", { prompt: "hi" })).status).toBe(202);
    const snapshot: Snapshot = await (await server.app.request("/api/snapshot")).json();
    return snapshot.approvals[0];
  }
  const answer = async (id: string, allow: boolean, forChat = false) => {
    const result = await server.request("approvals/" + id, { allow, forChat });
    expect(result.status).toBe(204);
  };
  await server.request("market", { draft: executorDraft("cli"), botIds: null });
  const first = await turn();
  expect(first).toMatchObject({ canAllowForChat: true, input: ["executor"] });
  await answer(first.id, true);
  await answer((await turn()).id, true, true);
  server.close();
  server = start(file);
  expect(await turn()).toBeUndefined();
  expect(decisions).toEqual([["executor"], ["executor"], ["executor"]]);
  await answer((await turn(other.id)).id, false);
  expect(decisions.at(-1)).toEqual([]);

  const draft = { ...executorDraft("cli"), name: "docs", commandLine: "docs" };
  await server.request("market", { draft, botIds: null });
  const added = await turn();
  expect(added.input).toEqual(["docs"]);
  await answer(added.id, false);
  expect(decisions.at(-1)).toEqual(["executor"]);
  await server.request("market/docs/remove");
  await server.post("/" + bot.id + "/new");
  const fresh = await turn();
  expect(fresh.input).toEqual(["executor"]);
  await answer(fresh.id, false);
});

it("revokes saved Market approvals on edits and ignores stale grants", async () => {
  const { db, request, create } = start();
  const chat = db.currentChat((await create()).id)!;
  await request("market", { draft: executorDraft("cli"), botIds: null });
  const original = db.servers();
  db.approveServers(chat.id, original);
  expect(db.approvedServers(chat.id)).toEqual(["executor"]);
  await request("market", { previous: "executor", draft: executorDraft("app"), botIds: null });
  expect(db.approvedServers(chat.id)).toEqual([]);
  db.approveServers(chat.id, original);
  expect(db.approvedServers(chat.id)).toEqual([]);
  db.approveServers(chat.id, db.servers());
  await request("market/executor/enabled", { enabled: false });
  await request("market/executor/enabled", { enabled: true });
  expect(db.approvedServers(chat.id)).toEqual([]);
});

it("recovers streamed chunks on restart and opens only archived chats in the archive", async () => {
  const file = join(tempDirectory(), "chat.sqlite");
  const first = start(file);
  const bot = await first.create();
  const chat = first.db.currentChat(bot.id)!;
  const turn = first.db.start(chat.id, "question");
  for (const text of ["part", "ial"]) first.db.append(turn.id, [{ type: "text", text }]);
  first.close();
  const { app, post, db } = start(file);
  const path = `/api/archives/${chat.id}?bot=${bot.id}`;
  expect((await app.request(path)).status).toBe(404);
  await post("/" + bot.id + "/new");
  expect(await (await app.request(path)).json()).toMatchObject([
    { prompt: "question", status: "stopped", parts: [{ text: "partial" }] },
  ]);
  expect(await (await app.request("/api/archives")).json()).toMatchObject([
    { id: chat.id, count: 1, prompt: "question" },
  ]);
  const current = db.currentChat(bot.id)!;
  await post("/" + bot.id + "/new");
  expect(db.currentChat(bot.id)).toEqual(current);
  db.newChat(bot.id); // Older versions could create empty archives.
  expect(await (await app.request("/api/archives")).json()).toMatchObject([{ id: chat.id }]);
});

it("permanently deletes only archived chats, without exposing or hiding other messages", async () => {
  const { app, create, post, request, db, run, other } = start();
  const bot = await create();
  const say = (prompt: string) => {
    const turn = db.start(db.currentChat(bot.id)!.id, prompt);
    db.append(turn.id, [{ type: "text", text: "partial" }]);
    return turn.id;
  };
  const texts = () => db.allHistory(bot.id).map((t) => t.prompt);
  const old = db.currentChat(bot.id)!;
  say("for the first agent");
  await post(`/${bot.id}/new`);
  const switched = db.currentChat(bot.id)!;
  say("also for the first agent");
  await post(`/${bot.id}/provider`, { provider: "other" });
  say("for the second agent");
  const remove = (id: number | string) => request(`archives/${id}/remove`, { botId: bot.id });
  expect((await remove(switched.id)).status).toBe(404);
  expect((await remove("x")).status).toBe(404);
  await post(`/${bot.id}/new`);
  expect(texts()).toEqual(["for the second agent"]);

  // This chat held both the provider boundary and the highest turn ID.
  expect((await remove(switched.id)).status).toBe(204);
  expect((await remove(switched.id)).status).toBe(404);
  expect((await app.request(`/api/archives/${switched.id}?bot=${bot.id}`)).status).toBe(404);
  expect(await (await app.request("/api/archives")).json()).toMatchObject([{ id: old.id }]);
  expect(texts()).toEqual([]);
  say("after deleting");
  expect(texts()).toEqual(["after deleting"]);
  expect(db.history(db.currentChat(bot.id)!.id, true)).toHaveLength(1);

  expect(run).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
});

it("restarts a lost session from recent messages, and keeps the session after other errors", async () => {
  const { create, post, db, run } = start();
  const bot = await create();
  const chat = db.currentChat(bot.id)!;
  db.setSession(chat.id, "saved");
  const past = db.start(chat.id, "Use Postgres");
  db.save({ ...past, status: "done", parts: [{ type: "text", text: "Noted" }] });
  const last = () => db.history(chat.id).at(-1)!;
  const send = async (prompt: string) => {
    await post("/" + bot.id + "/messages", { prompt });
    await vi.waitFor(() => expect(last().status).not.toBe("running"), 5000);
  };
  run.mockRejectedValueOnce(new Error("offline"));
  await send("failed");
  expect(db.currentChat(bot.id)?.sessionId).toBe("saved");

  run.mockRejectedValueOnce(new SessionUnavailable("expired"));
  await send("Which database?");
  expect(run.mock.calls[1][0]).toMatchObject({ sessionId: "saved", prompt: "Which database?" });
  const { sessionId, prompt } = run.mock.calls[2][0];
  expect(sessionId).toBeNull();
  expect(prompt).toMatch(/User: Use Postgres\nYou: Noted\n\nNew message:\n\nWhich database\?$/);
  expect(prompt).not.toContain("failed");
  expect(last()).toMatchObject({ prompt: "Which database?", status: "done" });
  expect(last().parts[0]).toEqual({ type: "notice", notice: "recap" });

  await send("Thanks");
  expect(run.mock.calls[3][0]).toMatchObject({
    sessionId: db.currentChat(bot.id)!.sessionId,
    prompt: "Thanks",
  });
  expect(last().parts[0].type).toBe("text");
});

it("sends the recap again if the fresh session fails before the agent answers", async () => {
  const { create, post, db, run } = start();
  const bot = await create();
  const chat = db.currentChat(bot.id)!;
  db.setSession(chat.id, "saved");
  db.save({ ...db.start(chat.id, "Use Postgres"), status: "done" });
  const last = () => db.history(chat.id).at(-1)!;
  run.mockRejectedValueOnce(new SessionUnavailable("expired"));
  run.mockImplementationOnce(async (_, emit) => {
    emit({ type: "session", id: "empty" });
    throw new Error("offline");
  });
  await post(`/${bot.id}/messages`, { prompt: "First try" });
  await vi.waitFor(() => expect(last()).toMatchObject({ status: "error", parts: [] }));
  expect(db.currentChat(bot.id)?.sessionId).toBeNull();
  await post(`/${bot.id}/messages`, { prompt: "Second try" });
  await vi.waitFor(() => expect(last().status).toBe("done"), 5000);
  expect(run.mock.calls[2][0].prompt).toContain("Use Postgres");
  expect(last().parts[0]).toEqual({ type: "notice", notice: "recap" });
  expect(db.currentChat(bot.id)?.sessionId).toBeTruthy();
});

it("does not retry once the saved session has opened, even if nothing was shown", async () => {
  const { create, post, db, run } = start();
  const bot = await create();
  const chat = db.currentChat(bot.id)!;
  db.setSession(chat.id, "saved");
  run.mockImplementationOnce(async (_, emit) => {
    emit({ type: "session", id: "saved" });
    throw new SessionUnavailable("thread not found");
  });
  await post(`/${bot.id}/messages`, { prompt: "Deploy" });
  await vi.waitFor(() => expect(db.history(chat.id)[0].status).toBe("error"));
  expect(run).toHaveBeenCalledTimes(1);
});

it("does not repeat a turn whose session was lost after the agent acted", async () => {
  const { create, post, db, run } = start();
  const bot = await create();
  const chat = db.currentChat(bot.id)!;
  db.setSession(chat.id, "saved");
  run.mockImplementationOnce(async (_, emit) => {
    emit({ type: "tool", name: "Bash", input: "deploy" });
    throw new SessionUnavailable("expired");
  });
  await post("/" + bot.id + "/messages", { prompt: "Deploy" });
  await vi.waitFor(() => expect(db.history(chat.id)[0].error).toContain("fresh session"));
  expect(run).toHaveBeenCalledTimes(1);
  expect(db.currentChat(bot.id)?.sessionId).toBeNull();
});

it("lets a bot search its own chats, archived ones included, but not past a provider switch", async () => {
  const { app, create, post, db, run, other: second } = start();
  const bot = await create();
  const beta = await create("Beta");
  const say = (id: string, prompt: string) => {
    const turn = db.start(db.currentChat(id)!.id, prompt);
    db.save({ ...turn, status: "done", parts: [{ type: "text", text: "ok" }] });
  };
  say(bot.id, "The database is MySQL");
  await post(`/${bot.id}/new`);
  say(bot.id, "Now the database is Postgres");
  say(bot.id, "Lunch at noon");
  say(beta.id, "database secret");
  await post(`/${bot.id}/messages`, { prompt: "which one?" });
  const search = async (url: string, args: object) =>
    JSON.parse((await callTool(app, url, args, "bot_history")).result.content[0].text);
  const { mcpUrl } = run.mock.calls[0][0];
  expect((await search(mcpUrl, { query: "DATABASE" })).turns).toMatchObject([
    { chat: "archived", from: "User", message: "The database is MySQL", reply: "ok" },
    { chat: "current", message: "Now the database is Postgres" },
  ]);
  const { turns } = await search(mcpUrl, {});
  expect(turns).toHaveLength(3);
  expect((await search(mcpUrl, { before: turns[1].turn })).turns).toEqual([turns[0]]);
  for (const bad of [{ query: 1 }, { before: "1" }, { bot: "Beta" }])
    expect((await callTool(app, mcpUrl, bad, "bot_history")).error?.code).toBe(-32602);
  await post(`/${bot.id}/stop`);
  await vi.waitFor(async () =>
    expect((await post(`/${bot.id}/provider`, { provider: "other" })).status).toBe(204),
  );
  // The boundary must survive a new chat, which starts without one of its own.
  await post(`/${bot.id}/new`);
  await post(`/${bot.id}/messages`, { prompt: "which one?" });
  expect((await search(second.mock.calls[0][0].mcpUrl, {})).turns).toEqual([]);
  await post(`/${bot.id}/stop`);
});

it("continues a live snapshot with just the new text after a large tool call", async () => {
  const { create, app, run, post } = start();
  const bot = await create();
  const stream = await app.request("/api/live");
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  cleanup.push(() => {
    void reader.cancel();
  });
  async function nextDelta() {
    while (true) {
      const { value } = await reader.read();
      const event: LiveUpdate = JSON.parse(value!.slice("data: ".length));
      if ("event" in event && "delta" in event.event) return event;
    }
  }
  run.mockImplementation(async (_, emit, signal) => {
    emit({ type: "tool", name: "Write", input: "x".repeat(100_000) });
    emit({ type: "text", text: "hello" });
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  });
  await post("/" + bot.id + "/messages", { prompt: "hi" });
  const first = await nextDelta();
  const snapshot: Snapshot = await (await app.request("/api/snapshot?bot=" + bot.id)).json();
  expect(snapshot.version).toBe(first.version);
  expect(snapshot.history[0].parts).toHaveLength(2);
  run.mock.calls[0][1]({ type: "text", text: " world" });
  const next = await nextDelta();
  expect(next.version).toBeGreaterThan(snapshot.version);
  expect(next.event).toEqual({
    delta: { id: snapshot.history[0].id, parts: [{ type: "text", text: " world" }] },
  });
  const updated = applyUpdate(snapshot.history, next.event as HistoryEvent);
  expect(updated[0].parts[1]).toEqual({ type: "text", text: "hello world" });
  expect(snapshot.history[0].parts[1]).toEqual({ type: "text", text: "hello" });
  await post("/" + bot.id + "/stop");
});

it("cancels just the delegated turn when a tool stream disconnects, then accepts a retry", async () => {
  const { create, run, app, post, db } = start();
  run.mockImplementation(
    async (_req, _emit, signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
  );
  const a = await create(),
    b = await create("Member");
  await post("/" + a.id + "/messages", { prompt: "delegate" });
  const call = () =>
    app.request(run.mock.calls[0][0].mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "bot_message", arguments: { bot: b.name, message: "work" } },
      }),
    });
  for (let i = 0; i < 2; i++) {
    const reader = (await call()).body!.getReader();
    await reader.read();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(i + 2));
    await reader.cancel();
    await vi.waitFor(() => expect(db.history(db.currentChat(b.id)!.id)[i].status).toBe("stopped"));
    expect(db.history(db.currentChat(a.id)!.id)[0].status).toBe("running");
  }
  await post("/" + a.id + "/stop");
});

it("allows renaming and repairing an existing cross-project group", async () => {
  const { create, post, db, add } = start();
  const a = await create(),
    b = await create("Member");
  const group = await add<ChatBot>("bots", { name: "Crew", members: [a.id, b.id] });
  const project = await add<Project>("projects", { cwd: tempDirectory() });
  db.moveBot({ ...b, projectId: project.id, cwd: project.cwd }, b.cwd);
  const change = (members: string[]) =>
    post("/" + group.id + "/settings", { name: "Renamed", role: "", members });
  expect((await change([a.id, b.id])).status).toBe(200);
  expect((await change([b.id, a.id])).status).toBe(400);
  expect((await change([a.id])).status).toBe(200);
});

it("confirms, runs, persists and cancels a schedule without allowing 24/7 checking", async () => {
  const HOUR = 3_600_000;
  const filename = join(tempDirectory(), "bots.sqlite");
  const { app, db, run, create, post, request, runDue, close } = start(filename);
  const bot = await create();
  let release = () => {};
  run.mockImplementation(() => new Promise<void>((resolve) => (release = resolve)));
  await post(`/${bot.id}/messages`, { prompt: "Check my email every 5 hours" });
  const { mcpUrl } = run.mock.calls[0][0];
  const call = (args: object) => callTool(app, mcpUrl, args, "bot_schedule");
  const pending = async () =>
    ((await (await app.request("/api/snapshot")).json()) as Snapshot).approvals;

  for (const args of [
    { message: "Check", everyHours: 4 },
    { message: "Check", everyHours: 0 },
    { message: "Check", everyHours: 5.5 },
    { message: "Check", dailyAt: "25:00" },
    { message: "Check", everyHours: 5, dailyAt: "09:00" },
    { message: "Check" },
    { everyHours: 5 },
    { cancel: true, message: "Check", everyHours: 5 },
  ])
    expect((await call(args)).result.isError).toBe(true);
  expect(await pending()).toEqual([]);

  const answer = async (args: object, allow: boolean) => {
    const result = call(args);
    await vi.waitFor(async () => expect(await pending()).toHaveLength(1));
    await request("approvals/" + (await pending())[0].id, { allow });
    return (await result).result;
  };
  expect((await answer({ message: "Check", everyHours: 5 }, false)).isError).toBe(true);
  expect(db.schedule(bot.id)).toBeUndefined();
  expect((await answer({ message: "Check email", everyHours: 5 }, true)).isError).toBeFalsy();
  const first = db.schedule(bot.id)!.nextRun;
  expect(first).toBeGreaterThan(Date.now() + 5 * HOUR - 10_000);

  // A busy bot keeps its run, and several missed runs become one.
  runDue(first + 24 * HOUR);
  expect(run).toHaveBeenCalledTimes(1);
  release();
  await vi.waitFor(async () => expect(db.history(db.currentChat(bot.id)!.id)[0].status).toBe("done"));
  runDue(first - 1);
  expect(run).toHaveBeenCalledTimes(1);
  const ran = first + 24 * HOUR;
  runDue(ran);
  runDue(ran);
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  expect(db.history(db.currentChat(bot.id)!.id)[1]).toMatchObject({
    prompt: "Check email",
    sender: "Schedule",
  });
  expect(db.schedule(bot.id)!.nextRun).toBe(ran + 5 * HOUR);
  release();
  await vi.waitFor(async () => expect(db.history(db.currentChat(bot.id)!.id)[1].status).toBe("done"));
  runDue(ran + 5 * HOUR - 1);
  expect(run).toHaveBeenCalledTimes(2);
  close();

  const second = start(filename);
  expect(second.db.schedule(bot.id)?.message).toBe("Check email");
  await second.post(`/${bot.id}/schedule/cancel`);
  expect(second.db.schedule(bot.id)).toBeUndefined();
  expect(second.db.lastScheduledRun(bot.id)).toBe(ran);
  second.runDue(ran + 100 * HOUR);
  expect(second.run).not.toHaveBeenCalled();
});

it("keeps daily schedules on local time and five hours after the last run", () => {
  const at = (day: number, hour: number) => new Date(2026, 5, day, hour).getTime();
  const daily = { message: "Check", dailyAt: "09:00" };
  expect(nextRun(daily, at(1, 8), null)).toBe(at(1, 9));
  expect(nextRun(daily, at(1, 9), null)).toBe(at(2, 9));
  // Replacing or recreating a schedule cannot squeeze in an early run, even if the clock moved back.
  expect(nextRun({ message: "Check", everyHours: 5 }, at(1, 8), at(1, 9))).toBe(at(1, 14));
  expect(nextRun(daily, at(1, 4), at(1, 4))).toBe(at(1, 9));
  expect(nextRun(daily, at(1, 8), at(1, 7))).toBe(at(2, 9));
});

it("confirms bot changes to a schedule and keeps the gap across replacements", async () => {
  const at = (day: number, hour: number) => new Date(2026, 5, day, hour).getTime();
  const clock = vi.spyOn(Date, "now").mockReturnValue(at(1, 8));
  cleanup.push(() => clock.mockRestore());
  const { app, db, run, create, post, request, runDue } = start();
  const bot = await create();
  run.mockImplementation(
    (_, __, signal) => new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve())),
  );
  await post(`/${bot.id}/messages`, { prompt: "Schedule" });
  const { mcpUrl } = run.mock.calls[0][0];
  const pending = async () =>
    ((await (await app.request("/api/snapshot")).json()) as Snapshot).approvals;
  const answer = async (args: object, allow: boolean) => {
    const result = callTool(app, mcpUrl, args, "bot_schedule");
    await vi.waitFor(async () => expect(await pending()).toHaveLength(1));
    const [approval] = await pending();
    await request("approvals/" + approval.id, { allow });
    return { approval, result: (await result).result };
  };
  const read = async () =>
    JSON.parse((await callTool(app, mcpUrl, {}, "bot_schedule")).result.content[0].text).schedule;

  // Nothing to cancel, so nothing to confirm.
  expect((await callTool(app, mcpUrl, { cancel: true }, "bot_schedule")).result.isError).toBeFalsy();
  const created = await answer({ message: "Check", everyHours: 6 }, true);
  expect(created.approval).toMatchObject({
    input: "Every 6 hours\n\nCheck",
    wording: { confirm: "Create schedule" },
  });
  expect(await read()).toMatchObject({ message: "Check", everyHours: 6 });

  // The last run was at 07:00, so 09:00 today is too soon.
  db.scheduleRan(bot.id, at(1, 7), at(1, 13));
  const replaced = await answer({ message: "Daily", dailyAt: "09:00" }, true);
  expect(replaced.approval).toMatchObject({ wording: { confirm: "Replace schedule" } });
  expect(replaced.approval.input).toContain("Replaces: Every 6 hours");
  expect(db.schedule(bot.id)).toEqual({
    message: "Daily",
    dailyAt: "09:00",
    everyHours: undefined,
    nextRun: at(2, 9),
  });

  // A time computed in another time zone is corrected before it is due.
  db.moveNextRun(bot.id, at(2, 6));
  runDue(at(1, 20));
  expect(db.schedule(bot.id)!.nextRun).toBe(at(2, 9));

  expect((await answer({ cancel: true }, false)).result.isError).toBe(true);
  expect(db.schedule(bot.id)).toBeDefined();
  expect((await answer({ cancel: true }, true)).result.isError).toBeFalsy();
  expect(await read()).toBeNull();
  await answer({ message: "Again", dailyAt: "09:00" }, true);
  expect(db.schedule(bot.id)!.nextRun).toBe(at(2, 9));

  // Stopping the turn drops a pending confirmation, also over a streamed response.
  const streamed = await app.request(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "bot_schedule", arguments: { cancel: true } },
    }),
  });
  await vi.waitFor(async () => expect(await pending()).toHaveLength(1));
  await post(`/${bot.id}/stop`);
  expect(await streamed.text()).toContain('"isError":true');
  expect(await pending()).toEqual([]);
  expect(db.schedule(bot.id)).toBeDefined();

  // A deleted bot no longer runs.
  await vi.waitFor(async () => expect((await post(`/${bot.id}/remove`)).status).toBe(200));
  runDue(at(9, 9));
  expect(run).toHaveBeenCalledTimes(1);
});

it("holds every action of a scheduled run, and of bots it messages, until the user answers", async () => {
  const { app, db, run, create, post, request, runDue } = start();
  const bot = await create();
  const scout = await create("Scout");
  const pending = async () =>
    ((await (await app.request("/api/snapshot")).json()) as Snapshot).approvals;
  const untilStopped = (signal: AbortSignal) =>
    new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
  run.mockImplementation((_, __, signal) => untilStopped(signal));

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanup.push(() => vi.useRealTimers());
  db.setSchedule(bot.id, { message: "Check email", everyHours: 5, nextRun: 1 });
  runDue(1);
  const scheduled = run.mock.calls[0][0];
  expect(scheduled.scheduled).toBe(true);
  const sent = scheduled.approve!("send on mail", { to: "sam" });
  await vi.waitFor(async () => expect(await pending()).toHaveLength(1));

  // A request that expires is shown ahead of one that waits.
  await post(`/${scout.id}/messages`, { prompt: "hi" });
  const chat = run.mock.calls[1][0];
  expect(chat.scheduled).toBe(false);
  const expiring = chat.approve!("Shell", {});
  expect((await pending()).map((a) => a.title)).toEqual(["Shell", "send on mail"]);
  vi.advanceTimersByTime(7 * 24 * 3_600_000);
  expect(await expiring).toBe(false);
  const [email] = await pending();
  expect(email).toMatchObject({ waits: true, canAllowForChat: false, input: { to: "sam" } });
  await request("approvals/" + email.id, { allow: true });
  expect(await sent).toBe(true);

  await post(`/${scout.id}/stop`);
  const asked = callTool(app, scheduled.mcpUrl, { bot: "Scout", message: "Reply to Sam" });
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(3));
  expect(run.mock.calls[2][0].scheduled).toBe(true);
  const held = run.mock.calls[2][0].approve!("send on mail", { to: "sam" });
  await vi.waitFor(async () => expect(await pending()).toHaveLength(1));
  await post(`/${bot.id}/stop`);
  expect(await held).toBe(false);
  expect(await pending()).toEqual([]);
  await asked;
});

it("refuses scheduled runs for agents that can act without asking", async () => {
  const { db, add, create, post, runDue } = start();
  const bot = await create();
  const agent = await add<{ id: string }>("providers", { name: "Custom", command: ["custom"] });
  db.setSchedule(bot.id, { message: "Check", everyHours: 5, nextRun: 1 });
  expect((await post(`/${bot.id}/provider`, { provider: agent.id })).status).toBe(204);
  runDue(1);
  await vi.waitFor(() =>
    expect(db.history(db.currentChat(bot.id)!.id)[0]).toMatchObject({
      status: "error",
      error: expect.stringContaining("Claude Code or Codex"),
    }),
  );
});

it("queues messages while a bot replies and sends them in order", async () => {
  const { app, post, create, db, run, subscribe } = start();
  const bot = await create();
  const send = (prompt: string) => post(`/${bot.id}/messages`, { prompt });
  const path = `/${bot.id}/queue/`;
  const read = await subscribe(bot.id);
  await read();
  for (const prompt of ["one", "two", "three", "four"]) expect((await send(prompt)).status).toBe(202);
  expect(run).toHaveBeenCalledTimes(1);
  let event: ChatEvent;
  do event = await read();
  while (!("queue" in event));
  expect(event.queue).toMatchObject({ messages: [{ prompt: "two" }], paused: false });

  const [two, three] = db.queued(bot.id);
  expect((await post(path + two.id + "/edit", { prompt: " " })).status).toBe(400);
  expect((await post(path + two.id + "/edit", { prompt: "two, edited" })).status).toBe(204);
  expect((await post(path + three.id + "/remove")).status).toBe(204);
  const other = await create("Beta");
  expect((await post(`/${other.id}/queue/${two.id}/remove`)).status).toBe(404);

  const history = () => db.history(db.currentChat(bot.id)!.id);
  await vi.waitFor(() => expect(history().map((t) => t.status)).toEqual(["done", "done", "done"]), 5000);
  expect(history().map((t) => t.prompt)).toEqual(["one", "two, edited", "four"]);
  expect(run.mock.calls[1][0].sessionId).toBe(db.currentChat(bot.id)!.sessionId);
  expect(db.queued(bot.id)).toEqual([]);
  // A late change must not look like it worked.
  expect((await post(path + two.id + "/edit", { prompt: "late" })).status).toBe(404);
  const snapshot: Snapshot = await (await app.request("/api/snapshot?bot=" + bot.id)).json();
  expect(snapshot.queue.messages).toEqual([]);
}, 15_000);

it("sends a queued message into the running reply, and keeps it if the agent never reads it", async () => {
  const { app, post, create, db, run } = start();
  const bot = await create();
  const send = (prompt: string) => post(`/${bot.id}/messages`, { prompt });
  const sendNow = (messageId: number) => post(`/${bot.id}/queue/resume`, { messageId });
  const queue = async () =>
    ((await (await app.request("/api/snapshot?bot=" + bot.id)).json()) as Snapshot).queue;
  const history = () => db.history(db.currentChat(bot.id)!.id);
  let request!: Parameters<typeof fake.run>[0];
  let emit!: Parameters<typeof fake.run>[1];
  let finish!: (error?: Error) => void;
  const steer = vi.fn();
  // Runs until the test ends it.
  const hold = () =>
    run.mockImplementationOnce((r, e, signal) => {
      [request, emit] = [r, e];
      return new Promise((resolve, reject) => {
        finish = (error) => (error ? reject(error) : resolve());
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    });

  hold();
  for (const prompt of ["one", "two", "three"]) await send(prompt);
  const [two, three] = db.queued(bot.id);
  // Not every agent can take a message mid-reply.
  expect((await queue()).canSteer).toBe(false);
  expect((await sendNow(three.id)).status).toBe(409);
  request.onSteerable!(steer);
  expect((await queue()).canSteer).toBe(true);

  emit({ type: "text", text: "Before." });
  for (let i = 0; i < 2; i++) expect((await sendNow(three.id)).status).toBe(204);
  expect(steer).toHaveBeenCalledTimes(1);
  const [{ id, text }] = steer.mock.lastCall!;
  expect(text).toBe("three");
  // It stays in the queue, unchanged, until the agent reads it.
  expect((await queue()).messages).toEqual([{ ...three, sending: true }, two]);
  expect((await post(`/${bot.id}/queue/${three.id}/edit`, { prompt: "x" })).status).toBe(409);
  expect((await post(`/${bot.id}/queue/${three.id}/remove`)).status).toBe(409);
  // It moves from the queue to the reply in one step, so a crash can't leave it in both.
  const append = vi.spyOn(db, "append");
  emit({ type: "steered", id });
  expect(append.mock.lastCall![2]).toBe(three.id);
  emit({ type: "text", text: "After." });
  expect((await queue()).messages).toEqual([two]);
  expect(db.history(db.currentChat(bot.id)!.id)[0].parts).toEqual([
    { type: "text", text: "Before." },
    { type: "message", text: "three" },
  ]);

  // The reply ends before the agent reads "five" and "four", so they go next, ahead of "two".
  await send("four");
  await send("five");
  const [, four, five] = db.queued(bot.id);
  await sendNow(five.id);
  await sendNow(four.id);
  for (const prompts of [["one", "five"], ["one", "five", "four"]]) {
    hold();
    finish();
    await vi.waitFor(() => expect(history().map((t) => t.prompt)).toEqual(prompts));
    expect((await queue()).messages.at(-1)).toEqual(two);
  }
  expect(history()[0].parts.at(-1)).toEqual({ type: "text", text: "After." });

  // Stop and failures keep an unread message too.
  request.onSteerable!(steer);
  await sendNow(two.id);
  await post(`/${bot.id}/stop`);
  await vi.waitFor(() => expect(history().at(-1)!.status).toBe("stopped"));
  expect(await queue()).toEqual({ messages: [two], paused: true, canSteer: false });
  hold();
  await send("six");
  request.onSteerable!(steer);
  await sendNow(two.id);
  finish(new Error("Offline"));
  await vi.waitFor(() => expect(history().at(-1)!.status).toBe("error"));
  expect(await queue()).toEqual({ messages: [two], paused: true, canSteer: false });
});

it("pauses the queue on Stop, failures and restarts until the user continues it", async () => {
  const filename = join(tempDirectory(), "chat.sqlite");
  const first = start(filename);
  const bot = await first.create();
  const setup = (s: ReturnType<typeof start>) => ({
    send: (prompt: string) => s.post(`/${bot.id}/messages`, { prompt }),
    prompts: () => s.db.history(s.db.currentChat(bot.id)!.id).map((t) => `${t.prompt}: ${t.status}`),
    queue: async () =>
      ((await (await s.app.request("/api/snapshot?bot=" + bot.id)).json()) as Snapshot).queue,
  });
  const a = setup(first);
  for (const prompt of ["one", "two", "three"]) await a.send(prompt);
  await first.post(`/${bot.id}/stop`);
  await vi.waitFor(() => expect(a.prompts()).toEqual(["one: stopped"]));
  expect(await a.queue()).toMatchObject({ messages: [{ prompt: "two" }, { prompt: "three" }], paused: true });

  // A scheduled run or another bot's message must not send what the user paused.
  first.db.setSchedule(bot.id, { message: "check", everyHours: 5, nextRun: 1 });
  first.runDue();
  await vi.waitFor(() => expect(a.prompts()).toEqual(["one: stopped", "check: done"]), 3000);
  expect((await a.queue()).paused).toBe(true);
  first.close();

  const second = start(filename);
  const b = setup(second);
  expect(await b.queue()).toMatchObject({ messages: [{ prompt: "two" }, { prompt: "three" }], paused: true });
  expect(second.run).not.toHaveBeenCalled();
  // Send now picks any message. A failure pauses the rest again.
  second.run.mockRejectedValueOnce(new Error("Usage limit"));
  const [, three] = second.db.queued(bot.id);
  expect((await second.post(`/${bot.id}/queue/resume`, { messageId: three.id })).status).toBe(204);
  await vi.waitFor(() => expect(b.prompts().at(-1)).toBe("three: error"));
  expect(await b.queue()).toMatchObject({ messages: [{ prompt: "two" }], paused: true });

  // A message sent while a stopped agent is still winding down continues the queue.
  let exit = () => {};
  second.run.mockImplementationOnce(() => new Promise((resolve) => (exit = resolve)));
  await second.post(`/${bot.id}/queue/resume`);
  await b.send("four");
  await second.post(`/${bot.id}/stop`);
  expect((await b.queue()).paused).toBe(true);
  await b.send("five");
  expect((await b.queue()).paused).toBe(false);
  exit();
  await vi.waitFor(
    () => expect(b.prompts().slice(-3)).toEqual(["two: stopped", "four: done", "five: done"]),
    5000,
  );
  expect((await second.post(`/${bot.id}/queue/resume`)).status).toBe(404);

  // A reply that fails before it reaches the agent pauses the queue too.
  second.run.mockImplementationOnce(() => new Promise((resolve) => (exit = resolve)));
  for (const prompt of ["a", "b", "c"]) await b.send(prompt);
  await second.post(`/${bot.id}/stop`);
  exit();
  await vi.waitFor(() => expect(b.prompts().at(-1)).toBe("a: stopped"));
  const notes = join(second.notesDir, bot.id + ".md");
  rmSync(notes, { recursive: true, force: true });
  mkdirSync(notes, { recursive: true });
  await second.post(`/${bot.id}/queue/resume`);
  await vi.waitFor(() => expect(b.prompts().at(-1)).toBe("b: error"));
  expect(await b.queue()).toMatchObject({ messages: [{ prompt: "c" }], paused: true });
  await b.send("d");
  await vi.waitFor(() => expect(b.prompts().at(-1)).toBe("d: error"));
  expect(await b.queue()).toMatchObject({ messages: [{ prompt: "c" }], paused: true });
  rmSync(notes, { recursive: true });
  await second.post(`/${bot.id}/queue/resume`);
  await vi.waitFor(() => expect(b.prompts().at(-1)).toBe("c: done"), 3000);

  // Deleting a bot deletes what it still had queued.
  await b.send("six");
  await b.send("seven");
  await second.post(`/${bot.id}/stop`);
  await vi.waitFor(async () => expect((await second.post(`/${bot.id}/remove`)).status).toBe(200));
  expect(second.db.queued(bot.id)).toEqual([]);
}, 15_000);
