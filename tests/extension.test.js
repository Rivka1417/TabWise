const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION = path.join(__dirname, "..", "extension");
const FILES = ["constants.js", "storage/baseStorage.js", "services/tabs.js", "services/duplicates.js", "services/archive.js"];
/** Load extension files with a fake browser. */
function load(tabs) {
  const stored = {};
  const context = vm.createContext({
    URL,
    crypto: globalThis.crypto,
    chrome: {
      tabGroups: { TAB_GROUP_ID_NONE: -1, query: async () => [] },
      tabs: { query: async () => tabs, remove: async () => {}, create: async () => ({}) },
      storage: {
        local: {
          get: async (key) => ({ [key]: stored[key] }),
          set: async (values) => Object.assign(stored, values),
        },
      },
    },
  });
  for (const file of FILES) {
    vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), "utf8"), context);
  }
  return { run: (code) => vm.runInContext(code, context), stored };
}

const tab = (id, url) => ({ id, url, title: "t", windowId: 1, index: id, groupId: -1 });

test("different fragments are not duplicates", async () => {
  const { run } = load([tab(1, "https://a.com/#inbox"), tab(2, "https://a.com/#sent")]);

  const result = await run("new DuplicateTabService().find()");

  assert.strictEqual(result.totalExtras, 0);
});

test("tracking parameters are ignored", async () => {
  const { run } = load([tab(1, "https://a.com/p"), tab(2, "https://a.com/p?utm_source=x")]);

  const result = await run("new DuplicateTabService().find()");

  assert.strictEqual(result.totalExtras, 1);
});

test("archive keeps the full url", async () => {
  const url = `https://a.com/?q=${"x".repeat(600)}`;
  const { run, stored } = load([tab(1, url)]);

  await run("new ArchiveService(new ArchiveStorage(), {}, {}).archiveTabs([1])");

  assert.strictEqual(stored.archive[0].url, url);
});
test("two archives at the same time keep both tabs", async () => {
  const { run, stored } = load([tab(1, "https://a.com/1"), tab(2, "https://a.com/2")]);

  await run(`(async () => {
    const service = new ArchiveService(new ArchiveStorage(), {}, {});
    await Promise.all([service.archiveTabs([1]), service.archiveTabs([2])]);
  })()`);

  assert.strictEqual(stored.archive.length, 2);
});