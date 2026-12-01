import {
  isValidDate,
  cleanRepeat,
  completeOccurrence,
  repeatForPrompt,
  rollRecurring,
  sameRepeat,
  skipOccurrence,
  pullIntoToday,
  startRepeat,
  undoOccurrence,
} from '../public/recur.js';
import { alreadyHaveSuggestion, eventIdentity, suggestionScope } from '../public/suggestions.js';

// director API as a Cloudflare Worker. Items live in D1 (one JSON document per row);
// static files in public/ are served by Workers Static Assets.

const HISTORY_DAYS = 30; // finished items older than this are dropped automatically (unless inside an open project)
const BIN_DAYS = 30; // how long a deleted item can be restored from History
const BUCKETS = ['task', 'goal', 'project', 'note', 'shopping', 'inbox'];
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

// ---------- dates ----------

// Workers run in UTC, so "today" is computed in the browser's timezone (sent as x-timezone).
function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
}

function localDate(tz) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// ---------- storage (D1) ----------
// Everything is scoped to one user: a store only ever reads or writes rows with its own user_id.
function makeStore(env, userId) {
  const db = env.DB;
  const upsert = db.prepare(
    'INSERT INTO items (user_id, id, data, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(user_id, id) DO UPDATE SET data = excluded.data',
  );
  const del = db.prepare('DELETE FROM items WHERE user_id = ?1 AND id = ?2');
  const run = async (sql) => (await db.prepare(sql).bind(userId).run()).meta.changes;
  return {
    async load() {
      // Binned (deleted) items stay in the table for 30 days so they can be restored, but are not part of the live list.
      const { results } = await db.prepare("SELECT data FROM items WHERE user_id = ?1 AND json_extract(data, '$.binned') IS NULL ORDER BY created_at").bind(userId).all();
      // There's no Shopping list any more: older shopping items are ordinary tasks (saved as such next time they change).
      return results.map((r) => {
        const item = JSON.parse(r.data);
        if (item.bucket === 'shopping') item.bucket = 'task';
        return item;
      });
    },
    async loadBinned() {
      const cutoff = new Date(Date.now() - BIN_DAYS * 864e5).toISOString();
      await db.prepare("DELETE FROM items WHERE user_id = ?1 AND json_extract(data, '$.binned') < ?2").bind(userId, cutoff).run();
      const { results } = await db.prepare("SELECT data FROM items WHERE user_id = ?1 AND json_extract(data, '$.binned') IS NOT NULL").bind(userId).all();
      return results.map((r) => JSON.parse(r.data)).sort((a, b) => b.binned.localeCompare(a.binned)).slice(0, 200);
    },
    async save(items) {
      if (!items.length) return;
      await db.batch(items.map((i) => upsert.bind(userId, i.id, JSON.stringify(i), i.createdAt)));
    },
    remove: (id) => del.bind(userId, id).run(),
    // True if the item was added, false if one with that id already exists.
    async insertIfAbsent(item) {
      const { meta } = await db
        .prepare('INSERT OR IGNORE INTO items (user_id, id, data, created_at) VALUES (?1, ?2, ?3, ?4)')
        .bind(userId, item.id, JSON.stringify(item), item.createdAt)
        .run();
      return meta.changes > 0;
    },
    async removeMany(ids) {
      if (ids.length) await db.batch(ids.map((id) => del.bind(userId, id)));
    },
    // Unfinished tasks only (RAM + backlog); done tasks stay in History.
    clearTasks: () => run("DELETE FROM items WHERE user_id = ?1 AND json_extract(data, '$.bucket') IN ('task', 'shopping') AND json_extract(data, '$.done') = 0 AND json_extract(data, '$.binned') IS NULL"),
    clearAll: () => run('DELETE FROM items WHERE user_id = ?1'),
    // History: finished items and binned (deleted) ones.
    clearDone: () => run("DELETE FROM items WHERE user_id = ?1 AND (json_extract(data, '$.done') = 1 OR json_extract(data, '$.binned') IS NOT NULL)"),
    async getSetting(key) {
      return (await db.prepare('SELECT value FROM settings WHERE user_id = ?1 AND key = ?2').bind(userId, key).first())?.value ?? null;
    },
    async acceptedSuggestions(today) {
      const { results } = await db.prepare("SELECT key FROM settings WHERE user_id = ?1 AND key LIKE 'eventSuggestion:%' AND value >= ?2").bind(userId, today).all();
      return results.map((r) => r.key.slice('eventSuggestion:'.length));
    },
    async putSetting(key, value) {
      if (value == null) return db.prepare('DELETE FROM settings WHERE user_id = ?1 AND key = ?2').bind(userId, key).run();
      return db
        .prepare('INSERT INTO settings (user_id, key, value) VALUES (?1, ?2, ?3) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value')
        .bind(userId, key, value)
        .run();
    },
  };
}

// Fetches a calendar feed on behalf of a user. The server fetches whatever link they gave, so it's limited: https only
// (including after redirects), 10 seconds, 3 MB, and the body must really be a calendar. Returns the text, or null.
const MAX_CALENDAR_BYTES = 3_000_000;
async function fetchCalendarText(href, init = {}) {
  const res = await fetch(href, { ...init, headers: { accept: 'text/calendar' }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok || !res.body || new URL(res.url || href).protocol !== 'https:') return null;
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read().catch(() => ({ done: true }));
    if (done) break;
    size += value.length;
    if (size > MAX_CALENDAR_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const text = await new Blob(chunks).text();
  return text.includes('BEGIN:VCALENDAR') ? text : null;
}

// Connected calendars: [{ id, url, name }]. Picks up a link saved by the single-calendar version (v1.4.0).
async function loadCalendars(store) {
  const stored = await store.getSetting('calendars');
  if (stored) return JSON.parse(stored);
  const legacy = await store.getSetting('icalUrl');
  if (!legacy) return [];
  const text = (await fetchCalendarText(legacy)) ?? '';
  const calendars = [{ id: crypto.randomUUID(), url: legacy, name: calendarName(text, 'Calendar') }];
  await store.putSetting('calendars', JSON.stringify(calendars));
  await store.putSetting('icalUrl', null);
  return calendars;
}

// The calendar's own name (X-WR-CALNAME), e.g. "Uni timetable".
const calendarName = (ics, fallback) =>
  (/^X-WR-CALNAME:(.*)$/m.exec(ics)?.[1]?.trim().replace(/\\([,;\\])/g, '$1') || fallback).slice(0, 60);

// What the browser may see: never the secret link.
const publicCalendars = (calendars) => calendars.map(({ id, name }) => ({ id, name }));

// ---------- LLM sorting ----------

const SYSTEM_PROMPT = `You are the sorting brain of a personal "dump anything" task app.
The user types anything that is on their mind. Your job is to split it into distinct items and file each one.

Buckets:
- "task": a concrete, actionable thing to do (usually completable in one sitting or a few steps).
- "project": a multi-step undertaking or idea for something to build/make/organise. Project *ideas* go here too.
- "goal": a longer-term outcome or aspiration (e.g. "get fit", "learn Rust", "save £5k"), not directly actionable.
- "note": information, a thought, a reference, a quote, something to remember. Not actionable.
- Things to buy ("buy milk", "need batteries", "get eggs and bread") are one item per thing to buy, bucket "task", with
  buy = true. They go onto the user's shopping list, so title each with just the thing ("Milk", "Batteries").

Fields:
- title: short, clean, imperative for tasks ("Email Sam about invoice"). Keep the user's meaning, fix typos.
- details: any extra context from the dump, or "" if none.
- priority: 1 = urgent/important, 2 = important, 3 = normal, 4 = someday/low. If the user wrote "p1".."p4" for an item,
  use exactly that number and leave it out of the title. Otherwise be conservative: most things are 3; hard deadlines in
  the next few days, health, money, or other people waiting on the user rank higher.
- duration: tasks only (0 for everything else). How many minutes it takes. If the user said ("30m", "2h", "for an hour",
  "1h30"), use that and set durationGiven = true, leaving it out of the title. Otherwise estimate a realistic, rounded
  figure (5, 10, 15, 30, 45, 60, 90, 120...) and set durationGiven = false.
- time: tasks only. A clock time the user gave for doing it ("at 3pm", "14:30", "9am meeting"), as 24-hour "HH:MM".
  Leave it out of the title. "" if no time was given (never guess one). A time with no day or date ("at 5pm") means
  today: set due to today's date and today = true.
- due: an ISO date (YYYY-MM-DD) for the day the item is scheduled for or must be done by, only if a date is stated or clearly
  implied ("tomorrow", "by Friday"). Otherwise "".
- deadline: true ONLY when the user states a hard deadline ("by Friday", "due Monday", "before the 5th", "deadline", "submit",
  "hand in"). A task just planned for a day ("call Sam tomorrow", "gym on Friday") is scheduled, not due: deadline = false.
- today: true ONLY for tasks the user must or clearly wants to do today (says "today", "now", "asap", "tonight", due today or overdue).
  Vague tasks with no time pressure must be false. This list is sacred: keep it short.
- project: if the item clearly belongs to one of the user's existing projects or goals (listed below), give its exact
  title; else "". An item that is a step, part or piece of work toward an existing project ("make CAD for game console"
  under "Make a game console") is a "task" linked to that project, even if it is big or has several steps of its own:
  never make it a separate project. Only start a new project when it is not part of an existing one.
- tags: 0-3 short lowercase tags (e.g. "uni", "work", "health", "admin").

- repeat: for tasks that recur ("every day", "daily", "every Thursday", "weekdays", "every other Monday",
  "monthly on the 1st"): every = "day" | "week" | "month"; interval = 1 for every, 2 for every other, etc.;
  days = the weekdays for weekly rules ("mon".."sun"; "weekdays" means mon-fri), [] otherwise; monthDay = the day of the
  month for monthly rules, 0 otherwise. For anything that doesn't repeat: every = "none", interval 1, days [], monthDay 0.
  Leave the recurrence words out of the title ("Work on the report", not "Work on the report every day").

If the dump contains several separate things, return several items. Don't invent items that weren't mentioned.

Repeated units of work: when a task lists several numbered or named units of the same kind of work that are each done
in their own sitting (weeks, lectures, chapters, sessions, problem sheets, episodes), return one task per unit.
"catch up on ITR week 3, 4, 5, each session is 2 hours" -> "Catch up on ITR week 3", "Catch up on ITR week 4",
"Catch up on ITR week 5", each with duration 120 and durationGiven = true. A duration "each" / "per session" applies to
every unit; a total ("3 hours for all of them") is split evenly between them. Everything else (due, today, project,
priority, tags) is copied to every unit.
Don't split one sitting that just mentions several things: "pack clothes, charger and passport" is one task, and so is
"read chapters 1-3" with no sign they're separate sessions.`;

const REPEAT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    every: { type: 'STRING', enum: ['none', 'day', 'week', 'month'] },
    interval: { type: 'INTEGER' },
    days: { type: 'ARRAY', items: { type: 'STRING', enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] } },
    monthDay: { type: 'INTEGER' },
  },
  required: ['every', 'interval', 'days', 'monthDay'],
  propertyOrdering: ['every', 'interval', 'days', 'monthDay'],
};

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          details: { type: 'STRING' },
          bucket: { type: 'STRING', enum: ['task', 'project', 'goal', 'note'] },
          priority: { type: 'INTEGER' },
          due: { type: 'STRING' },
          deadline: { type: 'BOOLEAN' },
          today: { type: 'BOOLEAN' },
          project: { type: 'STRING' },
          tags: { type: 'ARRAY', items: { type: 'STRING' } },
          repeat: REPEAT_SCHEMA,
          duration: { type: 'INTEGER' },
          durationGiven: { type: 'BOOLEAN' },
          time: { type: 'STRING' },
          area: { type: 'STRING' },
          buy: { type: 'BOOLEAN' },
        },
        required: ['title', 'details', 'bucket', 'priority', 'due', 'deadline', 'today', 'project', 'tags', 'repeat', 'duration', 'durationGiven', 'time', 'area', 'buy'],
        propertyOrdering: ['title', 'details', 'bucket', 'priority', 'due', 'deadline', 'today', 'project', 'tags', 'repeat', 'duration', 'durationGiven', 'time', 'area', 'buy'],
      },
    },
  },
  required: ['items'],
};

const AMEND_PROMPT = `You are the sorting brain of a personal "dump anything" task app.
The user is editing an existing item by retyping its text. What they typed is the item's new title, but it may also
contain instructions to change the item's properties. Spot those instructions and apply them.

Examples of instructions:
- a bucket word: "task", "note", "goal", "project" -> change the bucket
- a duration: "30m", "2h", "takes an hour" -> duration in minutes
- a time of day: "at 3pm", "14:30", "9am" -> time as 24-hour "HH:MM" (tasks only); "no time", "any time" -> time ""
- a priority: "p1".."p4", "urgent", "low priority"
- a date: "tmrw", "friday" -> due, deadline false (it is just the day it is planned for); "by friday", "due 3 nov", "deadline friday" -> due and
  deadline true; "no due date", "no deadline" -> due ""
- "today", "now", "asap" -> today: true, and if the item has a later due date, move due to today;
  "later", "not today" -> today: false
- "for <project>" / "project <name>" naming an existing project or goal -> link it; "no project" -> unlink
- "done", "finished" -> done: true; "not done", "reopen" -> done: false
- "every day", "every thursday", "weekdays", "every other monday", "monthly on the 1st" -> set repeat (tasks only);
  "stop repeating", "one-off", "just once" -> repeat.every = "none"

Buckets:
- "task": a concrete, actionable thing to do.
- "project": a multi-step undertaking or idea for something to build/make/organise.
- "goal": a longer-term outcome or aspiration, not directly actionable.
- "note": information, a thought, a reference, something to remember. Not actionable.

Return the full updated item:
- title: the typed text with the instructions removed, tidied up. Words that are naturally part of the title are not
  instructions (e.g. "Write project report" stays as is). If the text is ONLY instructions (e.g. "task p1 tmrw"),
  return the current title unchanged.
- every other field: change it only if the user asked for it; otherwise copy it from the current item exactly.
- due: ISO date (YYYY-MM-DD) or "". time: "HH:MM" or "". today: only tasks can be today. project: an existing project's exact title or "".
- repeat: every = "day" | "week" | "month" | "none"; interval = 1 for every, 2 for every other; days = weekdays for weekly
  rules ("mon".."sun"), [] otherwise; monthDay = day of month for monthly rules, 0 otherwise.`;

