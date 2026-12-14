import type { TurnServers } from "../../shared/market.ts";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Part, ProviderInfo, ProviderStatus, Turn } from "../../shared/chat.ts";

export interface TurnRequest {
  cwd: string;
  model?: string;
  systemPrompt: string;
  mcpUrl: string;
  mcpServers?: TurnServers;
  prompt: string;
  sessionId: string | null;
  history?: () => Turn[];
}

export type ProviderEvent = Part | { type: "session"; id: string };

export interface Provider extends ProviderInfo {
  check(): Promise<ProviderStatus>;
  /** Resolves on completion and rejects on failure. Aborting stops just this turn. */
  run(request: TurnRequest, emit: (event: ProviderEvent) => void, signal: AbortSignal): Promise<void>;
}

// Metadata only. Never echo authentication output or the command line to the UI.
export function probe(command: string, args: string[], input = "") {
  return new Promise<{ code: number | string | null; stdout: string; stderr: string }>((resolve) => {
    const child = execFile(
      command,
      args,
      { timeout: 10000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({ code: error ? (error.code ?? null) : 0, stdout, stderr });
      },
    );
    child.stdin?.on("error", () => {}).end(input);
  });
}

export async function runJsonLines(
  command: string,
  args: string[],
  cwd: string,
  prompt: string,
  signal: AbortSignal,
  stream: { line(line: string): void; finish(): void },
) {
  const child = spawn(command, args, { cwd, signal });
  let stderr = "";
  let failure: Error | undefined;
  child.stderr.setEncoding("utf8").on("data", (text) => {
    stderr = (stderr + text).slice(-4000);
  });
  child.on("error", (error) => {
    failure ??=
      (error as NodeJS.ErrnoException).code === "ENOENT"
        ? new Error(`Could not start ${command}. Check the working folder and PATH.`)
        : error;
  });
  child.stdin.on("error", (error) => {
    failure ??= error;
  });
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (failure || signal.aborted) return;
    try {
      stream.line(line);
    } catch (error) {
      failure =
        error instanceof SyntaxError ? new Error(`Invalid JSON from ${command}.`) : (error as Error);
      child.kill();
    }
  });
  const exited = new Promise<number | null>((resolve) => child.once("close", resolve));
  child.stdin.end(prompt);
  const code = await exited;
  if (failure) throw failure;
  if (code !== 0) throw new Error(stderr.trim() || `${command} exited with code ${code}.`);
  stream.finish();
}
