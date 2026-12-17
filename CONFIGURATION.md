# MARTIN GROW® — booking system configuration checklist

This is a step-by-step, beginner-friendly guide to connecting the real
Google Calendar + email + persistent-storage backend for the booking flow.
**You never need to paste any secret into chat with Claude** — every
credential below goes directly into Vercel's dashboard, or is generated
by visiting a URL in your own browser.

Nothing below is required for the site itself to keep working — every
step is optional in the sense that, until it's done, the matching feature
fails gracefully (never with a fake confirmation). But **steps 1–4 are
required for the booking system to actually be real** rather than just a
polished dead end, so treat those as the actual launch checklist.

---

## Current state (as of this check)

- Vercel project `martin-grow` is connected to GitHub repo
  `randymartinezz/MARTIN-GROW-`, production branch `main`, production
  domain `www.mvrtin.com`.
- **Zero environment variables are currently set** on this project.
- The live site's last deployment was a plain static build (no
  serverless functions were built) — this predates all of the `/api/*`
  work in this session, which only exists on this computer right now,
  not in that GitHub repo yet. See **Step 0**.

---

## Step 0 — get this code somewhere testable (do this first)

Nothing else below can be tested until the new `/api/*` files actually
exist in a deployment. This local folder has no git repository yet, so
none of this is in GitHub/Vercel yet either.

**Recommended**: push to a new branch (e.g. `booking-system`), not
`main` — Vercel's GitHub integration automatically builds a *Preview*
deployment for any non-production branch, with its own throwaway URL,
completely separate from the live `www.mvrtin.com`. That gives you a
real, working test environment without touching production — exactly
what you asked for. I have **not** done this yet; tell me to go ahead
and I will initialize git, commit, and push a branch (never `main`,
never production) for your review.

Once that preview URL exists, come back here for Step 1 — you'll need
that URL for the Google OAuth setup in Step 2.

---

## Step 1 — persistent store (idempotency + rate limiting + secure leads)

This is the database that makes double-booking protection and lead
storage real instead of best-effort. Easiest option, no new account
needed:

1. In the Vercel dashboard, open the `martin-grow` project.
2. Go to the **Storage** tab → **Create Database** → choose **KV**.
3. Follow the prompts to create it and connect it to this project.
   Vercel automatically sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`
   for you — you don't need to copy/paste anything yourself.
4. (Optional) In **Settings → Environment Variables**, add
   `LEAD_RETENTION_DAYS` (e.g. `400`) to control how long lead records
   are kept before they expire automatically.

---

## Step 2 — connect the real Google Calendar

This uses OAuth2 (you personally authorize the app once), **not** a
service account — that matters because it's what makes Google Meet
links and real calendar invitations work on a normal Google account.

1. Go to [console.cloud.google.com](https://console.cloud.google.com),
   create a project (or pick an existing one).
2. **APIs & Services → Library** → enable the **Google Calendar API**
   and the **Google Sheets API** (Sheets only needed if you want the
   optional lead log in Step 5).
3. **APIs & Services → OAuth consent screen**: set it up as
   **External**, fill in the basic app info (name, your email). While
   it's in "Testing" mode, add the Google account you'll use for
   MARTIN GROW's calendar as a **Test user** — this avoids needing a
   full Google verification review, since only you will ever use this.
4. **APIs & Services → Credentials → Create Credentials → OAuth client
   ID** → Application type: **Web application**.
   - Under **Authorized redirect URIs**, add:
     `https://<your-preview-or-production-domain>/api/oauth/callback`
     (use the exact domain from Step 0 — update this later if the
     domain changes).