const ITEM_PROPERTIES = {
  title: { type: 'STRING' },
  bucket: { type: 'STRING', enum: ['task', 'project', 'goal', 'note'] },
  priority: { type: 'INTEGER' },
  due: { type: 'STRING' },
  deadline: { type: 'BOOLEAN' },
  today: { type: 'BOOLEAN' },
  project: { type: 'STRING' },
  tags: { type: 'ARRAY', items: { type: 'STRING' } },
  done: { type: 'BOOLEAN' },
  repeat: REPEAT_SCHEMA,
  duration: { type: 'INTEGER' },
  time: { type: 'STRING' },
  area: { type: 'STRING' },
};
const AMEND_SCHEMA = {
  type: 'OBJECT',
  properties: ITEM_PROPERTIES,
  required: Object.keys(ITEM_PROPERTIES),
  propertyOrdering: Object.keys(ITEM_PROPERTIES),
};

async function gemini(ctx, { system, prompt, schema, timeoutMs = 30000 }) {
  if (!ctx.key) throw new Error('No API key: add yours in ⚙ Settings (it stays on this device)');

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(ctx.model)}:generateContent`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': ctx.key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: schema,
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json.error?.message || res.statusText;
    throw new Error(`The AI service returned ${res.status}: ${msg}${res.status === 404 ? ' (run `npm run models` to see valid model names)' : ''}`);
  }
  const out = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('');
  if (!out) throw new Error('The AI service returned an empty response');
  return JSON.parse(out);
}

// Open projects and goals: the things a task or note can belong to (its "project" field holds the title).
const isParent = (i) => i.bucket === 'project' || i.bucket === 'goal';
function openProjects(ctx) {
  return ctx.items.filter((i) => isParent(i) && !i.done).map((i) => i.title);
}

function contextHeader(ctx) {
  const projects = openProjects(ctx);
  const weekday = new Date().toLocaleDateString('en-GB', { weekday: 'long', timeZone: ctx.tz });
  return (
    `Today is ${weekday} ${ctx.today}.\n` +
    `Existing projects and goals: ${projects.length ? projects.map((p) => `"${p}"`).join(', ') : '(none)'}\n\n`
  );
}

// ---------- life priorities ----------
// The user's own list of what matters (Settings), kept in the prefs. Items carry the id of the priority they serve in
// `area`; the app looks the name up, so renaming a priority renames it everywhere and a removed one just stops showing.

// Note card colours (the Notes tab looks like a board of cards) and the permanent shopping list, kept in the prefs.
const NOTE_COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'];
function cleanShopping(list) {
  if (!Array.isArray(list)) return undefined;
  const out = [];
  for (const r of list.slice(0, 300)) {
    const text = String(r?.text ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const id = String(r?.id ?? '');
    if (text && /^[\w-]{1,40}$/.test(id)) out.push({ id, text, done: Boolean(r.done) });
  }
  return out;
}

const MAX_PRIORITIES = 8;
function cleanPriorities(list) {
  if (!Array.isArray(list)) return undefined;
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const id = String(p?.id ?? '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
    const name = String(p?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name, note: String(p?.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) });
    if (out.length >= MAX_PRIORITIES) break;
  }
  return out;
}

// What the user told Settings about themselves ("About you"). Free text is kept as typed (within limits): it's only ever
// shown to the model and back to the user, never interpreted by code.
const FOCUS_TIMES = ['morning', 'afternoon', 'evening', 'varies'];
function cleanProfile(p) {
  if (!p || typeof p !== 'object') return undefined;
  const text = (v, n) => String(v ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
  return {
    wake: /^([01]\d|2[0-3]):[0-5]\d$/.test(p.wake) ? p.wake : '',
    about: text(p.about, 600),
    focus: FOCUS_TIMES.includes(p.focus) ? p.focus : '',
    style: text(p.style, 400),
    current: text(p.current, 600),
    // The old "fixed commitments" field was merged into the rules: keep what people had written.
    suggest: text(p.suggest, 900),
    rules: text([p.rules, p.commitments].filter((v) => String(v ?? '').trim()).join('\n'), 900),
  };
}

async function loadPriorities(ctx) {
  if (!ctx.priorities) {
    const prefs = JSON.parse((await ctx.store.getSetting('prefs')) || 'null');
    ctx.priorities = cleanPriorities(prefs?.priorities) ?? [];
    ctx.profile = cleanProfile(prefs?.profile) ?? null;
  }
  return ctx.priorities;
}

// A prompt block about the user, or '' when they haven't filled any of it in.
function profileText(ctx) {
  const p = ctx.profile;
  if (!p) return '';
  const lines = [
    p.about && `Who they are: ${p.about}`,
    p.current && `What matters most right now: ${p.current}`,
    p.focus && `Best focus time: ${p.focus}`,
    p.style && `How they like to work: ${p.style}`,
    p.rules && `Their rules for planning (limits, habits and fixed commitments that may not be in the calendar): ${p.rules}`,
    p.wake && `Wakes up at ${p.wake}.`,
  ].filter(Boolean);
  return lines.length ? `About the user (let it shape what you decide):\n${lines.join('\n')}\n\n` : '';
}

// The id of a priority the model named, or null.
const cleanArea = (ctx, id) => ctx.priorities?.find((p) => p.id === String(id ?? '').trim())?.id ?? null;

// What fills the day is time on the calendar, not a count of tasks. A task needs a calendar block if it has a set time or is
// 30+ minutes (as in the app); shorter ones are "atomic" and use none. The browser knows the calendar, so it says how many
// minutes are free (x-free-minutes); without that, assume a 6 hour day minus what's already blocked.
const MIN_BLOCK = 30;
const DEFAULT_BLOCK = 30;
const DEFAULT_FREE = 360;
const MAX_BLOCKED_DAY = 8 * 60; // more than this much time-blocked work in a day is an overload
const isBlockedTask = (i) => Boolean(i.time || i.duration >= MIN_BLOCK);
const blockCost = (i) => (isBlockedTask(i) ? i.duration || DEFAULT_BLOCK : 0);
const todaysOpen = (items) => items.filter((i) => i.bucket === 'task' && !i.done && i.pinned);
const freeMinutes = (ctx, items) => ctx.freeMinutes ?? Math.max(0, DEFAULT_FREE - todaysOpen(items).reduce((n, i) => n + blockCost(i), 0));

const prioritiesList = (ctx) =>
  `The user's life priorities, ranked: the first is the most important (id: name - what it covers):\n` +
  `${ctx.priorities.map((p, n) => `${n + 1}. ${p.id}: ${p.name}${p.note ? ` - ${p.note}` : ''}`).join('\n')}\n`;

// How each priority is doing lately: tasks in today's list and tasks finished in the last 7 days.
function activityText(ctx) {
  const since = Date.now() - 7 * 864e5;
  return ctx.priorities
    .map((p) => {
      const mine = ctx.items.filter((i) => i.bucket === 'task' && i.area === p.id);
      const today = mine.filter((i) => !i.done && i.pinned).length;
      const done = mine.filter((i) => i.done && i.doneAt && Date.parse(i.doneAt) >= since).length;
      return `${p.name}: ${today} in today's list, ${done} finished in the last 7 days`;
    })
    .join('\n');
}

// Prompt text listing the priorities, and how to use them. With `schedule` (new dumps), the model also uses them to
// prioritise and to decide what belongs in today's list.
function prioritiesHeader(ctx, { schedule = false, amend = false } = {}) {
  if (!ctx.priorities?.length) return '';
  let out =
    `${prioritiesList(ctx)}` +
    `Set "area" to the id of the priority an item clearly serves, or "" when none fits. Use the descriptions to decide ` +
    `(e.g. a gym session or praying belongs to a fitness priority, a lecture reading to a university one). Never invent an id.\n`;
  if (amend) {
    out += `If the user's text names one of these priorities (e.g. "uni", "for fitness", "gym priority"), set area to its id and leave that name out of the title; otherwise keep the item's current area.\n`;
  }
  if (schedule) {
    const open = todaysOpen(ctx.items).length;
    const free = ctx.freeMinutes != null ? `about ${ctx.freeMinutes} minutes of calendar time are free today` : 'the calendar is not known';
    out +=
      `\nThese priorities are what the user wants their days to protect, so use them to prioritise and schedule:\n` +
      `- priority: an item serving a high-ranked priority, or one that has been neglected lately, is more important than the same item otherwise ` +
      `would be (move it up one level, but never override a p1-p4 the user typed).\n` +
      `- today: besides the usual rule, you may set today = true for one task that serves a priority with nothing in today's list, ` +
      `if it has no later date and fits the day: ${free}; a task of 30+ minutes needs that time, shorter ones need none. ` +
      `Never for projects, goals or notes.\n` +
      `Current balance:\n${activityText(ctx)}\nToday's list has ${open} open task${open === 1 ? '' : 's'}.\n`;
  }
  return `${out}\n`;
}

// Categories the user set themselves on open tasks, with example titles so the model knows what each one means.
function describeManualCategories(ctx) {
  const groups = new Map();
  for (const i of ctx.items) {
    if (i.bucket !== 'task' || i.done || !i.category || i.categoryAuto) continue;
    if (!groups.has(i.category)) groups.set(i.category, []);
    groups.get(i.category).push(i.title);
  }
  if (!groups.size) return '(none)';
  return [...groups].map(([c, titles]) => `"${c}" (e.g. ${titles.slice(0, 3).map((t) => `"${t}"`).join(', ')})`).join('; ');
}

const cleanCategory = (c) => String(c || '').trim().replace(/^\//, '').replace(/\s+/g, ' ').toLowerCase().slice(0, 40) || null;

async function classify(ctx, text) {
  await loadPriorities(ctx);
  const parsed = await gemini(ctx, {
    system: SYSTEM_PROMPT,
    prompt: `${contextHeader(ctx)}${profileText(ctx)}${prioritiesHeader(ctx, { schedule: true })}Dump:\n${text}`,
    schema: RESPONSE_SCHEMA,
  });
  return Array.isArray(parsed.items) ? parsed.items : [];
}

// Ask the LLM how an edit changes an item; returns a patch of only the fields that changed.
async function amend(ctx, item, text) {
  await loadPriorities(ctx);
  const current = {
    area: item.area || '',
    title: item.title,
    bucket: item.bucket,
    priority: item.priority,
    due: item.due || '',
    deadline: Boolean(item.deadline),
    today: Boolean(item.pinned),
    project: item.project || '',
    tags: item.tags,
    done: item.done,
    repeat: repeatForPrompt(item.repeat),
    duration: item.duration || 0,
    time: item.time || '',
  };
  const r = await gemini(ctx, {
    system: AMEND_PROMPT,
    prompt: `${contextHeader(ctx)}${prioritiesHeader(ctx, { amend: true })}Current item:\n${JSON.stringify(current)}\n\nThe user typed:\n${text}`,
    schema: AMEND_SCHEMA,
  });

  const today = ctx.today;
  const bucket = BUCKETS.includes(r.bucket) && r.bucket !== 'inbox' ? r.bucket : item.bucket;
  let due = isValidDate(r.due) ? r.due : null;
  // "today" on a task due later means it's now due today, not "in RAM but due tomorrow".
  if (bucket === 'task' && r.today && due && due > today) due = today;
  const keepsLink = r.project === item.project; // a task of a finished project stays linked unless the user unlinks it
  const project = !isParent({ bucket }) && (openProjects(ctx).includes(r.project) || keepsLink) && r.project !== item.title ? r.project || null : null;
  const next = {
    title: String(r.title || item.title).trim().slice(0, 300),
    bucket,
    priority: Math.min(4, Math.max(1, Math.round(Number(r.priority) || item.priority))),
    due,
    deadline: Boolean(due && r.deadline),
    pinned: bucket === 'task' && r.today ? item.pinned || today : null,
    project,
    tags: Array.isArray(r.tags) ? r.tags.slice(0, 3).map((t) => String(t).toLowerCase()) : item.tags,
    done: Boolean(r.done),
  };
  // Keep the existing rule object when the schedule is unchanged, so it doesn't show up as a change.
  const repeat = bucket === 'task' ? cleanRepeat(r.repeat, today) : null;
  next.repeat = sameRepeat(repeat, item.repeat) ? item.repeat ?? null : repeat;
  const duration = bucket === 'task' ? cleanDuration(r.duration) : null;
  if (duration !== (item.duration ?? null)) Object.assign(next, { duration, durationGiven: Boolean(duration) });
  next.time = bucket === 'task' ? cleanTime(r.time) : null;
  // Shortened below the block size without naming a new time: it becomes a short task, so it loses its fixed time.
  if (duration && duration < MIN_BLOCK && duration !== (item.duration ?? null) && next.time === (item.time ?? null)) next.time = null;
  // An empty or unknown area leaves the item's priority as it was.
  const area = cleanArea(ctx, r.area);
  if (area) next.area = area;
  const patch = {};
  for (const [k, v] of Object.entries(next)) {
    if (JSON.stringify(v) !== JSON.stringify(item[k] ?? null)) patch[k] = v;
  }
  return patch;
}

const cleanDuration = (m) => (Number(m) > 0 ? Math.min(24 * 60, Math.round(Number(m))) : null);
// A task's fixed time of day, "HH:MM" (24-hour), or null.
const cleanTime = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim());
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};

// "p1".."p4" and simple durations ("30m", "2h", "1h30") typed for a single item are applied directly rather than
// left to the model, which tends to second-guess them.
const PRIORITY_TOKEN = /(^|\s)p([1-4])(?=\s|$|[.,!])/gi;
const DURATION_TOKEN = /(^|\s)(?:(\d{1,2})h(\d{1,2})?m?|(\d{1,3})m(?:ins?)?)(?=\s|$|[.,!])/gi;
const tidy = (t) => t.replace(/\s+([.,!])/g, '$1').replace(/\s{2,}/g, ' ').replace(/^[.,!\s]+/, '').trim();

function extractExplicit(text) {
  let priority;
  let duration;
  for (const m of text.matchAll(PRIORITY_TOKEN)) priority = Number(m[2]);
  for (const m of text.matchAll(DURATION_TOKEN)) duration = m[2] ? Number(m[2]) * 60 + Number(m[3] || 0) : Number(m[4]);
  return { priority, duration };
}

