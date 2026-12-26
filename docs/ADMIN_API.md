# Kyyba CMS — architecture and API contract

The CMS is our own code (same approach as the Sudha Surgical Hospital site), not Payload:

```
Browser ── Next.js frontend (:3000) ──────────────┐
            ├─ public site (app/(site))           │ server-side fetch, cached ("cms" tag)
            ├─ admin panel UI  /admin/* (client)  │
            └─ rewrites /api/*, /uploads/*, /wp-content/uploads/* ─▶ backend
backend (Express :4000) — owns ALL data access, auth and authorization
            └─ PostgreSQL database "kyyba": schemas content (CMS), booking, monday
backend ──POST {FRONTEND_URL}/cms-revalidate/ (x-revalidate-secret)──▶ frontend
```

- Admin UI lives in `frontend/app/admin/**` (its own root layout + Tailwind CSS, `noindex`).
  It calls the backend **same-origin** at `/api/admin/...` (the frontend rewrite forwards it).
- Payload (`backend/cms`) is removed. Its data is migrated once into schema `content`.

## Database — schema `content` (created by backend migrate())

| table           | columns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| users           | id uuid pk, email text unique (lower-cased), name text, role text check in ('admin','editor'), password_hash text (scrypt, params stored in the string) **or** legacy_pbkdf2 jsonb {salt,hash} (migrated Payload user; re-hashed to scrypt on first good login), active bool, failed_logins int, locked_until timestamptz, last_login_at timestamptz, created_at, updated_at                                                                                                                                                        |
| sessions        | token_hash text pk (HMAC-SHA256 of the 256-bit cookie token), user_id fk cascade, csrf_token text, created_at, last_seen_at, expires_at                                                                                                                                                                                                                                                                                                                                                                  |
| password_resets | token_hash pk, user_id, expires_at (30 min), used_at                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| media           | id serial pk, filename text unique, alt text, mime text, filesize int, width int, height int, sizes jsonb `{thumbnail:{filename,width,height}, card:{…}, large:{…}}`, created_at, updated_at                                                                                                                                                                                                                                                                                                             |
| categories      | id int pk (keep Payload ids), name, slug unique, seo_title, seo_description, seo_image_id fk media null, seo_noindex bool, created_at, updated_at                                                                                                                                                                                                                                                                                                                                                        |
| posts           | id int pk (keep Payload ids; serial for new), title, slug unique, status text ('draft','published'), published_at timestamptz, modified_at timestamptz, author text, tags text[], read_time int null, excerpt text null, image_id fk media null, image_url text null, image_alt text null, image_meta jsonb null, legacy_assets jsonb null, html text, faq jsonb `[{id,question,answer}]`, seo_title, seo_description, seo_keyword, seo_image_id fk media null, seo_noindex bool, created_at, updated_at |
| post_categories | post_id fk cascade, category_id fk cascade, position int, pk(post_id, category_id)                                                                                                                                                                                                                                                                                                                                                                                                                       |
| pages           | id int pk (keep Payload ids), title, route text unique ('' = home), html text, schema text null (JSON array), styles jsonb, scripts jsonb, body_class text, meta jsonb, seo_title, seo_description, seo_image_id fk media null, seo_noindex bool, created_at, updated_at                                                                                                                                                                                                                                 |
| redirects       | id serial, from_path text unique, to_path text, type int (301/302), created_at, updated_at                                                                                                                                                                                                                                                                                                                                                                                                               |
| settings        | key text pk ('site-layout' \| 'blog-settings' \| 'booking-emails'), value jsonb, updated_at, updated_by                                                                                                                                                                                                                                                                                                                                                                                                  |
| revisions       | id bigserial, entity text ('post','page','site-layout'), entity_id text, data jsonb, user_id, created_at — keep the newest 30 per entity                                                                                                                                                                                                                                                                                                                                                                 |
| audit_log       | id bigserial, user_id null, action text ('login','post.update',…), entity text, entity_id text, summary text, created_at                                                                                                                                                                                                                                                                                                                                                                                 |

Post body: always HTML in `posts.html` (all 225 migrated posts are WordPress HTML). Read time /
excerpt are computed on read when `read_time` / `excerpt` are null (225 words per minute; first
55 words + " […]").

## Conventions

