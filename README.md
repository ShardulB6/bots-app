# Bots

Chat with persistent coding agents on your own machine. Bots uses your installed
agent CLIs and their existing logins. It keeps chats, notes and workspaces locally.

## Install on macOS or Linux

You'll need Git 2.49+, Node.js 22.12+ and pnpm 12. Sign in to at least one
supported CLI, such as Codex or Claude Code, before chatting.

[Review the pinned version](https://github.com/ShardulB6/bots-app/tree/cb13d569b6e8faca0b663f172a9fcc5b1b7d25a9)
and its [launcher](https://github.com/ShardulB6/bots-app/blob/cb13d569b6e8faca0b663f172a9fcc5b1b7d25a9/bots).
Then run this one command in a terminal.

```sh
mkdir -m 700 "$HOME/.bots" && git clone --depth 1 --revision=cb13d569b6e8faca0b663f172a9fcc5b1b7d25a9 https://github.com/ShardulB6/bots-app.git "$HOME/.bots" && "$HOME/.bots/bots" install
```

This stops if `~/.bots` already exists. It checks out the exact commit above,
installs the locked dependencies with lifecycle scripts disabled, and builds the
web app. The build still runs code from the project and its dependencies as your
user. The installer leaves your shell profile alone and sets up no background
service or automatic updates.

If you already have a trusted checkout, run `./bots install` there instead.
To retry a failed dependency install or build, run `~/.bots/bots install` in the
downloaded copy.

## Run

```sh
~/.bots/bots
```

Open [Bots](http://127.0.0.1:4321) and keep the terminal open. Press Ctrl+C to
stop the server. Run the same command to start it again. Bots listens only on
this computer. Only connect agents and MCP servers you trust with your files.

## Data and removal

Each checkout has its own `data/` directory. The installer leaves other checkouts
alone. To uninstall, stop Bots and **back up `~/.bots/data/` first**.
The `workspaces/` folder inside it can contain your actual projects. After
verifying your backup, remove the `~/.bots` folder. Projects you selected
outside that folder stay where they are.