// Removes the tokens from a title: priorities always, durations only on tasks ("4m HDMI cable" is a length).
function stripExplicit(title, bucket) {
  let t = title.replace(PRIORITY_TOKEN, '$1');
  if (bucket === 'task') t = t.replace(DURATION_TOKEN, '$1');
  return tidy(t) || title;
}

function normalise(ctx, raw, source) {
  const today = ctx.today;
  const bucket = raw.bucket === 'shopping' ? 'task' : BUCKETS.includes(raw.bucket) ? raw.bucket : 'note';
  let due = isValidDate(raw.due) ? raw.due : null;
  // A one-off task with a time but no date ("careers event at 5pm") is for today.
  if (bucket === 'task' && !due && cleanTime(raw.time) && !cleanRepeat(raw.repeat, today)) due = today;
  // "Today" on a task due later means it's now due today, not "in RAM but due tomorrow".
  if (bucket === 'task' && raw.today && due && due > today) due = today;
  const item = {
    id: crypto.randomUUID(),
    title: String(raw.title || source).trim().slice(0, 300),
    details: String(raw.details || '').trim(),
    bucket,
    priority: Math.min(4, Math.max(1, Math.round(Number(raw.priority) || 3))),
    due,
    // "pinned" = the date this item was loaded into RAM (today's list). null = not in RAM.
    pinned: bucket === 'task' && (raw.today || (due && due <= today)) ? today : null,
    // Only real, open projects/goals; and projects/goals themselves don't nest.
    project: !isParent({ bucket }) && openProjects(ctx).includes(raw.project) ? raw.project : null,
    deadline: Boolean(due && raw.deadline),
    repeat: bucket === 'task' ? cleanRepeat(raw.repeat, today) : null,
    // Projects and goals start as ideas; the user drags them into "active".
    stage: isParent({ bucket }) ? 'idea' : null,
    duration: bucket === 'task' ? cleanDuration(raw.duration) : null,
    durationGiven: bucket === 'task' && Boolean(raw.durationGiven),
    // A fixed time of day: once the task is in RAM, its calendar block is locked there.
    time: bucket === 'task' ? cleanTime(raw.time) : null,
    area: cleanArea(ctx, raw.area),
    category: null,
    // true when the category was picked by auto-grouping rather than set by the user.
    categoryAuto: false,
    tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 3).map((t) => String(t).toLowerCase()) : [],
    done: false,
    doneAt: null,
    createdAt: new Date().toISOString(),
    source,
  };
  // A recurring task's due date is its next occurrence, whatever date the model guessed.
  if (item.repeat) startRepeat(item, today);
  return item;
}

// ---------- auto-grouping ----------

const GROUP_PROMPT = `You organise a personal to-do list into categories so that tasks which explicitly share something sit together.

Group ONLY by attributes that are explicit in the task text:
- the same kind of action, e.g. "Email Henry" + "Email Yash" -> "emails"; "Buy milk" + "Buy bread" -> "shopping".
- the same named person, place, event or subject, e.g. "Sort chess club notes" + "Book room for chess club" -> "chess club".
Never infer hidden context. Don't guess who a person is or which part of the user's life a task belongs to:
"Email Henry" does NOT belong in "chess club" just because Henry might be in a club.

Rules:
- Put a task in one of the user's fixed categories only if the task text explicitly matches it: it names that category's
  subject, or does the same action as that category's example tasks.
- Otherwise, tasks that explicitly share an attribute get the same new short lowercase name describing it (1-3 words).
- A new group needs at least 2 tasks. A task that shares nothing explicit with another task or fixed category gets "".
- If a task's current category still fits these rules, keep that exact name so groups stay stable.
Return one assignment per task, using the task's id exactly as given.`;

const GROUP_SCHEMA = {
  type: 'OBJECT',
  properties: {
    assignments: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { id: { type: 'STRING' }, category: { type: 'STRING' } },
        required: ['id', 'category'],
        propertyOrdering: ['id', 'category'],
      },
    },
  },
  required: ['assignments'],
};

// Backlog tasks whose category wasn't set by the user (by typing, editing or dragging). Sub-tasks of projects/goals are
// left out: they're grouped by their project.
const groupable = (i) => i.bucket === 'task' && !i.done && !i.project && !i.categoryLocked && (!i.category || i.categoryAuto);

// Asks director how to group them. Returns [{ id, category }] and changes nothing: the answer is applied afterwards to a
// fresh copy of the items (applyGroups), so edits made while director was thinking aren't undone.
async function planGroups(ctx) {
  const tasks = ctx.items.filter(groupable);
  if (!tasks.length) return [];
  const r = await gemini(ctx, {
    system: GROUP_PROMPT,
    prompt:
      `Fixed categories (set by the user): ${describeManualCategories(ctx)}\n\n` +
      `Tasks to group:\n${tasks.map((t) => `${t.id}: ${t.title}${t.category ? ` (current: "${t.category}")` : ''}`).join('\n')}`,
    schema: GROUP_SCHEMA,
  });
  return (r.assignments ?? []).filter((a) => tasks.some((t) => t.id === a.id)).map(({ id, category }) => ({ id, category: cleanCategory(category) }));
}

// Applies a plan to the current items; only tasks that still qualify change. Returns the ones that did.
function applyGroups(items, plan) {
  const changed = [];
  for (const { id, category } of plan) {
    const task = items.find((t) => t.id === id);
    if (!task || !groupable(task) || category === (task.category || null)) continue;
    Object.assign(task, { category, categoryAuto: Boolean(category) });
    changed.push(task);
  }
  return changed;
}

// Runs auto-grouping after new tasks arrive; grouping is a nicety, so failures are only logged.
async function regroupQuietly(ctx) {
  try {
    const plan = await planGroups(ctx);
    if (!plan.length) return;
    ctx.items = await ctx.store.load();
    await ctx.store.save(applyGroups(ctx.items, plan));
  } catch (err) {
    console.error('auto-group failed:', err.message);
  }
}

// ---------- sorting existing items into the user's priorities ----------

const AREA_PROMPT = `You file items from someone's personal task list under the life priorities they set for themselves.
For each item, give the id of the one priority it clearly serves, using the priority descriptions. If none fits
reasonably, or it is ambiguous, give "". Never invent an id. Return one assignment per item, using the item's id exactly as given.`;

const AREA_SCHEMA = {
  type: 'OBJECT',
  properties: {
    assignments: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { id: { type: 'STRING' }, area: { type: 'STRING' } },
        required: ['id', 'area'],
        propertyOrdering: ['id', 'area'],
      },
    },
  },
  required: ['assignments'],
};

// Open tasks, projects and goals, and tasks finished in the last two weeks (so this week's tally is right), that don't
// serve a priority yet (or serve one that was removed). Open ones first; capped per request.
const recentlyDone = (i) => i.doneAt && Date.now() - Date.parse(i.doneAt) < 14 * 864e5;
const needsArea = (ctx, i) =>
  (i.done ? i.bucket === 'task' && recentlyDone(i) : i.bucket === 'task' || i.bucket === 'goal') && !cleanArea(ctx, i.area);

async function planAreas(ctx) {
  await loadPriorities(ctx);
  if (!ctx.priorities.length) throw new Error('Add your priorities in ⚙ Settings first');
  const todo = ctx.items.filter((i) => needsArea(ctx, i)).sort((a, b) => Number(a.done) - Number(b.done)).slice(0, 80);
  if (!todo.length) return [];
  const r = await gemini(ctx, {
    system: AREA_PROMPT,
    prompt: `${prioritiesList(ctx)}\nItems:\n` +
      todo.map((i) => `${i.id}: ${i.title}${i.category ? ` [${i.category}]` : ''}${i.project ? ` (in ${i.project})` : ''}`).join('\n'),
    schema: AREA_SCHEMA,
  });
  return (r.assignments ?? []).filter((a) => todo.some((t) => t.id === a.id)).map(({ id, area }) => ({ id, area: cleanArea(ctx, area) })).filter((a) => a.area);
}

// Applied to a fresh copy of the items: only ones that still need an area change. Returns them.
function applyAreas(ctx, items, plan) {
  const changed = [];
  for (const { id, area } of plan) {
    const item = items.find((i) => i.id === id);
    if (!item || !needsArea(ctx, item)) continue;
    item.area = area;
    changed.push(item);
  }
  return changed;
}

// ---------- the daily review ----------
// One read-only call: director sees the user's whole situation (calendar and free time, ranked priorities and what has been
// neglected, what is overdue or keeps slipping, what's coming up, what they told Settings about themselves) and proposes
// the day. Nothing is changed here: the app shows it, and applies what the user keeps.

const REVIEW_PROMPT = `You are the user's chief of staff, doing their daily review inside their task app. The user has said they feel
great today, so this is a full day: your job is to help them start it knowing what to do, in what order and when, and
to make real progress on what matters. Make it feel like a sharp, thoughtful person looked at their whole life and
built a day that is ambitious but possible.

The goal: fill the day. Use most of the free time, roughly 70-90% of the free gaps, keeping a little slack between
blocks. Never exceed the hard limits below, but do not stop short of them out of caution. A good day here holds a few
substantial blocks plus several quick tasks, not two or three items with hours left empty.

Hard limits (never break these):
- Every start time sits fully inside a free gap, after "now" and before the cutoff. Nothing overlaps an event or another
  task. Tasks that already have a set time keep it.
- At most 8 hours of time-blocked work in the day in total (time-blocked = 30+ minutes, or a set time). Quick tasks
  under 30 minutes do not count towards this, but they still need to fit the day.
- Use ONLY ids from the lists given. The lists contain only P1-P3 tasks: P4 tasks are never part of a great day.

How to build the day, in this order:
1. Triage. Each overdue task, and each task carried over for 3+ days, needs a decision, not another silent day. Lean
   towards doing it today when it fits: do it today, push it to later, or split it if it is big and keeps slipping.
   Say why in a few words.
2. Must-dos. Pull from the BACKLOG every P1 task and every task "scheduled for" today, plus everything already in
   today's list that should stay. These are not optional.
3. Priorities. Make sure the day serves the user's ranked priorities and what they said matters right now (and their
   rules). If the backlog holds work for one of their first two priorities and nothing yet covers it, add at least one
   such task. Give extra weight to any priority with nothing done for days.
4. Fill the remaining free time with the next most valuable BACKLOG tasks: higher priority first, then those with an
   earlier date, then tasks that keep a project or goal moving. Add quick tasks into small gaps. Keep going until the free
   time is mostly used, you reach the 8-hour limit, or the backlog has nothing worth doing today.
5. Fit and order. Put the hardest or most important work in their best focus window, quick tasks in small gaps or as -1
   (any time). Use the energy and note if they gave one: high energy means more and harder work.
6. Only use "remove" when something has to go: the day would pass 8 hours of time-blocked work, a block cannot fit
   any gap, or a task in today's list is clearly lower value than what you are pulling in. Never remove recurring tasks.
   Do not remove things just to make the day lighter.

Dates: "scheduled for <date>" is the day the user plans to do it, not a deadline: never call it due and never suggest
getting ahead on it. Only "DEADLINE <date>" tasks are worth warning about. Tasks dated later than today are not in the
lists and are not for today.

headsUp: notice what a sharp assistant would notice: a deadline this week, a project with no next step, a recurring
habit that keeps slipping, a priority that has had nothing lately. Each note is one or two short sentences: what you
noticed, then one concrete thing they could do about it ("Start the report today, even 20 minutes, so Friday isn't a
scramble"). Only things that matter, at most 3. Never repeat what the plan or headline already says.
Do not nag about project activity or a lack of completions. An unfinished step, including a recurring habit, is already
a next step; long-running work does not need replacing just because it has not been ticked off.

adds: if the user's note mentions things for today that are not in their task list, add them (short title, a realistic
duration, and a start time inside a gap if they said when, else -1).

Voice: warm, direct and brief. Specific beats generic: name real tasks, times and numbers. No cheerleading, no emoji, no
filler, no restating their whole list. "greeting" is one short sentence that reflects this actual day (use the weekday and
what is on). "headline" is one or two sentences on the shape of the day and the single most important call you made.

Output rules:
- plan: today's tasks in the order they'll be done, including the ones already in today's list that stay and any you pull
  in from the backlog or from overdue. "why" is at most 12 words and specific to the task, not generic.
- start: minutes after midnight (e.g. 9:30 = 570), or -1 for any time. Only time-blocked tasks need a start.
- remove: tasks currently in today's list that should leave it today, only for the reasons in step 6.
- decisions: one per overdue task and per task carried for 3+ days that you did not put in the plan.
- focusId: the one task to start with, from the plan ("" if none).`;

const REVIEW_SCHEMA = {
  type: 'OBJECT',
  properties: {
    greeting: { type: 'STRING' },
    headline: { type: 'STRING' },
    focusId: { type: 'STRING' },
    plan: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { id: { type: 'STRING' }, start: { type: 'INTEGER' }, why: { type: 'STRING' } },
        required: ['id', 'start', 'why'],
        propertyOrdering: ['id', 'start', 'why'],
      },
    },
    remove: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { id: { type: 'STRING' }, why: { type: 'STRING' } }, required: ['id', 'why'], propertyOrdering: ['id', 'why'] },
    },
    decisions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { id: { type: 'STRING' }, action: { type: 'STRING', enum: ['today', 'later', 'split'] }, why: { type: 'STRING' } },
        required: ['id', 'action', 'why'],
        propertyOrdering: ['id', 'action', 'why'],
      },
    },
    adds: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { title: { type: 'STRING' }, duration: { type: 'INTEGER' }, start: { type: 'INTEGER' }, why: { type: 'STRING' } },
        required: ['title', 'duration', 'start', 'why'],
        propertyOrdering: ['title', 'duration', 'start', 'why'],
      },
    },
    headsUp: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['greeting', 'headline', 'focusId', 'plan', 'remove', 'decisions', 'adds', 'headsUp'],
  propertyOrdering: ['greeting', 'headline', 'focusId', 'plan', 'remove', 'decisions', 'adds', 'headsUp'],
};

const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const clockText = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const localDayOf = (iso, tz) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

