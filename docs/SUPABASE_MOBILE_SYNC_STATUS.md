# Supabase Relay: Android integration status

## Existing Android sync behavior (baseline)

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

## Backend relay contract (deployed)

The Windows repository now contains a first implementation on branch `feature/supabase-relay-api`:

- Authenticated `POST /api/mobile/relay-token` issues a short-lived HS256 token bound to the Bazaar user, the Windows store identity, the Android device ID, and a snapshot of the user's Bazaar permissions.
- The relay URL is returned by the Windows API from its configured `SUPABASE_URL`; the Android APK does not contain the service-role key.
- `supabase/functions/mobile-sync-relay` validates that token, scopes reads to the claimed store and device, filters pulled event types by readable Bazaar permissions, and appends through the existing idempotent `append_sync_event` RPC.
- The shared signing secret is configured separately on the Windows server and Edge Function. It must never be committed or embedded in Android.
- As of 2026-12-19 the function is deployed on the BazaarKolchi-Relay project (`mobile-sync-relay`, version 52, status ACTIVE).
- Whether the Windows signing secret is configured on the Windows server is not asserted here; confirm it on that machine.
- Pending, not deployed: recording phone activity in `cloud_devices.last_seen_at` on each authenticated request (used by the desktop Telegram watchdog).

Backend implementation references:
- Windows branch: `feature/supabase-relay-api`
- Deployment guide: `docs/MOBILE_RELAY_DEPLOYMENT.md`

## Remaining work

1. Convert the existing generic IndexedDB queue into complete typed outbound event envelopes with stable `device_id` and `operation_id`; do not forward generic `POST /sync` payloads directly.
2. Implement a revisioned before/after event contract for `sale.updated`; the current server deliberately emits an unsafe incomplete snapshot for this event, so Android keeps it blocked. Add invoice-level customer-payment allocation history if offline invoice-by-invoice debt views are required.
3. Add a versioned full bootstrap/snapshot protocol for new phones, including a relay high-water cursor plus historical return, stock-movement, and customer-payment baselines; relay pull currently supports incremental events only.
4. Add durable Android scheduling with WorkManager for retry after connectivity returns, app restarts, and device reboots. FCM may wake/notify only; it must not be the source of truth.
5. Add tests for offline queueing, server/relay outage, process death/restart, duplicate operation IDs, multi-device delivery, cursor recovery, stock conflicts, deletes/tombstones, and interrupted batches.

## Android relay inbox foundation implemented

On `feature/supabase-mobile-sync`, the WebView now has an opt-in relay pull path used by manual Sync:

- Requests a scoped token from the authenticated Windows API at `POST /mobile/relay-token`; token and relay endpoint are stored in IndexedDB metadata, not hard-coded in the APK.
- Uses the returned short-lived Bazaar token to call the Edge Function directly.
- Stores incoming relay event envelopes in a new IndexedDB `relayInbox` object store (database schema version 3, with `customerPayments` and `returns` stores).
- Persists the monotonic relay sequence cursor only after every event in the fetched batch has been written to IndexedDB.
- Uses the stable `store_id:operation_id` key to make inbox writes idempotent.
- Pulls on manual sync, login, network recovery, app resume, and every 10 seconds while the foreground WebView is active. A still-valid cached token allows relay pulls when the Windows computer is offline.

### Safe inbound event application

The WebView now applies the following event families to the local IndexedDB cache:

- `product.created`, `product.updated`, `product.price_updated`, `product.deleted`
- `customer.created`, `customer.updated`, `customer.activated`, `customer.deactivated`
- `expense.created`, `expense.cancelled`
- `stock.adjusted` (validated signed quantity and stable movement ID)
- `sale.created`, including validated sale-generated customer-payment snapshots
- `sale.cancelled` (restores stock once, removes sale-generated payments, rejects sales with returns)
- `return.created` and `product.returned` (validates sale-item identity and remaining returnable quantity before restoring stock)
- `customer_payment.created`, `customer_payment.updated`, `customer_payment.deleted` (updates the local customer balance and keeps a local payment record)

