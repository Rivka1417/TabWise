/** Duplicate tab detection and cleanup. */



/**
 * Finds tabs that point to the same page and closes the extra copies.
 * Works across all windows and ignores incognito and browser-internal tabs.
 */
class DuplicateTabService {
  /**
   * List groups of duplicate tabs.
   * Each group has one tab to keep and one or more extra tabs.
   * @returns {Promise<{groups: object[], totalExtras: number}>}
   */
  async find() {
    const tabs = (await getPublicTabs()).filter((tab) => isWebUrl(tab.url));
    const byKey = this.#groupByPage(tabs);

    const groups = [];
    let totalExtras = 0;

    for (const sameTabs of byKey.values()) {
      if (sameTabs.length < 2) continue;

      const [keep, ...extras] = sameTabs.sort((a, b) => this.#compare(a, b));
      totalExtras += extras.length;
      groups.push({
        url: shortenUrl(keep.url),
        keep: { id: keep.id, title: truncate(keep.title, MAX_TITLE_LENGTH) },
        extras: extras.map((tab) => ({
          id: tab.id,
          title: truncate(tab.title, MAX_TITLE_LENGTH),
          windowId: tab.windowId,
        })),
      });
    }
    return { groups, totalExtras };
  }

  /**
   * Close the requested tabs, but only those that are still extra copies.
   * Every id is checked again, so a unique tab can never be closed here.
   * @param {number[]} tabIds
   * @returns {Promise<{closed: number, skipped: number[]}>}
   */
  async close(tabIds) {
    const { groups } = await this.find();
    const extraIds = new Set(
      groups.flatMap((group) => group.extras.map((extra) => extra.id)),
    );

    const ids = [...new Set(tabIds)];
    const allowed = ids.filter((id) => extraIds.has(id));
    const skipped = ids.filter((id) => !extraIds.has(id));

    if (allowed.length > 0) {
      const tabs = await Promise.all(allowed.map((id) => chrome.tabs.get(id)));
      await removeTabs(tabs);
    }
    return { closed: allowed.length, skipped };
  }

  /** Group tabs by their normalized URL. */
  #groupByPage(tabs) {
    const byKey = new Map();
    for (const tab of tabs) {
      const key = this.#normalize(tab.url);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(tab);
    }
    return byKey;
  }

  /**
   * Build a comparison key: no fragment, no trailing slash, no tracking
   * parameters. The rest of the query string stays, so different videos
   * or products are never treated as duplicates.
   */
  #normalize(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return url;
    }


    for (const name of [...parsed.searchParams.keys()]) {
      if (name.startsWith(TRACKING_PREFIX) || TRACKING_PARAMS.includes(name)) {
        parsed.searchParams.delete(name);
      }
    }
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.host}${path}${parsed.search}${parsed.hash}`;
  }

  /**
   * Sort order that decides which copy stays:
   * pinned first, then active, then grouped, then by position.
   */
  #compare(a, b) {
    const diff = this.#keepScore(b) - this.#keepScore(a);
    if (diff !== 0) return diff;
    return a.windowId - b.windowId || a.index - b.index;
  }

  /** Higher score means a better candidate to keep. */
  #keepScore(tab) {
    const grouped = tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE;
    return (tab.pinned ? 4 : 0) + (tab.active ? 2 : 0) + (grouped ? 1 : 0);
  }
}