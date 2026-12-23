import { MIN_SCHEDULE_HOURS } from "../shared/chat.ts";
import { type Bot, isGroupBot, MAX_BOT_NOTES_CHARS, resolveSpeakingBot } from "../shared/bots.ts";

// Wording carried over from the old fork, where it was tuned against real models.

export const BOT_NOTES_TOOL = {
  name: "bot_notes",
  description:
    "Your notes as this chat's bot, shared by your chats. Omit `notes` to read them. Pass `notes` to replace them with what later chats should not rediscover, keeping what still holds. Empty clears them.",
  inputSchema: {
    type: "object",
    properties: { notes: { type: "string", maxLength: MAX_BOT_NOTES_CHARS } },
    additionalProperties: false,
  },
} as const;

export const BOT_MESSAGE_TOOL = {
  name: "bot_message",
  description:
    "Send `message` to a bot or group chat by name, in its current chat, and get its reply. Starts that chat if it has none.",
  inputSchema: {
    type: "object",
    properties: {
      bot: { type: "string" },
      message: { type: "string", maxLength: 120_000 },
    },
    required: ["bot", "message"],
    additionalProperties: false,
  },
} as const;

export const BOT_SCHEDULE_TOOL = {
  name: "bot_schedule",
  description:
    `This chat's one recurring schedule, which outlives this session. Use it when the user asks for something regularly. Pass \`message\` with \`everyHours\` or \`dailyAt\` to set or replace it; the app then sends you \`message\` here on each run. Pass \`cancel\` to stop it, or nothing to read it. The user confirms every change. Runs must be at least ${MIN_SCHEDULE_HOURS} hours apart; if the user wants more frequent checks, say so instead of working around it.`,
  inputSchema: {
    type: "object",
    properties: {
      message: { type: "string", maxLength: 10_000 },
      everyHours: { type: "integer", minimum: MIN_SCHEDULE_HOURS, maximum: 168 },
      dailyAt: { type: "string", description: "Local 24-hour time, HH:MM" },
      cancel: { type: "boolean" },
    },
    additionalProperties: false,
  },
} as const;

export const BOT_HISTORY_TOOL = {
  name: "bot_history",
  description:
    "Earlier messages from this chat and your archived ones, including any since summarized out of your context. Pass `query` to find messages containing all of its words, or omit it for the latest. Pass `before` with a turn number to page further back. Long messages are shortened; a narrower search shows more of each.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", maxLength: 200 }, before: { type: "integer" } },
    additionalProperties: false,
  },
} as const;

// Keeps the prompt short for users with many bots; the rest stay reachable by name.
const MAX_LISTED_BOTS = 12;

const describe = (bot: Bot) =>
  bot.role.trim() === "" ? bot.name : `${bot.name} (${bot.role.trim()})`;

/** Who the model is in a bot's chat, added to its system prompt. Empty for an unknown bot. */
export function botPrompt(bots: readonly Bot[], botId: string | null | undefined): string {
  const resolved = resolveSpeakingBot(bots, botId);
  if (!resolved) return "";
  const { chat, speaker } = resolved;
  const role = speaker.role.trim();
  const you =
    role === "" ? `You are ${speaker.name}` : `You are ${speaker.name}, the user's ${role}`;
  let lines: string[];
  if (isGroupBot(chat)) {
    const members = (chat.members ?? [])
      .map((id) => bots.find((bot) => bot.id === id))
      .filter((bot): bot is Bot => bot !== undefined && bot.id !== speaker.id && !isGroupBot(bot))
      .slice(0, MAX_LISTED_BOTS);
    const purpose = chat.role.trim() === "" ? "" : ` about ${chat.role.trim()}`;
    const withMembers =
      members.length === 0 ? "." : ` with ${members.map(describe).join(", ")}.`;
    lines = [
      `${you}, leading the "${chat.name}" group chat${purpose}${withMembers}`,
      "Hand members their parts with `bot_message`, and tell the user what they report back.",
    ];
  } else {
    const others = bots.filter((bot) => bot.id !== speaker.id).slice(0, MAX_LISTED_BOTS);
    lines = [
      `${you}. This is your ongoing chat with them.`,
      ...(others.length === 0
        ? []
        : [`You can message ${others.map(describe).join(", ")} with \`bot_message\`.`]),
    ];
  }
  return [
    ...lines,
    "Read your notes from earlier chats with `bot_notes` when this work may build on them, and save what a later chat should know.",
    "If you need something from earlier in this chat or a past one that you can no longer see, look it up with `bot_history` instead of guessing.",
  ].join(" ");
}
