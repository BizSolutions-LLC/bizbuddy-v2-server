// src/controllers/Features/patientRosterController.js
//
// BB-159: Roster seen from the patient (Patient billing companies only).
//   GET /api/usershifts/patient-roster          → JSON for the web Roster "Patient" view
//   GET /api/usershifts/patient-roster/export   → the same as Excel
// BB-173: editing it.
//   GET  /api/usershifts/patient-roster/available → who can take a slot on a day
//   POST /api/usershifts/patient-roster/changes   → add / move / remove, all or nothing

const svc = require("@services/Schedules/patientRosterService");
const editSvc = require("@services/Schedules/patientRosterEditService"); // BB-173
const { generatePatientRosterXlsx } = require("@utils/generatePatientRosterXlsx");

const fail = (res, err, what) => {
  if (err instanceof svc.PatientRosterError)
    return res.status(err.status).json({ message: err.message, ...(err.code && { code: err.code }), ...(err.errors && { errors: err.errors }) });
  console.error(`[BB-159 patient roster] ${what} error:`, err);
  return res.status(500).json({ message: what === "save" ? "Couldn't save the roster. Nothing was changed." : "Couldn't build the patient roster." });
};

async function getPatientRoster(req, res) {
  try {
    const report = await svc.buildPatientRoster(req.user, req.query);
    return res.status(200).json({ message: "Patient roster retrieved successfully.", data: svc.toJson(report) });
  } catch (err) {
    return fail(res, err, "view");
  }
}

async function exportPatientRoster(req, res) {
  try {
    const report = await svc.buildPatientRoster(req.user, req.query);
    const buffer = await generatePatientRosterXlsx(report);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${svc.fileName(report)}"`);
    res.setHeader("Content-Length", buffer.length);
    return res.status(200).send(buffer);
  } catch (err) {
    return fail(res, err, "export");
  }
}

async function getAvailableEmployees(req, res) {
  try {
    return res.status(200).json({ message: "Available employees retrieved successfully.", data: await editSvc.listAvailable(req.user, req.query) });
  } catch (err) {
    return fail(res, err, "available");
  }
}

async function savePatientRosterChanges(req, res) {
  try {
    return res.status(200).json({ message: "Roster updated.", data: await editSvc.saveChanges(req.user, req.body) });
  } catch (err) {
    return fail(res, err, "save");
  }
}

module.exports = { getPatientRoster, exportPatientRoster, getAvailableEmployees, savePatientRosterChanges };
