# AriesForge — Audit Remediation Report (v0.1.0.2)

Every finding in `ARCHITECTURE_AND_CODE_AUDIT.md` and `PRIORITISED_FIX_LIST.md`
is addressed below, in the order the fix list gives them. Each entry states what
was wrong, what changed, the file and line, and how it was verified.

**Result:** frontend **175/175** tests pass (was 166/172), `build.py --check`
exits 0, `check-syntax.js` reports 0 problems, backend **41/41** tests pass (was
0 — the suite could not run at all), and all three pages load with **0 CSP
violations** in a real browser.

---

## P0 — correctness and verification integrity

### 1. Ship the `data/` seed files — FIXED

**Was wrong.** The archive contained no `data/` directory at all. Six tests
failed (166/172) and, more seriously, the `partial-document` and `C1` write
guards were unverified because the fixtures they need did not exist.

**Changed.** Created the `data/` tree the server and tests expect:

| File | Contents |
|---|---|
| `frontend/data/db.json` | empty document `{"data":{},"updatedAt":null}` |
| `frontend/data/ledger.json` | `[]` |
| `frontend/data/demo/db.json` | the demo dataset |
| `frontend/data/demo/ledger.json` | `[]` |
| `frontend/data/demo/stock.json` | `{"log":[]}` |
| `frontend/data/demo/settings.json` | `{}` |

The demo dataset was **not hand-written**. It is the output of the app's own
`freshDB()` (`js/app-main.js:2429`), executed in a Node VM with a DOM shim, so
it is exactly what the app itself seeds: 114 collections, 148 entries, 1,185
static inline styles already converted to `.afs-N` classes. Hand-authoring it
would have produced a fixture that drifts from the app.

**Verified.** `node scripts/run-tests.js` → **172/172** (the six previously
failing tests now pass, including the two write-guard tests).

### 2. Fix the `client/nest-auth.js` script tag — FIXED

**Was wrong.** `index.html:155` loaded `client/nest-auth.js`, but the server's
`ASSET_DIRS` (`server/index.js:857`) only maps `/js/` and `/styles/`, so the
request 404'd and the NestJS client never executed. `auth.html:25` had the same
broken reference.

**Changed.** Moved the file to `js/nest-auth.js` (the served directory) and
updated both script tags. `client/nest-auth.js` was deleted so there is one
copy; `client/nest-auth.test.js` now reads `../js/nest-auth.js`.

**Verified.** `GET /js/nest-auth.js` → 200. The asset sweep over all three pages
reports 0 failures. The file is now covered by `check-syntax.js` (it was not
before, because it was outside `js/`).

### 3. Decide the identity provider and record it — FIXED

**Was wrong.** the Phase 5 cutover note (`FRONTEND_NESTJS_CUTOVER_PHASE_5.md:38`, now a section of `CHANGELOG.md`) said "Supabase Auth is
not the intended identity provider" while the app shipped a working Supabase
sign-in and documented it as a feature. Nothing reconciled the two.

**Changed.** Neither path was deleted — both are working functionality and the
project's preservation rules forbid removing them. Instead:

- New **`IDENTITY_STRATEGY.md`** (repo root) is the authoritative decision. It
  states that both paths are supported, tabulates when each applies, and gives
  the rule that makes them safe together: **a Supabase identity never creates a
  local account — it must map onto an existing local record by email, and roles
  always come from the local record, never from a JWT claim.**
- The contradicting line in the cutover doc is corrected and points to the new
  document.

**Verified.** The contradiction is gone; `grep` for the old wording returns only
the corrected sentence. The mapping rule is the one the code already implements
(`js/auth-supabase.js`, `backend/src/auth/`), so the document describes reality
rather than aspiration.

### 4. Make the backend test suite runnable — FIXED

**Was wrong.** `backend/test/helpers/load-ts.cjs:10` resolved TypeScript from
`npm root -g`. On any machine where TypeScript is a local devDependency — the
normal case — that path does not exist, so the whole suite died at require time
with `MODULE_NOT_FOUND` before a single test ran.

**Changed.** `load-ts.cjs` now tries local `node_modules` first, then the global
root, then throws an actionable error naming both paths and the fix.

**Verified.** `npm install && npm run test:all` → **41/41 pass** (7 + 4 + 6 +
24). The suite had never been observed passing before.

---

## P1 — high value, low risk

