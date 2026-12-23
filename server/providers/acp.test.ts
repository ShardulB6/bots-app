import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { acp } from "./acp.ts";
import { SessionUnavailable, type ProviderEvent } from "./provider.ts";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function fixture(mode: string) {
  dir = mkdtempSync(join(tmpdir(), "bots-acp-"));
  const log = join(dir, "log");
  const provider = acp({
    id: "agent",
    name: "Local",
    command: [
      process.execPath,
      "--experimental-strip-types",
      resolve("server/providers/fixtures/agent.ts"),
      log,
      mode,
    ],
  });
  const events: ProviderEvent[] = [];
  const request = {
    cwd: dir,
    model: "mini",
    mcpUrl: "http://127.0.0.1:4321/api/mcp/example",
    prompt: "hello",
    systemPrompt: "role and notes",
    sessionId: "existing",
  };
  const calls = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  return { provider, request, events, calls };
}

it.each(["load", "resume"])("uses ACP session/%s and skips replayed messages", async (mode) => {
  const { provider, request, events, calls } = fixture(mode);
  expect(await provider.check()).toMatchObject({ state: "ready", models: ["mini"] });
  expect(calls().map((c) => c.method)).toEqual(["initialize", "session/new"]);
  await provider.run(request, (e) => events.push(e), new AbortController().signal);
  expect(calls().slice(3)).toMatchObject([
    {
      method: "session/" + mode,
      params: { cwd: dir, sessionId: "existing", mcpServers: [{ type: "http", url: request.mcpUrl }] },
    },
    { method: "session/set_config_option", params: { configId: "engine", value: "mini" } },
    { method: "session/prompt", params: { sessionId: "existing" } },
  ]);
  expect(JSON.stringify(calls())).toContain("role and notes");
  expect(events).toEqual([
    { type: "session", id: "existing" },
    { type: "text", text: "Hello" },
    { type: "tool", name: "Read", input: { file: "a" } },
    { type: "text", text: " there" },
    ...(mode === "resume" ? [{ type: "notice", notice: "summarized" }] : []),
  ]);
  expect(calls()[0].params.clientCapabilities).toEqual({ session: { compaction: {} } });
});

it("supports older model menus, stdio MCP and agents without saved sessions", async () => {
  const { provider, request, calls } = fixture("basic");
  expect(await provider.check()).toMatchObject({ models: ["basic"] });
  await provider.run(
    {
      ...request,
      model: "basic",
      recap: () => "User: earlier\nYou: reply",
    },
    () => {},
    new AbortController().signal,
  );
  const [session, model, prompt] = calls().slice(-3);
  expect(session.params.mcpServers[0]).toMatchObject({
    command: process.execPath,
    args: expect.arrayContaining([request.mcpUrl]),
  });
  expect(model).toMatchObject({ method: "session/set_model", params: { modelId: "basic" } });
  expect(prompt.params.prompt[0].text).toMatch(/role and notes.*earlier.*reply.*hello/s);
});

it("reports missing and signed-out ACP commands", async () => {
  const { provider } = fixture("signed-out");
  expect(await provider.check()).toMatchObject({ state: "signed-out" });
  expect(
    await acp({ name: "Absent", id: "absent", command: [join(dir, "missing")] }).check(),
  ).toMatchObject({ state: "missing" });
});

it("stops a running ACP child even while awaiting a prompt response", async () => {
  const { provider, request } = fixture("wait");
  const controller = new AbortController();
  await expect(
    provider.run(
      { ...request, sessionId: null },
      (e) => {
        if (e.type === "text") controller.abort();
      },
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(controller.signal.aborted).toBe(true);
});

it("checks login and models without opening a session when ACP advertises both methods", async () => {
  const { provider, calls } = fixture("options");
  expect(await provider.check()).toEqual({ state: "ready", detail: "Signed in", models: ["mini"] });
  expect(calls().map((c) => c.method)).toEqual(["initialize", "auth/status", "session/options"]);
});

it("passes the built-in tools and both Market transports on a new ACP session", async () => {
  const { provider, request, calls } = fixture("load");
  await provider.run(
    {
      ...request,
      sessionId: null,
      mcpServers: {
        docs: { type: "http", url: "http://localhost:4313/mcp", headers: { "X-Test": "hi" } },
        local: { type: "stdio", command: "node", args: ["a b"], env: { MODE: "test" } },
      },
    },
    () => {},
    new AbortController().signal,
  );
  expect(calls()[1].params.mcpServers).toEqual([
    { name: "bots", type: "http", url: request.mcpUrl, headers: [] },
    {
      name: "docs",
      type: "http",
      url: "http://localhost:4313/mcp",
      headers: [{ name: "X-Test", value: "hi" }],
    },
    { name: "local", command: "node", args: ["a b"], env: [{ name: "MODE", value: "test" }] },
  ]);
});

it.each([true, false])(
  "handles ACP approval %s without granting permanent access or forcing an unadvertised model",
  async (allow) => {
    const { provider, request, calls } = fixture("permission");
    const seen: unknown[] = [];
    await provider.run(
      {
        ...request,
        approve: async (...args) => {
          seen.push(args);
          return allow;
        },
      },
      () => {},
      new AbortController().signal,
    );
    expect(seen).toEqual([["Run", { command: "pwd" }]]);
    expect(calls().map((c) => c.method)).toEqual([
      "initialize",
      "session/new",
      "session/prompt",
      undefined,
    ]);
    expect(calls().at(-1).result.outcome).toEqual({
      outcome: "selected",
      optionId: allow ? "once" : "deny",
    });
  },
);

it("explains an unavailable saved model before sending it to the agent", async () => {
  const { provider, request, calls } = fixture("resume");
  await expect(
    provider.run({ ...request, model: "missing" }, () => {}, new AbortController().signal),
  ).rejects.toThrow(/does not offer model.*missing.*settings/);
  expect(calls().map((call) => call.method)).toEqual(["initialize", "session/resume"]);
});

it("identifies a missing saved ACP session during load", async () => {
  const { provider, request } = fixture("missing");
  await expect(provider.run(request, () => {}, new AbortController().signal)).rejects.toBeInstanceOf(
    SessionUnavailable,
  );
});
