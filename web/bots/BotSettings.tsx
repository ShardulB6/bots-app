import { useState, type FormEvent } from "react";
import { resolveBotProjectId, type BotFolder } from "../../shared/bots.ts";
import type { Editor } from "../Editor.tsx";
import { MemberPicker } from "./MemberPicker.tsx";
import { groupCandidates, botRemoval, groupMembers, type ChatBot } from "../../shared/chat.ts";
import { api } from "../api.ts";
import { BotAvatar } from "./BotAvatar.tsx";

export function BotSettings({
  bot,
  bots,
  folders,
  edit,
  save,
  cancel,
}: {
  bot: ChatBot;
  bots: ChatBot[];
  folders: BotFolder[];
  edit: (editor: Editor) => void;
  save: (bots: ChatBot[]) => void;
  cancel: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const group = !!bot.members;
  const [members, setMembers] = useState(bot.members ?? []);
  const projectId = resolveBotProjectId(folders, bot);
  const candidates = groupCandidates(bots, folders, projectId);
  const stray = groupMembers(bots, bot).filter((b) => members.includes(b.id) && !candidates.includes(b));
  const [dirty, setDirty] = useState(false);
  const speaker = groupMembers(bots, bot)[0] ?? bot;
  const path = `bots/${bot.id}`;
  const removeLabel = group ? "Delete group" : "Delete bot";
  const { removed, groups } = botRemoval(bots, bot);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      if (deleting) {
        save(await api<ChatBot[]>(path + "/remove", { groups: removed.slice(1).map((b) => b.id) }));
      } else {
        const updated = await api<ChatBot>(path + "/settings", {
          ...Object.fromEntries(new FormData(e.currentTarget)),
          members: group ? members : undefined,
        });
        save(bots.map((b) => (b.id === updated.id ? updated : b)));
      }
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  }
  return (
    <form className="grid gap-5" onSubmit={submit}>
      <div className="flex items-center gap-3">
        <BotAvatar bot={bot} members={groupMembers(bots, bot)} className="size-10" />
        <h2 id="editor-title" className="dialog-title">
          {deleting ? `Delete ${bot.name}?` : group ? "Group settings" : "Bot settings"}
        </h2>
      </div>
      <div hidden={deleting} onChange={() => setDirty(true)}>
        <label>
          {group ? "Group name" : "Bot name"}
          <input
            name="name"
            autoFocus
            required
            disabled={deleting}
            defaultValue={bot.name}
            autoComplete="off"
          />
        </label>
        <label className="mt-4">
          {group ? "Purpose" : "Role"} <span>Optional</span>
          <textarea
            name="role"
            rows={4}
            defaultValue={bot.role}
            disabled={deleting}
            placeholder={group ? "What will this group work on?" : "What should this bot help you with?"}
          />
        </label>
        {group && (
          <div className="mt-4">
            {stray.map((member) => (
              <button
                type="button"
                key={member.id}
                className="button mb-2"
                onClick={() => {
                  setMembers(members.filter((id) => id !== member.id));
                  setDirty(true);
                }}
              >
                Remove {member.name} (outside this project)
              </button>
            ))}
            <MemberPicker
              candidates={candidates}
              members={members}
              setMembers={(ids) => {
                setMembers(ids);
                setDirty(true);
              }}
              location={projectId ?? ""}
            />
          </div>
        )}
        <p className="mt-2 text-sm text-stone-500">
          {group && members[0] !== bot.members?.[0]
            ? "Changing the lead starts a fresh session. Earlier messages stay visible."
            : "Changes apply on the next message."}
        </p>
        <fieldset disabled={dirty || saving} className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            className="button"
            onClick={() => edit({ kind: "provider", bot: speaker })}
          >
            {group ? "Lead provider" : "Provider & model"}
          </button>
          <button type="button" className="button" onClick={() => edit({ kind: "move", bot })}>
            Location
          </button>
          <button type="button" className="button" onClick={() => edit({ kind: "notes", bot: speaker })}>
            {group ? "Lead notes" : "Notes"}
          </button>
          {!group && (
            <button type="button" className="button" onClick={() => edit({ kind: "avatar", bot })}>
              Avatar
            </button>
          )}
        </fieldset>
        {dirty && (
          <p className="mt-2 text-xs text-stone-500">Save changes before opening other settings.</p>
        )}
      </div>
      {deleting && (
        <div className="space-y-3 text-sm leading-6 wrap-anywhere text-stone-600">
          <p>
            {group
              ? "All of the group’s chats, including archived ones, will be deleted forever. Its members will keep their own chats."
              : "All of this bot’s chats, including archived ones, will be deleted forever. Its notes and work folder stay on disk."}
          </p>
          {removed.slice(1).map((empty) => (
            <p key={empty.id}>
              {empty.name} and its chats will also be deleted, because it will have no members left.
            </p>
          ))}
          {groups.map(({ group, lead }) => (
            <p key={group.id}>
              {group.members?.[0] === bot.id
                ? `${lead.name} will lead ${group.name} in a fresh session. Earlier messages will stay visible.`
                : `${bot.name} will leave ${group.name}.`}
            </p>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!deleting && (
          <button
            type="button"
            className="mr-auto text-sm font-medium text-red-700 hover:underline"
            disabled={saving}
            onClick={() => {
              setError("");
              setDeleting(true);
            }}
          >
            {removeLabel}
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={saving}
          onClick={() => {
            if (deleting) {
              setDeleting(false);
              setError("");
            } else cancel();
          }}
        >
          Cancel
        </button>
        <button
          key={deleting ? "delete" : "save"}
          type="submit"
          className={
            deleting ? "button bg-red-700! text-white enabled:hover:bg-red-800!" : "button primary"
          }
          disabled={saving || (!deleting && group && !members.length)}
        >
          {deleting ? removeLabel : "Save changes"}
        </button>
      </div>
    </form>
  );
}
