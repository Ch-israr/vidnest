# VidNest — Mukammal Guide (Roman Urdu)

> Yeh file VidNest ke har hisse ki step-by-step guide hai: local setup, accounts aur roles, public site, Creator Studio, API, database, testing, aur Cloudflare par live deploy karna.
> English quick-reference ke liye `README.md` bhi maujood hai.

---

## 1. VidNest kya hai?

VidNest ek mukammal video streaming website hai jo **sirf Cloudflare** par chalti hai — koi VPS nahi, koi Docker nahi, koi third-party video host nahi.

- **Cloudflare Workers** — app, API, accounts aur Creator Studio.
- **Cloudflare D1** (SQLite) — videos, views/likes counters, site settings, users aur sessions.
- **Cloudflare R2** — asli video files aur cover images.
- **Static assets** — zero-build frontend (plain HTML/CSS/ES modules) jo Worker hi serve karta hai.

### Kya kya features hain

| Feature | Tafseel |
|---|---|
| Public streaming site | Visitors browse, search, watch, like aur share kar sakte hain. Public ke liye koi upload button ya upload page nahi. `/upload` 404 dikhata hai. |
| Normal viewer accounts | Koi bhi `/signup` par account bana sakta hai (name, email, password). Header mein avatar, naam aur Sign out dikhta hai. |
| Admin-only Creator Studio | `/admin` sirf **admin session** ke liye hai. Backend khud decide karta hai ke account `user` hai ya `admin`. |
| Studio CMS | Videos upload, edit, delete, drafts dekhna, aur site ki copy (site name, tagline, hero, footer) edit karna. |
| Chunked uploads | Files 8 MB parts mein upload hoti hain, retry ke saath. Default max size 2 GB (`MAX_FILE_SIZE_MB`). |
| Cover image | Browser khud video ka ~15% frame se JPEG thumbnail banata hai — koi server-side transcoding nahi. |
| Streaming | `Range` (206), `HEAD`, `416`, `If-Range` support — seeking aur resume har browser mein chalta hai. |
| Library | Newest / most viewed sorting, category chips, full-text search, "Load more" pagination, URL-based state (shareable). |
| Watch page | Player, view count, like toggle, copy-link share, tags, description, file details, "Up next" related list. |
| Responsive theme | Dark warm-cinema design, orange accent `#ff6a3d`, Instrument Serif + Manrope fonts. Desktop, tablet, mobile par kaam karta hai. |
| Keyboard | `/` dabane se search focus ho jata hai. |

---

## 2. Architecture

```
Browser (public/)
   │  same-origin fetch / XHR  (HttpOnly session cookie automatically travel karti hai)
   ▼
Cloudflare Worker (src/index.js)  ──►  Static assets (public/)
   │
   ├─► D1 binding  DB      database  vidnest-db      (videos, settings, users, sessions)
   └─► R2 binding  VIDEOS  bucket    vidnest-videos  (videos/<id>/source, thumbnails/<id>)
```

- `/api/*` requests hamesha Worker par jaati hain (`assets.run_worker_first: ["/api/*"]`).
- Baqi har path `public/` se serve hota hai, SPA fallback ke saath (`not_found_handling: "single-page-application"`). Is liye `/watch/<id>`, `/signin`, `/admin/videos` jaise deep links seedha load ho jate hain.
- Public pages read-only hain; jo cheezein site badalti hain (admin APIs + uploads) unke liye **admin session cookie** lazmi hai.

---

## 3. Requirements

- **Node.js 20 ya naya** (npm ke saath).
- Local development ke liye bas Node kafi hai — Wrangler local D1 aur R2 simulate karta hai (`.wrangler/state` mein), Cloudflare account ki zaroorat nahi.
- **Live deploy** ke liye:
  - Cloudflare account jismein **R2 enabled** ho (free tier kafi hai). Agar R2 active nahi hai to dashboard → **R2 Object Storage** ek dafa khol kar activation mukammal karein.

---

## 4. Project structure

```
vidnest/
├─ wrangler.json                 Worker, D1/R2 bindings, vars, SPA asset config
├─ package.json                  npm scripts + wrangler (devDependency)
├─ .dev.vars                     Local secrets (gitignored — commit na karein)
├─ .dev.vars.example             Sample secrets file
├─ README.md                     English quick reference
├─ GUIDE.md                      Yeh mukammal Roman Urdu guide
├─ migrations/
│  ├─ 0001_create_videos.sql     videos table + indexes
│  ├─ 0002_create_settings.sql   settings table
│  └─ 0003_create_auth.sql       users + sessions tables
├─ scripts/
│  └─ setup.mjs                  One-command Cloudflare provisioning + optional deploy
├─ src/
│  └─ index.js                   Worker: router, API, auth, R2 multipart uploads, range streaming
└─ public/                       Static assets
   ├─ index.html                 App shell (header, search, account slot, footer, toast)
   ├─ favicon.svg
   ├─ css/                       base.css · auth.css · feed.css · watch.css · upload.css · admin.css
   └─ js/                        app.js (router) · home.js · watch.js
                                  auth.js (session cache + header account UI)
                                  auth-page.js (/signin, /signup pages)
                                  admin.js (studio shell + overview)
                                  admin-videos.js · admin-settings.js
                                  upload-view.js (studio uploader) · upload.js (thumbnail + multipart client)
                                  shared.js · util.js · icons.js
```

