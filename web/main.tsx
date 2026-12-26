import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  groupMembers,
  scheduleLabel,
  type ChatBot,
  type Schedule,
  type ArchiveEntry,
  type Queue,
  type Turn,
  type Workspace,
} from "../shared/chat.ts";
import type { Bot } from "../shared/bots.ts";
import { useLive } from "./live.ts";
import { Approvals } from "./Approvals.tsx";
import { BotAvatar } from "./bots/BotAvatar.tsx";
import { Icon } from "./Icon.tsx";
import { BotSettings } from "./bots/BotSettings.tsx";
import { AvatarEditor } from "./bots/AvatarPicker.tsx";
import { ChatTabs } from "./ChatTabs.tsx";
import { QueuedMessages } from "./QueuedMessages.tsx";
import { Reply } from "./Reply.tsx";
import { openTab, closeTab, restoreTabs, type Tabs } from "./tabs.ts";
import { Market } from "./market/Market.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { SidebarResizer } from "./SidebarResizer.tsx";
import { BotForm, NotesEditor, Organize, type Editor } from "./Editor.tsx";
import { Providers, ChangeProvider } from "./Providers.tsx";
import { api } from "./api.ts";

function Brand() {
  return (
    <div className="flex items-center gap-2 text-[22px] font-bold tracking-tight">
      <svg aria-hidden width="30" height="30" viewBox="0 0 30 30">
        <rect width="30" height="30" rx="9" fill="#ff582c" />
        <path d="M15 6v5" stroke="white" strokeWidth="2" />
        <rect x="6" y="10" width="18" height="13" rx="5" fill="white" />
        <path d="M12 15v3m6-3v3" stroke="#27251f" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
      Bots
    </div>
  );
}

const ToolDetails = memo(function ToolDetails({ name, input }: { name: string; input: unknown }) {
  return (
    <details className="rounded-xl border border-stone-200 px-3 py-1.5 text-sm">
      <summary className="cursor-pointer font-mono">{name}</summary>
      <pre className="mt-2 overflow-auto text-xs whitespace-pre-wrap">
        {JSON.stringify(input, null, 2)}
      </pre>
    </details>
  );
});

const NOTICES = {
  summarized: "Earlier messages were summarized for the bot",
  recap: "Started a fresh session from recent messages",
};

function Notice({ notice }: { notice: keyof typeof NOTICES }) {
  return (
    <p className="flex items-center gap-3 text-xs text-stone-500 before:h-px before:flex-1 before:bg-stone-200 after:h-px after:flex-1 after:bg-stone-200">
      {NOTICES[notice]}
    </p>
  );
}

function Messages({
  bot,
  turns,
  archived = false,
  queued = 0,
  children,
}: {
  bot: Bot;
  turns: Turn[];
  archived?: boolean;
  queued?: number;
  children?: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(!archived);
  useEffect(() => {
    if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight;
  }, [turns, queued]);
  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto"
      ref={list}
      onScroll={(e) => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
      }}
    >
      <div className="mx-auto max-w-3xl space-y-10 px-6 py-8 text-[15px] leading-7 wrap-anywhere">
        {turns.map((turn) => (
          <article key={turn.id}>
            {turn.sender && <p className="mb-1 text-right text-xs text-stone-500">From {turn.sender}</p>}
            <div className="ml-auto w-fit max-w-[86%] rounded-2xl bg-stone-100 px-4 py-2.5 whitespace-pre-wrap">
              {turn.prompt}
            </div>
            <div className="mt-6 flex items-center gap-2 font-semibold">
              <BotAvatar bot={bot} className="size-6" working={turn.status === "running"} />
              {bot.name}
            </div>
            <div className="mt-2 space-y-3">
              {turn.parts.map((part, i) =>
                part.type === "text" ? (
                  <Reply key={i} text={part.text} />
                ) : part.type === "message" ? (
                  <div
                    key={i}
                    className="my-6 ml-auto w-fit max-w-[86%] rounded-2xl bg-stone-100 px-4 py-2.5 whitespace-pre-wrap"
                  >
                    {part.text}
                  </div>
                ) : part.type === "notice" ? (
                  <Notice key={i} notice={part.notice} />
                ) : (
                  <ToolDetails key={i} name={part.name} input={part.input} />
                ),
              )}
              {turn.status === "running" && (
                <p className="animate-pulse text-sm text-stone-500">Working…</p>
              )}
              {turn.status === "stopped" && <p className="text-sm text-stone-500">Stopped</p>}
              {turn.error && <p role="alert">{turn.error}</p>}
            </div>
          </article>
        ))}
        {children}
      </div>
    </div>
  );
}

