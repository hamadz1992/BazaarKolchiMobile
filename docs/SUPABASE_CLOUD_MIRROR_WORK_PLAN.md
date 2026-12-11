# Android cloud mirror and offline sync — verified implementation status

## Authority and identity

- Windows PostgreSQL remains the canonical business and financial source of truth.
- Supabase is a relay/mirror, not the canonical financial database or identity provider.
- Android keeps its local IndexedDB cache for offline UI operation.
- This phase has one local application user. Do not add employee management or Supabase Auth staff identities.
- Device identity/authorization is separate from local actor attribution. Never replicate password hashes or local sessions.

## Implemented in the current branch

- Relay credentials (short-lived access JWT, rotating refresh secret, endpoint, expiry, store ID and device ID) are encrypted together using AES-GCM with an Android Keystore key.
- The relay credential SharedPreferences file is excluded from cloud backup and device transfer; the durable event queue is not excluded.
- Legacy plaintext bearer-token preference keys are purged.
- Relay URLs are pinned to the configured Supabase project host and exact Edge Function path before use.
- Android requests an access credential from the authenticated Windows API when available. It can rotate the device refresh credential directly through the Supabase Edge Function while Windows is offline.
- Refresh secrets do not cross the JavaScript bridge; the native Android layer performs the refresh request and persists the rotated credentials.
- The WebView IndexedDB queue remains the durable business-operation record. For Android relay delivery, WebView now hands typed envelopes to the native WorkManager outbox and does not issue a competing direct HTTP append; the IndexedDB row remains pending until the native worker confirms the relay append and its ACK is imported. This serializes Android network sending through one native sender and prevents WebView/WorkManager append races.
- The native WorkManager outbox/inbox and IndexedDB business queue/cursor are still separate durable stores. The handoff is idempotent by stable operation ID, but there is not yet one transactional outbox/inbox/cursor database. Cursor ownership and crash-safe migration of pending operations remain release blockers.
- Inbound relay envelopes are persisted in IndexedDB before cursor advancement. Supported event application is transactional with inbox status. Unsupported or financially incomplete events remain blocked/conflicted rather than being silently skipped.
- Android applies the revisioned sale-update contract only after validating before/after sale, stock and customer-ledger state. A new device does not start incremental relay pull without a complete historical bootstrap cursor.

## Verified automated checks

Latest observed GitHub Actions run on this branch:
- Mobile Sync CI run `48388110775`, commit `38b8077ed80d59845a44c30d05f0ff6a2158e86e`: completed successfully.
- Node mobile relay contract tests passed.
- Android Gradle unit-test task `testDebugUnitTest` passed. CI deliberately does not assemble or publish an APK.

Backend branch `feature/supabase-operational-mirror`:
- PostgreSQL CI run `48386522351`, commit `50bd801a`: completed successfully.
- Fresh migrations, financial integration tests, sync integration tests, relay/mirror migration security tests, unit/security checks and Edge Function type checks passed in CI's isolated environment.

These CI results verify automated repository tests only. They do not prove live Supabase deployment, a real-device test, or end-to-end multi-device shop operation.

## Remaining release blockers

1. Select and implement one authoritative durable Android outbox/inbox/cursor owner, including safe migration of pending operations from both existing stores. Do not rely on deduplication as a substitute for queue ownership.
2. Finish and exercise complete event coverage for every offline operation the UI permits. Events that are unsupported must stay queued and visibly blocked; they must not be dropped as successful.
3. Complete coordinated first-device snapshot/bootstrap and historical baselines for sales, payments, allocations, returns and stock movements. Do not seed a relay cursor from a partial or timestamp-only snapshot.
4. Verify device revocation and permission changes, including how existing device refresh credentials are invalidated after a local user permission change.
5. Run disposable end-to-end tests covering Windows offline, Supabase outage, airplane mode, process death, reboot, duplicate/out-of-order delivery, simultaneous WebView/WorkManager execution, refresh response loss/replay, multi-device conflicts and snapshot interruption.
6. Run a staging rollout with the exact Supabase migrations, Edge Function and Windows environment configuration. Production data import remains a separate, explicitly approved operation.

## Rollout boundary

- The refresh migration and Edge Function changes are committed but are not deployed to the linked live Supabase project.
- The operational `app` schema is still a restricted foundation; it does not yet contain the complete operational business mirror or production business rows.
- The shop PostgreSQL schema has not been modified by these repository changes.
- No production data has been uploaded.
- No APK has been built or published.
- Do not enable production cloud sync until all release blockers above pass in staging and the operator explicitly approves rollout.
