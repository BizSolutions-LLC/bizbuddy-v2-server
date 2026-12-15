// src/routes/Features/holidayRoutes.js
//
// BB-169: company holidays + Identified Holiday Leave, mounted at /api/holidays.
// Read: admins + supervisors. Write / compute / apply: admins + superadmins.
//
//   GET    /api/holidays?year=2026 | ?from=&to=   list (date order)
//   GET    /api/holidays/:id
//   POST   /api/holidays                          { name, date, type?, description?, isHolidayLeave?, appliesTo?: { departmentIds, userIds } }
//   PATCH  /api/holidays/:id                      same fields, partial; date / switch / recipients change clears the applied result
//   DELETE /api/holidays/:id                      also removes its applied Holiday Leave
//   POST   /api/holidays/:id/compute              preview: recipients + rostered hours, saves nothing
//   POST   /api/holidays/:id/apply                recompute + save (replaces an earlier apply)

const express = require("express");
const router = express.Router();

const authenticate = require("@middlewares/authMiddleware");
const { authorizeRoles } = require("@middlewares/roleMiddleware");
const c = require("@controllers/Features/holidayController");

const readers = [authenticate, authorizeRoles("admin", "superadmin", "supervisor")];
const writers = [authenticate, authorizeRoles("admin", "superadmin")];

router.get("/", ...readers, c.list);
router.get("/:id", ...readers, c.getOne);
router.post("/", ...writers, c.create);
router.patch("/:id", ...writers, c.update);
router.delete("/:id", ...writers, c.remove);
router.post("/:id/compute", ...writers, c.compute);
router.post("/:id/apply", ...writers, c.apply);

module.exports = router;
