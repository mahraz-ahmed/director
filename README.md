# director

Dump anything (tasks, goals, project ideas, notes) into one box. director splits it into separate items,
sorts each into a list, estimates priority and duration, pulls out due dates, times and repeat schedules, links it to
an existing project or goal, and decides whether it belongs in **Today**: the short list of things you're doing today.

Runs on Cloudflare: a Worker (`src/worker.js`) serves the API and the static files in `public/`, and items are
stored in a D1 database. It's an installable PWA that works offline. Accounts use Google sign-in and are
invite-only. Live at https://braindump.mahraz-ahmed26.workers.dev.

## Features

### Look
- A dark blue-graphite theme with one calm blue accent. Colour is used where it carries meaning, and nowhere else: each
  list has its own icon colour, priority shows on the checkbox, times are blue, repeats green, overdue red, carried amber,
  and each Settings section has its own tile colour. No gradients, glows or outlined chips.
- A task's row has up to two pills: its priority area (Health, Work...), tinted in the priority's own colour, and the project
  or goal it belongs to (Learn Japanese), in a neutral pill. Everything else is a line of muted text separated by subtle dots,
  like `17:15 · daily · ~1h`: time, repeat (in green), due date, length and category. Only overdue (red) and carried-over (amber) stand out. On desktop, hovering a row
  swaps that line for its actions (→ Today, ↩ later, ⋯); on a touch screen the actions are always there, in quiet text.
  Group names (Overdue, Time-blocked, Short tasks, categories, dates, sub-tasks) are in small capitals.
- Type is set in **Outfit** (self-hosted, so it works offline and needs no outside requests), with **Geist Mono** for
  numbers and technical details: times, lengths, totals, the `/` shortcut hint, tab counts and the version. Titles and
  headings are set slightly tight, and the capitalised group names are tracked out.
- The dump box is a command bar: a plus, the box, a send button that turns blue once there's something to send, and a `/`
  hint on desktop. Settings uses simple line icons throughout.

### Dumping
- One box for everything. Type freely, several things at once; director returns one item per thing.
- Dumps feel instant: the text is saved straight away and sorted in the background ("sorting…"), then replaced by the
  sorted items. A chip shows where each one went.
- Shortcuts that are applied exactly, whatever the model thinks:
  - `p1`–`p4` → priority (1 = urgent, 4 = someday)
  - `30m`, `2h`, `1h30` → duration
  - `/category name` at the end of a line → category (`/none` clears it)
- Understood in plain language: dates ("tomorrow", "by Friday"), times ("at 5pm"), "today"/"asap", repeats
  ("every day", "weekdays", "every other Monday", "monthly on the 1st"), and links to existing projects ("for Website").
  A one-off task with a time but no date ("careers event at 5pm") counts as today.
- `clear all tasks` or `clear everything` typed in the box deletes in bulk (asks first).
- **Undo**: whenever the pill above the box reports something just done (a task ticked off, a dump sorted, an edit, steps suggested,
  an Inbox item sorted, a task split, auto-grouping, a bulk clear), it shows an **Undo** button for 10 seconds that
  puts everything back exactly as it was. Undoing a dump also puts its text back in the box.
  Pills dismiss themselves: after 5 seconds, or after the 10-second undo window if they have an Undo button.
- **Fix a wrong sort**: in the pill after a dump, click an item's destination (Today / Backlog / Note) to cycle
  it to the next one, for as long as Undo is showing.
- "✦ Sorting…" shimmers next to the Add button while director is working on a dump.

### Lists (tabs)
- **Rearrange tabs**: hold a tab for half a second, then drag it left or right (on a phone a quick swipe still
  scrolls the strip). Saved on this device; Inbox always stays first.
