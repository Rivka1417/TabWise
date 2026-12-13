/** Extension entry point: wires the pieces together. */

importScripts(
  "config.js",
  "constants.js",
  "storage/baseStorage.js",
  "services/tabs.js",
  "storage/storage.js",
  "services/brokenPages.js",
  "services/workspaces.js",
  "services/groups.js",
  "services/windows.js",
  "services/duplicates.js",
  "services/archive.js",
  "services/timers.js",
  "connection/connection.js",
);

const brokenPages = new BrokenPageDetector();
const workspaces = new WorkspaceService(new WorkspaceStorage(), brokenPages);
const groupManager = new TabGroupManager();
const focusMode = new FocusMode(groupManager, new FocusStateStorage());
const duplicates = new DuplicateTabService();
const windowMerger = new WindowMerger(groupManager);
const archive = new ArchiveService(new ArchiveStorage(), groupManager, brokenPages);
const topicTimer = new TopicTimer(new TimerStorage(), workspaces);
const connection = new BridgeConnection(PAIRING_CODE, {
  get_open_tabs: getOpenTabs,
  save_workspace: (args) => workspaces.save(args),
  close_tabs: (args) => workspaces.close(args),
  close_unsaved_tabs: (args) => closeUnsavedTabs(args.tabIds),
  get_saved_workspaces: () => workspaces.list(),
  restore_workspace: (args) => workspaces.restore(args),
  group_tabs: (args) => groupManager.groupTabs(args.groups),
  ungroup_tabs: (args) => groupManager.ungroupTabs(args.tabIds),
  start_focus: (args) => focusMode.start(args.keepTabIds),
  end_focus: () => focusMode.end(),
  find_duplicate_tabs: () => duplicates.find(),
  close_duplicate_tabs: (args) => duplicates.close(args.tabIds),
  get_tab_details: (args) => getTabDetails(args.tabIds),
  merge_windows: () => windowMerger.merge(),
  archive_tabs: (args) => archive.archiveTabs(args.tabIds, args.note),
  get_archive: (args) => archive.getArchive(args.olderThanDays, args.limit),
  restore_from_archive: (args) => archive.restoreFromArchive(args.archiveIds),
  start_timer: (args) => topicTimer.start(args),
  get_timers: () => topicTimer.list(),
  cancel_timer: (args) => topicTimer.cancel(args),
});

chrome.alarms.create("reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "reconnect") {
    connection.connect();
    return;
  }

  topicTimer.onAlarm(alarm);
});
chrome.runtime.onStartup.addListener(() => connection.connect());
chrome.runtime.onInstalled.addListener(() => connection.connect());
chrome.runtime.onStartup.addListener(() => topicTimer.resume());
chrome.runtime.onInstalled.addListener(() => topicTimer.resume());
connection.connect();