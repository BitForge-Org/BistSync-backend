const prisma = require("../../config/db");
const AppError = require("../../common/errors/AppError");
const { recordAudit } = require("../../common/services/audit.service");
const { enqueueSyncEvent } = require("../../sync/outbox");

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const LATE_GRACE_MINUTES = 10;

const toIstDate = (date = new Date()) =>
  new Date(new Date(date).getTime() + IST_OFFSET_MS);

const getIstDayKey = (date = new Date()) =>
  toIstDate(date).toISOString().slice(0, 10);

const getIstMinutesOfDay = (date = new Date()) => {
  const ist = toIstDate(date);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
};

const parseShiftMinutes = (hhmm) => {
  if (!hhmm || typeof hhmm !== "string") return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
};

const computeIsLate = (expectedShiftStart, clockInAt) => {
  const expectedMins = parseShiftMinutes(expectedShiftStart);
  if (expectedMins === null) return false;
  return getIstMinutesOfDay(clockInAt) > expectedMins + LATE_GRACE_MINUTES;
};

const autoCloseStaleOpenAttendances = async (tx, userId, now = new Date()) => {
  const todayKey = getIstDayKey(now);
  const openRows = await tx.staffAttendance.findMany({
    where: { userId, clockOutAt: null },
  });

  for (const row of openRows) {
    if (getIstDayKey(row.clockInAt) !== todayKey) {
      const totalMinutes = Math.max(
        1,
        Math.round((now.getTime() - new Date(row.clockInAt).getTime()) / 60000),
      );
      const updated = await tx.staffAttendance.update({
        where: { id: row.id },
        data: {
          clockOutAt: now,
          totalMinutes,
          status: "AUTO_CLOSED",
          notes: row.notes
            ? `${row.notes} [Auto-closed at next shift]`
            : "Auto-closed from previous day",
        },
      });
      await enqueueSyncEvent(tx, {
        cafeId: row.cafeId,
        entityType: "ATTENDANCE",
        entityId: updated.id,
        payload: updated,
      });
    }
  }
};

const clockInUser = async ({
  cafeId,
  userId,
  ip = null,
  lat = null,
  lng = null,
  notes = null,
  source = "MANUAL",
}) => {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    await autoCloseStaleOpenAttendances(tx, userId, now);

    const existingOpen = await tx.staffAttendance.findFirst({
      where: { cafeId, userId, clockOutAt: null },
      orderBy: { clockInAt: "desc" },
    });

    if (existingOpen) {
      return { attendance: existingOpen, alreadyClockedIn: true };
    }

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { expectedShiftStart: true, name: true, role: true },
    });

    const isLate = computeIsLate(user?.expectedShiftStart, now);
    const created = await tx.staffAttendance.create({
      data: {
        cafeId,
        userId,
        clockInAt: now,
        clockInIp: ip ? String(ip).slice(0, 64) : null,
        clockInLat:
          lat !== null && lat !== undefined && lat !== "" ? Number(lat) : null,
        clockInLng:
          lng !== null && lng !== undefined && lng !== "" ? Number(lng) : null,
        isLate,
        status: isLate ? "LATE" : "PRESENT",
        notes: notes ? String(notes).trim() : null,
      },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "ATTENDANCE",
      entityId: created.id,
      payload: created,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId: userId,
        action: "STAFF_CLOCKED_IN",
        entityType: "StaffAttendance",
        entityId: created.id,
        metadata: {
          source,
          isLate,
          status: created.status,
          clockInIp: created.clockInIp,
        },
      },
      tx,
    );

    return { attendance: created, alreadyClockedIn: false };
  });
};

const clockOutUser = async ({ cafeId, userId, notes = null }) => {
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const openRow = await tx.staffAttendance.findFirst({
      where: { cafeId, userId, clockOutAt: null },
      orderBy: { clockInAt: "desc" },
    });

    if (!openRow) {
      throw new AppError(
        "You are not currently clocked in.",
        400,
        "NOT_CLOCKED_IN",
      );
    }

    const totalMinutes = Math.max(
      1,
      Math.round(
        (now.getTime() - new Date(openRow.clockInAt).getTime()) / 60000,
      ),
    );

    const updated = await tx.staffAttendance.update({
      where: { id: openRow.id },
      data: {
        clockOutAt: now,
        totalMinutes,
        ...(notes && String(notes).trim()
          ? {
              notes: openRow.notes
                ? `${openRow.notes} | ${String(notes).trim()}`
                : String(notes).trim(),
            }
          : {}),
      },
    });
    await enqueueSyncEvent(tx, {
      cafeId,
      entityType: "ATTENDANCE",
      entityId: updated.id,
      payload: updated,
    });

    await recordAudit(
      {
        cafeId,
        actorUserId: userId,
        action: "STAFF_CLOCKED_OUT",
        entityType: "StaffAttendance",
        entityId: updated.id,
        metadata: { totalMinutes },
      },
      tx,
    );

    return updated;
  });
};

