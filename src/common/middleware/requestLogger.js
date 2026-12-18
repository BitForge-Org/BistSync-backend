const crypto = require('crypto');
const logger = require('../utils/logger');

const requestLogger = (req, res, next) => {
  const requestId = req.headers['x-request-id'] || crypto.randomUUID();
  const startTime = process.hrtime.bigint();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  req.log = logger.child({
    requestId,
    method: req.method,
    path: req.originalUrl,
  });

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startTime) / 1_000_000;
    const logPayload = {
      requestId,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Number(durationMs.toFixed(2)),
      userId: req.user?.id || null,
      role: req.user?.role || null,
      cafeId: req.cafeId || req.user?.cafeId || null,
      ip: req.ip,
      userAgent: req.headers['user-agent'] || null,
    };

    if (res.statusCode >= 500) {
      logger.error(logPayload, 'HTTP Request Failed');
    } else if (res.statusCode >= 400) {
      logger.warn(logPayload, 'HTTP Request Client Error');
    } else {
      logger.info(logPayload, 'HTTP Request Completed');
    }
  });

  next();
};

module.exports = requestLogger;
