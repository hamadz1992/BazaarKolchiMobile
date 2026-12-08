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

## Required design before implementing direct mobile relay access

A secure mobile relay endpoint/authorization contract must be agreed and implemented before changing the client transport:

1. Preserve Bazaar authentication as the identity provider. Supabase must not become the app's identity provider.
2. Authenticate each device and authorize every request against its `store_id` and user permissions. Never trust a client-supplied store ID without server-side membership validation.
3. Provide a narrowly scoped server-side relay API (for example, Supabase Edge Functions or an equivalent trusted service) that validates Bazaar-issued credentials and performs relay operations with server-held secrets.
4. Support append with stable `device_id` and `operation_id`, and pull with a durable per-store relay sequence cursor. A timestamp cursor is not a substitute for the relay's monotonic sequence.
5. Persist mobile pending operations locally until the server confirms the same operation as applied or an idempotent duplicate. Network failure must never clear the queue.
6. Apply inbound events transactionally and idempotently. Stock changes must retain the Windows processor's conflict and no-negative-stock rules; a rejected sale must not be partially persisted.
7. Add durable Android scheduling with WorkManager for retry after connectivity returns, app restarts, and device reboots. FCM may wake/notify only; it must not be the source of truth.
8. Add tests for offline queueing, server/relay outage, process death/restart, duplicate operation IDs, multi-device delivery, cursor recovery, stock conflicts, deletes/tombstones, and interrupted batches.

## Current implementation boundary

Until the trusted relay API and its Bazaar-auth validation contract exist, keep Android synchronization on the existing authenticated Bazaar API. Do not add a Supabase URL/key to the APK and do not create a client-side path that bypasses store/user authorization.

## Relevant implementation locations

- `app/src/main/assets/mobile/mobile.js`: API transport, IndexedDB operation queue, timestamp-based bootstrap cursor, periodic foreground refresh.
- `app/src/main/java/com/belma3qoul/pos/MainActivity.kt`: native LAN discovery and authenticated WebView bridge.
- `app/src/main/java/com/belma3qoul/pos/BazaarFirebaseMessagingService.kt`: FCM notification handling only.
- `app/build.gradle.kts`: Android dependencies; WorkManager is not currently included.
