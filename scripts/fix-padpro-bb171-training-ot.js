// scripts/fix-padpro-bb171-training-ot.js
//
// BB-171: PadPro (Piedmont Adult Day Program) Training hours are not overtime. This
// corrects PROCESSED and LOCKED cutoffs whose OT was computed while Training counted toward the
// 80h (BB-149, from 2026-11-25), without the cutoff page: reopen → recompute → check →
// back to the status it had, in ONE transaction. Any failed check undoes everything.
// LOCKED cutoffs: only the OT is corrected. Their payroll export is built when the cutoff
// is processed, so process it with the BB-171 server code (older code drops the day-off
// training of fixed-hours staff). Open cutoffs are skipped: Sync corrects them.
// No notification is sent to anyone.
//
// Per employee with approved Training in the cutoff:
//   OT now    = max(0, all approved hours − threshold)      (Training counted)
//   OT right  = max(0, approved hours without Training − threshold)
//   Fixed-hours employee: only day-off punches, no threshold; their day-off training
//   moves from OT to Training (paid on top of the fixed hours).
// Result per employee: FIX, OK (already right) or REVIEW (the stored OT matches neither
// number, or the payroll export disagrees: never touched, look at it by hand).
//
// What changes: CutoffOtBlock (hours lowered, or removed at 0; its approval is kept),
// PayrollExport otHours (+ trainingHours for fixed-hours staff), PayrollExportBatch (the
// export file), two history lines on the cutoff. Nothing else: punches, approvals,
// leave, fixed hours and regular hours are only read, so BB-168 / BB-170 rules don't
// rerun on an already paid cutoff.
// It does NOT change what people were paid.
//
// Default is a CHECK ONLY run over every processed or locked PadPro cutoff.
//
// Usage:
//   node scripts/fix-padpro-bb171-training-ot.js                                        # check all
//   node scripts/fix-padpro-bb171-training-ot.js --period 2026-11-11:2026-11-24         # check one
//   node scripts/fix-padpro-bb171-training-ot.js --period 2026-11-11:2026-11-24 --apply [--by <admin email>]
//   node scripts/fix-padpro-bb171-training-ot.js --period 2026-11-11:2026-11-24 --revert [--by <admin email>]
//
// Backup: scripts/backup-padpro-bb171-training-ot-<start>_<end>.json (git-ignored)

const fs = require("fs");
const path = require("path");
const moment = require("moment-timezone");
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const COMPANY_ID = "cmnegwuxm0004rf7fzo6wjrw2"; // Piedmont Adult Day Program (by id, never by name)
const REASON = "BB-171: Training hours taken out of overtime (script)";
const REASON_UNDO = "BB-171: Training OT correction undone (script)";

const argOf = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const APPLY = process.argv.includes("--apply");
const REVERT = process.argv.includes("--revert");
const PERIOD = argOf("--period");
const BY = argOf("--by");

const num = (v) => (v == null ? 0 : Number(v));
const r2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const same = (a, b) => Math.abs(num(a) - num(b)) < 0.015;
const isoDate = (d) => new Date(d).toISOString().slice(0, 10); // calendar dates: never the company zone
const h = (v) => `${r2(v).toFixed(2)}h`;

// Same hours rule as cutoffOtService.computeOtForCutoffBasis.
const hoursOf = (a) =>
  a.actualHours != null
    ? num(a.actualHours)
    : a.approvedClockIn && a.approvedClockOut
      ? (new Date(a.approvedClockOut) - new Date(a.approvedClockIn)) / 3600000
      : num(a.timeLog.netWorkedHours);

const nameOf = (u) => `${u.profile?.firstName || ""} ${u.profile?.lastName || ""}`.trim() || u.email || u.id;

