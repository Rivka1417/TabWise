/** Tab groups and focus mode. */



/** Low-level operations on the browser's tab groups. */
class TabGroupManager {
  /**
   * Create named groups. Tabs of different windows get separate groups.
   * Afterwards every group is collapsed, except the one holding the active tab.
   * @param {{title: string, color?: string, tabIds: number[]}[]} groups
   * @returns {Promise<{grouped: number, skipped: number}>}
   */
  async groupTabs(groups) {
    const available = await this.getGroupableTabs();
    const byId = new Map(available.map((tab) => [tab.id, tab]));
    const touchedWindows = new Set();
    let grouped = 0;
    let requested = 0;

    for (const { title, color, tabIds } of groups) {
      requested += tabIds.length;
      const tabs = tabIds.map((id) => byId.get(id)).filter(Boolean);

      for (const [windowId, ids] of this.splitByWindow(tabs)) {
        await this.addToGroup(windowId, ids, { title, color });
        touchedWindows.add(windowId);
        grouped += ids.length;
      }
    }

    for (const windowId of touchedWindows) {
      await this.collapseInactiveGroups(windowId);
    }
    return { grouped, skipped: requested - grouped };
  }

  /**
   * Remove tabs from their groups. Without ids, ungroup every tab.
   * @param {number[]} [tabIds]
   * @returns {Promise<{ungrouped: number}>}
   */
  async ungroupTabs(tabIds) {
    const wanted = tabIds?.length ? new Set(tabIds) : null;
    const tabs = (await this.getGroupableTabs()).filter(
      (tab) => tab.groupId !== NO_GROUP && (!wanted || wanted.has(tab.id)),
    );
    await this.ungroup(tabs.map((tab) => tab.id));
    return { ungrouped: tabs.length };
  }

  /**
   * Add tabs to the group with this title, creating it if needed.
   * @returns {Promise<number>} The group id.
   */
  async addToGroup(windowId, tabIds, { title, color, collapsed = false }) {
    const existing = await this.findByTitle(windowId, title);
    const options = existing
      ? { tabIds, groupId: existing.id }
      : { tabIds, createProperties: { windowId } };
    const groupId = await chrome.tabs.group(options);

    const properties = { title, collapsed };
    if (color) properties.color = color;
    await chrome.tabGroups.update(groupId, properties);
    return groupId;
  }

  /** Collapse all groups in the window, keeping the active tab visible. */
  async collapseInactiveGroups(windowId) {
    const [active] = await chrome.tabs.query({ windowId, active: true });
    const groups = await chrome.tabGroups.query({ windowId });

    for (const group of groups) {
      const collapsed = group.id !== active.groupId;
      await chrome.tabGroups.update(group.id, { collapsed });
    }
  }

  /** Ungroup the tabs, doing nothing for an empty list. */
  async ungroup(tabIds) {
    if (tabIds.length) await chrome.tabs.ungroup(tabIds);
  }

  /** Return the group with exactly this title in the window, if any. */
  async findByTitle(windowId, title) {
    const groups = await chrome.tabGroups.query({ windowId });
    return groups.find((group) => group.title === title);
  }

  /** Return the tabs that may be grouped (pinned tabs stay untouched). */
  async getGroupableTabs() {
    return (await getPublicTabs()).filter((tab) => !tab.pinned);
  }

  /**
   * Map each window id to the ids of its tabs.
   * @returns {Map<number, number[]>}
   */
  splitByWindow(tabs) {
    const windows = new Map();
    for (const tab of tabs) {
      if (!windows.has(tab.windowId)) windows.set(tab.windowId, []);
      windows.get(tab.windowId).push(tab.id);
    }
    return windows;
  }
}

/** Remembers where tabs were before focus mode started. */
class FocusStateStorage extends BaseStorage {
  constructor() {
    super(FOCUS_STATE_KEY, "session");
  }
}

