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
let pendingId;
for await (const line of createInterface({ input: process.stdin })) {
  appendFileSync(log, line + "\n");
  const { id, method, params } = JSON.parse(line);
  const reply = (result: object) => send({ id, result });
  const update = (update: object) =>
    send({ method: "session/update", params: { sessionId: params.sessionId, update } });
  const chunk = (text: string) =>
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  if (id === "permission") {
    send({ id: pendingId, result: { stopReason: "end_turn" } });
    continue;
  }
  switch (method) {
    case "initialize":
      reply({
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: mode === "load" || mode === "missing",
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
      else if (mode === "permission") reply({ sessionId: "fresh" });
      else if (mode === "basic")
        reply({
          sessionId: "fresh",
          models: { availableModels: [{ modelId: "basic", name: "Basic" }], currentModelId: "basic" },
        });
      else reply({ sessionId: "fresh", ...menu });
      break;
    case "session/load":
    case "session/resume":
      if (mode === "missing") {
        send({
          id,
          error: { code: -32002, message: "Resource not found", data: { sessionId: params.sessionId } },
        });
        break;
      }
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
      if (mode === "permission") {
        pendingId = id;
        send({
          id: "permission",
          method: "session/request_permission",
          params: {
            sessionId: params.sessionId,
            toolCall: { toolCallId: "cmd", title: "Run", rawInput: { command: "pwd" } },
            options: [
              { optionId: "always", kind: "allow_always", name: "Always" },
              { optionId: "once", kind: "allow_once", name: "Once" },
              { optionId: "deny", kind: "reject_once", name: "Deny" },
            ],
          },
        });
        break;
      }
      chunk("Hello");
      if (mode === "wait") break;
      update({ sessionUpdate: "tool_call", toolCallId: "t", title: "Read", rawInput: { file: "a" } });
      chunk(" there");
      if (params.sessionId === "existing" && mode === "resume")
        for (const status of ["in_progress", "completed", "completed"])
          update({ sessionUpdate: "compaction_update", compactionId: "c", status });
      reply({ stopReason: "end_turn" });
      break;
    default:
      send({ id, error: { code: -32601, message: "Unexpected method" } });
  }
}
