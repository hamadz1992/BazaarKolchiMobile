import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../app/src/main/assets/mobile/mobile.js', import.meta.url), 'utf8');

test('Android recognizes all category and unit relay event variants', () => {
  assert.match(source, /type\.startsWith\('category\.'\)\|\|type\.startsWith\('unit\.'\)/);
  for (const event of [
    'category.created','category.updated','category.deactivated',
    'unit.created','unit.updated','unit.deactivated'
  ]) assert.ok(source.includes("'"+event+"'") || source.includes("\""+event+"\""));
});

test('catalog cache mutation and inbox acknowledgement share one IndexedDB transaction', () => {
  assert.match(source, /const RELAY_APPLIER_STORES=\[[^\]]*'catalog'/);
  assert.match(source, /if\(patch\.kind==='catalog'\)[\s\S]*?catalogStore\.put\([\s\S]*?applyStatus:'applied'/);
  assert.match(source, /if\(patch\.row\.active===false\)[\s\S]*?rows\.splice\(index,1\)/);
});

test('visible catalog screens and product selectors refresh after relay apply', () => {
  assert.match(source, /await loadCatalogMobile\(\)\.catch\(\(\)=>\{\}\);[\s\S]*?await loadCatalogs\(\)\.catch\(\(\)=>\{\}\);/);
});

test('sale.updated is not silently treated as a supported Android event', () => {
  assert.doesNotMatch(source, /if\(type==='sale\.updated'\)/);
  assert.match(source, /return \{blocked:true,error:'This event requires a dedicated transactional handler\.'\}/);
});