/** Read one cutoff and work out each employee's OT. Changes nothing. */
async function plan(db, period, company) {
  const threshold = num(company.cutoffOtThresholdHours ?? 80);
  const hasExport = period.status === "processed"; // a locked cutoff's export comes later
  const tz = company.timeZone || "America/Los_Angeles";
  const start = isoDate(period.periodStart);
  const end = isoDate(period.periodEnd);

  const approvals = await db.timeLogApproval.findMany({
    where: { cutoffPeriodId: period.id, status: "approved" },
    select: {
      actualHours: true, approvedClockIn: true, approvedClockOut: true,
      timeLog: {
        select: {
          userId: true, timeIn: true, punchType: true, netWorkedHours: true,
          user: { select: { id: true, email: true, profile: { select: { firstName: true, lastName: true } } } },
        },
      },
    },
  });
  const byUser = new Map();
  for (const a of approvals) {
    if (!byUser.has(a.timeLog.userId)) byUser.set(a.timeLog.userId, []);
    byUser.get(a.timeLog.userId).push(a);
  }
  const userIds = [...byUser].filter(([, l]) => l.some((a) => a.timeLog.punchType === "TRAINING")).map(([id]) => id);
  if (!userIds.length) return [];

  const fixedRows = await db.cutoffFixedHours.findMany({
    where: { cutoffPeriodId: period.id, userId: { in: userIds } }, select: { userId: true },
  });
  const blocks = await db.cutoffOtBlock.findMany({ where: { cutoffPeriodId: period.id, userId: { in: userIds } } });
  const shifts = await db.userShift.findMany({
    where: {
      userId: { in: fixedRows.map((f) => f.userId) },
      assignedDate: { gte: new Date(`${start}T00:00:00.000Z`), lte: new Date(`${end}T00:00:00.000Z`) },
      status: { not: "cancelled" },
    },
    select: { userId: true, assignedDate: true },
  });
  const exportRows = await db.$queryRaw`
    SELECT "id", "userId", "otHours", "trainingHours" FROM "PayrollExport"
    WHERE "companyId" = ${COMPANY_ID} AND "periodStart" = ${start}::date AND "periodEnd" = ${end}::date
      AND "departmentId" IS NOT DISTINCT FROM ${period.departmentId}`;

  const fixed = new Set(fixedRows.map((f) => f.userId));
  const rostered = new Map();
  for (const s of shifts) {
    if (!rostered.has(s.userId)) rostered.set(s.userId, new Set());
    rostered.get(s.userId).add(isoDate(s.assignedDate));
  }
  // Same day-off rule as fixedHoursService.getOffDayTimeLogIds.
  const isOffDay = (a) => {
    const local = moment.tz(a.timeLog.timeIn, tz);
    const days = rostered.get(a.timeLog.userId);
    return days ? !days.has(local.format("YYYY-MM-DD")) : [0, 6].includes(local.day());
  };

  return userIds.map((userId) => {
    const isFixed = fixed.has(userId);
    const list = isFixed ? byUser.get(userId).filter(isOffDay) : byUser.get(userId);
    const limit = isFixed ? 0 : threshold;
    const all = list.reduce((t, a) => t + hoursOf(a), 0);
    const training = list.reduce((t, a) => t + (a.timeLog.punchType === "TRAINING" ? hoursOf(a) : 0), 0);
    const otCounted = r2(Math.max(0, all - limit));
    const otRight = r2(Math.max(0, all - training - limit));
    const mine = blocks.filter((b) => b.userId === userId);
    const block = mine[0] || null;
    const otNow = block ? num(block.otHours) : 0;
    const exps = hasExport ? exportRows.filter((e) => e.userId === userId) : [];
    const exp = exps[0] || null;
    const paidOt = block?.status === "approved" ? otNow : 0;

    const row = {
      userId, name: nameOf(byUser.get(userId)[0].timeLog.user), isFixed,
      all: r2(all), training: r2(training), otNow, otRight, block, exp,
      newExportOt: block?.status === "approved" ? otRight : 0,
      newExportTraining: exp ? (isFixed ? r2(training) : num(exp.trainingHours)) : null,
      result: "OK", why: "",
    };
    if (same(otNow, otRight)) {
      if (exp && !same(exp.otHours, paidOt)) Object.assign(row, { result: "REVIEW", why: `export OT is ${h(num(exp.otHours))}` });
      return row;
    }
    row.result = "REVIEW";
    if (mine.length > 1) row.why = "more than one OT record";
    else if (!same(otNow, otCounted)) row.why = `stored OT isn't explained by Training (expected ${h(otCounted)} or ${h(otRight)})`;
    else if (hasExport && isFixed && block.status !== "approved") row.why = `fixed hours, OT is ${block.status}`;
    else if (hasExport && exps.length !== 1) row.why = exps.length ? "more than one payroll export row" : "no payroll export row";
    else if (hasExport && !same(exp.otHours, paidOt)) row.why = `export OT is ${h(num(exp.otHours))}, the cutoff has ${h(paidOt)}`;
    else row.result = "FIX";
    return row;
  });
}

