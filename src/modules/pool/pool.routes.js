const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const requireModule = require('../../common/middleware/requireModule');
const createIdempotencyMiddleware = require('../../common/middleware/idempotency');
const validate = require('../../common/middleware/validate');
const {
  validateQrTopupRequest,
  validateDirectWalletRecharge,
  validateStartPool,
} = require('./pool.schema');
const poolController = require('./pool.controller');

const router = express.Router();
const idempotency = createIdempotencyMiddleware();

// Public QR Wallet Endpoints
router.post(
  '/public/t/:qrToken/wallet/topup',
  requireActiveCafe(),
  requireModule('enableWallet'),
  validate(validateQrTopupRequest),
  poolController.requestQrTopupHandler
);
router.get(
  '/public/customers/:customerId/wallet',
  requireModule('enableWallet'),
  poolController.getPublicCustomerWalletHandler
);

// Counter & Staff Wallet Approval / Direct Recharge / Lookup Endpoints
router.get(
  '/wallet-transactions/pending',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableWallet'),
  poolController.getPendingTopupsHandler
);
router.patch(
  '/wallet-transactions/:id/approve',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableWallet'),
  idempotency,
  poolController.approveWalletTopupHandler
);
router.patch(
  '/wallet-transactions/:id/reject',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableWallet'),
  poolController.rejectWalletTopupHandler
);
router.get(
  '/customers/search',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  poolController.searchCustomersHandler
);
router.get(
  '/customers/:phone/wallet',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableWallet'),
  poolController.getCustomerWalletByPhoneHandler
);
router.get(
  '/wallets/dashboard',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableWallet'),
  poolController.getWalletDashboardHandler
);
router.get(
  '/wallets/recharges',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableWallet'),
  poolController.getWalletRechargesHandler
);
router.post(
  '/customers/wallet/recharge',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableWallet'),
  idempotency,
  validate(validateDirectWalletRecharge),
  poolController.directCounterRechargeHandler
);

// Manager-Only Pool Timer Start / Stop (Guests & Waiters cannot start/stop timers)
router.post(
  '/pool/start',
  authenticate,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enablePool'),
  validate(validateStartPool),
  poolController.startStaffPoolHandler
);
router.post(
  '/pool/:poolLogId/stop',
  authenticate,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe({ allowOpenSessionGrace: true }),
  requireCafeIp,
  requireModule('enablePool'),
  poolController.stopStaffPoolHandler
);

module.exports = router;
