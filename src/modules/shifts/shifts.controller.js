const asyncHandler = require('../../common/utils/asyncHandler');
const shiftsService = require('./shifts.service');
const { emitShiftClosed } = require('../../sockets/socketEvents');

const getCurrentShiftHandler = asyncHandler(async (req, res) => {
  const result = await shiftsService.getCurrentShift(req.cafeId);
  res.json(result);
});

const openShiftHandler = asyncHandler(async (req, res) => {
  const result = await shiftsService.openShift(req.cafeId, req.user.id, req.body || {});
  res.status(201).json(result);
});

const addPettyCashHandler = asyncHandler(async (req, res) => {
  const result = await shiftsService.addPettyCash(
    req.cafeId,
    req.params.shiftId,
    req.user.id,
    req.body || {}
  );
  res.status(201).json(result);
});

const closeShiftHandler = asyncHandler(async (req, res) => {
  const result = await shiftsService.closeShift(
    req.cafeId,
    req.params.shiftId,
    req.user.id,
    req.body || {}
  );
  emitShiftClosed(req.app.get('io'), req.cafeId, {
    shiftId: result.shift.id,
    expectedCash: result.shift.expectedCash,
    actualCountedCash: result.shift.actualCountedCash,
    variance: result.shift.variance,
    closedByUserId: req.user.id,
  });
  res.json(result);
});

const getOwnerRedFlagsHandler = asyncHandler(async (req, res) => {
  const result = await shiftsService.getOwnerRedFlags(req.cafeId);
  res.json(result);
});

module.exports = {
  getCurrentShiftHandler,
  openShiftHandler,
  addPettyCashHandler,
  closeShiftHandler,
  getOwnerRedFlagsHandler,
};