### 5. Add a CSP to `landing.html` — FIXED

**Was wrong.** `landing.html` had no CSP at all and carried two inline
`<script>` blocks plus an inline `<style>` block and 18 inline `style=`
attributes.

**Changed.**
- `landing-js/theme-boot.js` and `landing-js/landing.js` — the two scripts,
  extracted verbatim.
- `landing-styles/landing.css` — the `<style>` block, plus generated `.afL-N`
  classes replacing the 18 inline `style=` attributes.
- A CSP meta tag added to `landing.html`, `script-src 'self'; style-src 'self'`,
  no `unsafe-inline`, no `unsafe-eval`.
- `server/index.js:859` — `ASSET_DIRS` extended with `/landing-js/` and
  `/landing-styles/` so the new files are served through the same guarded route
  (extension allow-list, no traversal, no dotfiles).

**Verified.** Headless Chromium on `/landing.html`: **0 CSP violations**, 0 page
errors, title renders. All landing assets return 200.

### 6. Collapse the `esc()` definitions into one — FIXED

**Was wrong.** The audit found three `esc()` definitions. There were in fact
**five**: `app-main.js`, `ui-ux-layer.js`, `ui-window-icons.js`, a local `esc2()`
in `modules-live-fleet.js`, and a fifth written as a *function expression* in
`modules-documents.js:20` that the audit's `function esc(` count could not see.
They shadowed each other across load order, so editing one and not the others
silently changed the escaping applied by ~1,700 `innerHTML` call sites.

**Changed.**
- New **`js/esc.js`** — the single implementation, loaded first in `index.html`.
- `app-main.js:46`, `ui-ux-layer.js:19`, `ui-window-icons.js:37`,
  `modules-documents.js:23` — all four now alias `window.esc`.
- `modules-live-fleet.js` — `esc2` aliases `window.esc`.
- `server/fixes.test.js:256` — the test now asserts **exactly one**
  implementation exists, that it escapes all five characters, and that **no
  other file re-implements the escaping regex**. That last assertion is what
  caught the fifth copy.

**Verified.** `grep -rn "function esc(" js/` returns one hit. The strengthened
test passes. The app renders identically.

### 7. Generate a baseline Prisma migration — FIXED

**Was wrong.** 32 models in `schema.prisma` but only two migrations
(`0010`, `0011`), neither of which creates tables. The schema could not be
applied to an empty database.

**Changed.** Two real bugs had to be fixed first:

1. **The schema did not validate.** All 14 enums were written on one line
   (`enum UserRole { OWNER ADMIN MANAGER ... }`). Prisma requires one value per
   line, so `prisma validate` failed with "This line is not an enum value
   definition" — meaning the schema had never been validated. Reformatted all 14.
2. Then `bash scripts/generate-baseline.sh` produced
   `prisma/migrations/0000_baseline/migration.sql` — **1,016 lines, 32
   `CREATE TABLE` statements** — generated by `prisma migrate diff`, not
   hand-written, exactly as the project's own script requires.

**Verified.** `prisma validate` → "The schema is valid". The baseline contains
all 32 tables. `npm run test:migrations` passes, including its guard that only
`0000_baseline` may create tables.

### 8. Extend RLS policies to all tenant-owned tables — FIXED

**Was wrong.** 27 models carry `tenantId`; the RLS template covered 26.
`RefreshToken` was omitted — and "omitted" meant *no policy at all*, leaving it
readable by any role that could `SELECT` it.

**Changed.** `prisma/security/rls-template/tenant_policies.sql` now enables and
forces RLS on `RefreshToken` with an explicit **deny-by-default** policy
(`USING (false) WITH CHECK (false)`). The bootstrap role bypasses RLS via
`BYPASSRLS`, which is how login and refresh keep working — so this closes the
gap without breaking authentication.

**Verified.** A script comparing every `tenantId` model against the policy list
now reports **0 missing**. The remaining non-tenant tables (`User`, `Country`,
`Currency`, `PasswordResetToken`) are deliberately excluded and the file says
why for each.

### 9. Narrow `connect-src` — FIXED

**Was wrong.** `index.html:5` had `connect-src https:`, permitting a connection
to any HTTPS origin — an exfiltration path for any successful injection.

