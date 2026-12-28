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
5. The webhook handles `invitee.created` and `invitee.canceled` (a
   reschedule sends both). A subscription registered before
   cancellations were supported only sends `invitee.created`: call
   `/api/admin/connect-calendly` once more with `{"force": true}`, after
   deploying, to replace it. The matching rules (lead id, replaced
   booking, exact email, else a new lead) are in `api/_lib/bookings.js`.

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

## Step 8 — Astra prospecting, WhatsApp Business and push notifications

Everything here is off until the variables are set. Preview can never
send a WhatsApp message: replies from the CRM only work in Production
with `WHATSAPP_SEND=enabled`.

### 8.1 Astra import (works now, nothing to configure)

`/admin` → **Astra** → *Plantilla CSV* gives the columns. Astra's research
can be imported as CSV or JSON (a list, or `{"prospects": [...]}`); column
names in Spanish or English are accepted. *Validar* shows every row's
result without saving; *Importar* saves the valid, non-duplicate rows as
**Pendiente de aprobación**. Duplicates are checked by business name,
website domain and phone against earlier imports and the CRM, and by email
against the CRM contacts.

Every import is its own batch. **Por importación** (the default view) groups
batches by day, newest first, with the date and time in America/Santo_Domingo,
the import method (CSV manual / JSON manual) and live counts of pending,
approved and contacted prospects; click a batch to expand it. **Todos los
prospectos** is the flat list with search and filters by category, location,
stage and salesperson. Sales accounts only see batches that hold a prospect
assigned to them. Prospects imported before batches were indexed appear in
*Registros anteriores sin lote*; the index is built once on first load and
never changes the prospects. A future direct Astra Agent sync would reuse the
same batch records (method `agent_sync`); it is not enabled.

**Deshacer importación** (owner/manager, inside an expanded batch) first shows
what it would do, then removes only the prospects from that file that nobody
has worked on: still pending approval, no owner, no CRM link, no WhatsApp
activity and no "do not contact" record. Approved, assigned, contacted or
rejected ones stay. Businesses that already existed were never part of the
batch, so they are not touched. Each removal is kept in the audit log and
frees the duplicate keys, so the business can be imported again. When
nothing is left, the batch record is deleted too.

**First-contact message.** The draft offered for WhatsApp is always the
agency's introduction (`introMessage` in `api/_lib/outreach.js`): who we are,
what we do, the business name and an invitation to talk. It never mentions what
the research found. The message column of the file is kept on the prospect as an
internal note. A draft edited by hand is never replaced, and text edited in the
box is saved when WhatsApp is opened. Prospects imported before this rule follow
it when they are opened; no stored data is rewritten in bulk. Unrecognized
columns are named in the import report.

### 8.2 Web Push (free)

1. Generate a VAPID key pair once, on your own computer:
   `npx web-push generate-vapid-keys`
2. In Vercel → Settings → Environment Variables, for **Preview** first
   (Production later), add:
   - `VAPID_PUBLIC_KEY` = the public key
   - `VAPID_PRIVATE_KEY` = the private key
   - `VAPID_SUBJECT` = `mailto:` + an inbox you read
3. Redeploy. In the panel: **Notificaciones** → *Activar notificaciones
   aquí* → *Enviar prueba*.

Preview and Production can share the key pair or use separate ones. If a
key pair is ever replaced, each device re-subscribes the next time
*Activar notificaciones aquí* is pressed. The private key is never sent to
the browser; only `VAPID_PUBLIC_KEY` is.

iPhone / iPad: iOS or iPadOS 16.4 or later, and only from the panel added
to the Home Screen (Safari → Share → *Add to Home Screen*, then open it from
that icon and activate there). Safari on Mac 13+, Chrome, Edge and Firefox
work from the browser.

### 8.3 WhatsApp Business Platform with Coexistence (needs approval)

The number to connect is the corporate sales number, **+1 (809) 457-2452**, set once in `api/_lib/sales-whatsapp.js` and overridable with `MG_SALES_WHATSAPP` in Vercel. `WHATSAPP_PHONE_NUMBER_ID` must be the Meta id of that same number.

Do **not** start this without Randy's explicit approval: onboarding
connects the corporate number to Cloud API.

1. A verified Meta Business Portfolio and a Meta app (type *Business*)
   with the WhatsApp product.
