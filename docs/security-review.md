# Gymdex security review

Reviewed the `chore/tests-security-review` tree against the code as it stands. Gymdex is a single-user strength log. The intended access control is "this process is only reachable by me": the server defaults to `127.0.0.1`, the live phone uses Tailscale, and there is no login. Findings below treat that as the design, and still record what happens if the HTTP port is reachable by anyone else. Nothing here was changed in the application.

Severity: **High** if an untrusted client can open the port; **Medium** if the only extra step is a mis-bound host or an open Tailscale ACL; **Low** for defense-in-depth on an already private port.

## High

### Unauthenticated API; no authorization

There is no session, cookie, password, token, or per-route ACL. `GET /api/bootstrap`, history, progress, CSV export, and every mutating route (`POST /api/workouts`, set edits, Manage, routines, push subscribe) succeed for whoever can send HTTP to the port.

The handler never reads `Authorization` or `Cookie`. Tests in `tests/test_http_safety.py` record that.

This is consistent with AGENTS.md and the Raspberry Pi unit (`--host 127.0.0.1`). It is still a full read/write of the workout database, plus CSV export, if that bind or the Tailscale route is broader than the owner.

Fix suggestions (not applied): keep binding to loopback; keep Tailscale as the only path from the phone; if the port might ever be on a shared network, add a single shared secret (header or Tailscale identity) before any `/api/` route, and refuse the rest. Unix-socket + reverse proxy would also shrink the surface.

## Medium

### Web Push subscription can make the server POST to an arbitrary HTTPS URL

`POST /api/push/subscriptions` stores any `https://` URL up to 2048 characters. The notifier later `POST`s an encrypted payload there via `urllib.request.urlopen`, which follows redirects. Combined with no login, a caller who can reach the API can point Gymdex at a URL of their choosing. `http://` and `file://` are already refused.

Fix suggestions (not applied): allow only known push service hosts (Apple, Mozilla, FCM); do not follow redirects; reject loopback, link-local, and RFC1918 literals after DNS; keep the existing `https://` and length checks.

### CSV export is the whole database, with the same access as bootstrap

`GET /api/export/workouts.csv` dumps every workout, including the Active Workout, with gym names, notes, and set values. Formula-like cells are prefixed with `'` (see `gymdex/export.py`). That neutralization is tested. The missing control is who may download it.

Fix suggestions (not applied): same as the unauthenticated-API item. No change to the CSV shape.

## Low

### JSON API responses omit the browser hardening headers used on static files

Static pages send `Content-Security-Policy` (`default-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`. `_json` sends only `Content-Type` and `Cache-Control: no-store`. Navigating a browser to `/api/bootstrap` therefore has no CSP or frame denial. JSON is not HTML, so the practical risk is small.

Fix suggestions (not applied): send the same `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and a strict CSP (`default-src 'none'`) on JSON and CSV too.

### Request-body limit is 16 KiB, but the error looks like invalid JSON

Bodies larger than 16_384 bytes, and a non-numeric `Content-Length`, are refused with 400 `"The request body must be valid JSON."` because `do_POST` folds every `ValueError` from `_read_json` into that message. The size cap itself works.

Fix suggestions (not applied): return the specific `ValueError` text, as `_with_db` already does for domain errors.

### Content-Security-Policy on HTML could name `base-uri` and `object-src`

`default-src 'self'` already covers plugins and connections. Explicit `object-src 'none'` and `base-uri 'self'` would make a missed `<base>` or embed harder. `script-src 'self'` matches the lack of inline scripts in `static/index.html`.

Fix suggestions (not applied): add those two directives; add `form-action 'self'`.

### No rate limiting

A client that can reach the port can create gyms, workouts, and push subscriptions until the disk fills. For a personal Tailscale service this is mostly self-DoS.

Fix suggestions (not applied): a small per-process cap on subscriptions and on JSON body count per minute, only if the port is no longer loopback-only.

## Informational (working as intended)

### Path traversal of static files

`_serve_static` resolves the requested path and returns 404 unless it stays under `static/`. Missing files with a suffix are 404, not `index.html`. Tests cover `../AGENTS.md` and similar. There is no HTTP file-upload or backup-restore route; restore is the local `gymdex.backup` CLI, which checks schema and foreign keys and refuses a copy while SQLite journal files exist.

### Secrets in the repository

No `.env`, PEM, or SQLite file is tracked. `data/` is gitignored. The VAPID private key is created next to the database with mode `0600` and is never replaced in place. Deploy units read `~/.config/gymdex/backup.env` from outside the tree. This review did not open `.env` or credential files.

### Dependencies

The server is Python standard library plus optional Debian `python3-cryptography` for Web Push (ADR 0003). There is no application `package.json` or `requirements.txt`. Node and Playwright are test-only and live outside the repo. Keep `cryptography` on distro updates; there is no pinned lockfile in-tree to audit.

### XSS

The client interpolates user-entered gym, exercise, note, and machine text into HTML through `escapeHtml` (`&`, `<`, `>`, `"`, `'`). History detail has a regression test for that. CSP `script-src 'self'` is a second belt on static pages. Residual risk is a future `innerHTML` that skips `escapeHtml`; `data-*` attributes that hold numeric ids are not escaped and do not need to be.

### SQL

Queries use placeholders. The few f-strings in `db.py` splice internal table names (`workouts` / `workout_exercises`) or `SET_COLUMNS`, not request text.

### SSRF besides push

No other handler fetches a caller-supplied URL. There is no webhook, no image proxy, no link unfurl.

## Suggested order of work (not done here)

1. Keep the live bind on loopback and the Tailscale ACL owner-only; treat a wider bind as a High finding in production.
2. If the API might be reachable by anyone else: one shared secret on `/api/*`.
3. Restrict push subscription URLs and disable redirects.
4. Copy static hardening headers onto JSON and CSV.
5. Return the real body-too-large message.

Do not take these as a request to change behavior in this branch.
