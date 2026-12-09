# Android cloud mirror and offline sync — work plan

## Existing baseline

The app is a WebView-based Android POS with IndexedDB stores and a relay inbox foundation. The current RelaySyncWorker persists a JSON outbox/inbox in SharedPreferences and periodically sends/pulls relay envelopes when a token is available. The WebView also has its own IndexedDB sync state. These two persistence paths must be reconciled into one authoritative durable queue/cursor contract before production sync is enabled. The relay bearer token, rotating refresh token, URL, expiry, store ID, and device ID are now encrypted together with a device-bound AES-GCM key in Android Keystore. The ciphertext is stored in a separate SharedPreferences file (`bazaar_relay_credentials`), and Android cloud-backup/device-transfer rules exclude that file while preserving the durable event queue. Legacy plaintext token fields from older app versions are purged. A restored device must obtain a fresh credential because its Keystore key is not transferred. The relay Edge Function now has a device-scoped refresh action; Android's WebView and WorkManager can rotate the credential while Windows is offline. Rotation uses a single-use hash and a two-minute idempotent retry window. This code requires the new Supabase migration and Edge Function deployment before it can work against the live project.

## Current identity scope

The current deployment has one local application user and no employees. Do not add employee management, employee accounts, or Supabase Auth staff identities in this phase. Device identity and device authorization remain separate from the local user's business attribution. Keep any actor identifier minimal and never embed local password hashes or signing secrets in the APK.

## Target behavior

- Android local storage is the immediate read/write source for the phone UI and remains usable without internet.
- Supabase provides cloud availability and a mirror, but the APK never receives direct service-role access.
- Windows PostgreSQL remains the authoritative source for canonical financial records.
- The app can pull permitted catalog/customer/business data from the cloud while Windows is offline.
- Offline operations are durably queued with stable device_id and operation_id before being acknowledged to the UI.
- Retries, app restarts, reboots, and multiple devices cannot duplicate sales, payments, returns, allocations, or stock movements.
- Conflict and rejected-operation states are visible; dependent later events do not silently skip an unresolved financial conflict.

## Required implementation work

1. Define one durable queue and cursor contract; avoid split-brain between SharedPreferences and IndexedDB. The credential-file backup exclusion is in place, but it does not solve the queue/cursor split.
2. Implement full versioned bootstrap from the cloud mirror, including a consistent snapshot cursor and historical baselines for returns, stock movements, and customer-payment allocations.
3. Implement typed outbound events and schema-version validation. Generic `POST /sync` bodies must not be forwarded as relay envelopes.
4. Complete sale revision and payment-allocation event contracts; financial changes must not be represented by incomplete snapshots.
5. Apply inbound events transactionally to local IndexedDB with idempotency, tombstones, and sequence/cursor validation.
6. Add secure device-token renewal that remains valid when Windows is offline; no shared signing secret or service-role key may ship in the APK. The existing relay JWT lifetime cap of 24 hours is not a durable offline renewal design.
7. Use WorkManager for durable retry after connectivity returns, app restarts, and device reboots. FCM is only a wake-up hint, not the source of truth. WorkManager now renews short-lived access credentials through the Supabase relay when Windows is offline. Device revocation, permission refresh after a role change, and staging verification remain open.
8. Test airplane mode, Windows-offline mode, cloud outage, process death, duplicate delivery, out-of-order delivery, multi-device writes, token expiry, interrupted bootstrap, and local restore.

## Release gates

Do not report sync as enabled until:
- the operational mirror schema and RLS are deployed and tested in staging;
- one durable Android queue/cursor is selected and migration from the existing split state is safe;
- snapshot bootstrap and historical financial baselines reconcile;
- token renewal/revocation works without Windows connectivity;
- all offline, duplicate, out-of-order, multi-device, restart, and restore tests pass.

## Safety

Do not report sync as enabled until all release gates pass. Do not build an APK as part of this work unless separately requested.