function print(period, dept, rows) {
  console.log(`\n${dept} | ${isoDate(period.periodStart)} → ${isoDate(period.periodEnd)} | pay ${isoDate(period.paymentDate)} | ${period.status} | ${period.id}`);
  if (!rows.length) return console.log("  no approved Training.");
  for (const r of [...rows].sort((a, b) => a.name.localeCompare(b.name))) {
    console.log(
      `  ${r.result.padEnd(6)} ${r.name}${r.isFixed ? " (fixed hours, day-off only)" : ""} | hours ${h(r.all)}, of which TR ${h(r.training)}`
      + ` | OT ${h(r.otNow)}${r.block ? ` (${r.block.status})` : ""}${r.result === "FIX" ? ` → ${h(r.otRight)}` : ""}${r.why ? ` | ${r.why}` : ""}`
    );
  }
  const count = (x) => rows.filter((r) => r.result === x).length;
  const removed = rows.filter((r) => r.result === "FIX").reduce((t, r) => t + r.otNow - r.otRight, 0);
  console.log(`  ${count("FIX")} to fix (${h(removed)} OT removed), ${count("OK")} already right, ${count("REVIEW")} to review by hand.`);
}

// clock_timestamp(): NOW() is the same for a whole transaction, and the export must be
// newer than the reopen or the cutoff page shows it as outdated.
const event = (tx, periodId, from, to, action, reason, actorId) => tx.$executeRaw`
  INSERT INTO "CutoffStatusEvent" ("cutoffPeriodId", "companyId", "fromStatus", "toStatus", "action", "reason", "actorId", "createdAt")
  VALUES (${periodId}, ${COMPANY_ID}, ${from}, ${to}, ${action}, ${reason}, ${actorId}, clock_timestamp())`;

// Opening a locked cutoff is a plain status change in the app; only processed → open is a "reopen".
const openAction = (from) => (from === "processed" ? "reopen" : "status");

async function setStatus(tx, periodId, from, to) {
  const n = await tx.$executeRaw`
    UPDATE "CutoffPeriod" SET "status" = ${to}, "updatedAt" = NOW()
    WHERE "id" = ${periodId} AND "companyId" = ${COMPANY_ID} AND "status" = ${from}`;
  if (n !== 1) throw new Error(`Cutoff ${periodId} is no longer "${from}".`);
}

/** Rebuild the export file from its rows, same shape as payrollExportService. */
async function rebuildBatch(tx, start, end) {
  const rows = await tx.$queryRaw`
    SELECT "userId", "employeeId", "employeeName", "regularHours", "otHours", "driverHours", "trainingHours", "ptoHours", "hlHours"
    FROM "PayrollExport"
    WHERE "companyId" = ${COMPANY_ID} AND "periodStart" = ${start}::date AND "periodEnd" = ${end}::date`;
  const employees = rows.map((r) => ({
    EmployeeName: r.employeeName, EmployeeID: r.employeeId || null, UserID: r.userId,
    RegularHours: num(r.regularHours), OTHours: num(r.otHours), DriverHours: num(r.driverHours),
    TrainingHours: num(r.trainingHours), PTO: num(r.ptoHours), HLHours: num(r.hlHours),
  }));
  const payload = { companyId: COMPANY_ID, periodStart: start, periodEnd: end, generatedAt: new Date().toISOString(), employees };
  const n = await tx.$executeRaw`
    UPDATE "PayrollExportBatch"
    SET "employeeCount" = ${employees.length}::int, "payload" = ${JSON.stringify(payload)}::jsonb, "generatedAt" = clock_timestamp()
    WHERE "companyId" = ${COMPANY_ID} AND "periodStart" = ${start}::date AND "periodEnd" = ${end}::date`;
  if (n !== 1) throw new Error("The payroll export file for this period wasn't found.");
}

async function findActor() {
  if (!BY) return null; // history line has no person; its reason says "(script)"
  const u = await prisma.user.findFirst({
    where: { email: { equals: BY, mode: "insensitive" }, companyId: COMPANY_ID, role: { in: ["admin", "superadmin"] } },
    select: { id: true },
  });
  if (!u) throw new Error(`${BY} isn't an admin of this company.`);
  return u.id;
}

const signature = (rows) =>
  JSON.stringify(rows.map((r) => [r.userId, r.result, r.otNow, r.otRight, r.block?.status ?? null]).sort((a, b) => a[0].localeCompare(b[0])));

