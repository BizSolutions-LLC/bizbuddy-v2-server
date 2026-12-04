// src/routes/Reports/mileageReportRoutes.js

const express = require("express");
const router = express.Router();
const { authorizeRoles } = require("@middlewares/roleMiddleware");
const authenticate = require("@middlewares/authMiddleware");
const { getMileageReport } = require("@controllers/Reports/mileageReportController");

/**
 * @route   GET /api/reports/mileage?from&to&departmentId&employeeIds
 * @desc    BB-163 Mileage / Movement Excel from the GPS breadcrumbs: miles per employee
 *          per day (same maths as the Employee Map Routes view). ≤ 31 days, default last 7.
 * @access  Admin, Superadmin (company), Supervisor (department + direct reports).
 */
router.get("/mileage", authenticate, authorizeRoles("admin", "supervisor", "superadmin"), getMileageReport);

module.exports = router;
