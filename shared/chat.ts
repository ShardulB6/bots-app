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
  providers: ProviderInfo[];
}

/** The shortest gap between scheduled runs. Shorter ones would amount to 24/7 checking. */
export const MIN_SCHEDULE_HOURS = 5;

/** A message the app sends to a bot's chat on a timer. Has either everyHours or dailyAt. */
export interface Schedule {
  message: string;
  everyHours?: number;
  /** Local time, HH:MM. */
  dailyAt?: string;
  nextRun: number;
}

export const scheduleLabel = ({ dailyAt, everyHours }: Omit<Schedule, "nextRun">) =>
  dailyAt ? `Daily at ${dailyAt}` : `Every ${everyHours} hours`;

export interface ChatBot extends Bot {
  cwd: string;
  schedule?: Schedule;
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
  const removed = [bot];
  const groups: { group: ChatBot; members: string[]; lead: ChatBot }[] = [];
  for (const group of bots) {
    if (!group.members?.includes(bot.id)) continue;
    const remaining = groupMembers(bots, group).filter((member) => member.id !== bot.id);
    if (!remaining.length) removed.push(group);
    else groups.push({ group, members: remaining.map((member) => member.id), lead: remaining[0] });
  }
  return { removed, groups };
}

export type Part =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: unknown }
  /** What I sent into the reply while it was running. */
  | { type: "message"; text: string }
  /** What happened to the bot's memory of this chat. The transcript itself never changes. */
  | { type: "notice"; notice: "summarized" | "recap" };

export interface Turn {
  id: number;
  prompt: string;
  /** Present for messages sent through bot_message. */
  sender?: string;
  parts: Part[];
  status: "running" | "done" | "stopped" | "error";
  error?: string;
}

/** A message sent while the bot was busy. It starts its own turn once its turn comes. */
export interface QueuedMessage {
  id: number;
  prompt: string;
  /** Handed to the running reply, but the agent hasn't read it yet. */
  sending?: boolean;
}
export interface Queue {
  messages: QueuedMessage[];
  /** After Stop, a failed reply or a restart, nothing is sent until I resume or send a message. */
  paused: boolean;
  /** The running reply can take a message now. */
  canSteer?: boolean;
}

export type HistoryEvent =
  | { history: Turn[] }
  | { turn: Turn }
  | { delta: { id: number; parts: Part[] } };
export type ChatEvent = HistoryEvent | { queue: Queue };

export interface Approval {
  id: string;
  bot: string;
  cwd: string;
  title: string;
  input: unknown;
  canAllowForChat?: boolean;
  /** From a scheduled run. Stays open until answered. */
  waits?: boolean;
  /** Wording for requests that are not a one-time tool permission. */
  wording?: { heading: string; confirm: string };
}
export interface Activity {
  running: string[];
  approvals: Approval[];
}
export interface ArchiveEntry {
  botId: string;
  avatar?: string;
  id: number;
  name: string;
  prompt: string | null;
  count: number;
}

export function appendPart(parts: Part[], part: Part) {
  const last = parts.at(-1);
  if (last?.type === "text" && part.type === "text") last.text += part.text;
  else parts.push({ ...part });
}

export function applyUpdate(prev: Turn[], event: HistoryEvent): Turn[] {
  if ("history" in event) return event.history;
  const last = prev.at(-1);
  if ("turn" in event)
    return last?.id === event.turn.id ? [...prev.slice(0, -1), event.turn] : [...prev, event.turn];
  if (!last || event.delta.id !== last.id) return prev;
  const parts = last.parts.slice();
  if (parts.length) parts[parts.length - 1] = { ...parts[parts.length - 1] };
  for (const part of event.delta.parts) appendPart(parts, part);
  return [...prev.slice(0, -1), { ...last, parts }];
}

export type LiveUpdate = { version: number } & (
  | { workspaceChanged: true }
  | { activity: Activity }
  | { botId: string; event: ChatEvent }
);
export interface Snapshot extends Activity {
  version: number;
  history: Turn[];
  queue: Queue;
}