- JSON in/out. Errors: HTTP 4xx/5xx with `{ "error": "Human message", "fields"?: { "<field>": "message" } }`.
- Lists: `GET …?q=&page=1&pageSize=25&sort=-updatedAt` → `{ items: T[], total, page, pageSize }`.
- Field names are camelCase in JSON. Dates are ISO strings.
- Auth: cookie `kyyba_admin` (HttpOnly, SameSite=Lax, Path=/, Secure in production). 12 h absolute, 2 h idle.
- CSRF: every non-GET `/api/admin/*` request (except `auth/login`, `auth/forgot-password`, `auth/reset-password`)
  must send header `X-CSRF-Token: <csrfToken from /auth/me or /auth/login>`, and Origin (if sent) must match.
- Login: generic error ("Email or password is incorrect"), lockout after 8 failures for 15 min (answered like a
  wrong password), IP rate limit. Passwords: min 12 chars, upper + lower + digit.
- Roles → permissions (backend enforces; UI only hides controls):
  - `editor`: `content` (posts, pages, categories, media, redirects, header/footer, blog settings) + `bookings`
    (calendar, bookings, blocks, manual bookings at list price, reschedule, notes, customers, leads)
  - `admin`: `content` + `bookings` + `payments` (refunds, prices, price overrides, new services) + `settings`
    (booking emails, booking reminders) + `users` + `audit`
- Every content write: one transaction; writes a revision (posts/pages/site-layout) and an audit row; after commit
  calls the frontend revalidate (fire-and-forget, logged on failure).

## Endpoints — `/api/admin` (session required unless noted)

### Auth

- `POST /auth/login` (no session) `{email,password}` → `{ user:{id,email,name,role}, csrfToken, permissions: string[] }`
- `POST /auth/logout` → `{ok:true}`
- `GET  /auth/me` → same shape as login (401 if not signed in)
- `POST /auth/change-password` `{currentPassword,newPassword}` → `{ok:true}` (other sessions ended)
- `POST /auth/forgot-password` (no session) `{email}` → `{ok:true}` always; emails a link `{FRONTEND_URL}/admin/reset-password/?token=…`
- `POST /auth/reset-password` (no session) `{token,newPassword}` → `{ok:true}`

### Dashboard

- `GET /dashboard` → `{ counts:{posts,published,drafts,pages,media,redirects}, recentPosts:[{id,title,slug,status,updatedAt}], upcomingBookings:[BookingRow] (admin only, else []), recentActivity:[AuditRow] }`

### Posts

- `GET /posts?q=&status=draft|published&category=<id>&page&pageSize&sort` → list of `{id,title,slug,status,publishedAt,updatedAt,categories:[{id,name}],image:{src,alt}|null}`
- `GET /posts/:id` → `Post`:
  `{id,title,slug,status,publishedAt,modifiedAt,author,tags:string[],readTime:number|null,excerpt:string|null,
  image:Media|null,imageUrl,imageAlt,html,faq:[{id,question,answer}],categoryIds:number[],
  seo:{title,description,keyword,image:Media|null,noindex},createdAt,updatedAt, url:"/blog/<slug>/"}`
- `POST /posts` (body = Post fields, `imageId`/`seo.imageId` instead of objects) → Post (201)
- `PATCH /posts/:id` (partial) → Post. Changing the slug of a published post creates/updates a 301
  redirect `/blog/<old>/` → `/blog/<new>/` (no chains). Publishing without a featured image (imageId or imageUrl) → 400 field error.
- `DELETE /posts/:id` → `{ok:true}`
- `GET /posts/:id/revisions` → `[{id,createdAt,user:{name}|null}]`; `POST /posts/:id/revisions/:revId/restore` → Post

### Pages

- `GET /pages?q=` → list of `{id,title,route,url,seo:{noindex},updatedAt}`
- `GET /pages/:id` → `{id,title,route,url,html,schema,seo:{title,description,image:Media|null,noindex},updatedAt}`
- `POST /pages` (body like GET, `seo.imageId`) → Page; route: lowercase `[a-z0-9_/-]*`, unique, not reserved
  (`blog`, `booking`, `monday-madness`, `admin`, `api`, `uploads`, `wp-content`). New pages get the home page's styles.
- `PATCH /pages/:id`, `DELETE /pages/:id` (home page '' cannot be deleted), revisions as for posts.
- `POST /pages/:id/duplicate` → new Page (title "Copy of …", route "<route>-copy")

### Categories

- `GET /categories` → `[{id,name,slug,postCount,seo:{title,description,imageId,noindex}}]` (sorted by name)
- `POST /categories` `{name, slug?, seo?:{title,description,imageId,noindex}}` (slug from name if empty), `PATCH /categories/:id` (partial),
  `DELETE /categories/:id` (400 if it still has posts) — create/patch return the category as in the list

