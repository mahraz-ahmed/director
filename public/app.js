import {
  cleanRepeat,
  completeOccurrence,
  describeRepeat,
  monthDay,
  rollRecurring,
  sameRepeat,
  skipOccurrence,
  pullIntoToday,
  startRepeat,
  undoOccurrence,
  weekday,
} from './recur.js';
import { eventsOn, parseICS } from './ical.js';
import { CHANGELOG } from './changelog.js';
import { alreadyHaveSuggestion, suggestionScope } from './suggestions.js';

const APP_VERSION = '0.50.1'; // set by scripts/stamp-version.js from package.json on deploy

// On phones RAM is a tab ("Today"); on wide screens it's always shown beside the other lists.
const wide = matchMedia('(min-width: 900px)');


// serverItems = last copy from the server; items = serverItems with not-yet-sent changes applied on top.
const PARENT_FILTER_KEY = 'braindump.parentFilter';
const state = { parentFilter: localStorage.getItem(PARENT_FILTER_KEY) || 'all', serverItems: [], items: [], serverBinned: [], binned: [], today: '', tab: wide.matches ? 'task' : 'ram', expanded: new Set(), editing: null, model: '', serverKey: false, offline: false, calendars: [] };

document.documentElement.dataset.theme = ['light', 'contrast'].includes(localStorage.getItem('braindump.theme')) ? localStorage.getItem('braindump.theme') : 'dark';
const UID_KEY = 'braindump.uid'; // which account the data saved on this device belongs to
const KEY_STORAGE = 'braindump.geminiKey';
// The API key belongs to the signed-in account on this device (stored under that account's id), so another
// account using the same browser can't spend it. It never goes to the server except as a header on each request.
const keyName = () => (localStorage.getItem(UID_KEY) ? `${KEY_STORAGE}:${localStorage.getItem(UID_KEY)}` : null);
const getKey = () => (keyName() ? localStorage.getItem(keyName()) || '' : '');

// Inbox only shows when something is waiting in it (offline or unsorted dumps), and then it comes first.
const TABS = [
  { key: 'inbox', label: 'Inbox', hideEmpty: true },
  { key: 'ram', label: 'Today', narrowOnly: true },
  { key: 'task', label: 'Backlog' },
  { key: 'project', label: 'Projects/Goals' },
  { key: 'note', label: 'Notes' },
  { key: 'done', label: 'History' },
];
// Tab order is a per-device preference. Inbox always comes first (it only shows when something's waiting in it).
const TAB_ORDER_KEY = 'braindump.tabOrder';
function tabOrder() {
  const saved = JSON.parse(localStorage.getItem(TAB_ORDER_KEY) || '[]');
  const keys = TABS.map((t) => t.key).filter((k) => k !== 'inbox');
  const order = [...new Set([...saved.filter((k) => keys.includes(k)), ...keys])];
  return ['inbox', ...order].map((k) => TABS.find((t) => t.key === k));
}

const BUCKET_LABEL = { task: 'Task', shopping: 'Shopping', project: 'Project', goal: 'Goal', note: 'Note', inbox: 'Inbox' };

// Each list/type has its own colour and icon (16px line icons drawn in currentColor).
const svg = (d) => `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
// Group headings (Upcoming, Time-blocked, Short tasks): one colour, each with its own minimal icon.
const CLOCK_ICON = svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>');
const BOLT_ICON = svg('<path d="M9 1.8L3.6 9H8l-1 5.2L12.4 7H8z"/>');
const groupTitle = (icon, label) => `<span class="kind gt">${icon}${esc(label)}</span>`;

const KIND = {
  ram: { color: '#e5a03c', icon: svg('<circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1"/>') },
  inbox: { color: '#e27ca8', icon: svg('<path d="M2 9h3l1.2 2h3.6L11 9h3"/><path d="M2 9l2-5.5h8L14 9v4.5H2z"/>') },
  upcoming: { color: '#3fb8c9', icon: svg('<rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/>') },
  task: { color: '#5b9cf0', icon: svg('<path d="M2 4.2l1.4 1.4L6 3M2 10.2l1.4 1.4L6 9M8.5 4.5H14M8.5 10.5H14"/>') },
  shopping: { color: '#e8884a', icon: svg('<path d="M1.5 2h2l1.6 8h7.4l1.5-5.5H4.3"/><circle cx="6.5" cy="13" r="1"/><circle cx="11.5" cy="13" r="1"/>') },
  project: { color: '#47b88a', icon: svg('<path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/>') },
  goal: { color: '#9b8ff0', icon: svg('<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="3"/><circle cx="8" cy="8" r=".6"/>') },
  note: { color: '#d9b84a', icon: svg('<path d="M3.5 2h6l3 3v9h-9z"/><path d="M9.5 2v3h3M5.5 8.5h5M5.5 11h5"/>') },
  done: { color: '#8d93a1', icon: svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>') },
};

// A coloured "icon + name" tag for a list or item type.
const kindTag = (key, label) => `<span class="kind" style="--kc:${KIND[key].color}">${KIND[key].icon}${esc(label)}</span>`;
// Where an item ended up, e.g. after sorting: RAM for today's tasks, otherwise its type.
const destTag = (i) =>
  (i.pinned ? kindTag('ram', 'Today') : kindTag(i.bucket, BUCKET_LABEL[i.bucket])) +
  (i.repeat ? ` <span class="repeat-note">↻ ${esc(describeRepeat(i.repeat))}</span>` : '');

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// The server works out "today" in this timezone.
const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const localToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date());
state.today = localToday();

// Headers for requests that call director: the key, and how many minutes of calendar time are still free today (the day is
// "full" when time-blocked tasks run out of room on the calendar, not at some number of tasks).
const keyHeader = () => {
  let free = {};
  try {
    free = { 'x-free-minutes': String(freeMinutesToday()) };
  } catch {} // the calendar isn't ready yet: the server assumes a typical day
  return { ...(getKey() ? { 'x-gemini-key': getKey() } : {}), ...free };
};

class OfflineError extends Error {}

const API_TIMEOUT_MS = 60000;
const pendingRequests = new Map();

function expireStaleRequests() {
  // Background tabs can suspend timers. Check wall-clock time when returning to the app too.
  for (const [controller, started] of pendingRequests) {
    if (Date.now() - started >= API_TIMEOUT_MS) controller.abort();
  }
}

async function api(path, opts = {}) {
  const controller = new AbortController();
  pendingRequests.set(controller, Date.now());
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  let res, json;
  try {
    res = await fetch(path, {
      ...opts,
      signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-timezone': TIME_ZONE, ...(localStorage.getItem(UID_KEY) ? { 'x-account': localStorage.getItem(UID_KEY) } : {}), ...opts.headers },
      body: opts.body && JSON.stringify(opts.body),
    });
    json = await res.json().catch((err) => {
      if (controller.signal.aborted) throw err;
      return {};
    });
  } catch {
    throw new OfflineError('No connection');
  } finally {
    clearTimeout(timer);
    pendingRequests.delete(controller);
  }
  if (res.status === 401) {
    showLogin();
    throw new Error('Login required');
  }
  if (res.status === 409 && json.code === 'account-changed') {
    // The data saved on this device belongs to a different account: drop it and start fresh as the signed-in one.
    forgetLocalData();
    location.reload();
    throw new Error(json.error);
  }
  if (!res.ok) throw Object.assign(new Error(json.error || res.statusText), { status: res.status });
  return json;
}

// ---------- login ----------

const LOGIN_ERRORS = {
  'not-allowed': "That Google account isn't invited to this director.",
  'google-denied': 'Google sign-in was cancelled.',
  'google-failed': "Google sign-in didn't work. Try again.",
  'bad-state': 'That sign-in attempt expired. Try again.',
  'not-configured': 'Google sign-in is not set up on this server yet.',
};

async function showLogin() {
  $('#app').hidden = true;
  $('#login').hidden = false;
  const code = new URLSearchParams(location.search).get('error');
  if (code) {
    $('#login-error').textContent = LOGIN_ERRORS[code] || 'Sign-in failed.';
    history.replaceState(null, '', '/');
  }
  const config = await fetch('/api/auth/config').then((r) => r.json(), () => ({}));
  $('#dev-login').hidden = !config.dev;
}

$('#dev-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/api/auth/dev', { method: 'POST', body: { email: $('#dev-email').value } });
    location.reload();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

// Nothing from the account should stay on a device that's signed out or about to be used by another account.
function forgetLocalData() {
  outbox = [];
  saveOutbox();
  localStorage.removeItem(CACHE_KEY);
  localStorage.removeItem(ICS_KEY);
  localStorage.removeItem(UID_KEY);
  calendarCache = {};
  state.acceptedSuggestions = [];
  for (const key of ['braindump.eventIdeas', 'braindump.eventIdeasSkipped', 'braindump.headsUp.v2', 'braindump.headsDismissed']) localStorage.removeItem(key);
}

async function signOut(everywhere) {
  if (outbox.length && !confirm(`${outbox.length} change(s) haven't synced yet and will be lost. Log out anyway?`)) return;
  if (everywhere && !confirm('Sign out of director on every device, including this one?')) return;
  await api(everywhere ? '/api/sessions/revoke' : '/api/logout', { method: 'POST' }).catch(() => {});
  forgetLocalData();
  state.calendars = [];
  state.serverItems = [];
  state.serverBinned = [];
  state.user = null;
  rebuild();
  showLogin();
}
$('#export-btn').addEventListener('click', () => {
  const data = { app: 'director', version: APP_VERSION, exportedAt: new Date().toISOString(), account: state.user?.email ?? null, items: state.serverItems };
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  link.download = `director-${state.today || localToday()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
$('#logout-btn').addEventListener('click', () => signOut(false));
$('#logout-all-btn').addEventListener('click', () => signOut(true));

// ---------- preferences: kept on the account, mirrored in localStorage ----------
// Tab order, planning cutoff and gap, list/calendar view and the project filter follow you between devices.
const PREF_KEYS = {
  tabOrder: 'braindump.tabOrder',
  planEnd: 'braindump.planEnd',
  planBuffer: 'braindump.planBuffer',
  ramView: 'braindump.ramView',
  parentFilter: 'braindump.parentFilter',
  priorities: 'braindump.priorities',
  profile: 'braindump.profile',
  lastReview: 'braindump.lastReview',
  reviewDone: 'braindump.reviewDone',
  onboarded: 'braindump.onboarded',
  tutorial: 'braindump.tutorial',
  autoReview: 'braindump.autoReview',
  shopping: 'braindump.shopping',
  theme: 'braindump.theme',
};
const JSON_PREFS = new Set(['tabOrder', 'priorities', 'profile', 'shopping']);

// Themes: dark (default), light, high-contrast dark. Applied as html[data-theme], which restyles the colour tokens.
const THEME_LABEL = { dark: 'Dark', light: 'Light', contrast: 'High contrast dark' };
const THEME_BAR = { dark: '#0b0d12', light: '#f4f5f8', contrast: '#000000' };
const theme = () => (THEME_LABEL[localStorage.getItem(PREF_KEYS.theme)] ? localStorage.getItem(PREF_KEYS.theme) : 'dark');
function applyTheme() {
  const t = theme();
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_BAR[t]);
  for (const b of document.querySelectorAll('[data-theme-pick]')) b.setAttribute('aria-pressed', String(b.dataset.themePick === t));
}
document.addEventListener('click', (e) => {
  const pick = e.target.closest('[data-theme-pick]')?.dataset.themePick;
  if (!pick || !THEME_LABEL[pick]) return;
  localStorage.setItem(PREF_KEYS.theme, pick);
  applyTheme();
  syncPrefs();
  renderSettingsMenu();
});
applyTheme();

function collectPrefs() {
  const prefs = {};
  for (const [name, key] of Object.entries(PREF_KEYS)) {
    const raw = localStorage.getItem(key);
    if (raw !== null) prefs[name] = JSON_PREFS.has(name) ? JSON.parse(raw) : name.startsWith('plan') ? Number(raw) : raw;
  }
  return prefs;
}

// Called after a preference changed on this device: queue one upload (it reads the latest values when it's sent).
function syncPrefs() {
  if (!outbox.some((o, n) => o.type === 'prefs' && !(n === 0 && flushing))) queue({ type: 'prefs' });
}

function applyServerPrefs(prefs) {
  if (outbox.some((o) => o.type === 'prefs')) return; // this device has newer changes on their way
  if (!prefs) {
    seedPriorities();
    if (Object.keys(collectPrefs()).length) syncPrefs(); // a new account: take this device's settings
    return;
  }
  for (const [name, key] of Object.entries(PREF_KEYS)) {
    if (prefs[name] === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON_PREFS.has(name) ? JSON.stringify(prefs[name]) : String(prefs[name]));
  }
  seedPriorities();
  applyTheme();
  state.parentFilter = localStorage.getItem(PREF_KEYS.parentFilter) || 'all';
  state.ramView = localStorage.getItem(PREF_KEYS.ramView) || 'list';
  if (typeof planEnd === 'function') {
    $('#plan-end').value = String(planEnd());
    $('#plan-buffer').value = String(planBuffer());
  }
  renderPriorityEditor();
}

// ---------- life priorities ----------
// The user's own list of what matters (Settings), synced as a preference. Items carry the id of the priority they serve in
// `area`; the name is looked up, so renaming one renames it everywhere and a removed one just stops showing.
// An account that never set any starts from this example, which the user can edit or clear.
const PRIORITY_DEFAULTS = [
  { id: 'health', name: 'Health', note: 'Exercise, sleep, eating well' },
  { id: 'family-friends', name: 'Family and friends', note: 'Keep in touch, plan time together' },
  { id: 'work', name: 'Work', note: 'Deadlines, meetings, projects' },
  { id: 'learning', name: 'Learning', note: 'Study, courses, practice' },
  { id: 'home', name: 'Home', note: 'Chores, errands, admin' },
  { id: 'fun', name: 'Fun and rest', note: 'Hobbies, time off, going out' },
];
const MAX_PRIORITIES = 8; // mirrors the server
const PRIORITY_COLORS = ['#e27ca8', '#47b88a', '#5b9cf0', '#e5a03c', '#9b8ff0', '#e8884a', '#3fb8c9', '#a3c653'];

function priorities() {
  try {
    const list = JSON.parse(localStorage.getItem(PREF_KEYS.priorities));
    if (Array.isArray(list)) return list;
  } catch {}
  return PRIORITY_DEFAULTS;
}
function savePriorities(list) {
  localStorage.setItem(PREF_KEYS.priorities, JSON.stringify(list));
  syncPrefs();
}
// First run (or an account from before priorities existed): store the example so the server knows it too.
function seedPriorities() {
  if (localStorage.getItem(PREF_KEYS.priorities) === null) savePriorities(PRIORITY_DEFAULTS);
}
const priorityColor = (p) => PRIORITY_COLORS[Math.max(0, priorities().findIndex((x) => x.id === p.id)) % PRIORITY_COLORS.length];

// The priority an item serves: its own choice, else the project/goal it belongs to, else a category named after one.
function areaOf(item) {
  const list = priorities();
  if (!list.length) return null;
  let p = list.find((x) => x.id === item.area);
  if (!p && item.project) {
    const parent = state.items.find((i) => isParentItem(i) && i.title === item.project);
    p = parent && list.find((x) => x.id === parent.area);
  }
  if (!p && item.category) p = list.find((x) => x.name.toLowerCase() === item.category || x.id === item.category);
  return p ?? null;
}

// ---------- local copy + outbox (instant changes, offline support) ----------
// Every change is applied on screen straight away, saved to an outbox in localStorage, and sent to the
// server in order whenever there's a connection. The last server copy is cached so the app opens offline.

const CACHE_KEY = 'braindump.cache';
const OUTBOX_KEY = 'braindump.outbox';
let outbox = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]');
let outboxVersion = 0; // changes whenever the outbox does, so a refresh that started earlier can tell it's out of date
const saveOutbox = () => {
  outboxVersion++;
  localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
};

function saveCache() {
  localStorage.setItem(
    CACHE_KEY,
    JSON.stringify({ items: state.serverItems, binned: state.serverBinned, model: state.model, serverKey: state.serverKey, calendars: state.calendars, user: state.user, acceptedSuggestions: state.acceptedSuggestions ?? [] }),
  );
}

// "/side project" at the end of a line sets the category (mirrors the server, for instant feedback).
function extractCategory(text) {
  const m = /(^|\s)\/(?=[\p{L}\p{N}])/u.exec(text);
  if (!m) return { text: text.trim(), category: undefined };
  const start = m.index + m[0].length;
  const lineEnd = text.indexOf('\n', start);
  const end = lineEnd < 0 ? text.length : lineEnd;
  const category = text.slice(start, end).trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 40);
  const rest = (text.slice(0, m.index) + text.slice(end)).replace(/[ \t]{2,}/g, ' ').trim();
  return { text: rest, category: category === 'none' ? null : category };
}

// Applies a queued change to the local list, mirroring what the server will do.
function applyLocal(op) {
  if (op.type === 'restore') {
    const back = new Map(op.items.map((i) => [i.id, i]));
    state.items = state.items.filter((i) => !back.has(i.id) && !op.remove.includes(i.id)).concat(structuredClone(op.items).map(({ binned, ...rest }) => rest));
    state.binned = state.binned.filter((i) => !back.has(i.id));
    return;
  }
  if (op.type === 'reorder') {
    const field = op.list === 'ram' ? 'ramRank' : 'rank';
    op.ids.forEach((id, n) => {
      const it = state.items.find((i) => i.id === id);
      if (it) it[field] = n;
    });
    const moved = op.move && state.items.find((i) => i.id === op.move.id);
    if (moved && 'stage' in op.move) moved.stage = op.move.stage;
    else if (moved) Object.assign(moved, { category: op.move.category || null, categoryAuto: false, categoryLocked: true });
    return;
  }
  const item = state.items.find((i) => i.id === op.itemId);
  if (op.type === 'dump') {
    if (item || state.items.some((i) => i.dumpId === op.itemId)) return;
    const { text, category } = extractCategory(op.text);
    state.items.push({
      // A dump placeholder is "sorting" from the start, so a refresh mid-send doesn't mistake it for a failure.
      sorting: op.as !== 'note',
      id: op.itemId, title: text || op.text, details: '', bucket: op.as === 'note' ? 'note' : 'inbox', priority: 3, due: null,
      pinned: null, project: op.parent ?? null, category: category ?? null, tags: [], done: false, doneAt: null,
      createdAt: op.at, source: op.text,
      suggestion: op.suggestion,
    });
  } else if (!item) {
    return;
  } else if (op.type === 'delete') {
    // Deleting a project/goal leaves its sub-tasks unlinked, not orphaned (mirrors the server).
    if (isParentItem(item)) for (const i of state.items) if (i.project === item.title) i.project = null;
    state.items = state.items.filter((i) => i !== item);
    state.binned.unshift({ ...structuredClone(item), binned: op.at ?? new Date().toISOString(), pinned: null }); // History shows it as binned
  } else if (op.type === 'amend') {
    const { text, category } = extractCategory(op.text);
    if (text) item.title = text;
    if (category !== undefined) Object.assign(item, { category, categoryAuto: false, categoryLocked: true });
  } else if (op.type === 'patch') {
    const patch = { ...op.body };
    if ('title' in patch) patch.title = String(patch.title ?? '').trim().slice(0, 300) || item.title;
    // Recurring tasks (mirrors the server; the done copy gets a temporary id until the next sync).
    if (patch.done === true && item.repeat && !item.done) {
      state.items.push(completeOccurrence(item, { id: `local-${op.at}`, now: op.at, today: state.today }));
      return;
    }
    const original = item.recurringOf && state.items.find((i) => i.id === item.recurringOf);
    if (patch.done === false && item.done && original) {
      undoOccurrence(item, original);
      state.items = state.items.filter((i) => i !== item);
      return;
    }
    if (patch.skip && item.repeat) return void skipOccurrence(item, state.today);
    if ('repeat' in patch) {
      patch.repeat = cleanRepeat(patch.repeat, state.today);
      if (sameRepeat(patch.repeat, item.repeat)) delete patch.repeat;
    }
    if (isParentItem(item) && patch.title && patch.title !== item.title) {
      for (const i of state.items) if (i.project === item.title) i.project = patch.title;
    }
    const oldDue = item.due;
    const oldPinned = item.pinned;
    const wasDone = Boolean(item.done);
    const wasParent = isParentItem(item);
    Object.assign(item, patch);
    if (!item.due) item.deadline = false;
    if (patch.pinned) pullIntoToday(item, state.today);
    if ('time' in patch) item.slot = null;
    if ('duration' in patch && !('time' in patch) && item.duration && item.duration < 30) Object.assign(item, { time: null, slot: null });
    if ('category' in patch) Object.assign(item, { categoryAuto: false, categoryLocked: true });
    if ('done' in patch && Boolean(patch.done) !== wasDone) item.doneAt = patch.done ? op.at : null;
    // A project that stops being one leaves its sub-tasks unlinked.
    if (wasParent && !isParentItem(item)) for (const i of state.items) if (i.project === item.title) i.project = null;
    if (item.bucket === 'task' && item.due && item.due !== oldDue) {
      item.pinned = item.due <= state.today ? item.pinned || state.today : null;
    }
    if (item.bucket !== 'task') Object.assign(item, { pinned: null, repeat: null, time: null });
    if (item.bucket !== 'note') item.checklist = null;
    if (patch.repeat && item.repeat) startRepeat(item, state.today);
    if (item.pinned !== oldPinned) item.ramRank = null;
  }
}

// Rebuilds the visible list: server copy + every change still waiting in the outbox.
// Background refreshes mustn't rebuild the page under a half-typed field (an open editor, an inline rename, a sub-task
// box): they wait until focus leaves it.
let renderDeferred = false;
const typingInEditor = () => Boolean(document.activeElement?.closest?.('.editor, .inline-edit, .px-add, #note-modal'));
document.addEventListener('focusout', () => {
  if (!renderDeferred) return;
  setTimeout(() => {
    if (renderDeferred && !typingInEditor()) {
      renderDeferred = false;
      render();
    }
  }, 0);
});

function rebuild() {
  state.items = structuredClone(state.serverItems);
  state.binned = structuredClone(state.serverBinned);
  for (const op of outbox) applyLocal(op);
  for (const i of state.items) rollRecurring(i, state.today);
  renderStatus();
  if (typingInEditor()) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;
  render();
}

function queue(op) {
  op = { ...op, at: new Date().toISOString() };
  outbox.push(op);
  saveOutbox();
  applyLocal(op);
  render();
  renderStatus();
  flush();
  return op;
}

async function send(op) {
  if (op.type === 'dump') {
    await api('/api/dump', { method: 'POST', body: { id: op.itemId, text: op.text, parent: op.parent, as: op.as, suggestion: op.suggestion }, headers: keyHeader() });
    watchDump(op.itemId);
  } else if (op.type === 'patch') {
    await api(`/api/items/${op.itemId}`, { method: 'PATCH', body: op.body });
  } else if (op.type === 'delete') {
    await api(`/api/items/${op.itemId}`, { method: 'DELETE' });
  } else if (op.type === 'prefs') {
    await api('/api/prefs', { method: 'PUT', body: { prefs: collectPrefs() } });
  } else if (op.type === 'restore') {
    await api('/api/restore', { method: 'POST', body: { items: op.items, remove: op.remove } });
  } else if (op.type === 'reorder') {
    await api('/api/reorder', { method: 'POST', body: { list: op.list, ids: op.ids, move: op.move } });
  } else if (op.type === 'amend') {
    const { item, changed, warning } = await api(`/api/items/${op.itemId}/amend`, {
      method: 'POST',
      body: { text: op.text },
      headers: keyHeader(),
    });
    showAmendResult(item, changed, warning);
  }
}

let flushing = null;

const MAX_TRIES = 6;

// Sends queued changes in order. Stops (keeping the rest queued) when offline, logged out, or the server is having a
// moment (5xx, rate limit, timeout): those are retried later and only given up on after a few tries. Anything else the
// server refuses (e.g. the item was deleted elsewhere) is dropped rather than retried forever.
function flush() {
  const sending = (flushing ??= (async () => {
    let sent = 0;
    while (outbox.length) {
      const op = outbox[0];
      try {
        await send(op);
        state.offline = false;
      } catch (err) {
        if (err instanceof OfflineError) state.offline = true;
        if (err instanceof OfflineError || err.message === 'Login required') break;
        const temporary = !err.status || err.status >= 500 || err.status === 429 || err.status === 408;
        if (temporary && (op.tries = (op.tries || 0) + 1) < MAX_TRIES) {
          saveOutbox();
          break;
        }
        if (err.status !== 404) $('#sorted').innerHTML = `<span class="chip warn">Couldn't save a change: ${esc(err.message)}</span>`;
      }
      // The op may have been cancelled (e.g. a dump deleted before it was sent) while it was in flight.
      const at = outbox.indexOf(op);
      if (at >= 0) outbox.splice(at, 1);
      saveOutbox();
      sent++;
    }
    renderStatus();
    return sent;
  })().finally(() => {
    flushing = null;
  }));
  // The refresh afterwards happens outside `flushing`, so a change queued meanwhile is sent straight away.
  return sending.then((sent) => (sent ? load().catch(() => {}) : undefined));
}

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  const version = outboxVersion;
  try {
    const s = await api('/api/state');
    state.offline = false;
    // A newer refresh has started, or a change was queued/sent since this one began: this answer may not include it.
    // Skip it (the change's own refresh follows) rather than flash the item back to how it was.
    if (seq !== loadSeq || version !== outboxVersion) return;
    state.serverItems = s.items;
    state.serverBinned = s.binned ?? [];
    state.acceptedSuggestions = s.acceptedSuggestions ?? [];
    state.model = s.model;
    state.serverKey = s.hasKey;
    state.calendars = s.calendars ?? [];
    state.user = s.user;
    localStorage.setItem(UID_KEY, s.user.id);
    // Before accounts the key was saved under one device-wide name: it goes to the owner, never to anyone else.
    const oldKey = localStorage.getItem(KEY_STORAGE);
    if (oldKey && s.owner) {
      if (!getKey()) localStorage.setItem(keyName(), oldKey);
      localStorage.removeItem(KEY_STORAGE);
    }
    applyServerPrefs(s.prefs);
    saveCache();
    fetchCalendar().catch(() => {});
  } catch (err) {
    if (err instanceof OfflineError) state.offline = true;
    throw err;
  } finally {
    state.today = localToday();
    // A review left open overnight is about yesterday: close it so it can't be applied to the new day (the new one opens below).
    if (reviewOpen() && rv?.day && rv.day !== state.today) closeReview();
    rebuild();
    reportSortedDumps();
    scheduleSortCheck();
    maintainDay();
    maybeOnboard();
    maybeMorningReview();
    refreshHints();
  }
}


