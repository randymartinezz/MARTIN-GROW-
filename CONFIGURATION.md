# MARTIN GROW® — production configuration checklist

Architecture: **VSL → Application Form → Calendly → Confirmed Google
Calendar Appointment.** Calendly is the source of truth for
availability, event creation, Google Calendar sync and Google Meet —
there is no custom Google OAuth integration in this codebase anymore.

**You never need to paste any secret into chat with Claude** — every
value below goes directly into Vercel's dashboard.

Nothing below is required for the site itself to keep working — until
a step is done, the matching feature fails gracefully and honestly
(never a fake confirmation, never invented availability). But **Step 1
is required for the application form's lead storage to persist, and
Step 2 is required for scheduling to be real** rather than a dead end.

---

## Current state

- Vercel project `martin-grow` is connected to GitHub repo
  `randymartinezz/MARTIN-GROW-`, production branch `main`, production
  domain `www.mvrtin.com`. All work so far is on the non-production
  branch `booking-system`; its preview deployment is live.
- **Video** is served from Vercel Blob (store `mg-video`), not git —
  confirmed reachable with range-request support for scrubbing.
- **Persistent store**: Vercel KV is discontinued; replaced by the
  "Upstash for Redis" marketplace integration, which sets the exact
  same env vars (`KV_REST_API_URL` / `KV_REST_API_TOKEN`) the code
  already reads — already installed and connected.
- **Scheduling**: the custom Google Calendar OAuth booking engine
  (`/api/book`, `/api/availability`, `/api/oauth/*`) has been removed.
  Scheduling is now an embedded Calendly widget — see Step 2.
- **Admin dashboard** at `/admin` — leads table, sales pipeline, notes,
  Owner/Manager accounts. `ADMIN_SETUP_TOKEN` is not set yet; see
  Step 5 to create the first Owner account.

---

## Step 1 — persistent store (secure lead storage)

Already done — the "Upstash for Redis" integration is installed and
connected to Production, Preview, and Development. Nothing to do here
unless you want to change `LEAD_RETENTION_DAYS` (Vercel → Settings →
Environment Variables; default 400 days).

---

## Step 2 — connect Calendly

1. Create or sign in to your Calendly account at
   [calendly.com](https://calendly.com), using the Google Workspace
   account you want calendar events created on.
2. **Account → Integrations → Google Calendar** (or the prompt
   Calendly shows at signup) → connect that same Workspace account.
   This is what gives Calendly real availability, conflict detection,
   and event creation on your actual calendar.
3. If you want each booked call to include a Google Meet link
   automatically: **Event types → (your event) → Location** → add
   **Google Meet** as the location. Calendly handles the Meet link
   generation itself once Google Calendar is connected.
4. Create the event type:
   - Name: `Llamada Estratégica — MARTIN GROW®`
   - Duration: `30 minutes`
   - Availability: set your real available hours (timezone:
     `America/Santo_Domingo`).
5. **Share** → copy the event type's scheduling link (looks like
   `https://calendly.com/your-handle/llamada-estrategica`).
6. In Vercel → **Settings → Environment Variables**, add:
   - `CALENDLY_EVENT_URL` = (the link you just copied)
7. Redeploy so the variable takes effect.

That's it — no Google Cloud Console, no OAuth client, nothing else to
configure. Once `CALENDLY_EVENT_URL` is set, the booking modal's
scheduling step embeds your real Calendly calendar directly on the
site.

### How booking confirmation actually works

The site listens for Calendly's own `calendly.event_scheduled` embed
message to show the visitor an instant success screen. That's still a
**client-side signal** on its own. As of late 2026, Calendly's
webhooks and Scheduling API are available on the Free plan too (this
previously required a paid plan — confirmed directly against
Calendly's current developer docs before building this), so this site
now ALSO registers a real webhook (`api/calendly-webhook.js`) that
Calendly calls server-to-server the moment a booking is made,
cryptographically signed so it can't be spoofed. See **Step 6** below
to turn this on — until you do, confirmation still works via the
client-side signal alone, exactly as before; nothing breaks either
way, and the admin dashboard labels bookings as "verificada por
servidor" only once the webhook is actually live.

---

## Step 3 — email notifications (Resend, optional)

Not required to launch — Calendly sends its own confirmation email to
the visitor (and to you, if you enable that in Calendly's own
notification settings). This step only adds an internal notification
the moment someone submits the application form, before they even
reach scheduling.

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

## Step 4 — verify it's actually running as Functions, not static files

After any deploy, in the Vercel dashboard open that deployment → look
for a **Functions** section/tab listing `api/lead` and `api/config`.
If it's missing or empty, the deployment didn't pick up `/api/*` as
serverless functions — tell me what you see and I'll help diagnose it.

---

## Step 5 — create your Owner account for /admin (required, one-time)

The admin dashboard (`/admin`) needs one Owner account before anyone
can sign in — there's no default password, nothing hardcoded. Login
is by **username**, not email.

1. Generate a random token, e.g. run `openssl rand -hex 32` in a
   terminal (or ask me to generate one for you — it's not a password,
   just a one-time setup secret).
2. In Vercel → **Settings → Environment Variables**, add:
   - `ADMIN_SETUP_TOKEN` = (the random value from step 1)
3. Redeploy so the variable takes effect.
4. Visit `https://www.mvrtin.com/admin/setup.html?token=<that value>`
   and create your Owner account directly there — your username and
   password are typed into that page and go straight to the server;
   they never pass through chat or anywhere else.
5. That page (and the token) only works **once** for the Owner role —
   as soon as the Owner account exists, that path is permanently
   disabled. From then on, sign in at `https://www.mvrtin.com/admin/`.

As Owner, you can create/disable Manager accounts, and reset a
Manager's password (useful if they forget it — there's no email on
file to send a reset link to), from inside the dashboard itself.

