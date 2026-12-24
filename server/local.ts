import { mkdirSync } from "node:fs";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { claude } from "./providers/claude.ts";
import { codex } from "./providers/codex.ts";
import { fake } from "./providers/fake.ts";

export function openLocalApp(port = 4321) {
  mkdirSync("data", { recursive: true, mode: 0o700 });
  const testing = process.env.BOTS_FAKE === "1";
  return createApp(
    openDb(testing ? "data/fake.sqlite" : "data/bots.sqlite"),
    testing ? [fake] : [claude, codex],
    {
      notesDir: testing ? "data/fake-notes" : "data/notes",
      workspacesDir: testing ? "data/fake-workspaces" : "data/workspaces",
    },
    port,
  );
}
