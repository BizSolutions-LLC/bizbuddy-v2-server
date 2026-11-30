// src/routes/Reports/patientHoursReportRoutes.js

const express = require("express");
const router = express.Router();
const { authorizeRoles } = require("@middlewares/roleMiddleware");
const authenticate = require("@middlewares/authMiddleware");
const { getPatientHoursReport } = require("@controllers/Reports/patientHoursReportController");

/**
 * @route   GET /api/reports/patient-hours?from&to | cutoffPeriodId &patientId &departmentId &employeeIds
 * @desc    BB-154 Patient Hours (billing) Excel: approved hours per patient per employee per day.
 *          Only while Company.patientBillingEnabled is on (403 PATIENT_BILLING_OFF).
 * @access  Admin, Superadmin (company), Supervisor (department + direct reports).
 */
router.get("/patient-hours", authenticate, authorizeRoles("admin", "supervisor", "superadmin"), getPatientHoursReport);

module.exports = router;
