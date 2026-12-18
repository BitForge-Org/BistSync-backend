const env = require('../../config/env');
const asyncHandler = require('../../common/utils/asyncHandler');
const { getClientIp } = require('../../common/utils/ip');
const authService = require('./auth.service');

const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/api/auth',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
};

const login = asyncHandler(async (req, res) => {
  const result = await authService.loginUser({
    phone: req.body.phone,
    password: req.body.password,
    userAgent: req.headers['user-agent'],
    clientIp: getClientIp(req),
    hasForwardedHeader: Boolean(req.headers['x-forwarded-for']),
  });

  res.cookie('refresh_token', result.refreshToken, REFRESH_COOKIE_OPTIONS);
  res.json(result);
});

const refresh = asyncHandler(async (req, res) => {
  const rawRefreshToken = req.cookies?.refresh_token || req.body?.refreshToken;
  const result = await authService.rotateRefreshToken({
    rawRefreshToken,
    userAgent: req.headers['user-agent'],
  });

  res.cookie('refresh_token', result.refreshToken, REFRESH_COOKIE_OPTIONS);
  res.json(result);
});

const logout = asyncHandler(async (req, res) => {
  const rawRefreshToken = req.cookies?.refresh_token || req.body?.refreshToken;
  await authService.revokeSingleRefreshToken(rawRefreshToken);
  res.clearCookie('refresh_token', { path: '/api/auth' });
  res.json({ message: 'Logged out successfully' });
});

const logoutAll = asyncHandler(async (req, res) => {
  await authService.revokeAllUserSessions(req.user.id, req.user.cafeId);
  res.clearCookie('refresh_token', { path: '/api/auth' });
  res.json({ message: 'All active sessions revoked' });
});

const getMe = asyncHandler(async (req, res) => {
  const profile = await authService.getUserProfile(req.user.id);
  res.json(profile);
});

const createStaff = asyncHandler(async (req, res) => {
  const staff = await authService.createStaffAccount({
    actorId: req.user.id,
    actorRole: req.user.role,
    cafeId: req.cafeId,
    ...req.body,
  });
  res.status(201).json(staff);
});

const getStaff = asyncHandler(async (req, res) => {
  const staff = await authService.listCafeStaff(req.cafeId);
  res.json(staff);
});

const updateStaff = asyncHandler(async (req, res) => {
  const updated = await authService.updateStaffAccount({
    actorId: req.user.id,
    cafeId: req.cafeId,
    staffId: req.params.id,
    data: req.body,
  });
  res.json(updated);
});

module.exports = { login, refresh, logout, logoutAll, getMe, createStaff, getStaff, updateStaff };
