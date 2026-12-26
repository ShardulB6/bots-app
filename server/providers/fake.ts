import { setTimeout as sleep } from "node:timers/promises";
import type { Provider } from "./provider.ts";

export const fake: Provider = {
  id: "fake",
  name: "Fake provider",
  async check() {
    return { state: "ready", detail: "Local test provider", models: ["echo"] };
  },
  async run({ sessionId, prompt, onSteerable }, emit, signal) {
    const messages: { id: string; text: string }[] = [];
    emit({ type: "session", id: sessionId ?? crypto.randomUUID() });
    emit({ type: "text", text: "Checking…\n" });
    await sleep(250, undefined, { signal });
    emit({ type: "tool", name: "Echo", input: { prompt } });
    onSteerable?.((message) => messages.push(message));
    async function echo(text: string) {
      for (const word of ("Echo: " + text).split(/(?<=\s)/)) {
        await sleep(80, undefined, { signal });
        emit({ type: "text", text: word });
      }
    }
    await echo(prompt);
    for (let next = messages.shift(); next; next = messages.shift()) {
      emit({ type: "steered", id: next.id });
      await echo(next.text);
    }
  },
};
