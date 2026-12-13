/** Shared base for everything that keeps a list in browser storage. */

/** Stores one list under one key. Updates run one at a time. */
class BaseStorage {
  #lock = Promise.resolve();

  /**
   * @param {string} key Storage key.
   * @param {"local"|"session"} [area] Which browser storage to use.
   */
  constructor(key, area = "local") {
    this.key = key;
    this.area = area;
  }

  /**
   * Return the stored list, or an empty list.
   * @returns {Promise<object[]>}
   */
  async getAll() {
    const data = await chrome.storage[this.area].get(this.key);
    return data[this.key] ?? [];
  }

  /**
   * Replace the whole list. Prefer modify() when the new list depends on the old one.
   * @param {object[]} items
   */
  async saveAll(items) {
    await chrome.storage[this.area].set({ [this.key]: items });
  }

  /** Delete the stored list. */
  async clear() {
    await chrome.storage[this.area].remove(this.key);
  }

  /**
   * Read, change and write the list without another update mixing in.
   * @param {(items: object[]) => {items: object[], result?: any}} change
   *   Returns the new list and an optional value for the caller.
   * @returns {Promise<any>} The "result" returned by change.
   */
  modify(change) {
    return this.#serial(async () => {
      const { items, result } = change(await this.getAll());
      await this.saveAll(items);
      return result;
    });
  }

  /** Run storage updates one at a time. */
  #serial(task) {
    const run = this.#lock.then(task);
    this.#lock = run.catch(() => {});
    return run;
  }
}