The same `ADMIN_SETUP_TOKEN` and setup page also bootstrap a Manager
account directly — useful for creating the first Manager before any
Owner has logged in to do it from the dashboard. Visit
`https://www.mvrtin.com/admin/setup.html?token=<token>&role=manager&username=<desired-username>`
and have that person type their own password in. Unlike the Owner
path, this one isn't single-use overall — it just rejects a username
that's already taken, so the same link (or a fresh token) can
bootstrap more than one Manager account if needed.

Anyone signed in can change their own password from the dashboard
(the "Contraseña" button next to their name).

---

## Step 6 — server-verified Calendly booking confirmation (optional)

Skip this and booking confirmation still works via the existing
client-side signal (Step 2). This step upgrades it to server-verified
using Calendly's webhooks, which are available on the Free plan.

1. In Calendly: **Integrations → API & Webhooks → Get a token**
   (a Personal Access Token). Copy it.
2. In Vercel → **Settings → Environment Variables**, add
   `CALENDLY_API_TOKEN` (Production) — directly there, never pasted
   into chat. Mark it Sensitive if Vercel offers that; it doesn't need
   to be read back, only used by the running function.
3. Tell me it's done, and I'll call `/api/admin/connect-calendly`
   (gated by `ADMIN_SETUP_TOKEN`) — it registers the webhook with
   Calendly and stores the resulting signing key in Redis, never as
   something that needs to be pulled, printed, or pasted anywhere.
4. From then on, a real booking is confirmed by Calendly calling
   `api/calendly-webhook.js` directly — the admin dashboard will show
   "verificada por servidor" on confirmed leads. No redeploy needed —
   the signing key lives in Redis, not in an env var.

---

## What happens with nothing configured

Every part fails closed, never fabricating a result: the scheduling
step shows an honest "nuestra agenda está siendo configurada" message
with a WhatsApp contact option instead of a broken or fake calendar;
`/api/lead` silently returns `{ stored: false }` without erroring. The
site is fully usable today regardless of how much of this checklist
is done.

---

## Known limitations (documented honestly, not fixed by this checklist)

- **Booking confirmation is client-side-verified until Step 6 is done**
  (registering the Calendly webhook) — not required, but recommended.
- **Calendly's own plan limits** (number of event types, integrations,
  team members, API rate limits) apply as usual — this integration
  doesn't change those.
- **The admin leads table shows the most recent 300 leads** per page
  (newest first) rather than paginating further — fine for a
  small-agency lead volume; tell me if you need more and I'll add
  pagination. The four dashboard metrics themselves are always exact,
  regardless of total volume.

---

## Step 7 — Prospección with Apollo.io (pilot, optional)

The **Prospección** page (`/admin/#/prospecting`, code in
`api/_lib/prospecting.js`, `api/_lib/apollo.js`,
`api/admin/prospecting.js`, `admin/prospecting.js`) runs outbound
email prospecting through Apollo. Until every step below is done it
runs in **simulation**: no Apollo write call is made, nothing is sent,
and simulated records are labelled and kept out of the verified
metrics. Preview is always simulation.

Live sending needs all four, in this order, and only after Randy's
written authorization:

1. **Apollo account ready:** a sending mailbox connected in Apollo
   (preferably on a secondary domain with SPF, DKIM and DMARC, and
   warmed up), and a sequence whose text matches the copy approved in
   the panel, with Apollo's unsubscribe link on, a low daily limit
   (10–20) and "finish contact on reply" on.
2. **`APOLLO_API_KEY`** in Vercel → Environment Variables
   (Production), a **master** key from Apollo → Settings →
   Integrations → API. Never pasted into chat. Mark it Sensitive.
3. **`PROSPECTING_LIVE=enabled`** in Vercel (Production), then redeploy.
4. The **owner** clicks "Activar envío real…" on the Prospección page
   and types `ACTIVAR`. "Desactivar envío" and "Detener todo" (stops
   every active contact in Apollo) are always available.

Apollo has no outbound webhooks for sequence events, so delivery,
bounces, unsubscribes and replies are read by polling: when someone
opens Prospección (at most every 10 minutes), with "Sincronizar ahora",
and optionally on a schedule — set `CRON_SECRET` in Vercel and add a
cron for `/api/admin/prospecting?r=cron` to `vercel.json` (Hobby plans
only allow a daily cron; Pro allows e.g. every 15 minutes).

Apollo does not return the text of replies through its API: the panel
shows Apollo's reply classification, and the reply itself is read in
the sending mailbox or in Apollo.

Positive replies notify the assigned salesperson by internal email
through Resend (Step 3), to the email in their profile, or
`LEAD_NOTIFY_EMAIL` when they have none.
