import { afterEach, expect, it, vi } from "vitest";
import type { LiveUpdate, Snapshot } from "../shared/chat.ts";
import { listen, merge } from "./live.ts";

class Source {
  static CLOSED = 2;
  static opened: Source[] = [];
  readyState = 0;
  onerror?: () => void;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  close = vi.fn();
  constructor() {
    Source.opened.push(this);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Source.opened = [];
});

it("reopens a permanently closed stream and cancels retries on unmount", () => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("EventSource", Source);
  const receive = vi.fn();
  const stop = listen(receive);
  try {
    const first = Source.opened[0];
    first.onerror!();
    vi.advanceTimersByTime(4000);
    expect(Source.opened).toHaveLength(1);
    first.readyState = Source.CLOSED;
    first.onerror!();
    expect(receive).toHaveBeenCalledWith("offline");
    vi.advanceTimersByTime(3000);
    const second = Source.opened[1];
    second.onopen!();
    expect(receive).toHaveBeenCalledWith("open");
    second.readyState = Source.CLOSED;
    second.onerror!();
  } finally {
    stop();
  }
  vi.advanceTimersByTime(5000);
  expect(Source.opened).toHaveLength(2);
});

it("shares one connection across tabs and hands it off when the owner closes", async () => {
  vi.stubGlobal("EventSource", Source);
  let lock = Promise.resolve();
  vi.stubGlobal("navigator", {
    locks: {
      request: (_name: string, _options: unknown, enter: () => Promise<void>) =>
        (lock = lock.then(enter)),
    },
  });
  const first = listen(() => {});
  const receive = vi.fn();
  const second = listen(receive);
  try {
    await vi.waitFor(() => expect(Source.opened).toHaveLength(1));
    const change = { version: 7, workspaceChanged: true };
    Source.opened[0].onmessage!({ data: JSON.stringify(change) });
    await vi.waitFor(() => expect(receive).toHaveBeenCalledWith(change));
    first();
    await vi.waitFor(() => expect(Source.opened).toHaveLength(2));
    expect(Source.opened[0].close).toHaveBeenCalledOnce();
  } finally {
    first();
    second();
  }
});

it("merges events queued during a snapshot without duplicating messages or mixing bots", () => {
  const snapshot: Snapshot = {
    version: 4,
    approvals: [],
    running: ["a"],
    history: [{ id: 1, prompt: "test", status: "running", parts: [{ type: "text", text: "first" }] }],
    queue: { messages: [], paused: false },
  };
  const delta = (version: number, botId: string, text: string): LiveUpdate => ({
    version,
    botId,
    event: { delta: { id: 1, parts: [{ type: "text", text }] } },
  });
  const queue: LiveUpdate[] = [
    delta(4, "a", "first"),
    delta(5, "b", "other"),
    delta(6, "a", " second"),
    { version: 7, activity: { running: [], approvals: [] } },
    { version: 8, botId: "b", event: { queue: { messages: [], paused: true } } },
    { version: 9, botId: "a", event: { queue: { messages: [{ id: 1, prompt: "next" }], paused: false } } },
  ];
  const merged = queue.reduce((s, e) => merge(s, e, "a"), snapshot);
  expect(merged).toMatchObject({
    version: 9,
    running: [],
    history: [{ parts: [{ text: "first second" }] }],
    queue: { messages: [{ prompt: "next" }], paused: false },
  });
  expect(snapshot.history[0].parts).toEqual([{ type: "text", text: "first" }]);
});
