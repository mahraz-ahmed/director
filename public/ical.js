// A small iCalendar (.ics) reader: enough of RFC 5545 for Google Calendar's secret iCal feed.
// Handles all-day and timed events, TZID / UTC / floating times, and recurring events
// (RRULE: DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, BYDAY, BYMONTHDAY, UNTIL, COUNT) with EXDATE and
// RECURRENCE-ID overrides. Runs in the browser: the free Workers plan doesn't have the CPU time for big calendars.

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

// ---------- dates and time zones ----------

const toDate = (s) => new Date(`${s}T00:00:00Z`);
const toStr = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toStr(d);
};
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 864e5);
const dow = (s) => toDate(s).getUTCDay();

const offsetCache = new Map();
// Offset (ms) of a time zone from UTC at a given instant.
function tzOffset(tz, epoch) {
  let fmt = offsetCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    offsetCache.set(tz, fmt);
  }
  const p = Object.fromEntries(fmt.formatToParts(new Date(epoch)).map((x) => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(epoch / 1000) * 1000;
}

// The wall-clock date and minutes-since-midnight of an instant in a time zone.
function wallParts(tz, epoch) {
  tzOffset(tz, epoch); // makes sure the formatter for this zone exists
  const p = Object.fromEntries(offsetCache.get(tz).formatToParts(new Date(epoch)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

// Epoch ms of a wall-clock time ('YYYY-MM-DD', minutes since midnight) in a time zone.
export function wallToEpoch(date, minutes, tz) {
  const guess = toDate(date).getTime() + minutes * 60000;
  let epoch = guess - tzOffset(tz, guess);
  epoch = guess - tzOffset(tz, epoch); // second pass settles DST changeovers
  return epoch;
}

function validTz(tz, fallback) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

// ---------- parsing ----------

function unescapeText(v) {
  return v.replace(/\\([nN,;\\])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

// "20261029T090000Z" / "20261029T090000" / "20261029" -> { date, minutes, utc, allDay }
function parseDateValue(value, params) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!m[4] || params.VALUE === 'DATE') return { date, minutes: 0, allDay: true };
  return { date, minutes: Number(m[4]) * 60 + Number(m[5]), utc: Boolean(m[7]), tzid: params.TZID };
}

function parseDuration(v) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const mins = (Number(m[2] || 0) * 7 + Number(m[3] || 0)) * 1440 + Number(m[4] || 0) * 60 + Number(m[5] || 0) + Number(m[6] || 0) / 60;
  return m[1] === '-' ? -mins : mins;
}

function parseRule(v) {
  const r = Object.fromEntries(v.split(';').map((kv) => kv.split('=')));
  return {
    freq: r.FREQ,
    interval: Math.max(1, Number(r.INTERVAL) || 1),
    count: r.COUNT ? Number(r.COUNT) : null,
    until: r.UNTIL ? parseDateValue(r.UNTIL, {}) : null,
    byDay: r.BYDAY ? r.BYDAY.split(',').map((d) => ({ n: Number(d.slice(0, -2)) || 0, day: WEEKDAYS.indexOf(d.slice(-2)) })) : null,
    byMonthDay: r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : null,
    byMonth: r.BYMONTH ? r.BYMONTH.split(',').map(Number) : null,
    bySetPos: r.BYSETPOS ? r.BYSETPOS.split(',').map(Number) : null,
  };
}

// Parses an .ics file into a list of events, ready for eventsOn().
export function parseICS(text) {
  const lines = text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '').split(/\r?\n/);
  const events = [];
  let ev = null;
  let inAlarm = false;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') ev = { exdates: [] };
    else if (line === 'END:VEVENT') {
      if (ev?.start) events.push(ev);
      ev = null;
    } else if (line === 'BEGIN:VALARM') inAlarm = true;
    else if (line === 'END:VALARM') inAlarm = false;
    else if (ev && !inAlarm) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const [name, ...paramParts] = line.slice(0, colon).split(';');
      const params = Object.fromEntries(paramParts.map((p) => p.split('=')).map(([k, v]) => [k, v?.replace(/"/g, '')]));
      const value = line.slice(colon + 1);
      if (name === 'SUMMARY') ev.title = unescapeText(value);
      else if (name === 'UID') ev.uid = value;
      else if (name === 'STATUS') ev.status = value;
      else if (name === 'TRANSP') ev.free = value === 'TRANSPARENT';
      else if (name === 'DTSTART') ev.start = parseDateValue(value, params);
      else if (name === 'DTEND') ev.end = parseDateValue(value, params);
      else if (name === 'DURATION') ev.duration = parseDuration(value);
      else if (name === 'RRULE') ev.rule = parseRule(value);
      else if (name === 'EXDATE') for (const v of value.split(',')) ev.exdates.push(parseDateValue(v, params));
      else if (name === 'RECURRENCE-ID') ev.recurrenceId = parseDateValue(value, params);
    }
  }
  return events;
}

// ---------- expanding to a day ----------

const nthWeekdayOfMonth = (s) => Math.ceil(toDate(s).getUTCDate() / 7);
const lastNthWeekdayOfMonth = (s) => {
  const d = toDate(s);
  const daysInMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return -Math.ceil((daysInMonth - d.getUTCDate() + 1) / 7);
};
const monthsBetween = (a, b) => {
  const x = toDate(a);
  const y = toDate(b);
  return (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + y.getUTCMonth() - x.getUTCMonth();
};
// Monday-based week start (RFC 5545's default WKST=MO).
const weekStart = (s) => addDays(s, -((dow(s) + 6) % 7));

// Does the rule produce an occurrence on this (event-local) date, ignoring COUNT/UNTIL?
function ruleMatches(r, start, s) {
  if (s < start) return false;
  const d = toDate(s);
  if (r.byMonth && !r.byMonth.includes(d.getUTCMonth() + 1)) return false;
  const dayOk = (allowAnyNth) =>
    r.byDay.some(({ n, day }) => day === dow(s) && (!n || allowAnyNth || n === nthWeekdayOfMonth(s) || n === lastNthWeekdayOfMonth(s)));
  switch (r.freq) {
    case 'DAILY':
      return daysBetween(start, s) % r.interval === 0 && (!r.byDay || dayOk(true));
    case 'WEEKLY':
      if (r.byDay ? !dayOk(true) : dow(s) !== dow(start)) return false;
      return (daysBetween(weekStart(start), weekStart(s)) / 7) % r.interval === 0;
    case 'MONTHLY':
      if (monthsBetween(start, s) % r.interval !== 0) return false;
      if (r.byDay && r.bySetPos) {
        // e.g. "the last weekday of the month": collect the month's matching days, then pick by position.
        const y = d.getUTCFullYear();
        const m = d.getUTCMonth();
        const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
        const days = [];
        for (let k = 1; k <= last; k++) {
          const ds = toStr(new Date(Date.UTC(y, m, k)));
          if (r.byDay.some(({ day }) => day === dow(ds))) days.push(ds);
        }
        return r.bySetPos.some((p) => days[p < 0 ? days.length + p : p - 1] === s);
      }
      if (r.byDay) return dayOk(false);
      return (r.byMonthDay ?? [toDate(start).getUTCDate()]).some((md) => {
        const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
        return d.getUTCDate() === (md < 0 ? last + md + 1 : md);
      });
    case 'YEARLY':
      if ((d.getUTCFullYear() - toDate(start).getUTCFullYear()) % r.interval !== 0) return false;
      if (r.byDay) return dayOk(false) && (r.byMonth || d.getUTCMonth() === toDate(start).getUTCMonth());
      return d.getUTCMonth() === toDate(start).getUTCMonth() && d.getUTCDate() === toDate(start).getUTCDate();
    default:
      return false;
  }
}

function isOccurrence(ev, date, toEpoch) {
  const r = ev.rule;
  if (!ruleMatches(r, ev.start.date, date)) return false;
  if (r.until) {
    const untilEpoch = r.until.allDay ? toEpoch(r.until.date, 1440) : toEpoch(r.until.date, r.until.minutes, r.until.utc);
    if (toEpoch(date, ev.start.minutes) > untilEpoch) return false;
  }
  if (r.count) {
    let n = 0;
    for (let s = ev.start.date, i = 0; s < date && i < 4000; s = addDays(s, 1), i++) if (ruleMatches(r, ev.start.date, s)) n++;
    if (n >= r.count) return false;
  }
  return true;
}

// Today's events in the user's time zone: [{ title, start, end, allDay, free }] with start/end in minutes
// since midnight (clipped to the day), sorted by start.
export function eventsOn(events, day, userTz) {
  const dayStart = wallToEpoch(day, 0, userTz);
  const dayEnd = wallToEpoch(addDays(day, 1), 0, userTz);
  const overridden = new Set(events.filter((e) => e.recurrenceId).map((e) => `${e.uid}|${e.recurrenceId.date}`));
  const out = [];

  for (const ev of events) {
    if (ev.status === 'CANCELLED') continue; // (it still hides its slot in the series, via `overridden` above)
    const tz = ev.start.utc ? 'UTC' : validTz(ev.start.tzid || userTz, userTz);
    const toEpoch = (date, minutes, utc) => wallToEpoch(date, minutes, utc ? 'UTC' : tz);
    const span = ev.end
      ? ev.start.allDay
        ? daysBetween(ev.start.date, ev.end.date) * 1440
        : (toEpoch(ev.end.date, ev.end.minutes, ev.end.utc) - toEpoch(ev.start.date, ev.start.minutes)) / 60000
      : ev.duration ?? (ev.start.allDay ? 1440 : 60);

    // Candidate start dates in the event's own calendar: the target day, the day after (time zones), and as many days
    // back as the event lasts (a multi-day event started up to that long ago).
    const back = Math.min(366, Math.max(1, Math.ceil(span / 1440)));
    const candidates = ev.rule ? [...Array.from({ length: back }, (_, k) => addDays(day, -back + k)), day, addDays(day, 1)] : [ev.start.date];
    for (const date of candidates) {
      if (ev.rule) {
        if (!isOccurrence(ev, date, toEpoch)) continue;
        if (overridden.has(`${ev.uid}|${date}`)) continue; // replaced by a RECURRENCE-ID event
        if (ev.exdates.some((x) => x && x.date === date)) continue;
      }
      if (ev.start.allDay) {
        // All-day events are date-based, not instants: they cover whole days in any time zone.
        if (date <= day && addDays(date, Math.max(1, Math.round(span / 1440))) > day) {
          out.push({ title: ev.title || '(busy)', start: 0, end: 1440, allDay: true, free: true });
        }
        continue;
      }
      const s = toEpoch(date, ev.start.minutes);
      const e = s + span * 60000;
      if (e <= dayStart || s >= dayEnd) continue;
      // Minutes as they read on the clock in the user's zone (not elapsed time, which is an hour off on the two
      // clock-change days), clipped to this day.
      const onClock = (epoch) => {
        const w = wallParts(userTz, epoch);
        return Math.min(1440, Math.max(0, daysBetween(day, w.date) * 1440 + w.minutes));
      };
      const start = onClock(s);
      const end = onClock(e);
      if (end <= start && !(s < dayStart || e > dayEnd)) continue;
      out.push({ title: ev.title || '(busy)', start, end: end > start ? end : 1440, allDay: false, free: Boolean(ev.free) });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}
