/** Topic timers: save and close a group of tabs when time is up. */

/** Reads and writes active timers in local storage. */
class TimerStorage extends BaseStorage {
  constructor() {
    super("timers");
  }

  /** Add a timer, replacing one with the same name. */
  put(timer) {
    return this.modify((timers) => ({
      items: [...timers.filter((item) => item.name !== timer.name), timer],
    }));
  }

  /** Remove a timer and return it, or undefined if missing. */
  take(name) {
    return this.modify((timers) => ({
      items: timers.filter((item) => item.name !== name),
      result: timers.find((item) => item.name === name),
    }));
  }
}

/** Schedules timers and closes their tabs through the workspace service. */
class TopicTimer {
  /**
   * @param {TimerStorage} storage
   * @param {WorkspaceService} workspaces
   */
  constructor(storage, workspaces) {
    this.storage = storage;
    this.workspaces = workspaces;
    this.queue = Promise.resolve();
  }

  /** Start a timer for the chosen tabs. */
  async start({ name, tabIds, minutes }) {
    if (!(minutes >= MIN_TIMER_MINUTES)) {
      throw new Error(`Minutes must be at least ${MIN_TIMER_MINUTES}`);
    }
    const tabs = (await this.workspaces.findTabs(tabIds)).filter((tab) => isWebUrl(tab.url));
    if (tabs.length === 0) throw new Error("No web tabs for the timer");

    const endsAt = Date.now() + minutes * 60000;
    await this.storage.put({
      name,
      endsAt,
      sessionId: await this.getSessionId(),
      tabs: tabs.map(({ id, url }) => ({ id, url })),
    });
    await chrome.alarms.create(TIMER_ALARM_PREFIX + name, { when: endsAt });
    return { name, minutes, titles: tabs.map((tab) => tab.title) };
  }

   /** List active timers with the exact time left. */
  async list() {
    return (await this.storage.getAll()).map(({ name, endsAt, tabs }) => {
      const seconds = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      const timeLeft = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      return { name, timeLeft, tabCount: tabs.length };
    });
  }

  /** Cancel a timer and keep its tabs open. */
  async cancel({ name }) {
    if (!(await this.storage.take(name))) throw new Error("Timer not found");
    await chrome.alarms.clear(TIMER_ALARM_PREFIX + name);
    return { cancelled: name };
  }

  /** Handle a fired alarm. */
  onAlarm(alarm) {
    if (!alarm.name.startsWith(TIMER_ALARM_PREFIX)) return;
    const name = alarm.name.slice(TIMER_ALARM_PREFIX.length);
    this.queue = this.queue.then(() => this.expire(name)).catch(console.error);
  }

  /** Save the timer's tabs as a workspace and close them. */
  async expire(name) {
    const timer = await this.storage.take(name);
    if (!timer) return;

    const sameSession = timer.sessionId === (await this.getSessionId());
    const key = sameSession ? "id" : "url";
    const wanted = new Set(timer.tabs.map((tab) => tab[key]));
    const tabIds = (await getPublicTabs())
      .filter((tab) => wanted.has(tab[key]) && isWebUrl(tab.url))
      .map((tab) => tab.id);
    if (tabIds.length === 0) return;

    await this.workspaces.save({ name, tabIds, note: "נסגר על ידי טיימר" });
    await this.workspaces.close({ tabIds });
  }

  /** Recreate alarms after a browser restart or extension reload. */
  async resume() {
    for (const { name, endsAt } of await this.storage.getAll()) {
      const when = Math.max(endsAt, Date.now() + 30000);
      await chrome.alarms.create(TIMER_ALARM_PREFIX + name, { when });
    }
  }

  /** Return an id that changes when the browser restarts. */
  async getSessionId() {
    let { sessionId } = await chrome.storage.session.get("sessionId");
    if (!sessionId) {
      sessionId = crypto.randomUUID();
      await chrome.storage.session.set({ sessionId });
    }
    return sessionId;
  }
}