Each individual cache update and its inbox status are committed in one IndexedDB transaction. Product edits do not overwrite an existing local stock quantity; product deletion is retained as an inactive tombstone. Pending inbox events are resumed at app startup.

Stock adjustments (`stock.adjusted`) and cash sales (`sale.created`) are now applied in IndexedDB transactions spanning the affected products, sale/inventory-movement records, and inbox status. A stock adjustment requires a stable movement ID and is rejected if it would make stock negative. A sale requires stable sale-item IDs, all referenced products/customer to exist, a unique invoice number, and sufficient stock for every product line; all quantities are validated before any stock decrement or sale write. Duplicate movement IDs are checked against their original product/type/quantity. Sale-generated customer payments are stored and reflected in the local aggregate debtor balance. Manual customer payment create/update/delete events are also handled. Invoice-by-invoice payment allocations are not stored in the Android cache, so detailed offline allocation views are not yet equivalent to Windows. Malformed or conflicting snapshots are retained with a `conflict` status; no pending event is deleted.

Inbound relay processing now applies product, customer, expense, stock, supported sale, sale cancellation, return, and customer-payment events in IndexedDB transactions. Unsupported or incomplete events remain visible as `blocked` or `conflict` and are not deleted. The existing generic outbound operation queue is still not sent to Supabase. The foreground WebView polling also stops with the process; durable native WorkManager integration remains pending.

## Current implementation boundary

Keep existing outbound Android writes on the authenticated Bazaar API until typed event conversion is implemented and tested. Relay inbound application is enabled only for the explicitly listed safe event families. `sale.updated` remains blocked because the server event lacks a revisioned before/after financial and inventory snapshot. Do not send the existing generic queue payload directly to the relay. Do not add any Supabase service-role key to the APK.

A new phone's first full snapshot is not yet available from the relay; initial bootstrap still requires the Windows API. The relay pull endpoint is incremental only. Until a coordinated bootstrap/high-water cursor and historical ledger baseline exist, a brand-new device must not be treated as having a complete historical relay baseline.

## Relevant implementation locations

- `app/src/main/assets/mobile/mobile.js`: API transport, IndexedDB operation queue, timestamp-based bootstrap cursor, periodic foreground refresh.
- `app/src/main/java/com/belma3qoul/pos/MainActivity.kt`: native LAN discovery and authenticated WebView bridge.
- `app/src/main/java/com/belma3qoul/pos/BazaarFirebaseMessagingService.kt`: FCM notification handling only.
- `app/build.gradle.kts`: Android dependencies; WorkManager is not currently included.


### Windows historical snapshot payload now available

The Windows API now serves a historical baseline from one PostgreSQL
`REPEATABLE READ, READ ONLY` transaction. Android's full-bootstrap cache
persists the returned `returns`, `customerPayments`, and
`inventoryMovements` datasets as well as the existing core stores. Sale items
and return items are embedded in their parent records; customer payment
allocation rows are embedded in payment records.

This improves the local historical cache, but it does not unlock first relay
pull: Windows currently returns `relaySnapshot.complete=false` because the
outbox-to-relay high-water barrier is not yet guaranteed. Android must continue
to hold the first relay cursor until the backend supplies a verified complete
snapshot marker and matching relay sequence.

## Coordinated historical bootstrap: Android safety gate

A first-time Android relay pull is now **held** unless the Windows bootstrap response includes a verified coordinated snapshot marker. This is intentional: the existing timestamp-based `/mobile/bootstrap` response does not include the complete financial/inventory baseline or a relay sequence watermark, so replaying old `sale.created`, `return.created`, or stock events over its current stock values can double-apply inventory and ledger effects.

The Android client accepts a first relay baseline only when the bootstrap response includes all of the following:

