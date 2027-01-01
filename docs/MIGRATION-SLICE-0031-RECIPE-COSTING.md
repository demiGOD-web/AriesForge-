# Migration slice 0031 — Recipe costing and output preview

## Ported behaviour

- Ingredient requirements scale proportionally to requested output quantity (`requested output / recipe batch yield`).
- Nested sub-recipes are flattened into raw-material requirements using each sub-recipe batch yield.
- Nested sub-recipe overhead (labour, gas and other non-material costs) is included recursively, not just the root recipe overhead.
- Cost calculations use the existing integer-millionths arithmetic to avoid floating-point drift.
- Missing material cost prices are returned explicitly and are not silently treated as known costs.
- The React Recipes page now calls the NestJS preview endpoint and displays required materials, line costs, total cost and unit cost.

## API

`GET /api/recipes/:id/preview?outputQty=12`

The endpoint is tenant-scoped and uses the existing authenticated recipe read roles. `outputQty` must be a finite positive number.

## Compatibility notes

This slice ports the legacy scaling and recursive costing behaviour for the recipe model supported by the new backend. The legacy `%`, `kg batter`, and `g batter` recipe-part editor modes still need an explicit domain representation before they can be migrated losslessly; they are not guessed or converted into arbitrary units here. Recipe-size selection remains handled by the existing product/variant recipe model.

## Verification

Source-level implementation is complete. Automated TypeScript/Prisma build verification could not be completed in this environment because `npm ci` timed out before dependencies were installed. Run `npm ci`, `npx prisma generate`, `npx prisma validate`, and `npm run build` in `backend/`, then run the web build in `web/` before deployment.