// The request's calendar facts, trimmed to sane values (the browser parses the calendar, so it sends them).
function cleanReviewRequest(body) {
  const int = (v, lo, hi) => (Number.isFinite(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Math.round(Number(v)) : null);
  const events = (Array.isArray(body?.events) ? body.events : []).slice(0, 30).flatMap((e) => {
    const start = int(e?.start, 0, 1440);
    const end = int(e?.end, 0, 1440);
    return start !== null && end !== null && end > start ? [{ title: clip(e.title, 80), start, end, free: Boolean(e.free) }] : [];
  });
  const gaps = (Array.isArray(body?.gaps) ? body.gaps : []).slice(0, 20).flatMap((g) => {
    const start = int(g?.[0], 0, 1440);
    const end = int(g?.[1], 0, 1440);
    return start !== null && end !== null && end > start ? [[start, end]] : [];
  });
  return {
    energy: ['low', 'ok', 'high'].includes(body?.energy) ? body.energy : null,
    note: clip(body?.note, 600),
    events,
    gaps,
    now: int(body?.now, 0, 1440) ?? 0,
    end: int(body?.end, 0, 1440) ?? 22 * 60,
  };
}

// Splits the user's open items into the lists the review works with.
function reviewLists(ctx) {
  const tasks = ctx.items.filter((i) => i.bucket === 'task' && !i.done);
  const overdue = tasks.filter((i) => !i.repeat && i.due && i.due < ctx.today);
  const overdueIds = new Set(overdue.map((i) => i.id));
  const today = tasks.filter((i) => i.pinned && !overdueIds.has(i.id));
  const candidates = tasks
    .filter((i) => !i.pinned && !i.repeat && !overdueIds.has(i.id) && (!i.due || i.due <= ctx.today))
    .sort((a, b) => a.priority - b.priority || (a.due || '9999').localeCompare(b.due || '9999'))
    .slice(0, 60);
  return { tasks, overdue, today, candidates };
}

function reviewPrompt(ctx, req, lists) {
  const area = (i) => ctx.priorities.find((p) => p.id === i.area)?.name ?? 'no priority';
  const carried = (i) => (i.pinned && i.pinned < ctx.today ? daysBetween(i.pinned, ctx.today) : 0);
  const line = (i) =>
    `${i.id}: ${i.title} [${area(i)}${i.duration ? `, ~${i.duration}m` : ''}${i.time ? `, fixed at ${i.time}` : ''}${i.due ? `, ${i.deadline ? 'DEADLINE' : 'scheduled for'} ${i.due}` : ''}` +
    `, P${i.priority}${i.repeat ? ', recurring' : ''}${carried(i) ? `, carried ${carried(i)}d` : ''}${i.project ? `, in "${i.project}"` : ''}]`;
  const list = (items) => (items.length ? items.map(line).join('\n') : '(none)');
  const weekday = new Date().toLocaleDateString('en-GB', { weekday: 'long', timeZone: ctx.tz });

  const upcoming = lists.tasks
    .filter((i) => i.due && i.due > ctx.today && daysBetween(ctx.today, i.due) <= 7)
    .sort((a, b) => a.due.localeCompare(b.due))
    .map((i) => `${i.title} (${i.deadline ? 'deadline' : 'scheduled'} ${i.due}, in ${daysBetween(ctx.today, i.due)}d)`);
  const yesterday = ctx.items
    .filter((i) => i.bucket === 'task' && i.done && i.doneAt && daysBetween(localDayOf(i.doneAt, ctx.tz), ctx.today) === 1)
    .map((i) => i.title);
  // An unfinished step (including a recurring habit) is already a way forward, regardless of recent completions.
  const projects = ctx.items
    .filter((i) => isParent(i) && !i.done && i.stage === 'active')
    .filter((parent) => !ctx.items.some((i) => i.project === parent.title && !i.done && ['task', 'inbox'].includes(i.bucket)))
    .map((parent) => `"${parent.title}": no next step defined`);

  const gaps = req.gaps.length ? req.gaps.map(([s, e]) => `${clockText(s)}-${clockText(e)} (${e - s}m)`).join(', ') : 'none left';
  const events = req.events.length
    ? req.events.map((e) => `${clockText(e.start)}-${clockText(e.end)} ${e.title}${e.free ? ' (marked free)' : ''}`).join('\n')
    : '(no events)';
  const free = ctx.freeMinutes ?? req.gaps.reduce((n, [s, e]) => n + (e - s), 0);

  return (
    `Today is ${weekday} ${ctx.today}. It is ${clockText(req.now)} now. Planning cutoff (nothing scheduled after): ${clockText(req.end)}.\n\n` +
    profileText(ctx) +
    (ctx.priorities.length ? `${prioritiesList(ctx)}\nHow each is doing:\n${activityText(ctx)}\n\n` : '') +
    `Calendar events today:\n${events}\n\nFree gaps (usable time, minutes after now): ${gaps}. Total free: ${free} minutes.\n\n` +
    `Energy today: ${req.energy ?? 'not said'}.\nNote from the user for today: ${req.note || '(none)'}\n\n` +
    `OVERDUE (decide each):\n${list(lists.overdue)}\n\nALREADY IN TODAY'S LIST:\n${list(lists.today)}\n\n` +
    `BACKLOG (can be pulled into today):\n${list(lists.candidates)}\n\n` +
    `Coming up in the next 7 days (information only, not for today): ${upcoming.length ? upcoming.join('; ') : '(nothing dated)'}\n` +
    `Finished yesterday: ${yesterday.length ? yesterday.slice(0, 8).join('; ') : '(nothing)'}\n` +
    `Active projects/goals needing attention: ${projects.length ? projects.join('; ') : '(none)'}`
  );
}

// Turns the model's answer into something safe to show and apply: only real ids from the lists it was given, valid times,
// and the time-blocked picks fitted to the free time.
// Practical nudges worked out from the data itself, so the heads-up panel is useful even when the model says little. Each is
// { text, ref } where ref (a lowercased title) lets us skip it if the model already mentioned that task.
function ruleHeadsUp(ctx, lists, req, { plan = [], remove = [], blockedTotal = 0, light = false } = {}) {
  const out = [];
  const inPlan = new Set(plan.map((p) => p.id));
  const removed = new Set(remove.map((p) => p.id));
  const name = (i) => `“${clip(i.title, 40)}”`;
  const days = (i) => daysBetween(ctx.today, i.due);
  const add = (text, ref = '') => out.push({ text, ref: ref.toLowerCase() });
  const weekday = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

  // A real deadline (not just a day the task is scheduled for) in the next two days, for something not being worked on today.
  const soon = lists.tasks
    .filter((i) => !i.repeat && i.deadline && i.due && days(i) >= 1 && days(i) <= 2 && (!i.pinned || removed.has(i.id)) && !inPlan.has(i.id))
    .sort((a, b) => a.due.localeCompare(b.due))
    .slice(0, 2);
  for (const i of soon) add(`${name(i)} is due ${days(i) === 1 ? 'tomorrow' : 'in 2 days'}. Even 20 minutes on it today would stop it becoming a scramble.`, i.title);

  // Something that keeps slipping from day to day.
  const slipping = lists.today
    .filter((i) => !i.repeat && (!i.duration || i.duration < 120) && !removed.has(i.id) && i.pinned && i.pinned < ctx.today && daysBetween(i.pinned, ctx.today) >= 3)
    .sort((a, b) => a.pinned.localeCompare(b.pinned))[0];
  if (slipping) add(`${name(slipping)} has been carried over for ${daysBetween(slipping.pinned, ctx.today)} days. Try splitting it into a smaller first step, or let it go.`, slipping.title);

  if (lists.overdue.length >= 3) add(`${lists.overdue.length} tasks are overdue. Finish one first, and send the rest to the Backlog if they no longer matter.`);

  if (!light && !req.gaps.length && req.now < req.end) add('Your calendar has no free gaps left today. Keep only what is essential and let the rest wait.');
  else if (!light && blockedTotal >= 6 * 60 && blockedTotal <= MAX_BLOCKED_DAY) add('A long day ahead. Leave a short break between the big blocks.');

  // On a light day: what was pushed back but has a deadline this week.
  if (light) {
    const dated = remove.map((p) => ctx.items.find((i) => i.id === p.id)).filter((i) => i?.deadline && i.due && days(i) <= 7).sort((a, b) => a.due.localeCompare(b.due));
    if (dated.length) add(`Pushed back with a deadline this week: ${dated.slice(0, 3).map((i) => `${name(i)} (${weekday(i.due)})`).join(', ')}. Pick them up on a lighter day, before then.`, dated[0].title);
  }
  return out;
}

// The model's notes first, then the rule-based ones it didn't already cover, up to `max` in all.
function mergeHeadsUp(model, rules, max = 5) {
  const mine = (Array.isArray(model) ? model : []).map((t) => clip(t, 240)).filter(Boolean).slice(0, 3);
  const extra = rules.filter((r) => !r.ref || !mine.some((m) => m.toLowerCase().includes(r.ref))).map((r) => r.text);
  return [...mine, ...extra].slice(0, max);
}

function cleanReview(ctx, r, req, lists) {
  const byId = new Map([...lists.today, ...lists.candidates, ...lists.overdue].map((i) => [i.id, i]));
  const todayIds = new Set(lists.today.map((i) => i.id));
  const overdueIds = new Set(lists.overdue.map((i) => i.id));
  const start = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) < 1440 ? Math.round(Number(v)) : -1);
  // A start time is only kept if the whole block sits inside a free gap and clear of the blocks already placed.
  const taken = [];
  const place = (at, length) => {
    if (at < 0 || !req.gaps.some(([s, e]) => at >= s && at + length <= e) || taken.some(([s, e]) => at < e && at + length > s)) return -1;
    taken.push([at, at + length]);
    return at;
  };
  const row = (i) => ({ id: i.id, title: i.title, duration: i.duration || null, blocked: isBlockedTask(i), area: ctx.priorities.find((p) => p.id === i.area)?.name ?? null, carried: i.pinned && i.pinned < ctx.today ? daysBetween(i.pinned, ctx.today) : 0, overdue: overdueIds.has(i.id) });

  const removeIds = new Set();
  const remove = [];
  for (const x of Array.isArray(r.remove) ? r.remove : []) {
    const item = byId.get(x?.id);
    if (!item || !todayIds.has(item.id) || item.repeat || removeIds.has(item.id)) continue;
    removeIds.add(item.id);
    remove.push({ ...row(item), why: clip(x.why, 160) });
  }

  // Time budget: what the free time allows, and never past 8 hours of blocked work in the day, plus what the removals give back.
  const given = [...removeIds].reduce((n, id) => n + blockCost(byId.get(id)), 0);
  const heldToday = lists.today.reduce((n, i) => n + blockCost(i), 0);
  let budget = Math.min(freeMinutes(ctx, ctx.items), MAX_BLOCKED_DAY - heldToday) + given;
  // (A short added task the user gave a time for keeps that time; longer ones must fit a free gap.)
  const adds = (Array.isArray(r.adds) ? r.adds : []).slice(0, 5).flatMap((a) => {
    const title = clip(a?.title, 120);
    const duration = cleanDuration(a?.duration);
    return title ? [{ title, duration, start: duration >= MIN_BLOCK ? place(start(a.start), duration) : start(a.start), why: clip(a.why, 160) }] : [];
  });
  budget -= adds.reduce((n, a) => n + (a.duration >= MIN_BLOCK ? a.duration : 0), 0);

  const seen = new Set();
  const plan = [];
  for (const x of Array.isArray(r.plan) ? r.plan : []) {
    const item = byId.get(x?.id);
    if (!item || seen.has(item.id) || removeIds.has(item.id)) continue;
    const alreadyIn = todayIds.has(item.id);
    if (!alreadyIn) {
      if (blockCost(item) > budget) continue; // doesn't fit the free time
      budget -= blockCost(item);
    }
    seen.add(item.id);
    plan.push({ ...row(item), start: isBlockedTask(item) && !item.time ? place(start(x.start), blockCost(item)) : -1, why: clip(x.why, 160) });
  }

  const decided = new Set();
  const decisions = [];
  for (const x of Array.isArray(r.decisions) ? r.decisions : []) {
    const item = byId.get(x?.id);
    if (!item || seen.has(item.id) || decided.has(item.id) || !(overdueIds.has(item.id) || todayIds.has(item.id))) continue;
    const action = ['today', 'later', 'split'].includes(x.action) ? x.action : 'later';
    if (action === 'split' && item.repeat) continue;
    decided.add(item.id);
    decisions.push({ ...row(item), action, why: clip(x.why, 160) });
  }

  // What the day holds if everything is applied; over the limit, say so whatever the model wrote.
  const blockedTotal =
    lists.today.filter((i) => !removeIds.has(i.id) && !seen.has(i.id)).reduce((n, i) => n + blockCost(i), 0) +
    plan.reduce((n, p) => n + (p.blocked ? p.duration || DEFAULT_BLOCK : 0), 0) +
    adds.reduce((n, a) => n + (a.duration >= MIN_BLOCK ? a.duration : 0), 0);
  const headsUp = mergeHeadsUp(r.headsUp, ruleHeadsUp(ctx, lists, req, { plan, remove, blockedTotal }));

  return {
    overloadMinutes: blockedTotal > MAX_BLOCKED_DAY ? blockedTotal : 0,
    greeting: clip(r.greeting, 300),
    headline: clip(r.headline, 400),
    focusId: seen.has(r.focusId) ? r.focusId : '',
    plan,
    remove,
    decisions,
    adds,
    headsUp,
    gaps: req.gaps,
  };
}

// ---------- how the user feels today ----------
// The daily review opens by asking: great (P1-P3 tasks), low energy (P1 and P2 only) or survival (P1 only). The choice is
// a priority cap. On a great day director plans as usual with P4 left out; on the other two days the day is picked by
// rules (no model needed) and director only writes the greeting.
const MOOD_CAP = { great: 3, low: 2, survival: 1 };
const MODE_LABEL = { low: 'Low energy', survival: 'Survival' };

// Which tasks stay in (or are pulled into) today for a cap of 1 or 2, and which are pushed back. Items are only read here.
function planMode(ctx, cap) {
  const today = ctx.today;
  const open = ctx.items.filter((i) => i.bucket === 'task' && !i.done);
  const overdue = (i) => !i.repeat && i.due && i.due < today;
  const inToday = open.filter((i) => i.pinned && !overdue(i));
  const keep = new Map(); // id -> why
  for (const i of open) {
    // Recurring tasks follow the same priority rules: a pushed-back one is skipped, and the next occurrence comes round later.
    if (i.priority === 1 && !(i.due && i.due > today)) keep.set(i.id, 'P1');
    else if (cap >= 2 && i.priority === 2 && (i.pinned || (i.due && i.due <= today)) && !overdue(i)) keep.set(i.id, 'P2');
  }
  const pushed = inToday.filter((i) => !keep.has(i.id));
  return { keep, pushed, open };
}

