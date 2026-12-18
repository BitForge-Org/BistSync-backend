const AppError = require('../../common/errors/AppError');
const asyncHandler = require('../../common/utils/asyncHandler');
const { getClientIp } = require('../../common/utils/ip');
const adminService = require('./admin.service');
const { emitCafeSettingsUpdated, emitMenuUpdated } = require('../../sockets/socketEvents');

const getCafe = asyncHandler(async (req, res) => {
  const cafe = await adminService.getCafeSettings(req.cafeId);
  res.json(cafe);
});

const updateCafe = asyncHandler(async (req, res) => {
  const updatedCafe = await adminService.updateCafeSettings(req.cafeId, req.user.id, req.body);
  emitCafeSettingsUpdated(req.app.get('io'), req.cafeId, updatedCafe);
  res.json(updatedCafe);
});

const uploadAsset = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new AppError('Image file is required (field name: image)', 400, 'FILE_REQUIRED');
  }
  const relativePath = `/uploads/${req.file.filename}`;
  const fullUrl = `${req.protocol}://${req.get('host')}${relativePath}`;
  res.status(201).json({
    filename: req.file.filename,
    imageUrl: relativePath,
    fullUrl,
  });
});

// Dynamic Add-on Categories
const getAddonCategories = asyncHandler(async (req, res) => {
  const categories = await adminService.listAddonCategories(req.cafeId);
  res.json(categories);
});

const createAddonCategory = asyncHandler(async (req, res) => {
  const category = await adminService.createAddonCategory(req.cafeId, req.body);
  res.status(201).json(category);
});

const updateAddonCategory = asyncHandler(async (req, res) => {
  const category = await adminService.updateAddonCategory(req.cafeId, req.params.id, req.body);
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.json(category);
});

// Shared Cafe Add-ons
const getAddons = asyncHandler(async (req, res) => {
  const addons = await adminService.listCafeAddons(req.cafeId);
  res.json(addons);
});

const createAddon = asyncHandler(async (req, res) => {
  const addon = await adminService.createCafeAddon(req.cafeId, req.body);
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.status(201).json(addon);
});

const updateAddon = asyncHandler(async (req, res) => {
  const addon = await adminService.updateCafeAddon(req.cafeId, req.params.addonId, req.body);
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.json(addon);
});

const toggleAddon = asyncHandler(async (req, res) => {
  const addon = await adminService.toggleCafeAddon(
    req.cafeId,
    req.params.addonId,
    req.body.isAvailable
  );
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.json(addon);
});

// Menu Items & Variants
const getMenu = asyncHandler(async (req, res) => {
  const items = await adminService.listMenu(req.cafeId);
  res.json(items);
});

const createMenu = asyncHandler(async (req, res) => {
  const item = await adminService.createMenuItem(req.cafeId, req.body);
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.status(201).json(item);
});

const updateMenu = asyncHandler(async (req, res) => {
  const item = await adminService.updateMenuItem(req.cafeId, req.params.id, req.body);
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.json(item);
});

const toggleMenu = asyncHandler(async (req, res) => {
  const item = await adminService.toggleMenuItem(req.cafeId, req.params.id, req.body.isAvailable);
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.json(item);
});

const toggleVariant = asyncHandler(async (req, res) => {
  const variant = await adminService.toggleMenuVariant(
    req.cafeId,
    req.params.variantId,
    req.body.isAvailable
  );
  emitMenuUpdated(req.app.get('io'), req.cafeId);
  res.json(variant);
});

// Tables & QR
const getTables = asyncHandler(async (req, res) => {
  const tables = await adminService.listTables(req.cafeId);
  res.json(tables);
});

const createTable = asyncHandler(async (req, res) => {
  const table = await adminService.createTable(req.cafeId, req.body);
  res.status(201).json(table);
});

const updateTable = asyncHandler(async (req, res) => {
  const table = await adminService.updateTable(req.cafeId, req.params.id, req.body);
  res.json(table);
});

const regenerateQr = asyncHandler(async (req, res) => {
  const table = await adminService.regenerateTableQr(req.cafeId, req.params.id);
  res.json(table);
});

// Dynamic Cafe Zones
const getZones = asyncHandler(async (req, res) => {
  const zones = await adminService.listZones(req.cafeId);
  res.json(zones);
});

const createZone = asyncHandler(async (req, res) => {
  const zone = await adminService.createZone(req.cafeId, req.body);
  res.status(201).json(zone);
});

const updateZone = asyncHandler(async (req, res) => {
  const zone = await adminService.updateZone(req.cafeId, req.params.id, req.body);
  res.json(zone);
});

// Staff Activity
const getStaffActivity = asyncHandler(async (req, res) => {
  const activity = await adminService.getStaffActivity(req.cafeId);
  res.json(activity);
});

// Operations & Revenue Dashboard
const getDashboard = asyncHandler(async (req, res) => {
  const stats = await adminService.getDashboardStats(req.cafeId);
  res.json(stats);
});

const getMyNetworkIp = asyncHandler(async (req, res) => {
  const cafe = await adminService.getCafeSettings(req.cafeId);
  res.json({
    ip: getClientIp(req),
    requireStaffIpCheck: Boolean(cafe.requireStaffIpCheck),
    allowedPublicIps: cafe.allowedPublicIps || '',
  });
});

const toggleNetworkSecurity = asyncHandler(async (req, res) => {
  const updated = await adminService.toggleCafeNetworkSecurity({
    cafeId: req.cafeId,
    actorUserId: req.user.id,
    requireStaffIpCheck: req.body.requireStaffIpCheck,
    allowedPublicIps: req.body.allowedPublicIps,
    useCurrentIp: Boolean(req.body.useCurrentIp),
    currentIp: getClientIp(req),
  });
  emitCafeSettingsUpdated(req.app.get('io'), req.cafeId, updated);
  res.json(updated);
});

module.exports = {
  getCafe,
  updateCafe,
  uploadAsset,
  getAddonCategories,
  createAddonCategory,
  updateAddonCategory,
  getAddons,
  createAddon,
  updateAddon,
  toggleAddon,
  getMenu,
  createMenu,
  updateMenu,
  toggleMenu,
  toggleVariant,
  getZones,
  createZone,
  updateZone,
  getTables,
  createTable,
  updateTable,
  regenerateQr,
  getStaffActivity,
  getDashboard,
  getMyNetworkIp,
  toggleNetworkSecurity,
};
