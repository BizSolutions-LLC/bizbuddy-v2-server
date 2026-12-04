// src/routes/Features/overtimeRoutes.js

const express = require("express");
const router = express.Router();
const authenticate = require("@middlewares/authMiddleware");
const { authorizeRoles } = require("@middlewares/roleMiddleware");
const { blockSystemAgent } = require("@utils/systemAgent");
const { submitOvertime, getMyOT, getPendingOT, approveOT, rejectOT, deleteOT, getAllOT, detectSmartOvertime, getThresholdStatus } = require("@controllers/Features/overtimeController");

const otReq = require("@controllers/Features/overtimeRequestController"); // BB-161

// BB-161: OT pre-approval requests, today's shift only (company OT approval mode = pre)
const ANY = ["employee", "admin", "supervisor", "superadmin"];
const APPROVERS = ["admin", "supervisor", "superadmin"];
router.post("/requests", authenticate, blockSystemAgent, authorizeRoles(...ANY), otReq.createRequest);
router.get("/requests/my", authenticate, blockSystemAgent, authorizeRoles(...ANY), otReq.myRequests);
router.put("/requests/:id/cancel", authenticate, blockSystemAgent, authorizeRoles(...ANY), otReq.cancelRequest);
router.get("/requests", authenticate, authorizeRoles(...APPROVERS), otReq.listRequests);
router.put("/requests/:id/approve", authenticate, authorizeRoles(...APPROVERS), otReq.approveRequest);
router.put("/requests/:id/reject", authenticate, authorizeRoles(...APPROVERS), otReq.rejectRequest);

router.post("/submit", authenticate, blockSystemAgent, authorizeRoles("employee", "admin", "supervisor", "superadmin"), submitOvertime);
router.get("/threshold-status", authenticate, blockSystemAgent, authorizeRoles("employee", "admin", "supervisor", "superadmin"), getThresholdStatus);
router.get("/smart-detect", authenticate, blockSystemAgent, authorizeRoles("employee", "admin", "supervisor", "superadmin"), detectSmartOvertime);
router.get("/my", authenticate, blockSystemAgent, authorizeRoles("employee", "admin", "supervisor", "superadmin"), getMyOT);
router.get("/pending", authenticate, authorizeRoles("admin", "supervisor", "superadmin"), getPendingOT);
router.put("/:id/approve", authenticate, authorizeRoles("admin", "supervisor", "superadmin"), approveOT);
router.put("/:id/reject", authenticate, authorizeRoles("admin", "supervisor", "superadmin"), rejectOT);
router.delete("/:id", authenticate, authorizeRoles("admin", "supervisor", "superadmin"), deleteOT);
router.get("/", authenticate, authorizeRoles("admin", "supervisor", "superadmin"), getAllOT);

module.exports = router;