---

## 5. Local quick start (5 minute)

```bash
cd vidnest
npm install
```

`.dev.vars` banayein (`.dev.vars.example` se copy karein) aur owner credentials likhein:

```ini
ADMIN_EMAIL=you@example.com
ADMIN_KEY=choose-a-long-private-passphrase
```

Phir dev server chalayein:

```bash
npm run dev
```

`npm run dev` pehle local D1 migrations (0001, 0002, 0003) apply karta hai aur phir `http://localhost:8787` par site serve karta hai.

### Local URLs

| URL | Kya hai |
|---|---|
| <http://localhost:8787> | Public home (library) |
| <http://localhost:8787/signup> | Naya viewer account banayein |
| <http://localhost:8787/signin> | Sign in — viewers aur owner, dono ke liye |
| <http://localhost:8787/admin> | Creator Studio (owner sign-in ke baad) |

> Is workspace ki local `.dev.vars` mein yeh test credentials hain:
> - **Owner:** email `admin@vidnest.local`, password `vidnest-local-studio-key-2026`
> - **Viewer:** `/signup` se koi bhi naya email bana lein
>
> Ye sirf local testing ke liye hain — real site par bilkul alag, strong credentials use karein.

Local state (`vidnest\.wrangler\state`) disposable hai. Server band karke yeh folder delete kar dein to next `npm run dev` bilkul saaf site se shuru hoga: koi video nahi, koi account nahi, default site copy.

---

## 6. Configuration (environment variables)

| Variable | Kahan set hota hai | Default | Kaam |
|---|---|---|---|
| `ADMIN_EMAIL` | Local: `.dev.vars` · Production: Worker secret | unset | Site owner ka sign-in email. Trimmed aur case-insensitive match hota hai. Yeh email reserved hai — koi viewer account is se nahi bana sakta. |
| `ADMIN_KEY` | Local: `.dev.vars` · Production: Worker secret | unset | Site owner ka sign-in password (lamba random passphrase rakhein). `/signin` par password ki jagah yeh value enter hoti hai. |
| `MAX_FILE_SIZE_MB` | `wrangler.json` → `vars` (ya dashboard vars) | `2048` | Maximum upload size MB mein. Max cap 5120 MB (5 GB) hai. |

- `GET /api/config` batata hai `adminEnabled` (sirf tab `true` jab **dono** `ADMIN_KEY` aur `ADMIN_EMAIL` set hon), limits, categories, allowed MIME types aur `settingLimits`.
- `GET /api/config` kabhi bhi `ADMIN_EMAIL` ya `ADMIN_KEY` expose nahi karta.
- `wrangler.json` ke `vars` badalne ke baad redeploy karein. Secrets dashboard se bhi set ho sakte hain: **Workers & Pages → vidnest → Settings → Variables and Secrets**.
- `ADMIN_KEY` rotate karein ya `ADMIN_EMAIL` badlein to har maujooda admin session foran invalid ho jata hai — owner ko dobara sign in karna hoga.

---

## 7. Accounts, roles aur login flow

Ek hi public sign-in form sab ke liye hai. **Role backend decide karta hai** — frontend khud ko admin nahi bana sakta.

| | Viewer account | Site owner (admin) |
|---|---|---|
| Kaise banta hai | `/signup` (name, email, password) | `ADMIN_EMAIL` + `ADMIN_KEY` se sign in; signup se kabhi nahi banta |
| Kahan store hota hai | D1 `users` table; password PBKDF2-SHA256 (100,000 iterations, per-user salt) se hash hota hai | Sirf Worker secrets mein |
| Sign in kahan | `/signin` | `/signin` (wahi form) |
| Sign in ke baad kahan jata hai | Home, ya safe non-admin `next` page | `/admin` (ya admin `next` jaise `/admin/videos`) |
| `/admin*` kholne par | `403 · Owner only` page + "Sign out & use owner account" button | Creator Studio |
| Studio APIs / uploads | `403 ADMIN_FORBIDDEN` | Allowed |

### 7.1 Sign up (`/signup`)

- Fields: name, email, password, confirm password.
- Rules:
  - Name: 1–60 characters.
  - Email: valid format, max 254 characters, lower-case mein store hota hai.
  - Password: 8–128 characters. Confirm password match hona chahiye.
- Signup **hamesha** `role: "user"` banata hai.
- Owner ke email se signup karne par `409 EMAIL_RESERVED` milta hai: "This email can’t be used for a new account. Try signing in instead."
- Pehle se maujood email par `409 EMAIL_TAKEN`.
- Signup kamyab hone par cookie set hoti hai aur user home par pahunch jata hai.

### 7.2 Sign in (`/signin`)

