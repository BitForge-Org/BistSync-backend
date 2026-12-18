const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const validate = require('../../common/middleware/validate');
const { validateLogin, validateCreateStaff, validateUpdateStaff } = require('./auth.schema');
const authController = require('./auth.controller');

const router = express.Router();

router.post('/login', validate(validateLogin), authController.login);
router.post('/refresh', authController.refresh);
router.post('/logout', authController.logout);
router.post('/logout-all', authenticate, authController.logoutAll);
router.get('/me', authenticate, authController.getMe);

router.post(
  '/staff',
  authenticate,
  authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  validate(validateCreateStaff),
  authController.createStaff
);

router.get(
  '/staff',
  authenticate,
  authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  authController.getStaff
);

router.put(
  '/staff/:id',
  authenticate,
  authorizeRoles('OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  validate(validateUpdateStaff),
  authController.updateStaff
);

module.exports = router;
