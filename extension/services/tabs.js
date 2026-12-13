/** Browser tab operations. */


/**
 * Return a compact list of the open tabs, without private (incognito) ones.
 * Grouped tabs also carry the name of their group.
 * @returns {Promise<object[]>}
 */
async function getOpenTabs() {
  const tabs = await getPublicTabs();
  const groupNames = await getGroupNames();
  return tabs.map((tab) => ({
    id: tab.id,
    title: truncate(tab.title, MAX_TITLE_LENGTH),
    url: shortenUrl(tab.url),
    windowId: tab.windowId,
    active: tab.active,
    group: groupNames.get(tab.groupId) || undefined,
  }));
}

/**
 * Return the long title and the full URL (with query) of specific tabs.
 * Meant for tabs whose short title was not enough to understand the topic.
 * @param {number[]} tabIds
 * @returns {Promise<{tabs: object[], missing: number[]}>}
 */
async function getTabDetails(tabIds) {
  const tabs = await getPublicTabs();
  const groupNames = await getGroupNames();
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));

  const details = [];
  const missing = [];

  for (const id of tabIds.slice(0, MAX_DETAIL_TABS)) {
    const tab = byId.get(id);
    if (!tab) {
      missing.push(id);
      continue;
    }
    details.push({
      id: tab.id,
      title: truncate(tab.title, MAX_DETAIL_TITLE_LENGTH),
      url: truncate(removeFragment(tab.url), MAX_DETAIL_URL_LENGTH),
      group: groupNames.get(tab.groupId) || undefined,
    });
  }
  return { tabs: details, missing };
}

/**
 * Map each group id to its title.
 * @returns {Promise<Map<number, string>>}
 */
async function getGroupNames() {
  const groups = await chrome.tabGroups.query({});
  return new Map(groups.map((group) => [group.id, group.title]));
}

/** Return full tab objects, excluding incognito tabs. */
async function getPublicTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((tab) => !tab.incognito);
}

/** Cut text that is longer than the limit and mark the cut. */
function truncate(text = "", maxLength) {
  return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

/** Drop only the fragment (#...) and keep the query string. */
function removeFragment(url = "") {
  return url.split("#")[0];
}

/** Drop the query and fragment, then limit the length of a URL. */
function shortenUrl(url = "") {
  const [baseUrl] = url.split(/[?#]/);
  return truncate(baseUrl, MAX_URL_LENGTH);
}

/** Return true for regular web pages (not browser internal pages). */
function isWebUrl(url) {
  return /^https?:\/\//.test(url);
}

/**
 * Close the given tabs without closing the browser window.
 * @param {object[]} tabs
 */
async function removeTabs(tabs) {
  const ids = new Set(tabs.map((tab) => tab.id));
  const allTabs = await chrome.tabs.query({});

  for (const windowId of new Set(tabs.map((tab) => tab.windowId))) {
    const inWindow = allTabs.filter((tab) => tab.windowId === windowId);
    if (inWindow.every((tab) => ids.has(tab.id))) {
      await chrome.tabs.create({ windowId });
    }
  }
  await chrome.tabs.remove([...ids]);
}

/**
 * Open URLs that are not already open.
 * @param {string[]} urls
 * @returns {Promise<{opened: number, alreadyOpen: number, tabIds: number[]}>}
 */
async function openUrls(urls) {
  const openNow = new Set((await getPublicTabs()).map((tab) => tab.url));
  const missing = urls.filter((url) => !openNow.has(url));

  const tabIds = [];
  for (const url of missing) {
    const tab = await chrome.tabs.create({ url, active: false });
    tabIds.push(tab.id);
  }
  return { opened: missing.length, alreadyOpen: urls.length - missing.length, tabIds };
}
/**
 * Close tabs without requiring them to be saved first.
 * Pinned tabs are skipped.
 * @param {number[]} tabIds
 * @returns {Promise<{closedTitles: string[], skipped: object[], missing: number[]}>}
 */
async function closeUnsavedTabs(tabIds) {
  const byId = new Map((await getPublicTabs()).map((tab) => [tab.id, tab]));

  const toClose = [];
  const skipped = [];
  const missing = [];

  for (const id of new Set(tabIds)) {
    const tab = byId.get(id);
    if (!tab) missing.push(id);
    else if (tab.pinned) skipped.push({ id, reason: "pinned" });
    else toClose.push(tab);
  }

  if (toClose.length > 0) await removeTabs(toClose);

  return { closedTitles: toClose.map((tab) => tab.title), skipped, missing };
}