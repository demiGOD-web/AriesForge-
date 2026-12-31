# Frontend Migration — Stage 1 Implementation

**Date:** 31 December 2026

## Scope completed

This stage aligns repository documentation and continuous integration with the React application that actually exists in `web/`.

### Changes

1. Updated `.github/workflows/frontend-ci.yml` to watch `web/**`, install from `web/package-lock.json`, and run the React application's supported `npm run build` script (TypeScript check plus Vite production build).
2. Removed the obsolete legacy Playwright/unit-test job from that workflow. Its `frontend/` working directory and scripts are not present in this repository snapshot, so retaining it would make the workflow fail before testing the migrated app.
3. Updated `.github/workflows/backend-ci.yml` to stop referencing the removed `frontend/` tree and removed its duplicate obsolete frontend job. Backend verification remains in the backend workflow.
4. Rewrote the root README to describe the current `web/` + NestJS `backend/` architecture, the backend as the business-data system of record, and the NestJS JWT authentication decision.

## Validation

- Both modified GitHub Actions workflow files parse as YAML.
- No `frontend/` path or working-directory references remain in the two workflows.
- The React workflow points to `web/package-lock.json` and runs the existing `web/package.json` build script.
- A local dependency install/build could not complete in this environment because npm registry DNS/network access failed (`EAI_AGAIN registry.npmjs.org`). The partial `node_modules` directory was not retained in the deliverable.
- A global TypeScript check was attempted but is not a valid project check because the interrupted dependency install left incomplete type packages. The authoritative build remains the CI `npm ci` + `npm run build` job.

## Next implementation stage

Proceed with Products & Materials and Inventory foundation. Inspect the NestJS controllers, DTOs, services and Prisma models alongside the current React API wrappers/pages and the legacy workflows before adding or changing UI behaviour. Priority workflows: product edit/lifecycle and variants; stock movements, adjustments, counts, transfers and lot traceability. Do not add local persistence or infer unsupported API contracts.
