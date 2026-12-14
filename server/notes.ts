import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_BOT_NOTES_CHARS } from "../shared/bots.ts";

export class InvalidNotes extends Error {}

// Both the editor and MCP select the file from a known bot ID, never a tool argument.
export function botNotes(directory: string, botId: string) {
  const file = join(directory, encodeURIComponent(botId) + ".md");
  return {
    read(): string {
      try {
        return readFileSync(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw new Error("Could not read this bot’s notes.");
      }
    },
    save(notes: unknown): string {
      if (typeof notes !== "string" || notes.includes("\0"))
        throw new InvalidNotes("Notes must be plain text.");
      if (notes.length > MAX_BOT_NOTES_CHARS) {
        throw new InvalidNotes(
          `Notes cannot exceed ${MAX_BOT_NOTES_CHARS.toLocaleString("en-US")} characters.`,
        );
      }
      try {
        if (!notes.trim()) {
          rmSync(file, { force: true });
          return "";
        }
        mkdirSync(directory, { recursive: true });
        const temp = file + "." + crypto.randomUUID();
        try {
          writeFileSync(temp, notes, { flag: "wx", mode: 0o600 });
          renameSync(temp, file);
        } finally {
          rmSync(temp, { force: true });
        }
        return notes;
      } catch {
        throw new Error("Could not save this bot’s notes.");
      }
    },
  };
}
