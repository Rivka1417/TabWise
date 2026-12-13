/** Workspace actions and their safety rules. */

/** Combines tab operations with workspace storage. */
class WorkspaceService {
    /**
   * @param {WorkspaceStorage} storage
   * @param {BrokenPageDetector} detector
   */
  constructor(storage, detector) {
    this.storage = storage;
    this.detector = detector;
  }


  /** Save the chosen tabs under a name. */
  async save({ name, tabIds, note }) {
    const tabs = (await this.findTabs(tabIds)).filter((tab) => isWebUrl(tab.url));
    if (tabs.length === 0) throw new Error("No web tabs to save");

    const workspace = await this.storage.save(
      name,
      tabs.map(({ url, title }) => ({ url, title })),
      note,
    );
    return {
      workspaceId: workspace.id,
      name: workspace.name,
      savedTitles: tabs.map((tab) => tab.title),
      skipped: tabIds.length - tabs.length,
    };
  }

  /** Close tabs, only if every one of them was saved first. */
  async close({ tabIds }) {
    const tabs = await this.findTabs(tabIds);
    if (tabs.length === 0) throw new Error("Tabs not found");

    const savedUrls = await this.storage.getSavedUrls();
    const unsaved = tabs.filter((tab) => !savedUrls.has(tab.url));
    if (unsaved.length > 0) {
      const titles = unsaved.map((tab) => tab.title).join(", ");
      throw new Error(`Not closed. These tabs are not saved: ${titles}`);
    }

    await removeTabs(tabs);
    return { closedTitles: tabs.map((tab) => tab.title) };
  }

  /** List saved workspaces without the full URLs. */
  async list() {
    const workspaces = await this.storage.getAll();
    return workspaces.map((workspace) => ({
      workspaceId: workspace.id,
      name: workspace.name,
      createdAt: workspace.createdAt,
      note: workspace.note,
      titles: workspace.tabs.map((tab) => tab.title),
    }));
  }

    /** Reopen the tabs of a saved workspace and report broken pages. */
  async restore({ workspaceId }) {
    const workspace = await this.storage.findById(workspaceId);
    const { tabIds, ...summary } = await openUrls(workspace.tabs.map((tab) => tab.url));
    return { ...summary, broken: await this.detector.findBroken(tabIds) };
  }

  /** Return the open tabs that match the given ids. */
  async findTabs(tabIds) {
    const wanted = new Set(tabIds);
    return (await getPublicTabs()).filter((tab) => wanted.has(tab.id));
  }
}