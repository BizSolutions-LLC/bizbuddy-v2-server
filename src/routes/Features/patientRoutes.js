// src/routes/Features/patientRoutes.js
//
// BB-154 (patient billing): patient registry, mounted at /api/patients.
// Only works while Company.patientBillingEnabled is on (403 PATIENT_BILLING_OFF).
// Read: admins + supervisors (they build shifts). Write: admins / superadmins.

const express = require("express");
const router = express.Router();

const authenticate = require("@middlewares/authMiddleware");
const { authorizeRoles } = require("@middlewares/roleMiddleware");
const c = require("@controllers/Features/patientController");

const readers = [authenticate, authorizeRoles("admin", "superadmin", "supervisor")];
const writers = [authenticate, authorizeRoles("admin", "superadmin")];

router.get("/", ...readers, c.list);
router.get("/:id", ...readers, c.getOne);
router.post("/", ...writers, c.create);
router.patch("/:id", ...writers, c.update);
router.delete("/:id", ...writers, c.remove);

module.exports = router;
