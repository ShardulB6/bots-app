/** How an MCP server is saved. Headers (URL server) or env vars (command server) are plain values. */
export type McpServerConfig = {
  enabled: boolean;
  transport:
    | { type: "http"; url: string; headers: Record<string, string> }
    | { type: "stdio"; command: string; args: string[]; env: Record<string, string> };
};

/** What the add/edit form holds while the user types. */
export interface McpServerDraft {
  name: string;
  type: "http" | "stdio";
  url: string;
  /** The command and its arguments, as typed in a shell. */
  commandLine: string;
  /** Headers for a URL server, environment variables for a command one. */
  variables: { name: string; value: string }[];
}

const NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
// The app's own MCP server, which gives bots `bot_notes` and `bot_message`.
const RESERVED_NAMES = new Set(["bots"]);

export type McpServerNameProblem = "empty" | "pattern" | "tooLong" | "reserved" | "taken";

export function mcpServerNameProblem(
  name: string,
  takenNames: ReadonlySet<string>,
): McpServerNameProblem | null {
  const trimmed = name.trim();
  if (trimmed === "") return "empty";
  if (trimmed.length > 48) return "tooLong";
  if (!NAME_PATTERN.test(trimmed)) return "pattern";
  if (RESERVED_NAMES.has(trimmed)) return "reserved";
  if (takenNames.has(trimmed)) return "taken";
  return null;
}

/** Splits a command line on whitespace, keeping single- or double-quoted runs together. */
export function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let current = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
    } else if (/\s/.test(char)) {
      if (inWord) words.push(current);
      current = "";
      inWord = false;
    } else {
      current += char;
      inWord = true;
    }
  }
  if (inWord) words.push(current);
  return words;
}

export function joinCommandLine(words: readonly string[]): string {
  return words
    .map((word) =>
      word === "" || /[\s"']/.test(word) ? (word.includes('"') ? `'${word}'` : `"${word}"`) : word,
    )
    .join(" ");
}

export function draftFromConfig(name: string, config: McpServerConfig): McpServerDraft {
  const t = config.transport;
  const pairs = (record: Record<string, string>) =>
    Object.entries(record).map(([name, value]) => ({ name, value }));
  return t.type === "http"
    ? { name, type: "http", url: t.url, commandLine: "", variables: pairs(t.headers) }
    : {
        name,
        type: "stdio",
        url: "",
        commandLine: joinCommandLine([t.command, ...t.args]),
        variables: pairs(t.env),
      };
}

/** The config to save, or null while the draft can't be saved. */
export function configFromDraft(
  draft: McpServerDraft,
  original: McpServerConfig | null,
): McpServerConfig | null {
  const variables: Record<string, string> = {};
  for (const variable of draft.variables) {
    const name = variable.name.trim();
    if (name === "") {
      if (variable.value === "") continue;
      return null;
    }
    if (name in variables) return null;
    variables[name] = variable.value;
  }
  const enabled = original?.enabled ?? true;
  if (draft.type === "http") {
    const url = draft.url.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) return null;
    return { enabled, transport: { type: "http", url, headers: variables } };
  }
  const prev = original?.transport;
  // The text can't always round-trip, so an untouched command keeps its exact words.
  const [command, ...args] =
    prev?.type === "stdio" && draft.commandLine === joinCommandLine([prev.command, ...prev.args])
      ? [prev.command, ...prev.args]
      : splitCommandLine(draft.commandLine);
  if (command === undefined || command.trim() === "") return null;
  return { enabled, transport: { type: "stdio", command, args, env: variables } };
}

// Executor (https://executor.sh) connects agents to many APIs through one MCP server.
export const EXECUTOR_DOWNLOAD_URL = "https://executor.sh/#install";
const EXECUTOR_LOCAL_URL = "http://127.0.0.1:4312/mcp";

/** The Executor desktop app's local URL, or the CLI's `executor mcp` command. */
export const executorDraft = (via: "app" | "cli"): McpServerDraft => ({
  name: "executor",
  type: via === "app" ? "http" : "stdio",
  url: via === "app" ? EXECUTOR_LOCAL_URL : "",
  commandLine: via === "app" ? "" : "executor mcp",
  variables: [],
});

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isExecutorServer(config: McpServerConfig): boolean {
  const t = config.transport;
  if (t.type === "http") {
    try {
      const url = new URL(t.url);
      return (
        url.pathname === "/mcp" &&
        ((LOOPBACK_HOSTS.has(url.hostname) && url.port === "4312") ||
          url.hostname === "mcp.executor.sh")
      );
    } catch {
      return false;
    }
  }
  const words = [t.command.split(/[\\/]/).pop(), ...t.args];
  return words.some((word, at) => word === "executor" && words[at + 1] === "mcp");
}
