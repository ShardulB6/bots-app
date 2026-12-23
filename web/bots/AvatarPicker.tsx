import { useState } from "react";
import type { ChatBot } from "../../shared/chat.ts";
import { api } from "../api.ts";
import { Sprite } from "./BotAvatar.tsx";
import { BOT_SPRITES, botSprite } from "./sprites.ts";

export function AvatarPicker({ bot }: { bot?: ChatBot }) {
  const [value, setValue] = useState(bot?.avatar ?? "");
  const selected = value || (bot && botSprite(bot).name);
  return (
    <fieldset className="min-w-0">
      <legend className={bot ? "sr-only" : "mb-2 text-sm font-medium"}>Avatar</legend>
      <input type="hidden" name="avatar" value={value} />
      <div className={`grid grid-cols-3 ${bot ? "gap-2" : "gap-1 sm:grid-cols-9"}`}>
        {BOT_SPRITES.map(({ name }) => (
          <button
            key={name}
            type="button"
            aria-label={`${name} avatar`}
            title={name}
            className={`flex flex-col items-center justify-center gap-1 rounded-lg border border-transparent text-xs text-stone-600 hover:bg-stone-100 aria-pressed:border-stone-400 aria-pressed:bg-stone-100 ${bot ? "h-18" : "h-9"}`}
            onClick={() => setValue(name)}
            aria-pressed={name === selected}
          >
            <Sprite
              bot={{ id: bot?.id ?? "preview", avatar: name }}
              className={bot ? "size-8" : "size-6"}
            />
            {bot && name}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function AvatarEditor({
  bot,
  save,
  cancel,
}: {
  bot: ChatBot;
  save: (bot: ChatBot) => void;
  cancel: () => void;
}) {
  const [error, setError] = useState("");
  return (
    <form
      className="grid gap-5"
      onSubmit={async (e) => {
        e.preventDefault();
        const avatar = String(new FormData(e.currentTarget).get("avatar") || "");
        try {
          await api(`bots/${bot.id}/avatar`, { avatar: avatar || null });
          save({ ...bot, avatar: avatar || undefined });
        } catch (e) {
          setError((e as Error).message);
        }
      }}
    >
      <h2 className="dialog-title" id="editor-title">
        Avatar for {bot.name}
      </h2>
      <AvatarPicker bot={bot} />
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-3">
        <button type="button" className="button" onClick={cancel}>
          Cancel
        </button>
        <button className="button primary flex-1">Save avatar</button>
      </div>
    </form>
  );
}
