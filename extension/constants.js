const TIMER_ALARM_PREFIX = "timer:";
const MIN_TIMER_MINUTES = 1;
const BRIDGE_URL = "ws://127.0.0.1:8765";
const PING_INTERVAL_MS = 20000;
const MAX_URL_LENGTH = 80;
const MAX_TITLE_LENGTH = 60;
const MAX_DETAIL_TABS = 20;
const MAX_DETAIL_TITLE_LENGTH = 300;
const MAX_DETAIL_URL_LENGTH = 500;
const ARCHIVE_MAX_ITEMS = 500;
const DEFAULT_ARCHIVE_LIMIT = 50;
const FOCUS_GROUP_TITLE = "בצד";
const FOCUS_GROUP_COLOR = "grey";
const ARCHIVE_STORAGE_KEY = "archive";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const BROKEN_PAGE_LOAD_TIMEOUT_MS = 8000;
const BROKEN_TITLE_PATTERNS = [
  /(?<![\d$€₪]|\d[.,])404(?![\d$€₪]|[.,]\d)/,
  /page not found/i,
  /הדף לא נמצא/,
];
const TRACKING_PARAMS = ["fbclid", "gclid"];
const TRACKING_PREFIX = "utm_";
const FOCUS_STATE_KEY = "focusState";
const NO_GROUP = -1;