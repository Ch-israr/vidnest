# VidNest

A complete, self-contained video streaming website that runs entirely on Cloudflare:
**Workers** for the app, API, accounts and Creator Studio, **D1** for the video library, accounts, sessions and site settings,
and **R2** for the video files and cover images. No servers, no containers, no third-party video host.

> Roman Urdu mein mukammal step-by-step guide: **[GUIDE.md](GUIDE.md)**

![stack](https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20D1%20%C2%B7%20R2-ff6a3d)

## What you get

- **Public streaming site** — visitors browse, search, watch, like and share. There is no upload button, no upload page and no upload API available to the public. `/upload` returns the 404 page.
- **Normal viewer accounts** — anyone can create a viewer account at `/signup` (name, email, password) and sign in at `/signin`. The header shows your avatar, name and a Sign out button. Viewer accounts can watch, like and share; they can never open the studio.
- **Creator Studio (CMS), admin-only** — `/admin`, `/admin/videos`, `/admin/upload` and `/admin/settings` require an **admin session**. One normal sign-in form serves everyone: the Worker checks the account and returns `role: "user"` or `role: "admin"`. Admin accounts (the site owner, signed in with `ADMIN_EMAIL` + `ADMIN_KEY`) land in the studio; viewer accounts are sent back to the site. Guests visiting `/admin` are redirected to `/signin?next=...`, and a signed-in viewer gets a clear 403 "Owner only" page.
- **Studio features** — upload videos, manage the library (edit details, delete videos, filter drafts), and rewrite the site's own copy (site name, tagline, hero headline, intro, footer text).
- **Uploads** — drag & drop or browse for a video inside the studio. The browser reads duration, resolution and grabs a cover frame (~15% into the video) locally before uploading, so no server-side transcoding or thumbnail worker is needed.
- **Resilient uploads** — files are split into 8 MB parts and sent one at a time with automatic retries. Progress shows stage, bytes, speed and part number; you can cancel (the draft is aborted and cleaned up) or retry.
- **Large files** — up to 2 GB per video by default (`MAX_FILE_SIZE_MB`), streamed part by part through the Worker to R2 multipart uploads.
- **Streaming** — the playback endpoint supports `Range` (`206`), `HEAD`, `416` and `If-Range`, so seeking and resuming work in every browser. No egress fee from R2.
- **Library** — newest / most viewed sorting, category chips, full-text search across title, description, creator and tags, "Load more" pagination. Everything is reflected in the URL, so views are shareable and the back button works.
- **Watch page** — HTML5 player with poster, view count, like toggle, copy-link share, tag chips, expandable description, file & stream details, and an "Up next" related list.
- **Theme** — dark, warm-cinema design with orange accent and Instrument Serif + Manrope typography. Fully responsive (desktop, tablet, mobile), keyboard friendly (`/` focuses search), with empty, error, 403 and 404 states.
- **Zero build step** — plain ES modules and CSS served as static assets by the Worker. No bundler, no framework.

## Architecture

```
Browser (public/)
   │  same-origin fetch / XHR  (HttpOnly session cookie travels automatically)
   ▼
Cloudflare Worker (src/index.js)  ──►  Static assets (public/)
   │
   ├─► D1 binding  DB      database  vidnest-db      (videos, views, likes, upload state, site settings, users, sessions)
   └─► R2 binding  VIDEOS  bucket    vidnest-videos  (videos/<id>/source, thumbnails/<id>)
```

- `/api/*` requests always hit the Worker first (`assets.run_worker_first`).
- Every other path is served from `public/`, with SPA fallback (`not_found_handling: "single-page-application"`) so deep links like `/watch/<id>`, `/signin` and `/admin/videos` load the app. The router decides what to paint based on the session returned by the Worker.
- Public pages are read-only: `GET /api/videos*`, `GET /api/settings`, `GET /api/config`, `GET /api/stats`, streaming, thumbnails, and the view/like counters. `/api/auth/*` handles sign up, sign in, sign out and the current session.
- Everything that changes the site lives under `/api/admin/*` and `/api/uploads/*` and requires a **valid admin session cookie**. Guests get `401 ADMIN_AUTH_REQUIRED`, signed-in viewer accounts get `403 ADMIN_FORBIDDEN`, and if `ADMIN_KEY` or `ADMIN_EMAIL` is missing every studio endpoint returns `403 ADMIN_DISABLED`. There is no admin key header and no key in browser storage.
- Uploads are proxied through the Worker: `init` creates a draft row + R2 multipart upload → each `PUT .../parts/:n` uploads one part → `complete` finishes the multipart upload, stores the cover image and flips the row to `ready`.
- `GET /api/videos/:id/stream` translates HTTP range requests into R2 range reads and returns `206 Partial Content`.
- Drafts left behind by abandoned uploads are cleaned up lazily (older than 24 hours).

