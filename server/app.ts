import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { resolveBotProjectId, resolveSpeakingBot, type Bot } from "../shared/bots.ts";
import {
  appendPart,
  type Part,
  type Approval,
  type Schedule,
  botRemoval,
  groupCandidates,
  scheduleLabel,
  type ChatBot,
  type ChatEvent,
  type Queue,
  type QueuedMessage,
  type Turn,
} from "../shared/chat.ts";
import { marketServer, serversFor } from "../shared/market.ts";
import type { McpServerDraft } from "../web/market/mcpServerForm.ts";
import { BOT_SPRITES } from "../web/bots/sprites.ts";
import { botMcp, type McpRequest } from "./botMcp.ts";
import { botPrompt } from "./botPrompt.ts";
import type { openDb } from "./db.ts";
import { recap, searchHistory } from "./history.ts";
import { botNotes, InvalidNotes } from "./notes.ts";
import { nextRun, parseSchedule } from "./schedules.ts";
import { acp } from "./providers/acp.ts";
import { SessionUnavailable, type Provider, type Steer } from "./providers/provider.ts";

function isDirectory(path: string) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const field = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const directory = (value: string) => resolve(value.replace(/^~(?=\/|$)/, homedir()));

export function createApp(
  db: ReturnType<typeof openDb>,
  builtins: Provider[],
  { notesDir, workspacesDir }: { notesDir: string; workspacesDir: string },
  port = 4321,
) {
  const app = new Hono();
  function createWorkspace(name: string) {
    // Names are display text, never paths. A reused name gets a fresh directory.
    const safeName = name.replace(/[^\p{L}\p{N}_-]+/gu, "-");
    const prefix = Array.from(safeName).slice(0, 48).join("");
    try {
      mkdirSync(workspacesDir, { recursive: true, mode: 0o700 });
      return mkdtempSync(resolve(workspacesDir, prefix + "-"));
    } catch {
      return undefined;
    }
  }
  const providers = () => [...builtins, ...db.agents().map(acp)];
  // Custom agents decide for themselves which actions need permission.
  const actsWithoutAsking = (speaker: Bot) => db.agents().some((a) => a.id === speaker.provider);
  const NEEDS_ASKING =
    "Scheduled runs need Claude Code or Codex, because other agents can act without asking first.";
  const updates = new EventEmitter();
  let version = 0;
  const running = new Map<
    string,
    {
      controller: AbortController;
      token: string;
      bot: ChatBot;
      speaker: Bot;
      scheduled: boolean;
      /** Set once the agent can take messages during this reply. */
      steer?: Steer;
      /** Queued messages it was given but hasn't read, by the ID the agent knows them by. */
      unread: Map<string, QueuedMessage>;
    }
  >();
  // Bots whose queued messages wait for me: after Stop, a failed reply, or a restart.
  const held = new Set(db.bots().map((bot) => bot.id));
  // Messages I asked to send now, in the order I asked. They stay ahead of the rest.
  const asked = new Set<number>();
  function queued(botId: string) {
    const order = [...asked];
    const rank = ({ id }: QueuedMessage) => (asked.has(id) ? order.indexOf(id) : order.length);
    return db.queued(botId).sort((a, b) => rank(a) - rank(b));
  }
  const isSending = (botId: string, id: number) =>
    [...(running.get(botId)?.unread.values() ?? [])].some((message) => message.id === id);
  const canSteer = (botId: string) => {
    const active = running.get(botId);
    return !!active?.steer && !active.controller.signal.aborted;
  };
  const queue = (botId: string): Queue => ({
    messages: queued(botId).map((message) =>
      isSending(botId, message.id) ? { ...message, sending: true } : message,
    ),
    paused: held.has(botId),
    canSteer: canSteer(botId),
  });
  const approvals = new Map<
    string,
    { request: Approval; finish: (allow: boolean) => void; remember?: () => void }
  >();
  const activity = () => ({
    running: [...running.keys()],
    // The page shows the first one, so a waiting schedule must not hide requests that expire.
    approvals: [...approvals.values()]
      .map((a) => a.request)
      .sort((a, b) => Number(!!a.waits) - Number(!!b.waits)),
  });
  function approval(
    bot: ChatBot,
    signal: AbortSignal,
    title: string,
    input: unknown,
    remember?: () => void,
    wording?: Approval["wording"],
  ) {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const id = crypto.randomUUID();
      const decline = () => finish(false);
      const waits = running.get(bot.id)?.scheduled;
      const timer = waits ? undefined : setTimeout(decline, 5 * 60_000);
      function finish(allow: boolean) {
        clearTimeout(timer);
        signal.removeEventListener("abort", decline);
        approvals.delete(id);
        updates.emit("activity");
        resolve(allow);
      }
      signal.addEventListener("abort", decline, { once: true });
      approvals.set(id, {
        request: {
          id,
          bot: bot.name,
          cwd: bot.cwd,
          title,
          input,
          canAllowForChat: !!remember,
          waits,
          wording,
        },
        finish,
        remember,
      });
      updates.emit("activity");
    });
  }
  let closing = false;
  function close() {
    closing = true;
    clearInterval(timer);
    for (const { controller } of running.values()) controller.abort();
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
    const workspaceWrite =
      /^\/api\/(projects|folders|providers)(\/|$)/.test(url.pathname) ||
      /^\/api\/bots(\/[^/]+\/(settings|remove|location|provider|avatar))?$/.test(url.pathname);
    if (c.req.method === "POST" && c.res.ok && workspaceWrite) {
      workspaceChanged();
    }
  });

  const workspaceChanged = () => updates.emit("live", { version: ++version, workspaceChanged: true });

  app.get("/api/bots", (c) =>
    c.json({
      bots: db.bots(),
      projects: db.projects(),
      folders: db.folders(),
      providers: providers().map(({ id, name, command }) => ({ id, name, command })),
    }),
  );

  app.get("/api/archives", (c) => c.json(db.archives()));
  app.get("/api/archives/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || !db.isArchived(id, c.req.query("bot") ?? ""))
      return c.json({ error: "Archive not found." }, 404);
    return c.json(db.history(id));
  });
  app.post("/api/archives/:id/remove", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || !db.isArchived(id, String(body?.botId)))
      return c.json({ error: "Archive not found." }, 404);
    db.deleteChat(id);
    return c.body(null, 204);
  });
  app.post("/api/approvals/:id", async (c) => {
    const body = await c.req.json<{ allow: boolean; forChat?: boolean }>().catch(() => null);
    const pending = approvals.get(c.req.param("id"));
    if (!pending) return c.json({ error: "This request has expired." }, 404);
    if (typeof body?.allow !== "boolean" || (body.forChat !== undefined && typeof body.forChat !== "boolean"))
      return c.json({ error: "Choose Allow or Deny." }, 400);
    if (body.forChat) {
      if (!body.allow || !pending.remember)
        return c.json({ error: "Cannot save this permission for the chat." }, 400);
      pending.remember();
    }
    pending.finish(body.allow);
    return c.body(null, 204);
  });
  app.get("/api/market", (c) => c.json(db.servers()));
  app.post("/api/market", async (c) => {
    const body = await c.req
      .json<{ draft: McpServerDraft; previous?: string; botIds: string[] | null }>()
      .catch(() => null);
    if (!body) return c.json({ error: "Invalid server settings." }, 400);
    const servers = db.servers();
    const previous = servers.find((s) => s.name === body.previous);
    if (body.previous && !previous) return c.json({ error: "Server not found." }, 404);
    const taken = new Set(servers.filter((s) => s !== previous).map((s) => s.name));
    const server = marketServer(body.draft, previous, taken, body.botIds, db.bots());
    if (typeof server === "string") return c.json({ error: server }, 400);
    db.saveServer(server, previous?.name);
    return c.json(server, previous ? 200 : 201);
  });
  app.post("/api/market/:name/:action{enabled|remove}", async (c) => {
    const body = await c.req.json<{ enabled: boolean }>().catch(() => null);
    const server = db.servers().find((s) => s.name === c.req.param("name"));
    if (!server) return c.json({ error: "Server not found." }, 404);
    if (c.req.param("action") === "remove") db.removeServer(server.name);
    else {
      if (typeof body?.enabled !== "boolean") return c.json({ error: "Select on or off." }, 400);
      if (body.enabled && server.botIds?.length === 0)
        return c.json({ error: "Choose which bots can use this server first." }, 400);
      db.saveServer({ ...server, enabled: body.enabled });
    }
    return c.body(null, 204);
  });

  app.get("/api/providers/:id/status", async (c) => {
    const provider = providers().find((p) => p.id === c.req.param("id"));
    if (!provider) return c.json({ error: "Provider not found." }, 404);
    try {
      return c.json(await provider.check());
    } catch {
      return c.json({ state: "error", detail: "Check the CLI version and try again.", models: [] });
    }
  });

  app.post("/api/providers", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const name = field(body?.name);
    const command = body?.command;
    const id = field(body?.id);
    if (
      !name ||
      !Array.isArray(command) ||
      !field(command[0]) ||
      !command.every((word) => typeof word === "string" && !word.includes("\0"))
    ) {
      return c.json({ error: "Enter an agent name and command." }, 400);
    }
    const current = db.agents().find((a) => a.id === id);
    if (id && !current) return c.json({ error: "Agent not found." }, 404);
    if (providers().some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase()))
      return c.json({ error: "That provider name is already taken." }, 409);
    const changed = !!current && JSON.stringify(current.command) !== JSON.stringify(command);
    if (changed && [...running.values()].some((t) => t.speaker.provider === id))
      return c.json({ error: "Stop this agent’s replies first." }, 409);
    const agent = { id: id || crypto.randomUUID(), name, command };
    db.saveAgent(agent.id, name, command, changed);
    return c.json(agent, id ? 200 : 201);
  });

  app.post("/api/providers/:id/remove", (c) => {
    const id = c.req.param("id");
    if (!db.agents().some((agent) => agent.id === id)) return c.json({ error: "Agent not found." }, 404);
    if (db.bots().some((b) => b.provider === id))
      return c.json({ error: "Switch bots using this agent to another provider first." }, 409);
    db.removeAgent(id);
    return c.body(null, 204);
  });

  app.post("/api/projects", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const name = field(body?.name);
    let cwd: string | undefined;
    if (body?.cwd === undefined) {
      if (!name) return c.json({ error: "Enter a project name." }, 400);
      cwd = createWorkspace(name);
      if (!cwd) return c.json({ error: "Could not create the project folder in app storage." }, 500);
    } else {
      const path = field(body.cwd);
      cwd = directory(path);
      if (!path || !isDirectory(cwd))
        return c.json({ error: "Choose an existing project directory." }, 400);
      if (db.projects().some((project) => project.cwd === cwd))
        return c.json({ error: "That directory is already a project." }, 409);
    }
    const project = { id: crypto.randomUUID(), name: name || basename(cwd) || cwd, cwd };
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
    const parentId = body?.parentId == null ? null : field(body.parentId);
    if (parentId !== null) {
      const parent = db.folders().find((f) => f.id === parentId && f.projectId === projectId);
      if (!parent) return c.json({ error: "Parent folder not found in this project." }, 404);
      if (parent.parentId) return c.json({ error: "Subfolders cannot contain folders." }, 400);
    }
    const folder = { id: crypto.randomUUID(), projectId, parentId, name };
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
    // A new unfiled bot gets its own folder once the rest of the form is valid.
    if (!project && body.cwd === undefined && !fallback) return { projectId, folderId, cwd: "" };
    const path = body.cwd === undefined ? fallback : field(body.cwd);
    const cwd = project?.cwd ?? (path ? directory(path) : "");
    if (!cwd || !isDirectory(cwd)) return { error: "Choose an existing working folder." };
    return { projectId, folderId, cwd };
  }

  app.post("/api/bots/:id/settings", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const bots = db.bots();
    const bot = bots.find((b) => b.id === c.req.param("id"));
    if (!bot) return c.json({ error: "Bot not found." }, 404);
    const name = field(body?.name);
    if (!name) return c.json({ error: bot.members ? "Enter a group name." : "Enter a bot name." }, 400);
    if (typeof body?.role !== "string") return c.json({ error: "Invalid role." }, 400);
    if (bots.some((b) => b.id !== bot.id && b.name.toLowerCase() === name.toLowerCase()))
      return c.json({ error: "A bot or group already uses that name." }, 409);
    const role = body.role.trim();
    const updated = { ...bot, name, role };
    if (
      bot.members &&
      body.members !== undefined &&
      JSON.stringify(bot.members) !== JSON.stringify(body.members)
    ) {
      const { members } = body;
      const folders = db.folders();
      const candidates = groupCandidates(bots, folders, resolveBotProjectId(folders, bot));
      if (
        !Array.isArray(members) ||
        !members.length ||
        new Set(members).size !== members.length ||
        !members.every((id) => candidates.some((b) => b.id === id))
      )
        return c.json({ error: "Choose distinct members in this group’s project." }, 400);
      if (running.has(bot.id))
        return c.json({ error: "Stop this group’s reply before changing members." }, 409);
      const lead = candidates.find((b) => b.id === members[0])!;
      Object.assign(updated, { members, provider: lead.provider, model: lead.model });
    }
    db.updateBot(updated, bot.members?.[0]);
    return c.json(updated);
  });

  app.post("/api/bots/:id/remove", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const bots = db.bots();
    const bot = bots.find((b) => b.id === c.req.param("id"));
    if (!bot) return c.json({ error: "Bot not found." }, 404);
    const removal = botRemoval(bots, bot);
    const busy = [...removal.removed, ...removal.groups.map((g) => g.group)].find((b) =>
      running.has(b.id),
    );
    if (busy)
      return c.json({ error: `Stop the reply in ${busy.name} before deleting ${bot.name}.` }, 409);
    // Groups can change while the dialog is open. Never delete one it did not mention.
    const confirmed = Array.isArray(body?.groups) ? body.groups : [];
    const unseen = removal.removed.find((b) => b !== bot && !confirmed.includes(b.id));
    if (unseen)
      return c.json(
        { error: `This would now also delete ${unseen.name}. Cancel, then try again to confirm.` },
        409,
      );
    db.removeBots(removal);
    return c.json(db.bots());
  });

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
    const folders = db.folders();
    const destination = resolveBotProjectId(folders, moved);
    const conflict = db
      .bots()
      .find(
        (b) =>
          (b.members?.includes(id) || bot.members?.includes(b.id)) &&
          resolveBotProjectId(folders, b) !== destination,
      );
    if (conflict)
      return c.json(
        {
          error: `Keep this chat in the same project as ${conflict.name}. Remove the group membership before moving projects.`,
        },
        409,
      );
    db.moveBot(moved, bot.cwd);
    return c.json(moved);
  });

  app.post("/api/bots/:id/provider", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const provider = field(body?.provider);
    if (!providers().some((p) => p.id === provider)) return c.json({ error: "Choose a provider." }, 400);
    const bots = db.bots();
    const bot = bots.find((b) => b.id === c.req.param("id"));
    if (!bot || bot.members) return c.json({ error: "Choose an individual bot." }, 400);
    const affected = bots.filter((b) => resolveSpeakingBot(bots, b.id)?.speaker.id === bot.id);
    if (affected.some((b) => running.has(b.id)))
      return c.json({ error: "Stop the bot’s replies first." }, 409);
    db.changeProvider(
      affected.map((b) => b.id),
      provider,
      field(body?.model),
      provider !== bot.provider,
    );
    return c.body(null, 204);
  });

  app.post("/api/bots/:id/avatar", async (c) => {
    const body = await c.req.json<{ avatar: string | null }>().catch(() => null);
    const bot = db.bots().find((bot) => bot.id === c.req.param("id"));
    if (!bot || bot.members) return c.json({ error: "Choose an individual bot." }, 400);
    if (!body || (body.avatar !== null && !BOT_SPRITES.some((s) => s.name === body?.avatar)))
      return c.json({ error: "Choose an avatar." }, 400);
    db.setAvatar(bot.id, body.avatar);
    return c.body(null, 204);
  });

  app.post("/api/bots", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const name = field(body?.name);
    if (!body || !name) return c.json({ error: "Enter a bot name." }, 400);
    const { members } = body;
    if (
      members !== undefined &&
      (!Array.isArray(members) || !members.length || new Set(members).size !== members.length)
    ) {
      return c.json({ error: "Choose one or more distinct bots for this group." }, 400);
    }
    const bots = db.bots();
    if (bots.some((b) => b.name.toLowerCase() === name.toLowerCase()))
      return c.json({ error: "A bot or group already uses that name." }, 409);
    const lead = members ? bots.find((bot) => bot.id === members[0]) : undefined;
    const place = location(body, lead?.cwd ?? "");
    if (place.error !== undefined) return c.json({ error: place.error }, 400);
    if (members) {
      const folders = db.folders();
      const candidates = groupCandidates(bots, folders, resolveBotProjectId(folders, place));
      if (!members.every((id) => candidates.some((bot) => bot.id === id))) {
        return c.json({ error: "Choose individual bots from the group’s project." }, 400);
      }
    }
    const provider =
      lead?.provider ?? (body.provider === undefined ? builtins[0].id : field(body.provider));
    if (!providers().some((p) => p.id === provider)) return c.json({ error: "Choose a provider." }, 400);
    const avatar = members ? undefined : field(body.avatar) || undefined;
    if (avatar && !BOT_SPRITES.some((s) => s.name === avatar))
      return c.json({ error: "Choose an avatar." }, 400);
    const cwd = place.cwd || createWorkspace(name);
    if (!cwd) return c.json({ error: "Could not create the working folder in app storage." }, 500);
    const id = crypto.randomUUID();
    const bot: ChatBot = {
      avatar,
      id,
      name,
      ...place,
      cwd,
      role: field(body.role),
      members,
      model: lead ? lead.model : field(body.model),
      provider,
    };
    db.createBot(bot);
    return c.json(bot, 201);
  });

  app.on(["GET", "POST"], "/api/bots/:id/notes", async (c) => {
    const id = c.req.param("id");
    const resolved = resolveSpeakingBot(db.bots(), id);
    if (!resolved) return c.json({ error: "Bot not found." }, 404);
    const notes = botNotes(notesDir, resolved.speaker.id);
    try {
      if (c.req.method === "GET") return c.json({ notes: notes.read() });
      const body = await c.req.json<Record<string, unknown>>().catch(() => null);
      if (body?.previous !== undefined && body.previous !== notes.read()) {
        return c.json(
          {
            error: "These notes changed while you were editing. Reopen them to see the latest version.",
          },
          409,
        );
      }
      return c.json({ notes: notes.save(body?.notes) });
    } catch (error) {
      return c.json({ error: (error as Error).message }, error instanceof InvalidNotes ? 400 : 500);
    }
  });

  app.get("/api/mcp/:token", (c) => c.body(null, 405, { Allow: "POST" }));
  app.post("/api/mcp/:token", async (c) => {
    const message = await c.req.json<McpRequest>().catch(() => null);
    const active = [...running.values()].find((turn) => turn.token === c.req.param("token"));
    if (!active || active.controller.signal.aborted) return c.notFound();
    const { bot, speaker } = active;
    return botMcp(
      c,
      message,
      speaker.name,
      botNotes(notesDir, speaker.id),
      async (name, prompt, callSignal) => {
        const bots = db.bots();
        const matches = bots.filter((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
        const members = matches.filter((candidate) => bot.members?.includes(candidate.id));
        const targets = members.length ? members : matches;
        if (!targets.length) throw new Error(`No bot or group chat is named “${name}”.`);
        if (targets.length > 1) throw new Error(`More than one bot or group chat is named “${name}”.`);
        const target = targets[0];
        if (target.id === bot.id || target.id === speaker.id)
          throw new Error("You cannot message yourself.");
        const signal = AbortSignal.any([active.controller.signal, callSignal]);
        signal.throwIfAborted();
        const started = startReply(bots, target, prompt, bot.name, signal, active.scheduled);
        if ("error" in started) throw new Error(started.error);
        const turn = await started.done;
        if (turn.status === "stopped") throw new Error(`${target.name} was stopped.`);
        if (turn.status === "error") throw new Error(turn.error);
        const text = turn.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
        return { bot: target.name, reply: text };
      },
      async (args, callSignal) => {
        const { cancel, ...values } = args;
        if (cancel !== undefined && (cancel !== true || Object.keys(values).length))
          throw new Error("Pass cancel: true on its own.");
        // Text a bot reads, such as an email, must not start, change or stop unattended runs.
        const current = db.schedule(bot.id);
        const describe = (s: Omit<Schedule, "nextRun">) => `${scheduleLabel(s)}\n\n${s.message}`;
        async function confirm(input: string, heading: string, button: string) {
          const signal = AbortSignal.any([active!.controller.signal, callSignal]);
          const wording = { heading, confirm: button };
          if (!(await approval(bot, signal, "a recurring schedule", input, undefined, wording)))
            throw new Error("The user did not confirm this change.");
        }
        if (cancel) {
          if (current) {
            await confirm(
              describe(current),
              `${bot.name} wants to cancel its schedule`,
              "Cancel schedule",
            );
            db.cancelSchedule(bot.id);
            workspaceChanged();
          }
        } else if (Object.keys(values).length) {
          const wanted = parseSchedule(values);
          if (actsWithoutAsking(speaker)) throw new Error(NEEDS_ASKING);
          await confirm(
            current ? `${describe(wanted)}\n\nReplaces: ${describe(current)}` : describe(wanted),
            `${bot.name} wants to ${current ? "replace its" : "create a"} recurring schedule`,
            current ? "Replace schedule" : "Create schedule",
          );
          const next = nextRun(wanted, Date.now(), db.lastScheduledRun(bot.id));
          db.setSchedule(bot.id, { ...wanted, nextRun: next });
          workspaceChanged();
        }
        const saved = db.schedule(bot.id);
        return { schedule: saved ? { ...saved, nextRun: new Date(saved.nextRun).toString() } : null };
      },
      // Only what this agent was part of: a new provider must not read the old one's messages.
      (query, before) => {
        const chatStart = db.history(db.currentChat(bot.id)!.id)[0].id;
        return searchHistory(db.allHistory(bot.id), query, before, chatStart);
      },
    );
  });

  // Browser windows share a single stream. Snapshots and deltas use the same revision.
  function publish(botId: string, event: ChatEvent) {
    updates.emit("live", { version: ++version, botId, event });
  }
  const queueChanged = (botId: string) => publish(botId, { queue: queue(botId) });
  function hold(botId: string) {
    held.add(botId);
    if (db.queued(botId).length) queueChanged(botId);
  }
  updates.on("activity", () => updates.emit("live", { version: ++version, activity: activity() }));
  app.get("/api/snapshot", (c) => {
    const id = c.req.query("bot");
    const chat = id && db.currentChat(id);
    if (id && !chat) return c.json({ error: "Bot not found." }, 404);
    return c.json({
      version,
      ...activity(),
      history: chat ? db.history(chat.id) : [],
      queue: id ? queue(id) : { messages: [], paused: false },
    });
  });
  app.get("/api/live", (c) =>
    streamSSE(c, async (stream) => {
      const send = (value: unknown) => stream.writeSSE({ data: JSON.stringify(value) });
      await new Promise<void>((resolve) => {
        updates.on("live", send);
        stream.onAbort(() => {
          updates.off("live", send);
          resolve();
        });
        void send({ version, activity: activity() });
      });
    }),
  );

  app.post("/api/bots/:id/new", (c) => {
    const id = c.req.param("id");
    const chat = db.currentChat(id);
    if (!chat) return c.json({ error: "Bot not found." }, 404);
    if (running.has(id)) return c.json({ error: "Stop the current reply first." }, 409);
    if (!db.hasTurns(chat.id)) return c.body(null, 204);
    db.newChat(id);
    publish(id, { history: [] });
    return c.body(null, 204);
  });

  app.post("/api/bots/:id/stop", (c) => {
    const id = c.req.param("id");
    const active = running.get(id);
    if (active) {
      // Pause now, so a message sent while the agent winds down can already continue the queue.
      active.controller.abort();
      hold(id);
    }
    return c.body(null, 204);
  });

  app.post("/api/bots/:id/queue/resume", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const bot = db.bots().find((b) => b.id === c.req.param("id"));
    if (!bot) return c.json({ error: "Bot not found." }, 404);
    const active = running.get(bot.id);
    const messages = queued(bot.id);
    const next =
      body?.messageId === undefined ? messages[0] : messages.find((m) => m.id === body.messageId);
    if (!next) return c.json({ error: "This message is no longer in the queue." }, 404);
    if (active && body?.messageId !== undefined) {
      if (!active.steer || !canSteer(bot.id))
        return c.json({ error: `${bot.name} can’t take a message during this reply.` }, 409);
      if (!isSending(bot.id, next.id)) {
        const uuid = crypto.randomUUID();
        active.unread.set(uuid, next);
        asked.add(next.id);
        active.steer({ id: uuid, text: next.prompt });
        held.delete(bot.id);
        queueChanged(bot.id);
      }
    } else if (active) {
      // The current reply sends the next message when it ends.
      held.delete(bot.id);
      queueChanged(bot.id);
    } else {
      const started = sendQueued(bot.id, next);
      if ("error" in started) return c.json({ error: started.error }, 409);
    }
    return c.body(null, 204);
  });
  app.post("/api/bots/:id/queue/:messageId/:action{edit|remove}", async (c) => {
    const { id, messageId, action } = c.req.param();
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const prompt = field(body?.prompt);
    if (action === "edit" && !prompt) return c.json({ error: "Enter a message." }, 400);
    if (isSending(id, Number(messageId)))
      return c.json({ error: "This message is already being sent." }, 409);
    const found =
      action === "edit"
        ? db.editQueued(id, Number(messageId), prompt)
        : db.removeQueued(id, Number(messageId));
    if (!found) return c.json({ error: "This message is no longer in the queue." }, 404);
    queueChanged(id);
    return c.body(null, 204);
  });

  app.post("/api/bots/:id/schedule/cancel", (c) => {
    db.cancelSchedule(c.req.param("id"));
    workspaceChanged();
    return c.body(null, 204);
  });

  // Runs missed while the app was closed or the bot was busy collapse into one.
  function runDue(now = Date.now()) {
    const bots = db.bots();
    for (const bot of bots) {
      const { schedule } = bot;
      if (!schedule) continue;
      if (schedule.nextRun > now) {
        // Daily times follow the computer's current time zone.
        const next = schedule.dailyAt && nextRun(schedule, now, db.lastScheduledRun(bot.id));
        if (next && next !== schedule.nextRun) {
          db.moveNextRun(bot.id, next);
          workspaceChanged();
        }
        continue;
      }
      if (running.has(bot.id)) continue;
      // Advance first, so a failing run waits its turn instead of retrying.
      db.scheduleRan(bot.id, now, nextRun(schedule, now, now));
      workspaceChanged();
      startReply(bots, bot, schedule.message, "Schedule", undefined, true);
    }
  }
  const timer = setInterval(() => runDue(), 30_000);
  timer.unref();

  function sendQueued(botId: string, message: QueuedMessage) {
    const bots = db.bots();
    const bot = bots.find((b) => b.id === botId)!;
    // Do this first: a reply can fail, and pause the queue again, before startReply returns.
    held.delete(botId);
    const started = startReply(bots, bot, message.prompt, undefined, undefined, false, message.id);
    // Keep a message that cannot start, such as when a group has no lead.
    if ("error" in started) held.add(botId);
    else asked.delete(message.id);
    queueChanged(botId);
    return started;
  }

  function startReply(
    bots: ChatBot[],
    bot: ChatBot,
    prompt: string,
    sender?: string,
    parent?: AbortSignal,
    scheduled = false,
    queuedId?: number,
  ) {
    // A waiting caller is still running, so cycles fail here instead of deadlocking.
    if (running.has(bot.id)) return { error: `${bot.name} is already replying.` };
    const resolved = resolveSpeakingBot(bots, bot.id);
    if (!resolved) return { error: "This group has no available lead." };
    const identity = botPrompt(bots, bot.id);
    return {
      done: reply(bot, resolved.speaker, identity, prompt, sender, parent, scheduled, queuedId),
    };
  }

  async function reply(
    bot: ChatBot,
    speaker: Bot,
    identity: string,
    prompt: string,
    sender?: string,
    parent?: AbortSignal,
    scheduled = false,
    queuedId?: number,
  ): Promise<Turn> {
    const chat = db.currentChat(bot.id) ?? db.newChat(bot.id);
    const turn = db.start(chat.id, prompt, sender, queuedId);
    const controller = new AbortController();
    const stop = () => {
      controller.abort();
      hold(bot.id);
    };
    parent?.addEventListener("abort", stop, { once: true });
    const token = crypto.randomUUID();
    const active: NonNullable<ReturnType<typeof running.get>> = {
      controller,
      token,
      bot,
      speaker,
      scheduled,
      unread: new Map(),
    };
    running.set(bot.id, active);
    updates.emit("activity");
    publish(bot.id, { turn });
    // Persist and stream just the new parts. The final save compacts them once.
    let batch: Part[] = [];
    let pending: NodeJS.Timeout | undefined;
    function flush(queuedId?: number) {
      clearTimeout(pending);
      pending = undefined;
      if (turn.status === "running") {
        db.append(turn.id, batch, queuedId);
        publish(bot.id, { delta: { id: turn.id, parts: batch } });
        batch = [];
      } else {
        db.save(turn);
        publish(bot.id, { turn });
      }
    }
    try {
      const notes = botNotes(notesDir, speaker.id).read();
      const provider = providers().find((p) => p.id === speaker.provider);
      if (!provider) throw new Error("Choose an available provider for this bot.");
      if (scheduled && actsWithoutAsking(speaker)) throw new Error(NEEDS_ASKING);
      const servers = db.servers();
      const mcpServers = serversFor(servers, bot.id, speaker.id);
      let market: Promise<string[]> | undefined;
      async function askMarket() {
        const saved = db.approvedServers(chat.id);
        const names = Object.keys(mcpServers);
        const requested = names.filter((name) => !saved.includes(name));
        if (!requested.length) return names;
        const allow = await approval(
          bot,
          controller.signal,
          "all tools on these Market servers",
          requested,
          () => db.approveServers(chat.id, servers.filter((s) => requested.includes(s.name))),
        );
        return allow ? names : names.filter((name) => saved.includes(name));
      }
      const recent = () => recap(db.history(chat.id, true));
      let opened = false;
      const run = async (sessionId: string | null) => {
        // Empty in a new chat. Otherwise the last session was lost, so start from what was said.
        const context = sessionId ? "" : recent();
        // Keep a session that needs the recap only once the agent answers. Otherwise a failure here
        // would leave a session that never got it.
        let waiting = !!context;
        let fresh = "";
        const answered = () => {
          if (!waiting || !fresh) return;
          waiting = false;
          db.setSession(chat.id, fresh);
          add({ type: "notice", notice: "recap" });
        };
        const add = (part: Part) => {
          appendPart(turn.parts, part);
          appendPart(batch, part);
          pending ??= setTimeout(() => flush(), 40);
        };
        await provider.run(
          {
            cwd: bot.cwd,
            approve: (title, input) => approval(bot, controller.signal, title, input),
            model: speaker.model,
            scheduled,
            systemPrompt: notes ? `${identity}\n\n## Your saved notes\n${notes}` : identity,
            mcpServers,
            // A second attempt must not ask again.
            approveMarket: () => (market ??= askMarket()),
            mcpUrl: `http://127.0.0.1:${port}/api/mcp/${token}`,
            sessionId,
            recap: recent,
            onSteerable: (steer) => {
              active.steer = steer;
              if (db.queued(bot.id).length) queueChanged(bot.id);
            },
            prompt: context ? `${context}\n\n${turn.prompt}` : turn.prompt,
          },
          (event) => {
            if (controller.signal.aborted) return;
            if (event.type === "session") {
              opened = true;
              if (waiting) fresh = event.id;
              else db.setSession(chat.id, event.id);
              return;
            }
            answered();
            if (event.type === "steered") {
              const message = active.unread.get(event.id);
              if (!message) return;
              active.unread.delete(event.id);
              add({ type: "message", text: message.prompt });
              flush(message.id);
              asked.delete(message.id);
              queueChanged(bot.id);
            } else add(event);
          },
          controller.signal,
        );
        if (!controller.signal.aborted) answered();
      };
      try {
        await run(chat.sessionId);
      } catch (error) {
        // Try again only if the agent did nothing yet, so no action can happen twice.
        const lost = chat.sessionId && error instanceof SessionUnavailable;
        if (!lost || opened || turn.parts.length || controller.signal.aborted) throw error;
        db.setSession(chat.id, null);
        await run(null);
      }
      turn.status = "done";
    } catch (error) {
      turn.status = "error";
      turn.error = error instanceof Error ? error.message : String(error);
      if (chat.sessionId && error instanceof SessionUnavailable) {
        db.setSession(chat.id, null);
        turn.error += " Send another message to start a fresh session.";
      }
    } finally {
      if (controller.signal.aborted) {
        turn.status = "stopped";
        delete turn.error;
      }
      parent?.removeEventListener("abort", stop);
      running.delete(bot.id);
      // A CLI can exit while a permission request or a delegated turn is outstanding.
      controller.abort();
      updates.emit("activity");
      flush();
      if (!closing) {
        // The next message would likely fail the same way, so wait for me instead.
        if (turn.status === "error") held.add(bot.id);
        const [next] = queued(bot.id);
        if (next && !held.has(bot.id)) sendQueued(bot.id, next);
        else if (next) queueChanged(bot.id);
      }
      if (closing && !running.size) db.close();
    }
    return turn;
  }

  app.post("/api/bots/:id/messages", async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const prompt = field(body?.prompt);
    if (!prompt) return c.json({ error: "Enter a message." }, 400);
    const id = c.req.param("id");
    const bots = db.bots();
    const bot = bots.find((b) => b.id === id);
    if (!bot) return c.json({ error: "Bot not found." }, 404);
    // Sending a message also continues a paused queue, unless the reply fails or can't start.
    const wasHeld = held.delete(id);
    if (running.has(id)) db.enqueue(id, prompt);
    else {
      const started = startReply(bots, bot, prompt);
      if ("error" in started) {
        if (wasHeld) held.add(id);
        return c.json({ error: started.error }, 409);
      }
    }
    if (db.queued(id).length) queueChanged(id);
    return c.body(null, 202);
  });

  return { app, close, runDue };
}
