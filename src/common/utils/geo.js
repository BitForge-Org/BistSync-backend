const AppError = require('../errors/AppError');

const EARTH_RADIUS_METERS = 6371000;

/**
 * Computes Haversine distance in meters between two WGS84 coordinates.
 */
const haversineDistanceMeters = (lat1, lng1, lat2, lng2) => {
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
};

/**
 * Evaluates whether a QR guest request passes cafe geofencing rules.
 * Supports table-level 2-hour waiter bypass windows when configured in SOFT_BYPASS or STRICT mode.
 */
const assertTableGeofence = ({ cafe, table, lat, lng }) => {
  if (!cafe?.requireQrGeofence) return { allowed: true };
  if (cafe.geoLat === null || cafe.geoLat === undefined || cafe.geoLng === null || cafe.geoLng === undefined) {
    return { allowed: true, unconfigured: true };
  }

  if (table?.geofenceBypassUntil && new Date(table.geofenceBypassUntil) > new Date()) {
    return { allowed: true, bypassed: true, bypassUntil: table.geofenceBypassUntil };
  }

  const radius = Number(cafe.geoRadiusMeters) || 150;
  const mode = cafe.qrGeofenceMode || 'SOFT_BYPASS';

  const hasCoords =
    lat !== undefined &&
    lat !== null &&
    lat !== '' &&
    lng !== undefined &&
    lng !== null &&
    lng !== '' &&
    Number.isFinite(Number(lat)) &&
    Number.isFinite(Number(lng));

  if (!hasCoords) {
    throw new AppError(
      'Location permission is required to access the table menu at this cafe.',
      403,
      'LOCATION_REQUIRED',
      {
        qrGeofenceMode: mode,
        geoRadiusMeters: radius,
        tableId: table?.id || null,
        tableCode: table?.tableCode || null,
      }
    );
  }

  const distanceMeters = Math.round(
    haversineDistanceMeters(Number(lat), Number(lng), Number(cafe.geoLat), Number(cafe.geoLng))
  );

  if (distanceMeters > radius) {
    throw new AppError(
      `You appear to be ${distanceMeters}m away (allowed radius: ${radius}m).`,
      403,
      'OUTSIDE_CAFE_RADIUS',
      {
        distanceMeters,
        geoRadiusMeters: radius,
        qrGeofenceMode: mode,
        tableId: table?.id || null,
        tableCode: table?.tableCode || null,
      }
    );
  }

  return { allowed: true, distanceMeters };
};

module.exports = { haversineDistanceMeters, assertTableGeofence };
