const asyncHandler = require('../../common/utils/asyncHandler');
const orderService = require('./order.service');
const {
  emitOrderCreated,
  emitOrderAccepted,
  emitOrderRejected,
  emitOrderCancelled,
  emitKdsItemStatusUpdated,
  emitFloorUpdated,
  emitOrderEdited,
  emitLowStockAlert,
  emitInventoryUpdated,
  emitMenuUpdated,
} = require('../../sockets/socketEvents');

const emitInventoryEffects = (io, cafeId, effects) => {
  if (!io || !cafeId || !effects) return;
  if (effects.inventoryUpdated) {
    emitInventoryUpdated(io, cafeId, {
      lowStockCount: (effects.lowStockAlerts || []).length,
    });
  }
  for (const alert of effects.lowStockAlerts || []) {
    emitLowStockAlert(io, cafeId, alert);
  }
  if (effects.menuUpdated) {
    emitMenuUpdated(io, cafeId);
  }
};

const getPublicTable = asyncHandler(async (req, res) => {
  const context = await orderService.getPublicTableContext(req.params.qrToken, {
    lat: req.query.lat,
    lng: req.query.lng,
  });
  res.json(context);
});

const joinTableSession = asyncHandler(async (req, res) => {
  const result = await orderService.startOrJoinTableSession(req.params.qrToken, req.body);
  res.status(result.joinedExisting ? 200 : 201).json(result);
});

const createOrder = asyncHandler(async (req, res) => {
  const {
    sessionId,
    tableId,
    customerId,
    orderedByCustomerId,
    customerName,
    customerPhone,
    items,
    autoAccept = false,
  } = req.body;
  const order = await orderService.createOrderBatch({
    sessionId: sessionId || null,
    tableId: tableId || null,
    orderedByCustomerId: customerId || orderedByCustomerId || null,
    customerName,
    customerPhone,
    items,
    autoAccept: Boolean(autoAccept),
    actorUser: req.user || null,
  });

  const io = req.app.get('io');
  if (order.status === 'ACCEPTED') {
    emitOrderAccepted(io, order.session.cafeId, order.sessionId, order);
    emitInventoryEffects(io, order.session.cafeId, order._inventoryEffects);
    if (tableId) {
      emitFloorUpdated(io, order.session.cafeId, {
        type: 'TABLE_ORDER_CREATED',
        tableId,
        sessionId: order.sessionId,
        orderId: order.id,
      });
    }
  } else {
    emitOrderCreated(io, order.session.cafeId, order.sessionId, order);
  }

  res.status(201).json(order);
});

const getSession = asyncHandler(async (req, res) => {
  const session = await orderService.getSessionDetails(req.params.sessionId);
  res.json(session);
});

const getSessionReceiptHandler = asyncHandler(async (req, res) => {
  const receipt = await orderService.getSessionReceipt(req.cafeId, req.params.sessionId);
  res.json(receipt);
});

const getWaiterOrders = asyncHandler(async (req, res) => {
  const dashboard = await orderService.getWaiterDashboard(req.cafeId);
  res.json(dashboard);
});

const acceptOrder = asyncHandler(async (req, res) => {
  const order = await orderService.acceptOrder(req.cafeId, req.params.id, req.user.id);
  const io = req.app.get('io');
  emitOrderAccepted(io, req.cafeId, order.sessionId, order);
  emitInventoryEffects(io, req.cafeId, order._inventoryEffects);
  res.json(order);
});

const rejectOrder = asyncHandler(async (req, res) => {
  const reason = req.body?.cancelReason || req.body?.reason || 'Rejected by waiter';
  const order = await orderService.rejectOrder(req.cafeId, req.params.id, req.user.id, reason);
  emitOrderRejected(req.app.get('io'), req.cafeId, order.sessionId, order);
  res.json(order);
});

const serveOrderItem = asyncHandler(async (req, res) => {
  const item = await orderService.markItemServed(req.cafeId, req.params.itemId, req.user.id);
  emitKdsItemStatusUpdated(req.app.get('io'), req.cafeId, item.order.sessionId, item);
  res.json(item);
});

const cancelOrder = asyncHandler(async (req, res) => {
  const reason = req.body.cancelReason || req.body.reason;
  const order = await orderService.cancelOrderWithPin(
    req.cafeId,
    req.params.id,
    req.user.id,
    reason
  );
  emitOrderCancelled(req.app.get('io'), req.cafeId, order.sessionId, {
    orderId: order.id,
    cancelReason: order.cancelReason,
  });
  res.json(order);
});

const cancelOrderItem = asyncHandler(async (req, res) => {
  const reason = req.body.cancelReason || req.body.reason;
  const result = await orderService.cancelOrderItemWithPin(
    req.cafeId,
    req.params.itemId,
    req.user.id,
    reason
  );
  emitOrderCancelled(req.app.get('io'), req.cafeId, result.sessionId, {
    orderId: result.orderId,
    orderItemId: result.item.id,
    allItemsCancelled: result.allItemsCancelled,
  });
  res.json(result);
});

const mergeTablesHandler = asyncHandler(async (req, res) => {
  const result = await orderService.mergeTables({
    cafeId: req.cafeId,
    primaryTableId: req.body.primaryTableId,
    sourceTableIds: req.body.sourceTableIds,
    actorUserId: req.user.id,
  });
  emitFloorUpdated(req.app.get('io'), req.cafeId, { type: 'TABLES_MERGED', ...result });
  res.json(result);
});