const update = (id, patch) => {
  const item = state.items.find((i) => i.id === id);
  // A tick or skip of a recurring task names the occurrence it's for, so the same request arriving twice (after a lost
  // reply) can't also complete the next one.
  if (item?.repeat && (patch.done === true || patch.skip)) patch = { ...patch, onDue: item.due };
  return queue({ type: 'patch', itemId: id, body: patch });
};
// Deleting is reported in the pill with an Undo button, so there's no "are you sure?".
function remove(id) {
  const item = state.items.find((i) => i.id === id);
  // A dump that hasn't reached the server yet is cancelled outright, not sent as "create it, then delete it".
  if (outbox.some((o) => o.type === 'dump' && o.itemId === id)) {
    outbox = outbox.filter((o) => o.itemId !== id);
    saveOutbox();
    rebuild();
    return;
  }
  queue({ type: 'delete', itemId: id });
  if (!item) return;
  const original = JSON.parse(JSON.stringify(item));
  $('#sorted').innerHTML = `<span class="chip">Binned: ${esc(item.title)}</span>`;
  offerUndo(() => ({ items: [original], remove: [] }));
}

// ---------- undo ----------
// Every pill that reports something just done gets an Undo button for 10 seconds. Undo is a "restore" op:
// it puts back the earlier copies of items that changed or disappeared, and removes the ones that were added.

const UNDO_MS = 10000;
let undoTimer = null;

// The items as they are now, to compare against later. Temporary local-only copies are left out.
const snapshot = () => new Map(state.items.filter((i) => !i.id.startsWith('local-')).map((i) => [i.id, JSON.stringify(i)]));

// Everything that differs from a snapshot (worked out when Undo is pressed).
const revertTo = (before) => () => {
  const now = new Map(state.items.map((i) => [i.id, i]));
  return {
    items: [...before].filter(([id, json]) => JSON.stringify(now.get(id)) !== json).map(([, json]) => JSON.parse(json)),
    remove: [...now.keys()].filter((id) => !before.has(id) && !id.startsWith('local-')),
  };
};

// Ticking a task off: it's reported in the pill with an Undo button, in case it was an accident.
function tickOff(item) {
  const original = JSON.parse(JSON.stringify(item));
  const known = new Set(state.items.map((i) => i.id));
  const tick = update(item.id, { done: true });
  $('#sorted').innerHTML = `<span class="chip">✓ Done: ${esc(item.title)}</span>`;
  offerUndo(async () => {
    // Still waiting to be sent (offline)? Cancel it: the server never hears about the tick at all.
    const at = outbox.indexOf(tick);
    if (at >= 0 && !(at === 0 && flushing)) {
      outbox.splice(at, 1);
      saveOutbox();
      rebuild();
      return { items: [], remove: [], handled: true };
    }
    // A recurring task logs a done copy and moves on to its next date: bring it back and drop the copy
    // (wait for the tick to reach the server first, so the copy has its real id).
    if (item.repeat) await flush();
    const copy = state.items.find((i) => i.recurringOf === item.id && i.done && !known.has(i.id));
    return { items: [original], remove: copy ? [copy.id] : [] };
  });
}

// Adds an Undo button to the pill that's showing. getUndo() returns { items, remove }; afterUndo runs once it's done.
function offerUndo(getUndo, afterUndo) {
  clearTimeout(undoTimer);
  const b = document.createElement('button');
  b.className = 'chip undo';
  b.textContent = 'Undo';
  b.style.setProperty('--undo-ms', `${UNDO_MS}ms`);
  b.addEventListener('click', async () => {
    clearTimeout(undoTimer);
    const result = await getUndo();
    const { items, remove } = result;
    if (items.length || remove.length) queue({ type: 'restore', items, remove });
    $('#sorted').innerHTML = `<span class="chip">${items.length || remove.length || result.handled ? 'Undone' : 'Nothing to undo'}</span>`;
    afterUndo?.();
  });
  $('#sorted').append(b);
  // The pill and its Undo button go away together when the undo window ends (see the dismissal rule below).
  undoTimer = setTimeout(dismissPills, UNDO_MS);
}

// ---------- the message pills above the dump box dismiss themselves ----------
// A plain pill ("Saved to Inbox", "Cleared 3 tasks", an error...) goes after 5 seconds. A pill with an Undo button stays for
// the whole undo window (10 seconds) and goes with its button. Anything new in the area restarts the clock.
const PILL_MS = 5000;
let pillTimer = null;
function dismissPills() {
  const box = $('#sorted');
  clearTimeout(pillTimer);
  if (!box.children.length) return;
  box.classList.add('leaving');
  pillTimer = setTimeout(() => {
    box.innerHTML = '';
    box.classList.remove('leaving');
  }, 220);
}
new MutationObserver(() => {
  const box = $('#sorted');
  if (box.classList.contains('leaving') && box.children.length) box.classList.remove('leaving');
  clearTimeout(pillTimer);
  if (!box.children.length) return;
  pillTimer = setTimeout(dismissPills, box.querySelector('.undo') ? UNDO_MS : PILL_MS);
}).observe($('#sorted'), { childList: true });

// ---------- background sorting ----------

const SORT_TIMEOUT = 2 * 60 * 1000; // after this, a dump still marked "sorting" is treated as stuck
const isSorting = (item) => item.sorting && Date.now() - new Date(item.createdAt) < SORT_TIMEOUT;
const isUnsent = (item) => outbox.some((op) => op.type === 'dump' && op.itemId === item.id);

// Dumps sent this session, so we can say where they ended up once sorted.
const watchedDumps = new Set();
const watchDump = (id) => watchedDumps.add(id);

function reportSortedDumps() {
  const chips = [];
  const created = [];
  for (const id of watchedDumps) {
    const inbox = state.items.find((i) => i.id === id);
    if (inbox && inbox.bucket !== 'inbox') {
      watchedDumps.delete(id); // saved as it was typed (a note added inside a project): nothing was sorted, nothing failed
      continue;
    }
    // Only report a failure the server actually recorded (or one that's been stuck for minutes).
    if (inbox && (isSorting(inbox) || (!inbox.sortError && Date.now() - new Date(inbox.createdAt) < SORT_TIMEOUT))) continue;
    watchedDumps.delete(id);
    if (inbox) {
      chips.push(`<button class="chip warn" data-goto="inbox">Couldn't auto-sort${inbox.sortError ? ` (${esc(inbox.sortError)})` : ''}. Left in Inbox →</button>`);
    } else {
      const made = state.items.filter((i) => i.dumpId === id);
      for (const i of made) {
        created.push(i.id);
        chips.push(sortedChipHTML(i));
      }
      if (!made.length && shoppingList().length > shopAtDump) chips.push('<span class="chip">Added to your shopping list</span>');
    }
  }
  if (!chips.length) return;
  $('#sorted').innerHTML = chips.join('');
  if (!created.length) return;
  // Undo removes what the dump became and puts the text back in the box, ready to fix and resend.
  const texts = [...new Set(created.map((id) => state.items.find((i) => i.id === id)?.source).filter(Boolean))];
  offerUndo(
    () => ({ items: [], remove: created.filter((id) => state.items.some((i) => i.id === id)) }),
    () => {
      const input = $('#dump-input');
      input.value = [input.value.trim(), ...texts].filter(Boolean).join('\n');
      fitComposer();
      input.focus();
    },
  );
}

// Where a sorted item went, as a button: click to send it somewhere else (while the Undo button is showing).
const DESTS = ['ram', 'task', 'note'];
const DEST_LABEL = { ram: 'Today', task: 'Backlog', note: 'Note', shopping: 'Shopping', project: 'Project', goal: 'Goal', inbox: 'Inbox' };
const destOf = (i) => (i.bucket === 'task' && i.pinned ? 'ram' : i.bucket);
const DEST_PATCH = {
  ram: () => ({ bucket: 'task', pinned: state.today }),
  task: () => ({ bucket: 'task', pinned: null }),
  note: () => ({ bucket: 'note' }),
};
function destButtonHTML(i) {
  const key = destOf(i);
  return `<button class="dest" data-cycle="${i.id}" style="--kc:${KIND[key].color}" title="Wrong list? Click to move it">${KIND[key].icon}${DEST_LABEL[key]}</button>`;
}
const sortedChipHTML = (i) =>
  `<span class="chip" data-chip="${i.id}">${esc(i.title)} → ${destButtonHTML(i)}${i.repeat ? ` <span class="repeat-note">↻ ${esc(describeRepeat(i.repeat))}</span>` : ''}</span>`;

$('#sorted').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cycle]');
  if (!b || b.disabled) return;
  const item = state.items.find((i) => i.id === b.dataset.cycle);
  if (!item) return;
  const next = DESTS[(DESTS.indexOf(destOf(item)) + 1) % DESTS.length];
  update(item.id, DEST_PATCH[next]());
  const moved = state.items.find((i) => i.id === item.id);
  if (moved) b.outerHTML = destButtonHTML(moved);
});

let sortTimer = null;
function scheduleSortCheck() {
  if (sortTimer || !state.items.some((i) => isSorting(i) && !isUnsent(i))) return;
  sortTimer = setTimeout(() => {
    sortTimer = null;
    load().catch(() => {});
  }, 1500);
}

// ---------- API key (kept in this browser's localStorage) ----------

function renderStatus() {
  const key = getKey();
  const waiting = outbox.length ? ` · ${outbox.length} change${outbox.length === 1 ? '' : 's'} waiting to sync` : '';
  const status = $('#status');
  status.classList.toggle('warn', !state.offline && !key && !state.serverKey);
  if (state.offline) status.textContent = `offline${waiting}`;
  else if (waiting) status.textContent = `syncing${waiting}`;
  else if (!key && !state.serverKey) status.textContent = 'no API key: dumps stay in Inbox · add one in Settings';
  else status.textContent = '';
  $('#version').innerHTML = `v${esc(APP_VERSION)} <span class="beta">beta</span>`;
  $('#about').textContent = `${state.user ? `${state.user.email} · ` : ''}director v${APP_VERSION} beta`;
  $('#sorting').hidden = !state.items.some((i) => isSorting(i) && !isUnsent(i));
  $('#key-state').textContent = key ? '(saved)' : state.serverKey ? '(server key in use)' : '';
  $('#cal-list').innerHTML = state.calendars
    .map((c, n) => `<li style="--cc:${calColor(n)}"><span>${esc(c.name)}</span><button type="button" class="mini danger" data-remove-cal="${c.id}">Remove</button></li>`)
    .join('');
  $('#cal-list').hidden = !state.calendars.length;
}

// ---------- Settings: its own page with sub-menus ----------
// The address says where you are (#settings, #settings/priorities...), so the browser/phone Back button steps out one
// level. On phones the menu and each section are separate screens; on wide screens the menu sits beside the section.

const SETTINGS_PANES = { priorities: 'Priorities', about: 'About you', calendars: 'Calendars', suggest: 'Task suggestions', themes: 'Themes', guide: 'Setup and tutorial', planning: 'Day planning', key: 'API key', account: 'Account and data', changelog: 'What\'s new' };
let settingsDepth = 0; // history entries pushed since Settings opened

function routeSettings() {
  const m = /^#settings(?:\/(\w+))?$/.exec(location.hash);
  const open = Boolean(m);
  const pane = open ? (SETTINGS_PANES[m[1]] ? m[1] : wide.matches ? 'priorities' : '') : '';
  settingsDepth = open ? history.state?.d ?? 0 : 0;
  $('#settings').hidden = !open;
  document.body.classList.toggle('settings-open', open);
  $('#settings-btn').setAttribute('aria-expanded', String(open));
  if (!open) return;
  $('#settings').dataset.pane = pane;
  for (const el of document.querySelectorAll('.spane')) el.hidden = el.dataset.pane !== pane;
  for (const b of document.querySelectorAll('#settings-menu [data-pane]')) b.classList.toggle('active', b.dataset.pane === pane);
  $('#settings-title').textContent = SETTINGS_PANES[pane] ?? 'Settings';
  $('#settings-back').hidden = !pane || wide.matches;
  if (pane === 'key') $('#key-input').value = getKey();
  if (pane === 'priorities') renderPriorityEditor();
  if (pane === 'about') renderAbout();
  if (pane === 'suggest') $('#suggest-fields').innerHTML = profileFieldsHTML('suggest');
  if (pane === 'planning') $('#plan-profile-fields').innerHTML = profileFieldsHTML('planning');
  if (pane === 'changelog') showChangelog();
  renderSettingsMenu();
  window.scrollTo(0, 0);
}

function openSettings(pane = '') {
  const hash = pane ? `#settings/${pane}` : '#settings';
  if (location.hash === hash) return routeSettings();
  const inside = /^#settings/.test(location.hash);
  // Switching sections on a wide screen replaces the entry instead of piling up history.
  if (inside && wide.matches) history.replaceState({ settings: true, d: settingsDepth }, '', hash);
  else history.pushState({ settings: true, d: settingsDepth + 1 }, '', hash);
  routeSettings();
}

// One level up: from a section to the menu (phones), otherwise out of Settings.
function settingsBack() {
  if (/^#settings\/\w+/.test(location.hash) && !wide.matches) {
    if (settingsDepth > 1) history.back();
    else {
      history.replaceState({ settings: true, d: 1 }, '', '#settings');
      routeSettings();
    }
  } else closeSettings();
}

function closeSettings() {
  if (settingsDepth > 0) history.go(-settingsDepth);
  else {
    history.replaceState(null, '', location.pathname + location.search);
    routeSettings();
  }
}

// ---------- what's new ----------
// The list lives in changelog.js. A dot on the gear (and on the menu entry) shows until the newest entry has been opened.
const SEEN_KEY = 'braindump.seenChangelog';
const hasNews = () => localStorage.getItem(SEEN_KEY) !== CHANGELOG[0].version;

const CHANGELOG_SHOWN = 5; // newest releases shown at first; the rest sit behind "Show older updates"
function showChangelog() {
  $('#changelog').innerHTML =
    CHANGELOG.map(
      (e, n) => `<section class="cl${n === 0 && hasNews() ? ' fresh' : ''}"${n >= CHANGELOG_SHOWN ? ' data-older hidden' : ''}>
      <h3>v${esc(e.version)}${e.date ? ` <span class="muted">${esc(e.date)}</span>` : ''}</h3>
      <ul>${e.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul></section>`,
    ).join('') + (CHANGELOG.length > CHANGELOG_SHOWN ? '<button type="button" class="mini" id="cl-more">Show older updates</button>' : '');
  localStorage.setItem(SEEN_KEY, CHANGELOG[0].version);
}
$('#changelog').addEventListener('click', (e) => {
  if (!e.target.closest('#cl-more')) return;
  for (const el of document.querySelectorAll('#changelog [data-older]')) el.hidden = false;
  e.target.closest('#cl-more').remove();
});

function renderSettingsMenu() {
  $('#settings-btn').classList.toggle('has-news', hasNews());
  $('#cl-dot').hidden = !hasNews();
  const n = priorities().length;
  const key = getKey();
  const text = {
    priorities: n ? `${n} priorit${n === 1 ? 'y' : 'ies'}: ${priorities().map((p) => p.name).join(', ')}` : 'None yet',
    about: (() => {
      const p = profile();
      const mine = PROFILE_FIELDS.filter((f) => !f.pane);
      const filled = mine.filter((f) => p[f.key]).length;
      return filled ? `${filled} of ${mine.length} filled in` : 'Tell director about yourself';
    })(),
    calendars: state.calendars.length ? `${state.calendars.length} connected` : 'None connected',
    suggest: profile().suggest ? 'On: from your calendar events' : 'Off: add instructions to turn on',
    themes: THEME_LABEL[theme()],
    guide: localStorage.getItem(PREF_KEYS.onboarded) ? 'Replay the setup or the tutorial' : 'Setup not finished yet',
    planning: typeof planEnd === 'function' ? `${profile().wake ? `Wake ${profile().wake} · ` : ''}Until ${String(Math.floor(planEnd() / 60)).padStart(2, '0')}:${String(planEnd() % 60).padStart(2, '0')} · ${planBuffer()} min gap` : '',
    key: key ? 'Saved on this device' : state.serverKey ? 'Using the server key' : 'Not set',
    account: state.user?.email ?? '',
    changelog: `v${CHANGELOG[0].version}: ${CHANGELOG[0].changes[0].slice(0, 60)}…`,
  };
  for (const [pane, t] of Object.entries(text)) $(`#sm-${pane}`).textContent = t;
}

$('#settings-btn').addEventListener('click', () => ($('#settings').hidden ? openSettings() : closeSettings()));
$('#settings-back').addEventListener('click', settingsBack);
$('#settings-close').addEventListener('click', closeSettings);
$('#settings-menu').addEventListener('click', (e) => {
  const pane = e.target.closest('[data-pane]')?.dataset.pane;
  if (pane) openSettings(pane);
});
addEventListener('popstate', routeSettings);
wide.addEventListener('change', routeSettings);
$('#status').addEventListener('click', () => {
  if ($('#status').classList.contains('warn')) openSettings('key');
});

$('#key-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const key = $('#key-input').value.trim();
  if (keyName()) key ? localStorage.setItem(keyName(), key) : localStorage.removeItem(keyName());
  renderStatus();
  renderSettingsMenu();
  $('#sorted').innerHTML = `<span class="chip">${key ? 'API key saved on this device' : 'API key removed'}</span>`;
  settingsBack();
});