const getMyAttendance = async ({ cafeId, userId }) => {
  const now = new Date();
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );

  const [activeSession, recentRecords, monthRecords] = await Promise.all([
    prisma.staffAttendance.findFirst({
      where: { cafeId, userId, clockOutAt: null },
      orderBy: { clockInAt: "desc" },
    }),
    prisma.staffAttendance.findMany({
      where: { cafeId, userId },
      orderBy: { clockInAt: "desc" },
      take: 30,
    }),
    prisma.staffAttendance.findMany({
      where: { cafeId, userId, clockInAt: { gte: monthStart } },
      select: { totalMinutes: true, isLate: true, status: true },
    }),
  ]);

  const totalMinutesThisMonth = monthRecords.reduce(
    (sum, r) => sum + Number(r.totalMinutes || 0),
    0,
  );
  const lateCountThisMonth = monthRecords.filter((r) => r.isLate).length;

  return {
    activeSession,
    recentRecords,
    monthlySummary: {
      shiftsCount: monthRecords.length,
      totalMinutes: totalMinutesThisMonth,
      totalHours: Math.round((totalMinutesThisMonth / 60) * 100) / 100,
      lateCount: lateCountThisMonth,
    },
  };
};

const getCafeAttendanceSummary = async ({ cafeId, from = null, to = null }) => {
  const now = new Date();
  const defaultStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const startDate = from ? new Date(from) : defaultStart;
  const endDate = to ? new Date(to) : now;

  const [staffUsers, openAttendances, records] = await Promise.all([
    prisma.user.findMany({
      where: {
        cafeId,
        isActive: true,
        role: { in: ["MANAGER", "WAITER", "KITCHEN", "OWNER"] },
      },
      select: {
        id: true,
        name: true,
        phone: true,
        role: true,
        expectedShiftStart: true,
        expectedShiftEnd: true,
        requireClockInToOperate: true,
        planLocked: true,
      },
      orderBy: [{ role: "asc" }, { name: "asc" }],
    }),
    prisma.staffAttendance.findMany({
      where: { cafeId, clockOutAt: null },
      orderBy: { clockInAt: "desc" },
    }),
    prisma.staffAttendance.findMany({
      where: {
        cafeId,
        clockInAt: { gte: startDate, lte: endDate },
      },
      include: {
        user: { select: { id: true, name: true, phone: true, role: true } },
      },
      orderBy: { clockInAt: "desc" },
      take: 200,
    }),
  ]);

  const openByUser = new Map();
  for (const row of openAttendances) {
    if (!openByUser.has(row.userId)) openByUser.set(row.userId, row);
  }

  const aggByUser = new Map();
  for (const r of records) {
    const prev = aggByUser.get(r.userId) || {
      userId: r.userId,
      name: r.user?.name || "Staff",
      role: r.user?.role || "WAITER",
      shiftsCount: 0,
      totalMinutes: 0,
      lateCount: 0,
      autoClosedCount: 0,
    };
    prev.shiftsCount += 1;
    prev.totalMinutes += Number(r.totalMinutes || 0);
    if (r.isLate) prev.lateCount += 1;
    if (r.status === "AUTO_CLOSED") prev.autoClosedCount += 1;
    aggByUser.set(r.userId, prev);
  }

  const liveRoster = staffUsers.map((u) => {
    const active = openByUser.get(u.id) || null;
    return {
      ...u,
      isClockedIn: Boolean(active),
      activeAttendance: active,
    };
  });

  const monthlyStaffStats = Array.from(aggByUser.values()).map((s) => ({
    ...s,
    totalHours: Math.round((s.totalMinutes / 60) * 100) / 100,
  }));

  return {
    liveRoster,
    records,
    monthlyStaffStats,
    window: { from: startDate.toISOString(), to: endDate.toISOString() },
  };
};

module.exports = {
  clockInUser,
  clockOutUser,
  getMyAttendance,
  getCafeAttendanceSummary,
};
