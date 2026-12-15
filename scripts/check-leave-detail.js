// scripts/check-leave-detail.js
//
// READ-ONLY. Full picture of one or more leaves by Leave id: the request, its days
// (incl. BB-125 reverted days), credits used, ledger rows and balance, the shifts and
// punches on each leave day, holidays, and which cutoff period each day falls in.
// Only SELECTs; nothing is written.
//
// Usage:
//   node scripts/check-leave-detail.js <leaveId> [<leaveId> ...]
//   node scripts/check-leave-detail.js cmwvff70v0w02se2f5u8j6ua7 cmwmllwvk0hnrnq29ajc3gxcm > leave-check.txt
//
// Dates: LeaveDay.date, CutoffPeriod start/end and UserShift.assignedDate are calendar
// dates (read as the ISO date). Leave start/end, punches and ledger times are shown in
// the company zone.

const moment = require("moment-timezone");
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const ids = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!ids.length) {
  console.log("Usage: node scripts/check-leave-detail.js <leaveId> [<leaveId> ...]");
  process.exit(1);
}

const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "—");
const hm = (t) => (t ? new Date(t).toISOString().slice(11, 16) : "—"); // @db.Time → wall clock
const n = (v) => (v === null || v === undefined ? null : Number(v));
const h = (v) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(2)}h`);
const pad = (s, w) => String(s ?? "").padEnd(w);
const line = (c = "─") => console.log(c.repeat(96));

async function name(userId) {
  if (!userId) return "—";
  const [r] = await prisma.$queryRaw`
    SELECT u."email", p."firstName", p."lastName"
    FROM "User" u LEFT JOIN "UserProfile" p ON p."userId" = u."id"
    WHERE u."id" = ${userId}`;
  if (!r) return `(${userId}, not found)`;
  const full = [r.firstName, r.lastName].filter(Boolean).join(" ");
  return full ? `${full} <${r.email}>` : r.email;
}

async function checkLeave(leaveId) {
  line("═");
  console.log(`LEAVE ${leaveId}`);
  line("═");

  const [leave] = await prisma.$queryRaw`SELECT * FROM "Leave" WHERE "id" = ${leaveId}`;
  if (!leave) return console.log("Not found. Check the id (it must be a Leave id, not a LeaveDay or user id).\n");

  const [user] = await prisma.$queryRaw`
    SELECT u."id", u."companyId", u."departmentId", u."role"::text AS "role", u."status"::text AS "status",
           c."name" AS "companyName", c."timeZone", d."name" AS "departmentName"
    FROM "User" u
    LEFT JOIN "Company" c ON c."id" = u."companyId"
    LEFT JOIN "Department" d ON d."id" = u."departmentId"
    WHERE u."id" = ${leave.userId}`;
  const tz = (user && user.timeZone) || "America/Los_Angeles";
  const at = (d) => (d ? moment(d).tz(tz).format("ddd YYYY-MM-DD h:mm A") : "—");

  const policyId = leave.policyId || leave.leaveType;
  const [policy] = await prisma.$queryRaw`SELECT * FROM "LeavePolicy" WHERE "id" = ${policyId}`;

  // ── The request ──
  console.log(`Employee        ${await name(leave.userId)}  (role ${user?.role}, status ${user?.status})`);
  console.log(`Company         ${user?.companyName} (${user?.companyId}), zone ${tz}`);
  console.log(`Department      ${user?.departmentName || "— none"}${user?.departmentId ? ` (${user.departmentId})` : ""}`);
  console.log(`Type            ${policy ? `${policy.leaveType}${policy.isArchived ? " (ARCHIVED policy)" : ""}` : `policy ${policyId} NOT FOUND`}` +
    `${leave.policyId ? "" : "  [policyId empty, read from leaveType]"}`);
  console.log(`Status          ${leave.status}`);
  console.log(`Requested       ${leave.isPaid ? "paid" : "unpaid"}, includeWeekends ${leave.includeWeekends}`);
  console.log(`Start → End     ${at(leave.startDate)}  →  ${at(leave.endDate)}`);
  console.log(`                (stored UTC: ${new Date(leave.startDate).toISOString()} → ${new Date(leave.endDate).toISOString()})`);
  if (leave.requestedStartTime || leave.requestedEndTime)
    console.log(`Daily window    ${hm(leave.requestedStartTime)} – ${hm(leave.requestedEndTime)} (no-shift-day fallback)`);
  console.log(`Paid / unpaid   ${h(leave.actualPaidHours)} paid, ${h(leave.actualUnpaidHours)} unpaid (at decision)`);
  console.log(`Reason          ${leave.leaveReason || "—"}`);
  console.log(`Approver        ${await name(leave.approverId)}${leave.approverComments ? `  · "${leave.approverComments}"` : ""}`);
  if (leave.secondaryApproverId || leave.escalatedByUserId)
    console.log(`2nd approver    ${await name(leave.secondaryApproverId)}${leave.secondaryApproverComments ? `  · "${leave.secondaryApproverComments}"` : ""}  (escalated by ${await name(leave.escalatedByUserId)})`);
  console.log(`Decided by      ${await name(leave.decidedByUserId)}`);
  console.log(`Created         ${at(leave.createdAt)}   Updated ${at(leave.updatedAt)}`);
  const excluded = Array.isArray(leave.excludedShiftIds) ? leave.excludedShiftIds : [];
  if (excluded.length) console.log(`Excluded shifts ${excluded.join(", ")}`);
  if (leave.affectedShifts) console.log(`affectedShifts  ${JSON.stringify(leave.affectedShifts)}`);

  // ── Days ──
  const days = await prisma.$queryRaw`
    SELECT "id", "date", "isPaid", "hours", "revertedAt", "revertedTimeLogId", "createdAt"
    FROM "LeaveDay" WHERE "leaveId" = ${leaveId} ORDER BY "date", "isPaid" DESC`;
  console.log("");
  console.log(`DAYS (${days.length} rows)`);
  const flags = [];
  if (!days.length) {
    console.log("  none");
    if (leave.status === "approved") flags.push("Approved leave with NO LeaveDay rows: reports and the cutoff page won't show it.");
  }
  let paidSum = 0, unpaidSum = 0;
  for (const d of days) {
    const active = !d.revertedAt;
    if (active) d.isPaid ? (paidSum += n(d.hours)) : (unpaidSum += n(d.hours));
    console.log(`  ${ymd(d.date)} ${moment.utc(d.date).format("ddd")}  ${pad(d.isPaid ? "paid" : "unpaid", 6)} ${pad(h(d.hours), 7)}` +
      (d.revertedAt ? `  REVERTED ${at(d.revertedAt)} (punch ${d.revertedTimeLogId || "?"})` : ""));
  }
  if (days.length) {
    console.log(`  Active total: ${h(paidSum)} paid + ${h(unpaidSum)} unpaid`);
    if (leave.status === "approved" && leave.actualPaidHours !== null &&
        (Math.abs(paidSum - n(leave.actualPaidHours)) > 0.01 || Math.abs(unpaidSum - n(leave.actualUnpaidHours)) > 0.01))
      flags.push(`Day totals (${paidSum.toFixed(2)} paid / ${unpaidSum.toFixed(2)} unpaid) ≠ decision totals (${n(leave.actualPaidHours)} / ${n(leave.actualUnpaidHours)}). Fine if days were reverted; check otherwise.`);
    if (["pending", "pending_secondary", "rejected", "cancelled"].includes(leave.status))
      flags.push(`Status is ${leave.status} but LeaveDay rows exist: they should only exist for approved / reverted leaves.`);
  }

  // Calendar span vs days (missing dates inside the range)
  const first = moment.tz(leave.startDate, tz).startOf("day");
  const last = moment.tz(leave.endDate, tz).startOf("day");
  const dayDates = new Set(days.map((d) => ymd(d.date)));
  const span = [];
  for (let m = first.clone(); m.isSameOrBefore(last); m.add(1, "day")) span.push(m.format("YYYY-MM-DD"));
  const missing = span.filter((s) => !dayDates.has(s));
  const outside = [...dayDates].filter((s) => !span.includes(s));
  if (days.length && missing.length) console.log(`  Dates in the range with no LeaveDay: ${missing.join(", ")} (weekends/no-shift days may be intended)`);
  if (outside.length) flags.push(`LeaveDay dates outside the leave's own range (${span[0]} → ${span[span.length - 1]} in ${tz}): ${outside.join(", ")}`);

  // ── Credits / ledger / balance ──
  const usages = await prisma.$queryRaw`
    SELECT u."hours", u."createdAt", c."fiscalYear", c."grantedHours", c."remainingHours", c."expiredHours", c."expiresOn"
    FROM "LeaveCreditUsage" u JOIN "LeaveCredit" c ON c."id" = u."creditId"
    WHERE u."leaveId" = ${leaveId} ORDER BY u."createdAt"`;
  console.log("");
  console.log(`CREDITS USED (${usages.length})`);
  for (const u of usages)
    console.log(`  ${h(u.hours)} from FY${u.fiscalYear} credit (granted ${h(u.grantedHours)}, remaining now ${h(u.remainingHours)}, expires ${ymd(u.expiresOn)})`);

  const tx = await prisma.$queryRaw`
    SELECT "type"::text AS "type", "hours", "balanceBefore", "balanceAfter", "performedById", "note", "createdAt"
    FROM "LeaveTransaction" WHERE "leaveId" = ${leaveId} ORDER BY "createdAt"`;
  console.log("");
  console.log(`LEDGER FOR THIS LEAVE (${tx.length})`);
  let deducted = 0, returned = 0;
  for (const t of tx) {
    if (t.type === "deduction") deducted += Math.abs(n(t.hours) || 0);
    if (t.type === "reverted" || t.type === "cancelled" || t.type === "adjustment") if (n(t.hours) > 0) returned += n(t.hours);
    console.log(`  ${at(t.createdAt)}  ${pad(t.type, 10)} ${pad(t.hours === null ? "" : h(t.hours), 8)}` +
      `${t.balanceBefore !== null ? ` ${h(t.balanceBefore)} → ${h(t.balanceAfter)}` : ""}  by ${await name(t.performedById)}${t.note ? `  · ${t.note}` : ""}`);
  }
  if (leave.status === "approved" && leave.isPaid && paidSum > 0 && !tx.some((t) => t.type === "deduction") && !usages.length)
    flags.push("Approved paid leave but no deduction in the ledger and no credits used.");
  if (tx.length) console.log(`  Deducted ${deducted.toFixed(2)}h, given back ${returned.toFixed(2)}h (by ledger)`);

  const [bal] = policy ? await prisma.$queryRaw`
    SELECT "balanceHours", "lastAccrualAt", "lastGrantPeriod" FROM "LeaveBalance"
    WHERE "userId" = ${leave.userId} AND "policyId" = ${policy.id}` : [];
  console.log(`  Balance now (${policy?.leaveType || "?"}): ${bal ? `${h(bal.balanceHours)} (last grant ${bal.lastGrantPeriod || "—"})` : "no LeaveBalance row"}`);
  if (bal && n(bal.balanceHours) < 0 && !policy.negativeAllowed) flags.push(`Balance is negative (${n(bal.balanceHours)}h) but the policy doesn't allow negative.`);

  // ── Each day: shifts, punches, holidays, cutoff ──
  const allDates = [...new Set([...span, ...dayDates])].sort();
  if (!allDates.length) return printFlags(flags);
  const from = allDates[0], to = allDates[allDates.length - 1];

  const shifts = await prisma.$queryRaw`
    SELECT us."id", us."assignedDate", us."status", us."customStartTime", us."customEndTime",
           s."shiftName", s."startTime", s."endTime", s."timeZone", s."crossesMidnight"
    FROM "UserShift" us JOIN "Shift" s ON s."id" = us."shiftId"
    WHERE us."userId" = ${leave.userId} AND us."assignedDate" BETWEEN ${from}::date AND ${to}::date
    ORDER BY us."assignedDate", s."startTime"`;
  const fromTs = moment.tz(from, tz).startOf("day").subtract(12, "hours").toDate();
  const toTs = moment.tz(to, tz).endOf("day").add(12, "hours").toDate();
  const punches = await prisma.$queryRaw`
    SELECT t."id", t."timeIn", t."timeOut", t."punchType"::text AS "punchType", t."status", t."netWorkedHours",
           COALESCE(json_agg(json_build_object('status', a."status", 'seg', a."segmentType", 'hours', a."actualHours", 'period', a."cutoffPeriodId"))
                    FILTER (WHERE a."id" IS NOT NULL), '[]') AS "approvals"
    FROM "TimeLog" t LEFT JOIN "TimeLogApproval" a ON a."timeLogId" = t."id"
    WHERE t."userId" = ${leave.userId} AND t."timeIn" BETWEEN ${fromTs} AND ${toTs}
    GROUP BY t."id" ORDER BY t."timeIn"`;
  const holidays = user?.companyId ? await prisma.$queryRaw`
    SELECT "date", "name" FROM "Holiday" WHERE "companyId" = ${user.companyId}
    AND "date" BETWEEN ${from}::date AND ${to}::date` : [];
  const periods = user?.companyId ? await prisma.$queryRaw`
    SELECT p."id", p."departmentId", p."periodStart", p."periodEnd", p."status", d."name" AS "dept"
    FROM "CutoffPeriod" p LEFT JOIN "Department" d ON d."id" = p."departmentId"
    WHERE p."companyId" = ${user.companyId}
      AND p."periodEnd" >= ${from}::date AND p."periodStart" <= (${to}::date + 1)
    ORDER BY p."periodStart"` : [];

  console.log("");
  console.log("DAY BY DAY (company zone)");
  for (const date of allDates) {
    const dows = moment.utc(date).format("ddd");
    const rows = days.filter((d) => ymd(d.date) === date);
    const leaveTxt = rows.length
      ? rows.map((d) => `${d.isPaid ? "paid" : "unpaid"} ${h(d.hours)}${d.revertedAt ? " (reverted)" : ""}`).join(" + ")
      : "no leave row";
    console.log(`  ${date} ${dows}  leave: ${leaveTxt}`);

    const ds = shifts.filter((s) => ymd(s.assignedDate) === date);
    for (const s of ds) {
      const st = s.customStartTime || s.startTime, en = s.customEndTime || s.endTime;
      console.log(`      shift  ${s.shiftName} ${hm(st)}–${hm(en)}${s.timeZone ? ` ${s.timeZone}` : ""}${s.crossesMidnight ? " (crosses midnight)" : ""}` +
        `  [${s.status}]${excluded.includes(s.id) ? "  EXCLUDED from this leave" : ""}`);
    }
    if (!ds.length) console.log("      shift  none");

    const dp = punches.filter((p) => moment(p.timeIn).tz(tz).format("YYYY-MM-DD") === date);
    for (const p of dp) {
      const appr = (p.approvals || []).map((a) => `${a.seg ? `${a.seg}:` : ""}${a.status}${a.hours !== null ? ` ${Number(a.hours).toFixed(2)}h` : ""}`).join(", ");
      console.log(`      punch  ${moment(p.timeIn).tz(tz).format("h:mm A")} → ${p.timeOut ? moment(p.timeOut).tz(tz).format("ddd h:mm A") : "OPEN"}` +
        `  ${p.punchType}  net ${h(p.netWorkedHours)}  ${appr ? `[${appr}]` : "[no approval row]"}  (${p.id})`);
    }
    const activeLeave = rows.some((d) => !d.revertedAt);
    if (dp.length && activeLeave) flags.push(`${date}: punch AND active leave on the same day (conflict: Honor Punch / Keep Leave on the cutoff page).`);

    for (const hd of holidays.filter((x) => ymd(x.date) === date)) {
      console.log(`      holiday ${hd.name}`);
      if (activeLeave) flags.push(`${date}: leave charged on a company holiday (${hd.name}).`);
    }

    const inPeriods = periods.filter((p) => date >= ymd(p.periodStart) && date <= ymd(p.periodEnd) &&
      (!p.departmentId || p.departmentId === user.departmentId));
    if (inPeriods.length)
      for (const p of inPeriods)
        console.log(`      cutoff ${ymd(p.periodStart)} → ${ymd(p.periodEnd)} ${p.dept ? `(${p.dept}) ` : "(company-wide) "}[${p.status}]` +
          `${date === ymd(p.periodEnd) ? "  ← LAST DAY of the period (BB-116)" : ""}  ${p.id}`);
    else console.log("      cutoff none for this employee's department");
  }

  printFlags(flags);
}

function printFlags(flags) {
  console.log("");
  if (!flags.length) console.log("CHECKS: nothing unusual found.\n");
  else {
    console.log("CHECKS:");
    for (const f of flags) console.log(`  ⚠ ${f}`);
    console.log("");
  }
}

(async () => {
  for (const id of ids) await checkLeave(id);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
