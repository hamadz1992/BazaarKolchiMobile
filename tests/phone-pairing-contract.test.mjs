import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const main = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/MainActivity.kt', 'utf8');
const scanner = fs.readFileSync('app/src/main/java/com/belma3qoul/pos/NativeBarcodeScanner.kt', 'utf8');
const layout = fs.readFileSync('app/src/main/res/layout/login_screen.xml', 'utf8');

test('login screen offers QR and manual pairing with the computer', () => {
  assert.match(layout, /@\+id\/pair_scan_button/);
  assert.match(layout, /@\+id\/pair_manual_link/);
  assert.match(main, /"redeem_pairing"/);
  assert.match(main, /bazaarpair:\(\\\\d\{8\}\)/);
});

test('QR scanning is opt-in and the session is saved by the shared function', () => {
  assert.match(scanner, /allowQr: Boolean = false/);
  assert.match(scanner, /if \(allowQr\) setOf\(BarcodeReader\.Format\.QR_CODE\)/);
  assert.equal((main.match(/persistLoginSession\(/g) || []).length, 3);
});
