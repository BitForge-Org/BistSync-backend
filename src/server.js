const http = require("http");
const { Server } = require("socket.io");

const env = require("./config/env");
const prisma = require("./config/db");
const logger = require("./common/utils/logger");
const { createApp } = require("./app");
const initializeSockets = require("./sockets/socketHandler");
const { startPoolMonitor } = require("./modules/pool/poolMonitor");
const { startSyncWorker, stopSyncWorker } = require("./sync/syncWorker");
const {
  startLocalBackupSchedule,
  stopLocalBackupSchedule,
} = require("./sync/localBackup");

const app = createApp();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => callback(null, env.isAllowedOrigin(origin)),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  },
});

app.set("io", io);
initializeSockets(io);
const stopPoolMonitor = startPoolMonitor(io);
startSyncWorker();
startLocalBackupSchedule();

server.listen(env.PORT, () => {
  logger.info(
    { port: env.PORT },
    `Server running on http://localhost:${env.PORT}`,
  );
});

const shutdown = async (signal) => {
  logger.info({ signal }, "Received shutdown signal, draining connections...");
  stopPoolMonitor();
  stopSyncWorker();
  stopLocalBackupSchedule();
  io.close(() => {
    server.close(async () => {
      await prisma.$disconnect();
      logger.info("HTTP server and MySQL connections closed cleanly.");
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), 10000).unref();
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
