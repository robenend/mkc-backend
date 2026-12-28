# MKC backend

API for the Meserete Kristos Church website and management system. NestJS 11, TypeScript, PostgreSQL through Prisma, REST at `/api/v1`. The website is in [mkc-front](https://github.com/robenend/mkc-front).

## Run it with Docker

```bash
cp .env.example .env        # set JWT_SECRET, DATA_ENCRYPTION_KEY and SEED_ADMIN_PASSWORD
docker compose up -d --build
docker compose exec api node prisma/seed.mts     # first time: creates the administrator
```

This starts PostgreSQL and the API on http://localhost:3000/api/v1. Migrations run at every start. The database and uploaded files are kept in Docker volumes (`db-data`, `uploads`): back up both.

## Run it for development

Needs Node.js 22.18 or newer.

```bash
npm ci
cp .env.example .env        # set the values above
docker compose up -d db          # or point DATABASE_URL at any PostgreSQL 15+
npm run prisma:generate
npx prisma migrate deploy
npm run build && npm run data:encrypt            # only when upgrading a database from before encryption
npm run prisma:seed
npm run start:dev
```

`npm run prisma:seed:demo` adds sample content (`-- --remove` deletes it). Without `S3_BUCKET` or `MINIO_BUCKET`, uploads go to `uploads/`; production needs S3-compatible object storage with public reading, or `STORAGE_DRIVER=disk` on a server with a permanent disk (the Docker setup does this).

## Deploy

**CI:** every push and pull request runs the type check and tests, then builds the Docker image and starts the whole stack, signs in and uploads a file ([ci.yml](.github/workflows/ci.yml)).

**Render:** *New > Blueprint*, choose this repository ([render.yaml](render.yaml)) and fill in the values it asks for. Render then deploys each push to `main` after the checks pass. On the free plan the service sleeps when idle, which also pauses class reminders and Telegram.

**Any host with Docker:** `docker compose up -d --build`, or build the [Dockerfile](Dockerfile) alone and supply your own database and storage. Put it behind HTTPS and set `PUBLIC_API_URL` to its public address, because links to uploaded files use it.

**Vercel is not suitable for this API.** It needs a process that keeps running, for class reminders, Telegram and its caches.

Before going live:

- Back up `DATA_ENCRYPTION_KEY` away from the database. Nothing encrypted can be recovered without it, and it must never change once data is saved. A new deployment using an existing database needs that database's key.
- Give each running copy its own Telegram bot; two copies polling with one token block each other.
- `CORS_ORIGINS` and `PUBLIC_SITE_URL` are the website's address, `PUBLIC_API_URL` is this API's. The sign-in cookie only works when both are under one domain (`www.example.org` and `api.example.org`) or the website forwards `/api` here, as mkc-front does on Vercel.
- `TRUST_PROXY` is the number of proxies in front of the API. If it is too low, visitors share one rate limit.
- Set up database backups and restore one once.

## Roles and permissions

The single source of truth is [src/auth/permissions.ts](src/auth/permissions.ts), enforced by the API on every request. The website only uses a copy to hide controls.

| Role | Access |
|---|---|
| Super administrator | Everything |
| National administrator | All content and branches, settings, users (except super administrators), reports, audit |
| Branch administrator | Only assigned branches: branch details, staff, sermons, events, news, campaigns (incl. publishing), branch requests, donations (read) |
| Pastor | Assigned branches: draft sermons, events, staff and news for review; pastoral requests |
| Content editor | Church-wide news, sermons, ministries, media; events as drafts |
| Accountant | Campaigns (read), donations (record, update, export) |
| Viewer | Read-only content and reports |

Branch-scoped users cannot create church-wide content, cannot move content to another branch, and cannot enable/disable branches or change a branch's web address.

## Security and privacy

- Sessions: signed JWT in an HTTP-only, `SameSite=Lax` cookie (`Secure` in production). Changing a password, role, branches or disabling an account revokes existing sessions.
- CSRF: state-changing requests must send `X-Requested-With: church-web`; CORS allows only `CORS_ORIGINS`.
- Passwords: bcrypt, minimum 12 characters; accounts lock for 15 minutes after 5 failed attempts. All sign-in attempts are logged.
- Rate limits on login, forms, checkout and search; honeypot + timing check on public forms.
- **Encrypted at rest** (AES-256-GCM, `DATA_ENCRYPTION_KEY`): prayer requests, contact messages and follow-up notes; names, contact details, birth dates and notes in the people register; gift amounts, donor details and notes; applications and their documents; names and contacts on requests; staff accounts (name, email) and sign-in records; leadership & staff profiles, speakers and media library records (names, contacts, bios, photo links, file names and descriptions); audit log details and notification text. The API encrypts on write and decrypts on read ([field-encryption.ts](src/common/field-encryption.ts)), so staff with permission see normal values.
- Not encrypted, because the database looks records up by them or the site shows them: Telegram chat ids, web addresses (slugs) of staff and speakers, gift references, dates, statuses, stages and campaign goals.
- Staff sign-in finds the account by a keyed hash of the email (`User.emailHash`). Media **files** are not encrypted: they are served to website visitors.
- Restricted requests are visible only to central administrators and the assigned person. Opening a request is audited.
- All content changes are recorded with before/after values in the audit log.
- Uploads: allow-listed types only (no SVG/HTML), checked against the file's actual bytes; files still in use cannot be deleted.
- Stored URLs must be `http(s)` or site-relative; content is rendered as text, never as HTML. Map embeds are built from coordinates; video embeds only from YouTube/Vimeo IDs.
- Donations: online payments are always re-verified with the provider's API (amount and currency checked) before being marked complete; webhook signatures are verified; completion is idempotent.

## Payments

Set `PAYMENT_PROVIDER` in `.env`:

- `manual` (default) — gifts are recorded as pledges and the donor sees the campaign's bank instructions. Staff mark them received in **Donations**.
- `chapa` — online payment through [Chapa](https://developer.chapa.co). Set `CHAPA_SECRET_KEY` and `CHAPA_WEBHOOK_SECRET`, and configure the webhook URL `https://<api-domain>/api/v1/public/giving/webhook/chapa` in the Chapa dashboard. **Test in Chapa's test mode before going live**, and confirm the request/response fields against Chapa's current documentation.

Other providers can be added by implementing `PaymentProvider` in [payment-providers.ts](src/giving/payment-providers.ts).

## Testing

```bash
npm run typecheck
npm test
```
