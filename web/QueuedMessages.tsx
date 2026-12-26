import { useState } from "react";
import type { Queue, QueuedMessage } from "../shared/chat.ts";
import { Icon } from "./Icon.tsx";

// A longer queue shows its first messages and a button that shows the rest.
const VISIBLE = 3;

/** Messages waiting at the end of the chat. Dashed, because they have not been sent yet. */
export function QueuedMessages({
  queue,
  editing,
  busy,
  canSend,
  working,
  send,
  edit,
  cancelEdit,
  remove,
}: {
  queue: Queue;
  editing?: number;
  busy: boolean;
  canSend: boolean;
  working: boolean;
  send: (message: QueuedMessage) => void;
  edit: (message: QueuedMessage) => void;
  cancelEdit: () => void;
  remove: (message: QueuedMessage) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const { messages, paused } = queue;
  if (!messages.length) return null;
  const long = messages.length > VISIBLE;
  const shown = long && !showAll ? messages.slice(0, VISIBLE - 1) : messages;
  return (
    <section aria-label="Queued messages" className="flex flex-col items-end gap-3">
      <p className="text-xs text-stone-500" aria-live="polite">
        {messages.length} queued{paused && " · Paused"}
      </p>
      <ol className="flex w-full flex-col items-end gap-3">
        {shown.map((message) => (
          <li key={message.id} className="flex w-full flex-col items-end gap-1">
            <div
              className={`max-w-[86%] rounded-2xl border border-dashed px-4 py-2.5 whitespace-pre-wrap ${message.id === editing ? "border-stone-500" : "border-stone-300 text-stone-600"}`}
            >
              {message.prompt}
            </div>
            <div className="flex items-center gap-1 text-xs text-stone-500 [&_svg]:size-3.5!">
              {message.id === editing ? (
                <>
                  Editing below
                  <button className="rounded-md px-2 py-1 hover:bg-stone-100" onClick={cancelEdit}>
                    Cancel
                  </button>
                </>
              ) : message.sending ? (
                <span className="px-2 py-1" title="The bot reads it when its current step ends">
                  Sending…
                </span>
              ) : (
                <>
                  {canSend && (
                    <button
                      className="flex items-center gap-1 rounded-md px-2 py-1 enabled:hover:bg-stone-100"
                      title={working ? "Send into the current reply" : "Start a reply with this message"}
                      disabled={busy}
                      onClick={() => send(message)}
                    >
                      <Icon name="send" />
                      Send now
                    </button>
                  )}
                  <button
                    className="icon-button"
                    aria-label="Edit queued message"
                    title="Edit"
                    // Switching would drop the changes in the composer.
                    disabled={busy || editing !== undefined}
                    onClick={() => edit(message)}
                  >
                    <Icon name="pencil" />
                  </button>
                  <button
                    className="icon-button"
                    aria-label="Remove queued message"
                    title="Remove from queue"
                    disabled={busy}
                    onClick={() => remove(message)}
                  >
                    <Icon name="close" />
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
      {long && (
        <button
          className="rounded-md px-2 py-1 text-xs text-stone-500 hover:bg-stone-100"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? "Show fewer" : `Show all ${messages.length} queued`}
        </button>
      )}
    </section>
  );
}
