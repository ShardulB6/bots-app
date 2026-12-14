import { describe, expect, it } from "vitest";

import {
  configFromDraft,
  executorDraft,
  isExecutorServer,
  joinCommandLine,
  type McpServerConfig,
  mcpServerNameProblem,
  splitCommandLine,
} from "./mcpServerForm.ts";

const http = (url: string): McpServerConfig => ({
  enabled: true,
  transport: { type: "http", url, headers: {} },
});
const stdio = (command: string, args: string[]): McpServerConfig => ({
  enabled: true,
  transport: { type: "stdio", command, args, env: {} },
});

describe("splitCommandLine", () => {
  it("keeps quoted arguments together", () => {
    expect(splitCommandLine(`npx -y server --root "/my dir" ''`)).toEqual([
      "npx",
      "-y",
      "server",
      "--root",
      "/my dir",
      "",
    ]);
  });

  it("round-trips through joinCommandLine", () => {
    const words = ["node", "a b", `say "hi"`, ""];
    expect(splitCommandLine(joinCommandLine(words))).toEqual(words);
  });
});

describe("mcpServerNameProblem", () => {
  it("accepts a valid unused name", () => {
    expect(mcpServerNameProblem("linear", new Set())).toBeNull();
  });

  it("rejects bad, reserved, long, and taken names", () => {
    expect(mcpServerNameProblem("Linear", new Set())).toBe("pattern");
    expect(mcpServerNameProblem("bots", new Set())).toBe("reserved");
    expect(mcpServerNameProblem("a".repeat(49), new Set())).toBe("tooLong");
    expect(mcpServerNameProblem("linear", new Set(["linear"]))).toBe("taken");
  });
});

describe("configFromDraft", () => {
  const draft = {
    name: "github",
    type: "http" as const,
    url: "https://api.example.com/mcp",
    commandLine: "",
    variables: [],
  };

  it("rejects two variables with the same name", () => {
    const variables = [
      { name: "Authorization", value: "a" },
      { name: "Authorization", value: "b" },
    ];
    expect(configFromDraft({ ...draft, variables }, null)).toBeNull();
  });

  it("keeps an untouched command's exact arguments", () => {
    const stored = stdio("node", ["server.js", "--flag=a b"]);
    const edit = {
      ...draft,
      type: "stdio" as const,
      url: "",
      commandLine: joinCommandLine(["node", "server.js", "--flag=a b"]),
    };
    expect(configFromDraft(edit, stored)).toEqual(stored);
  });

  it("rejects a draft without a URL or command", () => {
    expect(configFromDraft({ ...draft, url: "not a url" }, null)).toBeNull();
    expect(configFromDraft({ ...draft, type: "stdio", commandLine: "  " }, null)).toBeNull();
  });
});

describe("Executor", () => {
  it("connects to the app or the CLI and is recognized either way", () => {
    expect(isExecutorServer(configFromDraft(executorDraft("app"), null)!)).toBe(true);
    expect(isExecutorServer(configFromDraft(executorDraft("cli"), null)!)).toBe(true);
  });

  it("recognizes Executor's other endpoints, and nothing else", () => {
    expect(isExecutorServer(stdio("npx", ["-y", "executor", "mcp"]))).toBe(true);
    expect(isExecutorServer(stdio("/usr/local/bin/executor", ["mcp"]))).toBe(true);
    expect(isExecutorServer(http("http://localhost:4312/mcp"))).toBe(true);
    expect(isExecutorServer(http("https://mcp.executor.sh/mcp"))).toBe(true);
    expect(isExecutorServer(stdio("executor", ["web"]))).toBe(false);
    expect(isExecutorServer(stdio("docker", ["run", "--name", "executor", "img"]))).toBe(false);
    expect(isExecutorServer(http("https://example.com:4312/mcp"))).toBe(false);
    expect(isExecutorServer(http("https://mcp.linear.app/mcp"))).toBe(false);
  });
});
