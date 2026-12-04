// src/controllers/Reports/mileageReportController.js
//
// BB-163 part 2: Mileage / Movement report — GET /api/reports/mileage (Excel).

const svc = require("@services/Reports/mileageReportService");
const { generateMileageReportXlsx } = require("@utils/generateMileageReportXlsx");

async function getMileageReport(req, res) {
  try {
    const report = await svc.buildMileageReport(req.user, req.query);
    const buffer = await generateMileageReportXlsx(report);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${svc.fileName(report)}"`);
    res.setHeader("Content-Length", buffer.length);
    return res.status(200).send(buffer);
  } catch (err) {
    if (err instanceof svc.MileageReportError)
      return res.status(err.status).json({ message: err.message, ...(err.code && { code: err.code }) });
    console.error("[BB-163 mileage report] error:", err);
    return res.status(500).json({ message: "Couldn't build the Mileage report." });
  }
}

module.exports = { getMileageReport };
