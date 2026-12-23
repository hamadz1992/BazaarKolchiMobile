import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../app/src/main/${path}`, import.meta.url), 'utf8');
const source = await read('assets/mobile/mobile.js');
const activity = await read('java/com/belma3qoul/pos/MainActivity.kt');

test('every WebView relay POST carries the installation signature', () => {
  assert.equal(source.match(/fetch\(auth\.relayUrl/g).length, source.match(/headers:relayRequestHeaders\(auth,body\)/g).length);
});

test('native signer accepts a bootstrap URL with 200 pending operation ids', () => {
  const limit = Number(activity.match(/path\.length > ([\d_]+)/)[1].replaceAll('_', ''));
  const ids = Array.from({ length: 200 }, () => crypto.randomUUID()).join(',');
  const path = `/functions/v1/payzina-sync-relay/api/mobile/bootstrap?limit=500&known=${'a'.repeat(64)}&delta=1&deviceId=${crypto.randomUUID()}&pending=${encodeURIComponent(ids)}`;
  assert.ok(path.length <= limit);
});
