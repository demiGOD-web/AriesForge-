# AriesForge documentation index

| Where | What |
|---|---|
| [`DATA_MODEL_MIGRATION.md`](DATA_MODEL_MIGRATION.md) | **Current plan:** the backend becomes the single source of truth; domain map, cutover gates, build order |
| [`../IDENTITY_STRATEGY.md`](../IDENTITY_STRATEGY.md) | Decision on local accounts vs Supabase Auth (the backend now owns sign-in; see its banner) |
| [`CHANGELOG.md`](CHANGELOG.md) | Backend phases 3–23: change notes, verification records, audit tracker, v283 fix notes |
| [`REMEDIATION_REPORT.md`](REMEDIATION_REPORT.md) | Findings from the architecture/code audit and how each was fixed |
| [`../backend/README.md`](../backend/README.md) | NestJS backend overview, setup and scripts |
| [`../backend/docs/API.md`](../backend/docs/API.md) | Generated route index of every backend route, plus behaviour notes per area |
| [`../backend/docs/SECURITY.md`](../backend/docs/SECURITY.md) | Role matrix, tenant isolation, owner console, sign-out/lock/delete, company export, HTTP perimeter |
| [`../backend/docs/CUTOVER.md`](../backend/docs/CUTOVER.md) | Legacy-to-NestJS route inventory, readiness, remaining work, deployment quick reference |
| [`../backend/prisma/migrations/README.md`](../backend/prisma/migrations/README.md) | Baseline generation and migration deployment (0000 baseline and 0010 to 0017, all applied on a real PostgreSQL in CI) |
| [`../backend/prisma/security/rls-template/README.md`](../backend/prisma/security/rls-template/README.md) | Row-level security: template, CI checks, what is still unproven |
| [`../frontend/README.md`](../frontend/README.md) | Frontend overview |
| [`../frontend/CHANGES.md`](../frontend/CHANGES.md) | Frontend version history |
| [`../frontend/docs/SUPABASE_SETUP.md`](../frontend/docs/SUPABASE_SETUP.md), [`NGINX_TLS_DEPLOYMENT.md`](../frontend/docs/NGINX_TLS_DEPLOYMENT.md) | Setup guides |
