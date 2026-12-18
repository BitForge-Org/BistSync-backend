const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const requireClockedIn = require('../../common/middleware/requireClockedIn');
const validate = require('../../common/middleware/validate');
const { validateKdsStatus } = require('./kds.schema');
const kdsController = require('./kds.controller');

const router = express.Router();

router.use(authenticate, resolveCafeScope, requireActiveCafe(), requireCafeIp);

router.get('/items', authorizeRoles('KITCHEN', 'MANAGER', 'OWNER', 'SUPER_ADMIN'), kdsController.getItems);
router.patch(
  '/items/:id/status',
  authorizeRoles('KITCHEN', 'WAITER', 'MANAGER', 'OWNER', 'SUPER_ADMIN'),
  requireClockedIn,
  validate(validateKdsStatus),
  kdsController.updateItemStatus
);

module.exports = router;
