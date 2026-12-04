// src/utils/generateTaskReportResponsesXlsx.js
//
// BB-156: questionnaire answers as one Excel workbook on the shared template
// (utils/xlsx/reportWorkbook.js), laid out like Google Forms' Responses + Summary.
// Opens as-is in Google Sheets.
//
//   Sheet "Summary":        totals, then per form: option counts (choice, yes/no)
//                           and average / lowest / highest (number questions).
//   One sheet per form:     one row per answered punch, fixed columns, then one
//                           column per question.

const XL = require("@utils/xlsx/reportWorkbook");
const { cellValue } = require("@services/Features/taskReportFormExportService");

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Excel tab names: ≤ 31 characters, none of : \ / ? * [ ], unique.
function sheetName(name, used) {
  const base = String(name || "Questionnaire").replace(/[:\\/?*[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "Questionnaire";
  let candidate = base;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function questionColumn(q, tz) {
  const type = q.type === "number" ? "number" : q.type === "date" ? "date" : "text";
  const width = q.type === "paragraph" || q.type === "signature" ? 40 : q.type === "short_text" || q.type === "checkboxes" ? 28 : undefined;
  return {
    header: q.label || "Question",
    type,
    width,
    value: (r) => {
      // read the answer with the question as THIS response saw it
      const own = (r.form?.questions || []).find((x) => x.id === q.id);
      if (!own) return null; // not on the version this employee answered
      return cellValue(own, r.answers?.[q.id], tz);
    },
  };
}

/**
 * @param {object} report  from taskReportFormExportService.buildResponsesExport
 * @returns {Promise<Buffer>}
 */
function generateTaskReportResponsesXlsx(report) {
  const { company, requester, filters, totals, forms } = report;
  const tz = company.timeZone;

  const book = XL.createWorkbook({
    company: company.name,
    reportName: "Questionnaire Responses",
    tag: "client",
    requester,
    generatedLabel: report.generatedAt.format("MMM D, YYYY, h:mm A z"),
    timeZone: tz,
  });
  const subtitle = `${filters.rangeLabel} · ${filters.statusLabel} · ${report.scopeLabel} · ${plural(totals.responses, "response")}`;
  const used = new Set(["summary"]);

  XL.addSummarySheet(book, {
    name: "Summary",
    title: "Questionnaire Responses — Summary",
    subtitle,
    figures: [
      { label: "Responses", value: totals.responses, note: plural(totals.employees, "employee") },
      { label: "Submitted", value: totals.submitted },
      { label: "Incomplete", value: totals.incomplete, note: "Not submitted before the answer window closed" },
      { label: "Questionnaires", value: totals.forms },
    ],
    tables: forms
      .filter((f) => f.summary.length)
      .map((f) => ({
        heading: `${f.name} (${plural(f.rows.length, "response")})`,
        columns: [
          { header: "Question", value: (l) => l.question, width: 30 },
          { header: "Answer", value: (l) => l.answer, width: 22 },
          { header: "Count", value: (l) => (l.value != null ? null : l.count), type: "int" },
          { header: "% of answers", value: (l) => (l.share == null ? null : Math.round(l.share * 1000) / 10), type: "number", numFmt: '0.0"%"' },
          { header: "Value", value: (l) => l.value ?? null, type: "number" },
          { header: "Answered", value: (l) => l.answered, type: "int" },
        ],
        rows: f.summary,
      })),
    notes: [
      "Counts are for choice, dropdown, checkbox and yes/no questions; a checkbox answer can count toward several options, so its percentages can add up to more than 100%.",
      "Number questions show the average, lowest and highest answer. Text, date and time answers are on each questionnaire's own sheet.",
      forms.length ? "" : "No questionnaire answers match these filters.",
    ].filter(Boolean),
  });

  for (const f of forms) {
    XL.addTableSheet(book, {
      name: sheetName(f.name, used),
      title: f.name,
      subtitle: `${filters.rangeLabel} · ${filters.statusLabel} · ${plural(f.rows.length, "response")}`,
      freezeColumns: 2,
      columns: [
        { header: "Punch date", value: (r) => r.punchDate, type: "date" },
        { header: "Employee", value: (r) => r.employeeName, width: 22 },
        { header: "Employee ID", value: (r) => r.employeeId, width: 12 },
        { header: "Department", value: (r) => r.department, width: 18 },
        { header: "Shift", value: (r) => r.shiftName, width: 16 },
        { header: "Clock-in", value: (r) => r.clockIn, type: "datetime" },
        { header: "Clock-out", value: (r) => r.clockOut, type: "datetime" },
        { header: "Status", value: (r) => r.statusLabel, width: 11 },
        { header: "Submitted at", value: (r) => r.submittedAt, type: "datetime" },
        { header: "Answered", value: (r) => `${r.answered} of ${r.questionCount}`, width: 10 },
        ...f.questions.map((q) => questionColumn(q, tz)),
      ],
      rows: f.rows,
      notes: [
        `Dates and times are in ${tz} (the company's time zone). Punch date is the clock-in date.`,
        "One row per clock-out questionnaire. Incomplete = a draft that wasn't submitted before its answer window closed; its saved answers are shown.",
        "If the questionnaire was edited, every question ever answered has its own column; an empty cell means that version didn't ask it or it wasn't answered.",
      ],
    });
  }

  return XL.finish(book);
}

module.exports = { generateTaskReportResponsesXlsx };