## Requirements

- Node.js 20 or newer (npm included).
- A Cloudflare account with **R2 enabled** (the free tier is enough). If R2 is not active yet, open the Cloudflare dashboard → **R2 Object Storage** once and finish the activation.

## Run locally

```bash
cd vidnest
npm install        # installs Wrangler (the only dependency)
```

Create a local `.dev.vars` file with the site owner's sign-in credentials (see `.dev.vars.example`):

```ini
ADMIN_EMAIL=you@example.com
ADMIN_KEY=choose-a-long-private-passphrase
```

Then start the dev server:

```bash
npm run dev        # applies local D1 migrations (videos, settings, auth), then serves http://localhost:8787
```

- Public site: <http://localhost:8787>
- Create a viewer account: <http://localhost:8787/signup>
- Sign in (viewers and the owner): <http://localhost:8787/signin>
- Creator Studio: <http://localhost:8787/admin> — sign in with `ADMIN_EMAIL` as the email and `ADMIN_KEY` as the password; the Worker recognises the admin role and opens the studio.

The checked-in local `.dev.vars` in this workspace uses `admin@vidnest.local` / `vidnest-local-studio-key-2026`; change both before using anything real.

The local run uses Wrangler's simulated D1 and R2 (stored under `.wrangler/state`), so you can sign up, sign in, upload, edit, stream, search and delete without a Cloudflare account.

Local state is disposable: stop the server, delete `.wrangler/state`, and the next `npm run dev` starts with an empty library, no accounts and default site copy. `.dev.vars` is listed in `.gitignore` — never commit it.

If you skip `.dev.vars` (or leave either value unset), the public site still works for viewers — sign up, sign in and watch — but the studio is locked: `/admin` shows a setup card explaining which secrets are missing, and admin endpoints return `403 ADMIN_DISABLED`.

## Deploy to Cloudflare

The only manual step is logging Wrangler in to your account once:

```bash
npx wrangler login
```

Then, from the `vidnest` folder:

```bash
npm run launch
```

`npm run launch` runs `scripts/setup.mjs` with `--deploy`, which:

1. checks that Wrangler is authenticated,
2. creates the D1 database `vidnest-db` if it doesn't exist and writes its `database_id` into `wrangler.json`,
3. creates the R2 bucket `vidnest-videos` if it doesn't exist (and tells you if R2 is not enabled on the account),
4. applies the migrations in `migrations/` (videos + settings + accounts/sessions) to the remote database,
5. deploys the Worker and static assets.

Wrangler prints the live URL (`https://vidnest.<your-subdomain>.workers.dev`) when it finishes.

Finally set the site owner's credentials for production:

```bash
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_KEY
```

Both secrets are encrypted at rest on Cloudflare and never written to `wrangler.json`. Redeploy isn't required after adding them. Visit `https://<your-site>/signin`, sign in with `ADMIN_EMAIL` + `ADMIN_KEY`, and the backend opens the studio at `/admin`. Visitors can create their own viewer accounts at `https://<your-site>/signup`.

Prefer doing it in two steps? `npm run setup` provisions D1 + R2 + migrations without deploying, and `npm run deploy` runs `wrangler deploy`.

On CI or a machine without a browser, set `CLOUDFLARE_API_TOKEN` instead of logging in. The token needs **Edit Cloudflare Workers** plus **D1 Edit** and **R2 Edit** permissions.

### Configuration