$('#cal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter;
  btn.disabled = true;
  try {
    const { calendars } = await api('/api/settings/calendars', { method: 'POST', body: { url: $('#cal-input').value } });
    $('#cal-input').value = '';
    state.calendars = calendars;
    state.ramView = 'calendar';
    localStorage.setItem(RAM_VIEW_KEY, 'calendar');
    syncPrefs();
    saveCache();
    closeSettings();
    await fetchCalendar(true);
    $('#sorted').innerHTML = `<span class="chip">Connected “${esc(calendars.at(-1).name)}”</span>`;
  } catch (err) {
    $('#sorted').innerHTML = `<span class="chip warn">${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
    renderStatus();
  }
});

$('#cal-list').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-remove-cal]')?.dataset.removeCal;
  if (!id) return;
  const name = state.calendars.find((c) => c.id === id)?.name;
  if (!confirm(`Stop showing “${name}” in director? (Your Google Calendar isn't changed.)`)) return;
  try {
    ({ calendars: state.calendars } = await api(`/api/settings/calendars/${id}`, { method: 'DELETE' }));
    delete calendarCache[id];
    saveCalendarCache();
    saveCache();
    renderStatus();
    render();
  } catch (err) {
    $('#sorted').innerHTML = `<span class="chip warn">${esc(err.message)}</span>`;
  }
});

$('#key-clear').addEventListener('click', () => {
  if (keyName()) localStorage.removeItem(keyName());
  $('#key-input').value = '';
  renderStatus();
  renderSettingsMenu();
});

// ---------- about you ----------
// What the user tells Settings about themselves. It goes to director with every sort and with the daily review, so it can
// plan for this person rather than anyone. Synced with the account like the other preferences.
const PROFILE_FIELDS = [
  { key: 'wake', pane: 'planning', label: 'Wake-up time', type: 'time', hint: 'The daily review appears the first time you open director after this.' },
  { key: 'about', label: 'About you', rows: 3, max: 600, ph: 'e.g. Final-year student, part-time job, living with housemates', hint: 'Who you are and what your days are for.' },
  { key: 'current', label: 'What matters most right now', rows: 3, max: 600, ph: 'e.g. Exams in 3 weeks, a job application due Friday', hint: 'The next few weeks: deadlines, pushes, worries.' },
  { key: 'focus', label: 'Best focus time', type: 'select', options: [['', 'Not sure'], ['morning', 'Morning'], ['afternoon', 'Afternoon'], ['evening', 'Evening'], ['varies', 'It varies']], hint: 'When you do your hardest thinking.' },
  { key: 'style', label: 'How you like to work', rows: 2, max: 400, ph: 'e.g. Hard thing first, 45-minute blocks, a break between', hint: 'Anything about pace, order or breaks.' },
  { key: 'suggest', pane: 'suggest', label: 'Instructions for task suggestions', rows: 6, max: 900, ph: 'e.g. Do pre-reading the day before each lecture (about 45 min)\nBefore an exam, add a revision task each day for the 3 days before\nBefore a dentist or doctor appointment, remind me to bring my card', hint: 'Tell director which tasks to suggest from your calendar events and when. It reads the next week of events and offers them as cards in Today.' },
  { key: 'rules', pane: 'planning', label: 'Rules for planning', rows: 4, max: 900, ph: 'e.g. Nothing after 9pm, keep Sundays light, gym Tue/Thu 6pm, do pre-reading the day before each lecture', hint: 'Limits, habits and fixed commitments (even ones not in your calendar) director should respect.' },
];

function profile() {
  try {
    const { commitments, ...p } = JSON.parse(localStorage.getItem(PREF_KEYS.profile)) || {};
    // The old "Fixed commitments" field now lives in the planning rules.
    if (commitments) p.rules = [p.rules, commitments].filter(Boolean).join('\n');
    return p;
  } catch {
    return {};
  }
}
function setProfile(key, value) {
  localStorage.setItem(PREF_KEYS.profile, JSON.stringify({ ...profile(), [key]: value }));
  syncPrefs();
  renderSettingsMenu();
}
const wakeMinutes = () => (/^\d\d:\d\d$/.test(profile().wake || '') ? toMinutes(profile().wake) : null);

// pane: 'about' or 'planning' = only the fields that live on that Settings page (wake-up time and the planning rules are in
// Day planning); no argument = all of them (the review's first-time step).
function profileFieldsHTML(pane) {
  const p = profile();
  return PROFILE_FIELDS.filter((f) => !pane || (Array.isArray(pane) ? pane.includes(f.key) : (f.pane || 'about') === pane)).map((f) => {
    const id = `prof-${f.key}`;
    const value = p[f.key] || '';
    const control =
      f.type === 'time' ? `<input type="time" id="${id}" data-prof="${f.key}" value="${esc(value)}" />`
      : f.type === 'select' ? `<select id="${id}" data-prof="${f.key}">${f.options.map(([v, l]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${l}</option>`).join('')}</select>`
      : `<textarea id="${id}" data-prof="${f.key}" rows="${f.rows}" maxlength="${f.max}" placeholder="${esc(f.ph)}">${esc(value)}</textarea>`;
    return `<div class="pf"><label for="${id}">${f.label}</label>${control}<span class="muted">${f.hint}</span></div>`;
  }).join('');
}

document.addEventListener('change', (e) => {
  const key = e.target.dataset?.prof;
  if (key) {
    setProfile(key, e.target.value.trim());
    if (key === 'suggest') refreshIdeas().catch(() => {});
  }
});
const autoReviewOn = () => localStorage.getItem(PREF_KEYS.autoReview) !== '0';
$('#auto-review').addEventListener('change', (e) => {
  localStorage.setItem(PREF_KEYS.autoReview, e.target.checked ? '1' : '0');
  syncPrefs();
});
$('#review-now').addEventListener('click', () => {
  closeSettings();
  openReview();
});
function renderAbout() {
  $('#profile-fields').innerHTML = profileFieldsHTML('about');
  $('#auto-review').checked = autoReviewOn();
}

// ---------- setup and tutorial ----------
// New accounts get a short setup (API key, a little about you, priorities, calendar) and then a tour of the app. Both are
// also in Settings -> Setup and tutorial, any time. The prefs `onboarded` and `tutorial` hold the date each was finished.

const SETUP_SHOWN = 'braindump.setupShown'; // set once the setup has opened by itself on this device, so it never nags
let gd = null; // the setup: { kind: 'setup', step }
const guideOpen = () => !$('#guide').hidden;
const TILE = (color, d) => `<span class="gd-ico" style="--mc:${color}">${svg(d)}</span>`;

const GD_ICONS = {
  welcome: svg('<path d="M8 13V3.5M3.8 7.6L8 3.4l4.2 4.2"/>'),
  key: svg('<circle cx="5.5" cy="10.5" r="2.5"/><path d="M7.4 8.6L13.5 2.5M11 5l1.8 1.8M9.5 6.5l1.2 1.2"/>'),
  about: svg('<circle cx="8" cy="5.5" r="2.5"/><path d="M3 14c.5-2.6 2.4-4 5-4s4.5 1.4 5 4"/>'),
  priorities: svg('<path d="M6 4h8M6 8h8M6 12h8M2 4h.01M2 8h.01M2 12h.01"/>'),
  calendar: svg('<rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3"/>'),
  sun: svg('<circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/>'),
  pencil: svg('<path d="M2.5 13.5l.7-3L11 2.7l2.3 2.3-7.8 7.8z"/>'),
  check: svg('<path d="M3.2 8.6l3.2 3.1 6.4-7"/>'),
  stack: svg('<path d="M2 4h12M2 8h12M2 12h7"/>'),
  card: svg('<rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5 6h6M5 9h4"/>'),
  clock: svg('<circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.4"/>'),
  sliders: svg('<path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7"/><circle cx="10.5" cy="4.5" r="1.5"/><circle cx="5.5" cy="11.5" r="1.5"/>'),
};
const gdIco = (color, key) => `<span class="gd-ico" style="--mc:${color}">${GD_ICONS[key]}</span>`;

// The tour: a spotlight over the real app. Each step can switch to a tab first (`tab`), points at a live element (`target`,
// a function so it is looked up when the step is shown) and explains it in a callout. Without a target it sits in the middle.
const tourTab = (key) => {
  if (key === 'ram' && wide.matches) return; // on wide screens Today is always on screen
  state.tab = key;
  render();
};
const TOUR = [
  { ico: 'welcome', color: 'var(--accent)', title: 'Welcome to director', body: 'A quick look around the real thing. Use Next, or the arrow keys. You can leave any time and replay this from Settings.' },
  { ico: 'welcome', color: 'var(--accent)', title: 'Dump anything', body: 'This is the heart of it. Type whatever is on your mind and press Enter. director splits it into tasks, notes, projects and goals, guesses priority and length, and picks out dates and repeats.', tip: 'Try: "email Sam tomorrow p1, buy milk, flashcards every day 15m".', target: () => $('#dump') },
  { ico: 'stack', color: 'var(--violet)', title: 'Your lists', body: 'Each tab is a list. The Inbox holds dumps that are still being sorted, the Backlog is everything without a date, Projects holds bigger efforts, Notes is a board of cards, and History keeps what you finished.', target: () => $('#tabs') },
  { ico: 'sun', color: 'var(--amber)', title: 'Today', body: 'Your plan for the day. Tasks with a time or a long length are laid out on a calendar around your events; short ones sit in their own list.', tab: 'ram', target: () => $('#ram .panel-head') },
  { ico: 'clock', color: 'var(--rose)', title: 'The daily review', body: 'Each day, tell director how you feel (great, low energy or survival) and it helps you decide what goes in today. The button is red with a cross until you have applied the day\'s plan, then blue with a tick.', tab: 'ram', target: () => $('#review-btn') },
  { ico: 'calendar', color: 'var(--emerald)', title: 'List or calendar', body: 'Switch Today between a plain list and a calendar. Connect your own calendar in Settings and your events appear here; drag a block to fix its time.', tab: 'ram', target: () => $('#ram-view') },
  { ico: 'sun', color: 'var(--amber)', title: 'The Backlog', body: 'Everything that is not planned for a day. Press → Today on a task to move it into today, or ↩ later to send it back. Dated and repeating tasks wait in Upcoming until their day.', tab: 'task', target: () => $('#storage') },
  { ico: 'pencil', color: 'var(--sky)', title: 'Change a task by renaming it', body: 'Click a task\'s name and type. Add changes right in the name and director applies them: priority, date, length, repeats, the project it belongs to. Tick the box to finish it, and drag the dotted grip to reorder.', tip: 'Try "p1 tmrw 45m", "every thu", "for Website" or "/uni".', tab: 'task', target: () => $('#storage .item .title') || $('#storage') },
  { ico: 'stack', color: 'var(--violet)', title: 'Projects and goals', body: 'Bigger things become projects or goals with their own sub-tasks, notes and progress. Open one and press Suggest steps to get the next few actions proposed.', tab: 'project', target: () => $('#storage') },
  { ico: 'card', color: 'var(--amber)', title: 'Notes and the shopping list', body: 'Notes are cards on a board. Open one to edit it, colour it, or turn it into a tick list. The shopping list is always at the top, and things you dump to buy go straight onto it.', tab: 'note', target: () => $('#storage') },
  { ico: 'check', color: 'var(--emerald)', title: 'History and the bin', body: 'Finished tasks live here. Deleted ones wait here too, marked "binned", for 30 days, so you can restore them. Almost everything you do also shows an Undo for a few seconds.', tab: 'done', target: () => $('#storage') },
  { ico: 'sliders', color: 'var(--accent)', title: 'Make it yours', body: 'Settings holds your life priorities, a bit about you, day planning, calendars, themes (light and high contrast too) and your API key. Setup and tutorial is there too, whenever you want this again.', target: () => $('#settings-btn') },
];


// The setup: what each step shows. `key` is skipped when the server already provides an API key.
function setupSteps() {
  return [
    { id: 'welcome', ico: 'welcome', color: 'var(--accent)', title: 'Welcome to director', next: 'Set up' },
    ...(state.serverKey ? [] : [{ id: 'key', ico: 'key', color: 'var(--amber)', title: 'Add your key' }]),
    { id: 'about', ico: 'about', color: 'var(--sky)', title: 'A little about you' },
    { id: 'priorities', ico: 'priorities', color: 'var(--violet)', title: 'What matters to you' },
    { id: 'calendar', ico: 'calendar', color: 'var(--emerald)', title: 'Your calendar' },
    { id: 'done', ico: 'check', color: 'var(--emerald)', title: 'You are all set' },
  ];
}

function setupBody(id) {
  if (id === 'welcome') {
    return `<p>director is one box for everything on your mind. You dump it in, director sorts it, and each day it helps you decide what to actually do.</p>
      <p class="muted">This takes about a minute. Everything is optional and you can change it later in Settings.</p>`;
  }
  if (id === 'key') {
    return `<p>director does the sorting and planning. It needs a free API key from <b>aistudio.google.com/apikey</b>. The key stays in this browser only.</p>
      <input id="gd-key" type="password" autocomplete="off" placeholder="Paste your API key" value="${esc(getKey())}" />
      <p class="muted">You can skip this and add it later in Settings, but nothing will be sorted until then.</p>`;
  }
  if (id === 'about') {
    return `<p class="muted">The more director knows, the better it plans. Only used to plan for you.</p><div id="gd-fields" class="gd-fields">${profileFieldsHTML(['wake', 'about', 'current'])}</div>`;
  }
  if (id === 'priorities') {
    return `<p>Your priorities are the areas of life you want your time to go to. director uses them to rank tasks and to notice what is being neglected. Here are the starting ones:</p>
      <div class="gd-chips">${priorities().map((x) => `<span class="badge area" style="--ac:${priorityColor(x)}">${esc(x.name)}</span>`).join('') || '<span class="muted">None yet</span>'}</div>
      <p class="muted">Rename, reorder or replace them any time in Settings → Priorities.</p>`;
  }
  if (id === 'calendar') {
    return `<p>Connect a calendar so Today can plan around your events. In Google Calendar, copy the <b>secret address in iCal format</b> from your calendar's settings.</p>
      <input id="gd-cal" type="url" placeholder="Paste the iCal link (optional)" />
      <button type="button" class="mini" data-gd="add-cal">Connect calendar</button><span id="gd-cal-msg" class="muted"></span>
      <p class="muted">${state.calendars.length ? `${state.calendars.length} connected.` : 'Skip this if you would rather not.'}</p>`;
  }
  return `<p>That is the setup done. Want a quick tour of how everything works?</p>`;
}

function renderGuide() {
  const panel = $('#gd-panel');
  const bar = (label) => `<div class="gd-bar"><span class="gd-kind">${label}</span><button type="button" class="icon-btn" data-gd="close" aria-label="Close">✕</button></div>`;
  const steps = setupSteps();
  const st = steps[gd.step];
  const last = gd.step === steps.length - 1;
  panel.innerHTML = `${bar('Setup')}
    <div class="gd-body">${gdIco(st.color, st.ico)}<h2>${esc(st.title)}</h2>${setupBody(st.id)}</div>
    <div class="gd-dots">${steps.map((_, i) => `<i class="${i === gd.step ? 'on' : ''}"></i>`).join('')}</div>
    <div class="gd-nav">
      ${gd.step > 0 && !last ? '<button type="button" data-gd="back">Back</button>' : '<span></span>'}
      ${last
        ? '<span class="gd-pair"><button type="button" data-gd="finish-setup">Start using director</button><button type="button" class="gd-primary" data-gd="tour">Show me around</button></span>'
        : `<span class="gd-pair">${st.id === 'welcome' ? '' : '<button type="button" data-gd="next">Skip</button>'}<button type="button" class="gd-primary" data-gd="${st.id === 'key' || st.id === 'about' ? 'next-save' : 'next'}">${st.next || 'Next'}</button></span>`}
    </div>`;
}

function openGuide(kind) {
  gd = { kind, step: 0 };
  $('#guide').hidden = false;
  document.body.classList.add('guide-open');
  renderGuide();
}
function closeGuide() {
  document.activeElement?.blur?.(); // saves a box that is still being typed in
  gd = null;
  $('#guide').hidden = true;
  document.body.classList.remove('guide-open');
  renderSettingsMenu();
}
function markGuideDone(pref) {
  localStorage.setItem(PREF_KEYS[pref], state.today || localToday());
  syncPrefs();
}

$('#guide').addEventListener('click', async (e) => {
  if (e.target === $('#guide')) return;
  const act = e.target.closest('[data-gd]')?.dataset.gd;
  if (!act || !gd) return;
  if (act === 'close') return closeGuide();
  if (act === 'back') {
    gd.step = Math.max(0, gd.step - 1);
    return renderGuide();
  }
  if (act === 'next-save' || act === 'next') {
    const key = $('#gd-key')?.value.trim();
    if (act === 'next-save' && key !== undefined && keyName()) {
      key ? localStorage.setItem(keyName(), key) : localStorage.removeItem(keyName());
      renderStatus();
    }
    document.activeElement?.blur?.(); // saves the answers typed so far
    const max = setupSteps().length - 1;
    gd.step = Math.min(max, gd.step + 1);
    return renderGuide();
  }
  if (act === 'add-cal') {
    const url = $('#gd-cal').value.trim();
    if (!url) return;
    const msg = $('#gd-cal-msg');
    msg.textContent = ' Connecting…';
    try {
      const { calendars } = await api('/api/settings/calendars', { method: 'POST', body: { url } });
      state.calendars = calendars;
      saveCache();
      msg.textContent = ` Connected “${calendars.at(-1).name}”`;
      $('#gd-cal').value = '';
      fetchCalendar(true).catch(() => {});
    } catch (err) {
      msg.textContent = ` ${err.message}`;
    }
    return;
  }
  if (act === 'finish-setup') {
    markGuideDone('onboarded');
    return closeGuide();
  }
  if (act === 'tour') {
    markGuideDone('onboarded');
    closeGuide();
    return startTour();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && guideOpen()) closeGuide();
});

// Settings -> Setup and tutorial
$('#guide-setup-btn').addEventListener('click', () => {
  closeSettings();
  openGuide('setup');
});
$('#guide-tour-btn').addEventListener('click', () => {
  closeSettings();
  startTour();
});

// ---- the live tour engine ----
let tour = null; // { step }
const tourOpen = () => !$('#tour').hidden;

function startTour() {
  tour = { step: 0, wasTab: state.tab };
  $('#tour').hidden = false;
  document.body.classList.add('tour-open');
  showTourStep();
}
function endTour(finished) {
  if (!tour) return;
  if (finished) markGuideDone('tutorial');
  const back = tour.wasTab;
  tour = null;
  $('#tour').hidden = true;
  document.body.classList.remove('tour-open');
  state.tab = back;
  render();
  renderSettingsMenu();
}
function showTourStep() {
  const st = TOUR[tour.step];
  if (st.tab) tourTab(st.tab);
  // Let the page redraw for the new tab, then find the target and place the callout beside it.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!tour) return;
    renderTourCard();
    TOUR[tour.step].target?.()?.scrollIntoView({ block: 'nearest' });
    placeTour();
  }));
}

function renderTourCard() {
  const n = TOUR.length;
  const st = TOUR[tour.step];
  $('#tour-card').innerHTML = `<div class="tour-head">${gdIco(st.color, st.ico)}<span class="tour-count">${tour.step + 1} of ${n}</span><button type="button" class="icon-btn" data-tour="close" aria-label="Close tour">✕</button></div>
    <h3>${esc(st.title)}</h3><p>${esc(st.body)}</p>${st.tip ? `<p class="gd-tip">${esc(st.tip)}</p>` : ''}
    <div class="gd-nav"><button type="button" data-tour="back" ${tour.step === 0 ? 'hidden' : ''}>Back</button>
      <button type="button" class="gd-primary" data-tour="${tour.step === n - 1 ? 'done' : 'next'}">${tour.step === n - 1 ? 'Done' : 'Next'}</button></div>`;
}

// Positions the spotlight and the callout (the callout's content is drawn once per step by renderTourCard).
function placeTour() {
  if (!tour) return;
  const el = TOUR[tour.step].target?.();
  const spot = $('#tour-spot');
  const card = $('#tour-card');
  const vw = innerWidth;
  const vh = innerHeight;
  const cw = Math.min(360, vw - 24);
  card.style.width = `${cw}px`;
  const ch = card.offsetHeight;
  const hasTarget = el && el.getBoundingClientRect().width > 0;
  if (!hasTarget) {
    spot.hidden = true;
    Object.assign(card.style, { left: `${(vw - cw) / 2}px`, top: `${Math.max(12, (vh - ch) / 2)}px` });
    return;
  }
  const r = el.getBoundingClientRect();
  const pad = 6;
  // A very tall target (a whole list) is outlined only down to the bottom of the screen.
  const top = Math.max(4, r.top - pad);
  const height = Math.min(r.bottom + pad, vh - 4) - top;
  Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${top}px`, width: `${r.width + pad * 2}px`, height: `${height}px` });
  spot.hidden = false;
  // Below the target if it fits, else above; if neither (a tall target), tucked into the lower part of the screen.
  let y;
  if (top + height + 14 + ch <= vh - 8) y = top + height + 14;
  else if (top - 14 - ch >= 8) y = top - 14 - ch;
  else y = vh - ch - 12;
  const x = Math.min(Math.max(12, r.left), vw - cw - 12);
  Object.assign(card.style, { left: `${x}px`, top: `${y}px` });
}

$('#tour').addEventListener('click', (e) => {
  const act = e.target.closest('[data-tour]')?.dataset.tour;
  if (!act || !tour) return;
  if (act === 'close') return endTour(false);
  if (act === 'done') return endTour(true);
  tour.step = Math.max(0, Math.min(TOUR.length - 1, tour.step + (act === 'next' ? 1 : -1)));
  showTourStep();
});
document.addEventListener('keydown', (e) => {
  if (!tourOpen()) return;
  if (e.key === 'Escape') endTour(false);
  else if (e.key === 'ArrowRight' && tour.step < TOUR.length - 1) { tour.step++; showTourStep(); }
  else if (e.key === 'ArrowLeft' && tour.step > 0) { tour.step--; showTourStep(); }
});
addEventListener('resize', () => tourOpen() && placeTour());
addEventListener('scroll', () => tourOpen() && placeTour(), { passive: true });

// New accounts (nothing saved yet, setup never finished) see the setup the first time on a device, then the tour.
function maybeOnboard() {
  if (guideOpen() || tourOpen() || reviewOpen() || !$('#settings').hidden || !state.user) return;
  if (localStorage.getItem(PREF_KEYS.onboarded) || localStorage.getItem(SETUP_SHOWN) === state.user.id) return;
  if (state.serverItems.length) return; // an existing account: nothing to set up
  localStorage.setItem(SETUP_SHOWN, state.user.id);
  openGuide('setup');
}

// ---------- daily review ----------
// director looks at the whole picture (calendar and free time, ranked priorities and what's been neglected, overdue and
// slipping tasks, what's coming up, what you told it about yourself) and proposes the day: a headline, what to start with,
// a time-slotted plan, decisions on overdue tasks, what to let go of, and heads-ups. Nothing changes until you press Apply,
// and you can untick anything first. It opens by itself the first time you open the app each day after you wake up, and
// any time from ☀ Review.

const REVIEW_LATEST = 16 * 60; // no automatic daily review after this
let rv = null; // the open review: { phase, data, off, decide, energy, note, ... }
let rvTimer = null;
const reviewOpen = () => !$('#review').hidden;

// A day's review is complete once its plan has been applied. Until then the Review button stays red.
const reviewIsDone = () => localStorage.getItem(PREF_KEYS.reviewDone) === state.today;
function markReviewed() {
  if (!reviewIsDone()) {
    localStorage.setItem(PREF_KEYS.reviewDone, state.today);
    syncPrefs();
    renderReviewButton();
  }
}
function renderReviewButton() {
  const b = $('#review-btn');
  if (!b || !state.today) return;
  const done = reviewIsDone();
  b.classList.toggle('pending', !done);
  // A light tick when today's review is done, a light cross when it isn't.
  b.innerHTML = `${svg(done ? '<path d="M3.2 8.6l3.2 3.1 6.4-7"/>' : '<path d="M4 4l8 8M12 4l-8 8"/>')}Review`;
  b.title = done ? "Today's review is done. Open it again any time." : "Today's daily review isn't done yet";
}

// Once, for someone who hasn't told director anything about themselves yet.
const needsProfileStep = () => !profile().wake && !profile().about && localStorage.getItem('braindump.profileAsked') !== '1';

function openReview() {
  if (reviewOpen()) return;
  rv = { phase: 'loading', data: null, off: new Set(), decide: new Map(), energy: null, note: '', error: '', mood: 'great', day: state.today };
  $('#review').hidden = false;
  document.body.classList.add('review-open');
  if (!getKey() && !state.serverKey) rv.phase = 'nokey';
  else if (needsProfileStep()) rv.phase = 'profile';
  else rv.phase = 'mood';
  renderReview();
}

function closeReview() {
  clearInterval(rvTimer);
  $('#review').hidden = true;
  document.body.classList.remove('review-open');
  rv = null;
}

// Calendar facts for director: today's events, and the free gaps once fixed-time tasks and events are out of the way.
function reviewPayload() {
  const fixed = ramItems().filter((t) => isBlocked(t) && (t.time || (t.slot?.date === state.today && !t.slot.auto)));
  const { gaps } = planDay(fixed, todaysEvents());
  const events = todaysEvents().filter((e) => !e.allDay).map((e) => ({ title: e.title, start: e.start, end: e.end, free: Boolean(e.free) }));
  return { energy: rv.energy, note: rv.note, events, gaps, now: nowMinutes(), end: planEnd(), mood: rv.mood };
}

async function runReview() {
  rv.phase = 'loading';
  renderReview();
  try {
    await flush(); // so director sees what's on screen
    if (state.offline) throw new Error("You're offline: the review needs a connection");
    const data = await api('/api/morning-review', { method: 'POST', headers: keyHeader(), body: reviewPayload() });
    if (!rv) return; // closed while thinking
    const pinnedNow = ramItems().filter((t) => !t.done).map((t) => t.id);
    const removeIds = data.remove.map((p) => p.id);
    Object.assign(rv, {
      data, off: new Set(), decide: new Map(data.decisions.map((d) => [d.id, d.action])), phase: 'result', step: data.light ? 2 : 1,
      // Today's order: the plan first, then whatever else is already in today. base = everything that starts in today.
      order: [...data.plan.map((p) => p.id), ...pinnedNow.filter((id) => !removeIds.includes(id) && !data.plan.some((p) => p.id === id))],
      base: [...new Set([...removeIds, ...pinnedNow])], dest: new Map(), chosen: new Set(), editing: null, more: false, ticked: new Set(),
      // The Backlog step's lists are fixed when the review loads, so a task you tick off stays in its place.
      lists: (() => {
        const suggested = data.plan.filter((p) => stillOpen(p.id) && !rvItem(p.id)?.pinned).map((p) => p.id);
        return { suggested, others: bucketItems('task').filter((i) => !suggested.includes(i.id)).map((i) => i.id) };
      })(),
    });
  } catch (err) {
    if (!rv) return;
    Object.assign(rv, { phase: 'error', error: err.message });
  }
  renderReview();
}

const stillOpen = (id) => state.items.find((i) => i.id === id && !i.done);
const rvTime = (p) => (p.start >= 0 ? clock(p.start) : p.blocked ? 'any time' : 'quick');

// ---- review rows: the task list's rows, with a tick box (done already), a name you can rename, the length on the right and
// buttons that move the task between Today and the Backlog. Where a task ends up is rv.dest (id -> 'today' | 'backlog').
const rvItem = (id) => state.items.find((i) => i.id === id);
const rvEntry = (id) => {
  const p = rv.data.plan.find((x) => x.id === id) || rv.data.remove.find((x) => x.id === id);
  if (p) return p;
  const item = rvItem(id);
  return item && { id, title: item.title, duration: item.duration || 0, start: -1, why: '' };
};
const rvDefaultDest = (id) => (rv.data.remove.some((p) => p.id === id) ? 'backlog' : rv.data.plan.some((p) => p.id === id) || rvItem(id)?.pinned ? 'today' : 'backlog');
const rvDest = (id) => rv.dest.get(id) ?? rvDefaultDest(id);
function rvMove(id, d) {
  rv.dest.set(id, d);
  rv.chosen.add(id); // the user asked for this one themselves
  if (d === 'today' && !rv.order.includes(id)) rv.order.push(id);
}
// A task ticked off during the review stays where it is, greyed out and ticked (rv.ticked); it just isn't touched on Apply.
const rvLive = (id) => rvItem(id) && (!rvItem(id).done || rv.ticked.has(id));
const rvVisible = () => rv.order.filter((id) => rvDest(id) === 'today' && rvLive(id)).map(rvEntry).filter(Boolean);

function rvRow(id, o = {}) {
  const item = rvItem(id);
  const p = rvEntry(id);
  if (!item || !p) return '';
  const done = item.done || rv.ticked.has(id);
  const area = item.project ? null : areaOf(item); // a project's sub-tasks don't repeat its priority tag
  const parent = item.project && state.items.find((i) => isParentItem(i) && i.title === item.project);
  // All the task's properties go on the second line. Its time (fixed, or the slot proposed for it) only shows in "Your day".
  const at = item.time || (p.start >= 0 ? clock(p.start) : item.slot?.date === state.today && item.slot.start >= 0 ? clock(item.slot.start) : '');
  const plain = [];
  if (o.showTime && at) plain.push(`<span class="badge time">${esc(at)}</span>`);
  if (item.repeat) plain.push(`<span class="badge repeat">${esc(describeRepeat(item.repeat))}</span>`);
  if (item.deadline && item.due) plain.push(deadlineBadge(item));
  else if (p.overdue) plain.push('<span class="badge overdue">Overdue</span>');
  else if (item.due) {
    const d = fmtDue(item.due);
    plain.push(`<span class="badge due ${d.cls}">${esc(d.text)}</span>`);
  }
  if (p.carried >= 2) plain.push(`<span class="badge carried">Carried ${p.carried}d</span>`);
  const duration = item.duration || p.duration || 0;
  if (duration) plain.push(`<span class="dur">${esc(fmtDuration(duration))}</span>`);
  if (hasPriority(item)) plain.push(`<span>p${item.priority}</span>`);
  const pills = `${area ? `<span class="badge area" style="--ac:${priorityColor(area)}">${esc(area.name)}</span>` : ''}${parent ? `<span class="badge link">${esc(item.project)}</span>` : ''}`;
  // Line 2: the properties. Line 3: director's remark.
  const meta = (pills || plain.length ? `<div class="meta">${pills}${plain.length ? `<span class="meta-plain">${plain.join('')}</span>` : ''}</div>` : '') + (p.why ? `<div class="details">${esc(p.why)}</div>` : '');
  return `<li class="item rv-item${done ? ' done' : ''}" data-rv-id="${esc(id)}" ${hasPriority(item) ? `data-p="${item.priority}"` : ''}>
    ${o.grip && !done ? '<span class="grip" aria-label="Drag to reorder" title="Drag to reorder">⠿</span>' : '<span class="rv-gap"></span>'}
    <input type="checkbox" data-rv-done="1" ${done ? 'checked' : ''} ${done && item.repeat ? 'disabled' : ''} aria-label="Done already" title="Already done? Tick it off" />
    ${rv.editing === id
      ? renameBoxHTML(item)
      : `<div class="text"><span class="title" data-rv-name="1" title="Click to rename">${esc(item.title)}</span>${meta}</div>`}
    <span class="rv-btns">${done ? '' : o.buttons ?? ''}</span>
  </li>`;
}

