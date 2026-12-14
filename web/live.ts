import { useEffect, useState, useRef } from "react";
import { applyUpdate, type LiveUpdate, type Snapshot } from "../shared/chat.ts";
import { api } from "./api.ts";

// One window owns the EventSource. The browser hands the lock to another
// window when it closes. A standalone stream also works without Web Locks.
type Receive = (event: LiveUpdate | "open" | "offline") => void;
function listen(receive: Receive) {
  const channel =
    navigator.locks && typeof BroadcastChannel !== "undefined"
      ? new BroadcastChannel("bots-live")
      : null;
  const controller = new AbortController();
  function connect() {
    if (controller.signal.aborted) return;
    const source = new EventSource("/api/live");
    function publish(event: LiveUpdate | "open" | "offline") {
      if (controller.signal.aborted) return;
      channel?.postMessage(event);
      receive(event);
    }
    source.onopen = () => publish("open");
    source.onerror = () => publish("offline");
    source.onmessage = (e) => publish(JSON.parse(e.data));
    return new Promise<void>((resolve) => {
      controller.signal.addEventListener(
        "abort",
        () => {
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

export function useLive(botId?: string) {
  const [state, setState] = useState<Snapshot & { botId?: string; online: boolean }>({
    version: 0,
    running: [],
    approvals: [],
    history: [],
    online: false,
  });
  // Keep the connection (and lock) when switching chats. Only the snapshot changes.
  const receive = useRef<Receive>(() => {});
  useEffect(() => listen((event) => receive.current(event)), []);
  useEffect(() => {
    let generation = 0;
    let queue: LiveUpdate[] | undefined;
    let retry: ReturnType<typeof setTimeout>;
    function merge(s: Snapshot, event: LiveUpdate) {
      if (event.version <= s.version) return s;
      if ("activity" in event) return { ...s, ...event.activity, version: event.version };
      if (event.botId !== botId) return s;
      return { ...s, version: event.version, history: applyUpdate(s.history, event.event) };
    }
    async function sync() {
      clearTimeout(retry);
      const current = ++generation;
      queue = [];
      try {
        const snapshot = await api<Snapshot>(
          "snapshot" + (botId ? "?bot=" + encodeURIComponent(botId) : ""),
        );
        if (current !== generation) return;
        const next = queue.reduce(merge, snapshot);
        queue = undefined;
        setState({ ...next, botId, online: true });
      } catch {
        if (current !== generation) return;
        setState((s) => ({ ...s, online: false }));
        retry = setTimeout(sync, 3000);
      }
    }
    receive.current = (event) => {
      if (event === "open") void sync();
      else if (event === "offline") {
        generation++;
        clearTimeout(retry);
        queue = undefined;
        setState((s) => ({ ...s, online: false }));
      } else if ("activity" in event || event.botId === botId) {
        if (queue) queue.push(event);
        else setState((s) => ({ ...s, ...merge(s, event) }));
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
    history: state.botId === botId ? state.history : [],
    online: state.botId === botId ? state.online : undefined,
  };
}
