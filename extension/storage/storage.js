/** Persistent storage of saved workspaces. */

const STORAGE_KEY = "workspaces";

/** Reads and writes workspaces in the browser's local storage. */
class WorkspaceStorage extends BaseStorage {
  constructor() {
    super(STORAGE_KEY);
  }

  /**
   * Return one workspace by its id.
   * @param {string} id
   */
  async findById(id) {
    const workspaces = await this.getAll();
    const workspace = workspaces.find((item) => item.id === id);
    if (!workspace) throw new Error("Workspace not found");
    return workspace;
  }

  /**
   * Create a workspace, or add tabs to an existing one with the same name.
   * @param {string} name
   * @param {{url: string, title: string}[]} tabs
   * @param {string} note
   */
    save(name, tabs, note) {
    return this.modify((workspaces) => {
      let workspace = workspaces.find((item) => item.name === name);

      if (!workspace) {
        workspace = {
          id: crypto.randomUUID(),
          name,
          createdAt: new Date().toISOString(),
          note: "",
          tabs: [],
        };
        workspaces.push(workspace);
      }

      const byUrl = new Map(workspace.tabs.map((tab) => [tab.url, tab]));
      for (const tab of tabs) byUrl.set(tab.url, tab);
      workspace.tabs = [...byUrl.values()];
      if (note) workspace.note = note;

      return { items: workspaces, result: workspace };
    });
  }

  /**
   * Return the URLs of every saved tab.
   * @returns {Promise<Set<string>>}
   */
  async getSavedUrls() {
    const workspaces = await this.getAll();
    return new Set(workspaces.flatMap((item) => item.tabs.map((tab) => tab.url)));
  }
}