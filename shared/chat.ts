import type { Bot, BotFolder } from "./bots.ts";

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

export type Part = { type: "text"; text: string } | { type: "tool"; name: string; input: unknown };

export interface Turn {
  id: number;
  prompt: string;
  parts: Part[];
  status: "running" | "done" | "stopped" | "error";
  error?: string;
}

export type ChatEvent = { history: Turn[] } | { turn: Turn };
