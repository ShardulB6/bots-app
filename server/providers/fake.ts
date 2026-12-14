import { setTimeout as sleep } from "node:timers/promises";
import type { Provider } from "./provider.ts";

export const fake: Provider = {
  id: "fake",
  name: "Fake provider",
  async check() {
    return { state: "ready", detail: "Local test provider", models: ["echo"] };
  },
  async run({ sessionId, prompt }, emit, signal) {
    emit({ type: "session", id: sessionId ?? crypto.randomUUID() });
    emit({ type: "text", text: "Checking…\n" });
    await sleep(250, undefined, { signal });
    emit({ type: "tool", name: "Echo", input: { prompt } });
    for (const word of ("Echo: " + prompt).split(/(?<=\s)/)) {
      await sleep(80, undefined, { signal });
      emit({ type: "text", text: word });
    }
  },
};
