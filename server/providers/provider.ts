import type { Part } from "../../shared/chat.ts";

export interface TurnRequest {
  cwd: string;
  model?: string;
  systemPrompt: string;
  mcpUrl: string;
  prompt: string;
  sessionId: string | null;
}

export type ProviderEvent = Part | { type: "session"; id: string };

export interface Provider {
  id: string;
  name: string;
  /** Resolves on completion and rejects on failure. Aborting stops just this turn. */
  run(request: TurnRequest, emit: (event: ProviderEvent) => void, signal: AbortSignal): Promise<void>;
}
