# Bots — product spec

A local web app for chatting with persistent AI coding bots. Each bot is a named
coding agent with a role, a memory, and a project folder it works in. Like
T3 Code, it drives the agent CLIs already installed and signed in on your machine
(Claude Code, Codex, Cursor, OpenCode, …), so you bring your own subscriptions.
It has no accounts, no pairing, and no cloud.

## Who it's for

One person (me) on one computer, opening `http://localhost:4321` in a browser.

## Core ideas

- **Bot** — a name, a role prompt, a provider (which CLI) and model, an avatar,
  and a working folder. Each bot has one ongoing chat. "New chat" archives the old one.
- **Project** — a folder on disk shared by its bots. Each new project or
  unfiled bot gets a fresh folder in `data/workspaces/` by default. You can
  choose an existing folder instead. Removing a project keeps its files.
- **Folder** — an optional group of bots inside a project, just for organizing.
  Folders can have one level of subfolders. Removing a folder moves its bots
  and subfolders up one level.
- **Group chat** — a bot made of other bots. The first member leads: it gets the
  message, can hand parts to the other members, and reports back.
- **Notes** — each bot has one Markdown notes file it can read and rewrite
  between chats (max 8,000 characters). I can edit it too.

- **Schedule** — ask a bot to do something regularly ("check my email every
  5 hours", "every day at 9:00") and, once I confirm, the app sends it that
  message in its chat. One per bot, at least 5 hours apart: no 24/7 checkers.
  Runs only while the app is open; missed runs collapse into one.
  A scheduled run waits, however long it takes, for me to see and approve each
  action, even ones I allowed before. Codex can still look at things unasked: files
  on this machine and documents its MCP servers publish.
  Only Claude Code and Codex bots can have one.

## Screens

1. **Sidebar** — projects → folders → bots and group chats. Search filters by
   name. "+" on a project or folder adds a bot, group chat, or folder there.
   Nothing else lives in the sidebar (no loose threads, no inbox).
2. **Chat** — messages streaming in, tool calls shown collapsed, a composer, a
   stop button. The bot's avatar animates only while it's working.
3. **Tabs** — open chats appear as tabs across the top and survive a reload.
4. **Bot settings** — edit name, role, provider and model, avatar, location (project/folder),
   and notes. Deleting a bot deletes all its chats for good.
   The archive shows the open bot's past chats and can delete one for good.
5. **Providers** — which agent CLIs are installed and signed in, with their
   models. A missing or signed-out CLI says how to fix it.
6. **Market** — a list of MCP servers. Add one (name + command or URL) and turn
   it on for all bots or specific bots.

## Inside T3 Code

A custom T3 Code frontend (a separate repo) can show these bots in T3 Code's sidebar and chat
with them in T3 Code's own chat view. This app still runs the bots and keeps their chats, so it
has to be running. T3 Code (`t3code://app`) may list and add bots, read and send messages, stop
a reply, start a new chat, and answer permission requests. Everything else stays in this app.

## How bots run

- Every agent CLI sits behind one small `Provider` interface: check it's
  installed and signed in, list models, start or resume a session in a folder,
  send a turn, stream events back (text, tool call, done, error), and stop.
- Adapters, in build order:
  1. **Claude Code** — `claude -p --output-format stream-json --resume <id>`.
  2. **Codex** — `codex app-server` over stdio, because `codex exec` cannot ask for permission.
  3. **ACP** — one generic adapter for any CLI that speaks the Agent Client
     Protocol (Cursor, OpenCode, Gemini, and others), configured by command.
- The app never holds API keys. Each CLI uses its own login.
- A bot's role and notes go into the provider's system prompt or first message.
- Group chats can mix providers: each member runs on its own CLI.
- The app gives every bot four tools over a small built-in MCP server (passed to
  every CLI that supports MCP):
  - `bot_notes` — read or replace this bot's notes.
  - `bot_message` — send a message to another bot or group chat by name and get
    its reply.
  - `bot_schedule` — read, set, or cancel this chat's schedule.
  - `bot_history` — search earlier messages in this bot's chats, archived ones included.
- The whole chat stays on screen, but the app never resends all of it. Claude Code and
  Codex summarize their own sessions when they get long. If a session can't be reopened,
  a new one starts from a short recap of recent messages. A divider marks both.
- Stopping a turn kills that one child process (the PID we spawned).

## Out of scope (for now)

Mobile app, desktop/Electron app, remote access, login/pairing, git/worktree
features, translations, multiple users. Add one only
when I ask for it.

## Milestones

1. Create a Claude Code bot, chat with it, see the reply stream in. Chats survive a restart.
2. Projects, folders, and the sidebar tree.
3. Bot notes + `bot_notes` tool.
4. Group chats + `bot_message` tool.
5. Codex adapter, then the ACP adapter, and the Providers screen.
6. Tabs, avatars, Market page.
7. Bot settings — edit names and roles, and delete bots or groups along with their chats.

Each milestone should be usable on its own before starting the next.
