import { expect, it } from "vitest";
import type { Turn } from "../shared/chat.ts";
import { recap, searchHistory } from "./history.ts";

const turn = (id: number, prompt: string, reply = "ok", status: Turn["status"] = "done"): Turn => ({
  id,
  prompt,
  status,
  parts: [
    { type: "tool", name: "Bash", input: "hidden" },
    { type: "text", text: reply },
  ],
});

it("keeps the recap small however long the chat is", () => {
  const long = Array.from({ length: 500 }, (_, i) => turn(i, `ask ${i} ` + "x".repeat(9000), "y".repeat(9000)));
  const text = recap(long);
  expect(text.length).toBeLessThan(12_500);
  expect(text).toContain("ask 498");
  expect(text).toContain("ask 499");
  expect(text.indexOf("ask 498")).toBeLessThan(text.indexOf("ask 499"));
  expect(recap(long.map((t) => ({ ...t, prompt: "hi", parts: [] }))).match(/User: hi/g)).toHaveLength(10);
  expect(recap([turn(1, "stopped", "", "stopped"), turn(2, "now", "", "running")])).toBe("");
});

it("bounds search results and shows the matching part of a long message", () => {
  const long = turn(1, "report", "🙂".repeat(20_000) + "the port is 4321" + "🙂".repeat(20_000));
  const [found] = searchHistory([long], "PORT 4321").turns;
  expect(found.reply).toContain("the port is 4321");
  expect(found.reply.length).toBeLessThan(4100);
  expect(found.reply.isWellFormed()).toBe(true);
  const many = Array.from({ length: 30 }, (_, i) => turn(i, "x".repeat(5000)));
  const result = searchHistory(many);
  expect(result.turns.map((t) => t.turn)).toEqual([20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
  expect(result.olderMatches).toBe(20);
  expect(JSON.stringify(result).length).toBeLessThan(9000);
  expect(searchHistory(many, "hidden")).toEqual({ turns: [], olderMatches: 0 });
});

it("includes what the user sent during a reply", () => {
  const sent = turn(1, "start");
  sent.parts.push({ type: "message", text: "use port 4321" });
  expect(recap([sent])).toContain("[User, during this reply: use port 4321]");
  expect(searchHistory([sent], "4321").turns).toHaveLength(1);
});
