const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const validate = require('../../common/middleware/validate');
const { uploadImage } = require('../../common/middleware/upload');
const {
  validateCafeSettings,
  validateCafeAddon,
  validateCafeZone,
  validateAddonCategory,
  validateCreateMenu,
  validateCreateTable,
} = require('./admin.schema');
const adminController = require('./admin.controller');

const router = express.Router();

router.use(
  authenticate,
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp
);

// Cafe Settings & Image Upload
router.get('/cafe', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getCafe);
router.put('/cafe', authorizeRoles('OWNER', 'SUPER_ADMIN'), validate(validateCafeSettings), adminController.updateCafe);
router.get('/network/my-ip', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getMyNetworkIp);
router.patch('/network/toggle', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.toggleNetworkSecurity);
router.post('/upload', authorizeRoles('OWNER', 'SUPER_ADMIN'), uploadImage.single('image'), adminController.uploadAsset);

// Dynamic Add-on Categories
router.get('/addon-categories', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getAddonCategories);
router.post('/addon-categories', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), validate(validateAddonCategory), adminController.createAddonCategory);
router.put('/addon-categories/:id', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.updateAddonCategory);

// Shared Cafe Add-on Library
router.get('/addons', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getAddons);
router.post('/addons', authorizeRoles('OWNER', 'SUPER_ADMIN'), validate(validateCafeAddon), adminController.createAddon);
router.put('/addons/:addonId', authorizeRoles('OWNER', 'SUPER_ADMIN'), adminController.updateAddon);
router.patch('/addons/:addonId/toggle', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.toggleAddon);

// Menu Items & Variants
router.get('/menu', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getMenu);
router.post('/menu', authorizeRoles('OWNER', 'SUPER_ADMIN'), validate(validateCreateMenu), adminController.createMenu);
router.put('/menu/:id', authorizeRoles('OWNER', 'SUPER_ADMIN'), adminController.updateMenu);
router.patch('/menu/:id/toggle', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.toggleMenu);
router.patch('/menu/variants/:variantId/toggle', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.toggleVariant);

// Dynamic Cafe Zones
router.get('/zones', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getZones);
router.post('/zones', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), validate(validateCafeZone), adminController.createZone);
router.put('/zones/:id', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.updateZone);

// Tables & QR
router.get('/tables', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getTables);
router.post('/tables', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), validate(validateCreateTable), adminController.createTable);
router.put('/tables/:id', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.updateTable);
router.post('/tables/:id/regenerate-qr', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.regenerateQr);

// Staff Activity Metrics & Operations Dashboard
router.get('/staff-activity', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getStaffActivity);
router.get('/dashboard', authorizeRoles('OWNER', 'MANAGER', 'SUPER_ADMIN'), adminController.getDashboard);

module.exports = router;