### Media

- `GET /media?q=&page&pageSize` → list of `Media` = `{id,filename,alt,mime,filesize,width,height,url:"/uploads/<file>",
thumbnailUrl,sizes:{thumbnail?,card?,large?:{filename,width,height,url}},createdAt,usedIn:[{type:'post'|'page'|'category'|'settings',id,title}]}`
  (`usedIn` also counts `/uploads/<file>` references inside post/page HTML and header/footer; `type:'settings'` has the settings key as `id`.
  Media embedded in a Post/Page (`image`, `seo.image`) has the same shape without `usedIn`. Sizes smaller than the upload are omitted.)
- `GET /media/:id` → Media
- `POST /media` multipart (`file`, `alt`) → Media. Images only (JPEG/PNG/WebP/GIF/AVIF, magic-byte checked, ≤ 15 MB);
  re-encoded with sharp to WebP (max width 2000) + thumbnail 400 / card 768 / large 1280. Saved in `backend/media/uploads`.
- `PATCH /media/:id` `{alt}` → Media; `DELETE /media/:id` → 409 `{error, usedIn}` if used, else `{ok:true}` (files removed)

### Redirects

- `GET /redirects?q=` → list `{id,from,to,type,updatedAt}`; `POST`, `PATCH /:id`, `DELETE /:id`.
  Paths normalised (leading "/", trailing "/" unless it has a file extension; own-domain URLs → path). No loops/chains.

### Site settings

- `GET /settings/site-layout` → `{header,footer,updatedAt}`; `PUT` (content)
- `GET /settings/blog-settings` → `{metaTitle,metaDescription,postsPerPage,ctaHeading}`; `PUT` (content)
- `GET /settings/booking-emails` → `{studio:{subject,heading,intro,beforeYouCome,signOff},monday:{…}}`; `PUT` (settings)
- `GET /settings/booking-reminders` → `{enabled,hoursBefore,subject,intro}`; `PUT` (settings)

### Bookings (permission `bookings`; refunds and prices need `payments`)