async function apply(targets, company, start, end, backupFile) {
  const work = targets.filter((t) => t.rows.some((r) => r.result === "FIX"));
  if (!work.length) return console.log("\nNothing to fix. Nothing changed.");
  if (fs.existsSync(backupFile)) return console.log(`\nBackup ${backupFile} already exists. Refusing to overwrite it.`);
  const actorId = await findActor();

  fs.writeFileSync(backupFile, JSON.stringify({
    writtenAt: new Date().toISOString(), start, end,
    periods: work.map((t) => ({
      id: t.period.id, status: t.period.status,
      rows: t.rows.filter((r) => r.result === "FIX").map((r) => ({
        userId: r.userId, block: r.block, newOt: r.otRight,
        ...(r.exp && {
          exportId: String(r.exp.id), oldExportOt: num(r.exp.otHours), oldExportTraining: num(r.exp.trainingHours),
          newExportOt: r.newExportOt, newExportTraining: r.newExportTraining,
        }),
      })),
    })),
  }, null, 2));

  try {
    await prisma.$transaction(async (tx) => {
      // 1. open
      for (const { period } of work) {
        await setStatus(tx, period.id, period.status, "open");
        await event(tx, period.id, period.status, "open", openAction(period.status), REASON, actorId);
      }
      // 2. recompute
      for (const { period, rows } of work) {
        const fresh = await plan(tx, period, company);
        if (signature(fresh) !== signature(rows)) throw new Error("The cutoff changed since the check.");
        for (const r of fresh.filter((x) => x.result === "FIX")) {
          if (r.otRight > 0) await tx.cutoffOtBlock.update({ where: { id: r.block.id }, data: { otHours: r.otRight.toFixed(2) } });
          else await tx.cutoffOtBlock.delete({ where: { id: r.block.id } });
          if (r.exp) await tx.$executeRaw`
            UPDATE "PayrollExport"
            SET "otHours" = ${r.newExportOt.toFixed(2)}::numeric, "trainingHours" = ${r.newExportTraining.toFixed(2)}::numeric,
                "generatedAt" = clock_timestamp()
            WHERE "id" = ${r.exp.id}`;
        }
        // 3. check: everyone fixed must now be right, and nobody else may have moved
        const after = new Map((await plan(tx, period, company)).map((r) => [r.userId, r]));
        for (const r of fresh) {
          const now = after.get(r.userId);
          const wanted = r.result === "FIX" ? "OK" : r.result;
          if (!now || now.result !== wanted) throw new Error(`Check failed for ${r.name}: ${now ? now.result : "missing"}.`);
        }
      }
      if (work.some((t) => t.period.status === "processed")) await rebuildBatch(tx, start, end);
      // 4. close: back to the status it had
      for (const { period } of work) {
        await setStatus(tx, period.id, "open", period.status);
        await event(tx, period.id, "open", period.status, "status", REASON, actorId);
      }
    }, { maxWait: 20000, timeout: 180000 });
  } catch (e) {
    // The backup stays: if the connection dropped at the very end, the commit may have
    // gone through. The next check run tells which.
    console.error(`\nFAILED: ${e.message}`);
    console.error(`The transaction is undone as a whole. Run the check again: rows still on FIX mean nothing changed, and then delete ${backupFile} before retrying.`);
    process.exitCode = 1;
    return;
  }
  console.log(`\nDone: checked, corrected and set back to ${[...new Set(work.map((t) => t.period.status))].join(" / ")}. No notifications sent.\nBackup: ${backupFile}. Undo with --revert.`);
}

