import type { MarketServer } from "../shared/market.ts";
import Database from "better-sqlite3";
import type { BotFolder } from "../shared/bots.ts";
import { appendPart, type Part, type ArchiveEntry } from "../shared/chat.ts";
import type { botRemoval, ChatBot, Project, QueuedMessage, Schedule, Turn } from "../shared/chat.ts";

export function openDb(filename: string) {
  const db = new Database(filename);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcpServers (
      name TEXT PRIMARY KEY, config TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, command TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
      model TEXT, provider TEXT NOT NULL, cwd TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chats (
      id INTEGER PRIMARY KEY, botId TEXT NOT NULL REFERENCES bots(id), sessionId TEXT
    );
    CREATE TABLE IF NOT EXISTS chatServerApprovals (
      chatId INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      server TEXT NOT NULL REFERENCES mcpServers(name) ON DELETE CASCADE,
      PRIMARY KEY (chatId, server)
    );
    CREATE TABLE IF NOT EXISTS turns (
      id INTEGER PRIMARY KEY, chatId INTEGER NOT NULL REFERENCES chats(id),
      prompt TEXT NOT NULL, parts TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'running', error TEXT
    );
    CREATE TABLE IF NOT EXISTS turnChunks (
      id INTEGER PRIMARY KEY, turnId INTEGER NOT NULL REFERENCES turns(id), parts TEXT NOT NULL
    );
    -- A cancelled schedule keeps its row (nextRun NULL) so lastRun still limits a new one.
    CREATE TABLE IF NOT EXISTS schedules (
      botId TEXT PRIMARY KEY REFERENCES bots(id), message TEXT NOT NULL,
      everyHours INTEGER, dailyAt TEXT, nextRun INTEGER, lastRun INTEGER
    );
    -- AUTOINCREMENT, so a late edit or removal can never reach a newer message.
    CREATE TABLE IF NOT EXISTS queuedMessages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, botId TEXT NOT NULL REFERENCES bots(id), prompt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chatsByBot ON chats(botId);
    CREATE INDEX IF NOT EXISTS turnsByChat ON turns(chatId);
    CREATE INDEX IF NOT EXISTS queuedMessagesByBot ON queuedMessages(botId);
    CREATE INDEX IF NOT EXISTS turnChunksByTurn ON turnChunks(turnId);
    UPDATE turns SET status = 'stopped' WHERE status = 'running';
  `);

  if (!db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name = 'parentId'").get()) {
    db.exec("ALTER TABLE folders ADD COLUMN parentId TEXT REFERENCES folders(id) ON DELETE SET NULL");
  }
  // Existing bots stay unfiled. Keep their cwd when removing a project, too.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name = 'projectId'").get()) {
    db.transaction(() =>
      db.exec(`
      ALTER TABLE bots ADD COLUMN projectId TEXT REFERENCES projects(id) ON DELETE SET NULL;
      ALTER TABLE bots ADD COLUMN folderId TEXT REFERENCES folders(id) ON DELETE SET NULL
        CHECK (projectId IS NULL OR folderId IS NULL);
    `),
    )();
  }

  if (!db.prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name = 'archived'").get()) {
    db.exec("ALTER TABLE bots ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name = 'avatar'").get()) {
    db.exec("ALTER TABLE bots ADD COLUMN avatar TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name = 'members'").get()) {
    db.exec("ALTER TABLE bots ADD COLUMN members TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name = 'sender'").get()) {
    db.exec("ALTER TABLE turns ADD COLUMN sender TEXT");
  }

  if (!db.prepare("SELECT 1 FROM pragma_table_info('chats') WHERE name = 'contextAfter'").get()) {
    db.exec("ALTER TABLE chats ADD COLUMN contextAfter INTEGER NOT NULL DEFAULT 0");
  }

  // The transcript stays visible, but another agent must not inherit it on replay.
  function resetSession(botId: string) {
    db.prepare(
      "DELETE FROM chatServerApprovals WHERE chatId IN (SELECT id FROM chats WHERE botId = ?)",
    ).run(botId);
    db.prepare(
      `UPDATE chats SET sessionId = NULL, contextAfter = coalesce((SELECT max(id) FROM turns), 0)
      WHERE id = (SELECT max(id) FROM chats WHERE botId = ?)`,
    ).run(botId);
  }

  // The newest chat is current. Older ones retain their sessions and transcripts.
  function newChat(botId: string) {
    const { lastInsertRowid } = db.prepare("INSERT INTO chats (botId) VALUES (?)").run(botId);
    return { id: Number(lastInsertRowid), sessionId: null };
  }

  const servers = () =>
    db
      .prepare<[], { config: string }>("SELECT config FROM mcpServers ORDER BY name")
      .all()
      .map((row) => JSON.parse(row.config) as MarketServer);
  const saveServer = db.transaction((server: MarketServer, previous?: string) => {
    if (previous && previous !== server.name)
      db.prepare("DELETE FROM mcpServers WHERE name = ?").run(previous);
    // REPLACE deletes the old row, revoking chat approvals even on disable or edit.
    db.prepare("INSERT OR REPLACE INTO mcpServers (name, config) VALUES (?, ?)").run(
      server.name,
      JSON.stringify(server),
    );
  });

  function schedule(botId: string): Schedule | undefined {
    const row = db
      .prepare<
        [string],
        { message: string; everyHours: number | null; dailyAt: string | null; nextRun: number }
      >("SELECT message, everyHours, dailyAt, nextRun FROM schedules WHERE botId = ? AND nextRun IS NOT NULL")
      .get(botId);
    return (
      row && { ...row, everyHours: row.everyHours ?? undefined, dailyAt: row.dailyAt ?? undefined }
    );
  }

  function deleteChats(where: "id" | "botId", value: number | string) {
    const chats = `SELECT id FROM chats WHERE ${where} = ?`;
    db.prepare(
      `DELETE FROM turnChunks WHERE turnId IN (SELECT id FROM turns WHERE chatId IN (${chats}))`,
    ).run(value);
    db.prepare(`DELETE FROM turns WHERE chatId IN (${chats})`).run(value);
    db.prepare(`DELETE FROM chats WHERE ${where} = ?`).run(value);
    // SQLite reuses the highest IDs once they are free, and new messages must not count as hidden.
    db.prepare(
      "UPDATE chats SET contextAfter = min(contextAfter, coalesce((SELECT max(id) FROM turns), 0))",
    ).run();
  }

  function readTurns(where: string, ...values: (string | number)[]): Turn[] {
    return db
      .prepare<(string | number)[], Omit<Turn, "parts"> & { parts: string }>(
        `SELECT id, prompt, sender, parts, status, error FROM turns WHERE ${where} ORDER BY id`,
      )
      .all(...values)
      .map((row) => {
        const parts: Part[] = JSON.parse(row.parts);
        if (row.status === "running" || row.status === "stopped") {
          for (const chunk of db
            .prepare<[number], { parts: string }>("SELECT parts FROM turnChunks WHERE turnId=? ORDER BY id")
            .all(row.id))
            for (const part of JSON.parse(chunk.parts)) appendPart(parts, part);
        }
        return { ...row, parts, sender: row.sender ?? undefined, error: row.error ?? undefined };
      });
  }

  return {
    close: () => db.close(),
    schedule,
    lastScheduledRun(botId: string) {
      return (
        db
          .prepare<[string], { lastRun: number | null }>("SELECT lastRun FROM schedules WHERE botId = ?")
          .get(botId)?.lastRun ?? null
      );
    },
    setSchedule(botId: string, { message, everyHours, dailyAt, nextRun }: Schedule) {
      db.prepare(
        `INSERT INTO schedules (botId, message, everyHours, dailyAt, nextRun) VALUES (?,?,?,?,?)
        ON CONFLICT(botId) DO UPDATE SET message = excluded.message, everyHours = excluded.everyHours,
        dailyAt = excluded.dailyAt, nextRun = excluded.nextRun`,
      ).run(botId, message, everyHours ?? null, dailyAt ?? null, nextRun);
    },
    moveNextRun(botId: string, nextRun: number) {
      db.prepare("UPDATE schedules SET nextRun = ? WHERE botId = ?").run(nextRun, botId);
    },
    cancelSchedule(botId: string) {
      db.prepare("UPDATE schedules SET nextRun = NULL WHERE botId = ?").run(botId);
    },
    scheduleRan(botId: string, lastRun: number, nextRun: number) {
      db.prepare("UPDATE schedules SET lastRun = ?, nextRun = ? WHERE botId = ?").run(
        lastRun,
        nextRun,
        botId,
      );
    },
    servers,
    saveServer,
    approvedServers(chatId: number) {
      return db
        .prepare<[number], { server: string }>("SELECT server FROM chatServerApprovals WHERE chatId = ?")
        .all(chatId)
        .map((row) => row.server);
    },
    approveServers: db.transaction((chatId: number, requested: MarketServer[]) => {
      // The user may have changed the server while the prompt was open.
      const save = db.prepare(
        `INSERT OR IGNORE INTO chatServerApprovals (chatId, server)
         SELECT ?, name FROM mcpServers WHERE name = ? AND config = ?`,
      );
      for (const server of requested) save.run(chatId, server.name, JSON.stringify(server));
    }),
    removeServer(name: string) {
      db.prepare("DELETE FROM mcpServers WHERE name = ?").run(name);
    },
    agents: () =>
      db
        .prepare<[], { id: string; name: string; command: string }>(
          "SELECT * FROM agents ORDER BY rowid",
        )
        .all()
        .map((row) => ({ ...row, command: JSON.parse(row.command) as string[] })),
    saveAgent: db.transaction((id: string, name: string, command: string[], reset: boolean) => {
      if (reset) {
        for (const bot of db
          .prepare<[string], { id: string }>("SELECT id FROM bots WHERE provider = ? AND archived = 0")
          .all(id)) {
          resetSession(bot.id);
        }
      }
      db.prepare(
        `INSERT INTO agents VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, command = excluded.command`,
      ).run(id, name, JSON.stringify(command));
    }),
    removeAgent(id: string) {
      db.prepare("DELETE FROM agents WHERE id = ?").run(id);
    },
    projects: () => db.prepare<[], Project>("SELECT * FROM projects ORDER BY rowid").all(),
    folders: () => db.prepare<[], BotFolder>("SELECT * FROM folders ORDER BY rowid").all(),
    createProject(project: Project) {
      db.prepare("INSERT INTO projects (id, name, cwd) VALUES (@id, @name, @cwd)").run(project);
    },
    createFolder(folder: BotFolder) {
      db.prepare(
        "INSERT INTO folders (id, name, projectId, parentId) VALUES (@id, @name, @projectId, @parentId)",
      ).run(folder);
    },
    renameProject(id: string, name: string) {
      db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, id);
    },
    renameFolder(id: string, name: string) {
      db.prepare("UPDATE folders SET name = ? WHERE id = ?").run(name, id);
    },
    removeProject(id: string) {
      db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    },
    removeFolder: db.transaction((folder: BotFolder) => {
      db.prepare("UPDATE bots SET projectId = ?, folderId = ? WHERE folderId = ?").run(
        folder.parentId ? null : folder.projectId,
        folder.parentId,
        folder.id,
      );
      db.prepare("DELETE FROM folders WHERE id = ?").run(folder.id);
    }),
    bots: () =>
      db
        .prepare<[], Omit<ChatBot, "members"> & { members: string | null }>(
          `SELECT id, name, role, model, provider, cwd, projectId, folderId, members, avatar
           FROM bots WHERE archived = 0 ORDER BY rowid`,
        )
        .all()
        .map((bot) => ({
          ...bot,
          avatar: bot.avatar ?? undefined,
          members: bot.members ? JSON.parse(bot.members) : undefined,
          projectId: bot.projectId ?? undefined,
          folderId: bot.folderId ?? undefined,
          schedule: schedule(bot.id),
        })),
    createBot: db.transaction((bot: ChatBot) => {
      db.prepare(
        `INSERT INTO bots (id, name, role, model, provider, cwd, projectId, folderId, members, avatar)
        VALUES (@id, @name, @role, @model, @provider, @cwd, @projectId, @folderId, @members, @avatar)`,
      ).run({
        ...bot,
        avatar: bot.avatar ?? null,
        members: bot.members ? JSON.stringify(bot.members) : null,
        model: bot.model ?? "",
        projectId: bot.projectId ?? null,
        folderId: bot.folderId ?? null,
      });
      newChat(bot.id);
    }),
    updateBot: db.transaction((bot: ChatBot, previousLead?: string) => {
      db.prepare(
        "UPDATE bots SET name = ?, role = ?, model = ?, provider = ?, members = ? WHERE id = ?",
      ).run(
        bot.name,
        bot.role,
        bot.model ?? "",
        bot.provider,
        bot.members ? JSON.stringify(bot.members) : null,
        bot.id,
      );
      if (previousLead !== bot.members?.[0]) resetSession(bot.id);
    }),
    /** Permanent. Deletes the bots with all their chats. Notes and work folders stay on disk. */
    removeBots: db.transaction(({ removed: bots, groups }: ReturnType<typeof botRemoval>) => {
      const removed = new Set(bots.map((bot) => bot.id));
      for (const { group, members, lead } of groups) {
        db.prepare("UPDATE bots SET members = ?, provider = ?, model = ? WHERE id = ?").run(
          JSON.stringify(members),
          lead.provider,
          lead.model ?? "",
          group.id,
        );
        if (group.members?.[0] !== lead.id) resetSession(group.id);
      }
      for (const server of servers()) {
        if (!server.botIds?.some((id) => removed.has(id))) continue;
        const botIds = server.botIds.filter((id) => !removed.has(id));
        // An empty selection must never turn into access for all bots.
        saveServer({ ...server, botIds, enabled: server.enabled && botIds.length > 0 });
      }
      for (const id of removed) {
        deleteChats("botId", id);
        db.prepare("DELETE FROM schedules WHERE botId = ?").run(id);
        db.prepare("DELETE FROM queuedMessages WHERE botId = ?").run(id);
        db.prepare("DELETE FROM bots WHERE id = ?").run(id);
      }
    }),
    setAvatar(id: string, avatar: string | null) {
      db.prepare("UPDATE bots SET avatar = ? WHERE id = ?").run(avatar, id);
    },
    changeProvider: db.transaction((ids: string[], provider: string, model: string, reset: boolean) => {
      for (const id of ids) {
        db.prepare("UPDATE bots SET provider = ?, model = ? WHERE id = ?").run(provider, model, id);
        if (reset) resetSession(id);
      }
    }),
    moveBot: db.transaction((bot: ChatBot, previousCwd: string) => {
      if (bot.cwd !== previousCwd) resetSession(bot.id);
      db.prepare("UPDATE bots SET projectId = ?, folderId = ?, cwd = ? WHERE id = ?").run(
        bot.projectId ?? null,
        bot.folderId ?? null,
        bot.cwd,
        bot.id,
      );
    }),
    hasTurns(id: number) {
      return !!db.prepare("SELECT 1 FROM turns WHERE chatId=? LIMIT 1").get(id);
    },
    /** Chat IDs are reused after a bot is deleted, so callers must also name the bot. */
    isArchived(id: number, botId: string) {
      return !!db
        .prepare(
          "SELECT 1 FROM chats c WHERE id = ? AND botId = ? AND EXISTS (SELECT 1 FROM chats WHERE botId = c.botId AND id > c.id)",
        )
        .get(id, botId);
    },
    /** Permanent. Callers must check that the chat is archived. */
    deleteChat: db.transaction((id: number) => {
      // Another agent's messages stay hidden even if this chat recorded where they end.
      db.prepare(
        `UPDATE chats SET contextAfter = (SELECT max(contextAfter) FROM chats WHERE botId = c.botId)
        FROM (SELECT botId, (SELECT max(id) FROM chats WHERE botId = x.botId) AS newest FROM chats x WHERE id = ?) c
        WHERE chats.id = c.newest`,
      ).run(id);
      deleteChats("id", id);
    }),
    archives() {
      return db
        .prepare<[], ArchiveEntry>(
          `
        SELECT c.id,b.id AS botId,b.name,b.avatar,
          (SELECT prompt FROM turns WHERE chatId=c.id ORDER BY id LIMIT 1) AS prompt,
          (SELECT count(*) FROM turns WHERE chatId=c.id) AS count
        FROM chats c JOIN bots b ON b.id=c.botId
        WHERE c.id < (SELECT max(id) FROM chats WHERE botId=b.id)
          AND EXISTS (SELECT 1 FROM turns WHERE chatId=c.id)
        ORDER BY c.id DESC`,
        )
        .all();
    },
    newChat,
    currentChat(botId: string) {
      return db
        .prepare<[string], { id: number; sessionId: string | null }>(
          `SELECT chats.id, chats.sessionId FROM chats JOIN bots ON chats.botId = bots.id
        WHERE bots.id = ? AND bots.archived = 0 ORDER BY chats.id DESC LIMIT 1`,
        )
        .get(botId);
    },
    setSession(chatId: number, sessionId: string | null) {
      db.prepare("UPDATE chats SET sessionId = ? WHERE id = ?").run(sessionId, chatId);
    },
    /** A queued message sent into the reply leaves the queue as its part is saved, as in `start`. */
    append: db.transaction((id: number, parts: Part[], queuedId?: number) => {
      if (queuedId !== undefined) db.prepare("DELETE FROM queuedMessages WHERE id = ?").run(queuedId);
      db.prepare("INSERT INTO turnChunks (turnId,parts) VALUES (?,?)").run(id, JSON.stringify(parts));
    }),
    history(chatId: number, currentSessionOnly = false): Turn[] {
      const after = currentSessionOnly
        ? db
            .prepare<[number], { contextAfter: number }>("SELECT contextAfter FROM chats WHERE id = ?")
            .get(chatId)!.contextAfter
        : 0;
      return readTurns("chatId = ? AND id > ?", chatId, after);
    },
    /** Every chat the bot had, archived ones included, since its session was last reset for another agent. */
    allHistory(botId: string): Turn[] {
      return readTurns(
        `chatId IN (SELECT id FROM chats WHERE botId = ?)
          AND id > (SELECT max(contextAfter) FROM chats WHERE botId = ?)`,
        botId,
        botId,
      );
    },
    queued(botId: string) {
      return db
        .prepare<[string], QueuedMessage>(
          "SELECT id, prompt FROM queuedMessages WHERE botId = ? ORDER BY id",
        )
        .all(botId);
    },
    enqueue(botId: string, prompt: string) {
      db.prepare("INSERT INTO queuedMessages (botId, prompt) VALUES (?, ?)").run(botId, prompt);
    },
    /** False once the message has been sent or removed. */
    editQueued(botId: string, id: number, prompt: string) {
      return !!db
        .prepare("UPDATE queuedMessages SET prompt = ? WHERE id = ? AND botId = ?")
        .run(prompt, id, botId).changes;
    },
    removeQueued(botId: string, id: number) {
      return !!db.prepare("DELETE FROM queuedMessages WHERE id = ? AND botId = ?").run(id, botId)
        .changes;
    },
    /** A queued message leaves the queue as its turn is saved, so a crash cannot lose or repeat it. */
    start: db.transaction((chatId: number, prompt: string, sender?: string, queuedId?: number): Turn => {
      if (queuedId !== undefined) db.prepare("DELETE FROM queuedMessages WHERE id = ?").run(queuedId);
      const { lastInsertRowid } = db
        .prepare("INSERT INTO turns (chatId, prompt, sender) VALUES (?, ?, ?)")
        .run(chatId, prompt, sender ?? null);
      return { id: Number(lastInsertRowid), prompt, sender, parts: [], status: "running" };
    }),
    save: db.transaction((turn: Turn) => {
      db.prepare("DELETE FROM turnChunks WHERE turnId=?").run(turn.id);
      db.prepare("UPDATE turns SET parts = ?, status = ?, error = ? WHERE id = ?").run(
        JSON.stringify(turn.parts),
        turn.status,
        turn.error ?? null,
        turn.id,
      );
    }),
  };
}
