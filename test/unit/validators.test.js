const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { validateLogin, validateCreateStaff } = require('../../src/modules/auth/auth.schema');
const {
  validateCafeSettings,
  validateCafeAddon,
  validateCreateMenu,
  validateCreateTable,
} = require('../../src/modules/admin/admin.schema');
const {
  validateCreateCafe,
  validateToggleCafeStatus,
} = require('../../src/modules/super-admin/superAdmin.schema');
const {
  validateJoinSession,
  validateCreateOrder,
  validatePinCancel,
} = require('../../src/modules/orders/order.schema');
const { validateKdsStatus } = require('../../src/modules/kds/kds.schema');

describe('Request Schema Validators', () => {
  it('validates login and staff payloads', () => {
    assert.equal(validateLogin({ phone: '9999999999', password: 'secret' }).length, 0);
    assert.ok(validateLogin({}).length >= 2);

    assert.equal(
      validateCreateStaff({ name: 'Rahul', phone: '8888888888', password: 'secret123', role: 'WAITER' })
        .length,
      0
    );
    assert.ok(validateCreateStaff({ name: 'Rahul', phone: '8888888888', password: 'short', role: 'WAITER' }).length === 1);
    assert.ok(validateCreateStaff({ name: '', phone: '', password: '12', role: 'INVALID' }).length >= 3);
  });

  it('validates cafe settings, addons, menu, and table payloads', () => {
    assert.equal(
      validateCafeSettings({
        staffCancelPin: '1234',
        themeMode: 'DARK',
        kdsMode: 'CATEGORY_SPLIT',
        contactEmail: 'owner@cafe.in',
      }).length,
      0
    );
    assert.ok(validateCafeSettings({ staffCancelPin: '12', gstPercentage: -1 }).length === 2);
    assert.ok(validateCafeSettings({ contactEmail: 'bad-email' }).length === 1);

    assert.equal(validateCafeAddon({ name: 'Oat Milk', category: 'Dairy & Milk', price: 40 }).length, 0);
    assert.ok(validateCafeAddon({ name: '', category: '', price: -5 }).length === 3);

    assert.equal(
      validateCreateMenu({ name: 'Tea', category: 'Beverages', basePrice: 30, taxPercentage: 5 })
        .length,
      0
    );
    assert.ok(validateCreateMenu({ name: 'Tea', category: 'Beverages' }).length === 1);
    assert.ok(
      validateCreateMenu({
        name: 'Tea',
        category: 'Beverages',
        basePrice: 30,
        taxPercentage: 120,
        addonIds: 'not-array',
      }).length === 2
    );

    assert.equal(validateCreateTable({ tableCode: 'Pool001', type: 'POOL', hourlyRate: 200 }).length, 0);
    assert.ok(validateCreateTable({ tableCode: 'Pool001', type: 'POOL', hourlyRate: 0 }).length === 1);
  });

  it('validates super-admin cafe onboarding and status payloads', () => {
    assert.equal(
      validateCreateCafe({
        name: 'Cue & Brew',
        ownerName: 'Tejas',
        ownerPhone: '9999999999',
        ownerPassword: 'password123',
      }).length,
      0
    );
    assert.ok(validateCreateCafe({ name: '', ownerPhone: '123', ownerPassword: '123' }).length >= 3);
    assert.equal(validateToggleCafeStatus({ isActive: false }).length, 0);
    assert.equal(validateToggleCafeStatus({ isActive: 'false' }).length, 1);
  });

  it('validates order, PIN cancellation, and KDS payloads', () => {
    assert.equal(validateJoinSession({ name: 'Aarav', phone: '9876543210' }).length, 0);
    assert.ok(validateJoinSession({ name: '', phone: '12' }).length === 2);

    assert.equal(
      validateCreateOrder({
        sessionId: 'sess-1',
        items: [{ menuItemId: 'item-1', quantity: 2 }],
      }).length,
      0
    );
    assert.ok(validateCreateOrder({ sessionId: '', items: [] }).length === 2);

    assert.equal(validatePinCancel({ pin: '1234', cancelReason: 'Sold out' }).length, 0);
    assert.ok(validatePinCancel({ pin: '12', cancelReason: '' }).length === 2);

    assert.equal(validateKdsStatus({ status: 'PREPARING' }).length, 0);
    assert.equal(validateKdsStatus({ status: 'QUEUED' }).length, 1);
  });
});