async function revert(start, end, backupFile) {
  if (!fs.existsSync(backupFile)) return console.log(`No backup at ${backupFile}. Nothing to revert.`);
  const actorId = await findActor();
  const b = JSON.parse(fs.readFileSync(backupFile, "utf8"));
  await prisma.$transaction(async (tx) => {
    for (const p of b.periods) {
      await setStatus(tx, p.id, p.status, "open");
      await event(tx, p.id, p.status, "open", openAction(p.status), REASON_UNDO, actorId);
      for (const r of p.rows) {
        const o = r.block;
        const current = await tx.cutoffOtBlock.findFirst({ where: { cutoffPeriodId: p.id, userId: r.userId } });
        if (!same(current?.otHours, r.newOt)) throw new Error(`OT of ${r.userId} changed since the script ran. Nothing reverted.`);
        if (current) await tx.cutoffOtBlock.update({ where: { id: current.id }, data: { otHours: String(o.otHours), status: o.status } });
        else {
          await tx.cutoffOtBlock.create({
            data: {
              id: o.id, cutoffPeriodId: p.id, userId: r.userId, date: new Date(o.date), otHours: String(o.otHours),
              status: o.status, approvedBy: o.approvedBy, approvedAt: o.approvedAt ? new Date(o.approvedAt) : null,
              notes: o.notes, createdAt: new Date(o.createdAt),
            },
          });
        }
        if (!r.exportId) continue; // locked cutoff: no export was touched
        const n = await tx.$executeRaw`
          UPDATE "PayrollExport"
          SET "otHours" = ${r.oldExportOt.toFixed(2)}::numeric, "trainingHours" = ${r.oldExportTraining.toFixed(2)}::numeric,
              "generatedAt" = clock_timestamp()
          WHERE "id" = ${BigInt(r.exportId)} AND "otHours" = ${r.newExportOt.toFixed(2)}::numeric
            AND "trainingHours" = ${r.newExportTraining.toFixed(2)}::numeric`;
        if (n !== 1) throw new Error(`The payroll export of ${r.userId} changed since the script ran. Nothing reverted.`);
      }
    }
    if (b.periods.some((p) => p.status === "processed")) await rebuildBatch(tx, start, end);
    for (const p of b.periods) {
      await setStatus(tx, p.id, "open", p.status);
      await event(tx, p.id, "open", p.status, "status", REASON_UNDO, actorId);
    }
  }, { maxWait: 20000, timeout: 180000 });
  console.log("Old overtime (and payroll export, if there was one) restored. Delete the backup before applying again.");
}

async function main() {
  const m = PERIOD && /^(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(PERIOD);
  if (process.argv.includes("--period") && !m) return console.log("--period needs START:END, e.g. --period 2026-11-11:2026-11-24");
  if (APPLY && REVERT) return console.log("Use --apply or --revert, not both.");
  if ((APPLY || REVERT) && !m) return console.log("--apply and --revert work on one cutoff: add --period START:END.");
  const [, start, end] = m || [];
  const backupFile = m && path.join(__dirname, `backup-padpro-bb171-training-ot-${start}_${end}.json`);
  if (REVERT) return revert(start, end, backupFile);

  const company = await prisma.company.findUnique({
    where: { id: COMPANY_ID },
    select: { name: true, timeZone: true, otBasis: true, cutoffOtThresholdHours: true },
  });
  if (!company) return console.log(`Company ${COMPANY_ID} not found.`);
  if (company.otBasis !== "cutoff") return console.log(`OT basis is "${company.otBasis}", not per cutoff. Nothing done.`);

  const depts = new Map((await prisma.department.findMany({ where: { companyId: COMPANY_ID }, select: { id: true, name: true } })).map((d) => [d.id, d.name]));
  const periods = (await prisma.cutoffPeriod.findMany({ where: { companyId: COMPANY_ID }, orderBy: { periodStart: "asc" } }))
    .filter((p) => !m || (isoDate(p.periodStart) === start && isoDate(p.periodEnd) === end));

  console.log(`${company.name}: OT over ${num(company.cutoffOtThresholdHours ?? 80)}h per cutoff, Training not counted. ${APPLY ? "APPLY" : "CHECK ONLY"}`);
  if (!periods.length) return console.log("No matching cutoff.");

  const targets = [];
  for (const period of periods) {
    const dept = period.departmentId ? depts.get(period.departmentId) || period.departmentId : "(company-wide)";
    if (!["processed", "locked"].includes(period.status)) {
      console.log(`\n${dept} | ${isoDate(period.periodStart)} → ${isoDate(period.periodEnd)}: ${period.status}, skipped. Sync on the cutoff page corrects it.`);
      continue;
    }
    const rows = await plan(prisma, period, company);
    if (m || rows.some((r) => r.result !== "OK")) print(period, dept, rows);
    targets.push({ period, rows });
  }
  const left = targets.flatMap((t) => t.rows).filter((r) => r.result !== "OK");
  console.log(`\nChecked ${targets.length} processed / locked cutoff(s): ${left.filter((r) => r.result === "FIX").length} employee(s) to fix, ${left.filter((r) => r.result === "REVIEW").length} to review.`);

  if (APPLY) return apply(targets, company, start, end, backupFile);
  console.log("Check only: nothing was changed.");
}

main()
  .catch((e) => {
    console.error(e.message || e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
