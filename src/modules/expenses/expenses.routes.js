const express = require('express');
const { authenticate, authorizeRoles, resolveCafeScope } = require('../../common/middleware/auth');
const requireActiveCafe = require('../../common/middleware/requireActiveCafe');
const requireCafeIp = require('../../common/middleware/requireCafeIp');
const requireModule = require('../../common/middleware/requireModule');
const validate = require('../../common/middleware/validate');
const { validateCreateExpense } = require('./expenses.schema');
const expensesController = require('./expenses.controller');

const router = express.Router();

const guard = [
  authenticate,
  authorizeRoles('MANAGER', 'OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableExpenses'),
];

router.get('/expenses', ...guard, expensesController.listExpensesHandler);
router.post('/expenses', ...guard, validate(validateCreateExpense), expensesController.createExpenseHandler);
router.delete(
  '/expenses/:id',
  authenticate,
  authorizeRoles('OWNER', 'SUPER_ADMIN'),
  resolveCafeScope,
  requireActiveCafe(),
  requireCafeIp,
  requireModule('enableExpenses'),
  expensesController.deleteExpenseHandler
);

module.exports = router;
