import type { ChatBot } from "../../shared/chat.ts";
import { BotAvatar } from "./BotAvatar.tsx";

export function MemberPicker({
  candidates,
  members,
  setMembers,
  location,
}: {
  candidates: ChatBot[];
  members: string[];
  setMembers: (ids: string[]) => void;
  location: string;
}) {
  const lead = candidates.find((bot) => bot.id === members[0]);
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium">Members</legend>
      {!candidates.length && (
        <p className="text-sm text-stone-500">
          {location
            ? "Add a bot to this project first."
            : "Add an unfiled bot or choose a project with bots."}
        </p>
      )}
      <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
        {candidates.map((bot) => {
          const selected = members.includes(bot.id);
          return (
            <button
              type="button"
              key={bot.id}
              aria-pressed={selected}
              title={bot.role || bot.name}
              className="flex max-w-full items-center gap-2 rounded-xl border border-stone-200 px-3 py-2 text-sm hover:bg-stone-50 aria-pressed:border-stone-500 aria-pressed:bg-stone-100"
              onClick={() =>
                setMembers(selected ? members.filter((id) => id !== bot.id) : [...members, bot.id])
              }
            >
              <BotAvatar bot={bot} className="size-5" />
              <span className="truncate">{bot.name}</span>
              {bot === lead && <span className="text-xs font-semibold text-orange-700">Lead</span>}
              {selected && bot !== lead && <span aria-hidden>✓</span>}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