1. Aap email + password enter karte hain.
2. Worker check karta hai:
   - Agar email (trimmed, case-insensitive) `ADMIN_EMAIL` ke barabar hai aur password `ADMIN_KEY` ke barabar hai → **admin session** (`user.role === "admin"`).
   - Warna `users` table se normal account verify hota hai → `user.role === "user"`.
   - Kuch bhi match na ho → `401 INVALID_CREDENTIALS` ("That email or password isn’t right. Check them and try again."). Wrong password, unknown email aur wrong owner credentials — sab ka message ek jaisa hai (account enumeration se bachne ke liye).
3. Frontend role dekh kar route karta hai:
   - **admin** → `/admin` (ya `next` agar `/admin...` deep link ho).
   - **user** → home, ya safe `next` (agar `next` `/admin...` hai to home par "Owner only" notice ke saath).
4. `next` sirf same-site paths allow karta hai. External ya protocol-relative URLs nazar-andaz kar ke `/` par bhej diye jate hain.

### 7.3 `/admin*` par kya hota hai

| Aap ki state | Result |
|---|---|
| Guest (signed out) | `/signin?next=<page>` par redirect, notice ke saath: "Sign in to continue to the Creator Studio." |
| Signed-in viewer | `403 · Owner only` page: "The Creator Studio is for the site owner." Sign out & switch account ka button. |
| Signed-in admin | Studio khul jata hai (deep link preserve hota hai). |
| Studio disabled (`ADMIN_KEY` ya `ADMIN_EMAIL` missing) | Locked setup card, jo batata hai kaunse secrets missing hain aur kaise set karein. |

Note: `/admin` ke ilawa `/admin/nope` jaisa unknown studio path 404 page dikhata hai.

### 7.4 Sessions

- Sign in par Worker ek random 32-byte token banata hai aur `vidnest_session` cookie set karta hai:
  `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` (30 din), HTTPS par `Secure`.
- D1 `sessions` table mein sirf token ka SHA-256 hash store hota hai.
- **Admin sessions** mein `ADMIN_KEY` ka derived tag (`key_tag`) bhi hota hai. Agar `ADMIN_KEY` ya `ADMIN_EMAIL` badla ya remove hua, to admin session foran bekaar ho jata hai.
- Sign out (`POST /api/auth/logout`) session row delete karta hai aur cookie clear kar deta hai.
- Browser mein koi admin key ya sensitive cheez `localStorage`/`sessionStorage` mein store nahi hoti.
- Expired session rows har naye sign-in par prune ho jati hain.

### 7.5 Pehle se signed in?

Agar aap `/signin` ya `/signup` kholte hain jab already signed in hain, to ek card dikhta hai jismein:
- aapka naam, email aur role (`Admin` ya `Viewer`),
- "Continue" / "Open Studio" button,
- aur "Sign out & use another account" button.

### 7.6 Locked mode (jab owner secrets missing hon)

Agar `.dev.vars` (ya production secrets) mein `ADMIN_KEY` ya `ADMIN_EMAIL` missing ho:

- Public site aur viewer accounts (signup, signin, watch) normal kaam karte hain.
- Owner sign-in kaam nahi karta — `401 INVALID_CREDENTIALS`.
- `/admin` par ek **locked setup card** dikhta hai jismein bataya hota hai ke `ADMIN_KEY` aur `ADMIN_EMAIL` kaise set karne hain (`.dev.vars` ya `wrangler secret put`).
- Studio ke tamam endpoints `403 ADMIN_DISABLED` return karte hain: "The Creator Studio is locked. Add ADMIN_KEY and ADMIN_EMAIL secrets to enable it."

Local par locked mode dekhne ke liye `.dev.vars` se `ADMIN_KEY` hata kar dev server **restart** karein (Wrangler khud `.dev.vars` change par restart nahi karta).

### 7.7 Password reset / bhool gaye?

- **Owner:** `ADMIN_KEY` change karein — local: `.dev.vars` edit + restart; production: `npx wrangler secret put ADMIN_KEY`. Purane admin sessions foran invalid ho jate hain.
- **Viewer:** abhi koi "forgot password" email flow nahi hai. Local par state reset ki ja sakti hai (neeche section 12 dekhein).

---

## 8. Public site kaise use hota hai

### Home (`/`)

- Hero section (site copy studio se editable).
- Stats strip: videos, views, likes, storage bytes.
- Category chips: `Music, Tech, Gaming, Education, Travel, Food, Comedy, Film, Sports, Other`.
- Sorting: **Newest** ya **Most viewed**.
- Search box (`/` shortcut) — title, description, creator aur tags mein search karta hai.
- "Load more" pagination.
- State URL mein hoti hai, jaise `/?q=travel&category=Travel&sort=popular` — share kar sakte hain aur back button kaam karta hai.

### Watch page (`/watch/<id>`)

- HTML5 player, poster (cover image), view count, like toggle, share (copy link).
- Tag chips, expandable description, file aur stream details (size, dimensions, duration, MIME type).
- "Up next" related list (pehle same category, phir popular).
- Play hone par view count barhta hai.
- Like aur "already viewed" state browser ke `localStorage` mein rehta hai; total counts D1 mein.

### 404

`/upload` ya koi bhi unknown path 404 page dikhata hai.

---

## 9. Creator Studio (CMS) guide

Open karein: `/admin` (overview), `/admin/videos`, `/admin/upload`, `/admin/settings`.

### 9.1 Overview

