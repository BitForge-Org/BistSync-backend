const jwt = require('jsonwebtoken');
const env = require('../../src/config/env');

const signToken = (user) =>
  jwt.sign({ id: user.id, cafeId: user.cafeId, role: user.role, type: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: '1h',
  });

const authHeader = (user) => ({
  Authorization: `Bearer ${signToken(user)}`,
});

module.exports = { signToken, authHeader };