- **Today**: tasks for today. Unfinished items carry over to tomorrow with a `↻ 2d` chip counting the days. After
  3 days a task offers **Split** (director breaks it into 2–5 small steps: the first stays in today, the rest go to the
  Backlog) and **↩ Backlog**. There's no cap on the number of tasks: Today is overloaded when its time-blocked tasks run out
  of room on the calendar (the header then says how many won't fit), or when they add up to more than 8 hours: an amber note then
  says so and offers **Push back** for the lowest-priority, longest tasks until the day is under 8 hours. The header shows the total time of everything in Today (atomic tasks included) and how many are atomic
  tasks there are.
- **Inbox**: only appears when something is waiting. If director fails, or you're offline, your dump lands here so
  nothing is lost; **↻ Sort** retries.
- **Backlog**: undated one-off tasks, ordered by priority, grouped by category. Below them, a separate **Upcoming**
  area lists tasks with a date after today and every recurring task (on its next occurrence), under a heading per
  date, soonest first, including sub-tasks of projects and goals. They move into Today on their day. **Group** asks director to put
  tasks that share an action, person or subject into categories (categories you set yourself are kept). Sub-tasks of
  projects and goals appear here too (undated ones in the Backlog, dated ones in Upcoming) as well as in their project or goal.
- There's no separate shopping list: things to buy ("buy milk") are ordinary tasks, one per thing, and show up in Today or the
  Backlog like anything else. Shopping items from before are now ordinary tasks too.
- **Projects/Goals**: projects and goals together, each marked with a small Project or Goal label, split into **Active** and
  **Ideas** (new ones start as ideas; drag across the heading to move). When you have both kinds, a switch above the
  list shows All, Projects only or Goals only. A goal is just a project whose progress reads "mastery" and whose
  suggested steps can include a recurring practice habit (skills only); change the type by retyping its name ("goal" / "project").
- **Notes**: things to remember.
- **History**: everything finished, grouped by day. **Clear history** deletes it all (undoable for 10 seconds);
  project/goal progress and streaks are worked out from it, so they reset too.

### Today: list and calendar views
- **Deadlines** show a red label with a compact day count (for example, **Deadline Fri (2d)** or **Deadline (-3d)** when
  overdue). Today's deadlines have no count. The countdown also appears in Upcoming and the daily review and updates as the date changes.
- **Overdue** (one-off tasks whose date has passed) sit in their own section at the top of Today, in both views, and are kept
  out of the day planner. Each has **→ Today** (keep it in today, now due today) and **↩ later** (push to the Backlog and
  clear the missed date), both with Undo.
- Every group is ordered by priority, P1 first: Overdue, Time-blocked and Short tasks in Today, and each category (and the
  uncategorised tasks) in the Backlog. Among tasks of the same priority, the order you dragged them into is kept.
- **List view** splits today into **⏱ Time-blocked** (tasks of 30 minutes or more, given or estimated, and any task
  with a set time) and **Short tasks** (under 30 minutes, or no duration: do whenever, never put on the calendar).
- **Calendar view** lays out a timeline of the day:
  - Google Calendar events (connect one or more calendars in ⚙ using the "secret address in iCal format"; the link is
    kept on the server and never sent back to the browser). Recurring events, all-day events and time zones are handled.
  - Time-blocked tasks fill the free gaps between 08:00 (or now) and a cutoff (22:00 by default), in your order,
    leaving a breather after each calendar event (10 minutes by default). Both are set in ⚙ → Calendar planning.
  - **Tasks with a time** (retype it with "at 3pm") are locked to that time, using their duration (30m if none).
    × removes the time.
  - Dragging any task block to a new spot sets its start time (snapped to 15 minutes), as if you'd typed it in the
    editor. For a recurring task that's the time for every occurrence.
  - A block about to start is locked in place; one whose time has passed without being ticked off moves to the next
    free gap. If there's no room left, it stays in Today under **Not scheduled**. A full day never automatically sends
    tasks to the Backlog; use **↩ Backlog**, **Push back**, or apply your choices in the daily review to move them.
- **Suggestions** combines calendar preparation tasks and practical warnings (approaching deadlines, short tasks carried
  over repeatedly, or a full calendar). It does not nudge projects just because nothing has been ticked off recently.
  Unfinished subtasks and recurring habits already count as next steps.

### Daily review
The first time you open director each day after your wake-up time (until mid-afternoon), a sheet opens with director's read on
your day, and the **Review** button stays red until you've applied that day's plan (then it turns blue). It always starts by asking how you feel: **Great** plans the day with your P1, P2 and P3 tasks; **Low energy** keeps only P1 and P2 tasks; **Survival** keeps only P1 tasks (the rest is offered back to the Backlog, and you can untick any of it). On a great day the review has two steps: first your Backlog (what should be pushed to today), then your day, where you can move tasks up and down, rename them, change their length and priority, or drop them. It's also there any time from **Review** on Today (or Settings -> About you -> Run the daily review now).
- It looks at everything at once: your calendar and the free gaps in it, your ranked priorities and which have been neglected,
  overdue and slipping tasks, what's due in the next week, what you finished yesterday, projects with no next step, and
  everything you've told it in **About you**.
- You get a headline for the day, the one thing to **start with**, a **plan** with start times that fit the free gaps, a
  **decision** for each overdue task (today / later / split up), what to **let go of** for today, **heads-ups** (a deadline
  this week, a priority with nothing lately) and a **From your note** list.
- Nothing changes until you press **Apply plan**; untick anything you don't want first. Apply puts the tasks in today, pins
  the start times as calendar blocks, applies your decisions and adds new tasks from your note, with Undo.
- **Tell me more and re-plan**: set your energy (low / normal / fired up) and type anything that changes the day ("only free
  after 2", "pick up a parcel at 4"), then re-plan.
- The first time, it asks a few things about you (all optional). It needs an API key, and never plans more than 8 hours of
  time-blocked work in a day.
- Turn the automatic opening off in Settings -> About you.

### Priorities
Your ranked list of what matters is the source of truth, and director works from it so you don't have to. ⚙ → **Priorities**:
up to 8 areas of life, most important first (reorder with the arrows), each with a short description. New accounts start from an
editable example set (Health, Family and friends, Work, Learning, Home, Fun and rest), or start from a blank list and type your own. They sync with your account.
- **Dumping**: director files each item under a priority, and uses the ranking and how each priority has been doing lately to
  set its importance, and to put one task for an under-served priority straight into today when there's room.
- **Planning**: the daily review (below) plans the day around the priorities: overdue first, dated tasks stay on their day, a realistic load, no priority crowded out.
- Each task shows a small chip for its priority; change it by retyping the name (e.g. "uni"). **Sort my tasks into these** files what you already
  have. Sub-tasks inherit their project's priority.

### Editing items
- Click an item's text to retype it (the cursor goes to the end of the name, ready to add to it). director picks up instructions mixed into the text: "note", "task p1 tmrw", "every
  thu", "45m", "at 2pm", "for Website", "uni" (a priority's name), "done", "not today", "/side project". If director is unreachable it's saved as a
  plain rename. A chip shows what changed.
- **⋯** is the only thing that opens a task (clicking a row does nothing). The expanded view has the same rename box as tapping the
  name, with the same hint and the same smart edit, then details and delete. Every other property (list, priority, date, repeat, time,
  duration, category, project/goal, priority area) is changed by retyping the name as above.
- **→ Today** loads a task into today, **↩ later** sends it back, **⤼ skip** skips a recurring task's occurrence.
- Deleting an item shows a pill with **Undo** (no "are you sure?"). Press `/` anywhere to jump to the dump box.
- Hold the ⠿ handle for a moment, then drag to reorder (a brush or a tap never moves a task; the row lights up while the hold registers); dragging into another category or stage moves it there.

### Recurring tasks
- Daily, weekly (chosen weekdays), monthly (day of month), with an interval ("every other").
- Each occurrence enters today on its day. Ticking it off logs a done copy in History and moves the task to its next
  date; unticking the copy undoes that. Missed occurrences are skipped, not piled up.

### Projects and goals
- Expand one to see its progress panel:
  - **% done** (goals: "mastery"), weighted by sub-task duration; habits don't count toward it.
  - Time invested, sessions, 🔥 day streak and a 14-day activity strip.
  - **Sub-tasks**: add one (sorted by director, always a task in this project), reorder, load into today. Ticked sub-tasks stay in the list, ticked, in their place; the done copies a habit logs are counted
    in a "habit sessions" line instead.
  - **Suggest steps**: director proposes up to 5 short next steps (2-6 words each) with duration estimates, plus one
    specific recurring practice step only for skill or habit goals.
  - **Notes** attached to the project, saved as typed.
- Renaming a project or goal relinks its sub-tasks and notes.

### Offline and sync
- Every change shows on screen immediately, is queued in an outbox in the browser, and is sent in order when there's a
  connection. The last server copy is cached, so the app opens and works offline (the service worker caches the app
  files). Retried dumps can't create duplicates.
- Stalled requests time out after a minute. Returning to the app also checks for expired requests so queued changes can retry.

### Accounts
- **Sign in with Google**, invite-only: only emails in the `ALLOWED_EMAILS` secret can have an account. director asks
  Google just who you are (scopes `openid email profile`); it can't see anything else in your Google account, and it
  never sees your Google password. The first email in the list is the owner.
- Each account has its own items, history, calendars and settings, all saved on the server. Preferences (tab order,
  calendar planning, list/calendar view, project filter) follow you to any device.
- Sessions last 60 days. **Sign out everywhere** (⚙) ends every session of your account on all devices; plain **Log
  out** ends this device's. Rotating the `SESSION_SECRET` secret signs everyone out.
- **The API key never leaves your device's storage**: it's kept only in this browser, filed under your account
  (so another account on the same browser can't use it), and is not saved on the server or synced between devices. (It is sent with each request, since the server makes the director calls, and not
  stored or logged.) Only the owner can fall back to the server's `GEMINI_API_KEY`; everyone else adds their own.
- If a different account signs in on a device, the previous account's saved copy and any unsent changes are dropped.
  Removing an email from `ALLOWED_EMAILS` ends that person's session straight away.

### Settings (⚙)
Settings is its own page with a menu of sections (on a phone the menu and each section are separate screens, with a back
arrow; on a wide screen the menu sits beside the section). The address changes with it (`#settings/priorities`), so the
browser or phone Back button steps out one level, and Esc does too.
- **Priorities**: the list above (synced with your account).
- **About you**: who you are, what matters right now, best focus time and how you like to work. director uses it
  when sorting dumps and in the daily review. Also where you turn the automatic review on or off.
- **Calendars**: add or remove iCal links.
- **Day planning**: your wake-up time (when the daily review starts appearing), the latest time tasks get scheduled, the gap after events, and your rules for planning (hard limits director should respect).
- **API key**: paste one to keep in this browser only (the owner can also use the server's `GEMINI_API_KEY`).
- **Account and data**: your email, the app version and director model, **Export data** (everything as a JSON file),
  **Sign out everywhere** and **Log out**.
- **What's new**: the list of notable updates, newest first (kept in `public/changelog.js`). A dot on the ⚙ shows until you've opened it.


- **Notes** is a board of cards: the board shows titles only, and click a note's name to rename it, and the three dots (or the card) open it in a pop-up where you edit it, give it a colour, turn it into a tick list (and back) or delete it. The first card is a permanent **shopping list** (a tick list that syncs with your account and can't be deleted; things you dump to buy, like "buy tissues", are added to it automatically).

> **A note on the name.** The app is called director (it used to be braindump). The Cloudflare worker, the D1 database and the `braindump.*` keys saved in
> your browser still use the original name: renaming them would change the live address, drop the production secrets and
> lose settings saved on your devices, so they're left alone on purpose.

- **Themes** (Settings): Dark (default), Light, and High contrast dark. Synced with your account.


- **Auto-clean**: finished items older than 30 days are removed automatically, except work inside a project or goal that is still open.
- **Bin**: deleting a task doesn't erase it. It goes to History, marked **binned**, for 30 days, with a **Restore** button. **Clear history** deletes finished and binned items for good.

- **Setup and tutorial**: a new account gets a short setup (API key, a little about you, priorities, an optional calendar) and then a tour of the app. Both can be reopened from Settings -> Setup and tutorial.

## Develop locally

    npm install
    cp .dev.vars.example .dev.vars     # set SESSION_SECRET and ALLOWED_EMAILS (and optionally GEMINI_API_KEY)
    npm run db:migrate:local
    npm run dev                        # http://localhost:8787

With `DEV_LOGIN=1` in `.dev.vars` the sign-in page has an extra "Dev sign-in" box that signs you in as any allowed
email without Google. It only works on localhost.

If the model name is rejected, `npm run models` lists the names your key can use (set `GEMINI_MODEL` in
`wrangler.jsonc`).

## Deploy

    npx wrangler login
    npx wrangler d1 create braindump     # put the database_id into wrangler.jsonc
    npx wrangler d1 export braindump --remote --output=backup.sql   # back up an existing database first
    npm run db:migrate:remote
    npx wrangler secret put SESSION_SECRET      # a long random string, e.g. `openssl rand -base64 32`
    npx wrangler secret put ALLOWED_EMAILS      # you@gmail.com,friend@gmail.com  (first = owner)
    npx wrangler secret put OWNER_EMAIL         # optional: name the owner explicitly instead of "first in the list"
    npx wrangler secret put GOOGLE_CLIENT_ID
    npx wrangler secret put GOOGLE_CLIENT_SECRET
    npx wrangler secret put GEMINI_API_KEY      # optional, owner only
    npm run deploy

Google sign-in needs credentials from the Google Cloud Console (free, about 5 minutes):
1. Create a project, then **APIs & Services → OAuth consent screen**: choose *External*, name it director, and add the
   emails you invited as *Test users* (Testing mode is fine; the basic sign-in scopes need no Google review).
2. **Credentials → Create credentials → OAuth client ID → Web application**. Under *Authorized redirect URIs* add
   `https://<your-worker>.workers.dev/api/auth/google/callback` (and `http://localhost:8787/api/auth/google/callback`
   to try real sign-in locally).
3. Copy the client ID and secret into the two `wrangler secret put` commands above.

Existing data from before accounts (the single shared list) is kept and handed to the owner the first time they sign in.

Before each deploy, bump `version` in `package.json` (e.g. `npm version patch --no-git-tag-version`). `npm run deploy`
first runs `scripts/stamp-version.js`, which writes that version (plus the git commit hash, if it's a git repo) into
`APP_VERSION` in `public/app.js` and the cache name in `public/sw.js`.

To copy items from an old `data.json` into the account that owns pre-account data (it's claimed at the owner's first
sign-in): `node scripts/export-sql.js > import.sql && npx wrangler d1 execute braindump --remote --file=import.sql`

### Security notes
- Pages are served with a strict Content-Security-Policy (no inline scripts), no framing, `nosniff`, no referrer and
  HSTS (`public/_headers`); API responses are never cached; state-changing requests from another site are refused.
- The calendar feature fetches a link you give it, so it's limited to https (also after redirects), 10 seconds and
  3 MB, and the response must really be a calendar.
- Items an account saves are checked and tidied on the server, so malformed data can't break the page.


- **Ideas from your calendar**: director reads the next week of events and, following your Instructions for task suggestions in Settings (e.g. "pre-read the day before each lecture"), suggests tasks in Today’s Suggestions panel. Accepting a suggestion remembers its calendar occurrence and preparation day across devices, so reworded suggestions do not return. Dismiss hides that occurrence/preparation day on this device. Separate occurrences and preparation days remain eligible.
