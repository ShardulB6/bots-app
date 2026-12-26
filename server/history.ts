import type { Turn } from "../shared/chat.ts";

const RECAP_TURNS = 10;
const RECAP_CHARS = 12_000;
const SEARCH_TURNS = 10;
const SEARCH_CHARS = 8_000;

// Tool calls stay out: they can be huge, and the reply says what mattered.
const replyText = (turn: Turn) =>
  turn.parts
    .flatMap((part) =>
      part.type === "text"
        ? [part.text]
        : part.type === "message"
          ? [`[User, during this reply: ${part.text}]`]
          : [],
    )
    .join("\n");

/** Shortens text to about `max` characters: around the first search word, or else keeping both ends. */
function clip(text: string, max: number, words: string[] = []) {
  if (text.length <= max) return text;
  const lower = text.toLowerCase();
  const found = words.map((word) => lower.indexOf(word)).filter((i) => i >= 0);
  const half = Math.floor(max / 2);
  let short: string;
  if (found.length) {
    const start = Math.max(0, Math.min(Math.min(...found) - half, text.length - max));
    const end = start + max;
    short = (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
  } else short = text.slice(0, half) + "\n…\n" + text.slice(-half);
  // A cut can split an emoji, and model APIs reject the broken half.
  return short.toWellFormed();
}

/** Recent finished turns, to open a session that starts without them. Empty if there are none. */
export function recap(turns: Turn[]): string {
  const lines: string[] = [];
  let left = RECAP_CHARS;
  for (const turn of turns.filter((t) => t.status === "done").slice(-RECAP_TURNS).reverse()) {
    const text = `${turn.sender ?? "User"}: ${clip(turn.prompt, 2000)}\nYou: ${clip(replyText(turn), 3000)}`;
    if (text.length > left) break;
    left -= text.length;
    lines.unshift(text);
  }
  if (!lines.length) return "";
  return [
    "This is a new session. These are the latest messages from this chat, already answered. Look up older ones with `bot_history`.",
    ...lines,
    "New message:",
  ].join("\n\n");
}

/**
 * The newest turns containing every word of `query`, oldest first. Fewer matches show more of each.
 * Turns before `chatStart` are from the bot's archived chats.
 */
export function searchHistory(turns: Turn[], query = "", before = Infinity, chatStart = 0) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = turns.filter((turn) => {
    if (turn.status === "running" || turn.id >= before) return false;
    const text = `${turn.prompt}\n${replyText(turn)}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const shown = matches.slice(-SEARCH_TURNS);
  const max = Math.floor(SEARCH_CHARS / shown.length / 2);
  return {
    turns: shown.map((turn) => ({
      turn: turn.id,
      chat: turn.id < chatStart ? "archived" : "current",
      from: turn.sender ?? "User",
      message: clip(turn.prompt, max, words),
      reply: clip(replyText(turn), max, words),
      status: turn.status === "done" ? undefined : turn.status,
    })),
    olderMatches: matches.length - shown.length,
  };
}
