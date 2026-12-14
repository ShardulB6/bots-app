// Scripted ACP peer. Records the exact wire messages without contacting a model.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [, , log, mode] = process.argv;
const send = (body: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...body }));
const menu = {
  configOptions: [
    {
      id: "engine",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: "mini",
      options: [{ name: "Local", group: "local", options: [{ value: "mini", name: "Mini" }] }],
    },
  ],
};
for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync(log, line + "\n");
  const { id, method, params } = JSON.parse(line);
  const reply = (result: object) => send({ id, result });
  const update = (update: object) =>
    send({ method: "session/update", params: { sessionId: params.sessionId, update } });
  const chunk = (text: string) =>
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  switch (method) {
    case "initialize":
      reply({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: mode === "load",
          auth: mode === "options" ? { status: {} } : {},
          sessionCapabilities:
            mode === "resume"
              ? { resume: {}, systemPrompt: {} }
              : mode === "options"
                ? { options: {} }
                : {},
          mcpCapabilities: { http: mode !== "basic" },
        },
      });
      break;
    case "auth/status":
      reply({ state: "authenticated" });
      break;
    case "session/options":
      reply(menu);
      break;
    case "session/new":
      if (mode === "signed-out") send({ id, error: { code: -32000, message: "Auth required" } });
      else if (mode === "basic")
        reply({
          sessionId: "fresh",
          models: { availableModels: [{ modelId: "basic", name: "Basic" }], currentModelId: "basic" },
        });
      else reply({ sessionId: "fresh", ...menu });
      break;
    case "session/load":
    case "session/resume":
      chunk("old");
      reply(menu);
      break;
    case "session/set_config_option":
      reply(menu);
      break;
    case "session/set_model":
      reply({});
      break;
    case "session/prompt":
      chunk("Hello");
      if (mode === "wait") break;
      update({ sessionUpdate: "tool_call", toolCallId: "t", title: "Read", rawInput: { file: "a" } });
      chunk(" there");
      reply({ stopReason: "end_turn" });
      break;
    default:
      send({ id, error: { code: -32601, message: "Unexpected method" } });
  }
}
