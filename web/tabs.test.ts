import { it, expect } from "vitest";
import { closeTab, openTab, restoreTabs } from "./tabs.ts";

const bots = [{ id: "a" }, { id: "b" }, { id: "c" }];
it("restores tab order and selection and ignores stale or duplicate IDs", () => {
  const tabs = restoreTabs('{"ids":["c","gone","a","c"],"active":"a"}', bots, "b");
  expect(tabs).toEqual({ ids: ["c", "a"], active: "a" });
  expect(openTab(tabs, "c")).toEqual({ ids: ["c", "a"], active: "c" });
  expect(openTab(tabs, "b")).toEqual({ ids: ["c", "a", "b"], active: "b" });
  expect(restoreTabs("broken", bots, "b")).toEqual({ ids: ["b"], active: "b" });
});

it("keeps the active chat or selects the closest neighbor, including an empty workspace", () => {
  const tabs = { ids: ["a", "b", "c"], active: "b" };
  expect(closeTab(tabs, "a").active).toBe("b");
  const right = closeTab(tabs, "b");
  expect(right.active).toBe("c");
  const left = closeTab(right, "c");
  expect(left.active).toBe("a");
  const empty = closeTab(left, "a");
  expect(restoreTabs(JSON.stringify(empty), bots, "a")).toEqual({ ids: [], active: null });
});
