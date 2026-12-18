const jwt = require('jsonwebtoken');
const env = require('../config/env');

/**
 * Configures multi-tenant cafe and session Socket.io rooms with JWT verification for staff channels.
 */
function initializeSockets(io) {
  io.on('connection', (socket) => {
    socket.on('join_cafe', ({ cafeId, token } = {}) => {
      if (!cafeId) return;

      socket.join(`cafe_${cafeId}`);
      let joinedRole = 'CUSTOMER';

      if (token) {
        try {
          const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET);
          if (decoded.cafeId !== cafeId && decoded.role !== 'SUPER_ADMIN') {
            socket.emit('auth_error', { message: 'Token does not belong to this cafe' });
            return;
          }

          joinedRole = decoded.role;
          if (['SUPER_ADMIN', 'OWNER', 'MANAGER', 'WAITER'].includes(decoded.role)) {
            socket.join(`cafe_${cafeId}_waiters`);
            socket.join(`cafe_${cafeId}_counter`);
          }
          if (['SUPER_ADMIN', 'OWNER', 'MANAGER', 'KITCHEN'].includes(decoded.role)) {
            socket.join(`cafe_${cafeId}_kds`);
          }
        } catch (err) {
          socket.emit('auth_error', { message: 'Invalid socket token' });
          return;
        }
      }

      socket.emit('joined_cafe', { room: `cafe_${cafeId}`, role: joinedRole });
    });

    socket.on('join_session', ({ sessionId } = {}) => {
      if (sessionId) {
        socket.join(`session_${sessionId}`);
      }
    });
  });
}

module.exports = initializeSockets;