function DeleteChat({ chat, close, deleted }: { chat: ArchiveEntry; close(): void; deleted(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    try {
      await api(`archives/${chat.id}/remove`, { botId: chat.botId });
      deleted();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <dialog
      aria-labelledby="delete-chat-title"
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="m-auto w-[92vw] max-w-[460px] rounded-3xl p-7 text-stone-900 shadow-2xl backdrop:bg-stone-950/25"
    >
      <h2 id="delete-chat-title" className="dialog-title">
        Delete this chat forever?
      </h2>
      <p className="mt-3 truncate text-sm text-stone-600">
        {chat.name}: {chat.prompt}
      </p>
      <p className="mt-3 text-sm text-stone-600">
        You can’t undo this, and {chat.name} can no longer look these messages up. The bot’s notes stay, and
        its agent may keep its own session log on this computer.
      </p>
      {error && (
        <p className="mt-3" role="alert">
          {error}
        </p>
      )}
      <div className="mt-6 flex justify-end gap-3">
        <button className="button" autoFocus disabled={busy} onClick={close}>
          Cancel
        </button>
        <button
          className="button bg-red-700! text-white enabled:hover:bg-red-800!"
          disabled={busy}
          onClick={remove}
        >
          Delete forever
        </button>
      </div>
    </dialog>
  );
}

function Archive({ bot, done }: { bot?: ChatBot; done: () => void }) {
  const [chats, setChats] = useState<ArchiveEntry[]>();
  const [selected, select] = useState<ArchiveEntry>();
  const [deleting, setDeleting] = useState<ArchiveEntry>();
  const [turns, setTurns] = useState<Turn[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    const load = selected
      ? api<Turn[]>(`archives/${selected.id}?bot=${selected.botId}`).then((rows) => {
          if (active) setTurns(rows);
        })
      : api<ArchiveEntry[]>("archives").then((rows) => {
          if (active) setChats(rows);
        });
    load.catch((e) => {
      if (active) setError(e.message);
    });
    return () => {
      active = false;
    };
  }, [selected]);
  const shown = chats?.filter((chat) => chat.botId === bot?.id);
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-3 border-b border-stone-200 px-5 py-3">
        {selected && (
          <button
            className="button"
            onClick={() => {
              select(undefined);
              setTurns(undefined);
            }}
          >
            Back
          </button>
        )}
        <h2 className="flex-1 truncate font-semibold">
          {selected
            ? selected.name + " · Read only"
            : bot
              ? `Past chats with ${bot.name}`
              : "Archived chats"}
        </h2>
        {selected && (
          <button className="button" onClick={() => setDeleting(selected)}>
            <Icon name="trash" />
            Delete
          </button>
        )}
        <button className="button" onClick={done}>
          Done
        </button>
      </div>
      {deleting && (
        <DeleteChat
          chat={deleting}
          close={() => setDeleting(undefined)}
          deleted={() => {
            setChats((all) => all?.filter((c) => c.id !== deleting.id));
            setDeleting(undefined);
            select(undefined);
            setTurns(undefined);
          }}
        />
      )}
      {error ? (
        <p className="m-auto" role="alert">
          {error}
        </p>
      ) : selected ? (
        turns?.length ? (
          <Messages
            archived
            bot={{ id: selected.botId, name: selected.name, role: "", avatar: selected.avatar }}
            turns={turns}
          />
        ) : (
          <p className="m-auto text-stone-500">{turns ? "No messages in this chat." : "Loading…"}</p>
        )
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-5">
          <div className="mx-auto max-w-3xl divide-y divide-stone-200">
            {shown?.length ? (
              shown.map((chat) => (
                <div key={chat.id} className="flex items-center gap-1">
                  <button
                    className="block min-w-0 flex-1 rounded-lg p-3 text-left hover:bg-stone-100"
                    onClick={() => select(chat)}
                  >
                    <span className="float-right text-xs text-stone-500">
                      {chat.count} {chat.count === 1 ? "turn" : "turns"}
                    </span>
                    <span className="block truncate">{chat.prompt ?? "Empty chat"}</span>
                  </button>
                  <button
                    className="rounded-lg p-3 text-stone-500 hover:bg-stone-100 hover:text-red-700"
                    title="Delete forever"
                    aria-label={`Delete chat with ${chat.name}: ${chat.prompt ?? "Empty chat"}`}
                    onClick={() => setDeleting(chat)}
                  >
                    <Icon name="trash" />
                  </button>
                </div>
              ))
            ) : (
              <p className="mt-10 text-center text-stone-500">
                {!chats
                  ? "Loading…"
                  : bot
                    ? `No past chats with ${bot.name} yet.`
                    : "Open a bot to see its past chats."}
              </p>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      className="button"
      aria-label={label}
      title={label}
      onClick={() => {
        document.documentElement.classList.toggle("dark", !dark);
        localStorage.setItem("theme", dark ? "light" : "dark");
        setDark(!dark);
      }}
    >
      <Icon name={dark ? "sun" : "moon"} />
    </button>
  );
}

function ProvidersButton({ open }: { open: () => void }) {
  return (
    <button className="button" aria-label="Providers" title="Providers" onClick={open}>
      <Icon name="terminal" />
      <span className="hidden @xl:inline">Providers</span>
    </button>
  );
}

// Beside the chat in a wide pane, above it in a narrow one.
function ScheduleCard({
  schedule,
  busy,
  cancel,
}: {
  schedule: Schedule;
  busy: boolean;
  cancel: () => void;
}) {
  const next = new Date(schedule.nextRun).toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <aside
      aria-label="Schedule"
      className="mx-3 mt-3 shrink-0 self-stretch rounded-2xl border border-stone-200 bg-stone-50 text-sm shadow-sm @3xl:ml-0 @3xl:w-64 @3xl:self-start"
    >
      <h2 className="px-4 pt-3 text-xs font-medium text-stone-500">Schedule</h2>
      <div className="flex items-start gap-3 px-4 py-3">
        <Icon name="clock" />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {scheduleLabel(schedule)}
          </p>
          <p className="text-xs leading-5 text-stone-500">Next: {next}</p>
          <p
            className="mt-2 line-clamp-2 wrap-anywhere text-stone-600 @3xl:line-clamp-5"
            title={schedule.message}
          >
            {schedule.message}
          </p>
          <p className="mt-2 text-xs leading-5 text-stone-500">
            Each run waits for you to approve every action, such as sending an email.
          </p>
        </div>
      </div>
      <div className="border-t border-stone-200 p-2">
        <button
          className="w-full rounded-lg px-2 py-1.5 text-left font-medium text-red-700 enabled:hover:bg-stone-100"
          disabled={busy}
          onClick={cancel}
        >
          Cancel schedule
        </button>
      </div>
    </aside>
  );
}

function Chat({
  bot,
  members,
  providers,
  turns,
  queue,
  online,
  drafts,
  edit,
}: {
  bot: ChatBot;
  members: ChatBot[];
  providers: Workspace["providers"];
  turns: Turn[];
  queue: Queue;
  online?: boolean;
  drafts: Map<string, string>;
  edit: (editor: Editor) => void;
}) {
  const [error, setError] = useState("");
  const [draft, setDraft] = useState(() => drafts.get(bot.id) ?? "");
  function writeDraft(value: string) {
    if (value) drafts.set(bot.id, value);
    else drafts.delete(bot.id);
    setDraft(value);
  }
  const input = useRef<HTMLTextAreaElement>(null);
  // Editing a queued message borrows the composer and leaves the draft alone.
  const [editing, setEditing] = useState<{ id: number; original: string; text: string }>();
  useEffect(() => {
    if (!editing || !online || queue.messages.some((m) => m.id === editing.id)) return;
    // It was sent or removed meanwhile. Keep changed text instead of losing it.
    if (editing.text !== editing.original)
      writeDraft([draft, editing.text].filter((text) => text.trim()).join("\n\n"));
    setEditing(undefined);
  }, [queue, online]);
  const text = editing?.text ?? draft;
  const [busy, setBusy] = useState(false);
  const working = turns.at(-1)?.status === "running";
  const speaker = members[0] ?? bot;
  const participants = members
    .map((member, index) => (index === 0 ? `${member.name} (lead)` : member.name))
    .join(", ");
  const path = "bots/" + bot.id;
  async function action(route: string, body = {}) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api(path + "/" + route, body);
      return true;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (!text.trim() || !online || busy) return;
    if (editing) {
      if (await action(`queue/${editing.id}/edit`, { prompt: text })) setEditing(undefined);
    } else if ((await action("messages", { prompt: draft })) && drafts.get(bot.id) === draft) {
      writeDraft("");
    }
  }
  // Resume takes the place of Stop, so a repeated Stop click must not resume.
  const stoppedAt = useRef(0);
  const canResume = queue.paused && queue.messages.length > 0 && !working && !text.trim() && !editing;

  return (
    <main className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b border-stone-200 px-3 py-4 sm:gap-3 sm:px-5">
        {bot.members ? (
          <BotAvatar bot={bot} members={members} working={working} />
        ) : (
          <button
            aria-label="Change avatar"
            title="Change avatar"
            className="relative rounded-lg p-1 hover:bg-stone-100"
            onClick={() => edit({ kind: "avatar", bot })}
          >
            <BotAvatar bot={bot} working={working} />
            <span className="absolute -right-1 -bottom-0.5 rounded-full bg-white p-0.5 text-stone-500 [&_svg]:size-3!">
              <Icon name="pencil" />
            </span>
          </button>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-semibold">{bot.name}</h1>
          {participants && (
            <p className="truncate text-sm text-stone-600" title={participants}>
              {participants}
            </p>
          )}
          <p className="truncate text-xs text-stone-500" title={bot.cwd}>
            {bot.cwd}
          </p>
        </div>
        <button
          className="button"
          aria-label={bot.members ? "Group settings" : "Bot settings"}
          title={bot.members ? "Group settings" : "Bot settings"}
          onClick={() => edit({ kind: "settings", bot })}
        >
          <Icon name="settings" />
          <span className="hidden @3xl:inline">Settings</span>
        </button>
        <button
          className="button"
          aria-label="Notes"
          title={members.length ? `Shared with ${speaker.name}, the group lead` : "Bot notes"}
          onClick={() => edit({ kind: "notes", bot: speaker })}
        >
          <Icon name="notes" />
          <span className="hidden @2xl:inline">{members.length ? "Lead notes" : "Notes"}</span>
        </button>
        <button
          className="button"
          aria-label="Move bot"
          title="Move bot"
          disabled={working}
          onClick={() => edit({ kind: "move", bot })}
        >
          <Icon name="folder" />
          <span className="hidden @2xl:inline">Move</span>
        </button>
        <button
          className="button"
          aria-label="New chat"
          disabled={busy || working || !turns.length || !online}
          onClick={() => action("new")}
          title="Archive this conversation and start a new one"
        >
          <Icon name="chat" />
          <span className="hidden @2xl:inline">New chat</span>
        </button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col-reverse @3xl:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {turns.length || queue.messages.length ? (
            <Messages bot={speaker} turns={turns} queued={queue.messages.length}>
              <QueuedMessages
                queue={queue}
                editing={editing?.id}
                busy={busy || !online}
                canSend={working ? !!queue.canSteer : queue.paused}
                working={working}
                send={({ id }) => action("queue/resume", { messageId: id })}
                edit={({ id, prompt }) => {
                  setEditing({ id, original: prompt, text: prompt });
                  input.current?.focus();
                }}
                cancelEdit={() => setEditing(undefined)}
                remove={({ id }) => action(`queue/${id}/remove`)}
              />
            </Messages>
          ) : (
            <div className="m-auto min-h-0 max-w-lg overflow-auto p-6 text-center wrap-anywhere">
              {online && (
                <>
                  <BotAvatar bot={bot} members={members} className="mx-auto size-16" />
                  <h2 className="mt-4 text-2xl font-semibold tracking-tight">Chat with {bot.name}</h2>
                  <p className="mt-2 line-clamp-3 text-stone-500">
                    {bot.role || "Send a message to get started."}
                  </p>
                </>
              )}
            </div>
          )}
          <div className="mx-auto w-full max-w-3xl px-5 pt-3 pb-7">
            {online === false && <p role="alert">Connection lost. Reconnecting…</p>}
            {error && <p role="alert">{error}</p>}
            <form
              className="rounded-3xl border border-stone-300 p-3 shadow-sm focus-within:border-stone-500"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <textarea
                ref={input}
                className="max-h-52 w-full resize-none px-2 pt-1 outline-none [field-sizing:content]"
                aria-label={editing ? "Edit queued message" : "Message"}
                rows={2}
                placeholder={working ? `Queue a message for ${bot.name}…` : `Message ${bot.name}…`}
                autoFocus
                value={text}
                onChange={(e) =>
                  editing ? setEditing({ ...editing, text: e.target.value }) : writeDraft(e.target.value)
                }
                onKeyDown={(e) => {
                  if (e.key === "Escape" && editing) setEditing(undefined);
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="mt-2 flex items-center justify-between gap-2 pl-2">
                <button
                  type="button"
                  disabled={working}
                  title={`Change provider and model for ${speaker.name}`}
                  onClick={() => edit({ kind: "provider", bot: speaker })}
                  className="flex min-w-0 items-center gap-2 rounded-md py-1 pr-2 text-[13px] text-stone-500 hover:bg-stone-100"
                >
                  <Icon name="terminal" />
                  <span className="truncate">
                    {providers.find((p) => p.id === speaker.provider)?.name ?? "Unknown provider"}
                    {speaker.model && " · " + speaker.model}
                  </span>
                  <Icon name="chevron" />
                </button>
                <div className="flex shrink-0 items-center gap-2">
                  {working && (
                    <button
                      type="button"
                      className="round"
                      aria-label="Stop"
                      disabled={busy}
                      onClick={() => {
                        stoppedAt.current = Date.now();
                        void action("stop");
                      }}
                    >
                      <span className="size-3 rounded-xs bg-white" />
                    </button>
                  )}
                  {canResume ? (
                    <button
                      key="resume"
                      type="button"
                      className="button py-2!"
                      title="Send the queued messages"
                      disabled={busy || !online}
                      onClick={() => {
                        if (Date.now() - stoppedAt.current > 700) void action("queue/resume");
                      }}
                    >
                      Resume
                    </button>
                  ) : editing ? (
                    <button
                      key="save"
                      className="button py-2!"
                      disabled={busy || !text.trim() || !online}
                    >
                      Save
                    </button>
                  ) : (
                    (!working || !!text.trim()) && (
                      <button
                        key="send"
                        className="round"
                        aria-label={working ? "Queue message" : "Send"}
                        title={working ? "Send after this reply" : undefined}
                        disabled={busy || !text.trim() || !online}
                      >
                        <Icon name="send" />
                      </button>
                    )
                  )}
                </div>
              </div>
            </form>
          </div>
        </div>
        {bot.schedule && (
          <ScheduleCard schedule={bot.schedule} busy={busy} cancel={() => action("schedule/cancel")} />
        )}
      </div>
    </main>
  );
}

function App() {
  const [data, setData] = useState<Workspace>();
  const [error, setError] = useState("");
  const [tabs, setTabs] = useState<Tabs>({ ids: [], active: null });
  const [market, setMarket] = useState(false);
  const [archive, setArchive] = useState(false);
  const { running, history, queue, online, approvals, workspaceRevision } = useLive(tabs.active ?? undefined);
  const [drafts] = useState(() => new Map<string, string>());
  const [menu, setMenu] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [location, setLocation] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const [query, search] = useState("");
  const [collapsed, setCollapsed] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem("collapsed") ?? "[]"),
  );
  const initialized = useRef(false);
  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout>;
    async function reload() {
      try {
        const workspace = await api<Workspace>("bots");
        if (!active) return;
        if (!initialized.current) {
          setTabs(
            restoreTabs(sessionStorage.getItem("tabs"), workspace.bots, localStorage.getItem("bot")),
          );
          initialized.current = true;
        } else {
          const ids = new Set(workspace.bots.map((b) => b.id));
          setTabs((prev) =>
            prev.ids.reduce((tabs, id) => (ids.has(id) ? tabs : closeTab(tabs, id)), prev),
          );
          for (const id of drafts.keys()) if (!ids.has(id)) drafts.delete(id);
          setEditor((prev) => (prev && "bot" in prev && !ids.has(prev.bot.id) ? undefined : prev));
        }
        setError("");
        setData(workspace);
      } catch (e) {
        if (!active) return;
        if (!initialized.current) setError((e as Error).message);
        retry = setTimeout(reload, 3000);
      }
    }
    void reload();
    return () => {
      active = false;
      clearTimeout(retry);
    };
  }, [workspaceRevision, drafts]);
  useEffect(() => {
    localStorage.setItem("collapsed", JSON.stringify(collapsed));
  }, [collapsed]);
  useEffect(() => {
    if (data) sessionStorage.setItem("tabs", JSON.stringify(tabs));
  }, [data, tabs]);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return null;
  const current = data.bots.find((bot) => bot.id === tabs.active);
  const first = !data.bots.length;

  function select(id: string) {
    setMarket(false);
    setArchive(false);
    setTabs((prev) => openTab(prev, id));
    localStorage.setItem("bot", id);
    setMenu(false);
  }
  function edit(next: Editor) {
    setMenu(false);
    if (next.kind === "bot") {
      setLocation(next.location);
      if (first) {
        setMarket(false);
        setArchive(false);
        requestAnimationFrame(() => nameInput.current?.focus());
        return;
      }
    }
    setEditor(next);
  }
  function save(next: Workspace, place?: string) {
    setData(next);
    setEditor(undefined);
    search("");
    const target = place ?? location;
    const folder = next.folders.find((f) => f.id === target);
    setLocation(folder || next.projects.some((p) => p.id === target) ? target : "");
    if (place) {
      const path = [place, folder?.parentId, folder?.projectId];
      setCollapsed((ids) => ids.filter((id) => !path.includes(id)));
    }
  }
  const saveBots = (bots: ChatBot[]) => {
    const ids = new Set(bots.map((b) => b.id));
    const removed = data.bots.filter((b) => !ids.has(b.id));
    if (removed.length) {
      const next = removed.reduce((state, bot) => closeTab(state, bot.id), tabs);
      setTabs(next);
      for (const bot of removed) drafts.delete(bot.id);
      if (next.active) localStorage.setItem("bot", next.active);
      else localStorage.removeItem("bot");
    }
    save({ ...data, bots });
  };
  const cancel = () => setEditor(undefined);
  const botForm = (
    <BotForm
      nameInput={nameInput}
      data={data}
      first={first}
      group={editor?.kind === "bot" && !!editor.group}
      location={location}
      change={setLocation}
      cancel={cancel}
      save={(bot) => {
        save({ ...data, bots: [...data.bots, bot] }, bot.folderId ?? bot.projectId ?? "");
        select(bot.id);
      }}
    />
  );
  return (
    <div className="flex h-dvh">
      {menu && (
        <button
          className="fixed inset-0 z-10 bg-black/20 md:hidden"
          aria-label="Close menu"
          onClick={() => setMenu(false)}
        />
      )}
      <aside
        className={`${menu ? "fixed inset-y-0 left-0 z-20 flex" : "hidden"} @container w-72 shrink-0 flex-col border-r border-stone-200 bg-stone-50 p-4 md:relative md:flex md:w-[var(--sidebar,18rem)]`}
      >
        <div className="flex items-center justify-between px-1 py-1">
          <Brand />
          {!first && (
            <button
              className="icon-button ml-auto mr-2"
              aria-label="New group chat"
              title="New group chat"
              onClick={() =>
                edit({
                  kind: "bot",
                  group: true,
                  location: current?.folderId ?? current?.projectId ?? "",
                })
              }
            >
              <Icon name="group" />
            </button>
          )}
          <button
            className="button px-2.5! py-2!"
            aria-label="New bot"
            title="New bot"
            onClick={() => edit({ kind: "bot", location: "" })}
          >
            <Icon name="add" />
            <span className="hidden @min-[15.5rem]:inline">New bot</span>
          </button>
        </div>
        <Sidebar
          data={data}
          selected={market ? undefined : current?.id}
          running={running}
          select={select}
          edit={edit}
          query={query}
          search={search}
          collapsed={collapsed}
          toggle={(id) =>
            setCollapsed((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
          }
        />
        <SidebarResizer />
      </aside>
      <div className="@container flex min-w-0 flex-1 flex-col">
        <header className="flex h-13 shrink-0 items-center gap-2 border-b border-stone-200 bg-stone-50 pr-3">
          <button className="ml-3 md:hidden" aria-label="Show bots" onClick={() => setMenu(true)}>
            <Icon name="menu" />
          </button>
          <ChatTabs
            tabs={tabs}
            bots={data.bots}
            running={running}
            market={market}
            select={select}
            close={(id) => setTabs((prev) => closeTab(prev, id))}
          />
          <button
            className="button py-2! aria-pressed:bg-stone-200"
            aria-pressed={archive}
            title="Archived chats"
            aria-label="Archived chats"
            onClick={() => {
              setArchive(!archive);
              setMarket(false);
            }}
          >
            <Icon name="archive" />
            <span className="hidden @3xl:inline">Archive</span>
          </button>
          <button
            className="button py-2! aria-pressed:bg-stone-200"
            aria-label="Market"
            aria-pressed={market}
            title="Market"
            onClick={() => {
              setArchive(false);
              setMarket(!market);
            }}
          >
            <Icon name="market" />
            <span className="hidden @xl:inline">Market</span>
          </button>
          <ProvidersButton open={() => edit({ kind: "providers" })} />
          <ThemeToggle />
        </header>
        {approvals[0] && <Approvals key={approvals[0].id} request={approvals[0]} />}
        {archive && <Archive key={current?.id} bot={current} done={() => setArchive(false)} />}
        {market && <Market bots={data.bots} done={() => setMarket(false)} />}
        <div className={market || archive ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          {current ? (
            <Chat
              key={current.id}
              turns={history}
              queue={queue}
              online={online}
              providers={data.providers}
              bot={current}
              members={groupMembers(data.bots, current)}
              drafts={drafts}
              edit={edit}
            />
          ) : first ? (
            <main className="flex flex-1 flex-col overflow-auto">
              <div className="m-auto w-full max-w-[498px] px-6 py-8">{botForm}</div>
            </main>
          ) : (
            <main className="m-auto p-8 text-center">
              <h2 className="text-xl font-semibold">No open chats</h2>
              <p className="mt-2 text-sm text-stone-500">
                Select a bot in the sidebar to reopen its chat.
              </p>
              <button
                className="button mx-auto mt-5"
                onClick={() => edit({ kind: "bot", location: "" })}
              >
                <Icon name="add" />
                New bot
              </button>
            </main>
          )}
        </div>
      </div>
      {editor && (
        <dialog
          aria-labelledby="editor-title"
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={cancel}
          className={`m-auto w-[92vw] ${editor.kind === "notes" || editor.kind === "providers" ? "max-w-xl" : "max-w-[460px]"} rounded-3xl p-7 text-stone-900 shadow-2xl backdrop:bg-stone-950/25`}
        >
          {editor.kind === "bot" ? (
            botForm
          ) : editor.kind === "settings" ? (
            <BotSettings
              folders={data.folders}
              edit={edit}
              bot={editor.bot}
              bots={data.bots}
              cancel={cancel}
              save={saveBots}
            />
          ) : editor.kind === "avatar" ? (
            <AvatarEditor
              bot={editor.bot}
              cancel={cancel}
              save={(updated) =>
                save({ ...data, bots: data.bots.map((b) => (b.id === updated.id ? updated : b)) })
              }
            />
          ) : editor.kind === "providers" ? (
            <Providers data={data} save={setData} cancel={cancel} />
          ) : editor.kind === "provider" ? (
            <ChangeProvider bot={editor.bot} data={data} save={save} cancel={cancel} />
          ) : editor.kind === "notes" ? (
            <NotesEditor bot={editor.bot} close={cancel} />
          ) : (
            <Organize data={data} editor={editor} save={save} cancel={cancel} />
          )}
        </dialog>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