// The daily review on a light or survival day: the same selection as the mode switch, with the model only writing the
// words (a warm greeting and a one-line headline), so the plan can never disagree with the chip.
const LIGHT_PROMPT = `You are the user's chief of staff, doing their daily review in their task app. They told you they are feeling
"{MODE}" today, so the list has been cut down to their top-priority tasks only.

Write:
- greeting: one or two warm, human sentences that respond to the mode. If it is a rest day, give permission to rest; if
  they are short on time, be brisk and reassuring. No cheerfulness theatre, no medical advice.
- headline: one short sentence on what the day now looks like.
- headsUp: 0-2 short notes, each with a concrete suggestion (for example a pushed-back task with a deadline soon, and when
  to pick it up again).`;

const LIGHT_SCHEMA = {
  type: 'OBJECT',
  properties: { greeting: { type: 'STRING' }, headline: { type: 'STRING' }, headsUp: { type: 'ARRAY', items: { type: 'STRING' } } },
  required: ['greeting', 'headline', 'headsUp'],
  propertyOrdering: ['greeting', 'headline', 'headsUp'],
};

async function lightDay(ctx, body, req) {
  const mode = body.mood === 'survival' ? 'survival' : 'low';
  const { keep, pushed, open } = planMode(ctx, MOOD_CAP[mode]);
  const overdueIds = new Set(reviewLists(ctx).overdue.map((i) => i.id));
  const row = (i) => ({ id: i.id, title: i.title, duration: i.duration || null, blocked: isBlockedTask(i), area: ctx.priorities.find((p) => p.id === i.area)?.name ?? null, carried: i.pinned && i.pinned < ctx.today ? daysBetween(i.pinned, ctx.today) : 0, overdue: overdueIds.has(i.id) });
  const plan = open.filter((i) => keep.has(i.id)).map((i) => ({ ...row(i), start: -1, why: keep.get(i.id) }));
  const remove = pushed.map((i) => ({ ...row(i), why: 'Pushed back for today.' }));
  let r = {};
  try {
    r = await gemini(ctx, {
      system: LIGHT_PROMPT.replace('{MODE}', MODE_LABEL[mode]),
      prompt: `Today is ${ctx.today}.\n${profileText(ctx)}Note from the user: ${req.note || '(none)'}\nKept for today: ${plan.map((p) => p.title).join('; ') || '(nothing)'}\nPushed back: ${remove.length} task(s).`,
      schema: LIGHT_SCHEMA,
      timeoutMs: 30000,
    });
  } catch (err) {
    console.error('light day: model unavailable, using plain wording:', err.message);
  }
  const fallback = mode === 'survival' ? "Survival mode. Only your P1s are left, everything else can wait." : "Low energy today. Only your P1 and P2 tasks are left.";
  return {
    light: mode,
    overloadMinutes: 0,
    greeting: clip(r.greeting, 300) || fallback,
    headline: clip(r.headline, 400) || (plan.length ? `${plan.length} thing${plan.length === 1 ? '' : 's'} kept for today.` : 'Nothing has to be done today.'),
    focusId: '',
    plan,
    remove,
    decisions: [],
    adds: [],
    headsUp: mergeHeadsUp(r.headsUp, ruleHeadsUp(ctx, reviewLists(ctx), req, { plan, remove, light: true }), 4),
    gaps: req.gaps,
  };
}

async function morningReview(ctx, body) {
  await loadPriorities(ctx);
  const req = cleanReviewRequest(body);
  if (body?.mood === 'low' || body?.mood === 'survival') return lightDay(ctx, body, req);
  const lists = reviewLists(ctx);
  // A great day takes P1-P3 only: P4 tasks are never suggested and any already in today are offered back to the Backlog.
  lists.candidates = lists.candidates.filter((i) => i.priority <= 3);
  const r = await gemini(ctx, { system: REVIEW_PROMPT, prompt: reviewPrompt(ctx, req, lists), schema: REVIEW_SCHEMA, timeoutMs: 50000 });
  const review = cleanReview(ctx, r, req, lists);
  const priorityOf = new Map(lists.tasks.map((i) => [i.id, i.priority]));
  review.plan = review.plan.filter((p) => (priorityOf.get(p.id) ?? 3) <= 3);
  for (const i of lists.today) {
    if (i.priority <= 3 || review.remove.some((x) => x.id === i.id)) continue;
    review.plan = review.plan.filter((p) => p.id !== i.id);
    review.remove.push({ id: i.id, title: i.title, duration: i.duration || null, blocked: isBlockedTask(i), area: ctx.priorities.find((p) => p.id === i.area)?.name ?? null, carried: 0, overdue: false, why: 'P4: left for another day.' });
  }
  ensureEssentials(ctx, review, lists, req);
  return review;
}

// A safety net under the model's plan, so the review never says "nothing needs pushing" when something plainly does:
// (1) every P1 and everything scheduled for today comes in (if the free time allows), and (2) each of the user's top two
// ranked priorities that has open tasks gets at least one of them in the day. Mutates review.plan.
function ensureEssentials(ctx, review, lists, req) {
  const todayIds = new Set(lists.today.map((i) => i.id));
  const removed = new Set(review.remove.map((x) => x.id));
  const overdueIds = new Set(lists.overdue.map((i) => i.id));
  const planned = new Set(review.plan.map((p) => p.id));
  const areaId = (i) => {
    if (ctx.priorities.some((p) => p.id === i.area)) return i.area;
    const cat = String(i.category ?? '').trim().toLowerCase();
    return cat ? ctx.priorities.find((p) => p.name.trim().toLowerCase() === cat)?.id ?? null : null;
  };
  const row = (i, why) => ({
    id: i.id, title: i.title, duration: i.duration || null, blocked: isBlockedTask(i),
    area: ctx.priorities.find((p) => p.id === areaId(i))?.name ?? null, carried: 0, overdue: overdueIds.has(i.id), start: -1, why,
  });
  const held = lists.today.filter((i) => !removed.has(i.id)).reduce((n, i) => n + blockCost(i), 0);
  let budget =
    Math.min(freeMinutes(ctx, ctx.items), MAX_BLOCKED_DAY - held) +
    review.remove.reduce((n, x) => n + (x.blocked ? x.duration || DEFAULT_BLOCK : 0), 0) -
    review.plan.reduce((n, p) => n + (todayIds.has(p.id) ? 0 : p.blocked ? p.duration || DEFAULT_BLOCK : 0), 0) -
    review.adds.reduce((n, a) => n + (a.duration >= MIN_BLOCK ? a.duration : 0), 0);
  const take = (i, why) => {
    if (planned.has(i.id) || removed.has(i.id) || todayIds.has(i.id) || blockCost(i) > budget) return false;
    budget -= blockCost(i);
    planned.add(i.id);
    review.plan.push(row(i, why));
    return true;
  };

  // 1. P1s and things scheduled for today (the candidates are already P1-P3 and never dated later).
  for (const i of lists.candidates) {
    if (i.priority === 1) take(i, i.due === ctx.today ? 'P1, scheduled for today' : 'P1: top priority');
    else if (i.due === ctx.today) take(i, 'Scheduled for today');
  }

  // 2. Alignment with the top ranked priorities: something from each of the first two, unless the day already has it.
  const inDay = (id) =>
    lists.today.some((i) => !removed.has(i.id) && areaId(i) === id) || lists.candidates.some((i) => planned.has(i.id) && areaId(i) === id);
  for (const p of ctx.priorities.slice(0, 2)) {
    if (inDay(p.id)) continue;
    const options = lists.candidates
      .filter((i) => !planned.has(i.id) && areaId(i) === p.id)
      .sort((a, b) => a.priority - b.priority || (a.due || '9999').localeCompare(b.due || '9999'));
    const pick = options.find((i) => blockCost(i) <= budget);
    if (pick) take(pick, `Keeps ${p.name} moving today`);
  }
  if (review.plan.length && !review.focusId) review.focusId = review.plan[0].id;
}

// ---------- suggesting steps for a project or goal ----------

// n = the most steps to suggest. Short and few on purpose: a wall of long steps is more work to read than to skip.
const stepsPrompt = (n) => `You turn a vague project or goal into the next few things to actually do.

Suggest at most ${n} next steps:
- Short: 2-6 words, imperative, no explanation ("Sketch the capture screen", "Set up the repo"). Never a sentence.
- Concrete and finishable in one sitting (5-90 minutes). The very first is small and easy to start today.
- Only the next few steps, not the whole plan. Skip generic phases (define the problem, plan, research, wireframe) unless the
  project is truly a blank slate, build on what's already done, and never repeat an existing sub-task.
- Fewer is better: if only one or two steps are clear, return just those.
- A recurring practice step ONLY for a skill or habit goal (learning, fitness, an instrument...), at most one, and
  specific ("Do 2 practice problems"), never generic ("Dedicate time to X"). Projects (things to build or make) never get one.

For each step give a duration estimate in minutes and repeat.every = "none" unless it is that practice step
("day" or "week"; days = the weekdays for weekly, otherwise []).`;

const STEPS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    steps: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { title: { type: 'STRING' }, duration: { type: 'INTEGER' }, repeat: REPEAT_SCHEMA },
        required: ['title', 'duration', 'repeat'],
        propertyOrdering: ['title', 'duration', 'repeat'],
      },
    },
  },
  required: ['steps'],
};

// ---------- splitting a task that keeps getting put off ----------

const SPLIT_PROMPT = `You help someone who keeps putting off a task: it has been carried over in their "today" list for days.
Break it into 2-5 smaller, concrete steps, each doable in one short sitting (5-45 minutes), in the order they'd be done.
Make the first step small and easy to start (e.g. "Open the doc and write the headings"). Titles are short and
imperative, and specific to this task; don't add generic advice steps. Give each a realistic duration in minutes.`;

const SPLIT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    steps: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { title: { type: 'STRING' }, duration: { type: 'INTEGER' } },
        required: ['title', 'duration'],
        propertyOrdering: ['title', 'duration'],
      },
    },
  },
  required: ['steps'],
};

// The steps replace the task: the first stays in today, the rest wait in the Backlog. Context is carried over.
async function splitTask(ctx, item) {
  const r = await gemini(ctx, {
    system: SPLIT_PROMPT,
    prompt: `Task: ${item.title}\n${item.details ? `Details: ${item.details}\n` : ''}${item.project ? `Part of: ${item.project}\n` : ''}` +
      `Carried over since: ${item.pinned}`,
    schema: SPLIT_SCHEMA,
  });
  return (r.steps ?? []).slice(0, 5).map((step, n) => {
    const c = normalise(ctx, { title: step.title, bucket: 'task', project: item.project, tags: item.tags }, item.source);
    return Object.assign(c, {
      priority: item.priority, area: item.area ?? null, category: item.category ?? null, categoryAuto: Boolean(item.categoryAuto),
      categoryLocked: Boolean(item.categoryLocked), duration: cleanDuration(step.duration), durationGiven: false,
      // Only the first step goes in today, so only it keeps the task's date, time and notes.
      pinned: n === 0 ? ctx.today : null, due: n === 0 ? item.due : null, time: n === 0 ? item.time ?? null : null,
      details: n === 0 ? item.details ?? '' : '', rank: n,
    });
  });
}

async function suggestSteps(ctx, parent, max = 5) {
  const linked = ctx.items.filter((i) => i.project === parent.title);
  const list = (items) => (items.length ? items.map((i) => `- ${i.title}${i.repeat ? ' (recurring)' : ''}`).join('\n') : '(none)');
  const r = await gemini(ctx, {
    system: stepsPrompt(max),
    prompt:
      `${parent.bucket === 'goal' ? 'Goal' : 'Project'}: ${parent.title}\n` +
      (parent.details ? `Description: ${parent.details}\n` : '') +
      `\nOpen sub-tasks:\n${list(linked.filter((i) => i.bucket === 'task' && !i.done))}\n` +
      `\nDone sub-tasks:\n${list(linked.filter((i) => i.bucket === 'task' && i.done && !i.recurringOf))}\n` +
      `\nNotes:\n${list(linked.filter((i) => i.bucket === 'note'))}`,
    schema: STEPS_SCHEMA,
  });
  // One habit per project/goal is plenty: if it already has a recurring sub-task, drop suggested ones.
  const hasHabit = linked.some((i) => i.bucket === 'task' && i.repeat && !i.done);
  const steps = (r.steps ?? []).filter((step) => !(hasHabit && step.repeat?.every && step.repeat.every !== 'none'));
  return steps.slice(0, max).map((step, n) => {
    const item = normalise(ctx, { title: step.title, bucket: 'task', project: parent.title, repeat: step.repeat }, `Suggested for ${parent.title}`);
    Object.assign(item, { duration: cleanDuration(step.duration), durationGiven: false, pinned: null, rank: n, suggested: true, area: parent.area ?? null });
    return item;
  });
}

// ---------- suggestions from calendar events ----------

const EVENT_PROMPT = `You look at someone's upcoming calendar events and suggest preparation or follow-up tasks, following the
user's own "Instructions for task suggestions" above everything else. Example: if the instructions say to pre-read the day
before each lecture, suggest "Pre-read: <lecture name>" for the day before every lecture in the list. Suggest only what those
instructions call for; the rest of what you know about them (profile, rules for planning) is background for timing, length and
priority, not a reason to invent extra tasks. If the instructions call for nothing, return an empty list. Never suggest anything
for an event that is itself a task, a reminder or a free/busy block. Do not repeat a task they already have (see "Already
on their lists"), and do not suggest the same thing twice. Each suggestion names the event it is for by its key, and
"due" is the day the task should be done by (a real date from today up to the event's own day; for "the day before", that is the
day before the event, but never earlier than today, and if that day has passed skip the suggestion). Titles are short and
imperative and mention the event. duration is realistic minutes; priority 1 (urgent) to 4 (low): usually 3. "reason" is a
few words on why, e.g. "Lecture tomorrow".`;

const EVENT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    suggestions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          eventKey: { type: 'STRING' }, title: { type: 'STRING' }, due: { type: 'STRING' }, duration: { type: 'INTEGER' },
          priority: { type: 'INTEGER' }, reason: { type: 'STRING' },
        },
        required: ['eventKey', 'title', 'due', 'duration', 'priority', 'reason'],
        propertyOrdering: ['eventKey', 'title', 'due', 'duration', 'priority', 'reason'],
      },
    },
  },
  required: ['suggestions'],
};

