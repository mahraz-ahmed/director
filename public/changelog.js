// What's new, newest first. Shown in Settings -> What's new.
// Add an entry here whenever a notable change ships (new feature, changed behaviour, visible fix) and bump
// package.json's version to match. Write for the person using the app: short lines, no code. `date` is optional.
export const CHANGELOG = [
  {
    version: '0.50.1',
    date: '2026-11-11',
    changes: [
      'Deadline counts are now compact: (54d) for days left, (-3d) when overdue, and no count for today.',
    ],
  },
  {
    version: '0.50.0',
    date: '2026-11-11',
    changes: [
      'Deadline labels now count down the days left, including in Upcoming and the daily review.',
      'On the deadline they show today; missed deadlines show how many days overdue.',
    ],
  },
  {
    version: '0.49.1',
    date: '2026-11-10',
    changes: [
      'Tasks now stay in Today when the day is full. Only you decide what moves back to the Backlog.',
      'Tasks that cannot fit on the calendar stay under Not scheduled instead of triggering automatic moves and syncs.',
    ],
  },
  {
    version: '0.49.0',
    date: '2026-11-07',
    changes: [
      'One Suggestions panel brings calendar preparation and useful warnings together.',
      'Accepted calendar suggestions stay accepted, even when reworded or checked on another device.',
      'Removed daily project nudges. Unfinished steps and recurring habits already count as a way forward.',
    ],
  },
  {
    version: '0.48.4',
    date: '2026-11-07',
    changes: [
      'Fixed changes getting stuck waiting to sync after the app has been in the background.',
    ],
  },
  {
    version: '0.48.3',
    date: '2026-11-03',
    changes: [
      'Tasks that belong to a project or goal now also show in the Backlog.',
      'Those tasks no longer repeat the project\'s priority tag (like Competence).',
    ],
  },
  {
    version: '0.48.1',
    date: '2026-11-03',
    changes: [
      'Tasks with a deadline now carry a red Deadline tag, including in Upcoming.',
      'Open a task with the three dots to set its date and tick Deadline to mark it a real deadline (or untick it).',
    ],
  },
  {
    version: '0.47.0',
    date: '2026-11-03',
    changes: [
      'Projects and goals now have a Details box, just like tasks, instead of a Notes section.',
    ],
  },
  {
    version: '0.46.9',
    date: '2026-11-03',
    changes: [
      'Notes now show in two columns on phones too.',
    ],
  },
  {
    version: '0.46.8',
    date: '2026-11-03',
    changes: [
      'Projects and goals no longer show a priority label (like Competence or Society) in the list.',
    ],
  },
  {
    version: '0.46.7',
    date: '2026-11-03',
    changes: [
      'The calendar view now starts at your wake-up time from Settings (8am if you haven\'t set one). An earlier event or task still stretches it up.',
    ],
  },
  {
    version: '0.46.4',
    date: '2026-11-03',
    changes: [
      'A little more space between the day heading and the calendar.',
      'The calendar view\'s Refresh is now a small icon, and the Today button no longer pushes the arrows around when it appears.',
    ],
  },
  {
    version: '0.46.0',
    date: '2026-11-03',
    changes: [
      'A permanent card at the top of Today now holds calendar suggestions, or, when there are none, the daily review\'s heads-ups (a deadline coming up, a task carried over for days, a project gone quiet). Dismiss any of them; it says all clear when there is nothing.',
      'The card is more compact, and its refresh button is a tidy icon. It shows in the list view of Today, not in the calendar view.',
    ],
  },
  {
    version: '0.45.2',
    date: '2026-11-03',
    changes: [
      'Task suggestions now run as soon as you save new instructions, instead of waiting up to an hour.',
      'The "From your calendar" card always shows once suggestions are on, and says when there is nothing to suggest or if something went wrong.',
    ],
  },
  {
    version: '0.45.1',
    date: '2026-11-03',
    changes: [
      'The calendar view has a Refresh button that fetches your calendars again straight away.',
    ],
  },
  {
    version: '0.45.0',
    date: '2026-11-03',
    changes: [
      'The calendar view now has arrows to flick ahead through the next two months: see each day\'s events and the tasks due that day, then jump back to Today.',
    ],
  },
  {
    version: '0.44.0',
    date: '2026-11-03',
    changes: [
      'Task suggestions now have their own page in Settings. Write what you want suggested from your calendar, for example "pre-reading the day before each lecture", and director follows those instructions first.',
      'Nothing is suggested until you add instructions there.',
    ],
  },
  {
    version: '0.43.1',
    date: '2026-11-03',
    changes: [
      'Fixed commitments is now part of Rules for planning, so there is one place for limits, habits and set-time commitments. What you had written was moved across.',
    ],
  },
  {
    version: '0.43.0',
    date: '2026-11-03',
    changes: [
      'New: ideas from your calendar. director reads the next week of events and suggests tasks based on your Rules for planning, for example "do pre-reading the day before each lecture".',
      'They appear in Today as Add or dismiss cards, and update when events move.',
      'You need a connected calendar, a Gemini key and something in Rules for planning (Settings -> Day planning).',
    ],
  },
  {
    version: '0.42.0',
    date: '2026-11-03',
    changes: [
      'On a great day the daily review now plans a fuller day: it uses most of your free time, up to 8 hours of focused work.',
      'It is clearer about what must come first: overdue and P1 tasks, then your top priorities, then the best of the rest.',
    ],
  },
  {
    version: '0.41.3',
    date: '2026-11-03',
    changes: [
      'History now clears itself: finished tasks older than 30 days are removed automatically.',
      'Work inside a project or goal that is still open is kept, so its progress and streaks stay accurate.',
      'Projects and goals now have a Delete button when opened with the ⋯ button.',
    ],
  },
  {
    version: '0.41.1',
    date: '2026-11-03',
    changes: [
      'Daily review now always pulls in your P1 tasks and anything scheduled for today.',
      'It also makes sure your top two priorities (like Uni) get at least one task in the day.',
    ],
  },
  {
    version: '0.41.0',
    date: '2026-11-02',
    changes: [
      'A live tour of the app: Settings → Setup and tutorial → Open the tutorial.',
      'New accounts get a short setup (API key, about you, priorities, calendar) and then the tour.',
      'Define your own priorities in Settings, or Clear all and start blank. New accounts start with a generic set.',
      'Wake-up time and Rules for planning moved to Day planning.',
    ],
  },
  {
    version: '0.36.0',
    date: '2026-11-02',
    changes: [
      'Deleted tasks go to History, marked "binned", for 30 days. Press Restore to bring one back.',
      "The Review button shows a tick when today's review is done and a cross when it isn't.",
      'Tidier Today header: Review and List/Calendar at the top right, the total under the title.',
      'You can dismiss the "Keep going" box for the day.',
      'Fixed the daily review being too wide on phones.',
    ],
  },
  {
    version: '0.35.0',
    date: '2026-11-02',
    changes: [
      "Recurring tasks: moving one into Today makes it today's occurrence, and skipping it skips today's, not a later one.",
      'Fixed: the daily review could pull a task dated for tomorrow into today.',
    ],
  },
  {
    version: '0.33.0',
    date: '2026-11-02',
    changes: [
      'The daily review opens by asking how you feel: Great (P1 to P3 tasks), Low energy (P1, P2) or Survival (P1 only).',
      'Review tasks look like your task list: tick off what you already did, rename, drag, and send to Today or the Backlog.',
      'It starts with your Backlog, then your day. The Review button stays red until you apply the plan.',
      'It is offered once a day, checked every minute while the app is open, and closes if left open overnight.',
    ],
  },
  {
    version: '0.28.1',
    date: '2026-11-02',
    changes: [
      'With a mouse, dragging tasks starts instantly. On a phone you still hold for a moment first.',
    ],
  },
  {
    version: '0.27.0',
    date: '2026-11-02',
    changes: [
      'Note cards show their text under the name. Things you dump to buy go onto the shopping list.',
      "Click a note's name to rename it; the three dots (or the card) open it.",
    ],
  },
  {
    version: '0.25.0',
    date: '2026-11-02',
    changes: [
      'Themes: Dark, Light and High contrast dark, in Settings.',
      'New app icon.',
    ],
  },
  {
    version: '0.24.0',
    date: '2026-11-02',
    changes: [
      'The app is now called director. Your account, tasks and settings are untouched.',
    ],
  },
  {
    version: '0.23.0',
    date: '2026-11-02',
    changes: [
      'Notes is a board of cards. Open one to edit it, colour it or turn it into a tick list.',
      'A permanent shopping list sits at the top of Notes.',
      'A time-blocked task shortened below 30 minutes moves to Short tasks.',
    ],
  },
  {
    version: '0.22.0',
    date: '2026-11-02',
    changes: [
      'Projects and goals open to just a name box and a target date.',
      'Fixed the target date box: typing the year no longer stops after one digit.',
      'Steps added for an existing project become its sub-tasks instead of new projects.',
    ],
  },
  {
    version: '0.20.3',
    date: '2026-11-02',
    changes: ['On a phone, the on-screen keyboard no longer covers a task you are renaming: the page scrolls the name (and the notes or sub-task box you tap into) up above the keyboard.'],
  },
  {
    version: '0.20.2',
    date: '2026-11-02',
    changes: [
      'Tasks now only open when you press the ⋯ button; clicking a row does nothing.',
      'Renaming from an opened task works exactly like tapping the name: the same smart edit (it picks out "p1 tmrw", "45m" and so on) and the same hint.',
    ],
  },
  {
    version: '0.20.1',
    date: '2026-11-02',
    changes: ['Fixed the hover buttons (skip, ⋯) floating over the name box while you rename a task on desktop, and removed the "Enter to save, Esc to cancel" line.'],
  },
  {
    version: '0.20.0',
    date: '2026-11-02',
    changes: ['The Shopping tab is gone. Things to buy ("buy milk") are now just tasks, one per item, in Today or the Backlog. Any items already on your shopping list show up there as tasks.'],
  },
  {
    version: '0.19.4',
    date: '2026-11-02',
    changes: [
      'The little message pills (like "Saved to Inbox" or "Cleared 3 tasks") now go away on their own after 5 seconds. A pill with an Undo button stays for 10 seconds and goes together with its button.',
      'Tapping a task\'s name to edit it now puts the cursor at the end of the name instead of selecting all of it.',
    ],
  },
  {
    version: '0.19.3',
    date: '2026-11-02',
    changes: [
      'The Review and Auto-group buttons now match, in the app\'s blue at low opacity.',
      'Upcoming, Time-blocked and Short tasks share one heading style and colour, each with its own small icon. Upcoming has a light rule above it and no longer carries the "dated and recurring" note.',
    ],
  },
  {
    version: '0.19.2',
    date: '2026-11-02',
    changes: ['Text and titles are now set in Outfit (numbers and times stay in Geist Mono). The font is built in, so it still works offline.'],
  },
  {
    version: '0.19.1',
    date: '2026-11-02',
    changes: ['The project or goal a task belongs to (like "Learn Japanese") is now a pill, and recurring tasks show "daily" / "weekly" in green text.'],
  },
  {
    version: '0.19.0',
    date: '2026-11-02',
    changes: [
      'New typography: Geist for text, and Geist Mono for numbers and technical details (times, lengths, totals, the / hint, tab counts and the version). Titles and headings are slightly tighter, and the capitalised group names are more widely spaced.',
      'The fonts are built in, so the app still works offline and makes no outside requests.',
      'Removed the icons from the Time-blocked and Short tasks headings.',
    ],
  },
  {
    version: '0.18.9',
    date: '2026-11-02',
    changes: ['Task rows are cleaner: only the priority area (Health, Work...) is a pill. Time, repeat, length and project are plain muted text separated by dots, like "17:15 · daily · ~1h".'],
  },
  {
    version: '0.18.8',
    date: '2026-11-02',
    changes: ['Fixed a scrollbar showing on the dump box on mobile.'],
  },
  {
    version: '0.18.7',
    date: '2026-11-02',
    changes: ['Priority chips (Health, Work, ...) no longer have a coloured dot; they keep their coloured outline.'],
  },
  {
    version: '0.18.6',
    date: '2026-11-02',
    changes: ['Removed the "/category" tip from the dump box and the rename hint: just type what you want to do. (Typing /category at the end still works if you ever want it.)'],
  },
  {
    version: '0.18.5',
    date: '2026-11-02',
    changes: ['"Atomic" is now called "Short tasks · < 30m" in Today.'],
  },
  {
    version: '0.18.4',
    date: '2026-11-02',
    changes: [
      'Group names (Overdue, Time-blocked, Atomic, categories, dates, sub-tasks) are in small capitals again.',
      'Task details are small outlined chips again, for clarity: time, repeat, carried, overdue, length, plus the priority area (with its coloured dot) and the project or category a task belongs to.',
      'Rows in Today put the title on its own line with the chips underneath on desktop, so long titles are no longer squeezed.',
    ],
  },
  {
    version: '0.18.3',
    date: '2026-11-02',
    changes: ['The time shown at the top of Today now adds up everything, including the quick (atomic) tasks. The 8-hour overload warning still counts only time-blocked work.'],
  },
  {
    version: '0.18.2',
    date: '2026-11-02',
    changes: ['"RAM" is now called "Today" everywhere, and the version number shows that braindump is in beta.'],
  },
  {
    version: '0.18.1',
    date: '2026-11-02',
    changes: [
      'Colour is back where it helps: each list has its own icon colour and a tinted active tab, times are blue, repeats green, priority areas get a coloured dot, and each Settings section has its own tile. The send button and focused fields use the blue accent.',
    ],
  },
  {
    version: '0.18.0',
    date: '2026-11-02',
    changes: [
      'A calmer look throughout: no purple glow, no gradients and no coloured pills, on a deep blue-graphite base with one blue accent.',
      'Task rows are quieter. Time, repeat, due date and length show as plain text instead of coloured pills; priority area, project and category appear when you open a task. On desktop, hovering a task swaps its details for its actions.',
      'The dump box is now a command bar with a send button that lights up once you type, and a / hint on desktop.',
      'Cleaner type and spacing, sentence-case section headings, and line icons in place of emoji and symbols.',
    ],
  },
  {
    version: '0.17.0',
    date: '2026-11-02',
    changes: [
      'New morning review. The first time you open braindump each day after you wake up, director reads your calendar, priorities, overdue tasks, deadlines and yesterday, and proposes your day: what to start with, a time-slotted plan, decisions on overdue tasks, what to let go of, and heads-ups. Nothing changes until you press Apply.',
      'Open it any time with ☀ Review on Today. Set your energy or tell it what\'s changed and it re-plans.',
      'New Settings -> About you: wake-up time, who you are, what matters right now, fixed commitments, best focus time, how you work and your planning rules. director uses it for the review and when sorting your dumps.',
      'Over 8 hours of time-blocked work in a day now shows an overload warning with a one-tap way to push the lowest-priority tasks back. The review never plans past 8 hours.',
      'This replaces the old ✦ Plan button and the silent daily plan.',
    ],
  },
  {
    version: '0.16.0',
    date: '2026-11-02',
    changes: [
      'New "What\'s new" section in Settings, listing notable updates like these. A dot on the ⚙ shows when there is something new.',
    ],
  },
  {
    version: '0.15.1',
    changes: ['Fixed: on desktop the first chips on a task row (time, repeat, carried days) were cut off. Long titles now shorten instead.'],
  },
  {
    version: '0.15.0',
    changes: [
      'Expanded tasks are simpler: just title, details and Delete. Change anything else by clicking the name and typing ("p1 tmrw", "45m", "every thu", "for Website", "/category").',
      'You can also type a priority\'s name in the name box ("uni", "for fitness") to file a task under it.',
    ],
  },
  {
    version: '0.14.4',
    changes: [
      'Ticked sub-tasks now stay in their project or goal, ticked and struck through, instead of disappearing.',
      'The Keep going box no longer offers a recurring habit as a project\'s next step.',
    ],
  },
  {
    version: '0.14.3',
    changes: ['A lighter icon for Atomic tasks.'],
  },
  {
    version: '0.14.1',
    changes: ['The version number is back next to the name at the top.'],
  },
  {
    version: '0.14.0',
    changes: [
      'No more 7-task limit on Today. The day is overloaded only when time-blocked tasks run out of room on your calendar, and the header says how many won\'t fit.',
      'director plans your day around the calendar time that is actually free.',
      'Dragging a task now needs a short hold on the ⠿ handle, so swipes and taps never move things by accident.',
    ],
  },
  {
    version: '0.13.0',
    changes: [
      'Overdue tasks get their own red box at the top of Today, with → Today (keep it today) and ↩ later (back to the Backlog, date cleared).',
      'Every group of tasks is ordered by priority, P1 first: Overdue, Time-blocked and Atomic in Today, and each category in the Backlog.',
    ],
  },
  {
    version: '0.12.0',
    changes: ['Ticked tasks leave Today straight away (Undo is in the pill, History keeps them). When everything is done it says so.'],
  },
  {
    version: '0.11.0',
    changes: [
      'Priorities now work in the background. director uses your ranked list to file, prioritise and schedule everything you dump.',
      'Each morning (or with ✦ Plan on Today) director fills today from your Backlog using your priorities. It never pulls in tasks dated for later days.',
      '✨ Suggest steps gives fewer, shorter steps and no generic habit for projects. New projects no longer get steps automatically.',
      'The Projects tab is now called Projects/Goals.',
    ],
  },
  {
    version: '0.10.0',
    changes: ['Settings is its own page with sub-menus (Priorities, Calendars, Day planning, API key, Account and data). The Back button steps out one level.'],
  },
  {
    version: '0.9.0',
    changes: [
      'Set your own priorities in Settings: a ranked list with a short description of each. It starts from an example you can edit.',
      'Fixed Settings being cut off on phones.',
    ],
  },
];