| Variable | Where | Default | Purpose |
| --- | --- | --- | --- |
| `MAX_FILE_SIZE_MB` | `wrangler.json` → `vars` | `2048` | Maximum upload size in MB. |
| `ADMIN_EMAIL` | secret / `.dev.vars` | unset | The site owner's sign-in email. Matched trimmed and case-insensitive. It is reserved: nobody can create a viewer account with this address. |
| `ADMIN_KEY` | secret / `.dev.vars` | unset | The site owner's sign-in password (use a long random passphrase). Sent as the password on `POST /api/auth/login`. |

`GET /api/config` reports `adminEnabled` (true only when **both** `ADMIN_KEY` and `ADMIN_EMAIL` are set), limits, categories, allowed MIME types and the site-copy character limits (`settingLimits`) so the frontend adapts automatically. It never exposes `ADMIN_EMAIL` or `ADMIN_KEY`.

Secrets can also be set from the Cloudflare dashboard: **Workers & Pages → vidnest → Settings → Variables and Secrets**. Redeploy after changing `wrangler.json` vars. Rotating `ADMIN_KEY` or changing `ADMIN_EMAIL` invalidates every existing admin session on the next request; the owner simply signs in again.

## Accounts and roles

One public sign-in form serves both kinds of account. The **backend** decides the role — the frontend never elevates itself.

| | Viewer account | Site owner (admin) |
| --- | --- | --- |
| Created by | `/signup` (name, email, password) | Signing in with `ADMIN_EMAIL` + `ADMIN_KEY`; never created through sign-up |
| Stored in | D1 `users` table; password hashed with PBKDF2-SHA256 (100,000 iterations, per-user salt) | Worker secrets only |
| Sign in at | `/signin` | `/signin` (same form) |
| After sign-in lands on | Home, or a safe non-admin `next` page | `/admin` (or an admin `next` such as `/admin/videos`) |
| Opening `/admin*` | `403 · Owner only` page with a "Sign out & use owner account" button | The Creator Studio |
| Studio APIs / uploads | `403 ADMIN_FORBIDDEN` | Allowed |

- **Sessions** live on the server: a random 32-byte token goes into the `vidnest_session` cookie (`HttpOnly; SameSite=Lax; Path=/; Max-Age=30 days`, plus `Secure` on HTTPS), and only its SHA-256 hash is stored in D1 `sessions`. Signing out deletes the row and clears the cookie.
- **Admin sessions** additionally store a tag derived from `ADMIN_KEY`; if either secret changes or is removed, the session stops working immediately.
- **Sign-up rules**: name up to 60 characters; valid email up to 254 characters (stored lower-case); password 8–128 characters. Sign-up always creates a `user` — the owner's email returns `409 EMAIL_RESERVED` ("This email can’t be used for a new account. Try signing in instead.") and duplicates return `409 EMAIL_TAKEN`.
- **Sign-in failures** are deliberately generic: wrong password, unknown email and wrong owner credentials all return `401 INVALID_CREDENTIALS` with the same message. Password verification runs against a dummy hash for unknown emails so timing stays similar.
- **Frontend routing**: guest → `/admin` is sent to `/signin?next=%2Fadmin`; a signed-in viewer on `/admin` sees the 403 page while staying on the URL; a signed-in admin gets the studio. `next` is restricted to same-site paths (external or protocol-relative URLs fall back to `/`). A viewer signing in from `/admin` goes home with an "Owner only" notice.
- **Already signed in?** Opening `/signin` or `/signup` while signed in shows who you are, the role badge, a continue button and a "Sign out & use another account" button.

## The Creator Studio (CMS)

Open `/admin` (or `/admin/videos`, `/admin/upload`, `/admin/settings`):

- **Guest** — redirected to `/signin?next=<the page you wanted>` with a notice. Sign in there: the Worker's role answer decides where you land.
- **Viewer account** — the 403 "Owner only" page explains that the studio belongs to the site owner, with a button to sign out and sign in with the owner account.
- **Owner** — sign in with `ADMIN_EMAIL` + `ADMIN_KEY` on the normal `/signin` page. The backend recognises the admin role, sets an admin session cookie and the studio opens (deep links like `/admin/videos` are preserved).
- **Studio switched off** — when `ADMIN_KEY` or `ADMIN_EMAIL` is missing, `/admin` shows a setup card with the exact commands/secrets needed.

Inside the studio:

