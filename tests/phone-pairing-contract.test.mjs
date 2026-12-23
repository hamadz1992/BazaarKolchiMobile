import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const main = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/MainActivity.kt', 'utf8');
const scanner = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/NativeBarcodeScanner.kt', 'utf8');
const layout = fs.readFileSync('app/src/main/res/layout/login_screen.xml', 'utf8');
const worker = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/RelaySyncWorker.kt', 'utf8');

test('login screen offers QR and manual pairing with the computer', () => {
  assert.match(layout, /@\+id\/pair_scan_button/);
  assert.match(layout, /@\+id\/pair_manual_link/);
  assert.match(main, /"redeem_pairing"/);
  assert.match(main, /bazaarpair:\(\\\\d\{8\}\)/);
});

test('QR scanning is opt-in and the session is saved by the shared function', () => {
  assert.match(scanner, /allowQr: Boolean = false/);
  assert.match(scanner, /if \(allowQr\) setOf\(BarcodeReader\.Format\.QR_CODE\)/);
  assert.equal((main.match(/persistLoginSession\(/g) || []).length, 2);
});


test('password login is absent; QR/manual pairing is the only first-time access path', () => {
  assert.doesNotMatch(layout, /username_input|password_input|login_button/);
  assert.doesNotMatch(main, /\.put\("action", "login"\)/);
  assert.match(main, /"redeem_pairing"/);
  assert.match(main, /pairCodeHandler/);
});

test('local logout locks the app but preserves approved device credentials for renewal', () => {
  const logoutStart = main.indexOf('fun logout(): Boolean');
  const logoutEnd = main.indexOf('@JavascriptInterface', logoutStart + 20);
  const logout = main.slice(logoutStart, logoutEnd);
  assert.match(logout, /KEY_LOCAL_LOGGED_OUT, true/);
  assert.doesNotMatch(logout, /KEY_APP_LOCKED, true|logoutLocally/);
  assert.match(logout, /credentialsToExpire = RelayCredentialStore\.read/);
  assert.match(logout, /RelayCredentialStore\.revoke\(this@MainActivity, credentialsToExpire\)/);
  const lockStart = main.indexOf('fun lockApp(): Boolean');
  const lockEnd = main.indexOf('@JavascriptInterface', lockStart + 20);
  const lock = main.slice(lockStart, lockEnd);
  assert.match(lock, /KEY_APP_LOCKED, true/);
  assert.doesNotMatch(lock, /KEY_LOCAL_LOGGED_OUT/);
  assert.match(main, /createConfirmDeviceCredentialIntent/);
  assert.match(main, /fun lockApp\(\): Boolean/);
  assert.match(main, /KEY_APP_LOCKED, true/);
  assert.match(main, /KEY_LOCAL_LOGGED_OUT, true/);
  assert.match(main, /RelayCredentialStore\.refresh\(this\)/);
  assert.match(worker, /KEY_LOCAL_LOGGED_OUT, false/);
  assert.match(worker, /locally_logged_out/);
});


test('every phone installation enrolls an RSA public key and keeps its private key in Android Keystore', () => {
  const credentialStore = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/RelayCredentialStore.kt', 'utf8');
  assert.match(credentialStore, /AndroidKeyStore/);
  assert.match(credentialStore, /KEY_ALGORITHM_RSA/);
  assert.match(credentialStore, /PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY/);
  assert.match(credentialStore, /SIGNING_KEY_ALIAS/);
  assert.match(credentialStore, /existingDeviceId\.isBlank\(\) \|\| publicKey == null/);
  assert.match(main, /ensureSigningIdentity/);
  assert.match(main, /\.put\("signingPublicKey", installationIdentity\.second\)/);
  assert.doesNotMatch(main, /ANDROID_ID/);
});

test('WebView, refresh, logout and background sync use the installation request signer', () => {
  const credentialStore = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/RelayCredentialStore.kt', 'utf8');
  const mobileJs = fs.readFileSync('app/src/main/assets/mobile/mobile.js', 'utf8');
  assert.match(main, /fun signRequest\(method: String, path: String, body: String\)/);
  assert.match(mobileJs, /AndroidAuth\.signRequest\(requestMethod,requestPath,requestBody\)/);
  assert.match(mobileJs, /AndroidAuth\.signRequest\('POST',fcmUrl\.pathname\+fcmUrl\.search,requestBody\)/);
  assert.match(credentialStore, /signedRequestHeaders\(context, "POST", URL\(relayUrl\)\.file, body\)/);
  assert.match(credentialStore, /signHeadersForIdentity\(context, "POST", URL\(relayUrl\)\.file, body/);
  assert.match(worker, /signedRequestHeaders\(applicationContext, "POST", URL\(relayUrl\)\.file, body\)/);
  assert.match(worker, /for \(key in signed\.keys\(\)\)/);
  assert.match(credentialStore, /sha256Hex\(body\)/);
  assert.match(credentialStore, /KEY_DEVICE_REAUTH_REQUIRED/);
  assert.match(credentialStore, /ACTION_DEVICE_REAUTH_REQUIRED/);
  assert.match(worker, /if \(prefs\.getBoolean\(KEY_DEVICE_REAUTH_REQUIRED, false\)\)/);
  const receiverStart = main.indexOf('private val deviceReauthReceiver');
  const receiverEnd = main.indexOf('private val trustedOfflineCryptoOrigin', receiverStart);
  assert.ok(receiverStart >= 0 && receiverEnd > receiverStart);
  assert.match(main.slice(receiverStart, receiverEnd), /enrolledDeviceId\.isNotBlank\(\) && enrolledDeviceId == credentialDeviceId[\s\S]*?remove\(RelaySyncWorker\.KEY_DEVICE_REAUTH_REQUIRED\)/);
});


test('QR redemption suppresses stale worker reauth and ignores delayed broadcasts after a successful save', () => {
  const credentialStore = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/RelayCredentialStore.kt', 'utf8');
  assert.match(worker, /KEY_PAIRING_IN_PROGRESS/);
  assert.match(main, /putBoolean\(RelaySyncWorker\.KEY_PAIRING_IN_PROGRESS, true\)/);
  assert.match(main, /remove\(RelaySyncWorker\.KEY_PAIRING_IN_PROGRESS\)/);
  assert.match(credentialStore, /if \(prefs\.getBoolean\(RelaySyncWorker\.KEY_PAIRING_IN_PROGRESS, false\)\) return null/);
  assert.match(main, /enrolledDeviceId\.isNotBlank\(\) && enrolledDeviceId == credentialDeviceId/);
  assert.match(main, /remove\(RelaySyncWorker\.KEY_DEVICE_REAUTH_REQUIRED\)/);
});


test('QR pairing suppression expires after process death and is cleared on normal completion', () => {
  assert.match(worker, /KEY_PAIRING_STARTED_AT = "relay_pairing_started_at"/);
  assert.match(worker, /PAIRING_TIMEOUT_MS = 2 \* 60 \* 1000L/);
  assert.match(worker, /fun beginPairing\(context: Context\)/);
  assert.match(worker, /fun endPairing\(context: Context\)/);
  assert.match(worker, /fun isPairingInProgress\(context: Context\): Boolean/);
  assert.match(worker, /startedAt > 0L && now >= startedAt && now - startedAt <= PAIRING_TIMEOUT_MS/);
  assert.match(worker, /remove\(KEY_PAIRING_IN_PROGRESS\)\.remove\(KEY_PAIRING_STARTED_AT\)/);
  assert.match(main, /RelaySyncWorker\.isPairingInProgress\(this\)/);
  assert.match(main, /RelaySyncWorker\.beginPairing\(this@MainActivity\)/);
  assert.match(main, /RelaySyncWorker\.endPairing\(this@MainActivity\)/);
});
