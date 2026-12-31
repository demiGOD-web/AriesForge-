-- Production guards. Requires the baseline (which creates Recipe, RecipeLine, ProductionRun, ProductionRunLine).
-- Additive triggers only. These rules hold even if application code is wrong or someone writes to the database directly.

-- A recipe is either a product recipe (belongs to a product) or a named sub-recipe, and makes a positive amount.
CREATE OR REPLACE FUNCTION validate_recipe()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."batchQty" <= 0 THEN RAISE EXCEPTION 'A recipe must make more than zero' USING ERRCODE = '23514'; END IF;
  IF NEW."otherCost" < 0 THEN RAISE EXCEPTION 'Other cost cannot be negative' USING ERRCODE = '23514'; END IF;
  IF NEW."kind" = 'PRODUCT' AND NEW."productId" IS NULL THEN RAISE EXCEPTION 'A product recipe needs a product' USING ERRCODE = '23514'; END IF;
  IF NEW."kind" = 'SUB_RECIPE' AND (NEW."productId" IS NOT NULL OR NEW."variantId" IS NOT NULL OR NEW."name" IS NULL OR NEW."unit" IS NULL) THEN
    RAISE EXCEPTION 'A sub-recipe needs a name and a unit and belongs to no product' USING ERRCODE = '23514';
  END IF;
  IF NEW."variantId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."id" = NEW."variantId" AND v."tenantId" = NEW."tenantId" AND v."productId" = NEW."productId") THEN
    RAISE EXCEPTION 'The size does not belong to this product' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER recipe_validate BEFORE INSERT OR UPDATE ON "Recipe"
  FOR EACH ROW EXECUTE FUNCTION validate_recipe();

-- A line is exactly one of: a raw material or a sub-recipe, with a positive quantity. A material line must point at a MATERIAL item,
-- a component line at a SUB_RECIPE, and a recipe cannot use itself.
CREATE OR REPLACE FUNCTION validate_recipe_line()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."qty" <= 0 THEN RAISE EXCEPTION 'A recipe line needs a quantity above zero' USING ERRCODE = '23514'; END IF;
  IF (NEW."materialId" IS NULL) = (NEW."componentId" IS NULL) THEN RAISE EXCEPTION 'A recipe line is either a material or a sub-recipe' USING ERRCODE = '23514'; END IF;
  IF NEW."materialId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."id" = NEW."materialId" AND p."tenantId" = NEW."tenantId" AND p."kind" = 'MATERIAL') THEN
    RAISE EXCEPTION 'A recipe line must use a raw material' USING ERRCODE = '23514';
  END IF;
  IF NEW."componentId" IS NOT NULL THEN
    IF NEW."componentId" = NEW."recipeId" THEN RAISE EXCEPTION 'A recipe cannot use itself' USING ERRCODE = '23514'; END IF;
    IF NOT EXISTS (SELECT 1 FROM "Recipe" r WHERE r."id" = NEW."componentId" AND r."tenantId" = NEW."tenantId" AND r."kind" = 'SUB_RECIPE') THEN
      RAISE EXCEPTION 'Only a sub-recipe can be used as a recipe line' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER recipe_line_validate BEFORE INSERT OR UPDATE ON "RecipeLine"
  FOR EACH ROW EXECUTE FUNCTION validate_recipe_line();

-- A finished run is a record of stock that already moved: it is never edited or emptied out.
-- (Deleting is still allowed so removing a company works.)
CREATE OR REPLACE FUNCTION prevent_production_run_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A production run cannot be changed' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER production_run_no_update BEFORE UPDATE ON "ProductionRun"
  FOR EACH ROW EXECUTE FUNCTION prevent_production_run_change();
CREATE TRIGGER production_run_no_truncate BEFORE TRUNCATE ON "ProductionRun"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_production_run_change();
CREATE TRIGGER production_run_line_no_update BEFORE UPDATE ON "ProductionRunLine"
  FOR EACH ROW EXECUTE FUNCTION prevent_production_run_change();
CREATE TRIGGER production_run_line_no_truncate BEFORE TRUNCATE ON "ProductionRunLine"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_production_run_change();