2. Onboard the corporate number through Embedded Signup with the
   *WhatsApp Business app* option (Coexistence). This needs a Tech
   Provider app (ours, after Meta's review) or a provider (BSP) that
   supports Coexistence. The phone must run WhatsApp Business 2.24.17+.
   WhatsApp Desktop for Windows is unlinked by Coexistence; WhatsApp Web
   keeps working.
3. Webhook: callback URL `https://<domain>/api/whatsapp-webhook`, verify
   token = a random string you also set as `WHATSAPP_VERIFY_TOKEN`.
   Subscribe the fields `messages`, `smb_message_echoes`, `history`,
   `smb_app_state_sync` and `account_update`. Events for any other
   number are ignored.
4. Variables (Production; Preview only for the webhook check):
   - `WHATSAPP_APP_SECRET` = the app secret (verifies every webhook)
   - `WHATSAPP_VERIFY_TOKEN` = the token from step 3
   - `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` — needed for
     the one-time sync in step 5
   - `WHATSAPP_SEND=enabled` — only if replying from the CRM is wanted
5. Within 24 hours of onboarding, an owner opens **WhatsApp** in the panel
   (Production) and presses *Sincronizar contactos*, then *Sincronizar
   historial*. Meta allows each once per onboarding. Contacts only label
   conversations; history (up to 180 days, no groups) arrives labeled
   *Historial importado* and never triggers notifications.
6. Open the WhatsApp Business app on the main phone at least every ~13
   days. After ~14 days without it, Meta disconnects the number from the
   API; the panel shows that notice (`account_update`).

### 8.4 AI classification (optional, paid per use)

Rules-based suggestions work for free. To use Claude instead, set
`WA_CLASSIFIER=ai` and `ANTHROPIC_API_KEY`. If the AI call fails, the rules
result is used and labeled as such.

### 8.5 Astra → Pipeline (works now, nothing to configure)

Importing, approving, assigning or opening WhatsApp never
creates an opportunity. *Marcar como contactado* (or choosing *Contactado* in
the stage list) is the first point that touches the pipeline
(`api/_lib/contact-pipeline.js`): with no open deal it creates one in
*Contacto iniciado* (owner = the Astra salesperson, source `astra`, last contact
= today); an open deal in *Nuevo lead* moves to *Contacto iniciado*; later stages
are kept. Value, notes, follow-up date, next action and owner are never
overwritten. The step runs before Astra changes and is keyed by the prospect, so
retries and double clicks never create a second deal. Future verified sends
(WhatsApp Cloud API, connected email) can call the same function with their own
channel; they are not wired yet.

Choosing *Respondió*, *Interesado* or *Requiere seguimiento* before confirming
counts as the confirmation too; *No interesado* never creates a deal. Confirming
also completes the first-contact task. Reassigning a prospect moves the previous
salesperson's open tasks and linked open deal to the new one; records owned by
anyone else stay as they are.

## Step 9 — Reflexión de lunes y viernes (nothing to configure)

A short personal message appears in a small glass window in the corner of the panel on Mondays and Fridays
(America/Santo_Domingo), about 3 minutes after the person starts using it and
only when they are not typing, scrolling or inside a dialog. Once per person and
day, on any device. No push, email or external service.

- Texts: `api/_lib/reflections.js` (52 Monday/Friday pairs, one pair per week).
- Greeting: the first name saved in *Configuración → Mi perfil*. Without one, the
  message starts with "Recuerda algo:".
- To review it any day in a Preview deployment, open `/admin/?reflexion=ver`. This
  does not use up the day's reflection and does nothing in Production.

## Step 10 — Agent Office

*Agentes* shows the five internal agents (Sales, Business Smart, Content Creator,
Video Editor, CFO) in a pre-rendered 3D office. The agents run on ChatGPT or Claude;
the CRM keeps their master prompts and their tasks, and does not run them. The CFO
has no tasks: it works in *Finanzas › CFO Intelligence* (Step 11).

- **Prompts:** owner and manager write them in the panel, as a draft or as a
  published version. Sales can only read and copy what is published. Until a prompt
  is published the agent shows "Pending configuration". Sales, Business Smart and CFO
  start with Randy's own prompts as version 1 (`api/_lib/agent-prompts.js`).
- **Tasks:** marking an Astra prospect *Interesado* (by hand or from a classified
  WhatsApp reply) creates one diagnosis for Business Smart. Moving a deal to
  *Ganado* creates one task for Content Creator and one for Video Editor. If the
  lead goes back before the work is done, the task is cancelled. A person copies
  the assignment, pastes the result, and an owner or manager marks it reviewed.
  Leads that were already *Interesado* get their task when that stage is saved again.
- **Nightly diagnosis:** a scheduled Claude task, on Randy's plan and with no paid
  API, does the pending diagnoses before 7:00 a. m. (Santo Domingo). It signs in to
  `/api/admin/agents` with a key that only reads those tasks and saves their results
  (`api/_lib/agent-access.js`). An owner creates it in *Configuración → Integraciones
  → Claude* and saves it as a Network secret for `www.mvrtin.com` in the project's
  Claude environment. It needs no variable in Vercel. *Desactivar* ends it at once.
- **Storage:** Redis keys `agents:*`. Preview and Production use separate databases,
  so a prompt saved in one is not in the other.
- **Descriptions** (responsibilities, workflow, input, output): `AGENTS` in `admin/agents.js`.
- **Image:** `admin/office/`, a transparent render made for this project, with each
  robot's head and arms as separate images that CSS moves. Their positions and the
  clickable areas in `admin/agents.js` belong to that render; a new one needs new ones.
  Phones use `office-phone.webp`, the same scene with larger names on the desks. The
  images are cached for a year, so change the version in `office()` when one changes.

## Step 11 — CFO Intelligence

*Finanzas › CFO Intelligence* shows the month's figures with their status, source and
cut-off date, the alerts, receivables by age, the agreed cash movements for 30, 60 and
90 days, and the data that is missing (`api/_lib/cfo.js`). It works with nothing to
configure. It only reads the finance records.

- **Access:** the finance permission *ver*, checked on the server on every call.
- **Profit, margin and break-even** say "Pendiente" until an account with the *gastos*
  permission confirms that the month's expenses are complete. *Resumen* follows the
  same confirmation. It can be undone, and both are in *Historial*.
- **Not available:** issued invoices, recognised revenue and the bank balance, because
  the CRM does not keep them. A month's closing is always "provisional".
- **Questions:** *Preparar consulta* joins the master prompt, the month's report and the
  question, to paste into Claude. Free. The questions are logged (the last 100).
- **Answers inside the CRM (optional, paid per use):** off by default. To turn them on, set
  `CFO_AI=on` and `ANTHROPIC_API_KEY` in Vercel. Each question sends the month's report,
  with client names and amounts but no emails or phones, to the Claude API
  (`claude-opus-5-6`, which needs 30-day data retention). At most 40 answers a day. The
  model gets no tools, so it can't change anything.
