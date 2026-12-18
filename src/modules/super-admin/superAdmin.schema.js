const validateCreateCafe = (body) => {
  const errors = [];
  if (!body.name || !String(body.name).trim()) errors.push('Cafe name is required');
  if (!body.ownerName || !String(body.ownerName).trim()) errors.push('ownerName is required');
  if (!body.ownerPhone || !/^\d{8,15}$/.test(String(body.ownerPhone).trim())) {
    errors.push('Valid ownerPhone (8-15 digits) is required');
  }
  if (!body.ownerPassword || String(body.ownerPassword).length < 6) {
    errors.push('ownerPassword (min 6 chars) is required');
  }
  return errors;
};

const validateToggleCafeStatus = (body) => {
  const errors = [];
  if (typeof body.isActive !== 'boolean') {
    errors.push('isActive (boolean) is required');
  }
  return errors;
};

const validateUpdateCafe = (body) => {
  const errors = [];
  if (body.name !== undefined && !String(body.name).trim()) {
    errors.push('Cafe name cannot be empty');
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
  if (body.staffCancelPin !== undefined && !/^\d{4}$/.test(String(body.staffCancelPin))) {
    errors.push('staffCancelPin must be exactly 4 digits');
  }
  if (
    body.gstPercentage !== undefined &&
    (!Number.isFinite(Number(body.gstPercentage)) || Number(body.gstPercentage) < 0)
  ) {
    errors.push('gstPercentage cannot be negative');
  }
  if (
    body.contactEmail &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.contactEmail).trim())
  ) {
    errors.push('contactEmail must be a valid email address');
  }
  if (
    body.maxTables !== undefined &&
    (!Number.isInteger(Number(body.maxTables)) || Number(body.maxTables) < 1)
  ) {
    errors.push('maxTables must be an integer >= 1');
  }
  if (
    body.maxOperationalUsers !== undefined &&
    (!Number.isInteger(Number(body.maxOperationalUsers)) || Number(body.maxOperationalUsers) < 1)
  ) {
    errors.push('maxOperationalUsers must be an integer >= 1');
  }
  if (
    body.qrGeofenceMode !== undefined &&
    !['STRICT', 'SOFT_BYPASS'].includes(body.qrGeofenceMode)
  ) {
    errors.push('qrGeofenceMode must be STRICT or SOFT_BYPASS');
  }
  if (
    body.geoRadiusMeters !== undefined &&
    (!Number.isInteger(Number(body.geoRadiusMeters)) || Number(body.geoRadiusMeters) < 25)
  ) {
    errors.push('geoRadiusMeters must be an integer >= 25');
  }
  if (body.geoLat !== undefined && body.geoLat !== null && body.geoLat !== '') {
    const lat = Number(body.geoLat);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      errors.push('geoLat must be between -90 and 90');
    }
  }
  if (body.geoLng !== undefined && body.geoLng !== null && body.geoLng !== '') {
    const lng = Number(body.geoLng);
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      errors.push('geoLng must be between -180 and 180');
    }
  }
  if (body.planExpiresAt !== undefined && body.planExpiresAt !== null && body.planExpiresAt !== '') {
    if (Number.isNaN(new Date(body.planExpiresAt).getTime())) {
      errors.push('planExpiresAt must be a valid date');
    }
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

module.exports = {
  validateCreateCafe,
  validateToggleCafeStatus,
  validateUpdateCafe,
  validateAddonCategory,
};
