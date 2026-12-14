import {
  configFromDraft,
  mcpServerNameProblem,
  type McpServerConfig,
  type McpServerDraft,
} from "../web/market/mcpServerForm.ts";

export interface MarketServer extends McpServerConfig {
  name: string;
  /** null includes future bots as well. */
  botIds: string[] | null;
}

export type TurnServers = Record<string, McpServerConfig["transport"]>;

export function serversFor(servers: MarketServer[], chatId: string, speakerId: string): TurnServers {
  return Object.fromEntries(
    servers
      .filter(
        ({ enabled, botIds }) =>
          enabled && (botIds === null || botIds.includes(chatId) || botIds.includes(speakerId)),
      )
      .map(({ name, transport }) => [name, transport]),
  );
}

const messages = {
  empty: "Enter a server name.",
  pattern: "Start with a lowercase letter. Use lowercase letters, digits, hyphens or underscores.",
  tooLong: "Use 48 characters or fewer for the name.",
  reserved: "The name “bots” is reserved for built-in tools.",
  taken: "That server name is already in use.",
};

export function marketServer(
  draft: McpServerDraft,
  original: MarketServer | undefined,
  taken: Set<string>,
  botIds: string[] | null,
  bots: { id: string }[],
): MarketServer | string {
  const text = (v: unknown) => typeof v === "string" && !v.includes("\0");
  if (
    !draft ||
    !text(draft.name) ||
    !["http", "stdio"].includes(draft.type) ||
    !text(draft.url) ||
    !text(draft.commandLine) ||
    !Array.isArray(draft.variables) ||
    !draft.variables.every((pair) => pair && text(pair.name) && text(pair.value))
  )
    return "Invalid server settings.";
  const problem = mcpServerNameProblem(draft.name, taken);
  if (problem) return messages[problem];
  if (
    botIds !== null &&
    (!Array.isArray(botIds) ||
      !botIds.length ||
      !botIds.every((id) => bots.some((bot) => bot.id === id)))
  )
    return "Choose at least one bot or group.";
  const config = configFromDraft(draft, original ?? null);
  if (!config) return "Check the command or URL and give each variable a unique name.";
  const t = config.transport;
  if (t.type === "http") {
    if (!URL.canParse(t.url) || !new URL(t.url).hostname) return "Enter a valid HTTP or HTTPS URL.";
    const names = Object.keys(t.headers);
    if (new Set(names.map((key) => key.toLowerCase())).size !== names.length)
      return "Header names must be unique.";
    try {
      new Headers(t.headers);
    } catch {
      return "Check the header names and values.";
    }
  } else if (Object.keys(t.env).some((key) => key.includes("=")))
    return "Environment variable names cannot contain an equals sign.";
  return { name: draft.name.trim(), ...config, botIds };
}