The calendar, blocks, manual bookings, reschedule, outcome, refunds, notes, rooms & services, customers, leads
and reminders are documented in [`BOOKINGS.md`](BOOKINGS.md#admin-api-apiadmin-session-cookie--csrf-see-admin_apimd-for-conventions).

- `GET /bookings?source=studio|monday&status=&from=YYYY-MM-DD&to=&q=&page&pageSize` → list of
  `BookingRow = {source,id,reference,status,date,startTime,endTime,hours,room,name,email,phone,total,currency,paidAt,createdAt}`
  — `total` / `payment.amountPaid` are in **cents**; `startTime`/`endTime` are `"HH:MM"` (studio local time); `date` is `YYYY-MM-DD`.
  `status` is one of `pending_payment | confirmed | completed | no_show | cancelled | expired | payment_review` (Monday `creating`/`pending` → `pending_payment`;
  a studio hold past its expiry shows as `expired`). Default order: newest date first; `sort=date` = oldest first.
  Monday rows: `reference` = `MM-<first 8 of id>`, `room` = "Monday Madness", `phone` = "".
- `GET /bookings/:source/:id` → BookingRow + `{notes,addons,payment:{provider,sessionId,amountPaid}, emailSentAt,
  roomId,kind,attendees,origin,staffNotes,refunds,refunded,refundable,reminderSentAt,outcomeAt,balanceDue}` (`addons`: add-on names)
- `POST /bookings/:source/:id/cancel` → BookingRow (frees the slot and expires an open Stripe checkout; it does not refund — use
  `POST /bookings/:source/:id/refund`). 400 if already cancelled/expired.
  (The Monday ledger's status check is widened at startup to allow `cancelled`.)
- `GET /form-submissions?q=&page` → list of `{id,form,page,data,createdAt}` (raw; the admin's **Leads** screen uses `GET /leads`)

### Users (admin)

- `GET /users` → `[{id,email,name,role,active,lastLoginAt,createdAt}]`
- `POST /users` `{email,name,role,password}`; `PATCH /users/:id` `{name,role,active}`;
  `POST /users/:id/sign-out` (ends sessions). An admin cannot demote/deactivate themselves or the last admin.

### Activity (admin)

- `GET /audit?page` → list `{id,createdAt,user:{name,email}|null,action,entity,entityId,summary}`

### System

- `POST /system/revalidate` (content) → `{ok:true}` (clears the website cache)

## Public read API — `/api/content` (no auth; used by the website's server)

Shapes match what `frontend/lib/cms.ts` needs; only published posts.

- `GET /api/content/pages?route=<r>` → Page (+ `styles,scripts,bodyClass,meta`) or 404
- `GET /api/content/pages` → `[{route,noindex,updatedAt}]`
- `GET /api/content/layout` → `{header,footer}`
- `GET /api/content/blog-settings`, `GET /api/content/booking-emails`
- `GET /api/content/categories` → `[{id,name,slug,seo}]`
- `GET /api/content/posts` → published cards (newest first)
- `GET /api/content/posts/:slug` → full published Post (incl. categories, faq, seo, legacyAssets)
- `GET /api/content/redirects` → `[{from,to,type}]`

## Implementation notes (backend, `backend/src/cms/`)

- Lists accept `pageSize` up to 100 (pages / redirects / audit up to 200). `sort` accepts `field` or `-field`
  (posts: `updatedAt|publishedAt|createdAt|title`; pages: `title|route|updatedAt`; redirects: `from|to|updatedAt`).
  Pages default to route order, redirects/posts to newest update first.
- `PATCH` bodies are partial; `seo` is merged one level deep. Validation errors → 400 `{error, fields}` with dotted
  keys (`"seo.title"`, `"faq.0.question"`). Unknown ids → 404 `{error}`. Missing/invalid session → 401; wrong role → 403;
  missing/wrong CSRF token or bad Origin → 403.
- Post `slug` (and category `slug`) are slugified server-side (`"Vocal Mixing!"` → `vocal-mixing`); a page `route`
  is trimmed of slashes and lower-cased. The home page's route can't be changed.
- `POST /posts/:id/revisions/:revId/restore` restores the whole saved state (incl. status/slug) and records a new revision.
  Pages have the same `GET /pages/:id/revisions` and `POST /pages/:id/revisions/:revId/restore`.
- Duplicated pages copy styles, scripts, body class and meta; new pages copy the home page's styles **and scripts**
  (the theme's scripts reveal the `.reveal` elements).
- Publishing needs `imageId` or `imageUrl`; changing `imageUrl` clears the WordPress `imageMeta` (srcset) of that post.
- `dashboard.recentActivity`: editors see only their own actions.
- Env: `SESSION_SECRET` (required in production, 32+ chars), `REVALIDATE_SECRET`, optional `REVALIDATE_URL`
  (default `{FRONTEND_URL}/cms-revalidate/`), optional `LOGIN_RATE_LIMIT` (sign-ins per IP per 15 min, default 20),
  `MEDIA_UPLOAD_DIR` (default `backend/media/uploads`), `CONTENT_DATABASE_SCHEMA` / `PAYLOAD_DATABASE_SCHEMA` (tests).
- Scripts (in `backend/`): `npm run create-admin -- you@example.com [--name "Name"]` (prints a one-time password),
  `npm run import:payload` (idempotent; also runs automatically at startup when `content.posts` is empty and schema
  `cms` exists). The old `Authorization: Bearer ADMIN_TOKEN` API under `/api/admin` still works (requests with a Bearer
  header go to it).

### Public API shapes (`/api/content`, consumed by `frontend/lib/cms.ts`)

- Media: `{id,filename,alt,mimeType,width,height,sizes:{thumbnail?,card?,large?:{filename,width,height}}}`
- `GET /pages?route=` → `{id,title,route,url,html,schema,styles,scripts,bodyClass,meta,seo:{title,description,image:Media|null,noindex},updatedAt}`
- `GET /categories` → `[{id,name,slug,seo:{title,description,image,noindex}}]`
- `GET /posts` → `[{id,slug,title,publishedAt,modifiedAt,updatedAt,categories:[{id,name,slug}],readTime,excerpt,image:Media|null,imageUrl,imageAlt,imageMeta}]`
  (`readTime`/`excerpt` filled in when not set)
- `GET /posts/:slug` → `{id,title,slug,publishedAt,modifiedAt,updatedAt,author,tags,readTime,excerpt,image,imageUrl,imageAlt,imageMeta,
  legacyAssets,html,faq,categories:[{id,name,slug,seo}],seo:{title,description,keyword,image,noindex}}`
- `GET /booking-emails` → same shape as the admin endpoint (defaults until saved)