/** Moves unrelated tabs aside and brings them back later. */
class FocusMode {
  /**
   * @param {TabGroupManager} groupManager
   * @param {FocusStateStorage} stateStorage
   */
  constructor(groupManager, stateStorage) {
    this.groupManager = groupManager;
    this.stateStorage = stateStorage;
  }

  /**
   * Keep the given tabs and collapse all the others into one group.
   * @param {number[]} keepTabIds
   * @returns {Promise<{kept: number, movedAside: number}>}
   */
  async start(keepTabIds) {
    await this.end();

    const tabs = await this.groupManager.getGroupableTabs();
    const keep = new Set(keepTabIds);
    if (!tabs.some((tab) => keep.has(tab.id))) {
      throw new Error("None of the tabs to keep are open");
    }

    const aside = tabs.filter((tab) => !keep.has(tab.id));
    await this.stateStorage.saveAll(await this.describeGroups(aside));

    for (const [windowId, ids] of this.groupManager.splitByWindow(aside)) {
      await this.leaveAsideTab(windowId, new Set(ids));
      await this.groupManager.addToGroup(windowId, ids, {
        title: FOCUS_GROUP_TITLE,
        color: FOCUS_GROUP_COLOR,
        collapsed: true,
      });
    }
    return { kept: tabs.length - aside.length, movedAside: aside.length };
  }

  /**
   * Bring the tabs back and rebuild the groups they belonged to.
   * @returns {Promise<{restored: number}>}
   */
  async end() {
    const entries = await this.stateStorage.getAll();
    const aside = await this.getAsideTabs();
    const asideById = new Map(aside.map((tab) => [tab.id, tab]));

    await this.groupManager.ungroup([...asideById.keys()]);
    await this.rebuildGroups(entries, asideById);
    await this.stateStorage.clear();
    return { restored: aside.length };
  }

  /** Record the current group of each tab that has one. */
  async describeGroups(tabs) {
    const entries = [];
    for (const tab of tabs) {
      if (tab.groupId === NO_GROUP) continue;
      const { title, color, collapsed } = await chrome.tabGroups.get(tab.groupId);
      entries.push({ tabId: tab.id, groupId: tab.groupId, title, color, collapsed });
    }
    return entries;
  }

  /** Make sure the active tab of the window is not about to be hidden. */
  async leaveAsideTab(windowId, asideIds) {
    const tabs = await chrome.tabs.query({ windowId });
    const active = tabs.find((tab) => tab.active);
    if (!asideIds.has(active.id)) return;

    const staying = tabs.find((tab) => !asideIds.has(tab.id));
    if (staying) await chrome.tabs.update(staying.id, { active: true });
    else await chrome.tabs.create({ windowId });
  }

  /** Return the tabs that are currently in a "set aside" group. */
  async getAsideTabs() {
    const groups = await chrome.tabGroups.query({});
    const asideIds = new Set(
      groups.filter((group) => group.title === FOCUS_GROUP_TITLE).map((group) => group.id),
    );
    const tabs = await this.groupManager.getGroupableTabs();
    return tabs.filter((tab) => asideIds.has(tab.groupId));
  }

  /** Put restored tabs back into their previous groups. */
  async rebuildGroups(entries, restoredById) {
    const batches = new Map();
    for (const entry of entries) {
      const tab = restoredById.get(entry.tabId);
      if (!tab) continue;

      const key = `${entry.groupId}:${tab.windowId}`;
      if (!batches.has(key)) {
        batches.set(key, { ...entry, windowId: tab.windowId, tabIds: [] });
      }
      batches.get(key).tabIds.push(tab.id);
    }

    for (const batch of batches.values()) {
      await this.restoreBatch(batch);
    }
  }

  /** Rejoin the original group if it still exists, otherwise recreate it. */
  async restoreBatch({ groupId, windowId, tabIds, title, color, collapsed }) {
    const open = await chrome.tabGroups.query({ windowId });
    if (open.some((group) => group.id === groupId)) {
      await chrome.tabs.group({ tabIds, groupId });
      return;
    }
    const newId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
    await chrome.tabGroups.update(newId, { title, color, collapsed });
  }
}