import { useState, type FormEvent } from "react";
import { botRemoval, groupMembers, type ChatBot } from "../../shared/chat.ts";
import { api } from "../api.ts";
import { BotAvatar } from "./BotAvatar.tsx";

export function BotSettings({
  bot,
  bots,
  save,
  cancel,
}: {
  bot: ChatBot;
  bots: ChatBot[];
  save: (bots: ChatBot[]) => void;
  cancel: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const group = !!bot.members;
  const path = `bots/${bot.id}`;
  const removeLabel = group ? "Delete group" : "Delete bot";
  const { archived, groups } = botRemoval(bots, bot);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      if (deleting) {
        save(await api<ChatBot[]>(path + "/remove", {}));
      } else {
        const updated = await api<ChatBot>(
          path + "/settings",
          Object.fromEntries(new FormData(e.currentTarget)),
        );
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
      <div hidden={deleting}>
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
        <p className="mt-2 text-sm text-stone-500">Changes apply on the next message.</p>
      </div>
      {deleting && (
        <div className="space-y-3 text-sm leading-6 wrap-anywhere text-stone-600">
          <p>
            {group
              ? "The group’s chats will be archived. Its members will keep their own chats."
              : "This bot’s chats will be archived and its notes kept on disk."}
          </p>
          {archived.slice(1).map((empty) => (
            <p key={empty.id}>{empty.name} will be archived because it will have no members left.</p>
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
          disabled={saving}
        >
          {deleting ? removeLabel : "Save changes"}
        </button>
      </div>
    </form>
  );
}
