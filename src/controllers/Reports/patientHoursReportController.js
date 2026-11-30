// src/controllers/Reports/patientHoursReportController.js
//
// BB-154: Patient Hours report (billing) — GET /api/reports/patient-hours (Excel).

const svc = require("@services/Reports/patientHoursReportService");
const { generatePatientHoursXlsx } = require("@utils/generatePatientHoursXlsx");

async function getPatientHoursReport(req, res) {
  try {
    const report = await svc.buildPatientHoursReport(req.user, req.query);
    const buffer = await generatePatientHoursXlsx(report);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${svc.fileName(report)}"`);
    res.setHeader("Content-Length", buffer.length);
    return res.status(200).send(buffer);
  } catch (err) {
    if (err instanceof svc.PatientHoursReportError)
      return res.status(err.status).json({ message: err.message, ...(err.code && { code: err.code }) });
    console.error("[BB-154 patient hours] error:", err);
    return res.status(500).json({ message: "Couldn't build the Patient Hours report." });
  }
}

module.exports = { getPatientHoursReport };
