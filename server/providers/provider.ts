import type { TurnServers } from "../../shared/market.ts";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { Part, ProviderInfo, ProviderStatus } from "../../shared/chat.ts";

/** Hands a message to a turn that is already running. */
export type Steer = (message: { id: string; text: string }) => void;

export interface TurnRequest {
  cwd: string;
  model?: string;
  systemPrompt: string;
  mcpUrl: string;
  mcpServers?: TurnServers;
  /** For providers that must authorize entire servers before starting a turn. */
  approveMarket?: () => Promise<string[]>;
  prompt: string;
  /** Nobody may be watching, so every action must be approved, whatever was allowed before. */
  scheduled?: boolean;
  sessionId: string | null;
  /** Recent messages, for agents that cannot reopen `sessionId`. */
  recap?: () => string;
  approve?: (title: string, input: unknown) => Promise<boolean>;
  /** Called once the running turn can take messages. Agents that can't do that never call it. */
  onSteerable?: (steer: Steer) => void;
}

/** `steered` means the agent has read that message. One it never reads is sent as the next turn. */
export type ProviderEvent = Part | { type: "session"; id: string } | { type: "steered"; id: string };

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

export class SessionUnavailable extends Error {}

// Only signal the process we spawned. Descendants may still have its pipes open.
export function terminate(child: ChildProcessWithoutNullStreams) {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill();
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 1500);
    timer.unref();
    child.once("exit", () => clearTimeout(timer));
  }
  child.stdin.destroy();
  child.stdout.destroy();
  child.stderr.destroy();
}

export async function runJsonLines(
  command: string,
  args: string[],
  cwd: string,
  prompt: string,
  signal: AbortSignal,
  stream: {
    line(line: string, respond: (data: object) => void): void;
    finish(): void;
    interactive?: boolean;
    finished?: boolean;
  },
) {
  signal.throwIfAborted();
  const child = spawn(command, args, { cwd });
  const stop = () => terminate(child);
  signal.addEventListener("abort", stop, { once: true });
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
      stream.line(line, (data) => {
        if (child.stdin.writable) child.stdin.write(JSON.stringify(data) + "\n");
      });
      if (stream.interactive && stream.finished) child.stdin.end();
    } catch (error) {
      failure =
        error instanceof SyntaxError ? new Error(`Invalid JSON from ${command}.`) : (error as Error);
      stop();
    }
  });
  const exited = new Promise<number | null>((resolve) => {
    let drain: NodeJS.Timeout | undefined;
    child.once("exit", (code) => {
      drain = setTimeout(() => {
        stop();
        resolve(code);
      }, 500);
    });
    child.once("close", (code) => {
      clearTimeout(drain);
      resolve(code);
    });
  });
  if (stream.interactive) child.stdin.write(prompt);
  else child.stdin.end(prompt);
  const code = await exited;
  signal.removeEventListener("abort", stop);
  signal.throwIfAborted();
  if (failure) throw failure;
  if (code !== 0) throw new Error(stderr.trim() || `${command} exited with code ${code}.`);
  stream.finish();
}
