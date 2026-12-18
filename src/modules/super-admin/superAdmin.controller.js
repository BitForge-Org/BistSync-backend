const asyncHandler = require('../../common/utils/asyncHandler');
const superAdminService = require('./superAdmin.service');
const { getAuditLogs } = require('../../common/services/audit.service');
const {
  emitCafeStatusChanged,
  emitCafeSettingsUpdated,
  emitFloorUpdated,
} = require('../../sockets/socketEvents');

const getCafes = asyncHandler(async (req, res) => {
  const cafes = await superAdminService.listAllCafes();
  res.json(cafes);
});

const getCafeById = asyncHandler(async (req, res) => {
  const cafe = await superAdminService.getCafeDetailsById(req.params.id);
  res.json(cafe);
});

const createCafe = asyncHandler(async (req, res) => {
  const result = await superAdminService.onboardNewCafe({
    actorUserId: req.user.id,
    ...req.body,
  });
  res.status(201).json(result);
});

const updateCafe = asyncHandler(async (req, res) => {
  const updatedCafe = await superAdminService.updateCafeBySuperAdmin({
    actorUserId: req.user.id,
    cafeId: req.params.id,
    data: req.body,
  });
  emitCafeSettingsUpdated(req.app.get('io'), req.params.id, updatedCafe);
  if (req.body.maxTables !== undefined) {
    emitFloorUpdated(req.app.get('io'), req.params.id, { type: 'PLAN_LIMITS_UPDATED' });
  }
  res.json(updatedCafe);
});

const updateCafeStatus = asyncHandler(async (req, res) => {
  const result = await superAdminService.setCafeActiveStatus({
    actorUserId: req.user.id,
    cafeId: req.params.id,
    isActive: req.body.isActive,
    reason: req.body.reason || null,
  });

  emitCafeStatusChanged(req.app.get('io'), req.params.id, req.body.isActive);
  res.json(result);
});

const getPlatformAuditLogs = asyncHandler(async (req, res) => {
  const logs = await getAuditLogs({
    cafeId: req.query.cafeId || null,
    entityType: req.query.entityType,
    action: req.query.action,
    limit: req.query.limit,
  });
  res.json(logs);
});

const createAddonCategory = asyncHandler(async (req, res) => {
  const created = await superAdminService.createPlatformAddonCategory({
    actorUserId: req.user.id,
    ...req.body,
  });
  res.status(201).json(created);
});

const getAddonCategories = asyncHandler(async (req, res) => {
  const categories = await superAdminService.listPlatformAddonCategories();
  res.json(categories);
});

module.exports = {
  getCafes,
  getCafeById,
  createCafe,
  updateCafe,
  updateCafeStatus,
  getPlatformAuditLogs,
  createAddonCategory,
  getAddonCategories,
};
