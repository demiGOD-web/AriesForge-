# Tenant row-level security (RLS)

`tenant_policies.sql` enables and **forces** row-level security on every tenant-owned table, with a policy that
compares `"tenantId"` to `current_setting('app.tenant_id')`. It is a reviewed template that you apply separately from
the migrations, with an owner credential.

## Status

- **Applied and checked in CI.** The backend workflow applies the template to a real PostgreSQL 16 after the full
  migration chain, then runs `test/sql/rls-isolation.sql` (13 checks): every table with a `tenantId` has forced RLS,
  tenant A sees none of tenant B's rows, inserts for another tenant are refused, and a role modelled on the owner-console
  grants cannot read password hashes or business data. The test creates its own throwaway roles; it does not use the
  real `prisma/roles/` templates.
- **The sign-in path is separated.** Registration, login, refresh and password recovery use their own database role
  (`AUTH_DATABASE_URL`, template in `prisma/roles/bootstrap-role.template.sql`), so they do not need a tenant id first.
  The owner console uses a third role (`PLATFORM_DATABASE_URL`).
- **The three real roles are templates in `prisma/roles/`** (`bootstrap-role.template.sql` = `ariesforge_auth`,
  `runtime-role.template.sql` = `ariesforge_app`, `platform-role.template.sql` = `ariesforge_platform`). `test/sql/real-roles.sql`
  applies checks to them on a real PostgreSQL, and CI runs the whole end-to-end test a second time with the API connected as
  those three roles. Writing that test found that the old auth template could not have worked: it was refused by row-level security on
  `Tenant` and could see no memberships. The auth role now has explicit policies on the five tables sign-in needs, and the console role's
  grants (which were incomplete) are in its template. Until you have seen that second end-to-end pass green, treat the role setup as unproven.
  Isolation also rests on the explicit `tenantId` filter in every query, which is kept on purpose.

## Connection model

- Runtime role: neither superuser nor `BYPASSRLS`. Never the Supabase `service_role`.
- Migration role: separate owner credential used only by deployment tooling.
- Tenant context is set inside the same transaction as the query with `set_config('app.tenant_id', id, true)`
  (the `true` keeps it local to the transaction, so pooled connections cannot leak it). `TenantPrismaService.run`
  does this.
- The tenant id comes only from the verified token, never from a body, query string or header.

## When you add a tenant-owned table

1. Give it a `tenantId` column.
2. Add it to `tenant_policies.sql` (the script deliberately fails if an expected table is missing).
3. Add an isolation check for it in `test/sql/rls-isolation.sql`. The "every tenantId table has forced RLS" check
   will fail in CI if you forget step 2.

## Before production

1. Review table ownership, grants and policies against the real database and the real roles.
2. Confirm no other permissive policy widens access.
3. Verify `rolsuper = false` and `rolbypassrls = false` for the runtime and auth roles.
4. Run the end-to-end test as the real roles (see above).
