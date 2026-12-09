# Supabase cloud sync and offline operation

## Target

The Android application will use a local database as its immediate read/write store so that core POS workflows remain available without internet. Supabase provides the cloud mirror and relay; Windows PostgreSQL remains the authoritative primary for business records.

## Required behavior

- Bootstrap catalog and permitted business data from the cloud mirror into local storage.
- Persist every offline operation locally before showing it as safely queued.
- Give every operation a stable device ID and operation ID; retries must not duplicate sales, payments, returns, or stock movements.
- Pull canonical events using a durable per-store cursor.
- Send mobile operations through the authenticated relay/Windows processing contract; never write financial tables directly with a service-role key.
- Surface unresolved conflicts and keep later ordered operations blocked until the conflict is resolved.
- Continue local POS operation when internet is unavailable. Sync automatically after reconnection.
- Handle expired device credentials safely. Never embed service-role keys or shared signing secrets in the APK.

## Cloud boundary

The current Supabase relay endpoint is not itself a complete cloud database. The operational mirror is planned in a separate Supabase `app` schema so it cannot collide with relay tables in `public`.

## Release gates

No production sync should be enabled until schema mapping, initial snapshot, idempotency, financial invariants, offline queue durability, credential renewal, and Windows-offline tests pass. Building an APK is a separate release action and is not part of this repository change.
