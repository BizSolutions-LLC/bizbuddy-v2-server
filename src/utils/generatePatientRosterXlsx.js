// src/utils/generatePatientRosterXlsx.js
//
// BB-159: the Patient Roster (schedule seen from the patient) as Excel, on the
// shared template.
//
//   "Summary"         — headline figures + one line per patient.
//   "Patient roster"  — the grid: one block per patient, one row per slot (time),
//                       one column per day; a cell lists who is scheduled. Leave is
//                       shown as "SL · Name" (approved) or "SL (pending) · Name".
//                       Patient rows: scheduled hours and hours on leave per day.
//   "Assignments"     — one row per scheduled person per slot per day (to filter).

const moment = require("moment");
const XL = require("@utils/xlsx/reportWorkbook");

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const BAND = "FFFDE7D3";      // patient band
const APPROVED_LEAVE = "FFFDE2E2"; // light red
const PENDING_LEAVE = "FFFEF3C7";  // light yellow
const INK = "FF1F2328";
const MUTED = "FF6B7280";
const RED = "FFB91C1C";

const fill = (cell, argb) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } }; };
const leaveText = (l) => (l.status === "approved" ? l.code : `${l.code} (pending)`);
const personText = (p) => (p.leave ? `${leaveText(p.leave)} · ${p.name}` : p.name);

