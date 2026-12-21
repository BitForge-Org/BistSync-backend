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

router.get('/demo-requests', async (_req, res, next) => {
  try {
    const prisma = require('../../config/db');
    const items = await prisma.demoRequest.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    res.json(items);
  } catch (err) {
    next(err);
  }
});

router.patch('/demo-requests/:id', async (req, res, next) => {
  try {
    const prisma = require('../../config/db');
    const { status, notes } = req.body || {};
    const updated = await prisma.demoRequest.update({
      where: { id: req.params.id },
      data: {
        ...(status ? { status: String(status).trim() } : {}),
        ...(notes !== undefined ? { notes: notes ? String(notes).trim() : null } : {}),
      },
    });
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
