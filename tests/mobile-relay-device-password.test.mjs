import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobile = fs.readFileSync(path.join(root, 'app/src/main/assets/mobile/mobile.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'app/src/main/assets/mobile/index.html'), 'utf8');

test('phone settings clearly scope the password to this installation only', () => {
  assert.match(html, /id="mobileDevicePassword"/);
  assert.match(html, /id="saveMobileDevicePasswordBtn"/);
  assert.match(html, /هذا الهاتف فقط/);
});

test('mobile password change uses the authenticated relay session and never stores the new password locally', () => {
  const fn = mobile.slice(mobile.indexOf('async function saveMobileDevicePassword('), mobile.indexOf('async function saveSettingsMobile('));
  assert.match(fn, /getRelayToken\(\)/);
  assert.match(fn, /Authorization:/);
  assert.match(fn, /auth\.token/);
  assert.match(fn, /action:'change_device_password'/);
  assert.match(fn, /newPassword:password/);
  assert.match(fn, /input\.value=''/);
  assert.doesNotMatch(fn, /localStorage\.setItem|put\(['"]meta['"]/);
  assert.match(mobile, /saveMobileDevicePasswordBtn/);
});
