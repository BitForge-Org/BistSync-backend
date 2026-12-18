const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const validate = require('../../common/middleware/validate');
const {
  validateOpenShift,
  validatePettyCash,
  validateCloseShift,
} = require('./shifts.schema');
const {
  getCurrentShiftHandler,
  openShiftHandler,
  addPettyCashHandler,
  closeShiftHandler,
  getOwnerRedFlagsHandler,
} = require('./shifts.controller');

const router = express.Router();

const shiftsGuard = [
  authenticate,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
];

const ownerGuard = [
  authenticate,
  authorizeRoles('OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
];

router.get('/shifts/current', ...shiftsGuard, getCurrentShiftHandler);
router.post('/shifts/open', ...shiftsGuard, validate(validateOpenShift), openShiftHandler);
router.post(
  '/shifts/:shiftId/petty-cash',
  ...shiftsGuard,
  validate(validatePettyCash),
  addPettyCashHandler
);
router.post(
  '/shifts/:shiftId/close',
  ...shiftsGuard,
  validate(validateCloseShift),
  closeShiftHandler
);

router.get('/admin/red-flags', ...ownerGuard, getOwnerRedFlagsHandler);

module.exports = router;
