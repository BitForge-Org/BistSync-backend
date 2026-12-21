const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawn } = require("child_process");
const logger = require("../common/utils/logger");

let backupTimer = null;

const getBackupDirectory = () =>
  path.resolve(process.env.LOCAL_BACKUP_DIR || "./backups");

const formatTimestamp = (date) => date.toISOString().replace(/[:.]/g, "-");

const dumpDatabase = (databaseUrl, outputPath) => {
  const parsed = new URL(databaseUrl);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!database) throw new Error("DATABASE_URL must include a database name");

  const args = [
    "--single-transaction",
    "--skip-lock-tables",
    "--routines",
    "--triggers",
    "--host",
    parsed.hostname,
    "--port",
    parsed.port || "3306",
    "--user",
    decodeURIComponent(parsed.username),
    "--databases",
    database,
  ];
  const partialPath = `${outputPath}.partial`;

  const runWithBinary = (binary) =>
    new Promise((resolve, reject) => {
      const output = fs.createWriteStream(partialPath, { flags: "wx" });
      const child = spawn(binary, args, {
        env: { ...process.env, MYSQL_PWD: decodeURIComponent(parsed.password) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stderr = "";
      let exitCode = null;
      let streamFinished = false;
      let settled = false;

      const finish = (error) => {
        if (settled || exitCode === null || !streamFinished) return;
        settled = true;
        if (error || exitCode !== 0) {
          reject(
            error ||
              new Error(
                stderr.trim() || `${binary} exited with code ${exitCode}`,
              ),
          );
        } else {
          resolve();
        }
      };

      child.stdout.pipe(output);
      child.stderr.on("data", (chunk) => {
        if (stderr.length < 4000)
          stderr += chunk.toString().slice(0, 4000 - stderr.length);
      });
      output.on("finish", () => {
        streamFinished = true;
        finish();
      });
      output.on("error", (error) => finish(error));
      child.on("error", (error) => {
        exitCode = 1;
        finish(error);
      });
      child.on("close", (code) => {
        exitCode = code;
        if (!output.writableEnded) output.end();
        finish();
      });
    });

  return runWithBinary("mysqldump")
    .catch(async (error) => {
      await fsp.rm(partialPath, { force: true });
      if (error.code !== "ENOENT") throw error;
      return runWithBinary("mariadb-dump");
    })
    .then(async () => {
      await fsp.rename(partialPath, outputPath);
    });
};

const removeExpiredBackups = async (directory) => {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const files = await fsp.readdir(directory, { withFileTypes: true });
  await Promise.all(
    files
      .filter(
        (entry) => entry.isFile() && /^cafe-pos-.*\.sql$/.test(entry.name),
      )
      .map(async (entry) => {
        const fullPath = path.join(directory, entry.name);
        const stat = await fsp.stat(fullPath);
        if (stat.mtimeMs < cutoff) await fsp.rm(fullPath, { force: true });
      }),
  );
};

const runLocalBackup = async () => {
  if (process.env.SYNC_MODE !== "HUB") return null;
  if (!process.env.DATABASE_URL) {
    logger.warn("Local backup skipped because DATABASE_URL is missing");
    return null;
  }

  const directory = getBackupDirectory();
  const backupPath = path.join(
    directory,
    `cafe-pos-${formatTimestamp(new Date())}.sql`,
  );
  try {
    await fsp.mkdir(directory, { recursive: true });
    await dumpDatabase(process.env.DATABASE_URL, backupPath);
    await removeExpiredBackups(directory);
    logger.info({ backupPath }, "Local database backup complete");
    return backupPath;
  } catch (error) {
    await fsp.rm(`${backupPath}.partial`, { force: true }).catch(() => {});
    logger.warn({ err: error.message }, "Local database backup failed");
    return null;
  }
};

const scheduleNextBackup = () => {
  const now = new Date();
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
  );
  backupTimer = setTimeout(async () => {
    await runLocalBackup();
    scheduleNextBackup();
  }, nextMidnight.getTime() - now.getTime());
  backupTimer.unref?.();
};

const startLocalBackupSchedule = () => {
  if (process.env.SYNC_MODE !== "HUB" || backupTimer) return;
  scheduleNextBackup();
};

const stopLocalBackupSchedule = () => {
  if (backupTimer) clearTimeout(backupTimer);
  backupTimer = null;
};

module.exports = {
  runLocalBackup,
  startLocalBackupSchedule,
  stopLocalBackupSchedule,
};
