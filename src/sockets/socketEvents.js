const emitToCafe = (io, cafeId, event, payload) => {
  if (!io || !cafeId) return;
  io.to(`cafe_${cafeId}`).emit(event, payload);
};

const emitCafeSettingsUpdated = (io, cafeId, cafe) => {
  if (io && cafeId) io.to(`cafe_${cafeId}`).emit('cafe_settings_updated', cafe);
};

const emitMenuUpdated = (io, cafeId) => {
  if (io && cafeId) io.to(`cafe_${cafeId}`).emit('menu_updated');
};

const emitLowStockAlert = (io, cafeId, payload) => {
  if (!io || !cafeId) return;
  io.to(`cafe_${cafeId}_counter`).emit('low_stock_alert', payload);
};

const emitInventoryUpdated = (io, cafeId, payload = {}) => {
  if (!io || !cafeId) return;
  io.to(`cafe_${cafeId}_counter`).emit('inventory_updated', payload);
};

const emitCafeStatusChanged = (io, cafeId, isActive) => {
  if (io && cafeId) io.to(`cafe_${cafeId}`).emit('cafe_status_changed', { cafeId, isActive });
};

const emitOrderCreated = (io, cafeId, sessionId, order) => {
  if (!io) return;
  io.to(`cafe_${cafeId}_waiters`).emit('order_created', order);
  if (sessionId) {
    io.to(`session_${sessionId}`).emit('session_updated', { type: 'ORDER_CREATED', order });
  }
};

const emitOrderAccepted = (io, cafeId, sessionId, order) => {
  if (!io) return;
  const kitchenItems = (order.items || []).filter((i) => i.menuItem?.requiresKitchen !== false);
  const directServeItems = (order.items || []).filter((i) => i.menuItem?.requiresKitchen === false);

  if (kitchenItems.length > 0) {
    io.to(`cafe_${cafeId}_kds`).emit('kds_new_order', { ...order, items: kitchenItems });
  }
  if (directServeItems.length > 0) {
    io.to(`cafe_${cafeId}_waiters`).emit('direct_serve_ready', {
      orderId: order.id,
      sessionId,
      table: order.session?.table,
      isTakeaway: order.session?.isTakeaway || false,
      takeawayCode: order.session?.takeawayCode || null,
      items: directServeItems,
    });
  }
  io.to(`cafe_${cafeId}_waiters`).emit('order_updated', order);
  if (sessionId) {
    io.to(`session_${sessionId}`).emit('session_updated', { type: 'ORDER_ACCEPTED', order });
  }
};

const emitOrderRejected = (io, cafeId, sessionId, order) => {
  if (!io) return;
  io.to(`cafe_${cafeId}_waiters`).emit('order_updated', order);
  if (sessionId) {
    io.to(`session_${sessionId}`).emit('session_updated', { type: 'ORDER_REJECTED', order });
  }
};

const emitOrderCancelled = (io, cafeId, sessionId, payload) => {
  if (!io) return;
  io.to(`cafe_${cafeId}_kds`).emit('kds_item_cancelled', payload);
  io.to(`cafe_${cafeId}_waiters`).emit('order_cancelled', payload);
  if (sessionId) {
    io.to(`session_${sessionId}`).emit('session_updated', { type: 'ORDER_CANCELLED', ...payload });
  }
};

const emitKdsItemStatusUpdated = (io, cafeId, sessionId, item) => {
  if (!io) return;
  io.to(`cafe_${cafeId}_kds`).emit('kds_item_updated', item);
  io.to(`cafe_${cafeId}_waiters`).emit('kds_item_updated', item);
  if (sessionId) {
    io.to(`session_${sessionId}`).emit('session_updated', { type: 'ITEM_STATUS_UPDATED', item });
  }
};

const emitFloorUpdated = (io, cafeId, payload = {}) => {
  if (!io || !cafeId) return;
  io.to(`cafe_${cafeId}_waiters`).emit('floor_updated', payload);
};

const emitWalletTopupRequested = (io, cafeId, payload) => {
  if (!io || !cafeId) return;
  io.to(`cafe_${cafeId}_counter`).emit('wallet_topup_requested', payload);
  io.to(`cafe_${cafeId}_waiters`).emit('wallet_topup_requested', payload);
};

const emitWalletUpdated = (io, cafeId, sessionId, payload) => {
  if (!io) return;
  if (cafeId) {
    io.to(`cafe_${cafeId}_counter`).emit('wallet_updated', payload);
    io.to(`cafe_${cafeId}_waiters`).emit('wallet_updated', payload);
  }
  if (sessionId) {
    io.to(`session_${sessionId}`).emit('wallet_updated', payload);
  }
};

const emitPoolAlert = (io, cafeId, sessionId, event, payload) => {
  if (!io) return;
  if (cafeId) {
    io.to(`cafe_${cafeId}_counter`).emit(event, payload);
    io.to(`cafe_${cafeId}_waiters`).emit(event, payload);
  }
  if (sessionId) {
    io.to(`session_${sessionId}`).emit(event, payload);
  }
};

const emitOrderEdited = (io, cafeId, sessionId, order, newlyAddedItems = []) => {
  if (!io) return;
  io.to(`cafe_${cafeId}_waiters`).emit('order_updated', order);

  if (order.status === 'ACCEPTED') {
    const newKitchenItems = newlyAddedItems.filter((i) => i.menuItem?.requiresKitchen !== false);
    const newDirectItems = newlyAddedItems.filter((i) => i.menuItem?.requiresKitchen === false);

    if (newKitchenItems.length > 0) {
      io.to(`cafe_${cafeId}_kds`).emit('kds_new_order', { ...order, items: newKitchenItems });
    } else {
      io.to(`cafe_${cafeId}_kds`).emit('kds_item_updated', { orderId: order.id, sessionId });
    }

    if (newDirectItems.length > 0) {
      io.to(`cafe_${cafeId}_waiters`).emit('direct_serve_ready', {
        orderId: order.id,
        sessionId,
        table: order.session?.table,
        isTakeaway: order.session?.isTakeaway || false,
        takeawayCode: order.session?.takeawayCode || null,
        items: newDirectItems,
      });
    }
  }

  if (sessionId) {
    io.to(`session_${sessionId}`).emit('session_updated', { type: 'ORDER_ITEMS_EDITED', order });
  }
};

const emitShiftClosed = (io, cafeId, payload) => {
  if (!io || !cafeId) return;
  io.to(`cafe_${cafeId}_counter`).emit('shift_closed', payload);
};

module.exports = {
  emitToCafe,
  emitCafeSettingsUpdated,
  emitMenuUpdated,
  emitLowStockAlert,
  emitInventoryUpdated,
  emitCafeStatusChanged,
  emitOrderCreated,
  emitOrderAccepted,
  emitOrderRejected,
  emitOrderCancelled,
  emitKdsItemStatusUpdated,
  emitFloorUpdated,
  emitOrderEdited,
  emitWalletTopupRequested,
  emitWalletUpdated,
  emitPoolAlert,
  emitShiftClosed,
};
