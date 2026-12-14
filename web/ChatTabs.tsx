import { useEffect, useRef } from "react";
import { groupMembers, type ChatBot } from "../shared/chat.ts";
import { BotAvatar } from "./bots/BotAvatar.tsx";
import { Icon } from "./Icon.tsx";
import type { Tabs } from "./tabs.ts";

export function ChatTabs({
  tabs,
  bots,
  running,
  select,
  close,
  market,
}: {
  tabs: Tabs;
  bots: ChatBot[];
  running: string[];
  select: (id: string) => void;
  close: (id: string) => void;
  market: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [tabs.active, market]);
  const byId = new Map(bots.map((b) => [b.id, b]));
  return (
    <div
      ref={list}
      role="tablist"
      aria-label="Open chats"
      className="flex min-w-0 flex-1 self-stretch overflow-x-auto [scrollbar-width:thin]"
    >
      {tabs.ids.map((id, index) => {
        const bot = byId.get(id);
        if (!bot) return null;
        const active = tabs.active === id && !market;
        return (
          <div
            key={id}
            className={`flex shrink-0 items-center border-r border-stone-200 pr-1.5 ${active ? "bg-white shadow-[inset_0_2px_#ff582c]" : "text-stone-600 hover:bg-stone-100"}`}
            onAuxClick={(e) => {
              if (e.button === 1) close(id);
            }}
          >
            <button
              role="tab"
              aria-selected={active}
              title={bot.name}
              tabIndex={tabs.active === id ? 0 : -1}
              className="flex h-full max-w-48 items-center gap-2 px-3 text-sm font-medium"
              onClick={() => select(id)}
              onKeyDown={(e) => {
                const count = tabs.ids.length;
                const targets: Record<string, number> = {
                  ArrowRight: (index + 1) % count,
                  ArrowLeft: (index + count - 1) % count,
                  Home: 0,
                  End: count - 1,
                };
                if (e.key === "Delete") close(id);
                else if (Object.hasOwn(targets, e.key)) select(tabs.ids[targets[e.key]]);
                else return;
                e.preventDefault();
                // Wait until the new chat has mounted and focused its composer.
                requestAnimationFrame(() =>
                  list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus(),
                );
              }}
            >
              <BotAvatar
                bot={bot}
                members={groupMembers(bots, bot)}
                working={running.includes(id)}
                className="size-5"
              />
              <span className="truncate">{bot.name}</span>
            </button>
            <button
              aria-label={`Close ${bot.name}`}
              title="Close tab"
              className="icon-button size-6! [&_svg]:size-3.5!"
              onClick={() => close(id)}
            >
              <Icon name="close" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
