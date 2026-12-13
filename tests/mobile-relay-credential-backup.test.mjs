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
  assert.match(worker, /prefs\.getString\(KEY_QUEUE, "\[\]"\)/);
  assert.match(activity, /RelayCredentialStore\.save\(this@MainActivity, successToken, relayUrl, expiresAt, refreshToken, storeId, deviceId, userId\)/);
  assert.match(activity, /if \(!credentialSaved\) return/);
  assert.match(credentialStore, /EXPECTED_RELAY_HOST = "sfkexloenuyjkofkrktl\.supabase\.co"/);
  assert.match(credentialStore, /parsed\.path == EXPECTED_RELAY_PATH/);
  assert.match(credentialStore, /AndroidKeyStore/);
  assert.match(credentialStore, /fun accessToken\(context: Context\): String =\s*read\(context\)\?\.optString\("token"\)\.orEmpty\(\)/);
  assert.doesNotMatch(credentialStore, /putString\("token", token\)/);
  assert.match(activity, /fun getToken\(\): String = RelayCredentialStore\.accessToken\(this@MainActivity\)/);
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

test('Android WebView reads bearer tokens from native storage without persisting them in browser storage', async () => {
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  assert.match(mobile, /function token\(\)[\s\S]*?window\.AndroidAuth\?\.getToken/);
  assert.match(mobile, /localStorage\.removeItem\(TOKEN_KEY\)/);
  assert.doesNotMatch(mobile, /localStorage\.setItem\(TOKEN_KEY,\s*nativeToken\)/);
  assert.doesNotMatch(activity, /localStorage\.setItem\('bazaar_api_token'/);
  assert.match(activity, /fun getToken\(\): String = RelayCredentialStore\.accessToken\(this@MainActivity\)/);
  assert.match(activity, /MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(activity, /onReceivedSslError\([\s\S]*?handler\?\.cancel\(\)/);
});

test('Android logout preserves pending outbox events and clears prior-user WebView storage after drain', async () => {
  const activity = await read('app/src/main/java/com/belma3qoul/pos/MainActivity.kt');
  const mobile = await read('app/src/main/assets/mobile/mobile.js');
  assert.match(activity, /fun logout\(\): Boolean/);
  assert.match(activity, /cancelUniqueWork\("bazaar-relay-sync-now"\)/);
  assert.match(activity, /RelaySyncWorker\.KEY_QUEUE/);
  assert.match(activity, /if \(hasPendingEvents\)[\s\S]*?return false/);
  assert.match(activity, /WebStorage\.getInstance\(\)\.deleteAllData\(\)/);
  assert.match(activity, /remove\(RelaySyncWorker\.KEY_INBOX\)/);
  assert.match(mobile, /const localPending=await all\('queue'\)/);
  assert.match(mobile, /nativePending>0/);
  assert.match(mobile, /await syncQueue\(true\)/);
  assert.match(mobile, /window\.AndroidAuth\.logout\(\)/);
  assert.match(mobile, /indexedDB\.deleteDatabase\(DB_NAME\)/);
});

test('Android cloud backup and device transfer exclude relay and legacy auth preferences', async () => {
  const legacy = await read('app/src/main/res/xml/backup_rules.xml');
  const modern = await read('app/src/main/res/xml/data_extraction_rules.xml');
  assert.match(legacy, /domain="sharedpref" path="bazaar_relay_credentials\.xml"/);
  assert.match(legacy, /domain="sharedpref" path="auth\.xml"/);
  assert.match(legacy, /domain="root" path="app_webview\//);
  assert.match(modern, /<cloud-backup>[\s\S]*?domain="sharedpref" path="bazaar_relay_credentials\.xml"[\s\S]*?domain="sharedpref" path="auth\.xml"[\s\S]*?domain="root" path="app_webview\//);
  assert.match(modern, /<device-transfer>[\s\S]*?domain="sharedpref" path="bazaar_relay_credentials\.xml"[\s\S]*?domain="sharedpref" path="auth\.xml"[\s\S]*?domain="root" path="app_webview\//);
  assert.doesNotMatch(legacy, /bazaar_relay_worker\.xml/);
  assert.doesNotMatch(modern, /bazaar_relay_worker\.xml/);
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
  assert.match(mobile, /SUPABASE_RELAY_API_BASE='https:\/\/sfkexloenuyjkofkrktl\.supabase\.co\/functions\/v1\/mobile-sync-relay\/api'/);
  assert.doesNotMatch(html, /id="cloudApiInput"/);
});
