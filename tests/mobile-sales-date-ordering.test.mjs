import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../app/src/main/assets/mobile/mobile.js', import.meta.url), 'utf8');
const helperStart = source.indexOf('function mobileSaleCreatedAtTimestamp(');
const helperEnd = source.indexOf('function renderSalesManagement(', helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'shared mobile sales timestamp helpers must exist');
const helpers = new Script(source.slice(helperStart, helperEnd) + '\n({ mobileSaleCreatedAtTimestamp, mobileSaleCreatedAtValue })')
  .runInNewContext();

const rows = [
  { invoice_number: '000404', created_at: '2026-12-24T21:16:50.737Z' },
  { invoice_number: '000389', created_at: '2026-12-24T16:57:42.612Z' },
  { invoice_number: '000406', created_at: '2026-12-24T21:27:16.861Z' },
  { invoice_number: '000405', createdAt: '2026-12-24T21:17:25.772Z' },
  { invoice_number: '000403', created_at: '2026-12-24T21:16:15.786Z' },
  { invoice_number: '000399', created_at: '2026-12-24T20:19:03.070Z' }
];

test('sales management sorts invoices by actual creation time, not invoice number or input order', () => {
  const ordered = [...rows].sort((a, b) =>
    helpers.mobileSaleCreatedAtTimestamp(b) - helpers.mobileSaleCreatedAtTimestamp(a)
  );
  assert.deepEqual(ordered.map(row => row.invoice_number), [
    '000406', '000405', '000404', '000403', '000399', '000389'
  ]);
});

test('sales timestamp helper accepts snake_case, camelCase, seconds and milliseconds', () => {
  const expected = Date.parse('2026-12-24T21:17:25.772Z');
  assert.equal(helpers.mobileSaleCreatedAtTimestamp({ created_at: '2026-12-24T21:17:25.772Z' }), expected);
  assert.equal(helpers.mobileSaleCreatedAtTimestamp({ createdAt: '2026-12-24T21:17:25.772Z' }), expected);
  assert.equal(helpers.mobileSaleCreatedAtTimestamp({ createdAt: expected / 1000 }), expected);
  assert.equal(helpers.mobileSaleCreatedAtTimestamp({ created_at: expected }), expected);
});

test('missing or invalid timestamps are safely treated as unknown and not displayed as a real date', () => {
  for (const row of [{}, { created_at: '' }, { createdAt: 'not-a-date' }]) {
    assert.equal(helpers.mobileSaleCreatedAtTimestamp(row), 0);
    assert.equal(helpers.mobileSaleCreatedAtValue(row), null);
  }
});

test('sales management uses the shared timestamp for sorting, period filters and displayed date', () => {
  const start = source.indexOf('function renderSalesManagement(');
  const end = source.indexOf('\nasync function loadSalesManagement(', start);
  const render = source.slice(start, end);
  assert.match(render, /mobileSaleCreatedAtTimestamp\(b\)-mobileSaleCreatedAtTimestamp\(a\)/);
  assert.match(render, /mobileSaleCreatedAtTimestamp\(s\)/);
  assert.match(render, /fmtDate\(mobileSaleCreatedAtValue\(s\)\)/);
  assert.doesNotMatch(render, /new Date\(s\.created_at/);
});
