// src/controllers/Analytics/evvWorkbookController.js
//
// BB-164: GET /api/system-admin/evv-workbook
// Streams the blank "Sandata EVV Integration Questionnaire" workbook (.xlsx) that a
// system admin sends to a prospect who wants BizBuddy connected to Sandata EVV. No DB access.

const moment = require("moment-timezone");
const { generateEvvQuestionnaireWorkbook } = require("@utils/generateEvvQuestionnaireWorkbook");

const getEvvWorkbook = async (req, res) => {
  try {
    const buffer = await generateEvvQuestionnaireWorkbook();
    const filename = `BizBuddy_Sandata_EVV_Questionnaire_${moment().format("YYYY-MM-DD")}.xlsx`;

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Length", buffer.length);
    return res.status(200).send(buffer);
  } catch (err) {
    console.error("getEvvWorkbook error:", err);
    return res.status(500).json({ message: "Failed to build the EVV questionnaire workbook." });
  }
};

module.exports = { getEvvWorkbook };
