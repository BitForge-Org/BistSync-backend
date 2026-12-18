const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const requireModule = require('../../common/middleware/requireModule');
const attendanceController = require('./attendance.controller');

const router = express.Router();

const guard = [
  authenticate,
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableAttendance'),
];

router.post(
  '/attendance/clock-in',
  ...guard,
  authorizeRoles('MANAGER', 'WAITER', 'KITCHEN', 'OWNER', 'SUPER_ADMIN'),
  attendanceController.clockInHandler
);

router.post(
  '/attendance/clock-out',
  ...guard,
  authorizeRoles('MANAGER', 'WAITER', 'KITCHEN', 'OWNER', 'SUPER_ADMIN'),
  attendanceController.clockOutHandler
);

router.get(
  '/attendance/me',
  ...guard,
  authorizeRoles('MANAGER', 'WAITER', 'KITCHEN', 'OWNER', 'SUPER_ADMIN'),
  attendanceController.getMyAttendanceHandler
);

router.get(
  '/attendance/summary',
  ...guard,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  attendanceController.getSummaryHandler
);

module.exports = router;
