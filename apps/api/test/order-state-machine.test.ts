import assert from 'node:assert/strict';
import test from 'node:test';
import { canTransition } from '../src/orders/order.types.js';

test('both order kinds use the same guarded lifecycle', () => {
  assert.equal(canTransition('AWAITING_PAYMENT', 'PAID'), true);
  assert.equal(canTransition('AWAITING_PAYMENT', 'CANCELLED'), true);
  assert.equal(canTransition('PAID', 'PROVISIONING'), true);
  assert.equal(canTransition('PROVISIONING', 'FULFILLED'), true);
  assert.equal(canTransition('AWAITING_PAYMENT', 'FULFILLED'), false);
  assert.equal(canTransition('CANCELLED', 'PAID'), false);
  assert.equal(canTransition('REFUNDED', 'PROVISIONING'), false);
});