// The browser parses the calendar, so it sends the next days' events; they're trimmed here, and each gets a key the model refers to.
function cleanEventRequest(body, today) {
  return (Array.isArray(body?.events) ? body.events : []).slice(0, 80).flatMap((e, n) => {
    const date = String(e?.date ?? '');
    const title = clip(e?.title, 100);
    if (!isValidDate(date) || date < today || daysBetween(today, date) > 14 || !title) return [];
    const time = /^\d{2}:\d{2}$/.test(String(e?.time ?? '')) ? e.time : '';
    const calendar = clip(e?.calendar, 100);
    return [{ key: `e${n}`, eventId: eventIdentity({ date, title, time, calendar }), date, title, time, calendar, allDay: Boolean(e?.allDay) }];
  });
}

function cleanAcceptedSuggestion(raw, today) {
  if (!raw || typeof raw.eventId !== 'string' || raw.eventId.length > 600 ||
      !isValidDate(raw.eventDate) || !isValidDate(raw.due) || raw.due > raw.eventDate ||
      daysBetween(today, raw.eventDate) > 14) return null;
  try {
    const [date, title, time, calendar] = JSON.parse(raw.eventId);
    if (date !== raw.eventDate || typeof title !== 'string' || !title || title.length > 100 ||
        typeof time !== 'string' || (time && !/^\d{2}:\d{2}$/.test(time)) || typeof calendar !== 'string' || calendar.length > 100) return null;
    return { eventId: eventIdentity({ date, title, time, calendar }), eventDate: date, due: raw.due };
  } catch {
    return null;
  }
}

async function eventSuggestions(ctx, body) {
  const events = cleanEventRequest(body, ctx.today);
  await loadPriorities(ctx);
  if (!ctx.profile?.suggest) return { suggestions: [], reason: 'no-instructions' };
  if (!events.length) return { suggestions: [], reason: 'no-events' };
  ctx.items = await ctx.store.load();
  const have = ctx.items
    .filter((i) => i.bucket === 'task' && (!i.done || (i.doneAt && daysBetween(i.doneAt.slice(0, 10), ctx.today) <= 14)))
    .slice(0, 150).map((i) => `- ${i.title}${i.due ? ` (due ${i.due})` : ''}${i.done ? ' (done)' : ''}`).join('\n');
  const acceptedBefore = await ctx.store.acceptedSuggestions(ctx.today);
  const r = await gemini(ctx, {
    system: EVENT_PROMPT,
    prompt: `Instructions for task suggestions (follow these):\n${ctx.profile.suggest}\n\n${profileText(ctx)}Today is ${ctx.today}.\n\nUpcoming events:\n` +
      events.map((e) => `${e.key} [identity ${e.eventId}]: ${e.date}${e.allDay ? ' (all day)' : e.time ? ` ${e.time}` : ''} ${e.title}`).join('\n') +
      `\n\nAlready on their lists:\n${have || '(nothing)'}\n\nAccepted preparation (event identity and preparation date; do not suggest again even with different wording):\n${acceptedBefore.join('\n') || '(none)'}`,
    schema: EVENT_SCHEMA,
    timeoutMs: 40000,
  });
  // Acceptance can happen on another device while the model is thinking. Check fresh data before returning.
  ctx.items = await ctx.store.load();
  const accepted = new Set(await ctx.store.acceptedSuggestions(ctx.today));
  const seen = new Set();
  const suggestions = (r.suggestions ?? []).flatMap((s) => {
    const ev = events.find((e) => e.key === s?.eventKey);
    const title = clip(s?.title, 120);
    if (!ev || !title || !isValidDate(s.due) || s.due < ctx.today || s.due > ev.date) return [];
    const idea = { eventId: ev.eventId, due: s.due, title };
    const dup = suggestionScope(idea);
    if (accepted.has(dup) || alreadyHaveSuggestion(idea, ctx.items)) return [];
    if (seen.has(dup)) return [];
    seen.add(dup);
    const p = Math.round(Number(s.priority));
    return [{ key: dup, eventId: ev.eventId, title, due: s.due, duration: cleanDuration(s.duration), priority: p >= 1 && p <= 4 ? p : 3, reason: clip(s.reason, 80), event: ev.title, eventDate: ev.date }];
  }).slice(0, 10);
  return { suggestions };
}

// ---------- auth ----------

const SESSION_DAYS = 60;
const encoder = new TextEncoder();

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// The session cookie is "<userId>.<issuedAt>.<expiry>.<signature>", signed with SESSION_SECRET. "Sign out everywhere"
// stores a cut-off time on the account; any session issued before it stops working.
const signSession = async (env, userId, issuedAt, expires) => {
  const body = `${userId}.${issuedAt}.${expires}`;
  return `${body}.${await hmac(env.SESSION_SECRET, `session:${body}`)}`;
};

// Who the session cookie belongs to ({ id, email, name }), or null. Removing someone's email from ALLOWED_EMAILS
// ends their session on the next request.
async function sessionUser(request, env) {
  const token = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get('cookie') || '')?.[1];
  const [userId, issuedAt, expires] = (token || '').split('.');
  if (!userId || !(Number(expires) > Date.now())) return null;
  if (!safeEqual(token, await signSession(env, userId, issuedAt, expires))) return null;
  const user = await env.DB.prepare(
    "SELECT u.id, u.email, u.name, (SELECT value FROM settings WHERE user_id = u.id AND key = 'sessionsValidFrom') AS valid_from FROM users u WHERE u.id = ?1",
  )
    .bind(userId)
    .first();
  if (!user || !allowedEmails(env).includes(user.email.toLowerCase())) return null;
  if (Number(issuedAt) <= Number(user.valid_from ?? 0)) return null; // signed out everywhere since this session began
  return { id: user.id, email: user.email, name: user.name };
}

