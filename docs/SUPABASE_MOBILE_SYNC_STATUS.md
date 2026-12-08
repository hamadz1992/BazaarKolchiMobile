# Supabase Relay: Android integration status

## Current behavior (verified on `main`)

The Android application does **not** currently read from or write to Supabase directly.

- The WebView sends queued mobile operations to the selected Bazaar API with `POST /sync`.
- The WebView downloads the initial snapshot from `GET /mobile/bootstrap` and incremental changes from `GET /mobile/bootstrap?since=...`.
- The incremental cursor is currently a timestamp stored in the WebView's IndexedDB `meta` store (`id='bootstrap'`).
- The JavaScript sync loop runs while the authenticated WebView is active. Its periodic refresh is not a durable Android background worker.
- FCM currently displays a notification; it is not a reliable event transport and does not itself fetch/apply sync events.

The Windows server's Supabase relay worker is the component that appends its local outbox to `public.sync_events` and reads relay events into the local PostgreSQL inbox. Its current relay credentials are a server secret/service-role key.

## Security and architecture constraint

Do not embed `SUPABASE_SECRET_KEY` or `SUPABASE_SERVICE_ROLE_KEY` in the APK, WebView assets, remote configuration, or any client-readable preference. The relay table and RPC are intentionally restricted to `service_role`; granting the Android app that role would expose the entire relay to anyone who extracts the APK.

The existing Android-to-Windows API path can continue to work when the Windows API is reachable. It does not, by itself, provide phone-to-phone synchronization while the shop computer is offline.

## Backend relay contract now implemented (not yet deployed)

The Windows repository now contains a first implementation on branch `feature/supabase-relay-api`:

- Authenticated `POST /api/mobile/relay-token` issues a short-lived HS256 token bound to the Bazaar user, the Windows store identity, the Android device ID, and a snapshot of the user's Bazaar permissions.
- The relay URL is returned by the Windows API from its configured `SUPABASE_URL`; the Android APK does not contain the service-role key.
- `supabase/functions/mobile-sync-relay` validates that token, scopes reads to the claimed store and device, filters pulled event types by readable Bazaar permissions, and appends through the existing idempotent `append_sync_event` RPC.
- The shared signing secret is configured separately on the Windows server and Edge Function. It must never be committed or embedded in Android.
- The function is not deployed yet, and the Windows signing secret is not configured yet.

Backend implementation references:
- Windows branch: `feature/supabase-relay-api`
- Deployment guide: `docs/MOBILE_RELAY_DEPLOYMENT.md`

## Remaining work before enabling direct mobile relay access

The backend contract is a transport foundation, not a complete Android sync client. Android still needs:

1. Integrate the Edge Function using the Bazaar relay token returned by `POST /api/mobile/relay-token`; never include the service-role key in the client.
2. Convert the generic IndexedDB queue into complete typed event envelopes with stable `device_id` and `operation_id`. Do not forward generic `POST /sync` payloads directly.
3. Persist mobile pending operations and a monotonic relay sequence cursor durably. Never clear a pending operation on network failure.
4. Apply inbound events transactionally and idempotently. Stock changes must retain conflict and no-negative-stock rules; a rejected sale must not be partially persisted.
5. Implement a versioned full bootstrap/snapshot protocol for new phones; relay pull currently supports incremental events only.
6. Add durable Android scheduling with WorkManager for retry after connectivity returns, app restarts, and device reboots. FCM may wake/notify only; it must not be the source of truth.
7. Add tests for offline queueing, server/relay outage, process death/restart, duplicate operation IDs, multi-device delivery, cursor recovery, stock conflicts, deletes/tombstones, and interrupted batches.

## Android relay inbox foundation implemented

On `feature/supabase-mobile-sync`, the WebView now has an opt-in relay pull path used by manual Sync:

- Requests a scoped token from the authenticated Windows API at `POST /mobile/relay-token`; token and relay endpoint are stored in IndexedDB metadata, not hard-coded in the APK.
- Uses the returned short-lived Bazaar token to call the Edge Function directly.
- Stores incoming relay event envelopes in a new IndexedDB `relayInbox` object store (database schema version 2).
- Persists the monotonic relay sequence cursor only after every event in the fetched batch has been written to IndexedDB.
- Uses the stable `store_id:operation_id` key to make inbox writes idempotent.
- Pulls on manual sync, login, network recovery, app resume, and every 10 seconds while the foreground WebView is active. A still-valid cached token allows relay pulls when the Windows computer is offline.

### Safe inbound event application

The WebView now applies the following complete snapshot events to the local IndexedDB cache:

- `product.created`, `product.updated`, `product.price_updated`, `product.deleted`
- `customer.created`, `customer.updated`, `customer.activated`, `customer.deactivated`
- `expense.created`, `expense.cancelled`

Each individual cache update and its inbox status are committed in one IndexedDB transaction. Product edits do not overwrite an existing local stock quantity; product deletion is retained as an inactive tombstone. Pending inbox events are resumed at app startup.

Stock adjustments, sales, returns, and customer payments are deliberately stored as `blocked` inbox records and are not applied yet. They require business-specific transactional handlers (including stock sufficiency, sale-item IDs, returns limits, and customer-ledger rebalance). They are not discarded and can be reprocessed after those handlers are implemented. Malformed snapshots are marked `conflict` for inspection.

This is deliberately an inbox-only transport step. It does **not** apply received events to products, customers, sales, inventory, or expenses, and it does not send the existing generic operation queue to Supabase. It also does not run after the WebView process is stopped; durable native WorkManager integration is still pending. Those steps require typed event adapters and transactional entity handlers; claiming otherwise would risk corrupting inventory or losing pending sales.

## Current implementation boundary

Keep Android synchronization on the existing authenticated Bazaar API until typed event conversion, durable inbox application, and bootstrap are implemented and tested. Do not send the existing generic queue payload directly to the relay. Do not add any Supabase service-role key to the APK.

A new phone's first full snapshot is not yet available from the relay; initial bootstrap still requires the Windows API. The relay pull endpoint is incremental only.

## Relevant implementation locations

- `app/src/main/assets/mobile/mobile.js`: API transport, IndexedDB operation queue, timestamp-based bootstrap cursor, periodic foreground refresh.
- `app/src/main/java/com/belma3qoul/pos/MainActivity.kt`: native LAN discovery and authenticated WebView bridge.
- `app/src/main/java/com/belma3qoul/pos/BazaarFirebaseMessagingService.kt`: FCM notification handling only.
- `app/build.gradle.kts`: Android dependencies; WorkManager is not currently included.
