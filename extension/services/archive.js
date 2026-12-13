/** Archive of tabs that are not needed right now but should come back later. */



/** Reads and writes archive items in the browser's local storage. */
class ArchiveStorage extends BaseStorage {
  constructor() {
    super(ARCHIVE_STORAGE_KEY);
  }

  /**
   * Remove items by id and return the removed items,
   * so the caller can reopen them.
   * @param {string[]} ids
   * @returns {Promise<object[]>}
   */
  removeByIds(ids) {
    const idSet = new Set(ids);
    return this.modify((items) => ({
      items: items.filter((item) => !idSet.has(item.id)),
      result: items.filter((item) => idSet.has(item.id)),
    }));
  }
}

/** Archiving logic: which tabs may be archived, and how they are stored. */
class ArchiveService {
    /**
   * @param {ArchiveStorage} storage
   * @param {TabGroupManager} groupManager
   * @param {BrokenPageDetector} detector
   */
  constructor(
    storage = new ArchiveStorage(),
    groupManager = new TabGroupManager(),
    detector = new BrokenPageDetector(),
  ) {
    this.storage = storage;
    this.groupManager = groupManager;
    this.detector = detector;
  }

  /**
   * Save tabs to the archive and close them.
   * Pinned, active and non-web tabs are skipped (with a reason).
   * Saves first and closes after, so a failure never loses a tab.
   * @param {number[]} tabIds
   * @param {string} note Why the tabs were archived (optional).
   * @returns {Promise<{archived: number, skipped: object[], missing: number[]}>}
   */
  async archiveTabs(tabIds, note = "") {
    const { candidates, skipped, missing } = await this.#classify(tabIds);

    if (candidates.length > 0) {
      const groups = await this.#getGroups();
      await this.storage.modify((existing) => {
        const merged = this.#merge(existing, candidates, groups, note);

        if (merged.length > ARCHIVE_MAX_ITEMS) {
          throw new Error(
            `Archive is full: ${merged.length} items would exceed the limit of ` +
              `${ARCHIVE_MAX_ITEMS}. Restore or remove items first. Nothing was archived.`
          );
        }
        return { items: merged };
      });
      await removeTabs(candidates);
    }

    return { archived: candidates.length, skipped, missing };
  }

  /**
   * Read-only listing of the archive, newest first.
   * @param {number} [olderThanDays] Only items archived before this many days ago.
   * @param {number} [limit]
   * @returns {Promise<{items: object[], total: number}>}
   */
  async getArchive(olderThanDays, limit = DEFAULT_ARCHIVE_LIMIT) {
    let items = await this.storage.getAll();

    if (olderThanDays != null) {
      const cutoff = Date.now() - olderThanDays * MS_PER_DAY;
      items = items.filter((item) => Date.parse(item.archivedAt) < cutoff);
    }

    items.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
    return { items: items.slice(0, limit), total: items.length };
  }

    /**
   * Reopen archived tabs in the current window and remove them from the archive.
   * Opens first and removes after, so a failure never loses an item.
   * @param {string[]} archiveIds
   * @returns {Promise<{restored: number, failed: object[], notFound: string[], broken: object[]}>}
   */
  async restoreFromArchive(archiveIds) {
    const ids = [...new Set(archiveIds)];
    const items = await this.storage.getAll();
    const byId = new Map(items.map((item) => [item.id, item]));

    const notFound = ids.filter((id) => !byId.has(id));
    const opened = [];
    const failed = [];

    for (const id of ids.filter((id) => byId.has(id))) {
      const item = byId.get(id);
      try {
        const tab = await chrome.tabs.create({ url: item.url, active: false });
        opened.push({ item, tabId: tab.id, windowId: tab.windowId });
      } catch (error) {
        failed.push({ id, reason: error.message });
      }
    }


    await this.storage.removeByIds(opened.map(({ item }) => item.id));
    await this.#regroup(opened);
    const broken = await this.detector.findBroken(opened.map(({ tabId }) => tabId));
    return { restored: opened.length, failed, notFound, broken };
  }

  /**
   * Put reopened tabs back into groups by their original name.
   * A group that is already open keeps its own color.
   */
  async #regroup(opened) {
    const batches = new Map();
    for (const { item, tabId, windowId } of opened) {
      if (!item.group) continue;

      const key = `${windowId}:${item.group}`;
      if (!batches.has(key)) {
        batches.set(key, { windowId, title: item.group, color: item.groupColor, tabIds: [] });
      }
      batches.get(key).tabIds.push(tabId);
    }

    for (const { windowId, title, color, tabIds } of batches.values()) {
      const existing = await this.groupManager.findByTitle(windowId, title);
      await this.groupManager.addToGroup(windowId, tabIds, {
        title,
        color: existing ? undefined : color || undefined,
      });
    }
  }

  /**
   * Split the requested ids into archivable tabs, skipped tabs and missing ids.
   * @param {number[]} tabIds
   */
  async #classify(tabIds) {
    const tabs = await getPublicTabs();
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));

    const candidates = [];
    const skipped = [];
    const missing = [];

    for (const id of new Set(tabIds)) {
      const tab = byId.get(id);
      if (!tab) {
        missing.push(id);
        continue;
      }
      const reason = this.#skipReason(tab);
      if (reason) skipped.push({ id, reason });
      else candidates.push(tab);
    }
    return { candidates, skipped, missing };
  }


    /**
   * Map each group id to its group (title and color).
   * @returns {Promise<Map<number, object>>}
   */
  async #getGroups() {
    const groups = await chrome.tabGroups.query({});
    return new Map(groups.map((group) => [group.id, group]));
  }

  /** Return why a tab must not be archived, or null if it can be. */
  #skipReason(tab) {
    if (tab.pinned) return "pinned";
    if (tab.active) return "active";
    if (!isWebUrl(tab.url)) return "not a web page";
    return null;
  }

  /**
   * Add tabs to the existing items. A URL that is already archived
   * is not saved twice: only its timestamp, group and note are refreshed.
   */
  #merge(existing, tabs, groups, note) {
    const byUrl = new Map(existing.map((item) => [item.url, item]));
    const now = new Date().toISOString();

    for (const tab of tabs) {
      const url = tab.url;
      const previous = byUrl.get(url);
      const group = groups.get(tab.groupId);
      byUrl.set(url, {
        id: previous?.id ?? crypto.randomUUID(),
        title: truncate(tab.title, MAX_DETAIL_TITLE_LENGTH),
        url,
        archivedAt: now,
        group: group?.title || "",
        groupColor: group?.color || "",
        note: note || previous?.note || "",
      });
    }
    return [...byUrl.values()];
  }
}