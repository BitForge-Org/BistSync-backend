const asyncHandler = require('../../common/utils/asyncHandler');
const kdsService = require('./kds.service');
const { emitKdsItemStatusUpdated } = require('../../sockets/socketEvents');

const getItems = asyncHandler(async (req, res) => {
  const queue = await kdsService.getKdsQueue(req.cafeId);
  res.json(queue);
});

const updateItemStatus = asyncHandler(async (req, res) => {
  const updated = await kdsService.updateKdsItemStatus(
    req.cafeId,
    req.params.id,
    req.body.status,
    req.user.id
  );
  emitKdsItemStatusUpdated(req.app.get('io'), req.cafeId, updated.order.sessionId, updated);
  res.json(updated);
});

module.exports = { getItems, updateItemStatus };
