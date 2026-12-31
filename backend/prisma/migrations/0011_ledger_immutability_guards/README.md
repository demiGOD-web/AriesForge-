# 0011 — ledger immutability guards

Triggers only; applies after `0000_baseline` and `0010`. NOT executed or tested against PostgreSQL in the
environment that produced it — rehearse on a disposable database before production (see `../README.md`).

Behaviour:
- `JournalEntry`: DRAFT editable/deletable; posting is rejected unless there are >= 2 lines and base debits == base credits != 0;
  POSTED may only become REVERSED (all other columns unchanged); REVERSED final; no DELETE once not DRAFT.
- `JournalLine`: insert/update/delete only while the parent is DRAFT (old AND new parent checked on UPDATE).
- `StockMovement`: UPDATE/DELETE always rejected.
- `TRUNCATE` blocked on JournalEntry, JournalLine, StockMovement and AuditLog.

Operational consequence: deleting a tenant (cascade) is blocked once it has posted journals, stock movements or audit rows.
Offboarding must be a controlled procedure by a privileged DBA that disables these triggers deliberately.
