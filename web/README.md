# AriesForge Web (React + Vite + TypeScript)

A clean, modular frontend client for the AriesForge NestJS + Prisma + PostgreSQL backend (`backend/`).
It replaces the legacy `app-main.js` / `AFState.db` architecture with direct async API calls, strict TypeScript types, and strict CSP compliance.

## Included in Vertical Slice 1
- **Authentication:** `POST /api/auth/login`, `POST /api/auth/refresh` (single-flight rotation), `POST /api/auth/revoke`, `GET /api/auth/me`. Tokens stay in `sessionStorage` only — zero `localStorage` persistence for business data or credentials.
- **App Shell:** Responsive sidebar layout, light/dark theme toggle (tokens synced with `ariesforge-theme.json`), active branch selector.
- **Dashboard:** Live backend health (`/api/health/live`) and resource counts.
- **Branches & Locations:** List and create branches (`/api/branches`) and warehouses/bakeries/outlets (`/api/inventory/warehouses`).
- **Products & Materials:** Search, filter, list, and create items (`/api/products`).
- **Stock Levels:** Live balances filtered by location and search (`/api/inventory/stock`).
- **Suppliers:** List and create vendors (`/api/procurement/suppliers`).
- **Purchase Orders:** List POs with server statuses and computed totals (`/api/procurement/purchase-orders`).

## Quick Start

```bash
cd web
npm install
npm run dev
```

By default, Vite proxies `/api` requests to `http://127.0.0.1:3000` (configure with `VITE_DEV_API_TARGET` in `.env`).

## Production Build

```bash
npm run build
```

Outputs static assets to `web/dist/` ready to serve behind nginx with strict CSP headers.
