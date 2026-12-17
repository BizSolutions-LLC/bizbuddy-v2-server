// src/routes/Reports/punchLogReportRoutes.js

const express = require("express");
const router = express.Router();
const { authorizeRoles } = require("@middlewares/roleMiddleware");
const authenticate = require("@middlewares/authMiddleware");

const { getPunchLogReport, getPunchLogReportColumns } = require("@controllers/Reports/punchLogReportController");

/**
 * @route   GET /api/reports/punch-logs?format=pdf|xlsx|csv|payroll&scope=mine|team
 *            &from=YYYY-MM-DD&to=YYYY-MM-DD | &cutoffPeriodIds=a,b
 *            &departmentId=&employeeIds=a,b&punchType=&status=active|completed
 *            &columns=key,key (BB-174: pdf / xlsx / csv Punches table; omit = every column)
 * @desc    BB-119 Punch Logs report — one shared, read-only builder for the employee
 *          and company pages. Locked/processed cutoffs use reviewed hours; open
 *          cutoffs and date ranges use live data. Needs a date range or cutoff periods.
 * @access  scope=mine (default): any signed-in user, own punches.
 *          scope=team: Admin, Superadmin (whole company), Supervisor (own department + direct reports).
 */
/**
 * @route   GET /api/reports/punch-logs/columns?format=xlsx|pdf|csv&scope=mine|team
 * @desc    BB-174 part 2: the Punches-table columns this company can pick for a format.
 * @access  Same as the report.
 */
router.get(
  "/punch-logs/columns",
  authenticate,
  authorizeRoles("employee", "admin", "supervisor", "superadmin"),
  getPunchLogReportColumns
);

router.get(
  "/punch-logs",
  authenticate,
  authorizeRoles("employee", "admin", "supervisor", "superadmin"),
  getPunchLogReport
);

module.exports = router;
