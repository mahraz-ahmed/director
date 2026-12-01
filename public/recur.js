// Recurring tasks, shared by the app (instant/offline updates) and the Worker (the source of truth).
// A rule looks like { every: 'day' | 'week' | 'month', interval, days: [0-6, 0 = Sunday], monthDay, start }.
// Dates are 'YYYY-MM-DD' strings in the user's own timezone.

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// A real calendar date in 'YYYY-MM-DD' form (not just the right shape: no 2026-13-45, no 2026-11-31).
export const isValidDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const toDate = (s) => new Date(`${s}T00:00:00Z`);
const toStr = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toStr(d);
};
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5);
const clampInt = (n, lo, hi, fallback) => Math.min(hi, Math.max(lo, Math.round(Number(n)) || fallback));
export const weekday = (s) => toDate(s).getUTCDay();
export const monthDay = (s) => toDate(s).getUTCDate();

// Turns whatever the LLM or editor produced into a valid rule, or null for "doesn't repeat".
export function cleanRepeat(r, today) {
  if (!r || !['day', 'week', 'month'].includes(r.every)) return null;
  const start = isValidDate(r.start) ? r.start : today;
  const rule = { every: r.every, interval: clampInt(r.interval, 1, 52, 1), start };
  if (r.every === 'week') {
    const days = (Array.isArray(r.days) ? r.days : [])
      .map((d) => (typeof d === 'number' ? d : DAY_NAMES.indexOf(String(d).slice(0, 3).toLowerCase())))
      .filter((d) => d >= 0 && d <= 6);
    rule.days = days.length ? [...new Set(days)].sort() : [weekday(start)];
  }
  if (r.every === 'month') rule.monthDay = clampInt(r.monthDay, 1, 31, monthDay(start));
  // Count "every N" from the first real occurrence, so "every other Monday" starts on the coming Monday.
  rule.start = nextOccurrence({ ...rule, interval: 1 }, start);
  return rule;
}

// Same schedule (ignoring when it started)?
export const sameRepeat = (a, b) =>
  JSON.stringify(a && [a.every, a.interval, a.days, a.monthDay]) === JSON.stringify(b && [b.every, b.interval, b.days, b.monthDay]);

function matches(r, s) {
  if (s < r.start) return false;
  if (r.every === 'day') return daysBetween(r.start, s) % r.interval === 0;
  if (r.every === 'week') {
    if (!r.days.includes(weekday(s))) return false;
    const weekOf = (x) => addDays(x, -weekday(x));
    return (daysBetween(weekOf(r.start), weekOf(s)) / 7) % r.interval === 0;
  }
  const d = toDate(s);
  const start = toDate(r.start);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const months = (d.getUTCFullYear() - start.getUTCFullYear()) * 12 + d.getUTCMonth() - start.getUTCMonth();
  return d.getUTCDate() === Math.min(r.monthDay, lastDay) && months % r.interval === 0;
}

// First occurrence on/after `from` (or strictly after, if inclusive is false).
export function nextOccurrence(r, from, inclusive = true) {
  let s = inclusive ? from : addDays(from, 1);
  if (s < r.start) s = r.start;
  for (let n = 0; n < 1700; n++, s = addDays(s, 1)) if (matches(r, s)) return s;
  return null;
}

// Most recent occurrence on/before `upTo`.
function latestOccurrence(r, upTo) {
  for (let s = upTo, n = 0; n < 1700 && s >= r.start; n++, s = addDays(s, -1)) if (matches(r, s)) return s;
  return null;
}

export function describeRepeat(r) {
  if (!r) return '';
  const n = r.interval > 1 ? r.interval : 0;
  if (r.every === 'day') return n ? `every ${n} days` : 'daily';
  if (r.every === 'week') {
    const days = r.days.join() === '1,2,3,4,5' ? 'weekdays' : r.days.map((d) => SHORT[d]).join(', ');
    if (n) return `every ${n} weeks on ${days}`;
    return days === 'weekdays' ? 'weekdays' : `every ${days}`;
  }
  const d = r.monthDay;
  const suffix = d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th';
  return `${n ? `every ${n} months` : 'monthly'} on the ${d}${suffix}`;
}

// The rule as the LLM sees it (day names instead of numbers).
export const repeatForPrompt = (r) =>
  r ? { every: r.every, interval: r.interval, days: (r.days || []).map((d) => DAY_NAMES[d]), monthDay: r.monthDay || 0 }
    : { every: 'none', interval: 1, days: [], monthDay: 0 };

// Puts a task on its first date when it starts (or changes) repeating.
// Moving a recurring task into today makes it today's occurrence: it is due today, and ticking it counts for today.
export function pullIntoToday(item, today) {
  if (item.repeat && item.pinned && item.due && item.due > today) item.due = today;
}

export function startRepeat(item, today) {
  item.due = nextOccurrence(item.repeat, today);
  item.pinned = item.due <= today ? item.pinned || today : null;
}

// Ticking off a recurring task: log this occurrence as a done copy (for History) and move the task to its next date.
export function completeOccurrence(item, { id, now, today }) {
  const copy = { ...item, id, repeat: null, done: true, doneAt: now, recurringOf: item.id, rank: null, ramRank: null, slot: null };
  // A task in today counts for today's occurrence; one ticked from the upcoming list counts for the occurrence it is due on.
  const after = !item.pinned && item.due && item.due > today ? item.due : today;
  Object.assign(item, { due: nextOccurrence(item.repeat, after, false), pinned: null, ramRank: null, slot: null, done: false, doneAt: null });
  return copy;
}

// Unticking that copy undoes it: the task goes back to the occurrence it was on.
export function undoOccurrence(copy, original) {
  Object.assign(original, { due: copy.due, pinned: copy.pinned, ramRank: null });
}

// "Skip": move straight on to the next date without logging anything.
export function skipOccurrence(item, today) {
  // Skipping a task that is in today skips today's occurrence: it next comes round on the first occurrence after today.
  const after = !item.pinned && item.due && item.due > today ? item.due : today;
  Object.assign(item, { due: nextOccurrence(item.repeat, after, false), pinned: null, ramRank: null, slot: null });
}

// Daily housekeeping: skip occurrences that were missed and load today's into RAM. Returns true if it changed.
export function rollRecurring(item, today) {
  if (!item.repeat || item.done || item.bucket !== 'task') return false;
  const before = JSON.stringify([item.due, item.pinned]);
  const latest = latestOccurrence(item.repeat, today);
  if (!item.due) item.due = nextOccurrence(item.repeat, today);
  if (latest && item.due < latest) Object.assign(item, { due: latest, pinned: null }); // a newer occurrence replaces a missed one
  if (item.due <= today && !item.pinned) Object.assign(item, { pinned: today, ramRank: null });
  return JSON.stringify([item.due, item.pinned]) !== before;
}
