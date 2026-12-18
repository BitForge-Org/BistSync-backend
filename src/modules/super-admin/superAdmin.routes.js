const express = require('express');
const { authenticate, authorizeRoles } = require('../../common/middleware/auth');
const validate = require('../../common/middleware/validate');
const {
  validateCreateCafe,
  validateToggleCafeStatus,
  validateUpdateCafe,
  validateAddonCategory,
} = require('./superAdmin.schema');
const superAdminController = require('./superAdmin.controller');

const router = express.Router();

router.use(authenticate, authorizeRoles('SUPER_ADMIN'));

router.get('/cafes', superAdminController.getCafes);
router.post('/cafes', validate(validateCreateCafe), superAdminController.createCafe);
router.get('/cafes/:id', superAdminController.getCafeById);
router.put('/cafes/:id', validate(validateUpdateCafe), superAdminController.updateCafe);
router.patch(
  '/cafes/:id/status',
  validate(validateToggleCafeStatus),
  superAdminController.updateCafeStatus
);
router.get('/audit-logs', superAdminController.getPlatformAuditLogs);
router.get('/addon-categories', superAdminController.getAddonCategories);
router.post(
  '/addon-categories',
  validate(validateAddonCategory),
  superAdminController.createAddonCategory
);

module.exports = router;