function rosterSheet(book, report, subtitle) {
  const { dates, patients, dayTotals, totals } = report;
  const first = 4; // first date column
  const totCol = first + dates.length;
  const lastCol = totCol;

  const { ws, startRow } = XL.addCustomSheet(book, {
    name: "Patient roster",
    title: "Patient Roster",
    subtitle,
    lastCol,
    freezeRows: 1,
    freezeColumns: 3,
    widths: [22, 22, 8, ...dates.map(() => 18), 11],
  });

  let r = startRow;
  const head = ws.getRow(r);
  head.height = 28;
  const set = (col, text, align) => {
    const c = head.getCell(col);
    c.value = text;
    XL.style.header(c, { align });
  };
  set(1, "Patient", "left");
  set(2, "Schedule", "left");
  set(3, "Hours");
  dates.forEach((d, i) => set(first + i, `${moment(d).format("ddd")}\n${moment(d).format("MM/DD")}`));
  set(totCol, "Total hours");
  r += 1;

  for (const p of patients) {
    // Patient band
    ws.mergeCells(r, 1, r, lastCol);
    const band = ws.getCell(r, 1);
    band.value = `${p.displayName}${p.status === "inactive" ? " (inactive)" : ""}     ·     ${plural(p.totals.people, "employee")}`;
    band.font = { name: "Arial", size: 10, bold: true, color: { argb: INK } };
    band.alignment = { vertical: "middle", horizontal: "left" };
    fill(band, BAND);
    ws.getRow(r).height = 20;
    r += 1;

    p.slots.forEach((s, idx) => {
      const row = ws.getRow(r);
      const striped = idx % 2 === 1;
      const put = (col, v, numeric = false) => {
        const c = row.getCell(col);
        c.value = v;
        XL.style.body(c, { striped, numeric });
        return c;
      };
      put(1, idx === 0 ? p.displayName : null);
      put(2, `${s.timeLabel}\n${s.shiftName}${s.custom ? " (custom times)" : ""}`).alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      put(3, s.hours, true);
      let maxLines = 2;
      let slotHours = 0;
      dates.forEach((d, i) => {
        const list = s.days[d] || [];
        const c = put(first + i, list.length ? list.map(personText).join("\n") : null);
        c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
        maxLines = Math.max(maxLines, list.length);
        slotHours += list.length * s.hours;
        if (!list.length) return;
        if (list.every((x) => x.leave)) {
          // nobody left on this slot: needs cover
          fill(c, list.some((x) => x.leave.status === "approved") ? APPROVED_LEAVE : PENDING_LEAVE);
          c.font = { name: "Arial", size: 9, bold: true, color: { argb: RED } };
        } else if (list.some((x) => x.leave)) {
          fill(c, list.some((x) => x.leave?.status === "approved") ? APPROVED_LEAVE : PENDING_LEAVE);
        }
      });
      put(totCol, Math.round(slotHours * 100) / 100, true);
      row.height = Math.max(26, maxLines * 13);
      r += 1;
    });

    // Patient totals: scheduled, on leave
    const totalRow = (label, pick, total) => {
      const row = ws.getRow(r);
      const tput = (col, v, numeric = false) => {
        const c = row.getCell(col);
        c.value = v;
        XL.style.total(c, { numeric });
        return c;
      };
      tput(1, label);
      tput(2, null);
      tput(3, null);
      dates.forEach((d, i) => {
        const v = pick(p.days[d]);
        tput(first + i, v ? v : null, true).alignment = { vertical: "middle", horizontal: "center" };
      });
      tput(totCol, total, true);
      r += 1;
    };
    totalRow(`Scheduled hours · ${p.patientNumber}`, (t) => t.scheduledHours, p.totals.scheduledHours);
    if (p.totals.leaveHours) totalRow("  of which on leave", (t) => t.leaveHours, p.totals.leaveHours);
    r += 1; // spacer
  }

  if (!patients.length) {
    ws.mergeCells(r, 1, r, lastCol);
    const c = ws.getCell(r, 1);
    c.value = "No patient shifts scheduled in this period.";
    c.font = { name: "Arial", size: 9, italic: true, color: { argb: MUTED } };
    r += 2;
  }

  // Grand totals
  const grand = (label, pick, total) => {
    const g = ws.getRow(r);
    const gput = (col, v, numeric = false) => {
      const c = g.getCell(col);
      c.value = v;
      XL.style.total(c, { numeric });
      c.font = { name: "Arial", size: 10, bold: true, color: { argb: INK } };
      return c;
    };
    gput(1, label);
    gput(2, null);
    gput(3, null);
    dates.forEach((d, i) => {
      const v = pick(dayTotals[d]);
      gput(first + i, v ? v : null, true).alignment = { vertical: "middle", horizontal: "center" };
    });
    gput(totCol, total, true);
    r += 1;
  };
  grand("All patients · scheduled", (t) => t.scheduledHours, totals.scheduledHours);
  grand("All patients · on leave", (t) => t.leaveHours, totals.leaveHours);
  grand("Slots needing cover", (t) => t.needsCover, totals.needsCover);
  ws.getRow(r - 1).eachCell((c) => { if (typeof c.value === "number") c.numFmt = "0"; });
  r += 1;

  const legend = report.legend.length ? `Leave codes: ${report.legend.map((l) => `${l.code} = ${l.name}`).join(", ")}.` : null;
  for (const n of [
    "Each cell lists the employees scheduled on that patient's slot that day. Leave shows its code before the name: \"SL · Name\" = approved, \"SL (pending) · Name\" = waiting for approval.",
    "Red = approved leave, yellow = pending leave. Bold red text = everyone on that slot is on leave, so the slot needs cover.",
    legend,
    "Hours are the shift times (start to end, overnight shifts on the day they start), before lunch or breaks: a schedule, not billable hours. Billable hours are in the Patient Hours report.",
    `Dates are in ${report.company.timeZone} (the company's time zone). Shift times are shown as set on the shift.`,
  ].filter(Boolean)) {
    XL.style.note(ws, r, lastCol, n);
    r += 1;
  }
  if (report.unscheduledPatients.length) {
    XL.style.note(ws, r, lastCol, `Active patients with nothing scheduled: ${report.unscheduledPatients.map((u) => u.displayName).join(", ")}.`);
    r += 1;
  }
  XL.style.footer(ws, r + 1, lastCol, book);
}

/**
 * @param {object} report  from patientRosterService.buildPatientRoster
 * @returns {Promise<Buffer>}
 */