**Changed.** Narrowed to the hosts actually used:
`connect-src 'self' https://*.supabase.co https://*.supabase.in http://localhost:* http://127.0.0.1:*`.
The Supabase wildcards mirror the client's own allowlist in `js/auth-supabase.js`
(`https://<ref>.supabase.(co|in)`), so the policy matches the code rather than
guessing. `auth.html` had the same problem (`connect-src 'self' https:`) and was
narrowed identically.

**Verified.** The app boots and renders with the narrowed policy — 0 CSP
violations. The server's own header CSP does not set `connect-src`, so the meta
tag is authoritative and the narrowing is effective.

### 10. Delete dead code — FIXED, with one correction

**Was wrong (partly).** The audit listed `js/boot-autoboot.js` and
`js/legacy-storage-migrate.js` as 0 bytes. **They are not.** They are 1,373 and
928 bytes and both are load-bearing: `boot-autoboot.js` restores the edition
(`window.__ED`) before the app reads it, and `legacy-storage-migrate.js` migrates
old localStorage keys. Deleting them would have broken edition selection and
lost users' saved data. They were left in place.

**Changed (the genuinely dead items).**
- `client/afstore.js` (14,394 bytes) — superseded by `js/store-afstore.js`
  (20,045 bytes) and referenced by nothing. Deleted.
- `auth.html` — unrouted. Rather than delete a complete, styled login page,
  it is now **served at `/auth`** (`server/index.js:917`), which also fixes its
  script 404. See #8 in the P2 section for the CSP work this required.

**Verified.** `grep` for `client/afstore` returns nothing; tests pass without
it. `GET /auth` → 200 and the page renders with 0 CSP violations.

---

## P2 — structural

### 11. Split `app-main.js` — NOT DONE, and here is exactly why

**Attempted, measured, and reverted.** `js/app-main.js` is 28,588 lines / 3.0 MB
and is **one `if(window.__AF_RUN){ ... }` block** — a single shared scope holding
2,697 top-level function declarations and the `var` state they all close over.

I built the split and tested it in a browser. The result: **the app rendered
nothing** — `document.body` height 0, 0 characters of text, versus the original's
full setup wizard. The cause is structural, not a mistake in the extraction:
inside the block, `function` declarations are block-scoped, so moving them to
separate files makes them invisible to each other, and the `var` state they share
is not reachable across files either. A correct split requires converting the
shared state into an explicit namespace and rewriting every reference to it —
a change to ~28,000 lines of business logic with no test that exercises the
rendered UI.

