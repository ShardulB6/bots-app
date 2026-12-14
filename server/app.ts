import { EventEmitter } from "node:events";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { resolveBotProjectId } from "../shared/bots.ts";
import type { ChatBot, ChatEvent, Turn } from "../shared/chat.ts";
import { botPrompt } from "./botPrompt.ts";
import type { openDb } from "./db.ts";
import type { Provider } from "./providers/provider.ts";

function isDirectory(path: string) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const field = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const directory = (value: string) => resolve(value.replace(/^~(?=\/|$)/, homedir()));

export function createApp(db: ReturnType<typeof openDb>, provider: Provider) {
  const app = new Hono();
  const updates = new EventEmitter();
  const running = new Map<string, AbortController>();
  let closing = false;
  function close() {
    closing = true;
    for (const controller of running.values()) controller.abort();
    if (!running.size) db.close();
  }

  app.use("*", async (c, next) => {
    const url = new URL(c.req.url);
    const origin = c.req.header("origin");
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || (origin && origin !== url.origin)) {
      return c.json({ error: "Local requests only." }, 403);
    }
    if (c.req.method === "POST" && c.req.header("content-type")?.split(";")[0] !== "application/json") {
      return c.json({ error: "Expected JSON." }, 415);
    }
    await next();
  });

  app.get("/api/bots", (c) =>
    c.json({
      bots: db.bots(),
      projects: db.projects(),
      folders: db.folders(),
      cwd: process.cwd(),
      provider: provider.name,
    }),
  );

  app.post("/api/projects", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const path = field(body?.cwd);
    const cwd = directory(path);
    if (!path || !isDirectory(cwd))
      return c.json({ error: "Choose an existing project directory." }, 400);
    if (db.projects().some((project) => project.cwd === cwd)) {
      return c.json({ error: "That directory is already a project." }, 409);
    }
    const project = { id: crypto.randomUUID(), name: field(body?.name) || basename(cwd) || cwd, cwd };
    db.createProject(project);
    return c.json(project, 201);
  });

  app.post("/api/folders", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const name = field(body?.name);
    const projectId = field(body?.projectId);
    if (!name) return c.json({ error: "Enter a folder name." }, 400);
    if (!db.projects().some((project) => project.id === projectId)) {
      return c.json({ error: "Project not found." }, 404);
    }
    const folder = { id: crypto.randomUUID(), projectId, name };
    db.createFolder(folder);
    return c.json(folder, 201);
  });

  app.post("/api/:kind{projects|folders}/:id/:action{rename|remove}", async (c) => {
    const { kind, id, action } = c.req.param();
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const name = field(body?.name);
    if (action === "rename" && !name) return c.json({ error: "Enter a name." }, 400);
    if (kind === "projects") {
      if (!db.projects().some((project) => project.id === id))
        return c.json({ error: "Project not found." }, 404);
      if (action === "remove") db.removeProject(id);
      else db.renameProject(id, name);
    } else {
      const folder = db.folders().find((folder) => folder.id === id);
      if (!folder) return c.json({ error: "Folder not found." }, 404);
      if (action === "remove") db.removeFolder(folder);
      else db.renameFolder(id, name);
    }
    return c.body(null, 204);
  });

  function location(body: Record<string, unknown>, fallback: string) {
    if ([body.projectId, body.folderId].some((id) => id != null && typeof id !== "string")) {
      return { error: "Invalid location." };
    }
    const projectId = field(body.projectId) || undefined;
    const folderId = field(body.folderId) || undefined;
    if (projectId && folderId) return { error: "Select one project or folder." };
    const parent = resolveBotProjectId(db.folders(), { projectId, folderId });
    const project = db.projects().find((project) => project.id === parent);
    if ((projectId || folderId) && !project) return { error: "Project or folder not found." };
    const cwd = project?.cwd ?? directory(field(body.cwd) || fallback);
    if (!isDirectory(cwd)) return { error: "Choose an existing working folder." };
    return { projectId, folderId, cwd };
  }

  app.post("/api/bots/:id/location", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body))
      return c.json({ error: "Invalid location." }, 400);
    const id = c.req.param("id");
    const bot = db.bots().find((bot) => bot.id === id);
    if (!bot) return c.json({ error: "Bot not found." }, 404);
    if (running.has(id)) return c.json({ error: "Stop the current reply before moving this bot." }, 409);
    const place = location(body, bot.cwd);
    if (place.error !== undefined) return c.json({ error: place.error }, 400);
    const moved = { ...bot, ...place };
    db.moveBot(moved);
    return c.json(moved);
  });

  app.post("/api/bots", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const name = field(body?.name);
    if (!body || !name) return c.json({ error: "Enter a bot name." }, 400);
    const place = location(body, process.cwd());
    if (place.error !== undefined) return c.json({ error: place.error }, 400);
    const bot: ChatBot = {
      id: crypto.randomUUID(),
      name,
      ...place,
      role: field(body.role),
      model: field(body.model),
      provider: provider.id,
    };
    db.createBot(bot);
    return c.json(bot, 201);
  });

  app.get("/api/bots/:id/events", (c) => {
    const id = c.req.param("id");
    const chat = db.currentChat(id);
    if (!chat) return c.json({ error: "Bot not found." }, 404);
    return streamSSE(c, async (stream) => {
      const send = (event: ChatEvent) => stream.writeSSE({ data: JSON.stringify(event) });
      await new Promise<void>((resolve) => {
        updates.on(id, send);
        stream.onAbort(() => {
          updates.off(id, send);
          resolve();
        });
        void send({ history: db.history(chat.id) });
      });
    });
  });

  app.post("/api/bots/:id/new", (c) => {
    const id = c.req.param("id");
    if (!db.currentChat(id)) return c.json({ error: "Bot not found." }, 404);
    if (running.has(id)) return c.json({ error: "Stop the current reply first." }, 409);
    db.newChat(id);
    updates.emit(id, { history: [] });
    return c.body(null, 204);
  });

  app.post("/api/bots/:id/stop", (c) => {
    running.get(c.req.param("id"))?.abort();
    return c.body(null, 204);
  });

  async function reply(bot: ChatBot, chat: { id: number; sessionId: string | null }, turn: Turn) {
    const controller = new AbortController();
    running.set(bot.id, controller);
    updates.emit(bot.id, { turn });
    // Batch fast deltas into one SQLite write and screen update.
    let pending: NodeJS.Timeout | undefined;
    function flush() {
      pending = undefined;
      db.save(turn);
      updates.emit(bot.id, { turn });
    }
    try {
      await provider.run(
        {
          cwd: bot.cwd,
          model: bot.model,
          systemPrompt: botPrompt([bot], bot.id),
          sessionId: chat.sessionId,
          prompt: turn.prompt,
        },
        (event) => {
          if (controller.signal.aborted) return;
          if (event.type === "session") {
            db.setSession(chat.id, event.id);
            return;
          }
          const last = turn.parts.at(-1);
          if (last?.type === "text" && event.type === "text") last.text += event.text;
          else turn.parts.push(event);
          pending ??= setTimeout(flush, 40);
        },
        controller.signal,
      );
      turn.status = "done";
    } catch (error) {
      turn.status = "error";
      turn.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (controller.signal.aborted) {
        turn.status = "stopped";
        delete turn.error;
      }
      running.delete(bot.id);
      clearTimeout(pending);
      flush();
      if (closing && !running.size) db.close();
    }
  }

  app.post("/api/bots/:id/messages", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const prompt = field(body?.prompt);
    if (!prompt) return c.json({ error: "Enter a message." }, 400);
    const id = c.req.param("id");
    const bot = db.bots().find((b) => b.id === id);
    const chat = db.currentChat(id);
    if (!bot || !chat) return c.json({ error: "Bot not found." }, 404);
    if (running.has(id)) return c.json({ error: "This bot is already replying." }, 409);
    const turn = db.start(chat.id, prompt);
    void reply(bot, chat, turn);
    return c.body(null, 202);
  });

  return { app, close };
}
