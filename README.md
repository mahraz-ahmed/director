# director

An AI-assisted personal task manager, day planner, and notes app. Dump tasks, goals, ideas, or notes into one box—**director** splits them into items, sets priorities and durations, extracts dates, times, and recurrence rules, links them to projects or goals, and decides what belongs in **Today**.

Built on **Cloudflare Workers** + **D1**, served as an installable **offline-first PWA** with invite-only **Google sign-in**.

---

## Key Features

- **Smart Capture:** Type freely in one command bar (`/`). Supports inline shortcuts (`p1`–`p4`, `30m`/`1h30`, `/category`) and natural language dates, times, repeats (`every other Monday`), and project links (`for Website`). Everything is undoable for 10 seconds.
- **Today & Calendar View:** Splits work into **Time-blocked** (≥30m or fixed time) and **Short tasks**, or lays them out on a timeline alongside **Google Calendar** (via private iCal URLs). Dragging blocks snaps to 15-minute slots.
- **Daily Review:** Opens after wake-up time, adapts to your energy level (**Great** / **Low energy** / **Survival**), surfaces overdue items and upcoming deadlines, and builds a realistic ≤8h plan around your ranked priorities.
- **Backlog, Upcoming & Projects/Goals:** Auto-groups undated tasks, tracks recurring habits and project progress (%, time invested, streaks, AI-suggested next steps), and keeps a **Notes** board with colour-coded cards, checklists, and a synced **Shopping List**.
- **Offline-First & Private:** Changes queue in a local outbox and sync when online. Your **Gemini API key** stays in your browser's local storage (never saved on the server; only the owner can fall back to the server's `GEMINI_API_KEY`).
- **Themes & Safety:** Dark, Light, and High-contrast dark themes. Deleted items go to a 30-day **Bin** in History.

---

## Tech Stack

- **Backend:** Cloudflare Worker (`src/worker.js`) + Cloudflare D1 (`migrations/`)
- **Frontend:** Vanilla JS/CSS PWA (`public/`) with Service Worker (`public/sw.js`)
- **AI:** Google Gemini REST API (`GEMINI_MODEL` in `wrangler.jsonc`)

> **Note on naming:** The app is called **director** (formerly *braindump*). The Worker name, D1 database, and `braindump.*` localStorage keys keep the original name so existing deployments and browser state don't break.

---

## Local Development

```bash
npm install
cp .dev.vars.example .dev.vars   # set SESSION_SECRET, ALLOWED_EMAILS, and optionally GEMINI_API_KEY
npm run db:migrate:local
npm run dev                      # http://localhost:8787
```

- Set `DEV_LOGIN=1` in `.dev.vars` to enable a local-only dev sign-in box (no Google OAuth required on `localhost`).
- Run `npm run models` to list Gemini model names available to your API key.

---

## Deployment

1. **Create and migrate D1:**
   ```bash
   npx wrangler login
   npx wrangler d1 create braindump   # copy database_id into wrangler.jsonc
   npm run db:migrate:remote
   ```

2. **Set Worker secrets:**
   ```bash
   npx wrangler secret put SESSION_SECRET        # e.g. openssl rand -base64 32
   npx wrangler secret put ALLOWED_EMAILS        # comma-separated; first = owner
   npx wrangler secret put OWNER_EMAIL           # optional override for owner
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put GEMINI_API_KEY        # optional, owner-only fallback
   ```

3. **Configure Google OAuth:**
   In Google Cloud Console → **APIs & Services → OAuth consent screen** (External, Testing mode with invited emails as test users), create a **Web application** OAuth client with redirect URI:
   - `https://<your-worker>.workers.dev/api/auth/google/callback`
   - `http://localhost:8787/api/auth/google/callback` *(for local testing)*

4. **Deploy:**
   ```bash
   npm version patch --no-git-tag-version   # optional version bump
   npm run deploy
   ```
   `predeploy` automatically runs `scripts/stamp-version.js` to stamp the version and git hash into `public/app.js` and `public/sw.js`.

---

## Security Highlights

- Strict CSP (no inline scripts), `nosniff`, HSTS, no-framing headers (`public/_headers`), and CSRF origin checks on state-changing routes.
- iCal calendar fetches are restricted to HTTPS (including redirects), 10s timeout, 3 MB max, and validated calendar responses.
- Sessions last 60 days, are HMAC-signed with `SESSION_SECRET`, and can be revoked across all devices at once.
