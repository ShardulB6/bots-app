import { isGroupBot, resolveBotProjectId, type Bot, type BotFolder } from "./bots.ts";

export interface Project {
  id: string;
  name: string;
  cwd: string;
}

export interface Workspace {
  bots: ChatBot[];
  projects: Project[];
  folders: BotFolder[];
  cwd: string;
  provider: string;
}

export interface ChatBot extends Bot {
  cwd: string;
}

export function groupCandidates(bots: ChatBot[], folders: BotFolder[], projectId: string | null) {
  return bots.filter((bot) => !isGroupBot(bot) && resolveBotProjectId(folders, bot) === projectId);
}

export function groupMembers(bots: ChatBot[], group: ChatBot): ChatBot[] {
  return (group.members ?? []).flatMap(
    (id) => bots.find((bot) => bot.id === id && !isGroupBot(bot)) ?? [],
  );
}

export type Part = { type: "text"; text: string } | { type: "tool"; name: string; input: unknown };

export interface Turn {
  id: number;
  prompt: string;
  /** Present for messages sent through bot_message. */
  sender?: string;
  parts: Part[];
  status: "running" | "done" | "stopped" | "error";
  error?: string;
}

export type ChatEvent = { history: Turn[] } | { turn: Turn };