5. Copy the generated **Client ID** and **Client secret**.
6. In Vercel → **Settings → Environment Variables**, add:
   - `GOOGLE_OAUTH_CLIENT_ID` = (the Client ID)
   - `GOOGLE_OAUTH_CLIENT_SECRET` = (the Client secret)
   - `OAUTH_SETUP_KEY` = any password you make up yourself (keeps
     strangers from triggering Google's consent screen on your site)
   - `GOOGLE_CALENDAR_ID` = `primary` (see the testing note below)
   - `BOOKING_TIMEZONE` = `America/Santo_Domingo` (already correct by
     default even if you skip this)
7. Redeploy so those variables take effect.
8. **Visit, in your own browser, logged into the Google account that
   should own MARTIN GROW's calendar:**
   `https://<your-domain>/api/oauth/start?key=<your OAUTH_SETUP_KEY>`
   Approve the Google consent screen.
9. You'll land on a page showing a **refresh token** in a text box.
   Copy it, then in Vercel add:
   - `GOOGLE_OAUTH_REFRESH_TOKEN` = (the value you just copied)
10. Redeploy once more.

### Testing safely (per your instruction: no test events on the real calendar)

Before pointing this at MARTIN GROW's real business calendar, create a
second, throwaway calendar in the same Google account (Google Calendar
→ "Other calendars" → **+** → **Create new calendar**), find its
Calendar ID (that calendar's **Settings** → **Integrate calendar** →
"Calendar ID"), and set `GOOGLE_CALENDAR_ID` to that ID instead of
`primary` while you test. Switch it to `primary` (or the real
calendar's ID) only once you've confirmed everything works correctly.

---

## Step 3 — email notifications (Resend)

1. Create a free account at [resend.com](https://resend.com).
2. **Domains** → add and verify a domain you control (e.g.
   `martingrow.com`) by adding the DNS records Resend shows you.
3. **API Keys** → create one.
4. In Vercel, add:
   - `RESEND_API_KEY` = (the key)
   - `RESEND_FROM_EMAIL` = e.g. `MARTIN GROW® <leads@martingrow.com>`
     (must be on the domain you verified in step 2)
   - `LEAD_NOTIFY_EMAIL` = the inbox that should receive new-lead emails

---

## Step 4 — (optional) lead log in Google Sheets

Reuses the same Google account from Step 2 — no new credentials.

1. Create a spreadsheet in that Google account.
2. Copy its ID from the URL: `docs.google.com/spreadsheets/d/`**`THIS PART`**`/edit`.
3. In Vercel, add `GOOGLE_LEADS_SHEET_ID` = (that ID).

---

## Step 5 — verify it's actually running as Functions, not static files

After any deploy, in the Vercel dashboard open that deployment →
look for a **Functions** section/tab listing `api/book`, `api/lead`,
`api/availability`, `api/oauth/start`, `api/oauth/callback`. If it's
missing or empty, the deployment didn't pick up `/api/*` as serverless
functions — don't proceed with real testing until this shows up; tell
me what you see there and I'll help diagnose it (this project's
Framework Preset is "Other", which should auto-detect `/api/*.js` with
zero extra config, so this is just a verification step, not an
expected problem).

---

## What happens with nothing configured

Every endpoint fails closed, never fabricating a result:
`/api/availability` → suggested times only (clearly labeled as such),
`/api/book` → an honest Spanish error screen with a manual "Contactar
por WhatsApp" button (never auto-opens anything, never claims a false
confirmation), `/api/lead` → silently skipped. The site is fully usable
today regardless of how much of this checklist is done.

---

## Known limitations (not fixed by this checklist, documented honestly)

- **Google Workspace note**: if MARTIN GROW's calendar is on a Google
  Workspace (business) account with strict admin API-access policies,
  an admin may need to allow this OAuth app under **Admin console →
  Security → API controls**. A plain personal/free Google account
  needs no such step.
- **Refresh token can expire/be revoked**: by a password change, by
  removing the app's access at
  [myaccount.google.com/permissions](https://myaccount.google.com/permissions),
  or (while the OAuth consent screen is in "Testing" mode) after 7 days
  of inactivity. If `/api/book` or `/api/availability` start failing
  with `google_token_error`, redo Step 2's steps 8–10 to get a fresh one.
- **Idempotency/rate limiting need Step 1 done.** Without it, the only
  protection against two people double-booking the same slot is the
  live freebusy recheck in `api/book.js` — real, but not a substitute
  for the persistent store, which is why Step 1 isn't optional in
  practice.
