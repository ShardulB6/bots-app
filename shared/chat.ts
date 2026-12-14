import { isGroupBot, resolveBotProjectId, type Bot, type BotFolder } from "./bots.ts";

export interface Project {
  id: string;
  name: string;
  cwd: string;
}

export interface ProviderInfo {
  id: string;
  name: string;
  command?: string[];
}

export interface ProviderStatus {
  state: "ready" | "signed-out" | "missing" | "error";
  detail: string;
  models: string[];
}

export interface Workspace {
  bots: ChatBot[];
  projects: Project[];
  folders: BotFolder[];
  cwd: string;
  providers: ProviderInfo[];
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

// Preview the same membership changes in the confirmation dialog that the server applies.
export function botRemoval(bots: ChatBot[], bot: ChatBot) {
  const archived = [bot];
  const groups: { group: ChatBot; members: string[]; lead: ChatBot }[] = [];
  for (const group of bots) {
    if (!group.members?.includes(bot.id)) continue;
    const remaining = groupMembers(bots, group).filter((member) => member.id !== bot.id);
    if (!remaining.length) archived.push(group);
    else groups.push({ group, members: remaining.map((member) => member.id), lead: remaining[0] });
  }
  return { archived, groups };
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