- **Overview** — published video count (+ drafts), total views, likes, bytes stored on R2, recently published videos and the most-watched ranking.
- **Videos** — search, filter by category or status (Published / Drafts), sort (newest, oldest, most viewed, title A–Z), page through the library, open a video on the public site, edit title/creator/category/description/tags in a dialog, or delete a video permanently (removes the D1 row, the R2 video object and its cover).
- **Upload** — the full chunked uploader: pick a video, it is analysed in the browser (duration, resolution, cover frame), fill in the details and publish. Successful uploads land in **Videos**.
- **Site content** — edit `siteName`, `tagline`, `heroTitle`, `heroLead`, `footerAbout` and `footerNote` with live character counters, a live preview, *Save changes* and *Restore defaults*. Saving updates the public site immediately (header brand, home hero, footer, page titles) without a deploy.
- **Sign out** — ends the server session, clears the cookie and returns you to the public site as a guest.

The studio is responsive: the sidebar becomes a horizontal tab bar on tablets/phones, rows reflow and dialogs fit small screens.

## How it works

### Upload flow (studio only)

1. The owner picks a file inside `/admin/upload`. `public/js/upload.js` checks type and size, loads it in a hidden `<video>`, seeks to ~15% of the duration, draws that frame to a canvas and encodes a JPEG cover. The page shows the local preview immediately and pre-fills the title from the filename.
2. On **Publish video**, the client calls `POST /api/uploads/init` with the metadata; the admin session cookie authorises the request. The Worker checks the session/role and everything else (MIME type, size limit, title, category, tags), inserts a draft row (`status = 'uploading'`) and creates an R2 multipart upload. It returns the video id, an opaque `uploadId` and the part size (8 MB).
3. The client slices the file and sends each part with `PUT /api/uploads/:id/parts/:partNumber?uploadId=...` (cookie-authorised), retrying failed parts with backoff. The Worker checks the part number, the size of each part and the upload session before forwarding it to R2.
4. `POST /api/uploads/:id/complete` with the `uploadId`, part list and cover data URL completes the multipart upload, stores the JPEG at `thumbnails/<id>` and marks the row `ready` with a `published_at` timestamp. The studio returns to **Videos**, where the new video is at the top of the list. Viewers see it immediately.
5. **Cancel** calls `DELETE /api/uploads/:id` which aborts the R2 multipart upload and removes the draft.

If the session expires mid-upload, the uploader stops with a "session ended" message and the router sends the owner back to `/signin?next=<current studio page>`.

### Data model (D1)

`migrations/0001_create_videos.sql` creates `videos`:

| Column | Notes |
| --- | --- |
| `id` | 12-character random id, also used in URLs and R2 keys. |
| `title`, `description`, `creator` | Plain text, validated and length-limited by the Worker. |
| `category` | One of `Music, Tech, Gaming, Education, Travel, Food, Comedy, Film, Sports, Other`. |
| `tags` | JSON array of up to 8 tags. |
| `filename`, `mime_type`, `size_bytes` | Original file details. |
| `duration_seconds`, `width`, `height` | Read by the browser during analysis. |
| `views`, `likes` | Counters (`POST .../view` increments views; likes are toggled by the client which sends `{ "action": "like" \| "unlike" }`). |
| `status` | `uploading` (draft, hidden from the library) or `ready`. |
| `r2_key`, `upload_id`, `thumbnail_key` | R2 pointers. Video: `videos/<id>/source`, cover: `thumbnails/<id>`. |
| `created_at`, `published_at` | ISO timestamps. |

`migrations/0002_create_settings.sql` creates `settings`:

| Column | Notes |
| --- | --- |
| `key` | `siteName`, `tagline`, `heroTitle`, `heroLead`, `footerAbout` or `footerNote`. |
| `value` | The saved text. |
| `updated_at` | ISO timestamp. |

`migrations/0003_create_auth.sql` creates `users` and `sessions`:

| Table | Columns | Notes |
| --- | --- | --- |
| `users` | `id`, `email` (UNIQUE), `name`, `password_hash`, `created_at` | Normal viewer accounts only. `password_hash` looks like `pbkdf2$sha256$100000$<salt>$<hash>`. |
| `sessions` | `token_hash` (PK), `user_id`, `role`, `email`, `name`, `key_tag`, `created_at`, `expires_at` | Server-side sessions. `token_hash` is SHA-256 of the cookie token. Admin sessions have `role = 'admin'`, `user_id = NULL` and `key_tag = sha256(ADMIN_KEY)`. Expired rows are pruned on each new sign-in. |

