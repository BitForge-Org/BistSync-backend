const fs = require('fs');
const path = require('path');
const pino = require('pino');
const env = require('../../config/env');

const logsDir = path.join(__dirname, '../../../logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const targets = [
  {
    target: 'pino/file',
    level: 'info',
    options: { destination: path.join(logsDir, 'app.log'), mkdir: true },
  },
  {
    target: 'pino/file',
    level: 'error',
    options: { destination: path.join(logsDir, 'error.log'), mkdir: true },
  },
];

if (env.NODE_ENV === 'development') {
  targets.push({
    target: 'pino-pretty',
    level: 'info',
    options: { colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' },
  });
}

const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : 'info',
  base: { service: 'cafe-pool-pos-api' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: ['req.headers.authorization', 'body.password', 'body.pin', 'body.refreshToken'],
    censor: '[REDACTED]',
  },
  ...(env.NODE_ENV !== 'test' && { transport: { targets } }),
});

module.exports = logger;
