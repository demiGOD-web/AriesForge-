> **Update (Dec 2026):** the NestJS backend now has its own sign-in (company workspace, email, password, JWT and refresh
> tokens) and a separate operator login for the platform console. It does not use Supabase. The local-accounts and Supabase
> paths below describe the legacy Node server only. Once the backend is the single source of truth
> (`docs/DATA_MODEL_MIGRATION.md`), identity moves to the backend.

# AriesForge — Identity Strategy (authoritative)

**Status:** decided. This document supersedes any contradictory statement in
`docs/CHANGELOG.md` (Phase 5 frontend cutover) or elsewhere.

## The decision

AriesForge supports **two sign-in paths, both live, both supported**. Neither is
deprecated and neither is a fallback for the other. Which one a deployment uses
is a **configuration choice**, made explicit by whether Supabase is configured.

| | Local accounts | Supabase Auth |
|---|---|---|
| Where credentials live | `data/users.json` (scrypt hashes) | Supabase GoTrue |
| Who verifies the password | `server/auth.js` | Supabase |
| Session mechanism | `HttpOnly` cookie (`af_sid`) | Supabase access token |
| Works offline / self-hosted | yes | needs a Supabase project |
| Password reset | admin resets in Users screen | emailed recovery link |
| Enabled when | always | `supabaseConfig` is set |

## Why both, and not one

The two paths answer different deployment questions, and the audit found the
codebase already shipping both. Deleting either would have removed working
functionality, which the project's own preservation rules forbid. So the
contradiction is resolved by **documenting the rule**, not by deleting code.

- **Local accounts** are the default and the only path that works with no
  external dependency. A single-site, on-premise or air-gapped install uses
  this and nothing else.
- **Supabase Auth** is for deployments that want hosted identity: email
  verification, password recovery by email, MFA later, and a single identity
  across several apps.

## The rule that makes this safe

**A Supabase identity never creates a local account.** It must map onto an
*existing* local user record, matched on email. If no local record matches, the
sign-in is refused. This is what prevents the "duplicate user identities"
failure mode:

- There is exactly one user table: `data/users.json`.
- Supabase is an *authentication* provider, not a *user directory*.
- Roles and permissions always come from the local record, never from a JWT
  claim the browser could influence.

The mapping is implemented in `js/auth-supabase.js` (frontend). This section describes the legacy Node server only;
the NestJS backend does not use Supabase (see the note at the top).

## Consequences you must know

1. **The local user's `email` field is the join key.** It is not exposed in the
   Users screen; set it by editing `data/users.json`. A Supabase user whose
   email matches no local record cannot sign in. This is intentional.
2. **Turning Supabase on does not turn local sign-in off.** Both remain
   available. If a deployment must allow only one, that is a policy decision
   enforced at the reverse proxy or by removing the corresponding UI, not by
   the app silently disabling a path.
3. **The NestJS backend is a third, separate thing.** It has its own accounts (company workspace, email, password,
   JWT and refresh tokens) and does not verify Supabase tokens. It is not yet wired into the frontend; when the data
   adapter lands (`docs/DATA_MODEL_MIGRATION.md`), identity moves to the backend.

## What was wrong before

`docs/CHANGELOG.md` (Phase 5 frontend cutover) said "Supabase Auth is not the intended
identity provider" while the app shipped a working Supabase sign-in and
documented it as a feature. Both statements were true of different things — the
NestJS target state and the current frontend — but nothing said so, which read
as a contradiction. That line is corrected and points here.
