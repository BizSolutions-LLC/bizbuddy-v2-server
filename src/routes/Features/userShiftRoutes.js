// src/routes/Features/userShiftRoutes.js

const express = require("express");
const router = express.Router();
const authenticate = require("@middlewares/authMiddleware");
const { authorizeRoles } = require("@middlewares/roleMiddleware");

const {
    getUserShifts,
    getCompanyEmployees,
    getEmployeeShifts,
    getBulkEmployeeShifts,
    getCompanyScheduleStats,
    getShiftsInRange,
    updateUserShift,
    deleteUserShift,
  } = require("@controllers/Features/userShiftController");
const { getPatientRoster, exportPatientRoster, getAvailableEmployees, savePatientRosterChanges } = require("@controllers/Features/patientRosterController"); // BB-159

router.get("/", authenticate, getUserShifts);
router.get("/company-employees", authenticate, getCompanyEmployees);

// router.get("/company-employees", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), getCompanyEmployees);
router.get("/employee/:employeeId", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), getEmployeeShifts);
router.post("/bulk", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), getBulkEmployeeShifts);
router.get("/company-stats", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), getCompanyScheduleStats);
// BB-135: whole company's shifts for a date range (Schedules List sheet view)
router.get("/range", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), getShiftsInRange);
// BB-159: Roster seen from the patient (Patient billing on only; 403 PATIENT_BILLING_OFF)
router.get("/patient-roster", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), getPatientRoster);
router.get("/patient-roster/export", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), exportPatientRoster);
// BB-173: edit the patient roster (drag and drop)
router.get("/patient-roster/available", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), getAvailableEmployees);
router.post("/patient-roster/changes", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), savePatientRosterChanges);
router.put("/:id", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), updateUserShift);
router.delete("/:id", authenticate, authorizeRoles('admin', 'supervisor', 'superadmin'), deleteUserShift);


module.exports = router;
