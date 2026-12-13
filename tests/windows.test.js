const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION = path.join(__dirname, "..", "extension");
const FILES = ["constants.js", "storage/baseStorage.js", "services/tabs.js", "services/groups.js", "services/windows.js"];

/** Build a fake browser from a list of windows, each with its tabs. */
function load(windowSpecs) {
  const windows = windowSpecs.map((spec) => ({ type: "normal", incognito: false, focused: false, ...spec }));
  const groups = [{ id: 50, title: "Shoes", color: "blue" }];
  const allTabs = () => windows.flatMap((win) => win.tabs);
  const findTab = (id) => allTabs().find((tab) => tab.id === id);
  const windowOf = (id) => windows.find((win) => win.tabs.some((tab) => tab.id === id));

  const chrome = {
    windows: {
      getAll: async () => windows.map((win) => ({ ...win, tabs: [...win.tabs] })),
      get: async (id) => {
        const win = windows.find((item) => item.id === id);
        if (!win) throw new Error("No window");
        return { ...win, tabs: [...win.tabs] };
      },
      remove: async (id) => windows.splice(windows.findIndex((win) => win.id === id), 1),
    },
    tabs: {
      get: async (id) => findTab(id),
      update: async (id, changes) => Object.assign(findTab(id), changes),
      query: async () => allTabs(),
      move: async (ids, { windowId }) => {
        const target = windows.find((win) => win.id === windowId);
        for (const id of ids) {
          const tab = findTab(id);
          windowOf(id).tabs.splice(windowOf(id).tabs.indexOf(tab), 1);
          tab.windowId = windowId;
          tab.pinned = false; // like Chrome: a moved tab may lose its pin
          target.tabs.push(tab);
        }
      },
      group: async ({ tabIds, groupId }) => {
        const target = groupId ?? 100 + groups.length;
        if (groupId === undefined) groups.push({ id: target });
        for (const id of tabIds) findTab(id).groupId = target;
        return target;
      },
    },
    tabGroups: {
      get: async (id) => groups.find((group) => group.id === id),
      query: async () => groups,
      update: async (id, changes) => Object.assign(groups.find((group) => group.id === id), changes),
    },
  };
  const context = vm.createContext({ chrome });
  for (const file of FILES) {
    vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), "utf8"), context);
  }
  const merger = vm.runInContext("new WindowMerger(new TabGroupManager())", context);
  return { merger, windows, findTab };
}

const tab = (id, windowId, extra = {}) => ({
  id, windowId, index: id, url: `https://a.com/${id}`, title: `t${id}`,
  groupId: -1, pinned: false, active: false, ...extra,
});

test("a single window is not merged", async () => {
  const { merger } = load([{ id: 1, tabs: [tab(1, 1)] }]);

  const result = await merger.merge();

  assert.strictEqual(result.merged, false);
});

test("tabs move into the biggest window and empty windows close", async () => {
  const { merger, windows } = load([
    { id: 1, tabs: [tab(1, 1), tab(2, 1)] },
    { id: 2, tabs: [tab(3, 2)] },
  ]);

  const result = await merger.merge();

  assert.strictEqual(result.targetWindowId, 1);
  assert.strictEqual(result.movedTabs, 1);
  assert.strictEqual(result.closedWindows, 1);
  assert.deepStrictEqual(windows.map((win) => win.id), [1]);
});

test("pinned tabs stay pinned after the move", async () => {
  const { merger, findTab } = load([
    { id: 1, tabs: [tab(1, 1), tab(2, 1)] },
    { id: 2, tabs: [tab(3, 2, { pinned: true })] },
  ]);

  await merger.merge();

  assert.strictEqual(findTab(3).pinned, true);
});

test("incognito windows are never touched", async () => {
  const { merger, windows } = load([
    { id: 1, tabs: [tab(1, 1)] },
    { id: 2, incognito: true, tabs: [tab(2, 2)] },
  ]);

  const result = await merger.merge();

  assert.strictEqual(result.merged, false);
  assert.strictEqual(windows.length, 2);
});

test("groups with the same title are combined", async () => {
  const { merger, findTab } = load([
    { id: 1, tabs: [tab(1, 1, { groupId: 50 }), tab(2, 1)] },
    { id: 2, tabs: [tab(3, 2, { groupId: 50 })] },
  ]);

  await merger.merge();

  assert.strictEqual(findTab(3).groupId, findTab(1).groupId);
});