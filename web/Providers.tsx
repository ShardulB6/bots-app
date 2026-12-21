import { useEffect, useId, useState, type FormEvent } from "react";
import type { ChatBot, ProviderInfo, ProviderStatus, Workspace } from "../shared/chat.ts";
import { api } from "./api.ts";
import { Icon } from "./Icon.tsx";
import { joinCommandLine, splitCommandLine } from "./market/mcpServerForm.ts";

function useStatus(provider: ProviderInfo, refresh = 0) {
  const [status, setStatus] = useState<ProviderStatus>();
  // Workspace reloads replace provider objects even when their commands haven't changed.
  const command = JSON.stringify(provider.command);
  useEffect(() => {
    let current = true;
    setStatus(undefined);
    api<ProviderStatus>(`providers/${provider.id}/status`)
      .then((result) => {
        if (current) setStatus(result);
      })
      .catch((e) => {
        if (current) setStatus({ state: "error", detail: e.message, models: [] });
      });
    return () => {
      current = false;
    };
  }, [provider.id, command, refresh]);
  return status;
}

function ModelField({ provider, saved = "" }: { provider: ProviderInfo; saved?: string }) {
  const [refresh, setRefresh] = useState(0);
  const status = useStatus(provider, refresh);
  const [model, setModel] = useState(saved);
  const custom = useId();
  const models = status?.models ?? [];
  // A select submits its first option if a refresh drops the selected model.
  const options = new Set(models);
  if (saved) options.add(saved);
  if (model && model !== custom) options.add(model);
  return (
    <>
      <label>
        Model <span>{status ? "Optional" : "Loading…"}</span>
        <select
          name={model === custom ? undefined : "model"}
          value={model}
          onChange={(e) => setModel(e.target.value)}
        >
          <option value="">CLI default</option>
          {Array.from(options, (id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
          <option value={custom}>Custom model…</option>
        </select>
      </label>
      {model === custom && (
        <label className="col-span-2">
          Model ID
          <input
            name="model"
            autoFocus
            required
            pattern=".*\S.*"
            defaultValue={saved}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      )}
      {status && status.state !== "ready" && (
        <p className="col-span-2 text-sm text-amber-800">
          {status.detail}{" "}
          <button type="button" className="underline" onClick={() => setRefresh((n) => n + 1)}>
            Retry
          </button>
        </p>
      )}
      {status?.state === "ready" && !models.length && (
        <p className="col-span-2 text-sm text-stone-600">
          No models listed. Use the CLI default or enter a custom model ID.
        </p>
      )}
    </>
  );
}

export function ProviderFields({ providers, bot }: { providers: ProviderInfo[]; bot?: ChatBot }) {
  const [selected, select] = useState(bot?.provider ?? providers[0].id);
  const provider = providers.find((p) => p.id === selected) ?? providers[0];
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <label>
          Provider
          <select name="provider" value={provider.id} onChange={(e) => select(e.target.value)}>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <ModelField
          key={provider.id}
          provider={provider}
          saved={bot?.provider === provider.id ? bot.model : undefined}
        />
      </div>
      {bot && provider.id !== bot.provider && (
        <p className="text-sm text-stone-600">
          This starts a fresh session for {bot.name} and any groups it leads. Earlier messages stay
          visible.
        </p>
      )}
    </>
  );
}

export function ChangeProvider({
  bot,
  data,
  save,
  cancel,
}: {
  bot: ChatBot;
  data: Workspace;
  save: (data: Workspace) => void;
  cancel: () => void;
}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    try {
      await api(`bots/${bot.id}/provider`, Object.fromEntries(new FormData(e.currentTarget)));
      save(await api<Workspace>("bots"));
    } catch (e) {
      setSaving(false);
      setError((e as Error).message);
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      <h2 id="editor-title" className="dialog-title">
        Provider for {bot.name}
      </h2>
      <ProviderFields providers={data.providers} bot={bot} />
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-3">
        <button type="button" className="button" onClick={cancel}>
          Cancel
        </button>
        <button className="button primary flex-1" disabled={saving}>
          Save changes
        </button>
      </div>
    </form>
  );
}

function ProviderRow({
  provider,
  refresh,
  edit,
}: {
  provider: ProviderInfo;
  refresh: number;
  edit: () => void;
}) {
  const status = useStatus(provider, refresh);
  const ready = status?.state === "ready";
  const label = !status
    ? "Checking…"
    : {
        ready: status.detail,
        missing: "Missing",
        "signed-out": "Signed out",
        error: "Check failed",
      }[status.state];
  return (
    <section className="rounded-2xl border border-stone-200 p-4 wrap-anywhere">
      <div className="flex items-center gap-2">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-stone-100">
          <Icon name="terminal" />
        </div>
        <h3 className="min-w-0 flex-1 font-semibold">{provider.name}</h3>
        {provider.command && (
          <button className="text-sm text-stone-600 hover:underline" onClick={edit}>
            Edit
          </button>
        )}
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${!status ? "bg-stone-100 text-stone-500" : ready ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}
        >
          {label}
        </span>
      </div>
      {provider.command && (
        <code className="mt-2 block text-xs text-stone-500">{joinCommandLine(provider.command)}</code>
      )}
      {status && !ready && <p className="mt-2 text-sm text-stone-600">{status.detail}</p>}
      {ready && status.models.length === 0 && (
        <p className="mt-2 text-sm text-stone-500">
          {provider.command
            ? "No models listed. This agent may use its default model."
            : "No models listed. Use the CLI default or enter a model ID."}
        </p>
      )}
      {ready && status.models.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-stone-600">
            {status.models.length} {status.models.length === 1 ? "model" : "models"}
          </summary>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {status.models.map((id) => (
              <code key={id} className="rounded-md bg-stone-100 px-2 py-1 text-xs">
                {id}
              </code>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

export function Providers({
  data,
  save,
  cancel,
}: {
  data: Workspace;
  save: (data: Workspace) => void;
  cancel: () => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [draft, edit] = useState<ProviderInfo>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function update(fields?: FormData) {
    if (!draft) return;
    setSaving(true);
    try {
      if (fields)
        await api("providers", {
          id: draft.id,
          name: fields.get("name"),
          command: splitCommandLine(String(fields.get("command"))),
        });
      else await api(`providers/${draft.id}/remove`, {});
      save(await api<Workspace>("bots"));
      edit(undefined);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  if (draft)
    return (
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void update(new FormData(e.currentTarget));
        }}
      >
        <h2 id="editor-title" className="dialog-title">
          {draft.id ? "Edit" : "Add"} ACP agent
        </h2>
        <label>
          Name
          <input required autoFocus name="name" defaultValue={draft.name} placeholder="My agent" />
        </label>
        <label>
          Command
          <input
            required
            name="command"
            defaultValue={joinCommandLine(draft.command ?? [])}
            className="font-mono"
            placeholder="agent --acp"
            spellCheck={false}
          />
        </label>
        <p className="text-sm text-stone-500">
          Use a trusted local command that speaks ACP over stdio. Sign in through the CLI and keep
          secrets out of the command. Saving runs a connection check.
        </p>
        {draft.id && (
          <p className="text-sm text-stone-500">
            Changing the command starts fresh sessions. Earlier messages stay visible.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="flex gap-2">
          {draft.id && (
            <button
              type="button"
              className="mr-auto text-sm text-red-700"
              disabled={saving}
              onClick={() => update()}
            >
              Remove
            </button>
          )}
          <button
            type="button"
            className="button"
            disabled={saving}
            onClick={() => {
              edit(undefined);
              setError("");
            }}
          >
            Cancel
          </button>
          <button className="button primary flex-1" disabled={saving}>
            Save agent
          </button>
        </div>
      </form>
    );
  return (
    <>
      <div className="flex items-center justify-between">
        <h2 id="editor-title" className="dialog-title">
          Providers
        </h2>
        <button
          onClick={() => setRefresh((n) => n + 1)}
          className="text-sm font-medium text-stone-600 hover:underline"
        >
          Refresh
        </button>
      </div>
      <p className="mt-2 mb-5 text-sm text-stone-500">
        Agents run on this computer and use your existing CLI logins.
      </p>
      <div className="grid gap-3">
        {data.providers.map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            refresh={refresh}
            edit={() => edit(provider)}
          />
        ))}
      </div>
      <div className="mt-6 flex justify-between gap-3">
        <button className="button" onClick={() => edit({ id: "", name: "" })}>
          <Icon name="add" />
          Add ACP agent
        </button>
        <button className="button primary px-6!" onClick={cancel}>
          Done
        </button>
      </div>
    </>
  );
}