const sessionCookie = (value, maxAge) =>
  `session=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// ---------- accounts: Google sign-in ----------
// Sign-in only asks Google who you are (scopes: openid email profile). director never gets access to anything in
// your Google account. Only emails in ALLOWED_EMAILS can have an account; the first one is the owner.

const allowedEmails = (env) => (env.ALLOWED_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
// The owner gets any data from before accounts and may use the server's API key. Set OWNER_EMAIL to name them;
// otherwise it's the first email in ALLOWED_EMAILS.
const isOwner = (env, email) => email.toLowerCase() === (env.OWNER_EMAIL || allowedEmails(env)[0] || '').trim().toLowerCase();
const isLocal = (url) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';

// The Google endpoints can be pointed at a fake one, but only when running on localhost.
const googleUrls = (env, url) => ({
  auth: (isLocal(url) && env.GOOGLE_AUTH_URL) || 'https://accounts.google.com/o/oauth2/v2/auth',
  token: (isLocal(url) && env.GOOGLE_TOKEN_URL) || 'https://oauth2.googleapis.com/token',
});

const randomToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

function decodeJwtPayload(jwt) {
  const part = String(jwt || '').split('.')[1];
  if (!part) return null;
  try {
    const bytes = Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

// The ID token came straight from Google's token endpoint over TLS, so its signature needn't be re-checked, but
// it must be for this app (aud), unexpired, answer this sign-in attempt (nonce), and have a verified email.
function checkIdToken(claims, { clientId, nonce, now }) {
  return Boolean(
    claims &&
      ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) &&
      claims.aud === clientId &&
      claims.exp > now &&
      claims.nonce === nonce &&
      (claims.email_verified === true || claims.email_verified === 'true') &&
      claims.sub &&
      claims.email,
  );
}

const redirect = (location, cookie) =>
  new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) } });
const oauthCookie = (value, maxAge) => `oauth=${value}; Path=/api/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// Finds or creates the account for a verified identity, hands the owner any data from before accounts existed,
// and returns the session cookie.
async function signIn(env, { sub, email, name }) {
  const now = new Date().toISOString();
  let user = await env.DB.prepare('SELECT id FROM users WHERE google_sub = ?1').bind(sub).first();
  if (user) {
    await env.DB.prepare('UPDATE users SET email = ?2, name = ?3 WHERE id = ?1').bind(user.id, email, name ?? null).run();
  } else {
    user = { id: crypto.randomUUID() };
    await env.DB.prepare('INSERT INTO users (id, google_sub, email, name, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
      .bind(user.id, sub, email, name ?? null, now)
      .run();
  }
  if (isOwner(env, email)) {
    await env.DB.batch([
      env.DB.prepare("UPDATE OR IGNORE items SET user_id = ?1 WHERE user_id = 'legacy'").bind(user.id),
      env.DB.prepare("UPDATE OR IGNORE settings SET user_id = ?1 WHERE user_id = 'legacy'").bind(user.id),
    ]);
  }
  const issuedAt = Date.now();
  const expires = issuedAt + SESSION_DAYS * 864e5;
  return sessionCookie(await signSession(env, user.id, issuedAt, expires), SESSION_DAYS * 86400);
}

async function handleAuth(request, env, url) {
  const method = request.method;
  const path = url.pathname;

  if (path === '/api/auth/config' && method === 'GET') {
    return json(200, { google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), dev: env.DEV_LOGIN === '1' && isLocal(url) });
  }

  if (path === '/api/auth/google/start' && method === 'GET') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return redirect('/?error=not-configured');
    const state = randomToken();
    const nonce = randomToken();
    const g = new URL(googleUrls(env, url).auth);
    g.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: `${url.origin}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      prompt: 'select_account',
    }).toString();
    return redirect(g.href, oauthCookie(`${state}.${nonce}`, 600));
  }

  if (path === '/api/auth/google/callback' && method === 'GET') {
    const fail = (code) => redirect(`/?error=${code}`, oauthCookie('', 0));
    if (url.searchParams.get('error')) return fail('google-denied');
    const [state, nonce] = (/(?:^|;\s*)oauth=([^;]+)/.exec(request.headers.get('cookie') || '')?.[1] || '').split('.');
    if (!state || !nonce || !safeEqual(url.searchParams.get('state') || '', state)) return fail('bad-state');
    const res = await fetch(googleUrls(env, url).token, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: url.searchParams.get('code') || '',
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${url.origin}/api/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
    }).catch(() => null);
    const claims = res?.ok ? decodeJwtPayload((await res.json().catch(() => ({}))).id_token) : null;
    if (!checkIdToken(claims, { clientId: env.GOOGLE_CLIENT_ID, nonce, now: Date.now() / 1000 })) return fail('google-failed');
    const email = String(claims.email).toLowerCase();
    if (!allowedEmails(env).includes(email)) return fail('not-allowed');
    return redirect('/', await signIn(env, { sub: claims.sub, email, name: claims.name }));
  }

  // Local development only: sign in as an allowed email without going through Google.
  if (path === '/api/auth/dev' && method === 'POST') {
    if (env.DEV_LOGIN !== '1' || !isLocal(url)) return json(404, { error: 'Not found' });
    const email = String((await readBody(request)).email || '').trim().toLowerCase();
    if (!allowedEmails(env).includes(email)) return json(403, { error: 'That email is not allowed' });
    return json(200, { ok: true }, { 'set-cookie': await signIn(env, { sub: `dev:${email}`, email, name: email.split('@')[0] }) });
  }

  if (path === '/api/logout' && method === 'POST') {
    return json(200, { ok: true }, { 'set-cookie': sessionCookie('', 0) });
  }
  return null;
}

// ---------- HTTP ----------

function json(status, body, headers = {}) {
  // Everything the API returns is private: never cached by the browser or a proxy.
  const base = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  return new Response(JSON.stringify(body), { status, headers: { ...base, ...headers } });
}

const SORT_TIMEOUT_MS = 2 * 60 * 1000; // after this, a dump still marked "sorting" is treated as stuck (same as the app)
const MAX_BODY = 5_000_000; // bytes; the biggest real request is an undo of a few hundred items
const readBody = (request) => request.json().catch(() => ({}));

const EDITABLE = [
  'title', 'details', 'bucket', 'priority', 'due', 'deadline', 'pinned', 'project', 'category', 'tags', 'done', 'repeat',
  'duration', 'durationGiven', 'time', 'slot', 'stage', 'area', 'color', 'checklist',
];

// "/side project" sets the category: everything from the slash to the end of that line, removed from the text.
// "/none" clears it. category is undefined when no /category was typed.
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

// Typed priority/duration win over the model's reading (only safe when the text is about one item).
function applyExplicit(item, { priority, duration }) {
  if (priority && item.bucket !== 'note' && item.bucket !== 'shopping') item.priority = priority;
  if (duration && item.bucket === 'task') Object.assign(item, { duration: cleanDuration(duration), durationGiven: true });
  item.title = stripExplicit(item.title, item.bucket);
}

// Detaches a project/goal's sub-tasks and notes (it was deleted or is no longer a project), adding them to `changed`.
function unlinkChildren(ctx, title, changed) {
  for (const i of ctx.items) {
    if (i.project === title) {
      i.project = null;
      changed.push(i);
    }
  }
}

// Applies a patch and returns every item it changed (renaming a project relinks its tasks).
// Items it removes (undoing a recurring task's completion) are collected in ctx.removed.
function applyPatch(ctx, item, patch) {
  const changed = [item];
  patch = { ...patch };

  // A tick or skip is meant for one occurrence of a recurring task. If the task has already moved on (the same request
  // arriving twice after a lost reply), it's ignored instead of being applied to the next occurrence as well.
  if ((patch.done === true || patch.skip) && item.repeat && patch.onDue && patch.onDue !== item.due) return [];
  // Normalised first, so renaming a project relinks its sub-tasks to the title it really ends up with.
  if ('title' in patch) patch.title = String(patch.title ?? '').trim().slice(0, 300) || item.title;

  // Recurring tasks: ticking one off logs a done copy and moves the task on; unticking that copy undoes it.
  if (patch.done === true && item.repeat && !item.done) {
    const copy = completeOccurrence(item, { id: crypto.randomUUID(), now: new Date().toISOString(), today: ctx.today });
    ctx.items.push(copy);
    return [item, copy];
  }
  const original = item.recurringOf && ctx.items.find((i) => i.id === item.recurringOf);
  if (patch.done === false && item.done && original) {
    undoOccurrence(item, original);
    ctx.items = ctx.items.filter((i) => i !== item);
    ctx.removed.push(item);
    return [original];
  }
  if (patch.skip && item.repeat) {
    skipOccurrence(item, ctx.today);
    return [item];
  }
  if ('repeat' in patch) {
    patch.repeat = item.bucket === 'task' || patch.bucket === 'task' ? cleanRepeat(patch.repeat, ctx.today) : null;
    if (sameRepeat(patch.repeat, item.repeat)) delete patch.repeat;
  }

  if (isParent(item) && patch.title && patch.title !== item.title) {
    for (const i of ctx.items) {
      if (i.project === item.title) {
        i.project = patch.title;
        changed.push(i);
      }
    }
  }
  if ('time' in patch) patch.time = cleanTime(patch.time);
  const oldDue = item.due;
  const oldPinned = item.pinned;
  const oldBucket = item.bucket;
  const oldTitle = item.title;
  const wasDone = Boolean(item.done);
  for (const k of EDITABLE) if (k in patch) item[k] = patch[k];
  // The app renders these fields, so they're coerced to what they should be whatever the request said.
  if (!BUCKETS.includes(item.bucket)) item.bucket = oldBucket;
  if ('priority' in patch) item.priority = Math.min(4, Math.max(1, Math.round(Number(item.priority)) || 3));
  for (const k of ['due', 'pinned']) if (k in patch && item[k] && !isValidDate(item[k])) item[k] = null;
  if ('deadline' in patch) item.deadline = Boolean(item.deadline);
  if (!item.due) item.deadline = false;
  if ('title' in patch) item.title = String(item.title ?? '').trim().slice(0, 300) || oldTitle;
  if ('details' in patch) item.details = String(item.details ?? '').slice(0, 5000);
  if ('checklist' in patch) item.checklist = Array.isArray(item.checklist) ? cleanShopping(item.checklist) : null;
  if ('color' in patch) item.color = NOTE_COLORS.includes(item.color) ? item.color : null;
  if ('area' in patch) item.area = item.area ? String(item.area).slice(0, 24) : null;
  for (const k of ['category', 'project']) if (k in patch) item[k] = item[k] ? String(item[k]).slice(0, 300) : null;
  if ('tags' in patch) item.tags = Array.isArray(item.tags) ? item.tags.slice(0, 10).map((t) => String(t).slice(0, 40)) : [];
  if ('duration' in patch) item.duration = cleanDuration(item.duration);
  if ('stage' in patch && !['active', 'idea', null].includes(item.stage)) item.stage = null;
  for (const k of ['done', 'durationGiven']) if (k in patch) item[k] = Boolean(item[k]);
  if ('slot' in patch && !(item.slot && isValidDate(item.slot.date) && Number.isFinite(item.slot.start))) item.slot = null;
  // A set time replaces any spot the block was dragged or locked to.
  if ('time' in patch) item.slot = null;
  // A duration cut below the block size (without a new time in the same edit) makes it a short task: drop its time and spot.
  if ('duration' in patch && !('time' in patch) && item.duration && item.duration < MIN_BLOCK) Object.assign(item, { time: null, slot: null });
  // A category set by hand (including "none") is locked: auto-grouping won't touch it.
  if ('category' in patch) Object.assign(item, { categoryAuto: Boolean(patch.categoryAuto), categoryLocked: !patch.categoryAuto });
  if ('done' in patch && Boolean(patch.done) !== wasDone) item.doneAt = patch.done ? new Date().toISOString() : null;
  // A project or goal that stops being one (changed to a task or note) leaves its sub-tasks unlinked, not orphaned.
  if (isParent({ bucket: oldBucket }) && !isParent(item)) unlinkChildren(ctx, item.title, changed);
  // Moving a recurring task into today makes it today's occurrence (due today, and ticking it counts for today).
  if (patch.pinned) pullIntoToday(item, ctx.today);
  // A new due date decides RAM membership: due today or earlier loads it, due later sends it back to the backlog.
  if (item.bucket === 'task' && item.due && item.due !== oldDue) {
    item.pinned = item.due <= ctx.today ? item.pinned || ctx.today : null;
  }
  if (item.bucket !== 'task') Object.assign(item, { pinned: null, repeat: null, time: null });
  if (item.bucket !== 'note') item.checklist = null;
  if (isParent(item)) Object.assign(item, { stage: item.stage || 'idea', project: null });
  // A new or changed schedule puts the task on its next occurrence.
  if (patch.repeat && item.repeat) startRepeat(item, ctx.today);
  // Entering or leaving RAM drops the item's place in the RAM order; it shows at the top until dragged.
  if (item.pinned !== oldPinned) item.ramRank = null;
  return changed;
}

// The items a dump turns into. subtaskOf: { project } when it was added inside a project/goal as a sub-task: everything it
// produces is then a task linked to that project/goal.
function itemsFromDump(ctx, sorted, text, inbox, subtaskOf) {
  const explicit = extractExplicit(text);
  return (sorted.length ? sorted : [{ title: text, bucket: 'note' }]).map((r) => {
    const c = normalise(ctx, r, text);
    if (inbox.suggestion) c.suggestion = inbox.suggestion;
    c.dumpId = inbox.id; // lets a retried dump request recognise it was already handled
    if (subtaskOf) Object.assign(c, { bucket: 'task', project: subtaskOf.project, stage: null, ...(c.bucket === 'task' ? {} : { pinned: null }) });
    if (sorted.length <= 1) applyExplicit(c, explicit);
    if (inbox.category) Object.assign(c, { category: inbox.category, categoryAuto: false, categoryLocked: true });
    return c;
  });
}

// Sorts a freshly dumped Inbox item after the response has gone out, replacing it with the sorted item(s).
// director takes seconds, and the user keeps using the app meanwhile, so afterwards everything is re-read: nothing from
// before the wait is written back, and if the Inbox item was deleted in the meantime nothing is created.
// Adds things to buy to the end of the shopping list (the `shopping` pref), skipping ones already on it unticked.
async function addToShopping(ctx, titles) {
  const prefs = JSON.parse((await ctx.store.getSetting('prefs')) || 'null') || {};
  const list = cleanShopping(prefs.shopping) ?? [];
  for (const t of titles) {
    const text = String(t ?? '').trim().replace(/^(buy|get|pick up)\s+/i, '').replace(/\s+/g, ' ');
    const label = text.charAt(0).toUpperCase() + text.slice(1);
    if (!label || list.some((r) => !r.done && r.text.toLowerCase() === label.toLowerCase())) continue;
    list.push({ id: crypto.randomUUID(), text: label.slice(0, 120), done: false });
  }
  await ctx.store.putSetting('prefs', JSON.stringify({ ...prefs, shopping: cleanShopping(list) }));
}

async function sortInBackground(env, ctx, item, text, subtaskOf = null) {
  const keepInInbox = async (err) => {
    // Never lose a dump: it stays in the Inbox with the reason, ready for a manual retry.
    console.error('sorting failed:', err.message);
    const current = (await ctx.store.load()).find((i) => i.id === item.id);
    if (current) await ctx.store.save([Object.assign(current, { sorting: false, sortError: err.message })]);
  };
  try {
    const sorted = await classify(ctx, text);
    ctx.items = await ctx.store.load();
    const inbox = ctx.items.find((i) => i.id === item.id);
    if (!inbox) return;
    // Things to buy go on the shopping list (kept in the prefs), not into the items; a sub-task added inside a project stays a task.
    const buy = subtaskOf ? [] : sorted.filter((r) => r.buy);
    const created = buy.length && buy.length === sorted.length ? [] : itemsFromDump(ctx, buy.length ? sorted.filter((r) => !r.buy) : sorted, text, inbox, subtaskOf);
    ctx.items = ctx.items.filter((i) => i.id !== item.id).concat(created);
    // Save first, then delete: a failure in between leaves a duplicate rather than losing the dump.
    if (buy.length) await addToShopping(ctx, buy.map((r) => r.title));
    if (created.length) await ctx.store.save(created);
    await ctx.store.remove(item.id);
    if (created.some((i) => i.bucket === 'task')) await regroupQuietly(ctx);
  } catch (err) {
    await keepInInbox(err);
  }
}

async function handleApi(request, env, url, execCtx) {
  const method = request.method;

  if (!env.SESSION_SECRET) return json(500, { error: 'The SESSION_SECRET secret is not set' });

  // Defence in depth on top of SameSite cookies: a request that changes something must come from this site.
  const origin = request.headers.get('origin');
  if (method !== 'GET' && method !== 'HEAD' && origin && origin !== url.origin) {
    return json(403, { error: 'Cross-origin request blocked' });
  }
  if (Number(request.headers.get('content-length')) > MAX_BODY) return json(413, { error: 'Request too large' });

  if (url.pathname.startsWith('/api/auth/') || url.pathname === '/api/logout') {
    const res = await handleAuth(request, env, url);
    if (res) return res;
  }

  const user = await sessionUser(request, env);
  if (!user) return json(401, { error: 'Login required' });
  // The browser says which account its saved data belongs to, so one person's offline changes can never be
  // applied to someone else's account on a shared device.
  const account = request.headers.get('x-account');
  if (account && account !== user.id) {
    return json(409, { error: "This device has another account's data", code: 'account-changed' });
  }
  const owner = isOwner(env, user.email);

  const tz = validTimeZone(request.headers.get('x-timezone') || 'UTC');
  const ctx = {
    userId: user.id,
    store: makeStore(env, user.id),
    removed: [],
    tz,
    today: localDate(tz),
    model: env.GEMINI_MODEL || DEFAULT_MODEL,
    // Everyone's API key lives in their own browser. The Worker's GEMINI_API_KEY is only a fallback for the owner.
    // Minutes of calendar time still free today, as the browser sees it (it has the calendar).
    freeMinutes: Number.isFinite(Number(request.headers.get('x-free-minutes') || NaN)) ? Math.min(1440, Math.max(0, Math.round(Number(request.headers.get('x-free-minutes'))))) : null,
    key: request.headers.get('x-gemini-key')?.trim() || (owner ? env.GEMINI_API_KEY : undefined),
  };
  ctx.items = await ctx.store.load();

  if (url.pathname === '/api/state' && method === 'GET') {
    // Daily housekeeping for recurring tasks: today's occurrences go into RAM, missed ones are skipped.
    await ctx.store.save(ctx.items.filter((i) => rollRecurring(i, ctx.today)));
    // Housekeeping for History: finished items older than HISTORY_DAYS are erased, except work inside a project or goal
    // that is still open (its progress and streaks are computed from those).
    const histCutoff = new Date(Date.now() - HISTORY_DAYS * 864e5).toISOString();
    const openParents = new Set(ctx.items.filter((i) => (i.bucket === 'project' || i.bucket === 'goal') && !i.done).map((i) => i.title));
    const stale = ctx.items.filter((i) => i.done && i.doneAt && i.doneAt < histCutoff && !(i.project && openParents.has(i.project))).map((i) => i.id);
    if (stale.length) {
      await ctx.store.removeMany(stale);
      const gone = new Set(stale);
      ctx.items = ctx.items.filter((i) => !gone.has(i.id));
    }
    const calendars = publicCalendars(await loadCalendars(ctx.store));
    const prefs = JSON.parse((await ctx.store.getSetting('prefs')) || 'null');
    return json(200, {
      items: ctx.items, binned: await ctx.store.loadBinned(), acceptedSuggestions: await ctx.store.acceptedSuggestions(ctx.today), model: ctx.model, hasKey: owner && Boolean(env.GEMINI_API_KEY), owner, today: ctx.today, calendars, prefs,
      user: { id: user.id, email: user.email, name: user.name },
    });
  }

  if (url.pathname === '/api/sessions/revoke' && method === 'POST') {
    await ctx.store.putSetting('sessionsValidFrom', String(Date.now()));
    return json(200, { ok: true }, { 'set-cookie': sessionCookie('', 0) });
  }

  if (url.pathname === '/api/prefs' && method === 'PUT') {
    const { prefs } = await readBody(request);
    const p = prefs && typeof prefs === 'object' ? prefs : {};
    const num = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
    const clean = {
      tabOrder: Array.isArray(p.tabOrder) ? p.tabOrder.slice(0, 20).map((k) => String(k).slice(0, 20)) : undefined,
      planEnd: num(p.planEnd, 0, 1440),
      planBuffer: num(p.planBuffer, 0, 120),
      ramView: ['list', 'calendar'].includes(p.ramView) ? p.ramView : undefined,
      priorities: cleanPriorities(p.priorities),
      autoReview: ['0', '1'].includes(p.autoReview) ? p.autoReview : undefined,
      profile: cleanProfile(p.profile),
      onboarded: typeof p.onboarded === 'string' && isValidDate(p.onboarded) ? p.onboarded : undefined,
      tutorial: typeof p.tutorial === 'string' && isValidDate(p.tutorial) ? p.tutorial : undefined,
      reviewDone: typeof p.reviewDone === 'string' && isValidDate(p.reviewDone) ? p.reviewDone : undefined,
      lastReview: typeof p.lastReview === 'string' && isValidDate(p.lastReview) ? p.lastReview : undefined,
      shopping: cleanShopping(p.shopping),
      theme: ['dark', 'light', 'contrast'].includes(p.theme) ? p.theme : undefined,
      parentFilter: ['all', 'project', 'goal'].includes(p.parentFilter) ? p.parentFilter : undefined,
    };
    await ctx.store.putSetting('prefs', JSON.stringify(clean));
    return json(200, { ok: true });
  }

  if (url.pathname === '/api/settings/calendars' && method === 'POST') {
    // Adds a calendar by its "secret address in iCal format". The link is a password in all but name: it's stored
    // here and never sent back to the browser, which only sees an id and the calendar's own name.
    const { url: raw } = await readBody(request);
    let icalUrl;
    try {
      icalUrl = new URL(String(raw ?? '').trim().replace(/^webcal:/i, 'https:'));
    } catch {
      return json(400, { error: "That doesn't look like a link" });
    }
    if (icalUrl.protocol !== 'https:') return json(400, { error: 'The link should start with https://' });
    const calendars = await loadCalendars(ctx.store);
    if (calendars.some((c) => c.url === icalUrl.href)) return json(400, { error: 'That calendar is already connected' });
    const text = await fetchCalendarText(icalUrl.href);
    if (!text) return json(400, { error: "Couldn't read a calendar from that link" });
    calendars.push({ id: crypto.randomUUID(), url: icalUrl.href, name: calendarName(text, `Calendar ${calendars.length + 1}`) });
    await ctx.store.putSetting('calendars', JSON.stringify(calendars));
    return json(200, { calendars: publicCalendars(calendars) });
  }

  const cm = url.pathname.match(/^\/api\/settings\/calendars\/([\w-]+)$/);
  if (cm && method === 'DELETE') {
    const calendars = (await loadCalendars(ctx.store)).filter((c) => c.id !== cm[1]);
    await ctx.store.putSetting('calendars', JSON.stringify(calendars));
    return json(200, { calendars: publicCalendars(calendars) });
  }

  const sp = url.pathname.match(/^\/api\/items\/([\w-]+)\/split$/);
  if (sp && method === 'POST') {
    const item = ctx.items.find((i) => i.id === sp[1] && i.bucket === 'task' && !i.done && !i.repeat);
    if (!item) return json(404, { error: 'Not found' });
    let created;
    try {
      created = await splitTask(ctx, item);
    } catch (err) {
      console.error('split failed:', err.message);
      return json(502, { error: err.message });
    }
    if (!created.length) return json(502, { error: 'No steps came back' });
    ctx.items = await ctx.store.load();
    if (!ctx.items.some((i) => i.id === item.id && i.bucket === 'task' && !i.done && !i.repeat)) {
      return json(409, { error: 'That task changed while it was being split' });
    }
    // Save first, then delete: a failure in between leaves a duplicate rather than losing the task.
    await ctx.store.save(created);
    await ctx.store.remove(item.id);
    return json(200, { created });
  }

  const sg = url.pathname.match(/^\/api\/items\/([\w-]+)\/suggest$/);
  if (sg && method === 'POST') {
    const parent = ctx.items.find((i) => i.id === sg[1] && isParent(i));
    if (!parent) return json(404, { error: 'Not found' });
    let created;
    try {
      created = await suggestSteps(ctx, parent);
    } catch (err) {
      console.error('suggest failed:', err.message);
      return json(502, { error: err.message });
    }
    await ctx.store.save(created);
    return json(200, { created });
  }

  const fm = url.pathname.match(/^\/api\/calendars\/([\w-]+)$/);
  if (fm && method === 'GET') {
    // Fetches one calendar's .ics for the browser (Google's feed can't be fetched from a web page directly).
    // Parsing happens in the browser; Cloudflare caches the feed for 5 minutes.
    const cal = (await loadCalendars(ctx.store)).find((c) => c.id === fm[1]);
    if (!cal) return json(404, { error: 'Calendar not found' });
    const fresh = url.searchParams.get('fresh') === '1'; // the Refresh button skips the 5-minute cache
    const text = await fetchCalendarText(cal.url, { cf: fresh ? { cacheTtl: -1 } : { cacheTtl: 300, cacheEverything: true } });
    if (!text) return json(502, { error: "Couldn't read that calendar right now" });
    return new Response(text, {
      headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" },
    });
  }

  if (url.pathname === '/api/dump' && method === 'POST') {
    // parent/as: added from inside a project or goal, as a sub-task ("task") or a note ("note").
    const { id: clientId, text: raw, parent, as, suggestion: rawSuggestion } = await readBody(request);
    const suggestion = cleanAcceptedSuggestion(rawSuggestion, ctx.today);
    const { text, category } = extractCategory(String(raw ?? ''));
    if (!text) return json(400, { error: 'Empty dump' });
    const project = parent && openProjects(ctx).includes(parent) ? parent : null;
    // The phone picks the id, so a retried request (e.g. after a dropped connection) can't create a duplicate.
    const id = /^[\w-]{8,64}$/.test(clientId || '') ? clientId : crypto.randomUUID();
    const existing = ctx.items.find((i) => i.id === id || i.dumpId === id);
    if (existing) {
      if (suggestion) await ctx.store.putSetting(`eventSuggestion:${suggestionScope(suggestion)}`, suggestion.eventDate);
      return json(200, { item: existing });
    }

    // A note added to a project/goal needs no sorting: save it as it is.
    if (as === 'note' && project) {
      const note = { ...normalise(ctx, { title: text, bucket: 'note', project }, text), id };
      await ctx.store.save([note]);
      return json(200, { item: note });
    }

    // Save to the Inbox straight away and sort after responding, so dumping feels instant.
    const item = { ...normalise(ctx, { title: text, bucket: 'inbox', project }, text), id, sorting: true };
    if (suggestion) item.suggestion = suggestion;
    if (category) Object.assign(item, { category, categoryAuto: false, categoryLocked: true });
    if (!(await ctx.store.insertIfAbsent(item))) {
      if (suggestion) await ctx.store.putSetting(`eventSuggestion:${suggestionScope(suggestion)}`, suggestion.eventDate);
      const again = (await ctx.store.load()).find((i) => i.id === id || i.dumpId === id);
      return json(200, { item: again ?? item });
    }
    ctx.items.push(item);
    execCtx.waitUntil(sortInBackground(env, ctx, item, text, project && as === 'task' ? { project } : null));
    if (suggestion) await ctx.store.putSetting(`eventSuggestion:${suggestionScope(suggestion)}`, suggestion.eventDate);
    return json(200, { item });
  }

  if (url.pathname === '/api/auto-group' && method === 'POST') {
    let plan;
    try {
      plan = await planGroups(ctx);
    } catch (err) {
      console.error('auto-group failed:', err.message);
      return json(502, { error: err.message });
    }
    ctx.items = await ctx.store.load();
    const changed = applyGroups(ctx.items, plan);
    await ctx.store.save(changed);
    return json(200, { updated: changed.length, categories: [...new Set(changed.map((i) => i.category).filter(Boolean))] });
  }

  if (url.pathname === '/api/event-suggestions' && method === 'POST') {
    try {
      return json(200, await eventSuggestions(ctx, await readBody(request)));
    } catch (err) {
      console.error('event suggestions failed:', err.message);
      return json(502, { error: err.message });
    }
  }

  if (url.pathname === '/api/heads-up' && method === 'POST') {
    // Practical warnings about deadlines, short slipping tasks and capacity, without a model or key.
    await loadPriorities(ctx);
    ctx.items = await ctx.store.load();
    const req = cleanReviewRequest(await readBody(request));
    return json(200, { notes: ruleHeadsUp(ctx, reviewLists(ctx), req).map((r) => r.text).slice(0, 3) });
  }

  if (url.pathname === '/api/morning-review' && method === 'POST') {
    let review;
    try {
      review = await morningReview(ctx, await readBody(request));
    } catch (err) {
      console.error('daily review failed:', err.message);
      return json(502, { error: err.message });
    }
    return json(200, review);
  }

  if (url.pathname === '/api/areas/assign' && method === 'POST') {
    let plan;
    try {
      plan = await planAreas(ctx);
    } catch (err) {
      console.error('assigning priorities failed:', err.message);
      return json(502, { error: err.message });
    }
    ctx.items = await ctx.store.load();
    const changed = applyAreas(ctx, ctx.items, plan);
    await ctx.store.save(changed);
    return json(200, { updated: changed.length });
  }

  if (url.pathname === '/api/reorder' && method === 'POST') {
    // ids = a list's new order after a drag. RAM has its own order (ramRank); every other list uses rank.
    // move = the dragged item and the category group it landed in, which locks its category.
    const { list, ids, move } = await readBody(request);
    const field = list === 'ram' ? 'ramRank' : 'rank';
    const changed = new Set();
    (Array.isArray(ids) ? ids : []).forEach((id, n) => {
      const item = ctx.items.find((i) => i.id === id);
      if (item && item[field] !== n) {
        item[field] = n;
        changed.add(item);
      }
    });
    const moved = move && ctx.items.find((i) => i.id === move.id);
    if (moved && 'stage' in move) {
      moved.stage = move.stage === 'active' ? 'active' : 'idea';
      changed.add(moved);
    } else if (moved) {
      Object.assign(moved, { category: cleanCategory(move.category), categoryAuto: false, categoryLocked: true });
      changed.add(moved);
    }
    await ctx.store.save([...changed]);
    return json(200, { updated: changed.size });
  }

  if (url.pathname === '/api/clear-tasks' && method === 'POST') {
    return json(200, { deleted: await ctx.store.clearTasks() });
  }

  if (url.pathname === '/api/clear-everything' && method === 'POST') {
    return json(200, { deleted: await ctx.store.clearAll() });
  }

  if (url.pathname === '/api/clear-history' && method === 'POST') {
    return json(200, { deleted: await ctx.store.clearDone() });
  }

  if (url.pathname === '/api/restore' && method === 'POST') {
    // Undo: puts back earlier copies of items (exactly as they were) and removes items the undone action created.
    const { items, remove } = await readBody(request);
    const validId = (id) => typeof id === 'string' && /^[\w-]{8,64}$/.test(id);
    // Only well-formed items go in: the app renders these fields, so a malformed one could break the page.
    const wellFormed = (i) =>
      i && typeof i === 'object' && validId(i.id) && BUCKETS.includes(i.bucket) && typeof i.title === 'string' &&
      !Number.isNaN(Date.parse(i.createdAt)) && (i.checklist == null || Array.isArray(i.checklist)) && (i.priority === undefined || [1, 2, 3, 4].includes(i.priority)) &&
      [i.due, i.pinned].every((d) => d == null || isValidDate(d)) && (i.doneAt == null || !Number.isNaN(Date.parse(i.doneAt)));
    // (A restored item is a live one again: it never keeps a bin mark.)
    const restored = (Array.isArray(items) ? items : []).filter(wellFormed).map(({ binned, ...rest }) => rest);
    const removed = (Array.isArray(remove) ? remove : []).filter(validId);
    await ctx.store.save(restored);
    await ctx.store.removeMany(removed);
    return json(200, { restored: restored.length, removed: removed.length });
  }

  const am = url.pathname.match(/^\/api\/items\/([\w-]+)\/amend$/);
  if (am && method === 'POST') {
    let item = ctx.items.find((i) => i.id === am[1]);
    if (!item) return json(404, { error: 'Not found' });
    const { text: raw } = await readBody(request);
    const { text, category } = extractCategory(String(raw ?? ''));
    if (!text && category === undefined) return json(400, { error: 'Empty text' });
    let patch = {};
    let warning = null;
    // Only a /category typed? Then there's nothing for the LLM to read.
    if (text) {
      try {
        patch = await amend(ctx, item, text);
      } catch (err) {
        // If the LLM is unavailable, still apply the edit as a plain rename.
        console.error('amend failed:', err.message);
        warning = err.message;
        patch = { title: text.slice(0, 300) };
      }
      // director took a while: apply the change to the item as it is now, not as it was when the request began.
      ctx.items = await ctx.store.load();
      item = ctx.items.find((i) => i.id === item.id);
      if (!item) return json(404, { error: 'That item was deleted' });
      // A typed "p1" or "45m" is applied exactly, whatever the model made of it (or if it wasn't reachable).
      const explicit = extractExplicit(text);
      const bucket = patch.bucket ?? item.bucket;
      if (explicit.priority && bucket !== 'note' && bucket !== 'shopping') {
        // What was typed beats what the model made of it, even when it's the item's current priority.
        if (explicit.priority !== item.priority) patch.priority = explicit.priority;
        else delete patch.priority;
      }
      if (explicit.duration && bucket === 'task') Object.assign(patch, { duration: cleanDuration(explicit.duration), durationGiven: true });
      if (patch.title) {
        patch.title = stripExplicit(patch.title, bucket);
        if (patch.title === item.title) delete patch.title;
      }
    }
    if (category !== undefined && category !== (item.category ?? null)) patch.category = category;
    await ctx.store.save(applyPatch(ctx, item, patch));
    for (const r of ctx.removed) await ctx.store.remove(r.id);
    return json(200, { item, changed: Object.keys(patch), warning });
  }

  const sm = url.pathname.match(/^\/api\/items\/([\w-]+)\/sort$/);
  if (sm && method === 'POST') {
    // Re-run auto-sorting on an Inbox item; it's replaced by the sorted item(s).
    const item = ctx.items.find((i) => i.id === sm[1]);
    if (!item) return json(404, { error: 'Not found' });
    if (item.bucket !== 'inbox') return json(409, { error: 'Only items in the Inbox can be sorted again' });
    if (item.sorting && Date.now() - new Date(item.createdAt) < SORT_TIMEOUT_MS) return json(409, { error: 'That is still being sorted' });
    const text = item.source || [item.title, item.details].filter(Boolean).join('\n'); // the whole dump, not just the title
    let sorted;
    try {
      sorted = await classify(ctx, text);
    } catch (err) {
      console.error('sort failed:', err.message);
      return json(502, { error: err.message });
    }
    ctx.items = await ctx.store.load();
    const inbox = ctx.items.find((i) => i.id === item.id && i.bucket === 'inbox');
    if (!inbox) return json(409, { error: 'That item changed while it was being sorted' });
    const created = itemsFromDump(ctx, sorted, text, inbox, inbox.project ? { project: inbox.project } : null);
    ctx.items = ctx.items.filter((i) => i.id !== inbox.id).concat(created);
    // Save first, then delete: a failure in between leaves a duplicate rather than losing the item.
    await ctx.store.save(created);
    await ctx.store.remove(inbox.id);
    if (created.some((i) => i.bucket === 'task')) await regroupQuietly(ctx);
    return json(200, { created });
  }

  const m = url.pathname.match(/^\/api\/items\/([\w-]+)$/);
  if (m) {
    const item = ctx.items.find((i) => i.id === m[1]);
    if (!item) return json(404, { error: 'Not found' });
    if (method === 'PATCH') {
      await ctx.store.save(applyPatch(ctx, item, await readBody(request)));
      for (const r of ctx.removed) await ctx.store.remove(r.id);
      return json(200, item);
    }
    if (method === 'DELETE') {
      if (isParent(item)) {
        const kids = [];
        unlinkChildren(ctx, item.title, kids);
        await ctx.store.save(kids);
      }
      // Deleting bins the item (History shows it as "binned", with a restore) rather than erasing it.
      await ctx.store.save([Object.assign(item, { binned: new Date().toISOString(), pinned: null })]);
      return json(200, { ok: true });
    }
  }

  return json(404, { error: 'Not found' });
}

export default {
  async fetch(request, env, execCtx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, url, execCtx);
    } catch (err) {
      console.error(err);
      return json(500, { error: 'Something went wrong. Please try again.' });
    }
  },
};
