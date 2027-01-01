# Supplier batch-code reuse

This migration adds `Supplier.reusesBatchCodes` (default `false`). Ordinary suppliers retain the legacy rule that a supplier + material + normalized batch code identifies one batch and therefore cannot have conflicting expiry dates. Suppliers that legitimately reuse printed codes can be opted in; receipts are accepted with a warning when the expiry differs.

Apply with `npm run prisma:migrate:deploy`, then regenerate the Prisma client with `npm run prisma:generate` as part of the normal backend build/deploy process.
