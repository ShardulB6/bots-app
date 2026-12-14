export interface Tabs {
  ids: string[];
  active: string | null;
}

export function restoreTabs(saved: string | null, bots: { id: string }[], last: string | null): Tabs {
  const available = new Set(bots.map((b) => b.id));
  try {
    const state = JSON.parse(saved ?? "null");
    if (Array.isArray(state?.ids)) {
      const ids = [...new Set<string>(state.ids)].filter((id) => available.has(id));
      return { ids, active: ids.includes(state.active) ? state.active : (ids[0] ?? null) };
    }
  } catch {
    // A damaged entry should not prevent opening the workspace.
  }
  const active = last && available.has(last) ? last : (bots[0]?.id ?? null);
  return { ids: active ? [active] : [], active };
}

export function openTab(tabs: Tabs, id: string): Tabs {
  return { ids: tabs.ids.includes(id) ? tabs.ids : [...tabs.ids, id], active: id };
}

export function closeTab(tabs: Tabs, id: string): Tabs {
  const ids = tabs.ids.filter((key) => key !== id);
  const index = tabs.ids.indexOf(id);
  return { ids, active: tabs.active === id ? (ids[index] ?? ids[index - 1] ?? null) : tabs.active };
}
