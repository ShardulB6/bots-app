import { useEffect, useState, type FormEvent } from "react";
import { MAX_BOT_NOTES_CHARS, type BotFolder } from "../shared/bots.ts";
import { groupCandidates, type ChatBot, type Project, type Workspace } from "../shared/chat.ts";
import { api } from "./api.ts";
import { MemberPicker } from "./bots/MemberPicker.tsx";
import { BotAvatar, Sprite } from "./bots/BotAvatar.tsx";
import { AvatarPicker } from "./bots/AvatarPicker.tsx";
import { ProviderFields } from "./Providers.tsx";
import { Icon } from "./Icon.tsx";

export type Editor =
  | { kind: "bot"; location: string; group?: boolean }
  | { kind: "providers" }
  | { kind: "settings"; bot: ChatBot }
  | { kind: "avatar"; bot: ChatBot }
  | { kind: "provider"; bot: ChatBot }
  | { kind: "notes"; bot: ChatBot }
  | { kind: "move"; bot: ChatBot }
  | { kind: "project"; item?: Project }
  | { kind: "folder"; project: Project; parent?: BotFolder; item?: BotFolder };

function FolderChoice({
  existing,
  change,
}: {
  existing: boolean;
  change: (existing: boolean) => void;
}) {
  return (
    <>
      <label>
        Working folder
        <select
          value={existing ? "existing" : "app"}
          onChange={(e) => change(e.target.value === "existing")}
        >
          <option value="app">Create in app storage</option>
          <option value="existing">Use existing folder</option>
        </select>
      </label>
      {existing && (
        <label>
          Folder path
          <input
            name="cwd"
            required
            pattern=".*\S.*"
            placeholder="~/work/my-project"
            spellCheck={false}
            className="font-mono text-sm!"
          />
        </label>
      )}
    </>
  );
}

function Location({
  data,
  value,
  change,
  cwd,
}: {
  data: Workspace;
  value: string;
  change: (id: string) => void;
  cwd?: string;
}) {
  const [existing, setExisting] = useState(false);
  const folder = data.folders.find((f) => f.id === value);
  const project = data.projects.find((p) => p.id === (folder?.projectId ?? value));
  return (
    <>
      {data.projects.length > 0 && (
        <label>
          Location
          <select
            name={folder ? "folderId" : "projectId"}
            value={value}
            onChange={(e) => change(e.target.value)}
          >
            <option value="">Unfiled</option>
            {data.projects.map((p) => (
              <optgroup key={p.id} label={p.name}>
                <option value={p.id}>{p.name}</option>
                {data.folders
                  .filter((f) => f.projectId === p.id && !f.parentId)
                  .flatMap((f) => [
                    <option value={f.id} key={f.id}>
                      {p.name} / {f.name}
                    </option>,
                    ...data.folders
                      .filter((child) => child.parentId === f.id)
                      .map((child) => (
                        <option value={child.id} key={child.id}>
                          {p.name} / {f.name} / {child.name}
                        </option>
                      )),
                  ])}
              </optgroup>
            ))}
          </select>
        </label>
      )}
      {!project && cwd === undefined ? (
        <FolderChoice existing={existing} change={setExisting} />
      ) : (
        <label>
          Working folder
          <div className="relative">
            <div className="absolute top-3 left-3 text-stone-500">
              <Icon name="folder" />
            </div>
            <input
              name="cwd"
              placeholder="~/work/my-project"
              required
              pattern=".*\S.*"
              defaultValue={project?.cwd ?? cwd}
              key={project?.id ?? cwd}
              readOnly={!!project}
              spellCheck={false}
              title={project?.cwd}
              className="pl-10! font-mono text-[13px]! read-only:bg-stone-100 read-only:text-stone-600"
            />
          </div>
        </label>
      )}
    </>
  );
}

