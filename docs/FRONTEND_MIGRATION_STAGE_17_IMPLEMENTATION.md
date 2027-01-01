# Stage 17: Manufacturing department, part 1 (1 January 2027)

## Added
- **Manufacturing planning** (`/planning`): plans with Draft → Planned → In progress → Completed (or Cancelled), per-plan and
  combined material requirements against usable stock (expired, held and rejected lots excluded). A production run can be
  linked to an open plan. Plans never move stock.
- **Yield & variance** (`/yield`). Runs with no planned quantity are left out of yield and variance (the legacy screen
  counted them as over-production).
- **Materials consumption** (`/consumption`): daily to yearly and custom periods, previous-period comparison, by location,
  planned vs actual, CSV export. Cost is the material's cost when the run was posted (legacy used today's cost).

## Database
New table `ProductionPlan`, enum `ProductionPlanStatus`, column `ProductionRun.planId`; patched into `0000_baseline`.
A database that already applied the baseline needs `backend/prisma/docs/upgrade-production-plans.sql`, then the RLS template again.

## Not yet ported in this department
Slices, combos and icing; recipe costing view and recipe parts by batter weight or percentage; production run detail view and
multi-product runs.

## Verification
Backend tests: 415 passed (in-memory stand-ins). The three screens and the run form were bundled with stand-ins for the
router and icons and driven in a browser on sample data. **Not done:** `npm run build` for backend or web, Prisma validate /
migrate diff, or any run against PostgreSQL.