- Stats: published videos (+ drafts), total views, total likes, R2 par store bytes.
- Recently published videos aur most-watched ranking.
- Refresh button.

### 9.2 Videos

- Search, category filter, status filter (All / Published / Drafts), sort (Newest, Oldest, Most viewed, Title A–Z).
- Pagination.
- Har video ke actions:
  - **Watch** — public watch page naye tab mein.
  - **Edit** — dialog mein title, creator, category, description, tags badlein.
  - **Delete** — permanently delete (D1 row + R2 video + cover). Confirm dialog ke baad.
- Drafts (`uploading` status) viewer ko public library mein nazar nahi aate, sirf studio mein.

### 9.3 Upload (`/admin/upload`)

1. Video file drag & drop karein ya browse karein.
2. Browser file ko check karta hai (type, size) aur hidden `<video>` mein load kar ke:
   - duration, width, height nikalta hai,
   - ~15% duration par frame capture kar ke JPEG cover banata hai.
3. Preview aur pre-filled title (filename se) dikhta hai. Title, description, creator, category, tags bharein.
4. **Publish video** dabayein — upload shuru ho jata hai.
5. Client file ko **8 MB parts** mein bhejta hai (ek waqt mein ek part, failed part automatic retry ke saath).
6. Progress mein stage, bytes, speed aur part number dikhta hai. **Cancel** karne par draft abort aur clean ho jata hai.
7. Complete hone par aap **Videos** page par pahunch jate hain aur naya video top par hota hai — viewers use foran dekh sakte hain.

**Limits:**

| Cheez | Limit |
|---|---|
| File size | `MAX_FILE_SIZE_MB` (default 2048 MB, max 5120 MB) |
| Allowed MIME types | `video/mp4`, `video/webm`, `video/quicktime`, `video/x-m4v`, `video/ogg` |
| Title | required, max 120 chars |
| Description | max 2000 chars |
| Creator | max 50 chars (khali chhoren to "Anonymous") |
| Tags | max 8 tags, har tag max 24 chars (comma-separated ya array) |
| Filename | max 180 chars |
| Cover image | JPEG/PNG/WebP data URL, max 400 KB |

> **Tip:** MP4 (H.264 + AAC) har browser mein chalta hai. WebM, MOV, M4V, OGG browser par depend karte hain. Koi transcoding nahi hoti — jo upload karenge wohi viewers ko milega.

Agar upload ke dauran session expire ho jaye to uploader "session ended" message ke saath ruk jata hai aur aap `/signin?next=<current studio page>` par bhej diye jate hain.

### 9.4 Site content (`/admin/settings`)

Live character counters aur live preview ke saath yeh fields edit hoti hain:

| Field | Max length | Kahan dikhta hai |
|---|---|---|
| `siteName` | 40 | Header + footer brand, page titles, empty states |
| `tagline` | 90 | Home hero ke upar chhoti uppercase line |
| `heroTitle` | 90 | Home hero headline |
| `heroLead` | 320 | Home hero paragraph |
| `footerAbout` | 180 | Footer paragraph |
| `footerNote` | 140 | Sab pages ke bottom ki chhoti line |

- **Save changes** → public site par foran reflect hota hai (redeploy ki zaroorat nahi).
- **Restore defaults** → default copy wapas.

### 9.5 Sign out

Studio topbar ya public header mein **Sign out** — server session delete, cookie clear, public site par guest ban kar wapas.

---

## 10. Upload pipeline (server side)

1. `POST /api/uploads/init` — Worker admin session check karta hai, metadata validate karta hai (MIME, size, title, category, tags), D1 mein draft row (`status = 'uploading'`) insert karta hai aur R2 multipart upload banata hai. Response: video `id`, opaque `uploadId`, `partSizeBytes` (8 MB).
2. `PUT /api/uploads/:id/parts/:partNumber?uploadId=...` — raw bytes (`application/octet-stream`). Worker part number, part size aur upload session check kar ke R2 ko forward karta hai. Response: `{ partNumber, etag }`.
3. `POST /api/uploads/:id/complete` — `uploadId`, parts list aur thumbnail data URL. Worker multipart complete karta hai, JPEG ko `thumbnails/<id>` par store karta hai, row ko `ready` karta hai aur `published_at` set karta hai.
4. `DELETE /api/uploads/:id` — draft abort karta hai aur R2 multipart upload cancel kar deta hai.

Abandoned drafts (24 hours se purane) lazily clean ho jate hain.

### Video streaming

`GET` / `HEAD /api/videos/:id/stream` R2 se range reads karta hai aur `206 Partial Content` return karta hai. `Range`, `If-Range`, `416` aur `HEAD` supported hain. `GET /api/videos/:id/thumbnail` cover image (JPEG) cached serve karta hai.

---

## 11. API reference

Har response JSON hota hai (jab tak alag na likha ho). Errors ka shape:

```json
{ "error": "Insani message", "code": "MACHINE_CODE" }
```

### 11.1 Public endpoints (read-only + viewer counters)

