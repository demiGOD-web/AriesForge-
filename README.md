# AriesForge

An international bakery and confectionery ERP covering stock across warehouses, bakeries and outlets, recipes and production, purchasing, sales and POS, accounting, payroll, quality, fleet and offline counting.

| Folder | What it is | Start here |
|---|---|---|
| `web/` | React + Vite + TypeScript ERP frontend | [`web/README.md`](web/README.md) |
| `backend/` | NestJS + Prisma + PostgreSQL multi-tenant API and system of record | [`backend/README.md`](backend/README.md) |
| `ariesforge-desktop/` | Rust desktop app for offline counting and sync | [`ariesforge-desktop/README.md`](ariesforge-desktop/README.md) |
| `docs/` | Architecture plans, migration reports and change log | [`docs/README.md`](docs/README.md) |

## Current architecture

The React application in `web/` communicates with the NestJS API in `backend/`. The backend owns persisted business data, validation, authorization, workflow transitions and tenant isolation. The legacy frontend is a migration reference only; its JSON persistence and server are not part of the target runtime. Authentication uses the NestJS JWT/Passport implementation. Do not introduce Supabase Auth or a second business-data store in the browser.

## Development

Run the API and web client in separate terminals:

```bash
cd backend
npm install
npm run start:dev
```

```bash
cd web
npm ci
npm run dev
```

Vite proxies `/api` to `http://127.0.0.1:3000` by default. Set `VITE_DEV_API_TARGET` in `web/.env` to override it.

## Security rules for every change

- Keep a strict Content-Security-Policy; do not add inline script/style or `eval`.
- Do not allow framing.
- Keep secrets in environment variables.
- Derive tenant identity from the verified backend token, never client-supplied tenant IDs.
- Treat frontend permission checks as presentation only; the backend remains authoritative.
- Do not add dependencies without a clear reason.
