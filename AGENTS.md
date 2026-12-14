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

## Run

- `pnpm dev` starts the server and Vite together at http://localhost:4321.
- `pnpm test` runs Vitest. `pnpm typecheck` runs `tsc --noEmit`.
- Data lives in `./data/` (git-ignored). Delete it to start fresh.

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
