const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION = path.join(__dirname, "..", "extension");
const FILES = [
  "constants.js",
  "storage/baseStorage.js",
  "services/tabs.js",
  "storage/storage.js",
  "services/workspaces.js",
  "services/groups.js",
  "services/timers.js",
];
const SETUP = `
  const workspaces = new WorkspaceService(new WorkspaceStorage(), {});
  const timers = new TopicTimer(new TimerStorage(), workspaces);
  const groups = new TabGroupManager();
  const focus = new FocusMode(groups, new FocusStateStorage());
`;

/** In-memory replacement for chrome.storage areas. */
function memoryArea() {
  const data = {};
  return {
    get: async (key) => ({ [key]: data[key] }),
    set: async (values) => Object.assign(data, values),
    remove: async (key) => delete data[key],
  };
}

/** A small fake browser with one window. */
function load() {
  let tabs = [1, 2, 3].map((id) => ({
    id, url: `https://a.com/${id}`, title: `tab ${id}`,
    windowId: 1, index: id, groupId: -1, active: id === 1, pinned: false,
  }));
  const groups = [];
  const find = (id) => tabs.find((tab) => tab.id === id);
  const chrome = {
    storage: { local: memoryArea(), session: memoryArea() },
    alarms: { create: async () => {}, clear: async () => {} },
    tabs: {
      query: async (filter = {}) =>
        tabs.filter((tab) => Object.entries(filter).every(([k, v]) => tab[k] === v)),
      remove: async (ids) => { tabs = tabs.filter((tab) => !ids.includes(tab.id)); },
      create: async () => ({}),
      update: async (id, changes) => Object.assign(find(id), changes),
      group: async ({ tabIds, groupId, createProperties }) => {
        const target = groupId ?? 100 + groups.length;
        if (groupId === undefined) {
          groups.push({ id: target, windowId: createProperties.windowId });
        }
        for (const id of tabIds) find(id).groupId = target;
        return target;
      },
      ungroup: async (ids) => { for (const id of ids) find(id).groupId = -1; },
    },
    tabGroups: {
      query: async () => groups,
      get: async (id) => groups.find((group) => group.id === id),
      update: async (id, changes) =>
        Object.assign(groups.find((group) => group.id === id), changes),
    },
  };
  const context = vm.createContext({ chrome, crypto: globalThis.crypto, console });
  for (const file of FILES) {
    vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), "utf8"), context);
  }
  vm.runInContext(SETUP, context);
  return {
    run: (code) => vm.runInContext(code, context),
    openIds: () => tabs.map((tab) => tab.id).join(),
    groupOf: (id) => find(id).groupId,
  };
}

test("unsaved tabs are not closed", async () => {
  const { run, openIds } = load();

  await assert.rejects(run("workspaces.close({ tabIds: [2] })"), /not saved/);

  assert.strictEqual(openIds(), "1,2,3");
});

test("saved tabs can be closed", async () => {
  const { run, openIds } = load();

  await run("workspaces.save({ name: 'a', tabIds: [2] })");
  await run("workspaces.close({ tabIds: [2] })");

  assert.strictEqual(openIds(), "1,3");
});

test("timer rejects zero minutes", async () => {
  const { run } = load();

  await assert.rejects(run("timers.start({ name: 'a', tabIds: [2], minutes: 0 })"), /at least/);
});

test("expired timer saves and closes its tabs", async () => {
  const { run, openIds } = load();

  await run("timers.start({ name: 'a', tabIds: [2, 3], minutes: 5 })");
  await run("timers.expire('a')");

  assert.strictEqual(openIds(), "1");
  assert.strictEqual((await run("workspaces.list()"))[0].titles.length, 2);
});

test("cancelled timer keeps the tabs open", async () => {
  const { run, openIds } = load();

  await run("timers.start({ name: 'a', tabIds: [2], minutes: 5 })");
  await run("timers.cancel({ name: 'a' })");
  await run("timers.expire('a')");

  assert.strictEqual(openIds(), "1,2,3");
});

test("focus mode moves tabs aside and brings them back", async () => {
  const { run, groupOf } = load();

  const started = await run("focus.start([1])");
  assert.strictEqual(started.movedAside, 2);
  assert.notStrictEqual(groupOf(2), -1);

  await run("focus.end()");
  assert.strictEqual(groupOf(2), -1);
});
test("grouping puts tabs into one named group", async () => {
  const { run, groupOf } = load();

  const result = await run("groups.groupTabs([{ title: 'Shoes', color: 'blue', tabIds: [2, 3] }])");

  assert.strictEqual(result.grouped, 2);
  assert.notStrictEqual(groupOf(2), -1);
  assert.strictEqual(groupOf(2), groupOf(3));
});

test("grouping with an existing title adds to that group", async () => {
  const { run, groupOf } = load();

  await run("groups.groupTabs([{ title: 'Shoes', tabIds: [2] }])");
  await run("groups.groupTabs([{ title: 'Shoes', tabIds: [3] }])");

  assert.strictEqual(groupOf(2), groupOf(3));
});

test("grouping skips unknown tabs and reports them", async () => {
  const { run } = load();

  const result = await run("groups.groupTabs([{ title: 'A', tabIds: [2, 99] }])");

  assert.deepStrictEqual({ grouped: result.grouped, skipped: result.skipped }, { grouped: 1, skipped: 1 });
});

test("ungrouping removes the group from the tab", async () => {
  const { run, groupOf } = load();

  await run("groups.groupTabs([{ title: 'A', tabIds: [2] }])");
  await run("groups.ungroupTabs([2])");

  assert.strictEqual(groupOf(2), -1);
});