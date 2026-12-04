// src/controllers/Features/patientRosterController.js
//
// BB-159: Roster seen from the patient (Patient billing companies only).
//   GET /api/usershifts/patient-roster          → JSON for the web Roster "Patient" view
//   GET /api/usershifts/patient-roster/export   → the same as Excel

const svc = require("@services/Schedules/patientRosterService");
const { generatePatientRosterXlsx } = require("@utils/generatePatientRosterXlsx");

const fail = (res, err, what) => {
  if (err instanceof svc.PatientRosterError)
    return res.status(err.status).json({ message: err.message, ...(err.code && { code: err.code }) });
  console.error(`[BB-159 patient roster] ${what} error:`, err);
  return res.status(500).json({ message: "Couldn't build the patient roster." });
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

module.exports = { getPatientRoster, exportPatientRoster };
