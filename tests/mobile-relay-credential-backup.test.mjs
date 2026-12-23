import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

test('relay bearer credentials are stored separately from the durable event queue', async () => {
  const worker = await read('app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt');
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const credentialStore = await read('app/src/main/java/com/belma3qoul/pos/RelayCredentialStore.kt');
  assert.match(worker, /RelayCredentialStore\.read\(applicationContext\)/);
  assert.match(worker, /remove\("relay_token"\)\.remove\("relay_url"\)\.remove\("relay_expires_at"\)/);
  assert.match(activity, /remove\("relay_token"\)/);
  assert.match(worker, /fun readProtectedArray[\s\S]*?OfflineDataCipher\.decrypt\(context, "queue", key, stored\)/);
  assert.match(worker, /OfflineDataCipher\.encrypt\(context, "queue", key, value\.toString\(\)\)/);
  assert.match(activity, /RelayCredentialStore\.save\(this@MainActivity, successToken, relayUrl, expiresAt, refreshToken, storeId, deviceId, userId\)/);
  assert.match(activity, /if \(!credentialSaved\) return/);
  assert.match(credentialStore, /EXPECTED_RELAY_HOST = "sfkexloenuyjkofkrktl\.supabase\.co"/);
  assert.match(credentialStore, /parsed\.path in EXPECTED_RELAY_PATHS/);
  assert.ok(credentialStore.includes("/functions/v1/payzina-sync-relay"));
  assert.ok(credentialStore.includes("/functions/v1/mobile-sync-relay"));
  assert.match(credentialStore, /AndroidKeyStore/);
  assert.match(credentialStore, /fun accessToken\(context: Context\): String =\s*read\(context\)\?\.optString\("token"\)\.orEmpty\(\)/);
  assert.doesNotMatch(credentialStore, /putString\("token", token\)/);
  assert.match(activity, /fun getToken\(\): String \{[\s\S]*?if \(!isTrustedOfflineCryptoCall\(\)\) return ""[\s\S]*?return RelayCredentialStore\.accessToken\(this@MainActivity\)[\s\S]*?\}/);
  assert.match(activity, /onCreate\(savedInstanceState: Bundle\?\)[\s\S]*?getSharedPreferences\("auth", MODE_PRIVATE\)\.edit\(\)\.remove\("token"\)/);
  assert.doesNotMatch(activity, /getSharedPreferences\("auth", MODE_PRIVATE\)\.edit\(\)\.putString\("token"/);
  assert.match(credentialStore, /AES\/GCM\/NoPadding/);
  assert.match(credentialStore, /GCMParameterSpec/);
  assert.match(credentialStore, /refreshToken/);
  assert.match(credentialStore, /put\("storeId", storeId\)/);
  assert.match(credentialStore, /put\("deviceId", deviceId\)/);
  assert.match(activity, /fun getRelayCredentials\(\): String/);
  assert.match(activity, /fun refreshRelayCredentials\(\): String/);
  assert.match(activity, /credentials.remove\("refreshToken"\)/);
  assert.match(credentialStore, /fun refresh\(context: Context\): JSONObject\?/);
  assert.match(activity, /refreshToken: String/);
  assert.match(worker, /"action", "refresh"/);
  assert.match(worker, /RelayCredentialStore\.save\(applicationContext, refreshed/);
  assert.match(await read('app/src/main/assets/mobile/mobile.js'), /refreshRelayCredentialOffline/);
  assert.match(await read('app/src/main/assets/mobile/mobile.js'), /window\.AndroidAuth\.refreshRelayCredentials/);
  assert.match(await read('app/src/main/assets/mobile/mobile.js'), /function isTrustedRelayUrl/);
  assert.match(await read('app/src/main/assets/mobile/mobile.js'), /sfkexloenuyjkofkrktl\.supabase\.co/);
  assert.match(await read('app/src/main/assets/mobile/mobile.js'), /delete sanitized\.token/);
  assert.match(await read('app/src/main/assets/mobile/mobile.js'), /relayAccessCredentialMemory/);
  assert.doesNotMatch(await read('app/src/main/assets/mobile/mobile.js'), /refreshToken\)\}/);
  assert.doesNotMatch(worker + activity, /putString\(KEY_TOKEN|putString\(RelaySyncWorker\.KEY_TOKEN/);
});


test('Android relay outbox and inbox are encrypted with the offline data key and migrate legacy JSON', async () => {
  const worker = await read('app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt');
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  assert.match(worker, /fun readProtectedArray/);
  assert.match(worker, /stored\.startsWith\("v2\."\)/);
  assert.match(worker, /if \(!stored\.trimStart\(\)\.startsWith\("\["\)\) return null/);
  assert.match(worker, /OfflineDataCipher\.decrypt\(context, "queue", key, stored\)/);
  assert.match(worker, /OfflineDataCipher\.encrypt\(context, "queue", key, value\.toString\(\)\)/);
  assert.match(worker, /queue_decrypt_failed/);
  assert.match(activity, /protectedArrayValue\(this@MainActivity, RelaySyncWorker\.KEY_QUEUE, queue\)/);
  assert.match(activity, /protectedArrayValue\(this@MainActivity, RelaySyncWorker\.KEY_INBOX, remaining\)/);
  assert.doesNotMatch(worker, /putString\(KEY_QUEUE, queue\.toString\(\)\)/);
  assert.doesNotMatch(worker, /putString\(KEY_INBOX, existing\.toString\(\)\)/);
  assert.doesNotMatch(activity, /putString\(RelaySyncWorker\.KEY_QUEUE, queue\.toString\(\)\)/);
  assert.doesNotMatch(activity, /putString\(RelaySyncWorker\.KEY_INBOX, remaining\.toString\(\)\)/);
});

test('Android WebView reads bearer tokens from native storage without persisting them in browser storage', async () => {
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  assert.match(mobile, /function token\(\)[\s\S]*?window\.AndroidAuth\?\.getToken/);
  assert.match(mobile, /localStorage\.removeItem\(TOKEN_KEY\)/);
  assert.doesNotMatch(mobile, /localStorage\.setItem\(TOKEN_KEY,\s*nativeToken\)/);
  assert.doesNotMatch(activity, /localStorage\.setItem\('bazaar_api_token'/);
  assert.match(activity, /fun getToken\(\): String \{[\s\S]*?if \(!isTrustedOfflineCryptoCall\(\)\) return ""[\s\S]*?return RelayCredentialStore\.accessToken\(this@MainActivity\)[\s\S]*?\}/);
  assert.match(activity, /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(activity, /onReceivedSslError\([\s\S]*?handler\?\.cancel\(\)/);
});

test('Android logout preserves pending outbox events and local IndexedDB data', async () => {
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  assert.match(activity, /fun logout\(\): Boolean/);
  assert.match(activity, /cancelUniqueWork\("bazaar-relay-sync-now"\)/);
  assert.match(activity, /RelaySyncWorker\.KEY_QUEUE/);
  assert.match(activity, /if \(hasPendingEvents\)[\s\S]*?return false/);
  assert.doesNotMatch(activity, /WebStorage\.getInstance\(\)\.deleteAllData\(\)/);
  assert.match(activity, /remove\(RelaySyncWorker\.KEY_INBOX\)/);
  assert.match(mobile, /let localPending;[\s\S]*?localPending=await all\('queue'\)/);
  assert.match(mobile, /nativePending>0/);
  assert.match(mobile, /await syncQueue\(true\)/);
  assert.match(mobile, /window\.AndroidAuth\.logout\(\)/);

});

test('Android cloud backup and device transfer exclude device-bound relay state and credentials', async () => {
  const legacy = await read('app/src/main/res/xml/backup_rules.xml');
  const modern = await read('app/src/main/res/xml/data_extraction_rules.xml');
  assert.match(legacy, /domain="sharedpref" path="bazaar_relay_worker\.xml"/);
  assert.match(legacy, /domain="sharedpref" path="bazaar_relay_credentials\.xml"/);
  assert.match(legacy, /domain="sharedpref" path="auth\.xml"/);
  assert.match(legacy, /domain="sharedpref" path="bazaar_offline_data_key\.xml"/);
  assert.match(legacy, /domain="root" path="app_webview\//);
  assert.match(modern, /<cloud-backup>[\s\S]*?domain="sharedpref" path="bazaar_relay_worker\.xml"[\s\S]*?domain="sharedpref" path="bazaar_relay_credentials\.xml"[\s\S]*?domain="sharedpref" path="auth\.xml"[\s\S]*?domain="root" path="app_webview\//);
  assert.match(modern, /<device-transfer>[\s\S]*?domain="sharedpref" path="bazaar_relay_worker\.xml"[\s\S]*?domain="sharedpref" path="bazaar_relay_credentials\.xml"[\s\S]*?domain="sharedpref" path="auth\.xml"[\s\S]*?domain="root" path="app_webview\//);
});

test('mobile sync CI runs on the active mirror branch without producing an APK', async () => {
  const workflow = await read('.github/workflows/mobile-sync-ci.yml');
  assert.match(workflow, /feature\/supabase-mobile-cloud-mirror/);
  assert.match(workflow, /node --test tests\/\*\.test\.mjs/);
  assert.match(workflow, /testDebugUnitTest/);
  assert.doesNotMatch(workflow, /assembleDebug|upload-artifact|app-debug\.apk/);
});

test('Android cloud settings are pinned to Supabase and ignore legacy tunnel URLs', async () => {
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const html = await read('app/src/main/assets/mobile/index.html');
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  assert.match(activity, /return "\$CLOUD_RELAY_URL\/api"/);
  assert.match(activity, /remove\(CLOUD_API_URL_KEY\)/);
  assert.match(mobile, /SUPABASE_RELAY_API_BASE='https:\/\/sfkexloenuyjkofkrktl\.supabase\.co\/functions\/v1\/payzina-sync-relay\/api'/);
  assert.doesNotMatch(html, /id="cloudApiInput"/);
});


test('IndexedDB records are AES-GCM encrypted by a device-bound Android Keystore key', async () => {
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const cipher = await read('app/src/main/java/com/belma3qoul/pos/OfflineDataCipher.kt');
  assert.match(cipher, /AndroidKeyStore/);
  assert.match(cipher, /AES\/GCM\/NoPadding/);
  assert.match(cipher, /\.setKeySize\(256\)/);
  assert.match(cipher, /updateAAD\(aad\(storeName, recordId\)\)/);
  assert.match(cipher, /fun deleteKey\(context: android\.content\.Context\)/);
  assert.match(activity, /fun encryptOfflineRecord\(/);
  assert.match(activity, /fun decryptOfflineRecord\(/);
  assert.match(activity, /fun clearOfflineDataKey\(\): Boolean/);
  assert.match(activity, /isTrustedOfflineCryptoCall\(\)/);
  assert.match(mobile, /IDBObjectStore\.prototype\.put/);
  assert.match(mobile, /IDBRequest\.prototype,'result'/);
  assert.match(mobile, /refusing plaintext IndexedDB write/);
  assert.match(mobile, /migrateLegacyOfflineRecords/);
  assert.match(mobile, /offline-encryption-v1/);
  assert.match(mobile, /clearOfflineDataKey/);
});

test('offline encryption covers every mobile IndexedDB store and preserves the stable record key only', async () => {
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  const cipher = await read('app/src/main/java/com/belma3qoul/pos/OfflineDataCipher.kt');
  const stores = ['queue','products','customers','sales','debtors','expenses','favorites','meta','catalog','settings','inventoryMovements','inventoryHistory','relayInbox','customerPayments','returns'];
  for (const store of stores) {
    assert.match(mobile, new RegExp(`['"]${store}['"]`));
    assert.match(cipher, new RegExp(`"${store}"`));
  }
  assert.match(mobile, /\{id,__bazaar_encrypted_v1:true,payload:ciphertext\}/);
  assert.match(mobile, /legacyRows=rawRows\.filter/);
});

test('mobile logout preserves the encrypted offline database and fails closed on queue read errors', async () => {
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  const start = mobile.indexOf("if($('logoutBtn')) $('logoutBtn').onclick=async()=>{");
  const end = mobile.indexOf('// إصلاح 1:', start);
  assert.ok(start >= 0 && end > start);
  const handler = mobile.slice(start, end);
  assert.match(handler, /try\{localPending=await all\('queue'\)\}[\s\S]*?catch\{[\s\S]*?return;/);
  assert.match(handler, /window\.AndroidAuth\.logout\(\)/);
  assert.match(handler, /if\(loggedOut===false\)[\s\S]*?return;/);
  assert.doesNotMatch(handler, /clearOfflineDatabaseForLogout|clearOfflineDataKey|indexedDB\.deleteDatabase/);
  assert.doesNotMatch(handler, /all\('queue'\)\.catch\(\(\)=>\[\]\)/);
  const drawerLogout = mobile.slice(mobile.indexOf("if(e.target.closest('#moreLogoutBtn'))"), mobile.indexOf("\n    }", mobile.indexOf("if(e.target.closest('#moreLogoutBtn'))")));
  assert.match(drawerLogout, /\$\('logoutBtn'\)\?\.click\(\)/);
  assert.doesNotMatch(drawerLogout, /localStorage\.removeItem|location\.reload/);
});

test('offline records use a wrapped data key and still read v1 records', async () => {
  const cipher = await read('app/src/main/java/com/belma3qoul/pos/OfflineDataCipher.kt');
  assert.match(cipher, /"v2\." \+ Base64/);
  assert.match(cipher, /parts\[0\] != "v1" && parts\[0\] != "v2"/);
  assert.match(cipher, /if \(parts\[0\] == "v2"\) dataKey\(context\) else secretKey\(\)/);
  assert.match(cipher, /if \(wrapped == null\)/);
  for (const file of ['backup_rules.xml', 'data_extraction_rules.xml']) {
    assert.match(await read(`app/src/main/res/xml/${file}`), /bazaar_offline_data_key\.xml/);
  }
});


test('stale concurrent relay responses cannot erase a refreshed or newly logged-in session', async () => {
  const store = await read('app/src/main/java/com/belma3qoul/pos/RelayCredentialStore.kt');
  const worker = await read('app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt');
  assert.match(store, /fun invalidateIfMatches/);
  assert.match(store, /current.optString\("token"\) == expected.optString\("token"\)/);
  assert.match(store, /current.optString\("refreshToken"\) == expected.optString\("refreshToken"\)/);
  assert.match(store, /@Synchronized\s+fun save/);
  assert.match(store, /@Synchronized\s+fun read/);
  assert.match(worker, /invalidateIfMatches\(applicationContext, attemptedCredentials\)/);
  assert.match(worker, /stale_reauth_response_ignored/);
  assert.doesNotMatch(worker, /RelayCredentialStore\.logout\(applicationContext\)/);
});

test('startup reads the device re-approval flag from relay-worker preferences', async () => {
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  assert.match(activity, /getSharedPreferences\(RelaySyncWorker\.PREFS, MODE_PRIVATE\)[\s\S]{0,180}getBoolean\(RelaySyncWorker\.KEY_DEVICE_REAUTH_REQUIRED, false\)/);
});

test('sensitive WebView bridge functions reject calls from untrusted origins', async () => {
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const guarded = (name) => {
    const start = activity.indexOf(`fun ${name}(`);
    assert.ok(start >= 0, `${name} must exist`);
    const body = activity.slice(start, start + 400);
    assert.match(body, /if \(!isTrustedOfflineCryptoCall\(\)\) return/, `${name} must check the trusted origin first`);
  };
  guarded('getToken');
  guarded('saveRelayCredentials');
  guarded('getRelayCredentials');
});


test('QR enrollment cannot be overridden by an overlapping stale signing attempt', async () => {
  const store = await read('app/src/main/java/com/belma3qoul/pos/RelayCredentialStore.kt');
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const worker = await read('app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt');
  assert.match(worker, /KEY_PAIRING_IN_PROGRESS = "relay_pairing_in_progress"/);
  assert.match(activity, /putBoolean\(RelaySyncWorker\.KEY_PAIRING_IN_PROGRESS, true\)/);
  assert.match(activity, /remove\(RelaySyncWorker\.KEY_PAIRING_IN_PROGRESS\)/);
  assert.match(store, /if \(prefs\.getBoolean\(RelaySyncWorker.KEY_PAIRING_IN_PROGRESS, false\)\) return null/);
  assert.match(store, /val sameSession = current\.optString\("token"\)[\s\S]*?if \(!sameSession \|\| prefs\.getBoolean/);
  assert.match(activity, /credentialDeviceId\.isNotBlank\(\) && enrolledDeviceId == credentialDeviceId/);
});
