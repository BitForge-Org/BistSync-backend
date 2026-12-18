const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const requireClockedIn = require('../../common/middleware/requireClockedIn');
const verifyPin = require('../../common/middleware/verifyPin');
const createIdempotencyMiddleware = require('../../common/middleware/idempotency');
const validate = require('../../common/middleware/validate');
const {
  validateJoinSession,
  validateCreateOrder,
  validatePinCancel,
  validateMergeTables,
  validateSplitTables,
  validateTakeawayOrder,
  validateEditOrderItems,
  validateTransferTable,
  validateCloseSession,
} = require('./order.schema');
const orderController = require('./order.controller');

const router = express.Router();
const idempotency = createIdempotencyMiddleware();

const optionalAuthenticate = (req, res, next) => {
  if (!req.headers.authorization) return next();
  return authenticate(req, res, next);
};

const optionalStaffIp = (req, res, next) => {
  if (!req.user) return next();
  return requireCafeIp(req, res, next);
};

// Public QR & Guest Session Routes
router.get('/public/t/:qrToken', requireActiveCafe(), orderController.getPublicTable);
router.post(
  '/public/t/:qrToken/session',
  requireActiveCafe(),
  validate(validateJoinSession),
  orderController.joinTableSession
);

// Order Placement & Session Tracker
router.post(
  '/orders',
  optionalAuthenticate,
  requireActiveCafe(),
  optionalStaffIp,
  requireClockedIn,
  validate(validateCreateOrder),
  orderController.createOrder
);
router.get(
  '/sessions/:sessionId',
  requireActiveCafe({ allowOpenSessionGrace: true }),
  orderController.getSession
);
router.get(
  '/sessions/:sessionId/bill',
  requireActiveCafe({ allowOpenSessionGrace: true }),
  orderController.getSession
);
router.get(
  '/sessions/:sessionId/receipt',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe({ allowOpenSessionGrace: true }),
  requireCafeIp,
  orderController.getSessionReceiptHandler
);
router.post(
  '/sessions/:sessionId/close',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe({ allowOpenSessionGrace: true }),
  requireCafeIp,
  idempotency,
  validate(validateCloseSession),
  orderController.closeSessionHandler
);
router.post(
  '/sessions/:sessionId/refund',
  authenticate,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireCafeIp,
  orderController.refundSessionHandler
);
router.get(
  '/sessions/:sessionId/whatsapp-receipt',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  orderController.getWhatsAppReceiptHandler
);
router.post(
  '/sessions/:sessionId/checkout',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe({ allowOpenSessionGrace: true }),
  requireCafeIp,
  idempotency,
  validate(validateCloseSession),
  orderController.closeSessionHandler
);
router.post(
  '/sessions/:sessionId/refund',
  authenticate,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireCafeIp,
  orderController.refundSessionHandler
);
router.get(
  '/sessions/:sessionId/whatsapp-receipt',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  orderController.getWhatsAppReceiptHandler
);

// Waiter & PIN Cancellation Routes
router.get(
  '/waiter/orders',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  orderController.getWaiterOrders
);
router.patch(
  '/orders/:id/accept',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireClockedIn,
  orderController.acceptOrder
);
router.patch(
  '/orders/:id/reject',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireClockedIn,
  orderController.rejectOrder
);
router.patch(
  '/orders/:id/cancel',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  validate(validatePinCancel),
  verifyPin,
  orderController.cancelOrder
);
router.patch(
  '/order-items/:itemId/cancel',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  validate(validatePinCancel),
  verifyPin,
  orderController.cancelOrderItem
);
router.patch(
  '/order-items/:itemId/serve',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireClockedIn,
  orderController.serveOrderItem
);

// Floor Merge / Split, Takeaway & Order Editing
router.post(
  '/tables/merge',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  validate(validateMergeTables),
  orderController.mergeTablesHandler
);
router.post(
  '/tables/split',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  validate(validateSplitTables),
  orderController.splitTableHandler
);
router.post(
  '/tables/transfer',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  validate(validateTransferTable),
  orderController.transferTableHandler
);
router.post(
  '/tables/:id/geofence-unlock',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  orderController.unlockTableGeofenceHandler
);
router.post(
  '/orders/takeaway',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireClockedIn,
  validate(validateTakeawayOrder),
  orderController.createTakeawayOrderHandler
);
router.patch(
  '/orders/:id/items',
  authenticate,
  authorizeRoles('WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireClockedIn,
  validate(validateEditOrderItems),
  orderController.editOrderItemsHandler
);

module.exports = router;
