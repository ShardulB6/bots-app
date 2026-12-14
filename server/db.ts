import Database from "better-sqlite3";
import type { BotFolder } from "../shared/bots.ts";
import type { ChatBot, Project, Turn } from "../shared/chat.ts";

export function openDb(filename: string) {
  const db = new Database(filename);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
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
    CREATE TABLE IF NOT EXISTS turns (
      id INTEGER PRIMARY KEY, chatId INTEGER NOT NULL REFERENCES chats(id),
      prompt TEXT NOT NULL, parts TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'running', error TEXT
    );
    UPDATE turns SET status = 'stopped' WHERE status = 'running';
  `);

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

  if (!db.prepare("SELECT 1 FROM pragma_table_info('bots') WHERE name = 'members'").get()) {
    db.exec("ALTER TABLE bots ADD COLUMN members TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('turns') WHERE name = 'sender'").get()) {
    db.exec("ALTER TABLE turns ADD COLUMN sender TEXT");
  }

  // The newest chat is current. Older ones retain their sessions and transcripts.
  function newChat(botId: string) {
    const { lastInsertRowid } = db.prepare("INSERT INTO chats (botId) VALUES (?)").run(botId);
    return { id: Number(lastInsertRowid), sessionId: null };
  }

  return {
    close: () => db.close(),
    projects: () => db.prepare<[], Project>("SELECT * FROM projects ORDER BY rowid").all(),
    folders: () => db.prepare<[], BotFolder>("SELECT * FROM folders ORDER BY rowid").all(),
    createProject(project: Project) {
      db.prepare("INSERT INTO projects (id, name, cwd) VALUES (@id, @name, @cwd)").run(project);
    },
    createFolder(folder: BotFolder) {
      db.prepare("INSERT INTO folders (id, name, projectId) VALUES (@id, @name, @projectId)").run(
        folder,
      );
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
      db.prepare("UPDATE bots SET projectId = ?, folderId = NULL WHERE folderId = ?").run(
        folder.projectId,
        folder.id,
      );
      db.prepare("DELETE FROM folders WHERE id = ?").run(folder.id);
    }),
    bots: () =>
      db
        .prepare<[], Omit<ChatBot, "members"> & { members: string | null }>(
          "SELECT * FROM bots ORDER BY rowid",
        )
        .all()
        .map((bot) => ({
          ...bot,
          members: bot.members ? JSON.parse(bot.members) : undefined,
          projectId: bot.projectId ?? undefined,
          folderId: bot.folderId ?? undefined,
        })),
    createBot: db.transaction((bot: ChatBot) => {
      db.prepare(
        `INSERT INTO bots (id, name, role, model, provider, cwd, projectId, folderId, members)
        VALUES (@id, @name, @role, @model, @provider, @cwd, @projectId, @folderId, @members)`,
      ).run({
        ...bot,
        members: bot.members ? JSON.stringify(bot.members) : null,
        model: bot.model ?? "",
        projectId: bot.projectId ?? null,
        folderId: bot.folderId ?? null,
      });
      newChat(bot.id);
    }),
    moveBot(bot: ChatBot) {
      db.prepare("UPDATE bots SET projectId = ?, folderId = ?, cwd = ? WHERE id = ?").run(
        bot.projectId ?? null,
        bot.folderId ?? null,
        bot.cwd,
        bot.id,
      );
    },
    newChat,
    currentChat(botId: string) {
      return db
        .prepare<
          [string],
          { id: number; sessionId: string | null }
        >("SELECT id, sessionId FROM chats WHERE botId = ? ORDER BY id DESC LIMIT 1")
        .get(botId);
    },
    setSession(chatId: number, sessionId: string) {
      db.prepare("UPDATE chats SET sessionId = ? WHERE id = ?").run(sessionId, chatId);
    },
    history(chatId: number): Turn[] {
      return db
        .prepare<[number], Omit<Turn, "parts"> & { parts: string }>(
          "SELECT id, prompt, sender, parts, status, error FROM turns WHERE chatId = ? ORDER BY id",
        )
        .all(chatId)
        .map((row) => ({
          ...row,
          parts: JSON.parse(row.parts),
          sender: row.sender ?? undefined,
          error: row.error ?? undefined,
        }));
    },
    start(chatId: number, prompt: string, sender?: string): Turn {
      const { lastInsertRowid } = db
        .prepare("INSERT INTO turns (chatId, prompt, sender) VALUES (?, ?, ?)")
        .run(chatId, prompt, sender ?? null);
      return { id: Number(lastInsertRowid), prompt, sender, parts: [], status: "running" };
    },
    save(turn: Turn) {
      db.prepare("UPDATE turns SET parts = ?, status = ?, error = ? WHERE id = ?").run(
        JSON.stringify(turn.parts),
        turn.status,
        turn.error ?? null,
        turn.id,
      );
    },
  };
}
