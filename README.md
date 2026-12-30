# PingWatch

[![CI](https://github.com/mohdarbabkhan/pingwatch/actions/workflows/ci.yml/badge.svg)](https://github.com/mohdarbabkhan/pingwatch/actions/workflows/ci.yml)

PingWatch is an uptime-monitoring app. Users add URLs to monitor, a background
worker checks them on schedule, results are stored in PostgreSQL, and a React
dashboard shows current status and recent history.

**Current status: authenticated, rate-limited local end-to-end loop with SSRF
protection, automated tests, and GitHub Actions CI.** A single admin signs in
to reach the dashboard. Adding a monitor saves it to PostgreSQL, the worker
validates and checks it using SSRF-safe networking, and the dashboard updates
without a page reload. Monitors can be paused, resumed, edited, and deleted.
API, failed-login, and monitor-creation rate limits protect the backend.

## What works today

- **React + Vite frontend** at `http://localhost:5173`:
  - Login screen for the single admin account; no public registration.
  - Dashboard is only loaded after the server confirms a valid session.
  - `Log out` deletes the server-side session and returns to the login screen.
  - Add-monitor form with inline validation messages.
  - Saved-monitor list ordered newest first.
  - Up/Down/Pending/Paused status badges.
  - Last check time, response time, HTTP status, and rolling 24-hour uptime.
  - Expandable history showing the latest 10 checks for each monitor.
  - Pause/Resume control that stops or restarts worker checks.
  - Inline Edit form for name, URL, and check interval.
  - Delete with an inline confirmation step; deleting also removes history.
  - Automatic refresh every 5 seconds while the page is open.
  - Loading, empty, and API error states with retry buttons.
- **Express API** at `http://localhost:3001`:
  - `GET /api/healthz` — public liveness check, returns `{ "status": "ok" }`.
  - `GET /api/readyz` — public readiness check against PostgreSQL.
  - `POST /api/auth/login` — verifies the admin password with Argon2id and
    starts a PostgreSQL-backed session.
  - `GET /api/auth/me` — returns the signed-in admin and CSRF token.
  - `POST /api/auth/logout` — deletes the current session.
  - All `/api/monitors` routes require a valid session; `POST`, `PATCH`, and
    `DELETE` also require the `X-CSRF-Token` header.
  - `GET /api/monitors` — lists monitors with latest check, 24-hour uptime, and
    24-hour check count.
  - `POST /api/monitors` — validates and inserts a monitor using parameterized
    SQL.
  - `PATCH /api/monitors/:id` — partially updates `name`, `url`,
    `checkIntervalSeconds`, or `isActive` (used for Pause/Resume).
  - `DELETE /api/monitors/:id` — deletes a monitor and its check history.
  - `GET /api/monitors/:id/checks` — returns recent check history, newest
    first.
- **Background worker** started separately with `npm run worker`:
  - Finds active monitors whose next check is due.
  - Validates each URL with SSRF protections before requesting it.
  - Resolves DNS, pins the connection to validated addresses, and revalidates
    every redirect (maximum 5 hops).
  - Treats HTTP `200`–`399` as `up`; treats HTTP `4xx`/`5xx`, blocked URLs,
    network errors, and timeouts as `down`.
  - Stores status, optional HTTP status code, response time, error message, and
    check time in PostgreSQL.
  - Repeats on a short polling interval while running.
- **PostgreSQL database** with migrations:
  - `monitors` stores the sites to check.
  - `check_results` stores every check result.
  - `admin_users` stores the single admin email and Argon2id password hash.
  - `admin_sessions` stores hashed session tokens, CSRF tokens, and expiry.
  - `schema_migrations` tracks applied migrations.
- **Security controls**:
  - Single-admin login with server-side sessions and `HttpOnly`,
    `SameSite=Lax` cookies.
  - CSRF token required for all state-changing monitor/logout requests.
  - SSRF protection blocks localhost, private networks, link-local/metadata
    addresses, disallowed ports, URL credentials, and unsafe redirects.
  - Layered in-memory rate limits for the general API, failed login attempts,
    and monitor creation, returning HTTP `429` with `RateLimit` headers and
    `Retry-After` when blocked.

The architecture is:

```text
Browser → http://localhost:5173 → Vite proxy → Express :3001 → PostgreSQL :5432
                                                              ↑
                              Worker (`npm run worker`) → check URLs
                                                              ↓
                                                       check_results
```

Not included yet: notifications, multi-user accounts, password reset email,
a shared rate-limit store for multiple API instances, Docker, AWS, CI/CD,
Terraform, or deployment.

> Authentication, SSRF protection, and single-instance rate limiting are in
> place, but HTTPS, production secrets management, backups, monitoring, and a
> shared rate-limit store for multi-instance scaling are still required before
> exposing this app to the public internet.

## Project structure

```text
PingWatch/
├── .github/
│   └── workflows/
│       └── ci.yml                      # GitHub Actions: server tests + client build
├── .gitignore                          # Files Git should not track
├── README.md                           # This guide
├── client/                             # React + Vite frontend
│   ├── index.html                      # HTML page that loads the React app
│   ├── package.json                    # Frontend scripts and dependencies
│   ├── vite.config.js                  # React plugin and /api proxy to Express
│   └── src/
│       ├── main.jsx                    # Mounts React in index.html
│       ├── App.jsx                     # Session check + login/dashboard switch
│       ├── LoginPage.jsx               # Admin login form
│       ├── Dashboard.jsx               # Dashboard, form, polling, list states
│       ├── MonitorCard.jsx             # Status card, stats, history, actions
│       └── index.css                   # Responsive login/dashboard styling
└── server/                             # Node.js + Express backend
    ├── .env.example                    # Template for local environment variables
    ├── package.json                    # Backend scripts and dependencies
    ├── migrations/
    │   ├── 001_create_monitors.sql     # Creates monitors
    │   ├── 002_create_check_results.sql # Creates check_results + index
    │   └── 003_create_admin_auth.sql   # Creates admin_users + admin_sessions
    ├── scripts/
    │   └── bootstrap.sql               # One-time local role/database setup
    ├── src/
    │   ├── auth.js                     # Sessions, cookies, auth/CSRF middleware
    │   ├── create-admin.js             # Creates/resets the single admin login
    │   ├── db.js                       # PostgreSQL connection pool
    │   ├── index.js                    # Express app, trust proxy, rate limiter mount
    │   ├── migrate.js                  # Applies unapplied SQL migrations
    │   ├── rate-limit.js               # API, login, and create-monitor limiters
    │   ├── url-safety.js               # SSRF checks + pinned HTTP(S) requests
    │   ├── worker.js                   # Background URL checker process
    │   └── routes/
    │       ├── auth.js                 # login, me, logout endpoints
    │       └── monitors.js             # Authenticated monitor CRUD + history
    └── test/
        ├── helpers.js                  # Test DB guard, API spawner, HTTP helpers
        ├── health.test.js              # /api/healthz and /api/readyz
        ├── auth.test.js                # Login, sessions, CSRF, logout
        ├── monitors.test.js            # CRUD, validation, stats, history, cascade
        ├── ssrf.test.js                # IP rules and safe/blocked redirects
        └── rate-limit.test.js          # API, login, and creation limits
```

Local secrets are ignored by Git:

- `server/.env` — connection settings, including the `pingwatch_app` password.
- `server/.local/postgres-admin.txt` — local PostgreSQL admin password created
  during installation. Keep this private and do not commit or share it.
- `server/.local/admin-credentials.txt` — the local PingWatch admin email and
  password generated during setup. Keep this private and do not commit it.

There is no monorepo tool: `client/` and `server/` are independent npm
projects, each with its own `package.json`.

## Prerequisites

- Node.js `20.19+` or `22.12+` (tested with Node.js 24.14.0)
- npm (tested with npm 11.12.0)
- PostgreSQL 18 installed locally under `C:\Program Files\PostgreSQL\18`, with
  the Windows service `postgresql-x64-18` listening on port `5432`.

Check Node.js, npm, and PostgreSQL:

```powershell
node --version
npm --version
Get-Service postgresql-x64-18
```

If the PostgreSQL service is stopped, start it from an administrator
PowerShell:

```powershell
Start-Service postgresql-x64-18
```

## First-time database setup

These steps are already completed on this machine. They are listed so the
project can be recreated from a fresh checkout or after reinstalling
PostgreSQL.

### 1. Install backend dependencies

```powershell
cd D:\PingWatch\server
npm install
```

### 2. Create the app role and database

Run this once from `D:\PingWatch\server`. It connects as the PostgreSQL
administrator (`postgres`) and runs `scripts/bootstrap.sql`, which creates the
`pingwatch_app` login role and the `pingwatch` database owned by that role.

```powershell
cd D:\PingWatch\server
$env:APP_PASSWORD = 'choose-a-local-password'
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U postgres -h localhost -f scripts/bootstrap.sql
Remove-Item Env:APP_PASSWORD
```

`psql` prompts for the `postgres` administrator password. On this machine,
that password is stored in `server\.local\postgres-admin.txt`.

The `APP_PASSWORD` environment variable is passed into `bootstrap.sql`; the
password is not written in the SQL file. Pick your own local password.

Skip this step on later runs: the role and database already exist.

### 3. Create the backend `.env` file

```powershell
cd D:\PingWatch\server
Copy-Item .env.example .env
```

Open `server/.env` and replace `replace-with-your-password` with the password
you used for `APP_PASSWORD`. The required settings are:

```dotenv
PORT=3001
DATABASE_URL=postgresql://pingwatch_app:your-password@localhost:5432/pingwatch
```

The template also lists optional worker settings:

```dotenv
WORKER_POLL_SECONDS=2
WORKER_REQUEST_TIMEOUT_MS=10000
```

`WORKER_POLL_SECONDS` controls how often the worker looks for due monitors.
`WORKER_REQUEST_TIMEOUT_MS` controls how long one URL request may take before
it is recorded as a timeout. If omitted, the defaults shown above are used.

`server/.env` is ignored by Git. `server/.env.example` is the safe template.
For local HTTP development keep `COOKIE_SECURE=false`. On a production HTTPS
deployment set `COOKIE_SECURE=true` so the session cookie is only sent over
HTTPS. `SESSION_TTL_DAYS` defaults to `7`.

### 4. Run migrations

```powershell
cd D:\PingWatch\server
npm run migrate
```

On a new database the first run creates `schema_migrations`, applies all three
migrations, and prints:

```text
Applied: 001_create_monitors.sql
Applied: 002_create_check_results.sql
Applied: 003_create_admin_auth.sql
Done. Applied 3 migration(s).
```

On an existing database, only new migrations are applied. Running
`npm run migrate` again is safe: applied migrations are skipped.

### 5. Create the single admin account

Run this from `D:\PingWatch\server`. The password must be at least 12
characters; it is hashed with Argon2id and never stored in plaintext in the
database. Re-running the command resets the admin credentials and clears all
existing sessions.

```powershell
cd D:\PingWatch\server
$env:ADMIN_EMAIL = 'admin@example.com'
$env:ADMIN_PASSWORD = 'use-a-long-random-password-here'
npm run create-admin
Remove-Item Env:ADMIN_EMAIL
Remove-Item Env:ADMIN_PASSWORD
```

There is no public signup endpoint. This command is the only way to create or
reset the admin login.

On this machine the admin account is already created as
`admin@pingwatch.local`; its password is stored in
`server/.local/admin-credentials.txt`.

## Run locally

You need **three terminals**: backend, worker, and frontend.

### Terminal 1 — start the backend

```powershell
cd D:\PingWatch\server
npm run dev
```

`npm run dev` reads `server/.env`, starts Express with Node's built-in watcher,
and restarts when backend files change. Wait for:

```text
PingWatch API listening on http://localhost:3001
```

### Terminal 2 — start the worker

```powershell
cd D:\PingWatch\server
npm run worker
```

The worker loads the same `server/.env`, checks due monitors, and logs each
result:

```text
PingWatch worker started. Polling every 2s, request timeout 10000 ms.
[UP] Example (https://example.com) in 142 ms
```

Leave it running. Press `Ctrl+C` to stop it gracefully. The worker is a plain
Node process, separate from the API process, so you can restart the API without
interrupting checks.

### Terminal 3 — start the frontend

```powershell
cd D:\PingWatch\client
npm run dev
```

Open the URL Vite prints, normally:

```text
http://localhost:5173
```

You should see the PingWatch **login screen**. Sign in with the admin email and
password created in step 5 (on this machine, from
`server/.local/admin-credentials.txt`). After signing in, you see
**"API is healthy"**, the **Add a site** form, and the **Monitors** watch list
with live status.

`npm install` only needs to be run again when dependencies in that folder
change.

## Authentication and sessions

PingWatch has exactly one admin account. It uses server-side sessions stored in
`admin_sessions`, not self-contained JWT tokens.

1. `POST /api/auth/login` checks the email and Argon2id password hash.
2. On success, the server creates a random session token and CSRF token.
3. Only a SHA-256 hash of the session token is stored in PostgreSQL.
4. The raw session token is sent to the browser in a `pingwatch_session`
   cookie with `HttpOnly`, `SameSite=Lax`, `Path=/`, and (in production)
   `Secure`.
5. JavaScript cannot read the `HttpOnly` cookie. The React app receives the
   CSRF token in the login response and sends it as `X-CSRF-Token` on every
   `POST`, `PATCH`, and `DELETE`.
6. `GET /api/monitors` and history only need the session cookie. State-changing
   requests need both the cookie and the matching CSRF header; otherwise the
   API returns `403`.
7. `POST /api/auth/logout` deletes the session row and clears the cookie, so an
   old cookie cannot be reused.

`GET /api/healthz` and `GET /api/readyz` stay public for load balancers and
monitoring systems. Every `/api/monitors` route and `/api/auth/me` require a
valid session.

## URL safety (SSRF protection)

SSRF means tricking the server into making requests to places it should not
reach. Because the worker fetches user-supplied URLs, PingWatch validates every
URL in the API and again in the worker:

- Only `http://` and `https://` are allowed.
- Only ports `80` and `443` are allowed by default.
- URLs containing a username or password are rejected.
- `localhost`, `*.localhost`, `*.local`, `*.internal`, and single-label
  hostnames are rejected.
- Private, loopback, link-local, multicast, documentation, and reserved IPv4
  and IPv6 ranges are rejected, including `127.0.0.0/8`, `10.0.0.0/8`,
  `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`,
  and `fe80::/10`.
- Hostnames are resolved with DNS, all resolved addresses are checked, and the
  actual connection is pinned to those validated addresses.
- Redirects are handled manually: every redirect target is validated again,
  and more than 5 redirects is treated as a failure. A public URL redirecting
  to `169.254.169.254` or a private IP is blocked.

So `http://localhost:3000`, `http://169.254.169.254/latest/meta-data/`, and
`http://example.com:22` are rejected by the API with an explanation.

The environment variable `SSRF_TEST_ALLOWLIST=127.0.0.1:4100` exists only so the
automated test suite can run a local target site. Leave it unset in normal use
and never set it in production. `ALLOWED_URL_PORTS` can also be overridden, but
the default `80,443` is strongly recommended.

On EC2, also require IMDSv2 and use a least-privilege instance role. Application
checks and AWS network restrictions should both be used.

## Rate limiting

Rate limits are implemented in `server/src/rate-limit.js` with
`express-rate-limit`. Limits are tracked per client IP address.

| Limiter | Default | Applies to | Notes |
|---|---|---|---|
| General API | `1000` requests / `15` minutes | `/api/auth/*` and `/api/monitors/*` | `/api/healthz` and `/api/readyz` are public and exempt |
| Login | `10` failed attempts / `15` minutes | `POST /api/auth/login` | Successful logins are skipped; failures include bad credentials and malformed login bodies |
| Monitor creation | `30` requests / `60` minutes | `POST /api/monitors` | Invalid and missing-CSRF attempts also count while authenticated |

When a limit is exceeded the API returns HTTP `429` with JSON such as:

```json
{ "error": "Too many requests. Please try again later." }
```

Responses include standardized `RateLimit` / `RateLimit-Policy` headers, and
blocked responses include `Retry-After`.

Defaults can be changed in `server/.env`:

```dotenv
TRUST_PROXY_HOPS=0
RATE_LIMIT_API_MAX=1000
RATE_LIMIT_API_WINDOW_MINUTES=15
RATE_LIMIT_LOGIN_MAX=10
RATE_LIMIT_LOGIN_WINDOW_MINUTES=15
RATE_LIMIT_CREATE_MAX=30
RATE_LIMIT_CREATE_WINDOW_MINUTES=60
```

Important production notes:

- The default memory store is per API process and resets when the API restarts.
  That is fine for one local or single-EC2 API process. Multiple API instances
  need a shared store such as Redis.
- Behind one Nginx or ALB reverse proxy, set `TRUST_PROXY_HOPS=1` so Express
  and the limiter see the real client IP. Leave it at `0` for direct local
  connections. Do not set it higher than the number of trusted proxies.
- Rate limiting reduces brute-force and abuse risk but is not a substitute for
  a strong admin password, HTTPS, and a sensible minimum check interval.

## Using the dashboard

1. Enter a display name, a URL starting with `http://` or `https://`, and a
   check interval in seconds. The default interval is `60`.
2. Select **Add monitor**. The new site appears at the top of the list with a
   **Pending** badge.
3. The worker picks it up on its next poll and records the first result. The
   page refreshes every 5 seconds, so the badge changes to **Up** or **Down**
   without reloading.
4. Each card shows:
   - **Last check** — relative time such as `just now` or `12s ago`.
   - **Response** — request duration and HTTP status code when available.
   - **24h uptime** — percentage of successful checks in the rolling last 24
     hours, plus the number of checks used. It shows `—` until at least one
     check exists.
   - A **Last error** banner when the latest check failed.
5. Select **View history** to load the latest 10 checks with status, HTTP
   status or error, response time, and timestamp. The history refreshes when a
   new check arrives while the panel is open. Select **Hide history** to close
   it.
6. Select **Pause** to stop the worker from checking that monitor. The badge
   changes to **Paused**, the monitor and its history are kept, and the action
   becomes **Resume**. Resuming makes the monitor eligible for checking again
   on the worker's next poll.
7. Select **Edit** to open an inline form prefilled with the monitor's name,
   URL, and interval. **Save changes** sends the update; validation errors
   appear under the fields. After saving, the worker uses the new URL and
   interval on its next due check.
8. Select **Delete** to show an inline confirmation. **Cancel** keeps the
   monitor. **Delete permanently** removes the monitor and all of its check
   history, then removes the card from the list.

The worker polls every 2 seconds by default. A monitor's interval is evaluated
against its last check time, so checks happen at the first poll after the
interval is due rather than with millisecond precision.

## Check the endpoints

With the backend running:

- Frontend: <http://localhost:5173>
- Liveness (public): <http://localhost:3001/api/healthz>
- Readiness (public): <http://localhost:3001/api/readyz>
- Monitor list (requires login): <http://localhost:3001/api/monitors>
- The same routes through Vite: `http://localhost:5173/api/...`

Only health and readiness are public. `/api/monitors`, `/api/monitors/:id/checks`,
and `/api/auth/me` return `401` without a valid session.

Inspect status codes and JSON from PowerShell:

```powershell
curl.exe -i http://localhost:3001/api/healthz
curl.exe -i http://localhost:3001/api/readyz
curl.exe -i http://localhost:5173/api/readyz
```

Expected healthy responses:

```json
{ "status": "ok" }
```

```json
{ "status": "ready", "database": "connected" }
```

If PostgreSQL is unavailable, `/api/healthz` still returns 200 while
`/api/readyz` returns 503:

```json
{ "status": "unavailable", "database": "disconnected" }
```

This is the difference between **liveness** (the process is running) and
**readiness** (the process can serve requests that need its dependencies).

## Monitor API

These endpoints read and write PostgreSQL through the same `pingwatch_app`
connection. They work directly on port `3001` or through the Vite proxy on port
`5173`, and all require a logged-in admin session. `GET` requests need the
session cookie; `POST`, `PATCH`, and `DELETE` also need `X-CSRF-Token`.

To test from PowerShell, log in once with a web session. The cookie is stored
in `$session`, and the CSRF token is stored in `$headers`:

```powershell
$login = Invoke-RestMethod -Method Post `
  -Uri http://localhost:3001/api/auth/login `
  -ContentType "application/json" `
  -Body (@{ email = "admin@pingwatch.local"; password = "your-admin-password" } | ConvertTo-Json) `
  -SessionVariable session

$headers = @{ "X-CSRF-Token" = $login.csrfToken }
```

`$login.admin.email` confirms the signed-in admin. The examples below assume
`$session` and `$headers` exist.

### List monitors

`GET /api/monitors` returns HTTP 200 with monitors ordered newest first:

```json
{
  "monitors": [
    {
      "id": 1,
      "name": "Example",
      "url": "https://example.com",
      "checkIntervalSeconds": 60,
      "isActive": true,
      "createdAt": "2026-12-28T08:00:00.000Z",
      "latestCheck": {
        "id": 12,
        "status": "up",
        "httpStatus": 200,
        "responseTimeMs": 142,
        "errorMessage": null,
        "checkedAt": "2026-12-28T08:05:00.000Z"
      },
      "uptime24h": 100,
      "checksLast24h": 5
    }
  ]
}
```

- `latestCheck` is `null` before the first check.
- `uptime24h` is `null` when there are no checks in the last 24 hours.
- `checksLast24h` is the number of checks used for the uptime calculation.

From PowerShell:

```powershell
Invoke-RestMethod -Uri http://localhost:3001/api/monitors -WebSession $session
```

### Create a monitor

`POST /api/monitors` accepts a JSON body:

```powershell
$body = @{
  name = "Example"
  url = "https://example.com"
  checkIntervalSeconds = 60
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri http://localhost:3001/api/monitors `
  -ContentType "application/json" `
  -Headers $headers `
  -WebSession $session `
  -Body $body
```

Fields:

- `name` — required string; surrounding spaces are trimmed; 1 to 100
  characters.
- `url` — required string; surrounding spaces are trimmed; at most 2048
  characters; must be a valid public `http://` or `https://` address on an
  allowed port (80 or 443 by default). Localhost, private/reserved addresses,
  URL credentials, and unsafe redirects are rejected by the URL safety rules.
- `checkIntervalSeconds` — optional whole number from `1` to `2147483647`;
  defaults to `60` when omitted.

A missing or wrong `X-CSRF-Token` returns HTTP 403 with
`{ "error": "Invalid CSRF token." }`. A missing or expired session returns
HTTP 401 with `{ "error": "Authentication required." }`.

A successful create returns HTTP 201 with
`{ "monitor": { ... } }`. Invalid input returns HTTP 400 with
`{ "errors": { ... } }`. Malformed JSON returns HTTP 400 with
`{ "error": "Request body must be valid JSON." }`.

The insert uses `$1`, `$2`, and `$3` placeholders, so input is never
concatenated into SQL.

### Edit, pause, or resume a monitor

`PATCH /api/monitors/:id` updates only the fields you send. At least one of
these fields is required:

- `name` — same rules as create: trimmed, required, 1 to 100 characters.
- `url` — same rules as create, including the SSRF restrictions for public
  addresses and allowed ports.
- `checkIntervalSeconds` — whole number from `1` to `2147483647`.
- `isActive` — boolean (`true` or `false`).

Examples from PowerShell:

```powershell
$edit = @{
  name = "Updated name"
  url = "https://example.com/health"
  checkIntervalSeconds = 30
} | ConvertTo-Json

Invoke-RestMethod -Method Patch `
  -Uri http://localhost:3001/api/monitors/1 `
  -ContentType "application/json" `
  -Headers $headers `
  -WebSession $session `
  -Body $edit

Invoke-RestMethod -Method Patch `
  -Uri http://localhost:3001/api/monitors/1 `
  -ContentType "application/json" `
  -Headers $headers `
  -WebSession $session `
  -Body (@{ isActive = $false } | ConvertTo-Json)
```

A successful update returns HTTP 200 with `{ "monitor": { ... } }` containing
the full monitor plus its latest check and uptime stats. Pausing sets
`isActive` to `false`; the worker's due query only selects
`WHERE is_active = TRUE`, so paused monitors are skipped. Resuming sets it back
to `true`.

Invalid input returns HTTP 400 with `{ "errors": { ... } }` or
`{ "errors": { "body": "..." } }`. An unknown id returns HTTP 404.

The column names in the SQL `SET` clause come from a fixed allow-list, and all
values are sent as parameters.

### Delete a monitor

`DELETE /api/monitors/:id` removes the monitor and returns HTTP 204 with an
empty body. Its check results are removed automatically by the
`ON DELETE CASCADE` foreign key. Deleting an unknown id returns HTTP 404.

```powershell
Invoke-RestMethod -Method Delete `
  -Uri http://localhost:3001/api/monitors/1 `
  -Headers $headers `
  -WebSession $session
```

### Check history

`GET /api/monitors/:id/checks` returns recent checks, newest first.

- `limit` is optional: whole number from `1` to `100`; default `20`.
- Unknown monitor id returns HTTP 404.
- Invalid id or limit returns HTTP 400.

```powershell
Invoke-RestMethod `
  -Uri "http://localhost:3001/api/monitors/1/checks?limit=5" `
  -WebSession $session
```

Response:

```json
{
  "monitorId": 1,
  "checks": [
    {
      "id": 12,
      "status": "up",
      "httpStatus": 200,
      "responseTimeMs": 142,
      "errorMessage": null,
      "checkedAt": "2026-12-28T08:05:00.000Z"
    }
  ]
}
```

## How the worker decides and records results

On each poll, the worker selects active (`is_active = TRUE`) monitors where:

- there has never been a check, or
- the latest `checked_at` plus `check_interval_seconds` is due.

Paused monitors are skipped until they are resumed.

For each due monitor it validates the URL, resolves and pins DNS, sends a
`GET` request, revalidates every redirect target, and waits up to
`WORKER_REQUEST_TIMEOUT_MS` (default 10 seconds) in total.

| Result | Status | Stored details |
|---|---|---|
| HTTP `200`–`399` | `up` | HTTP status, response time |
| HTTP `400`–`599` | `down` | HTTP status, response time, `HTTP <code>` error |
| Unsafe URL or redirect | `down` | Response time and SSRF rejection message |
| Connection/DNS error | `down` | Response time and error message such as `ECONNREFUSED` |
| Timeout | `down` | Response time and timeout message |

Each result is inserted into `check_results` with a parameterized query. The
insert only targets a monitor that still exists, so deleting a monitor while
its check is in flight does not cause an error. If one cycle fails, the worker
logs `Worker cycle failed` and tries again on the next poll instead of exiting.

To override worker settings for one session, add them to `server/.env`, for
example:

```dotenv
WORKER_POLL_SECONDS=2
WORKER_REQUEST_TIMEOUT_MS=5000
```

## The database schema

`monitors`:

| Column | Type | Rules |
|---|---|---|
| `id` | `BIGINT` | Identity primary key |
| `name` | `TEXT` | Required display name |
| `url` | `TEXT` | Required URL to monitor |
| `check_interval_seconds` | `INTEGER` | Defaults to `60`; must be greater than `0` |
| `is_active` | `BOOLEAN` | Defaults to `TRUE` |
| `created_at` | `TIMESTAMPTZ` | Defaults to the current time |

`check_results`:

| Column | Type | Rules |
|---|---|---|
| `id` | `BIGINT` | Identity primary key |
| `monitor_id` | `BIGINT` | Required; references `monitors(id)` with `ON DELETE CASCADE` |
| `status` | `TEXT` | Required; `up` or `down` |
| `http_status` | `INTEGER` | Optional; between `100` and `599` when present |
| `response_time_ms` | `INTEGER` | Optional; zero or greater when present |
| `error_message` | `TEXT` | Optional failure reason |
| `checked_at` | `TIMESTAMPTZ` | Defaults to the current time |

An index on `(monitor_id, checked_at DESC, id DESC)` supports latest-check and
history queries. Deleting a row from `monitors` automatically deletes its
matching `check_results` rows because of `ON DELETE CASCADE`.

`admin_users`:

| Column | Type | Rules |
|---|---|---|
| `id` | `SMALLINT` | Primary key fixed to `1` by a `CHECK` constraint (single admin) |
| `email` | `TEXT` | Required and unique; stored lowercase |
| `password_hash` | `TEXT` | Required Argon2id password hash |
| `created_at` | `TIMESTAMPTZ` | Defaults to the current time |

`admin_sessions`:

| Column | Type | Rules |
|---|---|---|
| `token_hash` | `TEXT` | Primary key; SHA-256 hash of the random session cookie value |
| `admin_id` | `SMALLINT` | References `admin_users(id)` with `ON DELETE CASCADE` |
| `csrf_token` | `TEXT` | CSRF token returned to the authenticated client |
| `expires_at` | `TIMESTAMPTZ` | Required session expiry time |
| `created_at` | `TIMESTAMPTZ` | Defaults to the current time |

An index on `admin_sessions(expires_at)` helps clean up and check expired
sessions.

To inspect the schema as the app user, enter the `pingwatch_app` password from
`server/.env` when prompted:

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U pingwatch_app -h localhost -d pingwatch -c '\d monitors'
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U pingwatch_app -h localhost -d pingwatch -c '\d check_results'
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U pingwatch_app -h localhost -d pingwatch -c '\d admin_users'
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U pingwatch_app -h localhost -d pingwatch -c '\d admin_sessions'
```

## How migrations work

- Migration files live in `server/migrations/` and are named with a number and
  description, such as `002_create_check_results.sql`.
- `npm run migrate` runs them in filename order.
- Each migration and its `schema_migrations` record are committed together in
  one transaction. If the SQL fails, that migration is rolled back.
- `schema_migrations` stores the filename and time each migration was applied.
- To change the schema later, add a new migration such as
  `004_add_something.sql` and run `npm run migrate` again. Do not edit a
  migration that has already been applied.

## Stop the servers

Press `Ctrl+C` in each terminal:

- API: stops Express.
- Worker: finishes shutdown and prints `Stopping PingWatch worker...`.
- Frontend: stops Vite.

PostgreSQL runs as a Windows service and keeps running in the background.

The next time you work on the project, make sure PostgreSQL is running, run
`npm run migrate` if migrations changed, then start the API, worker, and
frontend.

## Troubleshooting

- **Login always says `Invalid email or password.`:** confirm the admin account
  exists by running `npm run create-admin` with `ADMIN_EMAIL` and
  `ADMIN_PASSWORD`, or read the local credentials from
  `server/.local/admin-credentials.txt`. Emails are case-insensitive.
- **API requests return 401:** the session is missing or expired. Sign in
  again or call `/api/auth/login` to get a fresh cookie.
- **Monitor writes return 403:** the `X-CSRF-Token` header is missing or does
  not match the current session. The React app handles this automatically; a
  custom script must send the `csrfToken` returned by login or `/api/auth/me`.
- **A URL is rejected as private, localhost, or a disallowed port:** this is
  the SSRF protection working. Use a public URL on port 80 or 443. Do not set
  `SSRF_TEST_ALLOWLIST` outside automated tests.
- **A worker log says `URL host could not be resolved`:** the domain did not
  resolve through DNS when the check ran.
- **API returns 429 `Too many requests` / `Too many login attempts`:** a rate
  limit was reached. Wait for `Retry-After` seconds or the time window to reset,
  check the `RateLimit` headers, and remember counters reset when the API
  restarts. For local manual testing adjust the `RATE_LIMIT_*` values in
  `server/.env`. Behind Nginx/ALB set `TRUST_PROXY_HOPS=1` so clients are not
  all counted as the proxy's IP.
- **Worker says `relation "check_results" does not exist`:** run
  `npm run migrate` in `server/`.
- **Monitors stay Pending or show no checks:** make sure Terminal 2 is running
  `npm run worker` and check its log. A monitor added with a 60-second interval
  gets its first check immediately, then waits for its interval before the
  next one.
- **`/api/readyz` returns 503:** check that the PostgreSQL service is running
  and that the username and password in `server/.env` are correct. Check the
  backend terminal for the logged readiness error.
- **`npm run dev` or `npm run worker` says `.env` is missing:** copy
  `server/.env.example` to `server/.env` and fill in the password.
- **The page says "API is unavailable":** make sure the backend terminal is
  running and that <http://localhost:3001/api/healthz> opens. The dashboard
  retries automatically every 5 seconds.
- **Port 3001 is already in use:** stop the other process or change `PORT` in
  `server/.env` and update the proxy target in `client/vite.config.js`.
- **Vite uses a port other than 5173:** open the exact URL printed by
  `npm run dev`. The proxy still works because it is configured inside Vite.
- **A URL check times out:** increase `WORKER_REQUEST_TIMEOUT_MS` in
  `server/.env` if the site is legitimately slow, then restart the worker.

## Automated tests and CI

Backend tests live in `server/test/` and use Node's built-in `node:test`
runner. No extra test framework is required. `npm test` runs 22 tests across
five files:

- `health.test.js` — public health and database readiness.
- `auth.test.js` — protected routes, login validation, cookie flags, CSRF,
  session logout, and malformed JSON.
- `monitors.test.js` — create/list defaults, SSRF input rejection, latest-check
  stats, paginated history, edit/pause/resume, and delete cascade.
- `ssrf.test.js` — IPv4/IPv6 private ranges, unsafe URL syntax, real local HTTP
  requests, safe redirects, blocked private redirects, redirect loops, and
  timeouts.
- `rate-limit.test.js` — general API `429`, login failures, successful-login
  skip behavior, monitor-creation limit, and exempt health endpoints.

How the test harness stays safe:

- It requires `TEST_DATABASE_URL` and **refuses any database whose name does
  not contain `test`**. It can never reset the real `pingwatch` database.
- Each test file runs migrations, truncates only the test database tables,
  creates a test-only admin, and spawns the API on a random free port.
- Worker behavior is tested directly through `url-safety.js` with a temporary
  local HTTP target site; the API tests seed `check_results` directly when
  testing stats and history.
- Rate-limit tests use `X-Forwarded-For` and lower test-only limits so they can
  verify `429` responses quickly.

To run the tests locally, create a dedicated test database once. Enter your
PostgreSQL admin password when prompted:

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U postgres -h localhost -d postgres -c "CREATE DATABASE pingwatch_test OWNER pingwatch_app;"
```

Then set `TEST_DATABASE_URL` to the `pingwatch_app` connection for that test
database and run `npm test`:

```powershell
cd D:\PingWatch\server
$env:TEST_DATABASE_URL = 'postgresql://pingwatch_app:your-password@localhost:5432/pingwatch_test'
npm test
Remove-Item Env:TEST_DATABASE_URL
```

The test database can be dropped afterward with:

```powershell
& 'C:\Program Files\PostgreSQL\18\bin\psql.exe' -U postgres -h localhost -d postgres -c "DROP DATABASE pingwatch_test WITH (FORCE);"
```

## GitHub Actions CI

`.github/workflows/ci.yml` runs on every push and pull request to `main`:

1. **Server tests job**
   - Starts a temporary `postgres:18` service container with database
     `pingwatch_test`.
   - Uses Node.js 24 and caches npm downloads.
   - Runs `npm ci` in `server/` for an exact lockfile install.
   - Runs `npm test` with `TEST_DATABASE_URL` pointing at the temporary
     database.
2. **Client build job**
   - Uses Node.js 24.
   - Runs `npm ci` in `client/`.
   - Runs `npm run build` to prove the React app compiles for production.

The jobs run on GitHub-hosted runners, need no repository secrets, and use a
fresh PostgreSQL container on every run. Once CI is green, enable branch
protection for `main` and require the `Server tests` and `Client build` checks
before merging pull requests.

## Useful frontend check

To verify that the frontend compiles for production:

```powershell
cd D:\PingWatch\client
npm run build
```

This writes the compiled files to `client/dist/`, which is ignored by Git.

## Next DevOps steps

The local authenticated, rate-limited, tested, CI-backed application loop is
complete. Natural next steps are:

1. Enable branch protection for `main` and require the CI checks on pull
   requests.
2. Package PostgreSQL, the API, the worker, and the frontend with Docker
   Compose.
3. Deploy to AWS EC2 with Nginx, HTTPS, `COOKIE_SECURE=true`,
   `TRUST_PROXY_HOPS=1`, RDS backups, IMDSv2, least-privilege IAM, and
   CloudWatch monitoring.
4. If running multiple API instances, replace the in-memory rate-limit store
   with Redis and add per-account quotas and a higher production minimum check
   interval.
