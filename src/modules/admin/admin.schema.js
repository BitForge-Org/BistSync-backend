const validateCafeSettings = (body) => {
  const errors = [];
  if (body.staffCancelPin !== undefined && !/^\d{4}$/.test(String(body.staffCancelPin))) {
    errors.push('staffCancelPin must be exactly 4 digits');
  }
  if (
    body.kdsMode !== undefined &&
    !['SINGLE', 'VEG_NONVEG', 'CATEGORY_SPLIT'].includes(body.kdsMode)
  ) {
    errors.push('kdsMode must be SINGLE, VEG_NONVEG, or CATEGORY_SPLIT');
  }
  if (body.themeMode !== undefined && !['LIGHT', 'DARK'].includes(body.themeMode)) {
    errors.push('themeMode must be LIGHT or DARK');
  }
  if (
    body.printerPaperWidth !== undefined &&
    !['THERMAL_58MM', 'THERMAL_80MM', 'A4'].includes(body.printerPaperWidth)
  ) {
    errors.push('printerPaperWidth must be THERMAL_58MM, THERMAL_80MM, or A4');
  }
  if (
    body.gstPercentage !== undefined &&
    (!Number.isFinite(Number(body.gstPercentage)) || Number(body.gstPercentage) < 0)
  ) {
    errors.push('gstPercentage cannot be negative');
  }
  if (body.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.contactEmail).trim())) {
    errors.push('contactEmail must be a valid email address');
  }
  return errors;
};

const validateCafeAddon = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('Add-on name is required');
  if (
    body.price === undefined ||
    !Number.isFinite(Number(body.price)) ||
    Number(body.price) < 0
  ) {
    errors.push('Valid non-negative price is required');
  }
  if (body.category !== undefined && !String(body.category).trim()) {
    errors.push('category cannot be empty');
  }
  return errors;
};

const validateCafeZone = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('Zone name is required');
  if (body.sortOrder !== undefined && !Number.isInteger(Number(body.sortOrder))) {
    errors.push('sortOrder must be an integer');
  }
  return errors;
};

const validateAddonCategory = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('Category name is required');
  if (body.sortOrder !== undefined && !Number.isInteger(Number(body.sortOrder))) {
    errors.push('sortOrder must be an integer');
  }
  return errors;
};

const validateCreateMenu = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('name is required');
  if (!body.category || !String(body.category).trim()) errors.push('category is required');

  const hasVariants = Array.isArray(body.variants) && body.variants.length > 0;
  if (body.basePrice === undefined && !hasVariants) {
    errors.push('basePrice or at least one variant is required');
  }
  if (
    body.basePrice !== undefined &&
    (!Number.isFinite(Number(body.basePrice)) || Number(body.basePrice) < 0)
  ) {
    errors.push('basePrice cannot be negative');
  }
  if (
    body.taxPercentage !== undefined &&
    (!Number.isFinite(Number(body.taxPercentage)) ||
      Number(body.taxPercentage) < 0 ||
      Number(body.taxPercentage) > 100)
  ) {
    errors.push('taxPercentage must be between 0 and 100');
  }
  if (body.addonIds !== undefined && !Array.isArray(body.addonIds)) {
    errors.push('addonIds must be an array of CafeAddon IDs');
  }
  return errors;
};

const validateCreateTable = (body) => {
  const errors = [];
  if (!body.tableCode || !String(body.tableCode).trim()) {
    errors.push('tableCode is required (e.g., T01 or Pool001)');
  }
  const type = body.type || 'REGULAR';
  if (!['REGULAR', 'POOL'].includes(type)) {
    errors.push('type must be REGULAR or POOL');
  }
  if (type === 'POOL' && (!Number.isFinite(Number(body.hourlyRate)) || Number(body.hourlyRate) <= 0)) {
    errors.push('POOL tables require an hourlyRate greater than 0');
  }
  if (
    body.seatingCapacity !== undefined &&
    (!Number.isInteger(Number(body.seatingCapacity)) || Number(body.seatingCapacity) < 1)
  ) {
    errors.push('seatingCapacity must be a positive integer');
  }
  if (body.zone !== undefined && !String(body.zone).trim()) {
    errors.push('zone cannot be empty');
  }
  return errors;
};

module.exports = {
  validateCafeSettings,
  validateCafeAddon,
  validateCafeZone,
  validateAddonCategory,
  validateCreateMenu,
  validateCreateTable,
};
