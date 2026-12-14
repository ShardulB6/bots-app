import { useEffect, useState, type FormEvent } from "react";
import { groupMembers, type ChatBot } from "../../shared/chat.ts";
import type { MarketServer } from "../../shared/market.ts";
import { api } from "../api.ts";
import { Icon } from "../Icon.tsx";
import { BotAvatar } from "../bots/BotAvatar.tsx";
import {
  draftFromConfig,
  executorDraft,
  isExecutorServer,
  EXECUTOR_DOWNLOAD_URL,
  type McpServerDraft,
} from "./mcpServerForm.ts";

interface Edit {
  original?: MarketServer;
  draft: McpServerDraft;
}

function ServerDialog({
  edit,
  bots,
  close,
  saved,
}: {
  edit: Edit;
  bots: ChatBot[];
  close: () => void;
  saved: () => void;
}) {
  const { original } = edit;
  const [draft, setDraft] = useState(edit.draft);
  const [otherVariables, setOtherVariables] = useState<McpServerDraft["variables"]>([]);
  const [botIds, setBotIds] = useState<string[] | null>(original?.botIds ?? null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const http = draft.type === "http";
  const patch = (changes: Partial<McpServerDraft>) => setDraft({ ...draft, ...changes });
  function changeVariable(index: number, field: "name" | "value", value: string) {
    patch({ variables: draft.variables.map((v, i) => (i === index ? { ...v, [field]: value } : v)) });
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      if (removing && original) await api(`market/${original.name}/remove`, {});
      else await api("market", { draft, botIds, previous: original?.name });
      saved();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  return (
    <dialog
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onCancel={close}
      aria-labelledby="server-title"
      className="m-auto w-[92vw] max-w-[530px] rounded-3xl p-7 text-stone-900 shadow-2xl backdrop:bg-stone-950/25"
    >
      <form className="grid gap-5" onSubmit={submit}>
        <h2 id="server-title" className="dialog-title">
          {removing ? `Remove ${original?.name}?` : original ? "Edit MCP server" : "Add MCP server"}
        </h2>
        {removing ? (
          <p className="text-sm text-stone-600">
            This removes the server configuration for all bots. Existing replies can finish.
          </p>
        ) : (
          <>
            <label>
              Name
              <input
                autoFocus
                required
                spellCheck={false}
                maxLength={48}
                placeholder="e.g. docs"
                value={draft.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            <div className="grid gap-3">
              <div className="flex gap-1 rounded-xl bg-stone-100 p-1">
                {(["stdio", "http"] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={draft.type === type}
                    className="flex-1 rounded-lg py-2 text-sm font-medium text-stone-500 aria-pressed:bg-white aria-pressed:text-stone-900 aria-pressed:shadow-xs"
                    onClick={() => {
                      if (type !== draft.type) {
                        setOtherVariables(draft.variables);
                        patch({ type, variables: otherVariables });
                      }
                    }}
                  >
                    {type === "http" ? "HTTP URL" : "Local command"}
                  </button>
                ))}
              </div>
              {http ? (
                <label>
                  Server URL
                  <input
                    required
                    type="url"
                    placeholder="https://example.com/mcp"
                    spellCheck={false}
                    value={draft.url}
                    onChange={(e) => patch({ url: e.target.value })}
                  />
                </label>
              ) : (
                <label>
                  Command
                  <input
                    required
                    placeholder='node "/path/to/server.js"'
                    className="font-mono text-sm!"
                    spellCheck={false}
                    value={draft.commandLine}
                    onChange={(e) => patch({ commandLine: e.target.value })}
                  />
                </label>
              )}
              {draft.variables.map((v, index) => (
                <div className="flex items-center gap-2" key={index}>
                  {(["name", "value"] as const).map((field) => (
                    <label key={field} className="flex-1">
                      <span className="sr-only">
                        {field === "name" ? "Name" : "Value"} {index + 1}
                      </span>
                      <input
                        placeholder={field === "name" ? "Name" : "Value"}
                        autoComplete="off"
                        spellCheck={false}
                        value={v[field]}
                        onChange={(e) => changeVariable(index, field, e.target.value)}
                      />
                    </label>
                  ))}
                  <button
                    type="button"
                    className="icon-button mt-1"
                    aria-label={`Remove row ${index + 1}`}
                    onClick={() => patch({ variables: draft.variables.filter((_, i) => i !== index) })}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="flex items-center gap-1 justify-self-start text-sm text-stone-600 hover:text-stone-900"
                onClick={() => patch({ variables: [...draft.variables, { name: "", value: "" }] })}
              >
                <Icon name="add" /> Add {http ? "header" : "environment variable"}
              </button>
              <p className="text-xs leading-5 text-stone-500">
                Use trusted servers only. Settings are stored as plain text on this computer. Keep
                secrets out of these fields.
              </p>
            </div>
            <fieldset className="min-w-0">
              <legend className="mb-2 text-sm font-medium">Available to</legend>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="choice"
                  aria-pressed={botIds === null}
                  onClick={() => setBotIds(null)}
                >
                  All bots
                </button>
                <button
                  type="button"
                  className="choice"
                  aria-pressed={botIds !== null}
                  disabled={!bots.length}
                  onClick={() => setBotIds(botIds ?? [])}
                >
                  Selected bots
                </button>
              </div>
              {botIds !== null && (
                <>
                  <div className="mt-3 flex max-h-40 flex-wrap gap-2 overflow-auto">
                    {bots.map((bot) => (
                      <button
                        type="button"
                        key={bot.id}
                        className="choice min-w-0"
                        aria-pressed={botIds.includes(bot.id)}
                        onClick={() =>
                          setBotIds(
                            botIds.includes(bot.id)
                              ? botIds.filter((id) => id !== bot.id)
                              : [...botIds, bot.id],
                          )
                        }
                      >
                        <BotAvatar bot={bot} members={groupMembers(bots, bot)} className="size-5" />
                        <span className="truncate">{bot.name}</span>
                        {botIds.includes(bot.id) && <span aria-hidden>✓</span>}
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-stone-500">
                    A bot also has access in groups it leads. Selecting a group grants access only in
                    that chat.
                  </p>
                </>
              )}
            </fieldset>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="flex items-center gap-2">
          {original && !removing && (
            <button
              type="button"
              disabled={saving}
              className="mr-auto text-sm font-medium text-red-700"
              onClick={() => {
                setRemoving(true);
                setError("");
              }}
            >
              Remove
            </button>
          )}
          <button type="button" disabled={saving} className="button" onClick={close}>
            Cancel
          </button>
          <button
            className={`button primary flex-1 ${removing ? "bg-red-700!" : ""}`}
            disabled={saving || (!removing && botIds?.length === 0)}
          >
            {removing ? "Remove server" : original ? "Save changes" : "Add server"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

export function Market({ bots, done }: { bots: ChatBot[]; done: () => void }) {
  const [servers, setServers] = useState<MarketServer[]>();
  const [edit, setEdit] = useState<Edit>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  function load() {
    setError("");
    api<MarketServer[]>("market")
      .then(setServers)
      .catch((e) => setError(e.message));
  }
  useEffect(load, []);
  const executor = servers?.find((s) => isExecutorServer(s));
  function manage(original: MarketServer) {
    setEdit({ original, draft: draftFromConfig(original.name, original) });
  }
  async function toggle(server: MarketServer) {
    setPending(true);
    setError("");
    try {
      await api(`market/${server.name}/enabled`, { enabled: !server.enabled });
      setServers((prev) =>
        prev?.map((s) => (s.name === server.name ? { ...s, enabled: !s.enabled } : s)),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  return (
    <main className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto max-w-3xl px-6 py-10">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-3xl font-semibold tracking-tight">Market</h1>
          <button className="button" onClick={done}>
            Done
          </button>
        </div>
        <p className="mt-2 text-sm leading-6 text-stone-500">
          Connect bots to tools and data through MCP. Changes apply on the next message.
        </p>
        <section className="my-8 flex gap-4 rounded-2xl border border-stone-200 bg-stone-50 p-5">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-stone-900 text-xl font-bold text-white">
            E
          </span>
          <div className="min-w-0">
            <h2 className="font-semibold">Executor</h2>
            <p className="mt-1 text-sm leading-6 text-stone-600">
              Use the{" "}
              <a
                className="underline underline-offset-2"
                href={EXECUTOR_DOWNLOAD_URL}
                target="_blank"
                rel="noreferrer"
              >
                Executor app
              </a>{" "}
              or CLI to connect multiple services through one server.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {executor ? (
                <button className="button" onClick={() => manage(executor)}>
                  Manage {executor.name}
                </button>
              ) : (
                <>
                  {(["app", "cli"] as const).map((via) => (
                    <button
                      key={via}
                      className="button"
                      disabled={!servers}
                      onClick={() => setEdit({ draft: executorDraft(via) })}
                    >
                      Use {via === "app" ? "desktop app" : "CLI"}
                    </button>
                  ))}
                </>
              )}
            </div>
          </div>
        </section>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">MCP servers</h2>
          <button
            className="button primary py-2!"
            disabled={!servers}
            onClick={() =>
              setEdit({ draft: { name: "", type: "stdio", commandLine: "", url: "", variables: [] } })
            }
          >
            <Icon name="add" />
            Add server
          </button>
        </div>
        {error && (
          <p role="alert">
            {error}{" "}
            <button onClick={load} className="underline">
              Retry
            </button>
          </p>
        )}
        {!servers && !error && <p className="text-sm text-stone-500">Loading servers…</p>}
        {servers?.length === 0 && (
          <div className="rounded-2xl border border-dashed border-stone-300 px-5 py-9 text-center text-sm text-stone-500">
            No servers yet. Add a local command or HTTP URL to get started.
          </div>
        )}
        <div className="grid gap-3">
          {servers?.map((server) => {
            const t = server.transport;
            const names = server.botIds?.map((id) => bots.find((b) => b.id === id)?.name).join(", ");
            return (
              <section
                key={server.name}
                className="flex items-center gap-4 rounded-2xl border border-stone-200 p-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate font-semibold">{server.name}</h3>
                    <span className="rounded-md bg-stone-100 px-2 py-0.5 text-xs text-stone-600">
                      {t.type === "http" ? "HTTP" : "Command"}
                    </span>
                  </div>
                  <p className="mt-1 truncate font-mono text-xs text-stone-500">
                    {t.type === "http" ? t.url : t.command}
                  </p>
                  <p className="mt-2 truncate text-sm text-stone-600" title={names}>
                    {names === "" ? "No bots selected" : (names ?? "All bots")}
                  </p>
                </div>
                <button
                  className="button"
                  disabled={pending}
                  aria-label={`Edit ${server.name}`}
                  onClick={() => manage(server)}
                >
                  Edit
                </button>
                <button
                  role="switch"
                  aria-label={`Enable ${server.name}`}
                  aria-checked={server.enabled}
                  disabled={pending || server.botIds?.length === 0}
                  title={
                    server.botIds?.length === 0 ? "Edit this server to choose bots first" : undefined
                  }
                  className="flex h-6 w-11 shrink-0 items-center rounded-full bg-stone-300 px-1 aria-checked:bg-emerald-700"
                  onClick={() => toggle(server)}
                >
                  <span
                    className={`size-4 rounded-full bg-white shadow-xs transition-transform ${server.enabled ? "translate-x-5" : ""}`}
                  />
                </button>
              </section>
            );
          })}
        </div>
      </div>
      {edit && (
        <ServerDialog
          edit={edit}
          bots={bots}
          close={() => setEdit(undefined)}
          saved={() => {
            setEdit(undefined);
            load();
          }}
        />
      )}
    </main>
  );
}