Defaults for the site copy live in both `src/index.js` (`DEFAULT_SETTINGS`) and `public/js/shared.js`, so the site renders correctly even before the settings table has rows.

Indexes cover the feed (status + published_at), category filtering, popularity sorting, stale-draft cleanup, session expiry and sessions per user.

## API

All responses are JSON unless noted. Errors look like `{ "error": "message", "code": "MACHINE_CODE" }`.

### Public (read-only + viewer counters)

| Method & path | Description |
| --- | --- |
| `GET /api/config` | Limits, categories, allowed MIME types, `adminEnabled` and `settingLimits`. |
| `GET /api/settings` | Current site copy (`siteName`, `tagline`, `heroTitle`, `heroLead`, `footerAbout`, `footerNote`). |
| `GET /api/stats` | Totals for the home console: `videos`, `views`, `likes`, `bytes`. |
| `GET /api/videos?q=&category=&sort=newest\|popular&limit=&offset=` | Library listing of ready videos. `q` matches title, description, creator and tags. |
| `GET /api/videos/:id` | Video detail plus a `related` list (same category first, then popular). |
| `POST /api/videos/:id/view` | Records a view, returns `{ views }`. |
| `POST /api/videos/:id/like` | Body optional: `{ "action": "like" }` (default) or `{ "action": "unlike" }`. Returns `{ likes, action }`. |
| `GET` / `HEAD /api/videos/:id/stream` | Streams the video from R2. Supports `Range` (`206`), `If-Range` and `416`. |
| `GET` / `HEAD /api/videos/:id/thumbnail` | Cover image (JPEG), cached. |

`DELETE /api/videos/:id` is **not** public — it returns `405 METHOD_NOT_ALLOWED`. Use the studio or `DELETE /api/admin/videos/:id`.

### Accounts (public)