const rvToToday = (id) => `<button type="button" class="mini" data-rv-dest="${esc(id)}|today">→ Today</button>`;
const rvToBacklog = (id) => `<button type="button" class="mini" data-rv-dest="${esc(id)}|backlog">↩ Backlog</button>`;
const rvToggleBtn = (id) => (rvDest(id) === 'today' ? rvToBacklog(id) : rvToToday(id));

// Today's calendar, for context: a short summary in the Backlog step and the full list (with the free gaps) in Your day.
function rvCalendarHTML(full) {
  if (!state.calendars.length) return full ? '<p class="rv-none muted">Connect a calendar in Settings and your events will show up here.</p>' : '';
  const events = todaysEvents().sort((a, b) => Number(!a.allDay) - Number(!b.allDay) || a.start - b.start);
  const timed = events.filter((e) => !e.allDay);
  const gaps = rv.data.gaps ?? [];
  const free = gaps.reduce((n, [a, b]) => n + (b - a), 0);
  const summary = `${timed.length ? `${timed.length} event${timed.length === 1 ? '' : 's'}` : 'Nothing on your calendar'}${free ? ` · ${fmtDuration(free)} free` : timed.length ? ' · no free time left' : ''}`;
  if (!full) return `<p class="rv-cal-sum">${GD_ICONS.calendar}${esc(summary)}</p>`;
  const shown = events.slice(0, 10);
  return `<h4>Your calendar <span class="muted">· ${esc(summary)}</span></h4>
    ${shown.length ? `<ul class="rv-cal">${shown.map((e) => `<li class="rv-cal-row${e.free ? ' free' : ''}"><span class="rv-cal-time">${e.allDay ? 'All day' : `${clock(e.start)}–${clock(e.end)}`}</span><i class="rv-cal-dot" style="background:${esc(e.color || 'var(--sky)')}"></i><span class="rv-cal-title">${esc(e.title)}</span></li>`).join('')}${events.length > shown.length ? `<li class="rv-cal-more muted">+${events.length - shown.length} more</li>` : ''}</ul>` : '<p class="rv-none muted">Nothing on your calendar today.</p>'}
    ${gaps.length ? `<p class="rv-gaps muted">Free: ${gaps.slice(0, 5).map(([a, b]) => `${clock(a)}–${clock(b)}`).join(' · ')}${gaps.length > 5 ? ' …' : ''}</p>` : ''}`;
}

function reviewResultHTML() {
  const r = rv.data;
  const head = `<div class="rv-head"><p class="rv-greet">${esc(r.greeting)}</p><p class="rv-headline">${esc(r.headline)}</p></div>
    ${r.light ? '' : `<div class="rv-steps"><span class="${rv.step === 1 ? 'on' : ''}">1 · Backlog</span><span class="${rv.step === 2 ? 'on' : ''}">2 · Your day</span></div>`}`;
  if (rv.step === 1) {
    const { suggested, others } = rv.lists;
    const list = (ids, extra) => `<ul class="rv-list list">${ids.map((id) => rvRow(id, { buttons: extra ? extra(id) : rvToggleBtn(id) })).join('')}</ul>`;
    return `${head}
    ${rvCalendarHTML(false)}
    ${r.decisions.length ? `<h4>Overdue and slipping</h4><ul class="rv-list list">${r.decisions.map((d) => {
      const can = rvItem(d.id);
      const opts = [['today', 'Today'], ['later', 'Backlog'], ...(can && !can.repeat ? [['split', 'Split up']] : [])];
      return rvRow(d.id, { buttons: `<span class="rv-seg">${opts.map(([a, l]) => `<button type="button" class="${rv.decide.get(d.id) === a ? 'on' : ''}" data-rv-decide="${esc(d.id)}|${a}">${l}</button>`).join('')}</span>` });
    }).join('')}</ul>` : ''}
    <h4>From your Backlog <span class="muted">· suggested for today</span></h4>
    ${suggested.length ? list(suggested) : '<p class="rv-none">Nothing in the Backlog needs pushing to today.</p>'}
    ${others.length ? `<details class="rv-adjust" data-rv-more${rv.more ? ' open' : ''}><summary>More from the Backlog · ${others.length}</summary>${list(others)}</details>` : ''}
    <div class="rv-actions"><button type="button" class="rv-primary" data-rv="next">Next: your day</button><button type="button" data-rv="close">Not now</button></div>`;
  }
  const today = rvVisible().map((p) => p.id);
  const back = rv.base.filter((id) => rvDest(id) === 'backlog' && rvLive(id));
  return `${head}
    ${r.overloadMinutes ? `<div class="overload"><b>Still overloaded: ${esc(fmtDuration(r.overloadMinutes))} of time-blocked work</b> (more than 8h). Move something back to the Backlog, or push some later after applying.</div>` : ''}
    ${rvCalendarHTML(true)}
    ${today.length ? `<h4>${r.light ? 'Still on for today' : 'Today'} <span class="muted">· ${today.length}</span></h4><ul class="rv-list list" id="rv-today">${today.map((id) => rvRow(id, { grip: true, showTime: true, buttons: rvToBacklog(id) })).join('')}</ul>` : '<p class="rv-none">Nothing in today yet.</p>'}
    ${back.length ? `<h4>${r.light ? 'Pushed back' : 'Let go of for today'} <span class="muted">· ${back.length}</span></h4><ul class="rv-list list">${back.map((id) => rvRow(id, { buttons: rvToToday(id) })).join('')}</ul>` : ''}
    ${r.adds.length ? `<h4>From your note</h4><ul class="rv-list list">${r.adds.map((a, i) => `<li class="item rv-item"><div class="text"><span class="title">${esc(a.title)}</span><div class="details">${[a.start >= 0 && clock(a.start), 'new task'].filter(Boolean).join(' · ')}</div></div>${a.duration ? `<span class="dur">${esc(fmtDuration(a.duration))}</span>` : ''}<span class="rv-btns"><button type="button" class="mini" data-rv-add="${i}">${rv.off.has(`add:${i}`) ? '→ Today' : '↩ Skip'}</button></span></li>`).join('')}</ul>` : ''}
    ${r.headsUp.length ? `<h4>Heads up</h4><ul class="rv-heads">${r.headsUp.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
    ${r.light ? '<button type="button" class="mini" data-rv="ready">Switch to a full plan (great)</button>' : `<details class="rv-adjust"${rv.note ? ' open' : ''}><summary>Tell me more and re-plan</summary>
      <textarea id="rv-note" rows="2" maxlength="600" placeholder="Anything that changes the day? e.g. “only free after 2”, “need to pick up a parcel at 4”">${esc(rv.note)}</textarea>
      <button type="button" class="mini" data-rv="replan">Re-plan</button>
    </details>`}
    <div class="rv-actions"><button type="button" class="rv-primary" data-rv="apply">Apply plan</button>${r.light ? '' : '<button type="button" data-rv="back">Back</button>'}<button type="button" data-rv="close">Not now</button></div>`;
}

const RV_STEPS = (n) => [
  `Reading today's calendar (${n.events} event${n.events === 1 ? '' : 's'})…`,
  `Weighing your ${n.priorities || 'own'} priorities…`,
  `Going through ${n.tasks} open task${n.tasks === 1 ? '' : 's'}…`,
  'Fitting it into the time you have…',
];

function renderReview() {
  clearInterval(rvTimer);
  const panel = $('#rv-panel');
  const top = $('#review').scrollTop;
  const bar = `<div class="rv-bar"><h2>Daily review</h2><button type="button" class="icon-btn" data-rv="close" aria-label="Close">✕</button></div>`;
  if (rv.phase === 'nokey') {
    panel.innerHTML = `${bar}<p class="rv-headline">The daily review needs an API key.</p><p class="muted">Add yours in Settings (it stays on this device) and it will plan your day.</p>
      <div class="rv-actions"><button type="button" class="rv-primary" data-rv="key">Open API key settings</button><button type="button" data-rv="close">Not now</button></div>`;
  } else if (rv.phase === 'mood') {
    const moods = [
      ['great', 'Great', 'Plan the day with your P1, P2 and P3 tasks', 'var(--emerald)', svg('<circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/>')],
      ['low', 'Low energy', 'Only P1 and P2 tasks', 'var(--amber)', svg('<rect x="1.8" y="4.6" width="10.8" height="6.8" rx="1.6"/><path d="M14.2 7v2M4.4 6.8v2.4"/>')],
      ['survival', 'Survival', 'Only P1 tasks', 'var(--rose)', svg('<path d="M8 1.8l5 1.8v4c0 3-2 5-5 6.6C5 12.6 3 10.6 3 7.6v-4z"/>')],
    ];
    panel.innerHTML = `${bar}<p class="rv-headline">How are you feeling today?</p><p class="muted">I'll plan around it.</p>
      <div class="rv-moods">${moods.map(([k, l, d, c, ico]) => `<button type="button" class="rv-mood" data-rv-mood="${k}" style="--mc:${c}"><span class="rv-mood-ico">${ico}</span><span class="rv-mood-text"><b>${l}</b><small>${d}</small></span></button>`).join('')}</div>
      <div class="rv-actions"><button type="button" data-rv="close">Not now</button></div>`;
  } else if (rv.phase === 'profile') {
    panel.innerHTML = `${bar}<p class="rv-headline">First, a little about you.</p>
      <p class="muted">So the review plans for you rather than anyone. Everything is optional and you can change it any time in Settings → About you.</p>
      <div id="profile-fields">${profileFieldsHTML()}</div>
      <div class="rv-actions"><button type="button" class="rv-primary" data-rv="profile-done">Save and plan my day</button><button type="button" data-rv="profile-skip">Skip for now</button></div>`;
  } else if (rv.phase === 'loading') {
    const n = { events: todaysEvents().filter((e) => !e.allDay).length, priorities: priorities().length, tasks: state.items.filter((i) => i.bucket === 'task' && !i.done).length };
    const steps = RV_STEPS(n);
    panel.innerHTML = `${bar}<div class="rv-loading"><div class="rv-dots"><i></i><i></i><i></i></div><p id="rv-step">${steps[0]}</p></div>`;
    let k = 0;
    rvTimer = setInterval(() => {
      k = Math.min(k + 1, steps.length - 1);
      const el = $('#rv-step');
      if (el) el.textContent = steps[k];
    }, 2200);
  } else if (rv.phase === 'error') {
    panel.innerHTML = `${bar}<p class="rv-headline">Couldn't plan the day.</p><p class="muted">${esc(rv.error)}</p>
      <div class="rv-actions"><button type="button" class="rv-primary" data-rv="retry">Try again</button><button type="button" data-rv="close">Close</button></div>`;
  } else {
    panel.innerHTML = bar + reviewResultHTML();
  }
  $('#review').scrollTop = top;
}

async function applyReview() {
  const r = rv.data;
  const before = snapshot();
  const today = state.today;
  const on = (k) => !rv.off.has(k);
  const splits = [];
  let planned = 0;
  const visible = rvVisible().filter((p) => !rv.ticked.has(p.id));
  for (const p of visible) {
    const item = stillOpen(p.id);
    if (!item) continue;
    // A task with a date later than today stays on its day unless you moved it to Today yourself.
    if (!item.pinned && item.due && item.due > today && !rv.chosen.has(p.id)) continue;
    const patch = {};
    if (!item.pinned) patch.pinned = today;
    if (item.due && item.due < today) patch.due = today;
    // A start time becomes a pinned block (× on the calendar lets go of it); tasks with a set time keep theirs.
    if (p.start >= 0 && !item.time) patch.slot = { date: today, start: p.start, auto: false };
    if (Object.keys(patch).length) update(p.id, patch);
    planned++;
  }
  // The order they chose, then whatever else was already in today.
  const ids = visible.map((p) => p.id);
  const rest = ramItems().filter((i) => !i.done && !ids.includes(i.id)).map((i) => i.id);
  if (ids.length > 1) queue({ type: 'reorder', list: 'ram', ids: [...ids, ...rest] });
  for (const d of r.decisions) {
    const item = stillOpen(d.id);
    const action = rv.decide.get(d.id);
    if (!item) continue;
    if (action === 'today') update(d.id, { due: today });
    else if (action === 'later') update(d.id, { pinned: null, due: null });
    else if (action === 'split') splits.push(item);
  }
  // Pushed back: a one-off goes to the Backlog; a recurring task skips today and comes round again at its next occurrence.
  const pushBack = (id) => update(id, stillOpen(id).repeat ? { skip: true } : { pinned: null });
  for (const id of rv.base) if (rvDest(id) === 'backlog' && !rv.ticked.has(id) && stillOpen(id)?.pinned) pushBack(id);
  r.adds.forEach((a, i) => {
    if (!on(`add:${i}`)) return;
    queue({ type: 'dump', itemId: crypto.randomUUID(), text: `${a.title}${a.duration ? ` ${a.duration}m` : ''}${a.start >= 0 ? ` at ${clock(a.start)}` : ''} today` });
  });
  closeReview();
  markReviewed();
  $('#sorted').innerHTML = `<span class="chip">Day planned: ${planned} task${planned === 1 ? '' : 's'} in today</span>`;
  offerUndo(revertTo(before));
  if (splits.length && (await ensureSynced('Splitting'))) {
    for (const item of splits) await api(`/api/items/${item.id}/split`, { method: 'POST', headers: keyHeader() }).catch(() => {});
    await load();
  }
}

$('#review').addEventListener('click', (e) => {
  if (e.target === $('#review')) return closeReview();
  const decide = e.target.closest('[data-rv-decide]');
  if (decide) {
    const [id, action] = decide.dataset.rvDecide.split('|');
    rv.decide.set(id, action);
    return renderReview();
  }
  const mood = e.target.closest('[data-rv-mood]')?.dataset.rvMood;
  if (mood) {
    rv.mood = mood;
    return void runReview();
  }
  const rowId = e.target.closest('[data-rv-id]')?.dataset.rvId;
  const dest = e.target.closest('[data-rv-dest]')?.dataset.rvDest;
  if (dest) {
    const [id, d] = dest.split('|');
    rvMove(id, d);
    return renderReview();
  }
  const add = e.target.closest('[data-rv-add]')?.dataset.rvAdd;
  if (add !== undefined) {
    const k = `add:${add}`;
    rv.off.has(k) ? rv.off.delete(k) : rv.off.add(k);
    return renderReview();
  }
  if (e.target.closest('[data-rv-name]') && rowId) {
    rv.editing = rowId;
    renderReview();
    const input = document.querySelector(`#review [data-rv-id="${CSS.escape(rowId)}"] .inline-title`);
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
    return;
  }
  const act = e.target.closest('[data-rv]')?.dataset.rv;
  if (act === 'next') {
    rv.step = 2;
    $('#review').scrollTop = 0;
    renderReview();
  } else if (act === 'back') {
    rv.step = 1;
    renderReview();
  } else if (act === 'close') closeReview();
  else if (act === 'apply') applyReview();
  else if (act === 'replan' || act === 'retry') runReview();
  else if (act === 'key') {
    closeReview();
    openSettings('key');
  } else if (act === 'ready') {
    rv.mood = 'great';
    runReview();
  } else if (act === 'profile-done' || act === 'profile-skip') {
    localStorage.setItem('braindump.profileAsked', '1');
    rv.phase = 'mood';
    renderReview();
  }
});
$('#review').addEventListener('change', (e) => {
  const id = e.target.closest('[data-rv-id]')?.dataset.rvId;
  if (e.target.dataset.rvDone && id) {
    // Already done: tick it off for real (the same as ticking it in the list), and it leaves the review.
    const item = rvItem(id);
    if (!item) return;
    if (e.target.checked) {
      rv.ticked.add(id);
      if (!item.done || item.repeat) tickOff(item);
    } else if (item.done && !item.repeat) {
      rv.ticked.delete(id);
      update(id, { done: false });
    }
    return renderReview();
  }
});
// Renaming, like in the task list: type a new name, or add changes ("p1 tmrw", "45m", "every thu").
function commitRvRename(input) {
  const id = input.closest('[data-rv-id]')?.dataset.rvId;
  if (!id || rv?.editing !== id) return;
  rv.editing = null;
  const item = rvItem(id);
  const text = input.value.trim();
  if (item && text && text !== item.title) {
    amendSnapshots.set(id, { original: JSON.parse(JSON.stringify(item)), all: null });
    queue({ type: 'amend', itemId: id, text });
  }
  renderReview();
}
$('#review').addEventListener('keydown', (e) => {
  if (!e.target.classList?.contains('inline-title') || e.isComposing) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    commitRvRename(e.target);
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    rv.editing = null;
    renderReview();
  }
});
$('#review').addEventListener('focusout', (e) => {
  if (e.target.classList?.contains('inline-title')) commitRvRename(e.target);
});
$('#review').addEventListener('toggle', (e) => {
  if (e.target.hasAttribute?.('data-rv-more') && rv) rv.more = e.target.open;
}, true);

// Reordering the Today list in the review uses the app's normal drag (see "drag to reorder"); this runs when a drop finishes.
function finishRvDrag(list, before) {
  const now = [...list.children].filter((c) => c.dataset?.rvId).map((c) => c.dataset.rvId);
  if (now.join() === before.join()) return;
  // Tasks that moved lose their proposed start time, so the planner fits them in again in the new order.
  now.forEach((id, n) => {
    if (before[n] !== id) {
      const p = rv.data.plan.find((x) => x.id === id);
      if (p) p.start = -1;
    }
  });
  rv.order = [...now, ...rv.order.filter((id) => !now.includes(id))];
  renderReview();
}
$('#review').addEventListener('input', (e) => {
  if (e.target.id === 'rv-note') rv.note = e.target.value;
});
$('#review-btn').addEventListener('click', openReview);

// The first time the app is open each day after the wake-up time (until mid-afternoon), when there's a key to use and the
// day's review isn't done. It's checked on load, on coming back to the app and every minute, so something that blocked it
// a moment ago (a pending sync, Settings open, typing) doesn't lose the day's greeting. It's offered once a day per device;
// if it's closed with "Not now" the Review button stays red instead of nagging.
const SHOWN_KEY = 'braindump.reviewShown';
function maybeMorningReview() {
  if (!autoReviewOn() || reviewOpen() || guideOpen() || tourOpen() || !state.today || state.offline || outbox.length) return;
  if (!getKey() && !state.serverKey) return;
  if (reviewIsDone() || localStorage.getItem(SHOWN_KEY) === state.today) return;
  const now = nowMinutes();
  if (now < (wakeMinutes() ?? 5 * 60) || now > REVIEW_LATEST) return;
  if (typingInEditor() || !$('#settings').hidden) return;
  localStorage.setItem(SHOWN_KEY, state.today);
  openReview();
}

// ---------- priorities editor (Settings) ----------

function renderPriorityEditor() {
  const list = priorities();
  $('#prio-list').innerHTML = list
    .map(
      (p, n) => `<li style="--ac:${PRIORITY_COLORS[n % PRIORITY_COLORS.length]}" data-prio="${esc(p.id)}">
        <input data-pf="name" value="${esc(p.name)}" maxlength="30" placeholder="e.g. Health" aria-label="Priority ${n + 1} name" />
        <span class="prio-btns">
          <button type="button" class="mini" data-prio-move="-1" aria-label="Move ${esc(p.name)} up" ${n === 0 ? 'disabled' : ''}>↑</button>
          <button type="button" class="mini" data-prio-move="1" aria-label="Move ${esc(p.name)} down" ${n === list.length - 1 ? 'disabled' : ''}>↓</button>
          <button type="button" class="mini danger" data-prio-remove="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">Remove</button>
        </span>
        <input class="prio-note" data-pf="note" value="${esc(p.note)}" maxlength="200" placeholder="What it covers, e.g. exercise, sleep, eating well (helps director file your tasks)" aria-label="${esc(p.name)}: what it covers" />
      </li>`,
    )
    .join('');
  if (!list.length) $('#prio-list').innerHTML = '<li class="prio-empty muted">No priorities yet. Press Add priority and type your own, or use the examples.</li>';
  $('#prio-clear').hidden = !list.length;
  $('#prio-add').hidden = list.length >= MAX_PRIORITIES;
  for (const b of document.querySelectorAll('.assign-btn')) b.hidden = !list.length;
}

$('#prio-list').addEventListener('change', (e) => {
  const field = e.target.dataset.pf;
  const li = e.target.closest('[data-prio]');
  if (!field || !li) return;
  const list = priorities().map((p) => ({ ...p }));
  const p = list.find((x) => x.id === li.dataset.prio);
  if (!p) return;
  const value = e.target.value.replace(/\s+/g, ' ').trim();
  if (field === 'name' && !value) return renderPriorityEditor(); // a priority needs a name: put the old one back
  p[field] = value;
  savePriorities(list);
  render();
});

$('#prio-list').addEventListener('click', (e) => {
  const move = e.target.closest('[data-prio-move]');
  if (move) {
    const list = priorities().map((p) => ({ ...p }));
    const n = list.findIndex((p) => p.id === move.closest('[data-prio]').dataset.prio);
    const to = n + Number(move.dataset.prioMove);
    if (n < 0 || to < 0 || to >= list.length) return;
    [list[n], list[to]] = [list[to], list[n]];
    savePriorities(list);
    renderPriorityEditor();
    return render();
  }
  const id = e.target.closest('[data-prio-remove]')?.dataset.prioRemove;
  if (!id) return;
  const p = priorities().find((x) => x.id === id);
  const used = state.items.filter((i) => i.area === id).length;
  if (used && !confirm(`Remove “${p.name}”? ${used} item${used === 1 ? ' is' : 's are'} filed under it and will become unfiled.`)) return;
  savePriorities(priorities().filter((x) => x.id !== id));
  renderPriorityEditor();
  render();
});

$('#prio-add').addEventListener('click', () => {
  const list = priorities();
  if (list.length >= MAX_PRIORITIES) return;
  let id = 'new';
  for (let n = 2; list.some((p) => p.id === id); n++) id = `new-${n}`;
  savePriorities([...list, { id, name: 'New priority', note: '' }]);
  renderPriorityEditor();
  render();
  const input = $(`#prio-list [data-prio="${id}"] [data-pf="name"]`);
  input.focus();
  input.select();
});

$('#prio-clear').addEventListener('click', () => {
  if (!confirm('Remove all your priorities and start from a blank list? Items filed under them become unfiled.')) return;
  savePriorities([]);
  renderPriorityEditor();
  render();
});
$('#prio-reset').addEventListener('click', () => {
  if (!confirm('Replace your priorities with the example set? Items already filed under a priority keep their link only where the names match.')) return;
  savePriorities(PRIORITY_DEFAULTS);
  renderPriorityEditor();
  render();
});

