# Android online-only central database migration

## Target behavior

Android becomes a thin online client. Supabase PostgreSQL is the shared operational source of truth used by Windows and Android. Every business read and write is performed against the authenticated cloud API; Windows changes become visible on Android and Android changes become visible on Windows without snapshot mirroring.

## Current verified baseline

- The current Android UI is built around IndexedDB business stores, bootstrap snapshots, and a durable queue/inbox.
- Cloud mode currently uses `mobile-sync-relay`; it does not expose the full Windows REST API.
- The Supabase project currently has relay/auth/device tables, not the complete operational store schema.
- The Windows repository contains the operational PostgreSQL schema and financial business logic.

## Safe migration sequence

1. Port and validate the full operational schema in Supabase, including financial constraints, permissions, audit trails, returns, payments, inventory movements, suppliers, settings, and reporting dependencies.
2. Migrate existing Windows data with stable IDs and verified reconciliation; preserve the source database and all Android pending queue/inbox records.
3. Expose authenticated, tenant-scoped Edge Function APIs for every Android screen and action. Check permissions on the server for every mutation and make financial writes transactional/idempotent.
4. Add realtime change notifications for fast cross-device refresh. Treat notifications as invalidation hints; authoritative data always comes from the API.
5. Change Android reads and writes to the cloud API. Do not fall back to cached business data for sales or edits when disconnected.
6. Retain existing IndexedDB data during transition for rollback and migration reconciliation. Remove business-data stores only after cloud parity, pending-operation resolution, and release acceptance. Keep harmless UI preferences locally.
7. Add explicit offline handling: show disconnected state and block business mutations until reconnection.

## Safety rules

- Never ship a Supabase service-role or secret key in the APK or WebView.
- Never silently discard pending operations, cache rows, relay inbox events, or financial history.
- Never apply a partial bootstrap as if it were complete.
- Never delete IndexedDB stores as part of an early migration step.
- Production deployment and data cutover require separate approval after staging verification.
