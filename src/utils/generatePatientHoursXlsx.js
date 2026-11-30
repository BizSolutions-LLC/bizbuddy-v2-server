// src/utils/generatePatientHoursXlsx.js
//
// BB-154: Patient Hours report (billing) as Excel on the shared template.
//
//   "Summary"     — headline figures + one line per patient (billable / not billable yet).
//   "By patient"  — one block per patient: employees × days, worked hours highlighted,
//                   patient total; grand total at the bottom. Every active patient is
//                   shown, even with no hours.
//   "Punches"     — one row per punch with its matched shift and patient (for checking).

const moment = require("moment");
const XL = require("@utils/xlsx/reportWorkbook");

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ORANGE_TINT = "FFFDE7D3"; // patient band
const HOURS_FILL = "FFFFF1E0";  // a day with worked hours
const INK = "FF1F2328";
const MUTED = "FF6B7280";

function fill(cell, argb) {
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function byPatientSheet(book, report, subtitle) {
  const { dates, blocks, totals } = report;
  const first = 4; // first date column
  const billCol = first + dates.length;
  const notYetCol = billCol + 1;
  const lastCol = notYetCol;

  const { ws, startRow } = XL.addCustomSheet(book, {
    name: "By patient",
    title: "Patient Hours — by patient",
    subtitle,
    lastCol,
    freezeRows: 1,
    freezeColumns: 1,
    widths: [24, 12, 16, ...dates.map(() => 8), 11, 11],
  });

  // Header row
  let r = startRow;
  const head = ws.getRow(r);
  head.height = 28;
  const set = (col, text, align) => {
    const c = head.getCell(col);
    c.value = text;
    XL.style.header(c, { align });
  };
  set(1, "Employee", "left");
  set(2, "Employee ID", "left");
  set(3, "Department", "left");
  dates.forEach((d, i) => set(first + i, `${moment(d).format("ddd")}\n${moment(d).format("MM/DD")}`));
  set(billCol, "Billable hours");
  set(notYetCol, "Not billable yet");
  r += 1;

  const grand = { days: {}, billable: 0, notYet: 0 };

  for (const b of blocks) {
    // Patient band
    ws.mergeCells(r, 1, r, lastCol);
    const band = ws.getCell(r, 1);
    const shifts = b.shifts.length ? `     ·     Shifts: ${b.shifts.join(", ")}` : "";
    band.value = `${b.displayName}${b.status === "inactive" ? " (inactive)" : ""}${shifts}`;
    band.font = { name: "Arial", size: 10, bold: true, color: { argb: INK } };
    band.alignment = { vertical: "middle", horizontal: "left" };
    fill(band, ORANGE_TINT);
    ws.getRow(r).height = 20;
    r += 1;

    if (!b.employees.length) {
      ws.mergeCells(r, 1, r, lastCol);
      const c = ws.getCell(r, 1);
      c.value = "No hours in this period.";
      c.font = { name: "Arial", size: 9, italic: true, color: { argb: MUTED } };
      r += 1;
    }

    const blockDays = {};
    b.employees.forEach((e, idx) => {
      const row = ws.getRow(r);
      row.height = 17;
      const striped = idx % 2 === 1;
      const put = (col, v, numeric = false) => {
        const c = row.getCell(col);
        c.value = v;
        XL.style.body(c, { striped, numeric });
        return c;
      };
      put(1, e.name);
      put(2, e.employeeId);
      put(3, e.department);
      dates.forEach((d, i) => {
        const h = e.days[d] || 0;
        const c = put(first + i, h > 0 ? h : null, true);
        c.alignment = { vertical: "middle", horizontal: "center" };
        if (h > 0) {
          fill(c, HOURS_FILL); // highlight the days worked for this patient
          c.font = { name: "Arial", size: 9, bold: true, color: { argb: INK } };
        }
        blockDays[d] = (blockDays[d] || 0) + h;
      });
      const bill = put(billCol, e.billable, true);
      bill.font = { name: "Arial", size: 9, bold: true, color: { argb: INK } };
      put(notYetCol, e.notYet || null, true);
      r += 1;
    });

    // Patient total
    const tot = ws.getRow(r);
    const tput = (col, v, numeric = false) => {
      const c = tot.getCell(col);
      c.value = v;
      XL.style.total(c, { numeric });
    };
    tput(1, b.key === "unassigned" ? "Unassigned total" : `Total for ${b.patientNumber}`);
    tput(2, plural(b.employees.length, "employee"));
    tput(3, null);
    dates.forEach((d, i) => {
      tput(first + i, blockDays[d] ? Math.round(blockDays[d] * 100) / 100 : null, true);
      grand.days[d] = (grand.days[d] || 0) + (blockDays[d] || 0);
    });
    tput(billCol, b.billable, true);
    tput(notYetCol, b.notYet || null, true);
    grand.billable += b.billable;
    grand.notYet += b.notYet;
    r += 2; // spacer
  }

  // Grand total
  const g = ws.getRow(r);
  const gput = (col, v, numeric = false) => {
    const c = g.getCell(col);
    c.value = v;
    XL.style.total(c, { numeric });
    c.font = { name: "Arial", size: 10, bold: true, color: { argb: INK } };
  };
  gput(1, "All patients");
  gput(2, plural(totals.employees, "employee"));
  gput(3, null);
  dates.forEach((d, i) => gput(first + i, grand.days[d] ? Math.round(grand.days[d] * 100) / 100 : null, true));
  gput(billCol, Math.round(grand.billable * 100) / 100, true);
  gput(notYetCol, grand.notYet ? Math.round(grand.notYet * 100) / 100 : null, true);
  r += 2;

  for (const n of [
    "Highlighted cells are the approved hours an employee worked for that patient on that day. Billable hours = approved hours only (the same numbers payroll uses).",
    "Not billable yet = hours still pending approval in cutoff review (or not reviewed yet). They become billable once approved. Excluded punches are not counted.",
    "The patient comes from the shift template the punch matches. A punch on a shift without a patient, or with no shift, is under Unassigned.",
    `Dates are in ${report.company.timeZone} (the company's time zone); a punch counts on its clock-in date.`,
  ]) {
    XL.style.note(ws, r, lastCol, n);
    r += 1;
  }
  XL.style.footer(ws, r + 1, lastCol, book);
}

/**
 * @param {object} report  from patientHoursReportService.buildPatientHoursReport
 * @returns {Promise<Buffer>}
 */
function generatePatientHoursXlsx(report) {
  const { company, requester, filters, totals, blocks, detail } = report;
  const book = XL.createWorkbook({
    company: company.name,
    reportName: "Patient Hours",
    tag: "client",
    requester,
    generatedLabel: report.generatedAt.format("MMM D, YYYY, h:mm A z"),
    timeZone: company.timeZone,
  });
  const subtitle = `${filters.rangeLabel} · ${report.scopeLabel} · ${plural(totals.patients, "patient")} · ${totals.billable.toFixed(2)} billable hours`;

  XL.addSummarySheet(book, {
    name: "Summary",
    title: "Patient Hours — Summary",
    subtitle,
    figures: [
      { label: "Billable hours", value: totals.billable, hours: true, note: "Approved hours" },
      { label: "Not billable yet", value: totals.notYet, hours: true, note: "Pending approval" },
      { label: "Patients", value: totals.patients },
      { label: "Employees", value: totals.employees },
      { label: "Unassigned hours", value: totals.unassigned, hours: true, note: "Approved, but the shift has no patient" },
    ],
    tables: [
      {
        heading: "Hours per patient",
        columns: [
          { header: "Patient #", value: (b) => b.patientNumber ?? "—", width: 12 },
          { header: "Patient", value: (b) => (b.status === "inactive" ? `${b.label} (inactive)` : b.label), width: 22 },
          { header: "Shift templates", value: (b) => b.shifts.length || null, type: "int" },
          { header: "Employees", value: (b) => b.employees.length, type: "int" },
          { header: "Billable hours", value: (b) => b.billable, type: "hours" },
          { header: "Not billable yet", value: (b) => b.notYet, type: "hours" },
        ],
        rows: blocks,
        totals: { label: "Total", values: { 3: totals.employees, 4: totals.billable, 5: totals.notYet } },
      },
    ],
    notes: [
      "Billable hours are approved hours only. Not billable yet = still pending in cutoff review.",
      blocks.length ? "" : "No patients yet: add them on the Patients page and link them to shift templates.",
    ].filter(Boolean),
  });

  byPatientSheet(book, report, subtitle);

  XL.addTableSheet(book, {
    name: "Punches",
    title: "Patient Hours — punches",
    subtitle,
    freezeColumns: 2,
    columns: [
      { header: "Date", value: (d) => d.date, type: "date" },
      { header: "Employee", value: (d) => d.employeeName, width: 22 },
      { header: "Employee ID", value: (d) => d.employeeId, width: 12 },
      { header: "Patient", value: (d) => d.patient, width: 24 },
      { header: "Shift", value: (d) => d.shiftName, width: 28 },
      { header: "Clock-in", value: (d) => d.clockIn, type: "datetime" },
      { header: "Clock-out", value: (d) => d.clockOut, type: "datetime" },
      { header: "Status", value: (d) => d.status, width: 14 },
      { header: "Billable hours", value: (d) => d.billable, type: "hours" },
      { header: "Not billable yet", value: (d) => d.notYet || null, type: "hours" },
    ],
    rows: detail,
    notes: ["One row per punch in the range, with the shift it matched and that shift's patient."],
  });

  return XL.finish(book);
}

module.exports = { generatePatientHoursXlsx };
