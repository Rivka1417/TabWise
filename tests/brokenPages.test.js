const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const EXTENSION = path.join(__dirname, "..", "extension");
const FILES = ["constants.js", "services/tabs.js", "services/brokenPages.js"];

/** A fake browser where every tab has finished loading. `tabs` maps id to title. */
function load(tabs) {
  const noListeners = { addListener() {}, removeListener() {} };
  const chrome = {
    tabs: {
      get: async (id) => {
        if (!(id in tabs)) throw new Error("No tab");
        return { id, title: tabs[id], url: `https://a.com/${id}`, status: "complete" };
      },
      onUpdated: noListeners,
      onRemoved: noListeners,
    },
  };
  const context = vm.createContext({ chrome, setTimeout, clearTimeout });
  for (const file of FILES) {
    vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), "utf8"), context);
  }
  // Array.from: מערכים מתוך vm הם מ"עולם" אחר, ו-deepStrictEqual נכשל בלי זה
  return async (ids) =>
    Array.from(await vm.runInContext(`new BrokenPageDetector(100).findBroken(${JSON.stringify(ids)})`, context));
}

test("a 404 title is reported as broken", async () => {
  const find = load({ 1: "Error 404 - Not Found", 2: "Home" });

  const broken = await find([1, 2]);

  assert.deepStrictEqual(broken.map((item) => item.tabId), [1]);
});

test("'page not found' is detected without case", async () => {
  const find = load({ 1: "Oops, Page Not Found" });

  assert.strictEqual((await find([1])).length, 1);
});

test("numbers that only contain 404 are not broken pages", async () => {
  const find = load({ 1: "Chair $404", 2: "Population 1,404", 3: "Item 4041" });

  assert.strictEqual((await find([1, 2, 3])).length, 0);
});

test("a tab that was closed is not reported", async () => {
  const find = load({});

  assert.deepStrictEqual(await find([7]), []);
});