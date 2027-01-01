/**
 * Recipe arithmetic in whole millionths (bigint), so sums are exact and the same on every machine.
 * Pure functions: no database, easy to test.
 */
export type MicroLine = { materialId?: string | null; componentId?: string | null; qty: bigint };
export type MicroRecipe = { id: string; batchQty: bigint; otherCost?: bigint; lines: MicroLine[] };

export const MAX_DEPTH = 6;

/** a * b / c, rounded half up (all non-negative). */
export function mulDiv(a: bigint, b: bigint, c: bigint): bigint {
  if (c <= 0n) throw new Error('Division by zero');
  return (a * b * 2n + c) / (c * 2n);
}

/**
 * What raw materials a recipe needs to make `outQty`. Sub-recipes are broken down into their materials
 * (a line of 0.5 in a sub-recipe that makes 2 uses a quarter of its batch). Throws on a loop or more than MAX_DEPTH levels.
 */
export function flatten(recipes: Map<string, MicroRecipe>, rootId: string, outQty: bigint): Map<string, bigint> {
  const out = new Map<string, bigint>();
  const walk = (id: string, qty: bigint, stack: string[]) => {
    if (stack.includes(id)) throw new Error('A recipe uses itself, directly or through other sub-recipes');
    if (stack.length >= MAX_DEPTH) throw new Error(`Sub-recipes are nested more than ${MAX_DEPTH} levels deep`);
    const r = recipes.get(id);
    if (!r) throw new Error('A recipe in the chain was not found');
    for (const l of r.lines) {
      const need = mulDiv(l.qty, qty, r.batchQty);
      if (l.materialId) out.set(l.materialId, (out.get(l.materialId) ?? 0n) + need);
      else if (l.componentId) walk(l.componentId, need, [...stack, id]);
    }
  };
  walk(rootId, outQty, []);
  return out;
}

/** The recipe for a size: its own, else the base recipe (no size), else none. Only active ones count. */
export function pickRecipe<T extends { variantId: string | null; isActive: boolean }>(list: T[], variantId: string | null): T | null {
  const active = list.filter((r) => r.isActive);
  return (variantId ? active.find((r) => r.variantId === variantId) : undefined) ?? active.find((r) => r.variantId === null) ?? null;
}

/** Cost of a set of material amounts at standard cost. Materials without a cost count as zero and are reported. */
export function costOf(amounts: Map<string, bigint>, unitCosts: Map<string, bigint | null>): { total: bigint; missing: string[] } {
  let total = 0n; const missing: string[] = [];
  for (const [id, q] of amounts) {
    const c = unitCosts.get(id);
    if (c === null || c === undefined) { missing.push(id); continue; }
    total += mulDiv(q, c, 1_000_000n);
  }
  return { total, missing };
}
