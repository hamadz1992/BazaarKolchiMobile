import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const mobile = readFileSync(new URL('../app/src/main/assets/mobile/mobile.js', import.meta.url), 'utf8');

test('mobile error reports keep four recent operational steps and no click history', () => {
  assert.match(mobile, /function recordMobileDiagnosticStep\(path,method\)/);
  assert.match(mobile, /while\(mobileDiagnosticSteps\.length>4\)/);
  assert.match(mobile, /mobileDiagnosticSteps\.filter\([\s\S]*?\.slice\(-4\)/);
  assert.doesNotMatch(mobile, /recordMobileBreadcrumb\('click'/);
  assert.match(mobile, /recordMobileDiagnosticStep\(path,requestOptions\.method\|\|'GET'\)/);
});