// Asks director to file the open tasks (and this fortnight's finished ones) that aren't under a priority yet.
async function assignAreas(btn) {
  if (!(await ensureSynced('Sorting into priorities'))) return;
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Sorting...';
  try {
    const before = snapshot();
    const { updated } = await api('/api/areas/assign', { method: 'POST', headers: keyHeader() });
    await load();
    $('#sorted').innerHTML = `<span class="chip">${updated ? `Filed ${updated} item${updated === 1 ? '' : 's'} under your priorities` : 'Nothing left to file'}</span>`;
    if (updated) offerUndo(revertTo(before));
  } catch (err) {
    $('#sorted').innerHTML = `<span class="chip warn">Couldn't sort: ${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.assign-btn');
  if (btn) assignAreas(btn);
});

// ---------- selectors ----------

const byPriorityThenDue = (a, b) =>
  a.priority - b.priority || (a.due || '9999').localeCompare(b.due || '9999') || a.createdAt.localeCompare(b.createdAt);
const newestFirst = (a, b) => b.createdAt.localeCompare(a.createdAt);
// Projects and goals hold tasks and notes (a child's "project" field is the parent's title).
const isParentItem = (i) => i.bucket === 'project' || i.bucket === 'goal';
// Only tasks (and unsorted Inbox items) have priorities.
const hasPriority = (item) => item.bucket === 'task' || item.bucket === 'inbox';

// 90 -> "1h 30m"
function fmtDuration(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

const priorityText = (item) => (hasPriority(item) ? ` · P${item.priority}` : '');
const byDueThenPriority = (a, b) =>
  (a.due || '9999').localeCompare(b.due || '9999') || a.priority - b.priority;

// Dragged items carry a rank; the rest (e.g. new ones) come first, in the list's default order.
function ordered(items, rankField, defaultSort) {
  const unranked = items.filter((i) => i[rankField] == null).sort(defaultSort);
  const ranked = items.filter((i) => i[rankField] != null).sort((a, b) => a[rankField] - b[rankField]);
  return [...unranked, ...ranked];
}

// Tasks are grouped (time-blocked/atomic in Today, categories in the Backlog) and every group is ordered by priority, P1
// first. Among tasks of the same priority, ones you've dragged keep your order (new ones come first, in `tie` order).
function orderedByPriority(items, rankField, tie) {
  return [...items].sort(
    (a, b) =>
      a.priority - b.priority ||
      (a[rankField] != null) - (b[rankField] != null) ||
      (a[rankField] != null ? a[rankField] - b[rankField] : tie(a, b)),
  );
}

// A ticked task leaves Today straight away (the Undo pill brings it back; History keeps it).
const inRam = (i) => i.bucket === 'task' && i.pinned && !i.done;

// Overdue (due before today, one-off) tasks sit in their own section at the top of Today until you decide: they're kept
// out of the day planner and the calendar.
const isOverdue = (i) => i.bucket === 'task' && !i.done && !i.repeat && Boolean(i.due) && i.due < state.today;
const overdueItems = () => state.items.filter((i) => inRam(i) && isOverdue(i)).sort(byPriorityThenDue);

// More than 8 hours of time-blocked work in today is an overload: say so, and suggest what to push back (never fixed-time or
// recurring tasks; lowest priority first, then the longest) until it's under the limit.
const MAX_BLOCKED_DAY = 8 * 60;
function overloadInfo() {
  const blocked = ramItems().filter((t) => !t.done && isBlocked(t));
  const total = blocked.reduce((n, t) => n + blockLength(t), 0);
  if (total <= MAX_BLOCKED_DAY) return null;
  const movable = blocked.filter((t) => !t.time && !t.repeat).sort((a, b) => b.priority - a.priority || blockLength(b) - blockLength(a));
  const push = [];
  let rest = total;
  for (const t of movable) {
    if (rest <= MAX_BLOCKED_DAY) break;
    push.push(t);
    rest -= blockLength(t);
  }
  return { total, push };
}

function overloadHTML() {
  const o = overloadInfo();
  if (!o) return '';
  const names = o.push.map((t) => `“${esc(t.title.length > 40 ? `${t.title.slice(0, 39)}…` : t.title)}”`).join(', ');
  return `<div class="overload"><b>Overloaded: ${esc(fmtDuration(o.total))} of time-blocked work today</b> (more than 8h).
    Push some back to later${o.push.length ? `, starting with ${names}` : ''}.
    ${o.push.length ? `<button class="mini" data-overload="push">Push back ${o.push.length}</button>` : ''}</div>`;
}

document.querySelector('main').addEventListener('click', (e) => {
  if (!e.target.closest('[data-overload]')) return;
  const o = overloadInfo();
  if (!o) return;
  const before = snapshot();
  for (const t of o.push) update(t.id, { pinned: null });
  $('#sorted').innerHTML = `<span class="chip">Pushed ${o.push.length} task${o.push.length === 1 ? '' : 's'} back to the Backlog</span>`;
  offerUndo(revertTo(before));
});

function overdueHTML() {
  const items = overdueItems();
  return items.length
    ? `<div class="overdue-box"><h3 class="section-head overdue-head">Overdue <span class="muted">· ${items.length} · move back to today or push to the Backlog</span></h3>
       <ul class="list">${items.map((i) => itemHTML(i, 'overdue')).join('')}</ul></div>`
    : '';
}

function ramItems() {
  return orderedByPriority(state.items.filter((i) => inRam(i) && !isOverdue(i)), 'ramRank', byPriorityThenDue);
}

// Upcoming (shown at the bottom of the Backlog): tasks not in today that have a date or repeat (sub-tasks of projects/goals included).
const isUpcoming = (i) => i.bucket === 'task' && !i.done && !i.pinned && Boolean((i.due && i.due > state.today) || i.repeat);
const byDate = (a, b) =>
  (a.due || '9999').localeCompare(b.due || '9999') || (a.time || '99').localeCompare(b.time || '99') || a.priority - b.priority;

function bucketItems(key) {
  if (key === 'done') {
    // History: finished tasks, and deleted ones (marked `binned`) so they can be restored.
    const when = (i) => i.doneAt || i.binned;
    return [...state.items.filter((i) => i.done), ...state.binned].sort((a, b) => when(b).localeCompare(when(a))).slice(0, 500);
  }
  if (key === 'upcoming') return state.items.filter(isUpcoming).sort(byDate);
  // The Projects/Goals tab holds projects and goals together; the switch above the list can show just one kind.
  if (key === 'project') {
    const parents = state.items.filter((i) => isParentItem(i) && !i.done);
    // The filter only applies while there are both kinds (the switch is hidden otherwise), so it can never hide everything.
    const kind = new Set(parents.map((i) => i.bucket)).size > 1 ? state.parentFilter : 'all';
    return ordered(parents.filter((i) => kind === 'all' || i.bucket === kind), 'rank', newestFirst);
  }
  // The Backlog is undated, one-off tasks (sub-tasks of projects/goals included, they also show in their panel):
  // dated and recurring ones are in Upcoming, and today's are in RAM.
  const items = state.items.filter((i) => i.bucket === key && !i.done && !(key === 'task' && (i.pinned || isUpcoming(i))));
  const defaultSort = key === 'task' ? byDueThenPriority : key === 'inbox' ? byPriorityThenDue : newestFirst;
  return key === 'task' ? orderedByPriority(items, 'rank', byPriorityThenDue) : ordered(items, 'rank', defaultSort);
}

// ---------- rendering ----------

function fmtDue(dueStr) {
  const due = new Date(dueStr + 'T00:00');
  const days = Math.round((due - new Date(state.today + 'T00:00')) / 864e5);
  if (days < 0) return { text: `${-days}d overdue`, cls: 'overdue' };
  if (days === 0) return { text: 'today', cls: 'overdue' };
  if (days === 1) return { text: 'tomorrow', cls: '' };
  if (days < 7) return { text: new Date(due).toLocaleDateString('en-GB', { weekday: 'short' }), cls: '' };
  return { text: new Date(due).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), cls: '' };
}

// Count calendar dates in the user's timezone; UTC midnights avoid daylight-saving shifts in the day count.
// Upcoming already has a date heading, but still needs the countdown.
function deadlineBadge(item, withDate = true) {
  if (!item.deadline || !item.due || item.done) return '';
  const days = Math.round((new Date(`${item.due}T00:00:00Z`) - new Date(`${state.today}T00:00:00Z`)) / 864e5);
  const countdown = days === 0 ? '' : ` (${days}d)`;
  const date = withDate && days >= 0 ? ` ${fmtDue(item.due).text}` : '';
  return `<span class="badge deadline" title="Deadline ${esc(item.due)}">Deadline${esc(date + countdown)}</span>`;
}

// Days a task has sat in RAM without being done (it was loaded on `pinned`).
const carriedDays = (item) =>
  item.pinned && item.pinned < state.today ? Math.round((new Date(`${state.today}T00:00`) - new Date(`${item.pinned}T00:00`)) / 864e5) : 0;
const SPLIT_AFTER = 3; // carried over this many days: offer to split it up or send it back

// One line: [grip] [checkbox, coloured by priority] [title] [metadata chips] [actions].
// Chip order: what's urgent (carried, time, repeat, due) first, context (category, project) next, duration last.
function itemHTML(item, where) {
  const isTask = item.bucket === 'task';
  const carried = where === 'ram' && !item.done ? carriedDays(item) : 0;
  const badges = [];
  // Only worth a mention once it's been carried more than a day.
  if (carried >= 2) badges.push(`<span class="badge carried" title="Carried over for ${carried} days">Carried ${carried}d</span>`);
  if (item.time && !item.done) badges.push(`<span class="badge time" title="Locked to this time on the calendar">${esc(item.time)}</span>`);
  if (item.repeat) badges.push(`<span class="badge repeat" title="Repeats ${esc(describeRepeat(item.repeat))}">${esc(describeRepeat(item.repeat))}</span>`);
  if (item.deadline && item.due && !item.done) badges.push(deadlineBadge(item, where !== 'upcoming'));
  else if (item.due && !item.done && where !== 'upcoming') {
    const d = fmtDue(item.due);
    // Inside RAM, "today" goes without saying.
    if (!(where === 'ram' && d.text === 'today')) badges.push(`<span class="badge due ${d.cls}">${esc(d.text)}</span>`);
  }
  if (item.category && where !== 'ram' && where !== 'task') badges.push(`<span class="badge cat sec">/${esc(item.category)}</span>`);
  // (Sub-tasks of a project/goal inherit its priority, so they never show the tag; the project itself does.)
  const area = isTask && !isParentItem(item) && !item.project && where !== 'project' && where !== 'done' ? areaOf(item) : null;
  // The priority area is the one pill on a row; everything else is a line of muted text.
  const areaPill = area ? `<span class="badge area" style="--ac:${priorityColor(area)}" title="Priority: ${esc(area.name)}">${esc(area.name)}</span>` : '';
  // The project or goal it belongs to is a pill too, a neutral one so it never competes with the coloured priority pills.
  let linkPill = '';
  if (item.project && where !== 'project') {
    const parent = state.items.find((i) => isParentItem(i) && i.title === item.project);
    linkPill = `<span class="badge link" title="${parent?.bucket === 'goal' ? 'Goal' : 'Project'}: ${esc(item.project)}">${esc(item.project)}</span>`;
  }
  if (where === 'done') badges.push(`<span class="badge">${kindTag(item.bucket, BUCKET_LABEL[item.bucket])}</span>`);
  if (isParentItem(item) && where !== 'done') badges.push(`<span class="badge type sec">${kindTag(item.bucket, BUCKET_LABEL[item.bucket])}</span>`, progressBadgeHTML(item));
  if (item.duration && !item.done) {
    const d = fmtDuration(item.duration);
    badges.push(`<span class="dur" title="${item.durationGiven ? 'Duration' : 'Estimated duration'}">${item.durationGiven ? d : `~${d}`}</span>`);
  }

  let action = '';
  if (item.bucket === 'inbox') {
    if (isUnsent(item)) badges.unshift('<span class="badge">waiting to sync</span>');
    else if (isSorting(item)) badges.unshift('<span class="badge sorting">sorting…</span>');
    else {
      if (item.sortError) badges.unshift(`<span class="badge carried" title="${esc(item.sortError)}">couldn't sort</span>`);
      action = `<button class="mini" data-action="sort" title="Try auto-sorting again">↻ Sort</button>`;
    }
  } else if (where === 'overdue') {
    action = `<button class="mini" data-action="keep" title="Keep it in today, due today">→ Today</button><button class="mini" data-action="later" title="Push to the Backlog, with no date">↩ later</button>`;
  } else if (isTask && !item.done) {
    if (carried >= SPLIT_AFTER && !item.repeat) {
      action = `<button class="mini" data-action="split" title="Ask director to break this into smaller steps">Split</button>`;
    }
    action += item.pinned && item.repeat
      ? `<button class="mini" data-action="skip" title="Skip to the next time it repeats">⤼ skip</button>`
      : item.pinned
      ? `<button class="mini" data-action="unpin" title="Send back to the Backlog">${carried >= SPLIT_AFTER ? '↩ Backlog' : '↩ later'}</button>`
      : `<button class="mini" data-action="pin" title="Load into today">→ Today</button>`;
  }
  const check = isTask || item.bucket === 'project' || item.bucket === 'goal' || item.bucket === 'shopping'
    ? `<input type="checkbox" data-action="toggle" ${item.done ? 'checked' : ''} aria-label="Done" />`
    : '';
  const grip = where !== 'done' && where !== 'upcoming' && where !== 'overdue' && !item.done;

  return `
    <li class="item${item.done ? ' done' : ''}${state.expanded.has(item.id) ? ' open' : ''}" data-id="${item.id}" ${hasPriority(item) ? `data-p="${item.priority}"` : ''}>
      <div class="row">
        ${grip ? '<span class="grip" aria-label="Drag to reorder" title="Drag to reorder">⠿</span>' : ''}
        ${check}
        ${state.editing === item.id
          ? renameBoxHTML(item)
          : `<div class="text">
              <span class="title" data-action="edit" title="Click to amend">${esc(item.title)}</span>
              ${item.details ? `<div class="details">${esc(item.details)}</div>` : ''}
            </div>`}
        <span class="meta">${areaPill}${linkPill}${badges.length ? `<span class="meta-plain">${badges.join('')}</span>` : ''}</span>
        <span class="actions">${action}<button class="mini more" data-action="expand" title="Edit details" aria-label="Edit details">⋯</button></span>
      </div>
      ${state.expanded.has(item.id) ? (isParentItem(item) ? parentPanelHTML(item) : editorHTML(item)) : ''}
    </li>`;
}

// ---------- notes: a board of cards (title only), opened in a pop-up ----------
// The shopping list is a permanent tick list kept in the account's prefs, not in the items, so it always exists, syncs
// with the other prefs and nothing can delete it. Any other note can be turned into a tick list (item field `checklist`).

const NOTE_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
const SHOP = 'shopping';

function shoppingList() {
  try {
    const list = JSON.parse(localStorage.getItem(PREF_KEYS.shopping));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function saveShopping(list) {
  localStorage.setItem(PREF_KEYS.shopping, JSON.stringify(list));
  syncPrefs();
  render();
}

const noteFor = (key) => (key === SHOP ? null : state.items.find((i) => i.id === key && i.bucket === 'note') ?? null);
const checklistOf = (key) => (key === SHOP ? shoppingList() : Array.isArray(noteFor(key)?.checklist) ? noteFor(key).checklist : null);
function setChecklist(key, list) {
  if (key === SHOP) return saveShopping(list);
  update(key, { checklist: list });
}

// What a card shows beneath its name: the text, or the first few tick-list items.
const PREVIEW_ITEMS = 6;
function notePreviewHTML(list, text) {
  if (list) {
    const shown = [...list.filter((r) => !r.done), ...list.filter((r) => r.done)].slice(0, PREVIEW_ITEMS);
    const more = list.length - shown.length;
    return shown.length
      ? `<div class="nc-preview">${shown.map((r) => `<div class="nc-item${r.done ? ' done' : ''}"><span class="nc-box"></span><span>${esc(r.text)}</span></div>`).join('')}${more > 0 ? `<div class="nc-more">+${more} more</div>` : ''}</div>`
      : '<div class="nc-preview"><div class="nc-more">Empty</div></div>';
  }
  return text ? `<div class="nc-preview"><div class="nc-text">${esc(text)}</div></div>` : '';
}

function noteCardHTML(key) {
  if (key === SHOP) {
    return `<li class="note-card shop" data-open="${SHOP}" data-color="shop" tabindex="0" role="button">
      <div class="nc-head"><span class="title">Shopping list</span></div>
      ${notePreviewHTML(shoppingList())}
    </li>`;
  }
  const note = noteFor(key);
  const color = NOTE_COLORS.includes(note.color) ? note.color : 'none';
  // Like a task row: tap the name to rename it (the same rename box), the three dots open the note.
  return `<li class="note-card item" data-id="${note.id}" data-open="${note.id}" data-color="${color}">
    <div class="row">
      ${state.editing === note.id
        ? renameBoxHTML(note)
        : `<div class="text"><span class="title" data-action="edit" title="Click to rename">${esc(note.title)}</span></div>`}
      <span class="actions"><button class="mini more" data-open-btn title="Open note" aria-label="Open note">⋯</button></span>
    </div>
    ${notePreviewHTML(Array.isArray(note.checklist) ? note.checklist : null, note.details)}
  </li>`;
}
const notesBoardHTML = (notes) => [SHOP, ...notes.map((n) => n.id)].map(noteCardHTML).join('');

let noteOpen = null; // SHOP or a note id while the pop-up is showing

function noteModalHTML(key) {
  const note = noteFor(key);
  const list = checklistOf(key);
  const color = note && NOTE_COLORS.includes(note.color) ? note.color : 'none';
  const row = (r) => `<li class="nm-row${r.done ? ' done' : ''}" data-sid="${esc(r.id)}">
      <input type="checkbox" data-nm="toggle" ${r.done ? 'checked' : ''} aria-label="Done" />
      <input class="nm-row-text" data-nm="text" value="${esc(r.text)}" maxlength="120" aria-label="Item" />
      <button class="mini" data-nm="del" aria-label="Remove" title="Remove">×</button>
    </li>`;
  const head = key === SHOP
    ? '<h3 class="nm-title static">Shopping list</h3>'
    : `<input class="nm-title" data-nm="title" value="${esc(note.title)}" maxlength="300" placeholder="Title" aria-label="Title" />`;
  const body = list
    ? `<ul class="nm-list">${list.filter((r) => !r.done).map(row).join('')}</ul>
       <input class="nm-add" data-nm="add" enterkeyhint="done" maxlength="120" placeholder="Add an item…" />
       ${list.some((r) => r.done) ? `<div class="nm-sub">Ticked · ${list.filter((r) => r.done).length}</div><ul class="nm-list">${list.filter((r) => r.done).map(row).join('')}</ul>` : ''}`
    : `<textarea class="nm-body" data-nm="body" placeholder="Take a note…" aria-label="Note">${esc(note.details)}</textarea>`;
  const tools = key === SHOP
    ? '<span></span>'
    : `<div class="nm-tools">
        <div class="swatches">${['none', ...NOTE_COLORS]
          .map((c) => `<button class="swatch" data-nm="color" data-color-pick="${c}" data-value="${c}" aria-label="${c}" title="${c}"${c === color ? ' aria-pressed="true"' : ''}></button>`)
          .join('')}</div>
        <button class="mini" data-nm="mode">${list ? 'Turn into text' : 'Tick list'}</button>
        <button class="mini danger" data-nm="delete">Delete</button>
      </div>`;
  return `<div class="nm" data-color="${key === SHOP ? 'shop' : color}" role="dialog" aria-modal="true" aria-label="Note">
    ${head}<div class="nm-body-wrap">${body}</div>
    <div class="nm-foot">${tools}<button class="mini primary" data-nm="close">Done</button></div>
  </div>`;
}

// Re-draws the pop-up. A background refresh never does this while a box inside it is being typed in.
function renderNoteModal(force = false) {
  const el = $('#note-modal');
  if (noteOpen && !(noteOpen === SHOP || noteFor(noteOpen))) noteOpen = null; // deleted elsewhere
  el.hidden = !noteOpen;
  document.body.classList.toggle('note-open', Boolean(noteOpen));
  if (!noteOpen) return void (el.innerHTML = '');
  if (!force && el.contains(document.activeElement) && document.activeElement.matches('input, textarea')) return;
  el.innerHTML = `<div class="nm-backdrop" data-nm="backdrop">${noteModalHTML(noteOpen)}</div>`;
}

function openNote(key, focusAdd = false) {
  noteOpen = key;
  renderNoteModal(true);
  if (focusAdd) $('#note-modal .nm-add')?.focus();
}
function closeNote() {
  if (!noteOpen) return;
  document.activeElement?.blur?.(); // saves a box that is still being typed in
  noteOpen = null;
  renderNoteModal(true);
}

$('#bucket-list').addEventListener('click', (e) => {
  // The name renames (handled with the task rows' click handler) and the rename box is just a box; the rest of the card opens it.
  if (e.target.closest('[data-action="edit"], .inline-edit')) return;
  const card = e.target.closest('[data-open]');
  if (card) openNote(card.dataset.open);
});
$('#bucket-list').addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea')) return;
  const card = e.target.closest('[data-open]');
  if (card && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    openNote(card.dataset.open);
  }
});

const nmRow = (e) => e.target.closest('.nm-row')?.dataset.sid;
$('#note-modal').addEventListener('click', (e) => {
  const kind = e.target.closest('[data-nm]')?.dataset.nm;
  const key = noteOpen;
  if (!key || !kind) return;
  if (kind === 'backdrop' && e.target.classList.contains('nm-backdrop')) return closeNote();
  if (kind === 'close') return closeNote();
  if (kind === 'del') {
    const id = nmRow(e);
    setChecklist(key, checklistOf(key).filter((r) => r.id !== id));
    return renderNoteModal(true);
  }
  if (kind === 'color') {
    const c = e.target.closest('[data-nm]').dataset.value;
    update(key, { color: c === 'none' ? null : c });
    return renderNoteModal(true);
  }
  if (kind === 'delete') {
    closeNote();
    return remove(key);
  }
  if (kind === 'mode') {
    document.activeElement?.blur?.();
    const note = noteFor(key);
    const rows = checklistOf(key);
    if (rows) update(key, { checklist: null, details: rows.map((r) => r.text).join('\n') });
    else {
      const lines = String(note.details || '').split('\n').map((t) => t.trim()).filter(Boolean);
      update(key, { checklist: lines.map((text) => ({ id: crypto.randomUUID(), text: text.slice(0, 120), done: false })), details: '' });
    }
    renderNoteModal(true);
    if (!rows) $('#note-modal .nm-add')?.focus();
  }
});
$('#note-modal').addEventListener('change', (e) => {
  const kind = e.target.dataset.nm;
  const key = noteOpen;
  if (!key) return;
  if (kind === 'toggle') {
    const id = nmRow(e);
    setChecklist(key, checklistOf(key).map((r) => (r.id === id ? { ...r, done: e.target.checked } : r)));
    renderNoteModal(true);
  } else if (kind === 'text') {
    const id = nmRow(e);
    const text = e.target.value.trim().replace(/\s+/g, ' ');
    setChecklist(key, checklistOf(key).filter((r) => r.id !== id || text).map((r) => (r.id === id ? { ...r, text } : r)));
  } else if (kind === 'title') {
    const title = e.target.value.trim();
    if (title) update(key, { title });
  } else if (kind === 'body') {
    update(key, { details: e.target.value });
  }
});
$('#note-modal').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Escape') return void closeNote();
  if (e.target.dataset.nm === 'add' && e.key === 'Enter') {
    e.preventDefault();
    const text = e.target.value.trim().replace(/\s+/g, ' ');
    if (!text) return;
    setChecklist(noteOpen, [...checklistOf(noteOpen), { id: crypto.randomUUID(), text, done: false }]);
    renderNoteModal(true);
    $('#note-modal .nm-add')?.focus();
  } else if (e.target.dataset.nm === 'text' && e.key === 'Enter') {
    e.preventDefault();
    $('#note-modal .nm-add')?.focus();
  }
});

// Which of the user's priorities a task, project or goal serves.
function areaSelectHTML(item) {
  const list = priorities();
  if (!list.length || !(item.bucket === 'task' || isParentItem(item))) return '';
  const cur = areaOf(item)?.id ?? '';
  return `<select data-field="area" title="Priority">${[{ id: '', name: 'No priority' }, ...list]
    .map((p) => `<option value="${esc(p.id)}" ${p.id === cur ? 'selected' : ''}>${esc(p.name)}</option>`)
    .join('')}</select>`;
}

// Everything else about a task (priority, date, time, length, repeat, project, priority area, category...) is changed by
// clicking its title and typing, e.g. "p1 tmrw", "45m", "every thu", "for Website", "/side project".
// The rename box: used when you tap a name and at the top of an expanded task, so both behave identically.
const RENAME_HINT = 'Rename, or add changes like "note", "task p1 tmrw", "due fri", "every thu", "45m", "for Website".';
const renameBoxHTML = (item) => `<div class="inline-edit" data-action="none">
    <input class="inline-title" value="${esc(item.title)}" />
    <div class="hint">${RENAME_HINT}</div>
  </div>`;

