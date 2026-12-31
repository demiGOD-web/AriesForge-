# Payroll integrity guards

Adds database-level guards for payroll state transitions, approved payroll
immutability, payroll-line mutation, and append-only audit records. It does not
enable RLS.

**Prerequisite:** the complete baseline generated from the current
`backend/prisma/schema.prisma` must have been generated, reviewed, and applied to a
fresh database. The baseline already includes Employee, PayrollRun and PayrollLine;
the historical payroll-only SQL was moved to
`backend/prisma/docs/legacy-payroll-migration-superseded-by-baseline` and must not
be applied after the full baseline because it would duplicate tables.

Apply this migration only after the baseline rehearsal succeeds. See
`backend/prisma/migrations/README.md` for baseline generation and deployment steps.