const splitTableHandler = asyncHandler(async (req, res) => {
  const result = await orderService.splitTable({
    cafeId: req.cafeId,
    primaryTableId: req.body.primaryTableId,
    targetTableId: req.body.targetTableId,
    moveOrderItemIds: req.body.moveOrderItemIds || [],
    actorUserId: req.user.id,
  });
  emitFloorUpdated(req.app.get('io'), req.cafeId, { type: 'TABLES_SPLIT', ...result });
  res.json(result);
});

const createTakeawayOrderHandler = asyncHandler(async (req, res) => {
  const result = await orderService.createTakeawayOrder({
    cafeId: req.cafeId,
    customerName: req.body.customerName,
    customerPhone: req.body.customerPhone,
    items: req.body.items,
    actorUser: req.user,
  });
  const io = req.app.get('io');
  emitOrderAccepted(io, req.cafeId, result.session.id, result.order);
  emitInventoryEffects(io, req.cafeId, result.order?._inventoryEffects);
  emitFloorUpdated(io, req.cafeId, {
    type: 'TAKEAWAY_CREATED',
    sessionId: result.session.id,
  });
  res.status(201).json(result);
});

const editOrderItemsHandler = asyncHandler(async (req, res) => {
  const { order: updatedOrder, newlyAddedItems, inventoryEffects } =
    await orderService.editOrderItems({
      cafeId: req.cafeId,
      orderId: req.params.id,
      addItems: req.body.addItems || [],
      updateItems: req.body.updateItems || [],
      pin: req.body.pin || '',
      reason: req.body.reason || req.body.cancelReason || '',
      actorUserId: req.user.id,
    });
  const io = req.app.get('io');
  emitOrderEdited(io, req.cafeId, updatedOrder.sessionId, updatedOrder, newlyAddedItems);
  emitInventoryEffects(io, req.cafeId, inventoryEffects);
  res.json(updatedOrder);
});

const transferTableHandler = asyncHandler(async (req, res) => {
  const result = await orderService.transferTableSession({
    cafeId: req.cafeId,
    fromTableId: req.body.fromTableId,
    toTableId: req.body.toTableId,
    actorUserId: req.user.id,
  });
  const io = req.app.get('io');
  emitFloorUpdated(io, req.cafeId, {
    type: 'TABLE_TRANSFER',
    fromTableId: result.fromTableId,
    toTableId: result.toTableId,
    sessionId: result.session.id,
  });
  if (io) {
    io.to(`session_${result.session.id}`).emit('session_updated', {
      type: 'TABLE_TRANSFER',
      session: result.session,
    });
  }
  res.json(result);
});

const closeSessionHandler = asyncHandler(async (req, res) => {
  const result = await orderService.closeSession({
    cafeId: req.cafeId,
    sessionId: req.params.sessionId,
    method: req.body?.method || 'CASH',
    discountType: req.body?.discountType || null,
    discountValue: req.body?.discountValue || 0,
    discountReason: req.body?.discountReason || null,
    redeemLoyaltyPoints: req.body?.redeemLoyaltyPoints || 0,
    actorUserId: req.user.id,
  });

  const io = req.app.get('io');
  emitFloorUpdated(io, req.cafeId, {
    type: 'SESSION_CLOSED',
    sessionId: result.session.id,
    tableId: result.session.tableId || null,
    unmergedTableIds: result.unmergedTableIds,
  });
  if (io) {
    io.to(`session_${result.session.id}`).emit('session_updated', {
      type: 'SESSION_CLOSED',
      session: result.session,
      payment: result.payment,
      breakdown: result.breakdown,
    });
  }

  res.json(result);
});

const unlockTableGeofenceHandler = asyncHandler(async (req, res) => {
  const updated = await orderService.unlockTableGeofence({
    cafeId: req.cafeId,
    tableId: req.params.id,
    actorUserId: req.user.id,
  });
  emitFloorUpdated(req.app.get('io'), req.cafeId, {
    type: 'TABLE_GEOFENCE_UNLOCKED',
    tableId: updated.id,
    geofenceBypassUntil: updated.geofenceBypassUntil,
  });
  res.json(updated);
});

const refundSessionHandler = asyncHandler(async (req, res) => {
  const payment = await orderService.refundSessionPayment({
    cafeId: req.cafeId,
    sessionId: req.params.sessionId,
    amount: req.body?.amount,
    reason: req.body?.reason,
    pin: req.body?.pin,
    actorUserId: req.user.id,
  });
  res.json({ payment });
});

const getWhatsAppReceiptHandler = asyncHandler(async (req, res) => {
  const data = await orderService.getWhatsAppReceiptLink({
    cafeId: req.cafeId,
    sessionId: req.params.sessionId,
  });
  res.json(data);
});

module.exports = {
  getPublicTable,
  joinTableSession,
  createOrder,
  getSession,
  getSessionReceiptHandler,
  getWaiterOrders,
  acceptOrder,
  rejectOrder,
  serveOrderItem,
  cancelOrder,
  cancelOrderItem,
  mergeTablesHandler,
  splitTableHandler,
  createTakeawayOrderHandler,
  editOrderItemsHandler,
  transferTableHandler,
  closeSessionHandler,
  unlockTableGeofenceHandler,
  refundSessionHandler,
  getWhatsAppReceiptHandler,
};