| Method & path | Description |
| --- | --- |
| `POST /api/auth/signup` | Body `{ "name", "email", "password" }`. Creates a **viewer** account (`role: "user"`), sets the `vidnest_session` cookie and returns `201 { user }`. Owner email → `409 EMAIL_RESERVED`; existing email → `409 EMAIL_TAKEN`; validation errors → `400` (`NAME_REQUIRED`, `NAME_TOO_LONG`, `INVALID_EMAIL`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`). |
| `POST /api/auth/login` | Body `{ "email", "password" }`. If email + password match `ADMIN_EMAIL` + `ADMIN_KEY` the response is an **admin** session (`user.role === "admin"`); otherwise the `users` row is verified. Returns `200 { user: { id, email, name, role } }` and sets the session cookie. Wrong credentials (any kind) → `401 INVALID_CREDENTIALS` with the same message. |
| `POST /api/auth/logout` | Deletes the current session row, clears the cookie and returns `204`. |
| `GET /api/auth/session` | Returns `{ user }` for a valid session (admin validity re-checked against the current secrets) or `{ "user": null }`. |

### Creator Studio and uploads (admin session cookie required)

| Method & path | Description |
| --- | --- |
| `GET /api/admin/overview` | `{ stats: { videos, drafts, views, likes, bytes }, recent, top }`. |
| `GET /api/admin/videos?q=&category=&status=ready\|uploading&sort=newest\|oldest\|popular\|title&limit=&offset=` | Full library management list, including drafts. Returns `{ videos, total, limit, offset }`. |
| `PATCH /api/admin/videos/:id` | Body: any of `title`, `description`, `creator`, `category`, `tags` (string or array). Returns `{ video }`. |
| `DELETE /api/admin/videos/:id` | Permanently removes the video (or aborts a draft), its R2 object and cover. Returns `204`. |
| `PUT /api/admin/settings` | Body: any of the six site-copy fields. Validated and length-limited; returns `{ settings }`. |
| `POST /api/uploads/init` | Start an upload. Body: `title`, `description`, `creator`, `category`, `tags`, `filename`, `mimeType`, `sizeBytes`, `durationSeconds`, `width`, `height`. Returns `{ id, uploadId, partSizeBytes, ... }`. |
| `PUT /api/uploads/:id/parts/:partNumber?uploadId=...` | Upload one raw part (`application/octet-stream`). Returns `{ partNumber, etag }`. |
| `POST /api/uploads/:id/complete` | Body: `{ uploadId, parts: [{ partNumber, etag }], thumbnail }` (`thumbnail` is a JPEG/PNG/WebP data URL). Returns `{ video }`. |
| `DELETE /api/uploads/:id` | Abort a draft upload. Body: `{ uploadId }`. |

Studio auth failures: guest or expired session → `401 ADMIN_AUTH_REQUIRED`; signed-in viewer account → `403 ADMIN_FORBIDDEN`; `ADMIN_KEY` or `ADMIN_EMAIL` missing on the Worker → `403 ADMIN_DISABLED`.

### Site content fields

| Field | Max length | Where it appears |
| --- | --- | --- |
| `siteName` | 40 | Header + footer brand, page titles, empty states, covers. |
| `tagline` | 90 | Small uppercase line above the home hero headline. |
| `heroTitle` | 90 | Home hero headline (last word italic accent). |
| `heroLead` | 320 | Home hero paragraph. |
| `footerAbout` | 180 | Footer paragraph under the logo. |
| `footerNote` | 140 | Small line at the very bottom of every page. |

### Error codes

HTTP status in brackets: `INVALID_BODY` / `TITLE_REQUIRED` / `TITLE_TOO_LONG` / `CREATOR_TOO_LONG` / `DESCRIPTION_TOO_LONG` / `INVALID_SIZE` / `INVALID_SETTINGS` / `INVALID_UPLOAD_ID` / `INVALID_PART` / `INVALID_PARTS` / `INVALID_PART_BODY` / `INVALID_THUMBNAIL` / `INCOMPLETE_UPLOAD` / `PART_SIZE_MISMATCH` / `NAME_REQUIRED` / `NAME_TOO_LONG` / `INVALID_EMAIL` / `PASSWORD_TOO_SHORT` / `PASSWORD_TOO_LONG` (400), `INVALID_CREDENTIALS` / `ADMIN_AUTH_REQUIRED` (401), `ADMIN_DISABLED` / `ADMIN_FORBIDDEN` (403), `NOT_FOUND` / `UPLOAD_NOT_FOUND` / `FILE_MISSING` (404), `METHOD_NOT_ALLOWED` (405), `EMAIL_TAKEN` / `EMAIL_RESERVED` / `UPLOAD_INACTIVE` (409), `FILE_TOO_LARGE` / `PART_TOO_LARGE` (413), `UNSUPPORTED_TYPE` (415), and `PART_UPLOAD_FAILED` / `COMPLETE_FAILED` / `STORAGE_ERROR` / `DATABASE_ERROR` / `PUBLISH_FAILED` / `INTERNAL_ERROR` (5xx).

Typical studio errors: no/expired session cookie → `401 ADMIN_AUTH_REQUIRED` ("Your studio session is missing or expired. Please sign in again."), viewer session → `403 ADMIN_FORBIDDEN` ("This account doesn’t have access to the Creator Studio."), missing secrets → `403 ADMIN_DISABLED`. Wrong sign-in credentials → `401 INVALID_CREDENTIALS` ("That email or password isn’t right. Check them and try again.").

## Project layout

```
vidnest/
├─ wrangler.json                 Worker, bindings, vars, SPA asset config
├─ package.json                  scripts + wrangler devDependency
├─ README.md                     English quick reference
├─ GUIDE.md                      Complete Roman Urdu guide
├─ .dev.vars.example             Copy to .dev.vars and set ADMIN_EMAIL + ADMIN_KEY for local dev
├─ migrations/
│  ├─ 0001_create_videos.sql     D1 videos schema + indexes
│  ├─ 0002_create_settings.sql   D1 site settings table
│  └─ 0003_create_auth.sql       D1 users + sessions tables
├─ scripts/
│  └─ setup.mjs                  Cloudflare provisioning + optional deploy
├─ src/
│  └─ index.js                   Worker: router, API, accounts, admin auth, R2 multipart + range streaming
└─ public/                       Static assets served by the Worker
   ├─ index.html                 App shell (header, search, account slot, footer, toast region)
   ├─ favicon.svg
   ├─ css/                       base.css · auth.css · feed.css · watch.css · upload.css · admin.css
   └─ js/                        app.js (router) · home.js · watch.js
                                 auth.js (session cache + header account UI) · auth-page.js (/signin, /signup)
                                 admin.js (studio shell, overview) · admin-videos.js · admin-settings.js
                                 upload-view.js (studio uploader) · upload.js (analysis + multipart client)
                                 shared.js (settings, cards, markup helpers) · util.js · icons.js
```

Client-side routes:

- Public: `/` (library, supports `?q=&category=&sort=`), `/watch/:id`, `/signin`, `/signup`. `/upload` and anything else render the 404 page.
- Studio (admin session only): `/admin` (overview), `/admin/videos` (supports `?q=&category=&status=&sort=`), `/admin/upload`, `/admin/settings`. Guests are redirected to `/signin?next=...`; signed-in viewers get the 403 "Owner only" page.

## Notes and limits

- **No transcoding.** Whatever you upload is what viewers get. MP4 (H.264 + AAC) plays everywhere; WebM, MOV, M4V and OGG play depending on the viewer's browser. The studio uploader accepts `video/mp4`, `video/webm`, `video/quicktime`, `video/x-m4v` and `video/ogg`.
- **One owner, many viewers.** The studio is protected by the `ADMIN_EMAIL` + `ADMIN_KEY` pair; there is no way to create more admins from the UI. Treat both as secrets: anyone who knows the email and key can run the studio. Viewer accounts created at `/signup` are always `role: "user"` and cannot upload or change the site.
- **Watching stays open.** Signing up is optional for visitors — the library, player, likes and sharing work without an account. Viewer accounts add a name and avatar in the header. Likes and "already viewed" state are stored in the viewer's browser (`localStorage` / `sessionStorage`), while counts live in D1.
- **Sessions, not browser keys.** Signing in sets an HttpOnly cookie; nothing sensitive is stored in `localStorage` or `sessionStorage`. On a shared computer, press *Sign out* when done. Rotate `ADMIN_KEY` (or change `ADMIN_EMAIL`) with `wrangler secret put` if it ever leaks — all admin sessions become invalid immediately. Normal user sessions last 30 days unless signed out.
- **Views and likes are unauthenticated counters** — simple numbers, not unique-user analytics.
- **Deleting videos** is permanent: the D1 row, the R2 video file and the cover image are all removed.
- **R2 usage** counts toward your Cloudflare plan. Video files and thumbnails are stored under `videos/<id>/source` and `thumbnails/<id>`.
- Custom domain: add a route in the Cloudflare dashboard (Workers → vidnest → Settings → Domains & Routes) after the first deploy.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Applies local migrations and starts `wrangler dev` on http://localhost:8787. |
| `npm run setup` | Logs check + creates D1 and R2 + writes `database_id` + applies remote migrations. |
| `npm run launch` | Everything in `setup`, then `wrangler deploy`. |
| `npm run deploy` | `wrangler deploy` only. |
| `npm run db:migrate:local` / `db:migrate:remote` | Apply migrations to the local / remote D1 database. |
| `npm run check` | Syntax-checks the Worker and every frontend module. |

## Testing

- API flows are exercised against the local Worker: public reads and viewer counters, `/api/settings`, sign up (normal viewer, duplicate, reserved owner email, validation), sign in (viewer, owner, wrong credentials, generic errors), session/logout, studio auth failures (no cookie → 401, viewer cookie → 403), uploads, admin overview/list/patch/delete, settings update + validation, and range streaming.
- The browser flow is driven end-to-end in headless Chrome (desktop 1440×900 and mobile 390×844): guest header with Sign in / Sign up, `/signin` + `/signup` forms and validation, guests redirected from `/admin*` to `/signin?next=...`, owner sign-in landing in the studio, viewer sign-up landing on home, signed-in viewers seeing the 403 "Owner only" page, sign out / switch account, already-signed-in cards, upload with local analysis and cover capture, single-part and real multi-part uploads, playback and view counting, like persistence, library search/filter/sort/pagination, edit + delete dialogs, site-content save + live update, locked mode when the owner secrets are removed, and checks for console errors and horizontal overflow.
