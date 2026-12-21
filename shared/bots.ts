/** Someone the user chats with. A bot with `members` is a group chat: its first member leads it. */
export interface Bot {
  id: string;
  name: string;
  /** Free text such as "backend engineer"; for a group chat, the group's purpose. */
  role: string;
  /** The folder the bot lists in; its chats run in that folder's project. */
  folderId?: string;
  /** Set on a bot that lives directly in a project, outside its folders. */
  projectId?: string;
  /** Which agent CLI runs the bot, e.g. "claude" or "codex". */
  provider?: string;
  model?: string;
  members?: string[];
  /** A sprite name from `web/bots/sprites.ts`. Absent: one is picked from the id. */
  avatar?: string;
}

export interface BotFolder {
  id: string;
  projectId: string;
  /** Null for top-level folders. A subfolder can only have a top-level parent. */
  parentId: string | null;
  name: string;
}

export const MAX_BOT_NOTES_CHARS = 8000;

/** The project a bot's chats run in: its own, its folder's, or null when unfiled. */
export function resolveBotProjectId(
  folders: readonly BotFolder[],
  bot: Pick<Bot, "folderId" | "projectId">,
): string | null {
  if (bot.projectId !== undefined) return bot.projectId;
  if (bot.folderId === undefined) return null;
  return folders.find((folder) => folder.id === bot.folderId)?.projectId ?? null;
}

export const isGroupBot = (bot: Bot) => (bot.members?.length ?? 0) > 0;

/** A group's lead is its first member that still exists and isn't itself a group. */
function resolveGroupLead(bots: readonly Bot[], group: Bot): Bot | null {
  for (const memberId of group.members ?? []) {
    const member = bots.find((bot) => bot.id === memberId && !isGroupBot(bot));
    if (member) return member;
  }
  return null;
}

/** The bot that speaks in a chat: the bot itself, or a group's lead. */
export function resolveSpeakingBot(
  bots: readonly Bot[],
  botId: string | null | undefined,
): { chat: Bot; speaker: Bot } | null {
  if (botId == null) return null;
  const chat = bots.find((bot) => bot.id === botId);
  if (!chat) return null;
  const speaker = isGroupBot(chat) ? resolveGroupLead(bots, chat) : chat;
  return speaker ? { chat, speaker } : null;
}