export function BotForm({
  data,
  first,
  group,
  location,
  change,
  save,
  cancel,
  nameInput,
}: {
  nameInput: React.Ref<HTMLInputElement>;
  data: Workspace;
  first: boolean;
  group: boolean;
  location: string;
  change: (id: string) => void;
  save: (bot: ChatBot) => void;
  cancel: () => void;
}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [members, setMembers] = useState<string[]>([]);
  const projectOf = (id: string) =>
    data.folders.find((folder) => folder.id === id)?.projectId ?? (id || null);
  const candidates = group ? groupCandidates(data.bots, data.folders, projectOf(location)) : [];
  const lead = candidates.find((bot) => bot.id === members[0]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    try {
      const fields = Object.fromEntries(new FormData(e.currentTarget));
      save(await api<ChatBot>("bots", group ? { ...fields, members } : fields));
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  return (
    <>
      {first && (
        <div className="sprites flex items-end justify-center">
          <Sprite bot={{ id: "left", avatar: "Puff" }} className="size-16 -rotate-12" />
          <Sprite bot={{ id: "middle", avatar: "Pop" }} className="mb-2 size-21 rotate-6" />
          <Sprite bot={{ id: "right", avatar: "Loop" }} className="size-16 rotate-12" />
        </div>
      )}
      <h1
        id={first ? undefined : "editor-title"}
        className={first ? "mt-5 text-center text-3xl font-semibold tracking-tight" : "dialog-title"}
      >
        {first ? "Create your first bot" : group ? "New group chat" : "Create a bot"}
      </h1>
      <p className={`mt-2 text-sm text-stone-500 ${first ? "text-center" : ""}`}>
        {group
          ? "The first bot you select leads the chat, delegates work, and reports back to you."
          : "Bots run locally. History is saved on this device."}
      </p>
      <form onSubmit={submit} className="mt-6 grid gap-4">
        <label>
          {group ? "Group name" : "Bot name"}
          <input
            ref={nameInput}
            name="name"
            required
            placeholder={group ? "e.g. Launch crew" : "e.g. Atlas"}
            autoComplete="off"
          />
        </label>
        {!group && <AvatarPicker />}
        <label>
          {group ? "Purpose" : "Role"} <span>Optional</span>
          <textarea
            name="role"
            rows={2}
            placeholder={group ? "What will this group work on?" : "What should this bot help you with?"}
          />
        </label>
        <Location
          data={data}
          value={location}
          change={(id) => {
            if (projectOf(id) !== projectOf(location)) setMembers([]);
            change(id);
          }}
          cwd={group ? (lead?.cwd ?? "") : undefined}
        />
        <p className="-mt-2 text-xs text-stone-500">
          Bots can edit files and run commands here.
          {!location && group && " Unfiled groups default to the lead’s working folder."}
        </p>
        {group ? (
          <MemberPicker
            candidates={candidates}
            members={members}
            setMembers={setMembers}
            location={location}
          />
        ) : (
          <ProviderFields providers={data.providers} />
        )}
        {error && <p role="alert">{error}</p>}
        <div className="mt-1 flex gap-3">
          {!first && (
            <button type="button" className="button" onClick={cancel}>
              Cancel
            </button>
          )}
          <button className="button primary flex-1" disabled={saving || (group && !lead)}>
            {group ? "Create group chat" : "Create bot"} <Icon name="arrow" />
          </button>
        </div>
      </form>
    </>
  );
}

export function NotesEditor({ bot, close }: { bot: ChatBot; close: () => void }) {
  const path = `bots/${bot.id}/notes`;
  const [saved, setSaved] = useState<string>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<{ notes: string }>(path)
      .then(({ notes }) => {
        setSaved(notes);
        setDraft(notes);
      })
      .catch((e) => setError(e.message));
  }, [path]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving || saved === undefined || saved === draft) return;
    setSaving(true);
    try {
      await api(path, { notes: draft, previous: saved });
      close();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div className="flex items-center gap-3">
        <BotAvatar bot={bot} className="size-9" />
        <h2 id="editor-title" className="dialog-title">
          {bot.name}’s notes
        </h2>
      </div>
      <p className="mt-3 text-sm leading-5 text-stone-500">
        You and this bot can edit these notes. They carry over to new chats.
      </p>
      <label className="mt-5 block">
        Markdown
        <span className="float-right tabular-nums">
          {draft.length.toLocaleString("en-US")} / {MAX_BOT_NOTES_CHARS.toLocaleString("en-US")}
        </span>
        <textarea
          aria-label="Bot notes"
          className="max-h-[55dvh] font-mono text-sm! leading-6"
          rows={12}
          autoFocus
          placeholder={saved === undefined ? "Loading notes…" : "What should this bot remember?"}
          maxLength={MAX_BOT_NOTES_CHARS}
          readOnly={saved === undefined || saving}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="mt-3">
          {error}
        </p>
      )}
      <div className="mt-5 flex items-center justify-end gap-3">
        <button
          type="button"
          className="mr-auto text-sm text-stone-600 enabled:hover:underline"
          disabled={!draft || saving}
          onClick={() => setDraft("")}
        >
          Clear
        </button>
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
        <button className="button primary" disabled={saving || saved === undefined || saved === draft}>
          {saving ? "Saving…" : "Save notes"}
        </button>
      </div>
    </form>
  );
}

