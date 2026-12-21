# Bots

A local, single-user web app for chatting with persistent coding bots that run
on the agent CLIs installed on this machine (Claude Code, Codex, ACP agents).
Read `SPEC.md` before any feature work; it defines what we're building and what
we're not.

## Stack

- One package, TypeScript everywhere, Node 22+, pnpm.
- `server/` — Hono HTTP server. SQLite via `better-sqlite3`, one `db.ts` with plain SQL.
  Streams chat output to the browser with Server-Sent Events (no WebSockets).
- `web/` — React + Vite + Tailwind. Plain `fetch` and `EventSource`; no state library
  until one is clearly needed.
- Bots run by spawning installed agent CLIs. Each CLI gets one adapter file in
  `server/providers/` behind the shared `Provider` interface; CLI-specific code
  stays in its adapter, never in routes or UI.
- Never call a model API directly and never ask for an API key. Each CLI uses its own login.
- For tests, use the fake provider in `server/providers/fake.ts` so nothing spends tokens.

## Carried over from the old version

These files came from the old T3 Code fork and already work (tests pass). Build on them; don't rewrite them:

- `shared/bots.ts` — the `Bot` and `BotFolder` types, where a bot runs, who leads a group chat.
- `server/botPrompt.ts` — the system-prompt text and the `bot_notes` / `bot_message` tool wording.
  This wording was tuned against real models; change it only when asked.
- `web/bots/sprites.ts`, `web/bots/BotAvatar.tsx`, `web/lib/visibleAnimation.ts` — the animated avatars.
- `web/market/mcpServerForm.ts` (+ test) — the add/edit MCP server form logic and Executor preset.

## The old version, for reference

The old fork is at `~/work/proj/t3code`, on its `origin/main` branch (GitHub: ShardulB6/bots).
Read it with `git -C ~/work/proj/t3code show origin/main:<path>`, never by checking out
or editing anything there. Use it to see how a feature behaved, then build the simple version
here. Do not copy its architecture (Effect, event sourcing, contracts packages, i18n).

| Feature                 | Where it lived in the old fork                                          |
| ----------------------- | ----------------------------------------------------------------------- |
| Bot sidebar tree        | `apps/web/src/components/sidebar/SidebarBotList.tsx`                    |
| Bot settings            | `apps/web/src/components/settings/BotsSettings.tsx`                     |
| Market page             | `apps/web/src/components/market/MarketPage.tsx`, `McpServerDialog.tsx`  |
| Bot notes storage       | `apps/server/src/orchestration-v2/BotMemory.ts`                         |
| Bot tools (MCP)         | `apps/server/src/mcp/toolkits/bot/handlers.ts`                          |
| Persistent chat tabs    | commit `29f064e985` (`git -C ~/work/proj/t3code show 29f064e985`)       |
| Claude / Codex adapters | `apps/server/src/provider/` (look at how they spawn and parse the CLIs) |

## Run

- `pnpm dev` starts the server and Vite together at http://localhost:4321.
- `pnpm test` runs Vitest. `pnpm typecheck` runs `tsc --noEmit`.
- Data lives in `./data/` (git-ignored). Back up `data/workspaces/` before
  resetting data or removing a worktree. It can contain project files.

## Rules

- Local only: the server listens on `127.0.0.1`. No auth, no pairing, no remote access.
- Keep it small. Build the current milestone in `SPEC.md`, nothing beyond it.
  If something seems worth adding, ask first.
- Prefer one obvious file over layers of abstraction. No new dependency without a reason.
- Only kill processes you spawned yourself, by their saved PID.
- Before calling a task done: run `pnpm typecheck` and `pnpm test`, then say how
  you checked it works (what you clicked or ran).
- If something I asked for is unclear, ask one short question instead of guessing.
- Commit messages: short, plain English, e.g. `add bot notes editor`.
