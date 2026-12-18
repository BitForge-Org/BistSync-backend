const asyncHandler = require('../../common/utils/asyncHandler');
const poolService = require('./pool.service');
const {
  emitWalletTopupRequested,
  emitWalletUpdated,
  emitFloorUpdated,
} = require('../../sockets/socketEvents');

const requestQrTopupHandler = asyncHandler(async (req, res) => {
  const result = await poolService.requestQrWalletTopup({
    qrToken: req.params.qrToken,
    customerId: req.body.customerId,
    sessionId: req.body.sessionId || null,
    minutes: req.body.minutes,
    amountPaid: req.body.amountPaid,
    paymentMethod: req.body.paymentMethod,
  });

  emitWalletTopupRequested(req.app.get('io'), result.cafeId, {
    transaction: result.transaction,
    tableCode: result.tableCode,
  });

  res.status(201).json(result);
});

const getPublicCustomerWalletHandler = asyncHandler(async (req, res) => {
  const wallet = await poolService.getPublicCustomerWallet(req.params.customerId, {
    sessionId: req.query.sessionId || '',
    qrToken: req.query.qrToken || '',
  });
  res.json(wallet);
});

const getPendingTopupsHandler = asyncHandler(async (req, res) => {
  const items = await poolService.getPendingWalletTopups(req.cafeId);
  res.json(items);
});

const approveWalletTopupHandler = asyncHandler(async (req, res) => {
  const result = await poolService.approveWalletTopup({
    cafeId: req.cafeId,
    transactionId: req.params.id,
    actorUserId: req.user.id,
  });

  emitWalletUpdated(req.app.get('io'), req.cafeId, result.sessionId, {
    type: 'TOPUP_APPROVED',
    customerId: result.customer.id,
    poolWalletMinutes: result.customer.poolWalletMinutes,
    transaction: result.transaction,
  });

  res.json(result);
});

const rejectWalletTopupHandler = asyncHandler(async (req, res) => {
  const result = await poolService.rejectWalletTopup({
    cafeId: req.cafeId,
    transactionId: req.params.id,
    reason: req.body?.reason,
    actorUserId: req.user.id,
  });

  emitWalletUpdated(req.app.get('io'), req.cafeId, result.sessionId, {
    type: 'TOPUP_REJECTED',
    customerId: result.customerId,
    poolWalletMinutes: result.customer.poolWalletMinutes,
    transaction: result.transaction,
  });

  res.json(result);
});

const directCounterRechargeHandler = asyncHandler(async (req, res) => {
  const result = await poolService.directCounterRecharge({
    cafeId: req.cafeId,
    name: req.body.name,
    phone: req.body.phone,
    minutes: req.body.minutes,
    amountPaid: req.body.amountPaid,
    paymentMethod: req.body.paymentMethod,
    notes: req.body.notes,
    actorUserId: req.user.id,
  });

  emitWalletUpdated(req.app.get('io'), req.cafeId, result.sessionId, {
    type: 'COUNTER_RECHARGE',
    customerId: result.customer.id,
    poolWalletMinutes: result.customer.poolWalletMinutes,
    transaction: result.transaction,
  });

  res.status(201).json(result);
});

const broadcastPoolState = (io, result, type, walletType) => {
  if (!io) return;
  emitFloorUpdated(io, result.cafeId, {
    type,
    tableId: result.tableId,
    sessionId: result.sessionId,
    poolLog: result.poolLog,
  });
  if (result.sessionId) {
    io.to(`session_${result.sessionId}`).emit('session_updated', {
      type,
      poolLog: result.poolLog,
      carriedForwardMins: result.carriedForwardMins || 0,
    });
  }
  if (walletType && result.customer) {
    emitWalletUpdated(io, result.cafeId, result.sessionId, {
      type: walletType,
      customerId: result.customer.id,
      poolWalletMinutes: result.customer.poolWalletMinutes,
    });
  }
};

const getCustomerWalletByPhoneHandler = asyncHandler(async (req, res) => {
  const wallet = await poolService.getCustomerWalletByPhone(req.cafeId, req.params.phone);
  res.json(wallet);
});

const searchCustomersHandler = asyncHandler(async (req, res) => {
  const customers = await poolService.searchCustomersByPhone(req.cafeId, req.query.q || '');
  res.json(customers);
});

const getWalletDashboardHandler = asyncHandler(async (req, res) => {
  const dashboard = await poolService.getWalletDashboard(req.cafeId, req.query.search || '');
  res.json(dashboard);
});

const getWalletRechargesHandler = asyncHandler(async (req, res) => {
  const items = await poolService.getWalletRecharges(req.cafeId, {
    status: req.query.status || 'ALL',
    search: req.query.search || '',
  });
  res.json(items);
});

const startStaffPoolHandler = asyncHandler(async (req, res) => {
  const result = await poolService.startPoolSessionRun({
    cafeId: req.cafeId,
    tableId: req.body.tableId || null,
    sessionId: req.body.sessionId || null,
    customerId: req.body.customerId || null,
    customerPhone: req.body.customerPhone || null,
    customerName: req.body.customerName || null,
    billingMode: req.body.billingMode,
    allocatedMins: req.body.allocatedMins || 0,
    actorUserId: req.user.id,
  });

  broadcastPoolState(
    req.app.get('io'),
    result,
    'POOL_STARTED',
    result.poolLog.billingMode === 'PREPAID' ? 'POOL_DEDUCTION' : null
  );

  res.status(201).json(result);
});

const stopStaffPoolHandler = asyncHandler(async (req, res) => {
  const result = await poolService.stopPoolSessionRun({
    poolLogId: req.params.poolLogId,
    cafeId: req.cafeId,
    actorUserId: req.user.id,
  });

  broadcastPoolState(
    req.app.get('io'),
    result,
    'POOL_STOPPED',
    result.carriedForwardMins > 0 ? 'POOL_CARRY_FORWARD' : null
  );

  res.json(result);
});

module.exports = {
  requestQrTopupHandler,
  getPublicCustomerWalletHandler,
  getCustomerWalletByPhoneHandler,
  searchCustomersHandler,
  getWalletDashboardHandler,
  getWalletRechargesHandler,
  getPendingTopupsHandler,
  approveWalletTopupHandler,
  rejectWalletTopupHandler,
  directCounterRechargeHandler,
  startStaffPoolHandler,
  stopStaffPoolHandler,
};
