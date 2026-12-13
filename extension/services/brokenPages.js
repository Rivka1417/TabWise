/** Detects reopened tabs that show a "page not found" error. */


/** Finds broken pages by their title. Never closes anything. */
class BrokenPageDetector {
  /** @param {number} [timeoutMs] Longest wait for a page to load. */
  constructor(timeoutMs = BROKEN_PAGE_LOAD_TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
  }

  /**
   * Wait for the tabs to load and return the broken ones.
   * @param {number[]} tabIds
   * @returns {Promise<{tabId: number, title: string, url: string}[]>}
   */
  async findBroken(tabIds) {
    const results = await Promise.all(tabIds.map((id) => this.#check(id)));
    return results.filter(Boolean);
  }

  /** Return details of a broken tab, or null if it looks fine or is gone. */
  async #check(tabId) {
    await this.#waitForLoad(tabId);

    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      return null;
    }

    const title = tab.title ?? "";
    if (!BROKEN_TITLE_PATTERNS.some((pattern) => pattern.test(title))) return null;

    return {
      tabId,
      title: truncate(title, MAX_DETAIL_TITLE_LENGTH),
      url: truncate(tab.url, MAX_DETAIL_URL_LENGTH),
    };
  }

  /** Resolve when the tab finishes loading, is closed, or the time is up. */
  #waitForLoad(tabId) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onRemoved.removeListener(onRemoved);
        resolve();
      };
      const onUpdated = (id, changes) => {
        if (id === tabId && changes.status === "complete") done();
      };
      const onRemoved = (id) => {
        if (id === tabId) done();
      };
      const timer = setTimeout(done, this.timeoutMs);

      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
      chrome.tabs.get(tabId).then((tab) => {
        if (tab.status === "complete" && !tab.pendingUrl) done();
      }, done);
    });
  }
}