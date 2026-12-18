const asyncHandler = require('../../common/utils/asyncHandler');
const { getClientIp } = require('../../common/utils/ip');
const attendanceService = require('./attendance.service');

const clockInHandler = asyncHandler(async (req, res) => {
  const result = await attendanceService.clockInUser({
    cafeId: req.cafeId,
    userId: req.user.id,
    ip: getClientIp(req),
    lat: req.body?.lat,
    lng: req.body?.lng,
    notes: req.body?.notes,
    source: 'MANUAL',
  });
  res.status(result.alreadyClockedIn ? 200 : 201).json(result);
});

const clockOutHandler = asyncHandler(async (req, res) => {
  const updated = await attendanceService.clockOutUser({
    cafeId: req.cafeId,
    userId: req.user.id,
    notes: req.body?.notes,
  });
  res.json(updated);
});

const getMyAttendanceHandler = asyncHandler(async (req, res) => {
  const summary = await attendanceService.getMyAttendance({
    cafeId: req.cafeId,
    userId: req.user.id,
  });
  res.json(summary);
});

const getSummaryHandler = asyncHandler(async (req, res) => {
  const summary = await attendanceService.getCafeAttendanceSummary({
    cafeId: req.cafeId,
    from: req.query.from || null,
    to: req.query.to || null,
  });
  res.json(summary);
});

module.exports = {
  clockInHandler,
  clockOutHandler,
  getMyAttendanceHandler,
  getSummaryHandler,
};