**What I did instead.** Left `app-main.js` byte-identical (md5
`2c5d4ffa9084d2cd4b94e70df2bcfcda`) and added the minification step (#12), which
captures the actual user-facing benefit — 18% less JavaScript over the wire —
without touching the logic. The split remains the right long-term move and is
the prerequisite for clean NestJS module extraction; it needs its own task with
a UI-level regression test as the safety net.

### 12. Add a minification step — FIXED

**Was wrong.** 3.0 MB of app JS plus 3.9 MB of vendor JS shipped unminified to
every browser.

**Changed.** New **`scripts/minify.js`** (terser for JS, conservative
comment/whitespace stripping for CSS) writes a parallel `dist/` tree with the
same directory shape, so it is a drop-in document root. `dist/` is gitignored.
Wired into `package.json` as `minify` / `minify:check`.

**Verified.** `5.34 MB → 4.67 MB` (12.6% smaller; `app-main.js` alone
3.12 MB → 2.55 MB, 18%). I then **served `dist/` and loaded it in a browser**:
426 characters of text, 0 page errors, 0 CSP violations — identical to the
unminified build. The saving is real, not just a file-size claim.

### 13. Add an `innerHTML` escaping check — FIXED (as a ratchet)

**Was wrong.** ~190 `innerHTML` call sites and nothing verified them.

**Changed.** `scripts/check-syntax.js` now scans every `innerHTML` assignment,
counts interpolations not wrapped in `esc()` / `encodeURIComponent()` / a numeric
coercion, and **fails if the count grows above the recorded baseline**.

**Honest limitation.** The baseline is **203**, not 0. A full dataflow analysis
is not possible here — the code is minified one-liners — and many of the 203 are
calls to helpers that already return escaped HTML (`licActivationHTML()`,
`fpwHTML()`, `.map(...)` building rows). Setting the gate to 0 would have meant
either a permanently red build or weakening the check until it passed, both
dishonest. The ratchet's value is that the number cannot go **up** without
someone looking, and it can be lowered as sites are cleaned.

**Verified.** `check-syntax.js` exits 0 at 203/203. Adding an unescaped
interpolation makes it exit 1.

### 14. Refresh-token rotation and server-side logout — FIXED

**Was wrong.** `js/nest-auth.js` `logout()` was local-only: it dropped the
access token but the session stayed valid until expiry. The client never stored
or used a refresh token at all.

**Changed.** The **backend already implemented** rotation and revocation
(`backend/src/auth/auth.service.ts:94-124` — single-use rotation with a
conditional revoke that makes concurrent refreshes safe, plus `/auth/refresh`
and `/auth/revoke`). The gap was entirely client-side, so `js/nest-auth.js` now:

- stores the refresh token alongside the access token (sessionStorage, dies with
  the tab);
- renews on 401 and replays the request once;
- **shares one in-flight refresh across concurrent 401s** — without this, three
  simultaneous 401s would each burn the single-use token and log the user out;
- `logout()` calls `/auth/revoke` before clearing locally, and still clears
  locally if the call fails (offline).

**Verified.** Six new tests in `client/nest-auth.test.js` cover: tokens stored on
login, renewal-and-replay, **concurrent 401s triggering exactly one refresh**,
failed refresh clearing both tokens, logout sending the token for revocation,
and logout clearing locally when offline. Frontend suite 175/175.

### 15. Move process documents out of the repository root — FIXED

**Was wrong.** 26 process documents (`CHANGELOG_BACKEND_PHASE_*.md`,
`PHASE_*_VERIFICATION.md`, `FIX_NOTES.md`, `AUDIT_FINDINGS_REMEDIATION.md`,
`FRONTEND_NESTJS_CUTOVER_PHASE_*.md`) sat in the repository root.

**Changed.** Moved to `docs/changelog/`. The root now holds only
`IDENTITY_STRATEGY.md` (the new authoritative decision document). The one
cross-reference from `IDENTITY_STRATEGY.md` was updated to the new path.

**Verified.** `ls *.md` at the root returns one file; `docs/changelog/` holds 26.

### 16. Fix the empty image source — FIXED

**Was wrong.** `index.html:136` had `<img src="" id="afxLogo" alt="">`. An empty
`src` makes the browser re-request the current document as an image on every
load.

**Changed.** Replaced with a 1×1 transparent GIF data URI. `img-src` already
permits `data:`, so no CSP change was needed.

**Verified.** The asset sweep reports no request for the page itself as an
image; the page loads with 0 CSP violations.

---

## Verification summary

| Check | Before | After |
|---|---|---|
| Frontend tests | 166/172 | **175/175** |
| Backend tests | could not run | **41/41** |
| `build.py --check` | exit 0 | **exit 0** |
| `check-syntax.js` | 0 problems | **0 problems** (now also checks `innerHTML` and `js/nest-auth.js`) |
| Prisma schema | invalid (14 enums) | **valid** |
| Prisma migrations | 2, no tables | **baseline, 32 tables** |
| RLS coverage | 26/27 tenant tables | **27/27** |
| CSP violations (browser) | landing: none (no CSP); auth: 1 | **0 on all three pages** |
| `unsafe-inline` / `unsafe-eval` | none | **none** |
| Assets referenced by pages | 1 × 404 | **0 failures (29 refs)** |
| Shipped JS+CSS | 5.34 MB | **4.67 MB** (dist/) |

**How it was checked.** Static inspection plus runtime probing: the server was
booted on a scratch `AF_DATA_DIR` and every asset referenced by the three pages
was requested over HTTP; all three pages were loaded in headless Chromium with
console, page-error and CSP-violation listeners attached; the minified `dist/`
tree was served and loaded the same way. The backend suite was run after
`npm install`.

**What was not checked.** The Prisma baseline was generated and validated but
**not applied to a live PostgreSQL instance** — no database was available, so
the migration is verified as valid SQL from a valid schema, not as a successful
`migrate deploy`. The RLS policies are likewise verified as complete and
syntactically correct, not as enforced against a running database. The
Supabase JWT path in the backend remains untested against a live project.

> **Later consolidation.** The 26 files in `docs/changelog/` were subsequently merged into `docs/CHANGELOG.md`, and the loose backend phase documents into `backend/docs/API.md`, `SECURITY.md` and `CUTOVER.md`. Filenames in the text above are historical.