function editorHTML(item) {
  return `
    <div class="editor">
      ${renameBoxHTML(item)}
      <textarea data-field="details" placeholder="Details...">${esc(item.details)}</textarea>
      <div class="fields">
        <input type="date" data-field="due" value="${esc(item.due || '')}" title="Date" />
        <label class="deadline-field" title="${item.due ? 'A real deadline: shows a Deadline tag and the daily review warns about it' : 'Set a date first'}">
          <input type="checkbox" data-field="deadline" ${item.deadline && item.due ? 'checked' : ''} ${item.due ? '' : 'disabled'} /> Deadline</label>
        <button class="mini danger" data-action="delete">Delete</button>
      </div>
      ${item.tags?.length ? `<div class="muted">${item.tags.map((t) => '#' + esc(t)).join(' ')}</div>` : ''}
      <div class="source">dumped as: “${esc(item.source)}”</div>
    </div>`;
}

// Local calendar day (YYYY-MM-DD) of an ISO timestamp.
const localDay = (iso) => {
  const d = new Date(iso);
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

function dayLabel(day) {
  const days = Math.round((new Date(state.today + 'T00:00') - new Date(day + 'T00:00')) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days === -1) return 'Tomorrow';
  return new Date(day + 'T00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: Math.abs(days) > 300 ? 'numeric' : undefined });
}

// Today splits into time-blocked tasks (they go on the calendar) and the rest (atomic: do them whenever there's a
// spare few minutes). A task is blocked when it takes at least half an hour, given or estimated, or has a set time.
// Anything shorter is atomic, however its duration was worked out.
const MIN_BLOCK = 30; // minutes
const isBlocked = (t) => Boolean(t.time || t.duration >= MIN_BLOCK);
const DEFAULT_BLOCK = 30; // minutes, for a task with a time but no duration
const blockLength = (t) => t.duration || DEFAULT_BLOCK;
const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// Today in list view: a section per kind, each in priority order (or the order you've dragged them into).
function ramSectionsHTML(ram) {
  const sections = [
    { title: 'Time-blocked', icon: CLOCK_ICON, items: ram.filter(isBlocked) },
    { title: 'Short tasks', icon: BOLT_ICON, hint: '&lt; 30m', items: ram.filter((t) => !isBlocked(t)) },
  ];
  return overdueHTML() + overloadHTML() + hintsHTML() + sections
    .filter((sec) => sec.items.length)
    .map((sec) => `<h3 class="section-head">${groupTitle(sec.icon, sec.title)} <span class="muted">· ${sec.items.filter((i) => !i.done).length}${sec.hint ? ` · ${sec.hint}` : ''}</span></h3>
      <ul class="list" data-list="ram">${sec.items.map((i) => itemHTML(i, 'ram')).join('')}</ul>`)
    .join('');
}

// ---------- projects & goals ----------

const addDaysTo = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Progress for a project/goal, from its sub-tasks:
// - pct: share of one-off sub-tasks done, weighted by effort (duration; 30m if unknown). Habits don't count here.
// - invested/sessions: every completed sub-task, habits included (a habit's progress is the time put in).
// - streak: consecutive days, up to today (or yesterday, if today's isn't done yet), with something done.
function progressOf(parent) {
  const subs = state.items.filter((i) => i.project === parent.title && i.bucket === 'task');
  const effort = (i) => i.duration || 30;
  const steps = subs.filter((i) => !i.repeat && !i.recurringOf);
  const total = steps.reduce((n, i) => n + effort(i), 0);
  const done = steps.filter((i) => i.done).reduce((n, i) => n + effort(i), 0);
  const sessions = subs.filter((i) => i.done);
  const days = new Set(sessions.map((i) => localDay(i.doneAt)));
  let streak = 0;
  for (let d = days.has(state.today) ? state.today : addDaysTo(state.today, -1); days.has(d); d = addDaysTo(d, -1)) streak++;
  return {
    pct: total ? Math.round((done / total) * 100) : null,
    invested: sessions.reduce((n, i) => n + effort(i), 0),
    sessions: sessions.length,
    days,
    streak,
    workedToday: days.has(state.today),
    open: subs.filter((i) => !i.done),
  };
}

const progressWord = (parent) => (parent.bucket === 'goal' ? 'mastery' : 'done');

function progressBadgeHTML(parent) {
  const p = progressOf(parent);
  const bar = p.pct === null ? '' : `<span class="progress" title="${p.pct}% ${progressWord(parent)}"><span class="bar"><i style="width:${p.pct}%"></i></span>${p.pct}%</span>`;
  const streak = p.streak ? `<span class="badge streak" title="${p.streak}-day streak">${p.streak}-day streak</span>` : '';
  return bar + streak;
}

// Next sub-task to work on: your order (rank) first, then oldest.
const nextStep = (parent) =>
  progressOf(parent).open.filter((i) => !i.pinned && !i.repeat && i.bucket === 'task').sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.createdAt.localeCompare(b.createdAt))[0];

// Projects/Goals tab: Active first, then Ideas. Dragging across the heading moves it between the two.
function stagesHTML(items, where) {
  const stages = [
    { key: 'active', title: 'Active', empty: 'Drag a project or goal up here when you start on it.' },
    { key: 'idea', title: 'Ideas', empty: 'New projects and goals land here.' },
  ];
  return stages
    .map(({ key, title, empty }) => {
      const group = items.filter((i) => (i.stage ?? 'idea') === key);
      return `<li class="group-head" data-stage="${key}">${title} <span class="muted">· ${group.length}</span></li>` +
        (group.length ? group.map((i) => itemHTML(i, where)).join('') : `<li class="stage-empty">${empty}</li>`);
    })
    .join('');
}

// The expanded view of a project or goal: progress, sub-tasks, details (and any older linked notes).
function parentPanelHTML(item) {
  const p = progressOf(item);
  const linked = state.items.filter((i) => i.project === item.title);
  const order = (a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.createdAt.localeCompare(b.createdAt);
  // Sub-tasks stay in the list when ticked off (ticked, in their place), so you can see the whole plan. The done copies a
  // recurring task logs are history, not steps: they're counted in the "habit sessions" line below instead.
  const subtasks = linked.filter((i) => (i.bucket === 'task' || i.bucket === 'inbox') && !i.recurringOf).sort(order);
  const open = subtasks.filter((i) => !i.done);
  const sessionLog = linked.filter((i) => i.bucket === 'task' && i.done && i.recurringOf).sort((a, b) => b.doneAt.localeCompare(a.doneAt));
  const notes = linked.filter((i) => i.bucket === 'note').sort(newestFirst);
  const strip = Array.from({ length: 14 }, (_, n) => addDaysTo(state.today, n - 13))
    .map((d) => `<i class="${p.days.has(d) ? 'on' : ''}${d === state.today ? ' today' : ''}" title="${d}"></i>`)
    .join('');
  const opt = (v, label, cur) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`;
  const active = (item.stage ?? 'idea') === 'active';

  return `
    <div class="panel-x">
      <div class="px-stats">
        <div class="px-pct">
          <b>${p.pct === null ? '–' : `${p.pct}%`}</b> <span class="muted">${progressWord(item)}</span>
          <span class="bar wide"><i style="width:${p.pct ?? 0}%"></i></span>
        </div>
        <div class="muted">${p.invested ? `${fmtDuration(p.invested)} invested · ` : ''}${p.sessions} session${p.sessions === 1 ? '' : 's'}${p.streak ? ` · ${p.streak}-day streak` : ''}</div>
        <div class="px-strip" title="Last 14 days">${strip}</div>
      </div>

      <section class="px-section">
        <h4>Sub-tasks <span class="muted">· ${open.length} open</span>
          <button class="mini" data-action="suggest" title="Ask director for concrete next steps">Suggest steps</button></h4>
        ${subtasks.length ? `<ul class="list">${subtasks.map((i) => itemHTML(i, 'project')).join('')}</ul>` : ''}
        ${open.length ? '' : `<p class="px-empty">${active ? '<b>What’s the next step?</b> Add one small thing you could do today, or tap Suggest steps.' : subtasks.length ? 'All done.' : 'No sub-tasks yet.'}</p>`}
        <input class="px-add" data-add="task" enterkeyhint="done" placeholder="Add a sub-task… (e.g. “flashcards every day 15m”)" />
        ${sessionLog.length ? `<details class="px-done"><summary>${sessionLog.length} habit session${sessionLog.length === 1 ? '' : 's'} done</summary><ul>${sessionLog.slice(0, 30).map((i) => `<li>✓ ${esc(i.title)} <span class="muted">${dayLabel(localDay(i.doneAt))}</span></li>`).join('')}</ul></details>` : ''}
      </section>

      ${notes.length ? `<section class="px-section">
        <h4>Notes <span class="muted">· ${notes.length}</span></h4>
        <ul class="list">${notes.map((i) => itemHTML(i, 'project')).join('')}</ul>
      </section>` : ''}

      <div class="editor">
        ${renameBoxHTML(item)}
        <textarea data-field="details" placeholder="Details...">${esc(item.details)}</textarea>
        <div class="fields">
          <input type="date" data-field="due" value="${esc(item.due || '')}" title="Target date" />
          <button class="mini danger" data-action="delete">Delete</button>
        </div>
      </div>
    </div>`;
}

// Uncategorised items first with no heading, then a heading per category; sort order is kept within each.
function groupedHTML(items, where) {
  const loose = items.filter((i) => !i.category);
  const groups = new Map();
  for (const item of items) {
    if (!item.category) continue;
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
  }
  return (
    loose.map((i) => itemHTML(i, where)).join('') +
    [...groups]
      .map(([key, group]) =>
        `<li class="group-head" data-category="${esc(key)}">${esc(key)} <span class="muted">· ${group.length}</span></li>` +
        group.map((i) => itemHTML(i, where)).join(''))
      .join('')
  );
}

// Upcoming tasks under a heading per date (a recurring task shows on its next occurrence).
function upcomingHTML(items) {
  let html = '';
  let current = null;
  for (const item of items) {
    if (item.due !== current) {
      current = item.due;
      const n = items.filter((i) => i.due === current).length;
      html += `<li class="day-head">${current ? dayLabel(current) : 'No date'} <span class="muted">· ${n}</span></li>`;
    }
    html += itemHTML(item, 'upcoming');
  }
  return html;
}

// Done items grouped under a heading per day they were completed.
function historyHTML(items) {
  let html = '';
  let current = null;
  const when = (i) => i.doneAt || i.binned;
  for (const item of items) {
    const day = localDay(when(item));
    if (day !== current) {
      current = day;
      const same = items.filter((i) => localDay(when(i)) === day);
      const bins = same.filter((i) => i.binned).length;
      html += `<li class="day-head">${dayLabel(day)} <span class="muted">· ${same.length - bins} done${bins ? ` · ${bins} binned` : ''}</span></li>`;
    }
    html += item.binned ? binnedRowHTML(item) : itemHTML(item, 'done');
  }
  return html;
}

// A deleted item in History: greyed, labelled "binned", with a Restore button.
const binnedRowHTML = (item) => `<li class="item done binned" data-binned="${esc(item.id)}">
    <div class="row">
      <div class="text"><span class="title">${esc(item.title)}</span></div>
      <span class="meta"><span class="badge binned-tag">binned</span></span>
      <span class="actions"><button class="mini" data-unbin="${esc(item.id)}" title="Put it back where it was">Restore</button></span>
    </div>
  </li>`;

$('#bucket-list').addEventListener('click', (e) => {
  const id = e.target.closest('[data-unbin]')?.dataset.unbin;
  const entry = id && state.binned.find((i) => i.id === id);
  if (!entry) return;
  const { binned, ...item } = entry;
  queue({ type: 'restore', items: [item], remove: [] });
  $('#sorted').innerHTML = `<span class="chip">Restored: ${esc(item.title)}</span>`;
});

function render() {
  // Re-rendering mid-drag would yank the row out from under the finger; catch up once it's dropped.
  if (drag || calDrag) return;
  // Background refreshes mustn't wipe a half-typed sub-task or note: remember the focused add box and restore it.
  const active = document.activeElement?.closest?.('.px-add');
  const keep = active && { id: active.closest('.item').dataset.id, add: active.dataset.add, value: active.value, pos: active.selectionStart };
  renderLists();
  renderReviewButton();
  renderNoteModal();
  // The review shows live tasks: redraw it when they change (not while a name is being typed there).
  if (rv?.phase === 'result' && reviewOpen() && !document.activeElement?.closest?.('#review .inline-title, #review textarea')) renderReview();
  if (keep) {
    const el = document.querySelector(`.item[data-id="${keep.id}"] .px-add[data-add="${keep.add}"]`);
    if (el) {
      el.value = keep.value;
      el.focus();
      el.setSelectionRange(keep.pos, keep.pos);
    }
  }
}

function renderLists() {
  renderSettingsMenu();
  const ram = ramItems();
  const overdue = overdueItems();
  const open = ram.length + overdue.length;
  const calView = state.ramView === 'calendar';
  for (const b of document.querySelectorAll('#ram-view [data-view]')) b.classList.toggle('active', b.dataset.view === (calView ? 'calendar' : 'list'));
  $('#ram-list').hidden = calView;
  $('#ram-cal').hidden = !calView;
  if (calView) $('#ram-cal').innerHTML = calendarHTML(ram);
  else $('#ram-list').innerHTML = ramSectionsHTML(ram);
  $('#ram-empty').hidden = calView || open > 0;
  // Everything ticked off is a win worth saying, not an empty list.
  const finished = state.items.some((i) => i.bucket === 'task' && i.done && i.doneAt && localDay(i.doneAt) === state.today);
  $('#ram-empty').innerHTML = finished
    ? 'All done for today ✓ Pull more in from the Backlog with <b>→ Today</b>, or open <b>Review</b>.'
    : 'Nothing loaded for today. Pull tasks in from the Backlog with <b>→ Today</b>.';
  const load = $('#ram-load');
  const openRam = ram.filter((i) => !i.done);
  // The hour count is everything in today: time-blocked tasks (30m if no length is set) plus the length of the atomic ones.
  const total = openRam.reduce((sum, i) => sum + (isBlocked(i) ? blockLength(i) : i.duration || 0), 0);
  const atomic = openRam.filter((i) => !isBlocked(i)).length;
  // Overloaded = time-blocked tasks that can't be fitted onto the calendar today.
  const { overflow } = planDay(openRam.filter(isBlocked), todaysEvents());
  load.textContent =
    [total && `${fmtDuration(total)} total`, atomic && `${atomic} short`].filter(Boolean).join(' · ') +
    (overloadInfo() ? ' · overloaded: over 8h, push some back' : overflow.length ? ` · overloaded: ${overflow.length} won't fit` : '');
  load.classList.toggle('over', overflow.length > 0 || Boolean(overloadInfo()));
  const groupable = state.items.some((i) => i.bucket === 'task' && !i.done && !i.project && !i.categoryLocked && (!i.category || i.categoryAuto));
  for (const b of document.querySelectorAll('.group-btn')) b.hidden = !groupable;

  const upcoming = bucketItems('upcoming');
  const count = (key) =>
    key === 'ram' ? open : key === 'done' ? '' : bucketItems(key).length + (key === 'task' ? upcoming.length : 0);
  const tabs = tabOrder().filter((t) => (!t.narrowOnly || !wide.matches) && (!t.hideEmpty || count(t.key) || state.tab === t.key));
  if (!tabs.some((t) => t.key === state.tab)) state.tab = wide.matches ? 'task' : 'ram';
  document.body.dataset.tab = state.tab;
  if (!tabHold?.dragging) $('#tabs').innerHTML = tabs
    .map((t) => `<button data-tab="${t.key}" class="${t.key === state.tab ? 'active' : ''}" style="--kc:${KIND[t.key].color}" title="Hold and drag to reorder">${KIND[t.key].icon}${t.label}<span class="count">${count(t.key) || ''}</span></button>`)
    .join('');
  $('#storage-tools').hidden = state.tab !== 'task' || !groupable;
  $('#history-tools').hidden = state.tab !== 'done' || !(state.items.some((i) => i.done) || state.binned.length);
  // Show-all / projects / goals switch: only worth having when both kinds exist.
  const kinds = new Set(state.items.filter((i) => isParentItem(i) && !i.done).map((i) => i.bucket));
  $('#project-tools').hidden = state.tab !== 'project' || kinds.size < 2;
  for (const b of $('#project-tools').querySelectorAll('[data-parent]')) b.classList.toggle('active', b.dataset.parent === state.parentFilter);

  const list = state.tab === 'ram' ? [] : bucketItems(state.tab);
  $('#bucket-list').innerHTML =
    state.tab === 'done' ? historyHTML(list)
    : state.tab === 'task' ? groupedHTML(list, 'task')
    : state.tab === 'project' ? stagesHTML(list, state.tab)
    : state.tab === 'note' ? notesBoardHTML(list)
    : list.map((i) => itemHTML(i, state.tab)).join('');
  $('#bucket-list').classList.toggle('keep', state.tab === 'note');
  // The Backlog ends with its own Upcoming area: dated and recurring tasks, outside the draggable list.
  const showUpcoming = state.tab === 'task' && upcoming.length > 0;
  $('#upcoming').hidden = !showUpcoming;
  $('#upcoming').innerHTML = showUpcoming
    ? `<h3 class="section-head">${groupTitle(KIND.upcoming.icon, 'Upcoming')} <span class="muted">· ${upcoming.length}</span></h3>
       <ul class="list">${upcomingHTML(upcoming)}</ul>`
    : '';
  $('#bucket-empty').hidden = list.length > 0 || showUpcoming || state.tab === 'note';
  $('#bucket-empty').textContent = EMPTY_TEXT[state.tab] || 'Nothing here yet.';
  $('#ram h2 .muted').textContent = `${new Date(`${state.today}T00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })}`;
}

const EMPTY_TEXT = {
  task: 'No undated tasks. Dump one below and it lands here.',
  project: 'No projects or goals yet. Dump an idea below.',
  note: 'No notes yet.',
  done: 'Nothing finished yet.',
  inbox: 'Inbox is empty.',
};

// ---------- dumping ----------

// Bulk deletes and LLM-only actions run against the server's copy, so they need a connection and an empty outbox.
async function ensureSynced(what) {
  await flush();
  if (state.offline || outbox.length) {
    $('#sorted').innerHTML = `<span class="chip warn">${what} needs a connection. Try again when you're back online.</span>`;
    return false;
  }
  return true;
}

async function clearTasks() {
  if (!(await ensureSynced('Clearing tasks'))) return;
  const n = state.items.filter((i) => i.bucket === 'task' && !i.done).length;
  if (!n) {
    $('#sorted').innerHTML = '<span class="chip">No tasks to clear</span>';
    return;
  }
  if (!confirm(`Delete all ${n} unfinished task${n === 1 ? '' : 's'} (Today + Backlog)?\nHistory, projects, goals and notes are kept. You can undo for 10 seconds.`)) return;
  const before = snapshot();
  const { deleted } = await api('/api/clear-tasks', { method: 'POST' });
  $('#dump-input').value = '';
  await load();
  $('#sorted').innerHTML = `<span class="chip">Cleared ${deleted} task${deleted === 1 ? '' : 's'}</span>`;
  offerUndo(revertTo(before));
}

async function clearEverything() {
  if (!(await ensureSynced('Clearing everything'))) return;
  const n = state.items.length;
  if (!n) {
    $('#sorted').innerHTML = '<span class="chip">Nothing to clear</span>';
    return;
  }
  if (!confirm(`Delete everything: all ${n} item${n === 1 ? '' : 's'}, including projects, goals, notes, Inbox and History? You can undo for 10 seconds.`)) return;
  const before = snapshot();
  const { deleted } = await api('/api/clear-everything', { method: 'POST' });
  $('#dump-input').value = '';
  await load();
  $('#sorted').innerHTML = `<span class="chip">Cleared everything (${deleted} item${deleted === 1 ? '' : 's'})</span>`;
  offerUndo(revertTo(before));
}

async function clearHistory() {
  if (!(await ensureSynced('Clearing history'))) return;
  const gone = [...state.items.filter((i) => i.done), ...state.binned.map(({ binned, ...rest }) => rest)].map((i) => structuredClone(i));
  const n = gone.length;
  if (!n) {
    $('#sorted').innerHTML = '<span class="chip">History is already empty</span>';
    return;
  }
  const bins = state.binned.length;
  if (!confirm(`Delete all ${n} item${n === 1 ? '' : 's'} from History (finished${bins ? ` and ${bins} binned` : ''})?\nProject and goal progress, time invested and streaks are worked out from the finished ones, so they'll reset. You can undo for 10 seconds.`)) return;
  const { deleted } = await api('/api/clear-history', { method: 'POST' });
  await load();
  $('#sorted').innerHTML = `<span class="chip">Cleared history (${deleted} item${deleted === 1 ? '' : 's'})</span>`;
  offerUndo(() => ({ items: gone, remove: [] }));
}
$('#clear-history').addEventListener('click', clearHistory);

// Dumps go into the Inbox instantly; the server sorts them in the background (or once back online).
let shopAtDump = 0; // shopping list length when the last dump was sent: if it grew, the dump was things to buy
function dump() {
  const input = $('#dump-input');
  const text = input.value.trim();
  if (!text) return;
  if (/^clear all tasks[.!]*$/i.test(text)) return clearTasks();
  if (/^clear everything[.!]*$/i.test(text)) return clearEverything();
  if (!extractCategory(text).text) {
    $('#sorted').innerHTML = '<span class="chip warn">Add some text before the /category</span>';
    return;
  }
  shopAtDump = shoppingList().length;
  queue({ type: 'dump', itemId: crypto.randomUUID(), text });
  input.value = '';
  fitComposer();
  $('#sorted').innerHTML = `<span class="chip">Saved to Inbox${state.offline ? ', will sort when back online' : ', sorting…'}</span>`;
  input.focus();
}

$('#dump-btn').addEventListener('click', dump);
$('#dump-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    dump();
  }
});

// ✨ Suggest steps: director proposes concrete sub-tasks for a project/goal (added to it; delete any you don't want).
async function suggestSteps(parent, btn) {
  if (!(await ensureSynced('Suggesting steps'))) return;
  btn.disabled = true;
  btn.textContent = 'Thinking…';
  try {
    const before = snapshot();
    const { created } = await api(`/api/items/${parent.id}/suggest`, { method: 'POST', headers: keyHeader() });
    await load();
    $('#sorted').innerHTML = `<span class="chip">Added ${created.length} suggested step${created.length === 1 ? '' : 's'} to ${esc(parent.title)}</span>`;
    if (created.length) offerUndo(revertTo(before));
  } catch (err) {
    $('#sorted').innerHTML = `<span class="chip warn">Couldn't suggest steps: ${esc(err.message)}</span>`;
    render();
  }
}

