import { useEffect, useState, useRef } from "react";
import { applyUpdate, type LiveUpdate, type Queue, type Snapshot } from "../shared/chat.ts";
import { api, ApiError } from "./api.ts";

// One window owns the EventSource. The browser hands the lock to another
// window when it closes. A standalone stream also works without Web Locks.
type Receive = (event: LiveUpdate | "open" | "offline") => void;
export function listen(receive: Receive) {
  const channel =
    navigator.locks && typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel("bots-live")
      : null;
  const controller = new AbortController();
  function connect() {
    if (controller.signal.aborted) return;
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    function publish(event: LiveUpdate | "open" | "offline") {
      if (controller.signal.aborted) return;
      channel?.postMessage(event);
      receive(event);
    }
    function open() {
      source = new EventSource("/api/live");
      source.onopen = () => publish("open");
      source.onerror = () => {
        publish("offline");
        // HTTP errors can close an EventSource permanently.
        if (source.readyState === EventSource.CLOSED && !controller.signal.aborted)
          retry = setTimeout(open, 3000);
      };
      source.onmessage = (e) => publish(JSON.parse(e.data));
    }
    open();
    return new Promise<void>((resolve) => {
      controller.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(retry);
          source.close();
          resolve();
        },
        { once: true },
      );
    });
  }
  if (channel) {
    channel.onmessage = (e) => receive(e.data);
    void navigator.locks.request("bots-live", { signal: controller.signal }, connect).catch(() => {
      if (!controller.signal.aborted) void connect();
    });
  } else void connect();
  return () => {
    controller.abort();
    channel?.close();
  };
}

export function merge(s: Snapshot, event: LiveUpdate, botId?: string) {
  if ("workspaceChanged" in event || event.version <= s.version) return s;
  if ("activity" in event) return { ...s, ...event.activity, version: event.version };
  if (event.botId !== botId) return s;
  if ("queue" in event.event) return { ...s, version: event.version, queue: event.event.queue };
  return { ...s, version: event.version, history: applyUpdate(s.history, event.event) };
}
const NO_QUEUE: Queue = { messages: [], paused: false };
export function useLive(botId?: string) {
  const [workspaceRevision, refresh] = useState(0);
  const [state, setState] = useState<Snapshot & { botId?: string; online: boolean }>({
    version: 0,
    running: [],
    approvals: [],
    history: [],
    queue: NO_QUEUE,
    online: false,
  });
  // Keep the connection (and lock) when switching chats. Only the snapshot changes.
  const receive = useRef<Receive>(() => {});
  useEffect(() => listen((event) => receive.current(event)), []);
  useEffect(() => {
    let generation = 0;
    let queue: LiveUpdate[] | undefined;
    let retry: ReturnType<typeof setTimeout>;
    async function sync() {
      clearTimeout(retry);
      const current = ++generation;
      queue = [];
      try {
        const snapshot = await api<Snapshot>(
          "snapshot" + (botId ? "?bot=" + encodeURIComponent(botId) : ""),
        );
        if (current !== generation) return;
        const next = queue.reduce((s, e) => merge(s, e, botId), snapshot);
        queue = undefined;
        setState({ ...next, botId, online: true });
      } catch (error) {
        if (current !== generation) return;
        if (error instanceof ApiError && error.status === 404) {
          queue = undefined;
          refresh((n) => n + 1);
          return;
        }
        setState((s) => ({ ...s, online: false }));
        retry = setTimeout(sync, 3000);
      }
    }
    receive.current = (event) => {
      if (event === "open") {
        refresh((n) => n + 1);
        void sync();
      } else if (event === "offline") {
        generation++;
        clearTimeout(retry);
        queue = undefined;
        setState((s) => ({ ...s, online: false }));
      } else if ("workspaceChanged" in event) refresh((n) => n + 1);
      else if ("activity" in event || event.botId === botId) {
        if (queue) queue.push(event);
        else setState((s) => ({ ...s, ...merge(s, event, botId) }));
      }
    };
    void sync();
    return () => {
      generation++;
      clearTimeout(retry);
      receive.current = () => {};
    };
  }, [botId]);
  return {
    ...state,
    workspaceRevision,
    history: state.botId === botId ? state.history : [],
    queue: state.botId === botId ? state.queue : NO_QUEUE,
    online: state.botId === botId ? state.online : undefined,
  };
}
