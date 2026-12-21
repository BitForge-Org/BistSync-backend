require('dotenv').config();

const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: Number(process.env.PORT) || 5000,
  DATABASE_URL: process.env.DATABASE_URL,
  JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET,
  JWT_REFRESH_SECRET:
    process.env.JWT_REFRESH_SECRET || `${process.env.JWT_SECRET}_refresh`,
  ACCESS_TOKEN_TTL: process.env.ACCESS_TOKEN_TTL || '15m',
  REFRESH_TOKEN_TTL_DAYS: Number(process.env.REFRESH_TOKEN_TTL_DAYS) || 7,
  FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:5173',
  QR_DOMAIN_TEMPLATE: process.env.QR_DOMAIN_TEMPLATE || '',
};

if (!env.JWT_ACCESS_SECRET) {
  throw new Error('FATAL: JWT_ACCESS_SECRET (or JWT_SECRET) is missing.');
}

const LOCAL_LAN_ORIGIN_RE =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;

env.isAllowedOrigin = (origin) => {
  if (!origin) return true;
  if (origin === env.FRONTEND_URL) return true;
  if (/^https:\/\/([a-z0-9-]+\.)?tabcore\.tech$/i.test(origin)) return true;
  if (env.NODE_ENV !== 'production' && LOCAL_LAN_ORIGIN_RE.test(origin)) {
    return true;
  }
  return false;
};

module.exports = env;
