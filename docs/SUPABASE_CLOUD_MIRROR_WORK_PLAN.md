# Android cloud mirror and offline sync — work plan

## Existing baseline

The app is a WebView-based Android POS with IndexedDB stores and a relay inbox foundation. The current RelaySyncWorker persists a JSON outbox/inbox in SharedPreferences and periodically sends/pulls relay envelopes when a token is available. The WebView also has its own IndexedDB sync state.

## Target behavior

- Android local storage is the immediate read/write source for the phone UI and remains usable without internet.
- Supabase provides cloud availability and a mirror, but does not grant the APK direct service-role access.
- Windows PostgreSQL remains the authoritative source for canonical financial records.
- The app can pull permitted catalog/customer/business data from the cloud while Windows is offline.
- Offline operations are durably queued with stable device_id and operation_id before being acknowledged to the UI.
- Retries, app restarts, reboots, and multiple devices cannot duplicate sales, payments, returns, allocations, or stock movements.
- Conflict and rejected-operation states are visible; dependent later events do not silently skip an unresolved financial conflict.

## Required implementation work

1. Define one durable queue and cursor contract; avoid split-brain between SharedPreferences and IndexedDB.
2. Implement full versioned bootstrap from the cloud mirror, including a consistent snapshot cursor and historical baselines for returns, stock movements, and customer-payment allocations.
3. Implement typed outbound events and schema-version validation. Generic `POST /sync` bodies must not be forwarded as relay envelopes.
4. Complete sale revision and payment-allocation event contracts; financial changes must not be represented by incomplete snapshots.
5. Apply inbound events transactionally to local IndexedDB with idempotency, tombstones, and sequence/cursor validation.
6. Add secure device-token renewal that remains valid when Windows is offline; no shared signing secret or service-role key may ship in the APK.
7. Use WorkManager for durable retry after connectivity returns, app restarts, and device reboots. FCM is only a wake-up hint, not the source of truth.
8. Test airplane mode, Windows-offline mode, cloud outage, process death, duplicate delivery, out-of-order delivery, multi-device writes, token expiry, interrupted bootstrap, and local restore.

## Safety

Do not report sync as enabled until all release gates pass. Do not build an APK as part of this work unless separately requested.