function generatePatientRosterXlsx(report) {
  const { company, requester, filters, totals, patients } = report;
  const book = XL.createWorkbook({
    company: company.name,
    reportName: "Patient Roster",
    tag: "client",
    requester,
    generatedLabel: report.generatedAt.format("MMM D, YYYY, h:mm A z"),
    timeZone: company.timeZone,
  });
  const subtitle = `${filters.rangeLabel} · ${plural(totals.patients, "patient")} · ${plural(totals.people, "employee")} · ${totals.scheduledHours.toFixed(2)} scheduled hours`;

  XL.addSummarySheet(book, {
    name: "Summary",
    title: "Patient Roster — Summary",
    subtitle,
    figures: [
      { label: "Scheduled hours", value: totals.scheduledHours, hours: true, note: "Shift times, before lunch/breaks" },
      { label: "Covered hours", value: totals.coveredHours, hours: true, note: "Employee not on leave" },
      { label: "On leave (approved)", value: totals.approvedLeaveHours, hours: true },
      { label: "On leave (pending)", value: totals.pendingLeaveHours, hours: true },
      { label: "Slots needing cover", value: totals.needsCover, note: "Everyone on the slot is on leave" },
      { label: "Patients", value: totals.patients },
      { label: "Employees", value: totals.people },
    ],
    tables: [
      {
        heading: "Per patient",
        columns: [
          { header: "Patient #", value: (p) => p.patientNumber, width: 12 },
          { header: "Patient", value: (p) => (p.status === "inactive" ? `${p.label} (inactive)` : p.label), width: 22 },
          { header: "Slots", value: (p) => p.slots.length, type: "int" },
          { header: "Employees", value: (p) => p.totals.people, type: "int" },
          { header: "Scheduled hours", value: (p) => p.totals.scheduledHours, type: "hours" },
          { header: "Covered hours", value: (p) => p.totals.coveredHours, type: "hours" },
          { header: "On leave", value: (p) => p.totals.leaveHours || null, type: "hours" },
          { header: "Needs cover", value: (p) => p.totals.needsCover || null, type: "int" },
        ],
        rows: patients,
        totals: { label: "Total", values: { 3: totals.people, 4: totals.scheduledHours, 5: totals.coveredHours, 6: totals.leaveHours, 7: totals.needsCover } },
      },
    ],
    notes: [
      "Scheduled hours come from the shift times, so they are an estimate of the visit time, not billable hours.",
      report.unscheduledPatients.length ? `Active patients with nothing scheduled: ${report.unscheduledPatients.map((u) => u.displayName).join(", ")}.` : "",
    ].filter(Boolean),
  });

  rosterSheet(book, report, subtitle);

  const rows = [];
  for (const p of patients)
    for (const s of p.slots)
      for (const [date, list] of Object.entries(s.days))
        for (const person of list) rows.push({ date, p, s, person });
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.p.patientNumber.localeCompare(b.p.patientNumber) || a.s.startTime.localeCompare(b.s.startTime));

  XL.addTableSheet(book, {
    name: "Assignments",
    title: "Patient Roster — assignments",
    subtitle,
    freezeColumns: 2,
    columns: [
      { header: "Date", value: (x) => x.date, type: "date" },
      { header: "Patient #", value: (x) => x.p.patientNumber, width: 12 },
      { header: "Patient", value: (x) => x.p.label, width: 18 },
      { header: "Schedule", value: (x) => x.s.timeLabel, width: 20 },
      { header: "Shift", value: (x) => x.s.shiftName, width: 22 },
      { header: "Employee", value: (x) => x.person.name, width: 22 },
      { header: "Employee ID", value: (x) => x.person.employeeId, width: 12 },
      { header: "Department", value: (x) => x.person.department?.name ?? null, width: 16 },
      { header: "Hours", value: (x) => x.s.hours, type: "hours" },
      { header: "Leave", value: (x) => x.person.leave?.name ?? null, width: 16 },
      { header: "Leave status", value: (x) => (x.person.leave ? (x.person.leave.status === "approved" ? "Approved" : "Pending") : null), width: 12 },
    ],
    rows,
    notes: ["One row per employee per slot per day. Cancelled shifts are left out."],
  });

  return XL.finish(book);
}

module.exports = { generatePatientRosterXlsx };
