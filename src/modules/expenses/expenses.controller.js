const asyncHandler = require('../../common/utils/asyncHandler');
const expensesService = require('./expenses.service');

const listExpensesHandler = asyncHandler(async (req, res) => {
  const data = await expensesService.listExpenses({
    cafeId: req.cafeId,
    category: req.query.category || null,
    paymentMethod: req.query.paymentMethod || null,
    from: req.query.from || null,
    to: req.query.to || null,
  });
  res.json(data);
});

const createExpenseHandler = asyncHandler(async (req, res) => {
  const created = await expensesService.createExpense({
    cafeId: req.cafeId,
    actorUserId: req.user.id,
    ...req.body,
  });
  res.status(201).json(created);
});

const deleteExpenseHandler = asyncHandler(async (req, res) => {
  const result = await expensesService.deleteExpense({
    cafeId: req.cafeId,
    actorUserId: req.user.id,
    expenseId: req.params.id,
  });
  res.json(result);
});

module.exports = {
  listExpensesHandler,
  createExpenseHandler,
  deleteExpenseHandler,
};
