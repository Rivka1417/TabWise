/** Merging all regular browser windows into one. */

class WindowMerger {
  /** @param {TabGroupManager} groupManager */
  constructor(groupManager) {
    this.groupManager = groupManager;
  }

  /**
   * Move the tabs of every regular window into the biggest one.
   * @returns {Promise<object>} Summary of what was merged.
   */
  async merge() {
    const windows = await this.getMergeableWindows();
    if (windows.length < 2) {
      return {
        merged: false,
        message: "Nothing to merge: fewer than two regular windows are open.",
      };
    }

    const target = this.pickTarget(windows);
    const summary = {
      merged: true,
      targetWindowId: target.id,
      movedTabs: 0,
      mergedWindows: 0,
      closedWindows: 0,
      failed: [],
    };

    for (const source of windows) {
      if (source.id === target.id) continue;
      try {
        summary.movedTabs += await this.moveWindow(source, target);
        summary.mergedWindows += 1;
        if (await this.closeIfEmpty(source.id)) summary.closedWindows += 1;
      } catch (error) {
        summary.failed.push({ windowId: source.id, error: String(error.message ?? error) });
      }
    }
    return summary;
  }

  /** Return regular, non-incognito windows together with their tabs. */
  async getMergeableWindows() {
    const windows = await chrome.windows.getAll({ populate: true });
    return windows.filter(
      (win) => win.type === "normal" && !win.incognito && win.tabs?.length,
    );
  }

  /** Most tabs wins; a tie goes to the focused window, then the lowest id. */
  pickTarget(windows) {
    return [...windows].sort(
      (a, b) =>
        b.tabs.length - a.tabs.length ||
        Number(b.focused) - Number(a.focused) ||
        a.id - b.id,
    )[0];
  }

  /**
   * Move all tabs of one window into the target, then restore pins and groups.
   * @returns {Promise<number>} How many tabs were moved.
   */
  async moveWindow(source, target) {
    const tabs = [...source.tabs].sort((a, b) => a.index - b.index);

    const batches = await this.collectGroupBatches(tabs);

    const pinnedIds = tabs.filter((tab) => tab.pinned).map((tab) => tab.id);
    const otherIds = tabs.filter((tab) => !tab.pinned).map((tab) => tab.id);

    for (const ids of [pinnedIds, otherIds]) {
      if (ids.length) await chrome.tabs.move(ids, { windowId: target.id, index: -1 });
    }

    await this.restorePins(pinnedIds);
    for (const batch of batches.values()) {
      await this.regroup(batch, target.id);
    }
    return tabs.length;
  }

  /**
   * Remember title, color and tab ids of each group in the window.
   * Same-title groups share one batch; unnamed groups stay separate.
   * @returns {Promise<Map<string, {title: string, color: string, tabIds: number[]}>>}
   */
  async collectGroupBatches(tabs) {
    const infoById = new Map();
    const batches = new Map();

    for (const tab of tabs) {
      if (tab.groupId === NO_GROUP) continue;

      if (!infoById.has(tab.groupId)) {
        infoById.set(tab.groupId, await chrome.tabGroups.get(tab.groupId));
      }
      const { title, color } = infoById.get(tab.groupId);

      const key = title ? `title:${title}` : `id:${tab.groupId}`;
      if (!batches.has(key)) batches.set(key, { title, color, tabIds: [] });
      batches.get(key).tabIds.push(tab.id);
    }
    return batches;
  }

  /** Pin again every tab that lost its pin during the move. */
  async restorePins(pinnedIds) {
    for (const id of pinnedIds) {
      const tab = await chrome.tabs.get(id);
      if (!tab.pinned) await chrome.tabs.update(id, { pinned: true });
    }
  }

  /** Put the tabs back into a group in the target window. */
  async regroup({ title, color, tabIds }, windowId) {
    if (!title) {
      const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, { color, collapsed: false });
      return;
    }

    const existing = await this.groupManager.findByTitle(windowId, title);
    await this.groupManager.addToGroup(windowId, tabIds, {
      title,
      color: existing ? undefined : color,
    });
  }

  /**
   * Close the window if it has no tabs left (Chrome often does it itself).
   * @returns {Promise<boolean>} True if the window is gone.
   */
  async closeIfEmpty(windowId) {
    let win;
    try {
      win = await chrome.windows.get(windowId, { populate: true });
    } catch {
      return true;
    }
    if (win.tabs?.length) return false;
    await chrome.windows.remove(windowId);
    return true;
  }
}