- `relaySnapshot.version === 1`
- `relaySnapshot.complete === true`
- A non-empty `relaySnapshot.storeId`
- A non-negative safe-integer `relaySnapshot.sequence`
- Complete arrays for `products`, `customers`, `sales`, `expenses`, `returns`, `customerPayments`, and `inventoryMovements`

After the ordinary snapshot cache has been written, the client stores that sequence as its initial relay cursor and records the store identity. It refuses to use a cursor belonging to another store. Existing devices with an already-persisted relay cursor continue from that cursor; routine snapshot refreshes do not reset or jump the cursor.

### Required Windows/relay implementation before new-device sync can start

The Windows API currently returns only products, customers, sales, debtors, expenses, favorites, and a timestamp. It does **not** yet return the arrays or `relaySnapshot` marker listed above. Therefore new devices will remain on their local/API snapshot and will not consume relay events until the backend contract is implemented. This is a safety hold, not a completed bootstrap rollout.

The backend must provide a genuinely coordinated cut, not simply read the current relay maximum after or before an unrelated PostgreSQL query. Required properties:

1. Establish a per-store bootstrap barrier/watermark that orders all business transactions against relay event creation. A transaction committed before the barrier must be represented in the snapshot; a transaction committed after it must have a relay sequence greater than the returned watermark.
2. Read the complete baseline from one consistent PostgreSQL snapshot, including sale items, active and cancelled/returned sale status, return headers/items, customer payments and allocation/settlement state, stock movements, products, customers, expenses and tombstones/deletions.
3. Return `relaySnapshot: { version: 1, complete: true, storeId, sequence, createdAt }` only after every required dataset has been read successfully from that same cut. If any dataset is permission-filtered, truncated, or unavailable, do not set `complete: true`.
4. Preserve stable business IDs and tombstones. Do not infer missing rows as deletions unless the snapshot explicitly declares a complete dataset.
5. Keep the snapshot barrier short and bounded; page large datasets using a snapshot/session identifier so every page belongs to the same cut. Expired or interrupted sessions must restart safely without advancing the device cursor.
6. Ensure events appended after the barrier remain pullable with `after=sequence`; do not prune relay history needed by devices that have not completed bootstrap.
7. Add integration tests for writes concurrent with snapshot creation, interruption between pages, duplicate bootstrap, return/payment history, deletions, and restart after the final page but before cursor persistence.

Until these backend guarantees and tests exist, do not manually seed a relay cursor, reset a device cursor to zero, or enable historical event replay for a new phone.


## Catalog relay events

The Android relay inbox now recognizes `category.created/updated/deactivated`
and `unit.created/updated/deactivated`. It applies each complete catalog row
inside the same IndexedDB transaction that marks the inbox event applied, and
updates the cached `catalog` record used by product forms and catalog screens.
Malformed or unknown catalog events remain blocked/conflicted rather than
advancing through an unsafe partial update.

Windows Excel imports now emit ordered category/unit events, product metadata
events, and separate stock-movement events. New imported products are seeded
with zero stock in the metadata event when an opening-stock movement follows,
preventing the initial quantity from being applied twice. Android applies the
stock movement through its existing non-negative, movement-ID-idempotent path.


## Remaining sale-update safety gate

The Android relay inbox deliberately does not apply `sale.updated`. It retains
that event as blocked/conflict until the Windows producer publishes a complete
revision contract covering before/after sale items, stock deltas, generated
customer payments, and customer allocation/debt effects. Applying a sale row
without those effects could silently corrupt stock or customer balances.

Catalog events now also refresh the visible catalog-management list and
product-form category/unit selectors after their IndexedDB transaction commits.


### Android source-contract test

A Node.js source-contract test was added at
`tests/mobile-relay-catalog-contract.test.mjs`. Run it from the Android
repository root with:

```sh
node --test tests/mobile-relay-catalog-contract.test.mjs
```

It checks catalog event recognition, atomic IndexedDB catalog/inbox updates,
deactivation behavior, UI refresh, and the deliberate `sale.updated` fail-closed
path. This is a static contract test, not an Android emulator or device test.