| Method & path | Kya karta hai |
|---|---|
| `GET /api/config` | Limits, categories, allowed MIME types, `adminEnabled`, `settingLimits`. |
| `GET /api/settings` | Current site copy (6 fields). |
| `GET /api/stats` | Totals: `videos`, `views`, `likes`, `bytes`. |
| `GET /api/videos?q=&category=&sort=newest\|popular&limit=&offset=` | Ready videos ki library listing. `q` title, description, creator aur tags match karta hai. |
| `GET /api/videos/:id` | Video detail + `related` list. |
| `POST /api/videos/:id/view` | View count barhata hai, `{ views }` return karta hai. |
| `POST /api/videos/:id/like` | Body optional: `{ "action": "like" }` (default) ya `{ "action": "unlike" }`. Returns `{ likes, action }`. |
| `GET` / `HEAD /api/videos/:id/stream` | Video stream (Range, If-Range, 416 supported). |
| `GET` / `HEAD /api/videos/:id/thumbnail` | Cover image (JPEG). |

`DELETE /api/videos/:id` public nahi hai — `405 METHOD_NOT_ALLOWED` deta hai.

### 11.2 Account endpoints (public)

| Method & path | Kya karta hai |
|---|---|
| `POST /api/auth/signup` | Body `{ "name", "email", "password" }`. Viewer account banata hai (`role: "user"`), cookie set karta hai, `201 { user }` deta hai. Errors: `400` (`NAME_REQUIRED`, `NAME_TOO_LONG`, `INVALID_EMAIL`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`), `409 EMAIL_RESERVED`, `409 EMAIL_TAKEN`. |
| `POST /api/auth/login` | Body `{ "email", "password" }`. Owner creds → admin session; warna normal user verify. `200 { user: { id, email, name, role } }` + cookie. Galat credentials → `401 INVALID_CREDENTIALS`. |
| `POST /api/auth/logout` | Session delete, cookie clear, `204`. |
| `GET /api/auth/session` | Valid session → `{ user }`, warna `{ "user": null }`. Admin validity current secrets ke against dobara check hoti hai. |

### 11.3 Studio endpoints (admin session cookie lazmi)

| Method & path | Kya karta hai |
|---|---|
| `GET /api/admin/overview` | `{ stats: { videos, drafts, views, likes, bytes }, recent, top }`. |
| `GET /api/admin/videos?q=&category=&status=ready\|uploading&sort=newest\|oldest\|popular\|title&limit=&offset=` | Full list, drafts ke saath. `{ videos, total, limit, offset }`. |
| `PATCH /api/admin/videos/:id` | Body mein `title`, `description`, `creator`, `category`, `tags` mein se jo chahiye. Returns `{ video }`. |
| `DELETE /api/admin/videos/:id` | Video (ya draft) + R2 file + cover permanently delete. `204`. |
| `PUT /api/admin/settings` | 6 site-copy fields mein se koi bhi. Returns `{ settings }`. |
| `POST /api/uploads/init` | Body: `title`, `description`, `creator`, `category`, `tags`, `filename`, `mimeType`, `sizeBytes`, `durationSeconds`, `width`, `height`. Returns `{ id, uploadId, partSizeBytes, ... }`. |
| `PUT /api/uploads/:id/parts/:partNumber?uploadId=...` | Raw part (`application/octet-stream`). Returns `{ partNumber, etag }`. |
| `POST /api/uploads/:id/complete` | Body: `{ uploadId, parts: [{ partNumber, etag }], thumbnail }`. Returns `{ video }`. |
| `DELETE /api/uploads/:id` | Draft abort. Body: `{ uploadId }`. |

**Studio auth failures:**

| Situation | Status + code |
|---|---|
| Guest ya expired session | `401 ADMIN_AUTH_REQUIRED` — "Your studio session is missing or expired. Please sign in again." |
| Signed-in viewer account | `403 ADMIN_FORBIDDEN` — "This account doesn’t have access to the Creator Studio." |
| `ADMIN_KEY` ya `ADMIN_EMAIL` missing | `403 ADMIN_DISABLED` — "The Creator Studio is locked. Add ADMIN_KEY and ADMIN_EMAIL secrets to enable it." |

### 11.4 Error codes (ek nazar mein)

- **400:** `INVALID_BODY`, `TITLE_REQUIRED`, `TITLE_TOO_LONG`, `CREATOR_TOO_LONG`, `DESCRIPTION_TOO_LONG`, `INVALID_SIZE`, `INVALID_SETTINGS`, `INVALID_UPLOAD_ID`, `INVALID_PART`, `INVALID_PARTS`, `INVALID_PART_BODY`, `INVALID_THUMBNAIL`, `INCOMPLETE_UPLOAD`, `PART_SIZE_MISMATCH`, `NAME_REQUIRED`, `NAME_TOO_LONG`, `INVALID_EMAIL`, `PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`
- **401:** `INVALID_CREDENTIALS`, `ADMIN_AUTH_REQUIRED`
- **403:** `ADMIN_DISABLED`, `ADMIN_FORBIDDEN`
- **404:** `NOT_FOUND`, `UPLOAD_NOT_FOUND`, `FILE_MISSING`
- **405:** `METHOD_NOT_ALLOWED`
- **409:** `EMAIL_TAKEN`, `EMAIL_RESERVED`, `UPLOAD_INACTIVE`
- **413:** `FILE_TOO_LARGE`, `PART_TOO_LARGE`
- **415:** `UNSUPPORTED_TYPE`
- **5xx:** `PART_UPLOAD_FAILED`, `COMPLETE_FAILED`, `STORAGE_ERROR`, `DATABASE_ERROR`, `PUBLISH_FAILED`, `INTERNAL_ERROR`

### 11.5 curl examples

```bash
# Owner login → cookie save karein
curl -i -c cookies.txt -X POST http://localhost:8787/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@vidnest.local","password":"vidnest-local-studio-key-2026"}'

# Session check
curl -b cookies.txt http://localhost:8787/api/auth/session

# Studio overview (cookie ke saath)
curl -b cookies.txt http://localhost:8787/api/admin/overview

# Video upload karein (studio UI se aasan hai, lekin API aise chalti hai)
# 1) init  →  { "id", "uploadId", "partSizeBytes" }
# 2) PUT /api/uploads/<id>/parts/1?uploadId=<uploadId>  (binary body)
# 3) POST /api/uploads/<id>/complete  { "uploadId", "parts": [{ "partNumber": 1, "etag": "..." }], "thumbnail": "data:image/jpeg;base64,..." }

# Logout
curl -i -b cookies.txt -X POST http://localhost:8787/api/auth/logout
```

---

## 12. Data model (D1)

### `videos` (`migrations/0001_create_videos.sql`)

| Column | Notes |
|---|---|
| `id` | 12-character random id — URLs aur R2 keys mein use hota hai. |
| `title`, `description`, `creator` | Plain text, Worker validate aur length-limit karta hai. |
| `category` | `Music, Tech, Gaming, Education, Travel, Food, Comedy, Film, Sports, Other` mein se ek. |
| `tags` | JSON array, max 8 tags. |
| `filename`, `mime_type`, `size_bytes` | Original file ki details. |
| `duration_seconds`, `width`, `height` | Browser analysis se. |
| `views`, `likes` | Counters. |
| `status` | `uploading` (draft, public se chhupa) ya `ready`. |
| `r2_key`, `upload_id`, `thumbnail_key` | R2 pointers: video `videos/<id>/source`, cover `thumbnails/<id>`. |
| `created_at`, `published_at` | ISO timestamps. |

### `settings` (`migrations/0002_create_settings.sql`)

| Column | Notes |
|---|---|
| `key` | `siteName`, `tagline`, `heroTitle`, `heroLead`, `footerAbout`, `footerNote` |
| `value` | Saved text |
| `updated_at` | ISO timestamp |

### `users` aur `sessions` (`migrations/0003_create_auth.sql`)

| Table | Columns | Notes |
|---|---|---|
| `users` | `id`, `email` (UNIQUE), `name`, `password_hash`, `created_at` | Sirf normal viewer accounts. `password_hash` format: `pbkdf2$sha256$100000$<salt>$<hash>`. |
| `sessions` | `token_hash` (PK), `user_id`, `role`, `email`, `name`, `key_tag`, `created_at`, `expires_at` | Server-side sessions. `token_hash` cookie token ka SHA-256 hai. Admin sessions: `role = 'admin'`, `user_id = NULL`, `key_tag = sha256(ADMIN_KEY)`. |

Default site copy `src/index.js` (`DEFAULT_SETTINGS`) aur `public/js/shared.js` dono mein hai, is liye settings table khali ho tab bhi site sahi dikhti hai.

---

## 13. Local database reset / clean state

Local D1 + R2 state saaf karni ho (sare test videos, users, sessions, settings delete):

```powershell
# 1) Dev server band karein (jis terminal mein chal raha hai wahan Ctrl+C)
# 2) State folder delete karein
Remove-Item ".wrangler\state" -Recurse -Force
# 3) Migrations dobara apply karein
npm run db:migrate:local
# 4) Dev server wapas chalayein
npm run dev
```

Verify karne ke liye browser mein `http://localhost:8787` kholein — library khali hogi aur `GET /api/config` par `"adminEnabled":true` aayega.

---

## 14. Testing

### Syntax check

```bash
npm run check
```

Worker aur har frontend module par `node --check` chalata hai.

### Test suites (headless Chrome + API, local `wrangler dev` ke against)

Test scripts workspace ke temp folder mein hain: `%TEMP%\opencode\vidnest-tests\` (API) aur `%TEMP%\opencode\vidnest-e2e\` (browser E2E, Playwright + Chrome).

| Suite | Kya check karta hai | Last result |
|---|---|---|
| `cms-api-test.mjs` | Config, signup/login/session/logout, reserved/duplicate email, generic errors, studio auth failures (guest 401, viewer 403, header auth removed), uploads, overview/list/patch/delete, settings, drafts, range streaming | **201 passed, 0 failed** |
| `auth-e2e.mjs` | Desktop + mobile: guest header, `/signin` + `/signup` forms, guest `/admin*` → `/signin?next=...`, owner sign-in, viewer signup + 403 page, safe `next`, already-signed-in cards, switch account, mobile layout, console errors | **123 passed, 0 failed** |
| `cms-e2e.mjs` | Poora studio + public flow: owner sign-in → overview, real file upload (single + multi-part), thumbnails, edit/delete, site content save + live update, search/filter/sort/pagination, playback, like, share, session loss handling, mobile | **221 passed, 0 failed** |
| `admin-disabled-check.mjs` | Locked mode (sirf `ADMIN_EMAIL`, `ADMIN_KEY` missing): `adminEnabled:false`, owner login 401, protected APIs 403 `ADMIN_DISABLED`, locked card copy + commands, public site aur viewer accounts kaam karte hain | **69 passed, 0 failed** |
| `post-reset-smoke.mjs` | Fresh reset ke baad: empty home, owner sign-in, empty studio, sign out | **19 passed, 0 failed** |

Run karne ka tareeqa (dev server `127.0.0.1:8787` par chal raha ho):

```powershell
$nodeDir = Join-Path $env:TEMP 'opencode-tools\node\node-v24.24.0-win-x64'
$env:PATH = "$nodeDir;$env:PATH"
Set-Location "$env:TEMP\opencode\vidnest-e2e"
node auth-e2e.mjs
node cms-e2e.mjs
```

`cms-api-test.mjs` aur `cms-e2e.mjs` chalane se pehle dhyan rakhein ke yeh local library ke videos delete aur settings reset kar dete hain — sirf local dev DB par chalayein.

---

## 15. Deploy to Cloudflare (live)

### Step 1 — Cloudflare login

```bash
npx wrangler login
```

Browser khulega — apne Cloudflare account se authorize karein.
CI ya browser-less machine par `CLOUDFLARE_API_TOKEN` environment variable set karein. Token mein permissions: **Edit Cloudflare Workers**, **D1 Edit**, **R2 Edit**.

### Step 2 — R2 enable karein (agar pehle se nahi hai)

Cloudflare dashboard → **R2 Object Storage** → activation mukammal karein (free tier kafi hai).

### Step 3 — One-command provisioning + deploy

```bash
npm run launch
```

`npm run launch` (`scripts/setup.mjs --deploy`) khud yeh karta hai:

1. Wrangler login check karta hai.
2. D1 database `vidnest-db` banata hai (agar nahi hai) aur uska `database_id` `wrangler.json` mein likh deta hai.
3. R2 bucket `vidnest-videos` banata hai (agar R2 enabled nahi to wazeh error deta hai).
4. `migrations/` ki tamam migrations (0001, 0002, 0003) remote database par apply karta hai.
5. Worker + static assets deploy karta hai.

Wrangler aakhir mein live URL print karta hai, jaise `https://vidnest.<your-subdomain>.workers.dev`.

Alag alag steps chahiye to:

```bash
npm run setup     # login check + D1/R2 + database_id + remote migrations (deploy nahi)
npm run deploy    # sirf wrangler deploy
```

### Step 4 — Owner secrets set karein (zaroori!)

Deploy ke baad production owner credentials set karein:

```bash
npx wrangler secret put ADMIN_EMAIL
npx wrangler secret put ADMIN_KEY
```

- Har command value paste karne ko kahegi. `ADMIN_KEY` ke liye lamba random passphrase use karein (password manager se generate karein).
- Ye secrets encrypted rehte hain aur `wrangler.json` mein kabhi nahi likhe jate. Add karne ke baad redeploy ki zaroorat nahi.
- Dashboard se bhi set ho sakte hain: **Workers & Pages → vidnest → Settings → Variables and Secrets**.

### Step 5 — Verify karein

1. `https://<your-site>/signup` khol kar ek viewer account banayein → home par aana chahiye.
2. `https://<your-site>/signin` par `ADMIN_EMAIL` + `ADMIN_KEY` se sign in karein → `/admin` studio khulna chahiye.
3. Studio se ek chhota video upload kar ke public watch page par playback check karein.

### Custom domain (optional)

Cloudflare dashboard → **Workers & Pages → vidnest → Settings → Domains & Routes** → add custom domain.

### Updates deploy karna

```bash
npm run check
npm run deploy
```

Agar nayi migration add ki ho to pehle `npm run db:migrate:remote`.

### Owner credentials change/rotate karna

```bash
npx wrangler secret put ADMIN_KEY      # naya password
npx wrangler secret put ADMIN_EMAIL    # naya email (agar chahiye)
```

Iske baad sab purane admin sessions foran invalid ho jate hain — naye credentials se dobara sign in karein. Studio band karna ho to `npx wrangler secret delete ADMIN_KEY` (ya `ADMIN_EMAIL`) — public site aur viewer accounts chalti rahengi, studio locked ho jayega.

---

## 16. npm scripts

| Command | Kya karta hai |
|---|---|
| `npm run dev` | Local migrations apply karta hai, phir `wrangler dev` (`http://localhost:8787`). |
| `npm run setup` | Login check + D1/R2 banana + `database_id` likhna + remote migrations (deploy nahi). |
| `npm run launch` | `setup` + `wrangler deploy` (poori deployment). |
| `npm run deploy` | Sirf `wrangler deploy`. |
| `npm run db:migrate:local` | Migrations local D1 par apply. |
| `npm run db:migrate:remote` | Migrations remote (production) D1 par apply. |
| `npm run check` | Worker + tamam frontend modules ka syntax check. |

---

## 17. Security notes

- **Frontend kabhi role decide nahi karta.** Sign in/signup/session par role Worker decide karta hai, aur har admin/upload API server par session cookie + role verify karti hai.
- **Passwords:** PBKDF2-SHA256, 100,000 iterations, per-user random salt. Unknown email par bhi dummy hash verify hota hai taake timing se pata na chale ke email maujood hai ya nahi.
- **Generic errors:** Login ki har failure (`401 INVALID_CREDENTIALS`) ka message ek jaisa hai.
- **Session cookie:** `HttpOnly; SameSite=Lax; Path=/`, HTTPS par `Secure`. Browser storage mein koi admin key nahi.
- **Admin session invalidation:** `ADMIN_KEY` ya `ADMIN_EMAIL` change/remove hone par admin sessions foran bekar.
- **Owner email reserved:** Koi viewer owner ke email se account nahi bana sakta.
- **`next` sanitization:** Sirf same-site paths; external/protocol-relative URLs ignore.
- **`ADMIN_KEY` ko kabhi `wrangler.json`, code, ya frontend mein na rakhein** — sirf `.dev.vars` (local) ya Worker secrets (production).

---

## 18. Troubleshooting

| Masla | Wajah | Hal |
|---|---|---|
| `/admin` par locked card | `ADMIN_KEY` ya `ADMIN_EMAIL` missing | `.dev.vars` mein dono set karein (local) ya `npx wrangler secret put ADMIN_EMAIL` + `ADMIN_KEY` (production). Dev server **restart** karein. |
| `/api/config` mein `adminEnabled:false` | Wahi upar wala | Wahi hal. |
| Owner sign-in par "That email or password isn’t right" | Galat email/password, ya secrets missing, ya dev server ne `.dev.vars` reload nahi kiya | Spelling check karein; `ADMIN_EMAIL` trimmed + case-insensitive match hota hai lekin password exactly match hona chahiye. Dev server restart karein. |
| `.dev.vars` edit karne ke baad change nazar nahi aata | Wrangler `.dev.vars` khud reload nahi karta | Terminal mein Ctrl+C phir `npm run dev` dobara. |
| Viewer account se `/admin` kholne par 403 page | Yeh expected hai — studio sirf owner ke liye hai | "Sign out & use owner account" dabayein aur owner credentials se sign in karein. |
| API par `403 ADMIN_FORBIDDEN` | Viewer session cookie | Owner se sign in karein. |
| API par `401 ADMIN_AUTH_REQUIRED` | Cookie missing, expired ya logout ho chuki | Dobara `/signin` se sign in karein. |
| "Studio is locked… ADMIN_DISABLED" | Secrets missing ya remove ho gaye | Secrets set karein (upar dekhein). |
| Upload par `415 UNSUPPORTED_TYPE` | File ka format allowed list mein nahi | MP4, WebM, MOV, M4V ya OGG use karein. |
| Upload par `413 FILE_TOO_LARGE` | File `MAX_FILE_SIZE_MB` se bari hai | `wrangler.json` vars mein limit barhayein (max 5120) ya chhoti file use karein. |
| Video chalta nahi ya audio nahi aata | Browser codec support nahi karta (transcoding nahi hoti) | MP4 (H.264 + AAC) upload karein. |
| Deploy par R2 error | Account par R2 enabled nahi | Dashboard → R2 Object Storage activation mukammal karein. |
| Deploy par D1/database error | `wrangler.json` mein placeholder `database_id` ya login nahi | `npx wrangler login` phir `npm run setup` (ya `npm run launch`). |
| Port 8787 pehle se busy | Koi purana dev server chal raha hai | Purana process band karein ya `npx wrangler dev --port 8788` use karein. |
| Local data ganda ho gaya (test users/videos) | Tests ne data chhora | Section 13 ke steps se state reset karein. |
| Production par `ADMIN_*` change ke baad bhi purana admin session chal raha ho | — | Aisa nahi hona chahiye; session `key_tag` current secrets se match hota hai. Agar phir bhi masla ho to sign out kar ke dobara sign in karein. |

---

## 19. Notes & limits (jaan lena zaroori hai)

- **Koi transcoding nahi:** jo file upload hogi wohi stream hogi.
- **Ek owner, kai viewers:** UI se mazeed admins nahi ban sakte. `ADMIN_EMAIL` + `ADMIN_KEY` ko secrets ki tarah sambhalein.
- **Watching open hai:** sign up optional hai — library, player, like aur share bina account bhi chalte hain. Viewer account se header mein naam/avatar aata hai.
- **Views/likes simple counters hain:** unique-user analytics nahi. Like aur "viewed" state har browser ke `localStorage` mein hai; total counts D1 mein.
- **Delete permanent hai:** D1 row + R2 video + cover — sab hat jate hain.
- **R2 usage Cloudflare plan ke andar count hoti hai.**
- **R2 keys:** `videos/<id>/source` aur `thumbnails/<id>`.
- **No password reset flow:** viewer ke liye email-based reset abhi nahi hai (upar section 7.7).