// Adding a sub-task or note inside a project/goal (Enter). Sub-tasks go through director like a dump, so
// "flashcards every day 15m" becomes a daily 15-minute task; notes are saved as typed.
document.querySelector('main').addEventListener('keydown', (e) => {
  const input = e.target.closest('.px-add');
  if (!input || e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  const text = input.value.trim();
  const parent = state.items.find((i) => i.id === input.closest('.item').dataset.id);
  if (!text || !parent) return;
  input.value = '';
  queue({ type: 'dump', itemId: crypto.randomUUID(), text, parent: parent.title, as: input.dataset.add });
  render();
  document.querySelector(`.item[data-id="${parent.id}"] .px-add[data-add="${input.dataset.add}"]`)?.focus();
});

// ✨ Split: a task carried over for days is replaced by smaller steps (the first stays in today).
async function splitTask(item, btn) {
  if (!(await ensureSynced('Splitting'))) return;
  btn.disabled = true;
  btn.textContent = 'Splitting…';
  try {
    const before = snapshot();
    const { created } = await api(`/api/items/${item.id}/split`, { method: 'POST', headers: keyHeader() });
    await load();
    $('#sorted').innerHTML = `<span class="chip">Split “${esc(item.title)}” into ${created.length} steps: first one's in today, the rest are in the Backlog</span>`;
    offerUndo(revertTo(before));
  } catch (err) {
    $('#sorted').innerHTML = `<span class="chip warn">Couldn't split: ${esc(err.message)}</span>`;
    render();
  }
}

// Retry auto-sorting an Inbox item (e.g. after adding an API key).
async function sortInboxItem(id, btn) {
  if (!(await ensureSynced('Sorting'))) return;
  btn.disabled = true;
  btn.textContent = 'Sorting...';
  try {
    const before = snapshot();
    const { created } = await api(`/api/items/${id}/sort`, { method: 'POST', headers: keyHeader() });
    await load();
    $('#sorted').innerHTML = created.map((i) => sortedChipHTML(state.items.find((x) => x.id === i.id) ?? i)).join('');
    offerUndo(revertTo(before));
  } catch (err) {
    $('#sorted').innerHTML = `<span class="chip warn">Couldn't sort: ${esc(err.message)}</span>`;
    render();
  }
}

const autoGroup = async (btn) => {
  if (!(await ensureSynced('Auto-group'))) return;
  btn.disabled = true;
  btn.textContent = 'Grouping...';
  try {
    const before = snapshot();
    const { updated, categories } = await api('/api/auto-group', { method: 'POST', headers: keyHeader() });
    await load();
    $('#sorted').innerHTML = `<span class="chip">${
      updated ? `Regrouped ${updated} task${updated === 1 ? '' : 's'}${categories.length ? ` (${categories.map(esc).join(', ')})` : ''}` : 'Groups already up to date'
    }</span>`;
    if (updated) offerUndo(revertTo(before));
  } catch (err) {
    $('#sorted').innerHTML = `<span class="chip warn">Couldn't auto-group: ${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Auto-group';
  }
};
for (const b of document.querySelectorAll('.group-btn')) b.addEventListener('click', () => autoGroup(b));

$('#sorted').addEventListener('click', (e) => {
  const goto = e.target.closest('[data-goto]');
  if (!goto) return;
  state.tab = goto.dataset.goto;
  render();
  scrollTo({ top: 0, behavior: 'smooth' });
});

// ---------- item interactions (event delegation) ----------

// ---------- reorder tabs: hold a tab, then drag ----------
// Touch needs the hold: a quick swipe still scrolls the tab strip. Only the tabs showing right now take part;
// the others keep their places in the saved order.
const HOLD_MS = 450;
let tabHold = null;
let lastTabDrag = 0;

$('#tabs').addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('[data-tab]');
  if (!btn || tabHold || (e.pointerType === 'mouse' && e.button !== 0)) return;
  tabHold = { btn, pointerId: e.pointerId, x: e.clientX, y: e.clientY, grab: 0, dragging: false };
  tabHold.timer = setTimeout(() => startTabDrag(), HOLD_MS);
});

function startTabDrag() {
  const h = tabHold;
  const rect = h.btn.getBoundingClientRect();
  h.dragging = true;
  h.grab = h.x - rect.left;
  h.btn.classList.add('dragging');
  h.startOrder = [...$('#tabs').querySelectorAll('[data-tab]')].map((b) => b.dataset.tab).join();
  navigator.vibrate?.(12);
  requestAnimationFrame(tabDragFrame);
}

// Keeps the held tab under the pointer, swaps it past the tabs it crosses, and scrolls the strip near its edges.
function tabDragFrame() {
  const h = tabHold;
  if (!h?.dragging) return;
  const strip = $('#tabs');
  const sr = strip.getBoundingClientRect();
  if (h.x < sr.left + 40) strip.scrollLeft -= 8;
  else if (h.x > sr.right - 40) strip.scrollLeft += 8;
  h.btn.style.transform = '';
  const others = [...strip.querySelectorAll('[data-tab]')].filter((b) => b !== h.btn);
  const before = others.find((b) => {
    const r = b.getBoundingClientRect();
    return h.x < r.left + r.width / 2;
  });
  if (before ? h.btn.nextElementSibling !== before : strip.lastElementChild !== h.btn) strip.insertBefore(h.btn, before ?? null);
  const r = h.btn.getBoundingClientRect();
  h.btn.style.transform = `translateX(${h.x - h.grab - r.left}px)`;
  requestAnimationFrame(tabDragFrame);
}

function cancelTabHold() {
  if (!tabHold) return;
  clearTimeout(tabHold.timer);
  tabHold = null;
}

function endTabDrag(e) {
  if (!tabHold || e.pointerId !== tabHold.pointerId) return;
  const { btn, dragging, startOrder } = tabHold;
  cancelTabHold();
  if (!dragging) return;
  btn.classList.remove('dragging');
  btn.style.transform = '';
  const shown = [...$('#tabs').querySelectorAll('[data-tab]')].map((b) => b.dataset.tab);
  // Held but never moved to a new place: that's just a slow click, so let it through.
  if (shown.join() === startOrder) return; // (no re-render: that would replace the button before its click arrives)
  lastTabDrag = Date.now(); // the click that follows a real drag must not switch tabs
  const full = tabOrder().map((t) => t.key).filter((k) => k !== 'inbox');
  // The shown tabs take their new order within the slots they already occupy.
  const queue = shown.filter((k) => k !== 'inbox');
  const slots = new Set(queue);
  const order = full.map((k) => (slots.has(k) ? queue.shift() : k));
  localStorage.setItem(TAB_ORDER_KEY, JSON.stringify(order));
  syncPrefs();
  render();
}

document.addEventListener('pointermove', (e) => {
  const h = tabHold;
  if (!h || e.pointerId !== h.pointerId) return;
  if (h.dragging) {
    h.x = e.clientX;
  } else if (Math.hypot(e.clientX - h.x, e.clientY - h.y) > 8) {
    cancelTabHold(); // moved before the hold finished: it's a swipe or a click-drag, not a reorder
  }
});
document.addEventListener('pointerup', endTabDrag);
document.addEventListener('pointercancel', (e) => {
  if (tabHold && e.pointerId === tabHold.pointerId) {
    tabHold.btn.classList.remove('dragging');
    tabHold.btn.style.transform = '';
    cancelTabHold();
    render();
  }
});
// Once a tab is held, the finger must move the tab, not scroll the page.
document.addEventListener('touchmove', (e) => { if (tabHold?.dragging) e.preventDefault(); }, { passive: false });
$('#tabs').addEventListener('contextmenu', (e) => e.preventDefault());
$('#tabs').addEventListener('click', (e) => {
  if (Date.now() - lastTabDrag < 400) e.stopPropagation();
}, true);

$('#project-tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-parent]');
  if (!b) return;
  state.parentFilter = b.dataset.parent;
  localStorage.setItem(PARENT_FILTER_KEY, state.parentFilter);
  syncPrefs();
  render();
});

$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  state.tab = b.dataset.tab;
  render();
  scrollTo({ top: 0 });
});

document.querySelector('main').addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  const li = e.target.closest('.item');
  if (!el || !li) return;
  const id = li.dataset.id;
  const item = state.items.find((i) => i.id === id);
  switch (el.dataset.action) {
    case 'toggle': return item.done ? update(id, { done: false }) : tickOff(item);
    case 'sort': return sortInboxItem(id, el);
    case 'pin': return update(id, { pinned: state.today });
    case 'unpin': return update(id, { pinned: null });
    case 'keep':
    case 'later': {
      const before = snapshot();
      const keep = el.dataset.action === 'keep';
      // "later" also clears the missed date: otherwise it would still be overdue in the Backlog and come straight back.
      update(id, keep ? { due: state.today } : { pinned: null, due: null });
      $('#sorted').innerHTML = `<span class="chip">“${esc(item.title)}” ${keep ? 'moved to today' : 'pushed to the Backlog'}</span>`;
      return offerUndo(revertTo(before));
    }
    case 'skip': return update(id, { skip: true });
    case 'unslot': return update(id, item.time ? { time: null } : { slot: null });
    case 'suggest': return suggestSteps(item, el);
    case 'split': return splitTask(item, el);
    case 'delete': return remove(id);
    case 'edit':
      state.editing = id;
      render();
      // render() replaced the row, so look the input up again.
      {
        // Put the cursor at the end of the name (not the whole name selected), ready to add to it.
        const input = document.querySelector(`.item[data-id="${id}"] .inline-title`);
        if (!input) return;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        return;
      }
    case 'expand':
      state.expanded.has(id) ? state.expanded.delete(id) : state.expanded.add(id);
      return render();
  }
});

document.querySelector('main').addEventListener('change', (e) => {
  const field = e.target.dataset.field;
  const li = e.target.closest('.item');
  if (!field || !li) return;
  let value = e.target.value;
  if (field === 'category') value = value.trim().replace(/^\//, '').replace(/\s+/g, ' ').toLowerCase() || null;
  if (field === 'due' || field === 'project' || field === 'time' || field === 'area') value = value || null;
  // A date box fires 'change' as soon as the typed year is valid (0002, 0020...): wait for a real year before saving.
  if (e.target.type === 'date' && value && Number(value.slice(0, 4)) < 1000) return;
  if (field === 'title' && !value.trim()) return render();
  if (field === 'deadline') return update(li.dataset.id, { deadline: e.target.checked });
  update(li.dataset.id, { [field]: value });
});

// ---------- inline amend (click a title, edit it or add a note) ----------

const FIELD_LABEL = { title: 'renamed', bucket: 'moved', priority: 'priority', due: 'due date', deadline: 'deadline', pinned: 'today', project: 'project', tags: 'tags', done: 'done', time: 'time', area: 'priority area' };

// The new text shows straight away; the server's LLM then picks out property changes ("note", "task p1 tmrw", ...).
function saveInline(li, box) {
  // The box on the row (tap the name) is only live while that row is being edited; the one in an expanded task is always live.
  const onRow = Boolean(box.closest('.row'));
  if (onRow) {
    if (state.editing !== li.dataset.id) return;
    state.editing = null;
  }
  const item = state.items.find((i) => i.id === li.dataset.id);
  const input = box.querySelector('.inline-title');
  const text = input.value.trim();
  if (!text || text === item.title) {
    input.value = item.title;
    return onRow ? render() : undefined;
  }
  amendSnapshots.set(item.id, { original: JSON.parse(JSON.stringify(item)), all: isParentItem(item) ? snapshot() : null });
  queue({ type: 'amend', itemId: item.id, text });
}

// The items before each amend, so its result pill can offer Undo (only for amends made since the app opened).
const amendSnapshots = new Map();

function showAmendResult(updated, changed, warning) {
  const what = changed
    .filter((k) => k !== 'priority' || hasPriority(updated))
    .map((k) => FIELD_LABEL[k] || k)
    .join(', ') || 'no changes';
  $('#sorted').innerHTML =
    `<span class="chip">${esc(updated.title)} → ${destTag(updated)}${priorityText(updated)} · ${esc(what)}</span>` +
    (warning ? `<span class="chip warn">Couldn't read changes (${esc(warning)}), renamed only</span>` : '');
  const before = amendSnapshots.get(updated.id);
  amendSnapshots.delete(updated.id);
  if (before && changed.length) offerUndo(before.all ? revertTo(before.all) : () => ({ items: [before.original], remove: [] }));
}

document.querySelector('main').addEventListener('keydown', (e) => {
  const box = e.target.closest('.inline-edit');
  const li = box && box.closest('.item');
  if (!li) return;
  const onRow = Boolean(box.closest('.row'));
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    // In an expanded task, leaving the box saves it (focusout below), exactly once.
    if (onRow) saveInline(li, box);
    else e.target.blur();
  } else if (e.key === 'Escape') {
    if (onRow) {
      state.editing = null;
      render();
    } else {
      e.target.value = state.items.find((i) => i.id === li.dataset.id)?.title ?? e.target.value;
      e.target.blur();
    }
  }
});

// Save when focus leaves the inline editor (but not when moving between its two inputs).
document.querySelector('main').addEventListener('focusout', (e) => {
  const box = e.target.closest('.inline-edit');
  if (box && !box.contains(e.relatedTarget)) saveInline(box.closest('.item'), box);
});

// ---------- calendar view of Today ----------
// Today's events (from the connected calendar) with Today's tasks fitted into the free gaps, in Today order.

const RAM_VIEW_KEY = 'braindump.ramView';
const ICS_KEY = 'braindump.ics';
state.ramView = localStorage.getItem(RAM_VIEW_KEY) || 'list';

// The timeline starts at the wake-up time set in Settings (08:00 if none), rounded down to the hour; earlier events or tasks stretch it.
const dayStart = () => Math.floor((wakeMinutes() ?? 8 * 60) / 60) * 60;
const DAY_END = 23 * 60;
const PLAN_START = 8 * 60; // tasks are fitted between 08:00 (or now, if later) and the cutoff set in ⚙ (22:00 by default)
const PLAN_END_KEY = 'braindump.planEnd';
const PLAN_BUFFER_KEY = 'braindump.planBuffer';
const planEnd = () => Number(localStorage.getItem(PLAN_END_KEY)) || 22 * 60;
const planBuffer = () => Number(localStorage.getItem(PLAN_BUFFER_KEY) ?? 10); // breather after each event, minutes
$('#plan-end').value = String(planEnd());
$('#plan-buffer').value = String(planBuffer());
for (const [el, key] of [[$('#plan-end'), PLAN_END_KEY], [$('#plan-buffer'), PLAN_BUFFER_KEY]]) {
  el.addEventListener('change', () => {
    localStorage.setItem(key, el.value);
    syncPrefs();
    render();
  });
}
const SNAP = 15;
const PX_PER_MIN = 1.1;

// Each calendar's last fetched .ics: { [id]: { text, at } }. Kept for offline use.
let calendarCache = (() => {
  const stored = JSON.parse(localStorage.getItem(ICS_KEY) || 'null');
  return stored && !('text' in stored) ? stored : {}; // ignore the single-calendar format from v1.4.0
})();
const parsedCalendars = new Map(); // id -> { text, events }
const calendarErrors = new Map(); // id -> message

const CAL_COLORS = ['#4dabf7', '#f783ac', '#69db7c', '#ffd43b', '#b197fc', '#ff922b'];
const calColor = (n) => CAL_COLORS[n % CAL_COLORS.length];

function saveCalendarCache() {
  try {
    localStorage.setItem(ICS_KEY, JSON.stringify(calendarCache));
  } catch {
    // Very large calendars may not fit in localStorage; they still work until the app is closed.
  }
}

// Refetches calendars more than 10 minutes old (or all of them, when forced).
let calBusy = false;
async function fetchCalendar(force = false, fresh = false) {
  const stale = state.calendars.filter((c) => force || !calendarCache[c.id] || Date.now() - calendarCache[c.id].at > 10 * 60 * 1000);
  if (!stale.length) return;
  await Promise.all(
    stale.map(async (c) => {
      try {
        const res = await fetch(`/api/calendars/${c.id}${fresh ? '?fresh=1' : ''}`, { headers: { 'x-timezone': TIME_ZONE } });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
        calendarCache[c.id] = { text: await res.text(), at: Date.now() };
        calendarErrors.delete(c.id);
      } catch (err) {
        calendarErrors.set(c.id, err.message);
      }
    }),
  );
  // Forget calendars that were removed (e.g. on another device).
  for (const id of Object.keys(calendarCache)) if (!state.calendars.some((c) => c.id === id)) delete calendarCache[id];
  saveCalendarCache();
  render();
  refreshHints();
}

// A day's events from every connected calendar, each tagged with its calendar's colour.
function eventsForDay(day) {
  return state.calendars.flatMap((c, n) => {
    const cache = calendarCache[c.id];
    if (!cache) return [];
    let parsed = parsedCalendars.get(c.id);
    if (parsed?.text !== cache.text) parsedCalendars.set(c.id, (parsed = { text: cache.text, events: parseICS(cache.text) }));
    return eventsOn(parsed.events, day, TIME_ZONE).map((e) => ({ ...e, color: calColor(n), calendar: c.name }));
  });
}
const todaysEvents = () => eventsForDay(state.today);

// ---------- ideas from the calendar ----------
// director reads the next week's events against the user's "Rules for planning" and proposes preparation tasks (e.g. pre-reading the
// day before each lecture). Add queues a dump with its event identity; acceptance is remembered across devices.
// Dismiss hides that occurrence/preparation day on this device, even if the model rephrases it.

const IDEAS_KEY = 'braindump.eventIdeas'; // { day, sig, at, list }
const IDEAS_SKIP_KEY = 'braindump.eventIdeasSkipped'; // keys of ideas added or dismissed
const IDEAS_DAYS = 7;
let ideasBusy = false;
let ideasError = '';

const readJSON = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
};

function upcomingEvents() {
  const out = [];
  for (let n = 0; n <= IDEAS_DAYS; n++) {
    const date = addDaysTo(state.today, n);
    for (const e of eventsForDay(date)) {
      if (e.free && !e.allDay) continue;
      out.push({ date, title: e.title, calendar: e.calendar, allDay: e.allDay, time: e.allDay ? '' : clock(e.start) });
    }
  }
  return out.slice(0, 80);
}

const ideasWanted = () => Boolean(profile().suggest?.trim()) && state.calendars.length > 0 && (Boolean(getKey()) || state.serverKey);

function eventIdeas() {
  if (!ideasWanted()) return [];
  const skipped = new Set([...readJSON(IDEAS_SKIP_KEY, []), ...(state.acceptedSuggestions ?? [])]);
  return (readJSON(IDEAS_KEY, null)?.list ?? []).filter((i) =>
    i.eventId && !skipped.has(i.key) && !skipped.has(suggestionScope(i)) && i.due >= state.today &&
    ![...skipped].some((key) => key.startsWith(`${i.eventDate}|${i.event}|`.toLowerCase())) &&
    !alreadyHaveSuggestion(i, [...state.items, ...state.binned]));
}

async function refreshIdeas(force = false) {
  if (ideasBusy || state.offline || !ideasWanted() || !state.calendars.every((c) => calendarCache[c.id])) return;
  const events = upcomingEvents();
  const sig = JSON.stringify([events, profile().suggest, profile().rules]);
  const prev = readJSON(IDEAS_KEY, null);
  const inst = profile().suggest;
  // New instructions always run at once; otherwise once a day, and again (at most hourly) when the events change.
  if (!force && prev?.format === 2 && prev.inst === inst) {
    if (prev.sig === sig && prev.day === state.today) return;
    if (prev.day === state.today && Date.now() - prev.at < 60 * 60 * 1000) return;
  }
  ideasBusy = true;
  ideasError = '';
  if (!typingInEditor()) render();
  try {
    await flush(); // the server reads the instructions from the synced preferences
    const data = await api('/api/event-suggestions', { method: 'POST', headers: keyHeader(), body: { events } });
    if (data.reason === 'no-instructions') throw new Error("your instructions haven't reached the server yet, try Refresh in a moment");
    localStorage.setItem(IDEAS_KEY, JSON.stringify({ format: 2, day: state.today, sig, inst, at: Date.now(), list: data.suggestions }));
  } catch (err) {
    ideasError = err.message;
    // Try again later rather than on every tick.
    localStorage.setItem(IDEAS_KEY, JSON.stringify({ ...(prev ?? { list: [] }), format: 2, day: state.today, sig, inst, at: Date.now() }));
  } finally {
    ideasBusy = false;
    if (!typingInEditor()) render();
  }
}

// ---------- heads-ups ----------
// The daily review's rule-based notes (deadlines, short tasks carried over, a full calendar) come from the
// server without a model. They share the Suggestions panel with calendar tasks and can be dismissed for the day.

const HEADS_KEY = 'braindump.headsUp.v2'; // { day, at, notes }
const HEADS_SKIP_KEY = 'braindump.headsDismissed'; // { day, notes: [text] }
let headsBusy = false;

function headsNotes() {
  const cached = readJSON(HEADS_KEY, null);
  if (!cached || cached.day !== state.today) return [];
  const skipped = readJSON(HEADS_SKIP_KEY, null);
  const gone = new Set(skipped?.day === state.today ? skipped.notes : []);
  return (cached.notes ?? []).filter((t) => !gone.has(t));
}

async function refreshHeadsUp(force = false) {
  if (headsBusy || state.offline || !state.today) return;
  const cached = readJSON(HEADS_KEY, null);
  if (!force && cached?.day === state.today && Date.now() - cached.at < 30 * 60 * 1000) return;
  headsBusy = true;
  try {
    await flush();
    const fixed = ramItems().filter((t) => isBlocked(t) && (t.time || (t.slot?.date === state.today && !t.slot.auto)));
    const { gaps } = planDay(fixed, todaysEvents());
    const { notes } = await api('/api/heads-up', { method: 'POST', body: { gaps, now: nowMinutes(), end: planEnd() } });
    localStorage.setItem(HEADS_KEY, JSON.stringify({ day: state.today, at: Date.now(), notes }));
  } catch {
    // Nothing to show is fine; it tries again later.
  } finally {
    headsBusy = false;
    if (!typingInEditor()) render();
  }
}

function refreshHints() {
  refreshIdeas().catch(() => {});
  refreshHeadsUp().catch(() => {});
}

document.querySelector('main').addEventListener('click', (e) => {
  const b = e.target.closest('[data-heads]');
  if (!b) return;
  const text = headsNotes()[Number(b.dataset.heads)];
  if (!text) return;
  const prev = readJSON(HEADS_SKIP_KEY, null);
  localStorage.setItem(HEADS_SKIP_KEY, JSON.stringify({ day: state.today, notes: [...(prev?.day === state.today ? prev.notes : []), text] }));
  render();
});

const REFRESH_ICON = svg('<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.6v2.7h-2.7"/>');

// One Suggestions panel: preparation tasks and practical warnings together, or a quiet all-clear.
function hintsHTML() {
  const ideas = eventIdeas();
  const notes = headsNotes();
  const busy = ideasBusy || headsBusy;
  const when = (d) => (d === state.today ? 'today' : d === addDaysTo(state.today, 1) ? 'tomorrow' : new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));
  const rows = ideas.map((i) => `<div class="hint-row"><span class="hint-text"><b>${esc(i.title)}</b> <span class="muted">due ${when(i.due)}${i.duration ? ` · ${i.duration}m` : ''}${i.reason ? ` · ${esc(i.reason)}` : ''}</span></span>
        <span class="hint-btns"><button type="button" class="mini add" data-idea="add" data-key="${esc(i.key)}">Add</button><button type="button" class="mini x" data-idea="skip" data-key="${esc(i.key)}" aria-label="Dismiss" title="Dismiss">×</button></span></div>`)
    .concat(notes.map((t, n) => `<div class="hint-row"><span class="hint-text">${esc(t)}</span><span class="hint-btns"><button type="button" class="mini x" data-heads="${n}" aria-label="Dismiss" title="Dismiss for today">×</button></span></div>`));
  const quiet = !rows.length
    ? `<p class="hint-quiet">${ideasError ? `Couldn't check your calendar: ${esc(ideasError)}` : busy ? 'Checking…' : ideasWanted() ? 'All clear: nothing to suggest or flag right now.' : 'All clear. Add instructions in Settings → Task suggestions to get ideas from your calendar.'}</p>`
    : ideasError ? `<p class="hint-quiet">Couldn't check your calendar: ${esc(ideasError)}</p>` : '';
  return `<div class="hints"><div class="hints-head"><h3>Suggestions</h3><button type="button" class="hints-refresh${busy ? ' spin' : ''}" data-idea="refresh" ${busy ? 'disabled' : ''} aria-label="Refresh" title="Check again">${REFRESH_ICON}</button></div>${rows.join('')}${quiet}</div>`;
}

document.querySelector('main').addEventListener('click', (e) => {
  const b = e.target.closest('[data-idea]');
  if (!b) return;
  if (b.dataset.idea === 'refresh') return void (refreshIdeas(true), refreshHeadsUp(true));
  const idea = eventIdeas().find((i) => i.key === b.dataset.key);
  if (!idea) return;
  localStorage.setItem(IDEAS_SKIP_KEY, JSON.stringify([...readJSON(IDEAS_SKIP_KEY, []), suggestionScope(idea)].slice(-1000)));
  if (b.dataset.idea === 'add') {
    queue({ type: 'dump', itemId: crypto.randomUUID(), suggestion: { eventId: idea.eventId, eventDate: idea.eventDate, due: idea.due }, text: `${idea.title}${idea.duration ? ` ${idea.duration}m` : ''} due ${idea.due}${idea.priority === 1 ? ' p1' : ''}` });
  }
  render();
});

const nowMinutes = () => {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
};
const clock = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

// Tasks with a set time, or pinned where they were dropped, stay put; the rest fill the free gaps in order.
// Tasks that don't fit overflow.
function planDay(tasks, events) {
  const buffer = planBuffer();
  const end = planEnd();
  const busy = events.filter((e) => !e.allDay && !e.free).map((e) => [e.start, e.end + buffer]);
  const placed = [];
  const overflow = [];
  const flexible = [];
  for (const task of tasks) {
    const length = blockLength(task);
    const start = task.slot?.date === state.today ? task.slot.start : task.time ? toMinutes(task.time) : null;
    if (start !== null) {
      placed.push({ task, start, end: start + length, pinned: true });
      busy.push([start, start + length]);
    } else flexible.push(task);
  }
  busy.sort((a, b) => a[0] - b[0]);
  const gaps = [];
  let cursor = Math.max(PLAN_START, Math.ceil(nowMinutes() / 5) * 5);
  for (const [s, e] of busy) {
    if (s > cursor && cursor < end) gaps.push([cursor, Math.min(s, end)]);
    cursor = Math.max(cursor, e);
  }
  if (cursor < end) gaps.push([cursor, end]);
  for (const task of flexible) {
    const length = blockLength(task);
    const gap = gaps.find(([s, e]) => e - s >= length);
    if (!gap) {
      overflow.push(task);
      continue;
    }
    placed.push({ task, start: gap[0], end: gap[0] + length, pinned: false });
    gap[0] += length;
  }
  // Time still free after everything is placed.
  const free = gaps.reduce((n, [s, e]) => n + Math.max(0, e - s), 0);
  return { placed, overflow, free, gaps: gaps.filter(([s, e]) => e > s).map(([s, e]) => [s, e]) };
}

