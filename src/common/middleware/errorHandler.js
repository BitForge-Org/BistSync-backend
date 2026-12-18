const AppError = require('../errors/AppError');
const logger = require('../utils/logger');

const errorHandler = (err, req, res, next) => {
  const requestId = req.requestId || null;

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
      requestId,
      ...(err.details && { details: err.details }),
    });
  }

  if (err.name === 'MulterError') {
    return res.status(400).json({
      error: err.message,
      code: 'UPLOAD_ERROR',
      requestId,
    });
  }

  // Prisma Unique Constraint Violation
  if (err.code === 'P2002') {
    return res.status(409).json({
      error: 'A record with these unique details already exists',
      code: 'DUPLICATE_RECORD',
      requestId,
    });
  }

  // Prisma Record Not Found
  if (err.code === 'P2025') {
    return res.status(404).json({
      error: 'Requested record was not found',
      code: 'NOT_FOUND',
      requestId,
    });
  }

  // Prisma Value Too Long for Column
  if (err.code === 'P2000') {
    const column = err.meta?.column_name;
    return res.status(400).json({
      error: column
        ? `Value is too long for field: ${column}`
        : 'One of the provided fields exceeds the maximum allowed length',
      code: 'VALUE_TOO_LONG',
      requestId,
    });
  }

  logger.error(
    {
      requestId,
      method: req.method,
      path: req.originalUrl,
      userId: req.user?.id || null,
      cafeId: req.cafeId || null,
      err: { message: err.message, stack: err.stack, code: err.code },
    },
    'Unhandled Server Error'
  );

  return res.status(500).json({
    error: 'Internal server error',
    code: 'INTERNAL_ERROR',
    requestId,
  });
};

module.exports = errorHandler;
