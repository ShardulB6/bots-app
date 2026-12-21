import { useState } from "react";
import type { BotFolder } from "../shared/bots.ts";
import { groupMembers, type ChatBot, type Project, type Workspace } from "../shared/chat.ts";
import { BotAvatar } from "./bots/BotAvatar.tsx";
import { Icon } from "./Icon.tsx";
import type { Editor } from "./Editor.tsx";

export function Sidebar({
  data,
  selected,
  running,
  select,
  edit,
  query,
  search,
  collapsed,
  toggle,
}: {
  data: Workspace;
  selected?: string;
  running: string[];
  select: (id: string) => void;
  edit: (editor: Editor) => void;
  query: string;
  search: (query: string) => void;
  collapsed: string[];
  toggle: (id: string) => void;
}) {
  const [adding, setAdding] = useState("");
  const [hiddenResults, setHiddenResults] = useState<string[]>([]);
  const term = query.trim().toLowerCase();
  const matches = (item: { name: string }) => item.name.toLowerCase().includes(term);
  const { bots, projects, folders } = data;

  function botRow(bot: ChatBot) {
    return (
      <button
        key={bot.id}
        aria-current={bot.id === selected}
        className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-sm font-medium hover:bg-stone-100 aria-[current=true]:bg-stone-200/70"
        onClick={() => {
          setAdding("");
          select(bot.id);
        }}
        title={bot.name}
      >
        <BotAvatar
          working={running.includes(bot.id)}
          bot={bot}
          members={groupMembers(bots, bot)}
          className="size-6"
        />
        <span className="truncate">{bot.name}</span>
        {bot.members && (
          <span className="ml-auto text-xs text-stone-500" aria-label="Group chat">
            <Icon name="group" />
          </span>
        )}
      </button>
    );
  }

  function branch(project: Project, folder?: BotFolder, parentMatches = false): React.ReactElement | null {
    const { id, name } = folder ?? project;
    const showAll = parentMatches || matches(folder ?? project);
    const rows = bots.filter(
      (bot) => (folder ? bot.folderId : bot.projectId) === id && (showAll || matches(bot)),
    );
    const children = folders
      .filter((f) => f.projectId === project.id && f.parentId === (folder?.id ?? null))
      .map((f) => branch(project, f, showAll))
      .filter(Boolean);
    if (!showAll && !rows.length && !children.length) return null;
    const expanded = !(term ? hiddenResults : collapsed).includes(id);
    function toggleBranch() {
      setAdding("");
      if (term) setHiddenResults((ids) => (expanded ? [...ids, id] : ids.filter((x) => x !== id)));
      else toggle(id);
    }
    function addBot() {
      setAdding("");
      edit({ kind: "bot", location: id });
    }
    return (
      <section key={id} aria-label={name}>
        <div className="group flex items-center rounded-lg hover:bg-stone-100">
          <button
            aria-expanded={expanded}
            title={folder ? name : project.cwd}
            className={`flex min-w-0 flex-1 items-center gap-1.5 py-2 text-sm ${folder ? "font-medium text-stone-600" : "font-semibold"}`}
            onClick={toggleBranch}
          >
            <span className={`text-stone-400 transition-transform ${expanded ? "rotate-90" : ""}`}>
              <Icon name="chevron" />
            </span>
            <Icon name={folder ? "folder" : "project"} />
            <span className="truncate">{name}</span>
          </button>
          <button
            className="icon-button opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
            aria-label={`Manage ${name}`}
            title={`Manage ${name}`}
            onClick={() => {
              setAdding("");
              edit(
                folder ? { kind: "folder", project, item: folder } : { kind: "project", item: project },
              );
            }}
          >
            <Icon name="more" />
          </button>
          <button
            className="icon-button"
            aria-label={`Add to ${name}`}
            title={`Add to ${name}`}
            aria-expanded={adding === id}
            onClick={() => setAdding(adding === id ? "" : id)}
          >
            <Icon name="add" />
          </button>
        </div>
        {adding === id && (
          <div
            className="my-1 ml-5 grid rounded-xl border border-stone-200 bg-white p-1 text-sm shadow-xs"
            onKeyDown={(e) => {
              if (e.key === "Escape") setAdding("");
            }}
          >
            <button className="add-item" onClick={addBot}>
              <Icon name="add" />
              New bot
            </button>
            <button
              className="add-item"
              disabled={!bots.length}
              onClick={() => {
                setAdding("");
                edit({ kind: "bot", location: id, group: true });
              }}
            >
              <Icon name="group" />
              New group chat
            </button>
            {!folder?.parentId && (
              <button
                className="add-item"
                onClick={() => {
                  setAdding("");
                  edit({ kind: "folder", project, parent: folder });
                }}
              >
                <Icon name="folder" />
                {folder ? "New subfolder" : "New folder"}
              </button>
            )}
          </div>
        )}
        {expanded && (
          <div className="ml-2 border-l border-stone-200 pl-2">
            {rows.map(botRow)}
            {children}
            {!rows.length && !children.length && (
              <button className="px-2 py-1.5 text-xs text-stone-500 hover:underline" onClick={addBot}>
                Add a bot
              </button>
            )}
          </div>
        )}
      </section>
    );
  }

  const unfiled = bots.filter((bot) => !bot.projectId && !bot.folderId && matches(bot));
  const tree = projects.map((project) => branch(project)).filter(Boolean);
  return (
    <>
      <div className="relative my-4">
        <span className="absolute top-2.5 left-3 text-stone-400">
          <Icon name="search" />
        </span>
        <input
          type="search"
          aria-label="Search by name"
          placeholder="Search by name"
          value={query}
          className="w-full rounded-xl border border-stone-200 bg-white py-2 pr-3 pl-10 text-sm outline-none focus:border-stone-400"
          onChange={(e) => {
            setAdding("");
            setHiddenResults([]);
            search(e.target.value);
          }}
        />
      </div>
      <nav aria-label="Bots" className="flex-1 overflow-y-auto">
        {unfiled.length > 0 && (
          <section aria-label="Unfiled" className="mb-4">
            <h2 className="tree-heading">Unfiled</h2>
            {unfiled.map(botRow)}
          </section>
        )}
        <div className="flex items-center justify-between">
          <h2 className="tree-heading">Projects</h2>
          <button
            aria-label="Add project"
            title="Add project"
            className="icon-button"
            onClick={() => {
              setAdding("");
              edit({ kind: "project" });
            }}
          >
            <Icon name="add" />
          </button>
        </div>
        {tree}
        {!projects.length && !term && (
          <button
            className="mt-1 w-full rounded-xl border border-dashed border-stone-300 p-3 text-left text-sm hover:bg-white"
            onClick={() => edit({ kind: "project" })}
          >
            <span className="flex items-center gap-2 font-medium">
              <Icon name="folder" />
              Add a project
            </span>
            <span className="mt-1 block text-xs leading-5 text-stone-500">
              Group bots by working directory.
            </span>
          </button>
        )}
        {term && !unfiled.length && !tree.length && (
          <p className="px-2 py-4 text-sm text-stone-500">No matches</p>
        )}
      </nav>
    </>
  );
}