export function Organize({
  data,
  editor,
  save,
  cancel,
}: {
  data: Workspace;
  editor: Exclude<Editor, { kind: "bot" | "notes" | "provider" | "providers" | "avatar" | "settings" }>;
  save: (data: Workspace, location?: string) => void;
  cancel: () => void;
}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [existing, setExisting] = useState(false);
  const [location, setLocation] = useState(
    editor.kind === "move" ? (editor.bot.folderId ?? editor.bot.projectId ?? "") : "",
  );
  const item = editor.kind !== "move" ? editor.item : undefined;
  const label =
    editor.kind === "folder" && (editor.parent || editor.item?.parentId) ? "subfolder" : editor.kind;
  let title = editor.kind === "project" ? "Add project" : `New ${label}`;
  let action = editor.kind === "project" ? "Add project" : `Create ${label}`;
  if (editor.kind === "move") {
    title = `Move ${editor.bot.name}`;
    action = "Move bot";
  } else if (item) {
    title = removing ? `Remove ${item.name}?` : `Manage ${label}`;
    action = removing ? "Remove" : "Save";
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    const body = Object.fromEntries(new FormData(e.currentTarget));
    try {
      let added: string | undefined;
      if (editor.kind === "move") {
        await api(`bots/${editor.bot.id}/location`, body);
        added = location;
      } else if (item) {
        await api(`${editor.kind}s/${item.id}/${removing ? "remove" : "rename"}`, body);
      } else {
        if (editor.kind === "folder") {
          body.projectId = editor.project.id;
          if (editor.parent) body.parentId = editor.parent.id;
        }
        const result = await api<{ id: string }>(editor.kind + "s", body);
        added = result.id;
      }
      save(await api<Workspace>("bots"), added);
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      <h2 id="editor-title" className="dialog-title">
        {title}
      </h2>
      {removing ? (
        <p className="text-sm text-stone-600">
          {editor.kind === "project"
            ? "Bots will move to Unfiled and keep their working directories. Files on disk will stay untouched."
            : "Bots and any subfolders will move up one level."}{" "}
          All chats will be kept.
        </p>
      ) : editor.kind === "move" ? (
        <>
          <Location data={data} value={location} change={setLocation} cwd={editor.bot.cwd} />
          <p className="text-sm text-stone-500">
            Changing the working folder starts a fresh session. Earlier messages stay visible.
          </p>
        </>
      ) : editor.kind === "project" ? (
        <>
          <label>
            Project name {existing && <span>Optional</span>}
            <input
              name="name"
              defaultValue={item?.name}
              required={!existing}
              placeholder={existing ? "Use directory name" : "e.g. Orbit"}
            />
          </label>
          {editor.item ? (
            <label>
              Project directory
              <input
                readOnly
                value={editor.item.cwd}
                className="font-mono text-sm! read-only:bg-stone-100"
              />
            </label>
          ) : (
            <FolderChoice existing={existing} change={setExisting} />
          )}
        </>
      ) : (
        <>
          <p className="text-sm text-stone-500">
            Organize bots in {editor.project.name}{editor.parent && ` / ${editor.parent.name}`}.
            They’ll still run in the project directory.
          </p>
          <label>
            {label === "subfolder" ? "Subfolder name" : "Folder name"}
            <input name="name" required defaultValue={item?.name} placeholder="e.g. Design" />
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {item && !removing && (
          <button
            type="button"
            className="mr-auto text-sm font-medium text-red-700"
            onClick={() => {
              setRemoving(true);
              setError("");
            }}
          >
            Remove {label}
          </button>
        )}
        <button className="button" type="button" onClick={cancel}>
          Cancel
        </button>
        <button
          disabled={saving}
          className={removing ? "button bg-red-700! text-white!" : "button primary"}
        >
          {action}
        </button>
      </div>
    </form>
  );
}
