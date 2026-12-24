import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../app/src/main/assets/mobile/mobile.js', import.meta.url), 'utf8');
const relayStart = source.indexOf('function relayEventForQueueRow(');
const relayEnd = source.indexOf('\nlet lastRelayQueueDiagnostic', relayStart);
assert.ok(relayStart >= 0 && relayEnd > relayStart, 'relay queue builder must exist');
const buildRelayEvent = new Script(source.slice(relayStart, relayEnd) + '\nrelayEventForQueueRow')
  .runInNewContext({ state: { customers: [] }, lastRelayQueueInvalidReason: '' });

const refundHelperStart = source.indexOf('function mobileReturnRefundMethodForChoice(');
const refundHelperEnd = source.indexOf('\nasync function returnSaleMobile(', refundHelperStart);
assert.ok(refundHelperStart >= 0 && refundHelperEnd > refundHelperStart, 'return settlement mapper must exist');
const refundMethodForChoice = new Script(source.slice(refundHelperStart, refundHelperEnd) + '\nmobileReturnRefundMethodForChoice')
  .runInNewContext();

function saleRow({ customerId = 'customer-1', total = 100, paid = 150, paymentAmount = paid } = {}) {
  return {
    id: 'sale-mobile-1',
    accountId: 'user-1',
    storeId: 'store-1',
    deviceId: 'device-1',
    createdAt: '2026-12-24T12:00:00.000Z',
    entityType: 'sale',
    payload: {
      customerId,
      invoiceNumber: 'M-TEST-001',
      discount: 0,
      paid,
      paymentMethod: 'cash',
      payments: [{ id: 'payment-1', method: 'cash', amount: paymentAmount }],
      items: [{
        productId: 'product-1',
        saleItemId: 'sale-item-1',
        productName: 'منتج اختبار',
        productPurchasePrice: 50,
        quantity: 1,
        price: total
      }]
    }
  };
}

const auth = { userId: 'user-1', storeId: 'store-1', deviceId: 'device-1' };

test('mobile relay accepts customer overpayment so Desktop can settle it against prior debt', () => {
  const event = buildRelayEvent(saleRow(), auth);
  assert.ok(event, 'overpayment for a real customer must remain queueable');
  assert.equal(event.event_type, 'sale.created');
  assert.equal(event.payload.sale.total, 100);
  assert.equal(event.payload.sale.paid, 150);
  assert.equal(event.payload.sale.change_amount, 50);
  assert.equal(event.payload.payments.reduce((sum, row) => sum + row.amount, 0), 150);
});

test('mobile relay still rejects an unpaid guest invoice without a real customer', () => {
  const event = buildRelayEvent(saleRow({ customerId: null, total: 100, paid: 50 }), auth);
  assert.equal(event, null);
});

test('mobile relay rejects payment rows that do not reconcile with the paid amount', () => {
  const event = buildRelayEvent(saleRow({ customerId: 'customer-1', total: 100, paid: 150, paymentAmount: 149 }), auth);
  assert.equal(event, null);
});

test('mobile return settlement matches the Desktop UI methods exactly', () => {
  assert.equal(refundMethodForChoice('cash'), 'cash');
  assert.equal(refundMethodForChoice('customer_balance'), 'customer_balance');
  assert.equal(refundMethodForChoice('card'), '');
  assert.equal(refundMethodForChoice('transfer'), '');
  assert.equal(refundMethodForChoice('5'), '');
  assert.ok(source.includes('data-refund-method="cash">رد نقدي من الصندوق'));
  assert.ok(source.includes('data-refund-method="customer_balance">تخفيض دين العميل'));
  assert.doesNotMatch(source, /data-refund-method="(?:card|transfer)"/);
  assert.ok(source.includes('data-return-quantity'));
  assert.ok(source.includes('data-return-quantities'));
});

test('both supported mobile return methods produce valid return relay payloads', () => {
  for (const choice of ['cash', 'customer_balance']) {
    const refundMethod = refundMethodForChoice(choice);
    const returnRow = {
      id: 'return-mobile-1',
      accountId: 'user-1',
      storeId: 'store-1',
      deviceId: 'device-1',
      createdAt: '2026-12-24T12:01:00.000Z',
      entityType: 'return',
      payload: {
        saleId: 'sale-mobile-1',
        returnId: 'return-mobile-1',
        refundMethod,
        return: { id: 'return-mobile-1', sale_id: 'sale-mobile-1', total: 50, refund_method: refundMethod },
        items: [{ saleItemId: 'sale-item-1', productId: 'product-1', quantity: 1, unitPrice: 50, lineTotal: 50, refundTotal: 50 }]
      }
    };
    const event = buildRelayEvent(returnRow, auth);
    assert.ok(event, 'supported return method should remain relayable');
    assert.equal(event.event_type, 'return.created');
    assert.equal(event.payload.return.refund_method, refundMethod);
  }
});


test('local sale debt applies only the overpayment portion that offsets existing customer debt', () => {
  assert.match(source, /customer_debt_paid_from_overpayment:Math\.min\(Math\.max\(0,Number\(payload\.paid\|\|0\)-total\),Math\.max\(0,Number\(payload\.customerPreviousDebt\|\|0\)\)\)/);
  assert.match(source, /updateLocalDebt\(customerId,Math\.max\(0,localSale\.total-localSale\.paid\)-Math\.min\(Math\.max\(0,localSale\.paid-localSale\.total\),customerPreviousDebt\),op\.id\)/);
});


test('mobile user password validation matches the Desktop 4-to-15 digit contract', () => {
  assert.match(source, /payload\.password&&!\/^\\d\{4,15\}\$\/.test\(payload\.password\)/);
  assert.match(source, /كلمة المرور يجب أن تتكون من 4 إلى 15 رقماً فقط/);
  assert.doesNotMatch(source, /payload\.password&&!\/^\\d\{2,6\}\$\/.test\(payload\.password\)/);
});