// Minutes of calendar time left today for more time-blocked tasks.
const freeMinutesToday = () => planDay(ramItems().filter((t) => !t.done && isBlocked(t)), todaysEvents()).free;

// Keeps today's time blocks honest, every minute and whenever the app opens:
// - a floating block that's about to start is locked in place, so it doesn't slide while you're doing it;
// - a block whose time is up but isn't ticked off is pushed forward to the next gap it fits;
// - a block with no room left stays in Today, listed as "Not scheduled", until the user moves it.
function maintainDay() {
  if (drag || calDrag || state.editing !== null || state.today !== localToday()) return;
  const now = nowMinutes();
  const blocked = () => ramItems().filter((t) => !t.done && isBlocked(t));
  for (const t of blocked()) {
    if (t.slot?.date === state.today && now >= t.slot.start + blockLength(t)) update(t.id, { slot: null });
  }
  // Once it's past the planning cutoff nothing new is scheduled.
  if (now >= planEnd()) return;
  const { placed } = planDay(blocked(), todaysEvents());
  for (const p of placed) {
    if (!p.pinned && p.start <= now + 5) update(p.task.id, { slot: { date: state.today, start: p.start, auto: true } });
  }
}

// Side-by-side columns for blocks that overlap each other.
function layoutColumns(blocks) {
  const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end);
  let cluster = [];
  let clusterEnd = -1;
  const finish = () => {
    const cols = Math.max(...cluster.map((b) => b.col)) + 1;
    for (const b of cluster) b.cols = cols;
  };
  for (const b of sorted) {
    if (b.start >= clusterEnd && cluster.length) {
      finish();
      cluster = [];
    }
    const used = new Set(cluster.filter((c) => c.end > b.start).map((c) => c.col));
    b.col = 0;
    while (used.has(b.col)) b.col++;
    cluster.push(b);
    clusterEnd = Math.max(clusterEnd, b.end);
  }
  if (cluster.length) finish();
  return sorted;
}

// Flicking ahead: the calendar can show any of the next CAL_AHEAD days (events and what is due that day). `state.calDay` is
// only a preview: nothing about today's plan changes, and it falls back to today once that day arrives.
const CAL_AHEAD = 60;
const calDay = () => (state.calDay && state.calDay > state.today && state.calDay <= addDaysTo(state.today, CAL_AHEAD) ? state.calDay : state.today);

function calNavHTML(day) {
  const label = day === state.today ? 'Today' : day === addDaysTo(state.today, 1) ? 'Tomorrow' : new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long' });
  const date = new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `<div class="cal-nav"><span></span>
    <span class="cal-nav-mid"><button type="button" class="mini" data-calnav="-1" ${day === state.today ? 'disabled' : ''} aria-label="Previous day">${svg('<path d="M10 3.5L5.5 8l4.5 4.5"/>')}</button>
    <span class="cal-nav-day"><b>${label}</b> <span class="muted">${date}</span></span>
    <button type="button" class="mini" data-calnav="1" ${day >= addDaysTo(state.today, CAL_AHEAD) ? 'disabled' : ''} aria-label="Next day">${svg('<path d="M6 3.5L10.5 8 6 12.5"/>')}</button></span>
    <span class="cal-nav-end">${state.calendars.length ? `<button type="button" class="hints-refresh${calBusy ? ' spin' : ''}" data-calnav="refresh" ${calBusy ? 'disabled' : ''} aria-label="Refresh calendars" title="Fetch your calendars again now">${REFRESH_ICON}</button>` : ''}
    <button type="button" class="mini cal-today" data-calnav="today" ${day === state.today ? 'disabled tabindex="-1" aria-hidden="true"' : ''}>Today</button></span></div>`;
}

// A later day, read-only: its events on a timeline, with the tasks due that day (timed ones also on the timeline).
function futureDayHTML(day) {
  const events = eventsForDay(day);
  const due = state.items.filter((i) => i.bucket === 'task' && !i.done && i.due === day).sort(byDate);
  const timedTasks = due.filter((t) => t.time).map((t) => ({ title: t.title, start: toMinutes(t.time), end: toMinutes(t.time) + blockLength(t), task: true }));
  const timed = [...events.filter((e) => !e.allDay), ...timedTasks].map((e) => ({ ...e, end: Math.min(1440, e.end) }));
  const top = Math.floor(Math.min(dayStart(), ...timed.map((e) => e.start)) / 60) * 60;
  const bottom = Math.ceil(Math.max(DAY_END, ...timed.map((e) => e.end)) / 60) * 60;
  const y = (m) => (m - top) * PX_PER_MIN;
  const hours = [];
  for (let m = top; m <= bottom; m += 60) hours.push(`<div class="cal-hour" style="top:${y(m)}px"><span>${clock(m)}</span></div>`);
  const blocks = layoutColumns(timed).map((b) => {
    const short = (b.end - b.start) * PX_PER_MIN < 38 ? ' short' : '';
    const pos = `top:${y(b.start)}px;height:${Math.max(18, (b.end - b.start) * PX_PER_MIN - 2)}px;left:calc(${(b.col / b.cols) * 100}% + 2px);width:calc(${100 / b.cols}% - 4px)`;
    return `<div class="cal-event${b.free ? ' free' : ''}${short}" style="${pos};--cc:${b.task ? 'var(--accent)' : b.color}"><b>${esc(b.title)}</b><span>${clock(b.start)}–${clock(b.end)}${b.task ? ' · task' : ''}</span></div>`;
  });
  const allDay = events.filter((e) => e.allDay);
  const note = !state.calendars.length ? '<p class="cal-note">Connect Google Calendar in Settings to see your events here.</p>' : state.calendars.some((c) => !calendarCache[c.id]) ? '<p class="cal-note">Loading calendar…</p>' : '';
  return `${calNavHTML(day)}${note}
    ${allDay.length ? `<div class="cal-allday">${allDay.map((e) => `<span style="--cc:${e.color}" title="${esc(e.calendar)}">${esc(e.title)}</span>`).join('')}</div>` : ''}
    <div class="cal-grid" style="height:${(bottom - top) * PX_PER_MIN}px" data-top="${top}">${hours.join('')}${blocks.join('')}</div>
    ${due.length ? `<h3 class="section-head">Due this day <span class="muted">· ${due.length}</span></h3><ul class="list">${due.map((i) => itemHTML(i, 'upcoming')).join('')}</ul>` : '<p class="empty">No tasks due this day.</p>'}`;
}

function calendarHTML(ram) {
  const day = calDay();
  if (day !== state.today) return futureDayHTML(day);
  const events = todaysEvents();
  const open = ram.filter((i) => !i.done);
  const atomic = open.filter((i) => !isBlocked(i));
  const { placed, overflow } = planDay(open.filter(isBlocked), events);
  const timed = events.filter((e) => !e.allDay);
  const top = Math.floor(Math.min(dayStart(), ...timed.map((e) => e.start), ...placed.map((p) => p.start)) / 60) * 60;
  const bottom = Math.ceil(Math.max(DAY_END, ...timed.map((e) => e.end), ...placed.map((p) => p.end)) / 60) * 60;
  const y = (m) => (m - top) * PX_PER_MIN;

  const blocks = layoutColumns([
    ...timed.map((e) => ({ ...e, kind: 'event' })),
    ...placed.map((p) => ({ ...p, kind: 'task' })),
  ]);
  const pos = (b) =>
    `top:${y(b.start)}px;height:${Math.max(18, (b.end - b.start) * PX_PER_MIN - 2)}px;` +
    `left:calc(${(b.col / b.cols) * 100}% + 2px);width:calc(${100 / b.cols}% - 4px)`;

  const hours = [];
  for (let m = top; m <= bottom; m += 60) hours.push(`<div class="cal-hour" style="top:${y(m)}px"><span>${clock(m)}</span></div>`);

  const blockHTML = (b) => {
    if (b.kind === 'event') {
      const short = (b.end - b.start) * PX_PER_MIN < 38 ? ' short' : '';
      return `<div class="cal-event${b.free ? ' free' : ''}${short}" style="${pos(b)};--cc:${b.color}" title="${esc(b.title)} (${esc(b.calendar)})"><b>${esc(b.title)}</b><span>${clock(b.start)}–${clock(b.end)}</span></div>`;
    }
    const t = b.task;
    // Blocks under ~35 minutes are too short for two lines: title and time share one.
    const short = (b.end - b.start) * PX_PER_MIN < 38 ? ' short' : '';
    const current = b.start <= nowMinutes() && nowMinutes() < b.end ? ' current' : '';
    const time = `${clock(b.start)} · ${fmtDuration(blockLength(t))}`;
    return `<div class="item cal-task${short}${current}" data-id="${t.id}" ${hasPriority(t) ? `data-p="${t.priority}"` : ''} style="${pos(b)}">
      <input type="checkbox" data-action="toggle" />
      <span class="cal-title" data-time="${time}">${esc(t.title)}</span>
      <span class="cal-time">${time}</span>
      ${t.time || (b.pinned && !t.slot.auto) ? '<button class="cal-unpin" data-action="unslot" title="Stop pinning to this time" aria-label="Unpin time">×</button>' : ''}
      <span class="cal-grip" title="Drag to a time">⠿</span>
    </div>`;
  };

  const now = nowMinutes();
  const nowLine = now >= top && now <= bottom ? `<div class="cal-now" style="top:${y(now)}px"></div>` : '';
  const allDay = events.filter((e) => e.allDay);
  const failed = state.calendars.filter((c) => calendarErrors.has(c.id));
  const note = !state.calendars.length
    ? '<p class="cal-note">Connect Google Calendar in Settings to see your events here.</p>'
    : failed.length
      ? `<p class="cal-note warn">Couldn't refresh ${failed.map((c) => `“${esc(c.name)}”`).join(', ')} (${esc(calendarErrors.get(failed[0].id))}). Showing the last copy.</p>`
      : state.calendars.some((c) => !calendarCache[c.id])
        ? '<p class="cal-note">Loading calendar…</p>'
        : '';

  return `${calNavHTML(state.today)}${overdueHTML()}${overloadHTML()}${hintsHTML()}${note}
    ${allDay.length ? `<div class="cal-allday">${allDay.map((e) => `<span style="--cc:${e.color}" title="${esc(e.calendar)}">${esc(e.title)}</span>`).join('')}</div>` : ''}
    <div class="cal-grid" style="height:${(bottom - top) * PX_PER_MIN}px" data-top="${top}">
      ${hours.join('')}${blocks.map(blockHTML).join('')}${nowLine}
    </div>
    ${atomic.length ? `<h3 class="section-head">${groupTitle(BOLT_ICON, 'Short tasks')} <span class="muted">· ${atomic.length} · &lt; 30m</span></h3><ul class="list" data-list="ram">${atomic.map((i) => itemHTML(i, 'ram')).join('')}</ul>` : ''}
    ${overflow.length ? `<h3 class="section-head">Not scheduled <span class="muted">· ${overflow.length} · no room left today</span></h3><ul class="list" data-list="ram">${overflow.map((i) => itemHTML(i, 'ram')).join('')}</ul>` : ''}
    ${!open.length && !overdueItems().length ? '<p class="empty">Nothing loaded for today. Pull tasks in from the Backlog with <b>→ Today</b>.</p>' : ''}`;
}

$('#ram-cal').addEventListener('click', (e) => {
  const b = e.target.closest('[data-calnav]');
  if (!b) return;
  const v = b.dataset.calnav;
  if (v === 'refresh') {
    if (calBusy) return;
    calBusy = true;
    render();
    fetchCalendar(true, true).finally(() => {
      calBusy = false;
      render();
    });
    return;
  }
  state.calDay = v === 'today' ? null : addDaysTo(calDay(), Number(v));
  if (state.calDay && state.calDay <= state.today) state.calDay = null;
  render();
});

$('#ram-view').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (!b) return;
  state.ramView = b.dataset.view;
  localStorage.setItem(RAM_VIEW_KEY, state.ramView);
  syncPrefs();
  if (state.ramView === 'calendar') fetchCalendar().catch(() => {});
  render();
  if (state.ramView === 'calendar') $('#ram-cal .cal-now')?.scrollIntoView({ block: 'center' });
});

// ---------- dragging tasks needs a slight hold ----------
// Touching a handle starts a short timer; the drag only begins if the pointer is still down (and hasn't wandered) when it
// ends. A brush of the handle, a tap or a scroll never moves a task. The row lights up while the hold registers.
const DRAG_HOLD_MS = 250;
const DRAG_SLOP = 8; // px the pointer may drift during the hold
let pendingHold = null;

function holdThenDrag(e, grip, begin) {
  e.preventDefault();
  const item = grip.closest('.item');
  const hold = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, item };
  // A mouse can't be mistaken for a scroll or a tap, so dragging starts at once; touch keeps the short hold.
  if (e.pointerType === 'mouse') return void begin(hold);
  item.classList.add('holding');
  hold.timer = setTimeout(() => {
    pendingHold = null;
    item.classList.remove('holding');
    if (grip.isConnected) begin(hold);
  }, DRAG_HOLD_MS);
  pendingHold = hold;
}

function cancelHold(e) {
  if (!pendingHold || (e && e.pointerId !== pendingHold.pointerId)) return;
  clearTimeout(pendingHold.timer);
  pendingHold.item.classList.remove('holding');
  pendingHold = null;
}

document.addEventListener('pointermove', (e) => {
  if (!pendingHold || e.pointerId !== pendingHold.pointerId) return;
  Object.assign(pendingHold, { x: e.clientX, y: e.clientY });
  if (Math.hypot(e.clientX - pendingHold.x0, e.clientY - pendingHold.y0) > DRAG_SLOP) cancelHold(e);
});
document.addEventListener('pointerup', cancelHold);
document.addEventListener('pointercancel', cancelHold);

// Dragging a task block pins it to a time (snapped to 15 minutes).
let calDrag = null;

document.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.cal-grip');
  if (!grip || e.button > 0 || calDrag || pendingHold) return;
  holdThenDrag(e, grip, (h) => {
    const block = grip.closest('.cal-task');
    try { grip.setPointerCapture(h.pointerId); } catch {}
    calDrag = { block, pointerId: h.pointerId, y0: h.y, scroll0: scrollY, top0: parseFloat(block.style.top) };
    block.classList.add('dragging');
    navigator.vibrate?.(10);
  });
});

document.addEventListener('pointermove', (e) => {
  if (!calDrag || e.pointerId !== calDrag.pointerId) return;
  const dy = e.clientY - calDrag.y0 + (scrollY - calDrag.scroll0);
  const snapped = Math.round(dy / PX_PER_MIN / SNAP) * SNAP * PX_PER_MIN;
  calDrag.block.style.top = `${calDrag.top0 + snapped}px`;
  if (e.clientY < 80) scrollBy(0, -10);
  else if (e.clientY > innerHeight - $('#dump').offsetHeight - 40) scrollBy(0, 10);
});

function endCalDrag(e) {
  if (!calDrag || e.pointerId !== calDrag.pointerId) return;
  const { block, top0 } = calDrag;
  calDrag = null;
  const gridTop = Number(block.closest('.cal-grid').dataset.top);
  const start = Math.round((gridTop + parseFloat(block.style.top) / PX_PER_MIN) / SNAP) * SNAP;
  if (parseFloat(block.style.top) === top0) return render(); // didn't move
  const minutes = Math.max(0, Math.min(24 * 60 - SNAP, start));
  // Dropping a block sets the task's start time (which also replaces any slot it was locked to).
  update(block.dataset.id, { time: clock(minutes) });
}

document.addEventListener('pointerup', endCalDrag);
document.addEventListener('pointercancel', (e) => {
  if (!calDrag || e.pointerId !== calDrag.pointerId) return;
  calDrag = null; // the browser took the gesture over (e.g. to scroll): not a drop
  render();
});

// Keep the "now" line and the plan current while the app is open.
setInterval(() => {
  if (document.hidden) return;
  maybeMorningReview();
  refreshHints();
  if (state.today !== localToday()) return void load().catch(() => {}); // past midnight: refresh into the new day
  maintainDay();
  if (state.ramView === 'calendar' && !typingInEditor() && calDay() === state.today) render();
}, 60 * 1000);

// ---------- drag to reorder ----------
// Pointer events rather than HTML5 drag-and-drop, which doesn't work with touch on iPhones.
// Only the ⠿ handle starts a drag, so scrolling and tapping rows keep working.

let drag = null;

document.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.grip');
  if (!grip || e.button > 0 || drag || pendingHold) return;
  holdThenDrag(e, grip, (h) => {
    const li = grip.closest('.item');
    const rect = li.getBoundingClientRect();
    // In the review sheet (blurred and scrolling) a "fixed" row is positioned against the sheet, so offset by its scroll.
    const host = li.closest('#review');
    const hr = host?.getBoundingClientRect();
    const placeholder = document.createElement('li');
    placeholder.className = 'drop-placeholder';
    placeholder.style.height = `${rect.height}px`;
    li.after(placeholder);
    Object.assign(li.style, { position: 'fixed', left: `${rect.left - (hr?.left ?? 0)}px`, top: `${rect.top - (hr?.top ?? 0) + (host?.scrollTop ?? 0)}px`, width: `${rect.width}px` });
    li.classList.add('dragging');
    try { grip.setPointerCapture(h.pointerId); } catch {}
    drag = { li, host, list: li.parentElement, placeholder, pointerId: h.pointerId, offsetY: h.y - rect.top, y: h.y, before: host ? rvVisible().map((p) => p.id) : null };
    navigator.vibrate?.(10);
    requestAnimationFrame(dragFrame);
  });
});

document.addEventListener('pointermove', (e) => {
  if (drag && e.pointerId === drag.pointerId) drag.y = e.clientY;
});

// Each frame: follow the finger, auto-scroll near the screen edges, and move the gap to where the item would land.
function dragFrame() {
  if (!drag) return;
  const { li, list, placeholder, y, host } = drag;
  if (host) {
    const hr = host.getBoundingClientRect();
    if (y < hr.top + 90) host.scrollBy(0, -12);
    else if (y > hr.bottom - 60) host.scrollBy(0, 12);
    li.style.top = `${y - drag.offsetY - hr.top + host.scrollTop}px`;
  } else {
    const bottomEdge = innerHeight - $('#dump').offsetHeight;
    if (y < 90) scrollBy(0, -12);
    else if (y > bottomEdge - 60) scrollBy(0, 12);
    li.style.top = `${y - drag.offsetY}px`;
  }

  // Anchors: open items and group headings (landing just below a heading puts the item in that group).
  const anchors = [...list.children].filter(
    (el) =>
      el !== li && el !== placeholder &&
      (el.classList.contains('group-head') || el.classList.contains('stage-empty') || (el.classList.contains('item') && !el.classList.contains('done'))),
  );
  const before = anchors.find((el) => {
    const r = el.getBoundingClientRect();
    return y < r.top + r.height / 2;
  });
  const target = before ?? list.querySelector('.item.done'); // done items in RAM always stay at the bottom
  if (target ? placeholder.nextElementSibling !== target : list.lastElementChild !== placeholder) {
    target ? list.insertBefore(placeholder, target) : list.append(placeholder);
  }
  requestAnimationFrame(dragFrame);
}

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const { li, list, placeholder, host, before } = drag;
  drag = null;
  placeholder.replaceWith(li);
  li.removeAttribute('style');
  li.classList.remove('dragging');
  if (host) return finishRvDrag(list, before);

  const ids = [...list.querySelectorAll('.item:not(.done)')].map((el) => el.dataset.id);
  const listKey = list.dataset.list === 'ram' ? 'ram' : 'main';
  const grouped = listKey === 'main' && state.tab === 'task'; // only the Backlog has category groups
  let head = null;
  for (let el = li.previousElementSibling; el; el = el.previousElementSibling) {
    if (el.classList.contains('group-head')) {
      head = el;
      break;
    }
  }
  // Projects/Goals: the section it lands in decides Active or Idea.
  // Backlog: dropping a task locks its category to the group it landed in ("none" among the loose ones).
  const move = head?.dataset.stage
    ? { id: li.dataset.id, stage: head.dataset.stage }
    : grouped
      ? { id: li.dataset.id, category: head?.dataset.category ?? null }
      : undefined;
  queue({ type: 'reorder', list: listKey, ids, move });
}

document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);

// ---------- composer ----------

// The dump box grows with its text (up to a limit) and stays above the on-screen keyboard.
const dumpInput = $('#dump-input');
function fitComposer() {
  $('.composer').classList.toggle('has-text', dumpInput.value.trim().length > 0);
  dumpInput.style.height = 'auto';
  const max = innerHeight * 0.35;
  dumpInput.style.height = `${Math.min(dumpInput.scrollHeight, max)}px`;
  // It only scrolls once the text outgrows its maximum height; until then there's never a scrollbar.
  dumpInput.style.overflowY = dumpInput.scrollHeight > max + 1 ? 'auto' : 'hidden';
  document.documentElement.style.setProperty('--composer-h', `${$('#dump').offsetHeight}px`);
}
dumpInput.addEventListener('input', fitComposer);
new ResizeObserver(fitComposer).observe($('#dump'));

// iOS Safari doesn't resize the page for the keyboard, so lift the fixed composer by the keyboard's height.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const lift = () =>
    document.documentElement.style.setProperty('--kb', `${Math.max(0, innerHeight - vv.height - vv.offsetTop)}px`);
  vv.addEventListener('resize', lift);
  vv.addEventListener('scroll', lift);
}

// Keep the field you're typing in clear of the on-screen keyboard. The dump bar rides just above the keyboard, so the free
// space is what's left above it. If the field (and its hint) would be hidden, scroll it into the upper part of that space.
const touchScreen = matchMedia('(pointer: coarse)');
function revealField(el) {
  if (!touchScreen.matches || !el?.isConnected) return;
  const vv = window.visualViewport;
  const top = vv ? vv.offsetTop : 0;
  const height = vv ? vv.height : innerHeight;
  const free = height - $('#dump').offsetHeight;
  const box = (el.closest('.inline-edit') ?? el).getBoundingClientRect();
  if (box.bottom + 12 <= top + free && box.top >= top + 8) return; // already in the clear
  scrollBy({ top: box.top - (top + Math.min(free * 0.25, 120)), behavior: 'smooth' });
}
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (!el.matches?.('input, textarea') || el.closest('#dump')) return;
  // The keyboard takes a moment to slide in (and the page to resize), so check again as it settles.
  revealField(el);
  setTimeout(() => revealField(el), 150);
  setTimeout(() => revealField(el), 450);
  window.visualViewport?.addEventListener('resize', () => revealField(el), { once: true });
});
wide.addEventListener('change', render);

// "/" jumps to the dump box (unless you're typing somewhere); Esc closes Settings.
document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey && !e.altKey && !$('#app').hidden) {
    e.preventDefault();
    $('#dump-input').focus();
  } else if (e.key === 'Escape' && noteOpen) {
    closeNote();
  } else if (e.key === 'Escape' && reviewOpen()) {
    closeReview();
  } else if (e.key === 'Escape' && !$('#settings').hidden) {
    settingsBack();
  }
});

// Don't lose changes that haven't reached the server yet.
window.addEventListener('beforeunload', (e) => {
  if (outbox.length) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// Refresh when the app comes back to the foreground (also rolls "today" over after midnight).
function resumeSync() {
  expireStaleRequests();
  return flush().then(load).catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !$('#app').hidden) resumeSync();
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted && !$('#app').hidden) resumeSync();
});
window.addEventListener('online', resumeSync);
window.addEventListener('offline', () => {
  state.offline = true;
  renderStatus();
});
// Keep retrying queued changes while the app is open.
setInterval(() => { if (outbox.length) flush(); }, 30000);

$('#ram h2').insertAdjacentHTML('afterbegin', KIND.ram.icon);
$('#ram h2').style.setProperty('--kc', KIND.ram.color);

// Focus the dump box on desktop; on phones that would pop the keyboard up on every visit.
if (matchMedia('(hover: hover)').matches) $('#dump-input').focus();

// Show the cached copy immediately, then sync.
const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
for (const i of cached?.items ?? []) if (i.bucket === 'shopping') i.bucket = 'task'; // no Shopping list any more
if (cached) Object.assign(state, { serverItems: cached.items, serverBinned: cached.binned ?? [], model: cached.model, serverKey: cached.serverKey, calendars: cached.calendars ?? [], user: cached.user ?? null, acceptedSuggestions: cached.acceptedSuggestions ?? [] });
state.offline = !navigator.onLine;
rebuild();
flush().then(load).catch(() => {});

if ('serviceWorker' in navigator) {
  // The cached app opens instantly; when a newer version has installed in the background, switch to it.
  // (Skipped on the very first visit, when there was no previous version to replace.)
  const hadVersion = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadVersion && !drag && state.editing === null && !$('#dump-input').value) location.reload();
  });
  navigator.serviceWorker.register('/sw.js');
}
