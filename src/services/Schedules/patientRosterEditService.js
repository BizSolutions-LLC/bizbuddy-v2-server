// src/services/Schedules/patientRosterEditService.js
//
// BB-173: edit the Patient Roster (drag and drop on the web).
//   listAvailable  who can take a slot on a day (the side panel)
//   saveChanges    add / move / remove assignments, all or nothing
//
// Agreed with the user 2026-12-15: anyone who can view the roster can edit it (admin,
// supervisor, superadmin, B. Buddy; whole company), Patients view only, past and punched
// shifts closed (rosterRules). A replacement is ADDED next to the person on leave.
//
// Someone with leave that day, pending included, can't be given a shift: calcDailyHours
// would count the new shift into their leave, and the cell would still need cover.
// Changes are one-offs: a moved assignment leaves its recurring schedule (scheduleId
// null), so editing the schedule later doesn't delete it.

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");
const { createNotification } = require("@services/notificationService");
const { PatientRosterError } = require("@services/Schedules/patientRosterService");
const { zoneOr, hhmm, ymdOf, windowOf, overlaps, loadPunches, isPast, isPunched, lockOf } = require("@services/Schedules/rosterRules");

const MAX_CHANGES = 100;
const WEEK_LIMIT_HOURS = 40;
const KNOWS_PATIENT_DAYS = 60;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const LEAVE_STATUSES = ["approved", "pending", "pending_secondary"];

const err = (status, message, code) => new PatientRosterError(status, message, code);
const bad = (message) => err(400, message, "INVALID_QUERY");
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const dbDate = (ymd) => new Date(`${ymd}T00:00:00.000Z`);
const dbTime = (t) => new Date(`1970-01-01T${t}:00.000Z`);
const shiftDay = (ymd, n) => moment.utc(ymd).add(n, "days").format("YYYY-MM-DD");
const validDay = (v) => typeof v === "string" && DAY_RE.test(v) && moment(v, "YYYY-MM-DD", true).isValid();
const nameOf = (u) => `${u.profile?.firstName || ""} ${u.profile?.lastName || ""}`.trim() || u.email || "Unknown";
const timesOf = (w) => `${w.start.format("h:mm A")} – ${w.end.format("h:mm A")}`;
const hoursOf = (w) => r2(w.end.diff(w.start, "minutes") / 60);

const SHIFT_SELECT = {
  id: true, companyId: true, shiftName: true, startTime: true, endTime: true, timeZone: true,
  patientId: true, patient: { select: { status: true } },
};
const ROW_SELECT = {
  id: true, userId: true, shiftId: true, assignedDate: true, customStartTime: true, customEndTime: true,
  shift: { select: SHIFT_SELECT },
};
const USER_SELECT = {
  id: true, email: true, departmentId: true,
  profile: { select: { firstName: true, lastName: true } },
  department: { select: { id: true, name: true } },
};

async function loadCompany(companyId) {
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { id: true, timeZone: true, patientBillingEnabled: true },
  });
  if (!company) throw err(404, "Company not found.");
  if (!company.patientBillingEnabled)
    throw err(403, "Patient billing is off for this company. Turn it on in Company Settings first.", "PATIENT_BILLING_OFF");
  return { id: company.id, tz: zoneOr(company.timeZone) };
}

/** A slot's own times (split assignment), or null. Both or neither. */
function customTimes({ startTime, endTime }) {
  if (!startTime && !endTime) return null;
  if (!TIME_RE.test(startTime || "") || !TIME_RE.test(endTime || "") || startTime === endTime)
    throw bad("startTime and endTime must both be HH:mm.");
  return { customStartTime: dbTime(startTime), customEndTime: dbTime(endTime) };
}

/** Assignments of these users between two days (not cancelled), each with its real window. */
async function loadRows(db, company, userIds, from, to) {
  const rows = await db.userShift.findMany({
    where: {
      userId: { in: userIds },
      assignedDate: { gte: dbDate(from), lte: dbDate(to) },
      status: { not: "cancelled" },
    },
    select: ROW_SELECT,
  });
  return rows.map((r) => withWindow(r, company));
}
function withWindow(r, company) {
  const row = { ...r, date: r.date || ymdOf(r.assignedDate) };
  row.win = windowOf(row, company.tz);
  return row;
}

/** Leave days: Map "userId|YYYY-MM-DD" → [{ status, name, excluded:Set }]. Days returned by a punch are skipped (BB-125). */
async function loadLeave(db, company, userIds, from, to) {
  const out = new Map();
  if (!userIds.length) return out;
  const leaves = await db.leave.findMany({
    where: {
      userId: { in: userIds },
      status: { in: LEAVE_STATUSES },
      startDate: { lte: moment.tz(to, company.tz).endOf("day").toDate() },
      endDate: { gte: moment.tz(from, company.tz).startOf("day").toDate() },
    },
    select: {
      userId: true, status: true, leaveType: true, policyId: true, startDate: true, endDate: true,
      excludedShiftIds: true, days: { select: { date: true, revertedAt: true } },
    },
  });
  const ids = [...new Set(leaves.map((l) => l.policyId || l.leaveType).filter(Boolean))];
  const policies = ids.length
    ? await db.leavePolicy.findMany({ where: { id: { in: ids } }, select: { id: true, leaveType: true } })
    : [];
  const policyName = new Map(policies.map((p) => [p.id, p.leaveType]));
  for (const l of leaves) {
    const first = moment(l.startDate).tz(company.tz).format("YYYY-MM-DD");
    const last = moment(l.endDate).tz(company.tz).format("YYYY-MM-DD");
    const excluded = new Set(Array.isArray(l.excludedShiftIds) ? l.excludedShiftIds : []);
    for (let d = first < from ? from : first; d <= last && d <= to; d = shiftDay(d, 1)) {
      const rows = l.days.filter((x) => ymdOf(x.date) === d);
      if (rows.length && rows.every((x) => x.revertedAt)) continue;
      const k = `${l.userId}|${d}`;
      if (!out.has(k)) out.set(k, []);
      out.get(k).push({
        status: l.status === "approved" ? "approved" : "pending",
        name: policyName.get(l.policyId || l.leaveType) || "Leave",
        excluded,
      });
    }
  }
  return out;
}
const leaveText = (l) => (l.status === "approved" ? `On ${l.name}` : `${l.name} pending approval`);

/** GET /api/usershifts/patient-roster/available?shiftId&date[&startTime&endTime] */
async function listAvailable(actor, query = {}) {
  const company = await loadCompany(actor.companyId);
  const { date } = query;
  if (!query.shiftId) throw bad("shiftId is required.");
  if (!validDay(date)) throw bad("date is required as YYYY-MM-DD.");
  const shift = await prisma.shift.findFirst({
    where: { id: String(query.shiftId), companyId: company.id, patientId: { not: null } },
    select: SHIFT_SELECT,
  });
  if (!shift) throw err(404, "This patient shift wasn't found.", "NOT_FOUND");
  const win = windowOf({ date, shift, ...customTimes(query) }, company.tz);
  const hours = hoursOf(win);

  const users = await prisma.user.findMany({
    where: { ...HUMAN_ONLY, companyId: company.id, status: "active" },
    select: USER_SELECT,
  });
  const ids = users.map((u) => u.id);
  const weekStart = moment.utc(date).startOf("week").format("YYYY-MM-DD"); // Sunday, as the roster
  const weekEnd = shiftDay(weekStart, 6);

  const [rows, leave, known] = await Promise.all([
    loadRows(prisma, company, ids, shiftDay(weekStart, -1), shiftDay(weekEnd, 1)),
    loadLeave(prisma, company, ids, date, date),
    prisma.userShift.findMany({
      where: {
        userId: { in: ids },
        status: { not: "cancelled" },
        assignedDate: { gte: dbDate(shiftDay(date, -KNOWS_PATIENT_DAYS)), lte: dbDate(date) },
        shift: { patientId: shift.patientId },
      },
      select: { userId: true },
      distinct: ["userId"],
    }),
  ]);
  const knows = new Set(known.map((k) => k.userId));
  const rowsBy = new Map(ids.map((id) => [id, []]));
  for (const r of rows) rowsBy.get(r.userId).push(r);

  const employees = users.map((u) => {
    const mine = rowsBy.get(u.id);
    const weekHours = r2(mine.filter((r) => r.date >= weekStart && r.date <= weekEnd).reduce((t, r) => t + hoursOf(r.win), 0));
    const weekHoursAfter = r2(weekHours + hours);
    const reasons = [];
    const clash = mine.filter((r) => overlaps(r.win, win));
    const onSlot = clash.some((r) => r.shiftId === shift.id && r.date === date);
    const off = (leave.get(`${u.id}|${date}`) || []).sort((a, b) => a.status.localeCompare(b.status))[0];
    if (off) reasons.push({ code: off.status === "approved" ? "ON_LEAVE" : "PENDING_LEAVE", text: leaveText(off) });
    if (onSlot) reasons.push({ code: "ALREADY_ON_SLOT", text: "Already on this shift" });
    else if (clash.length) reasons.push({ code: "SHIFT_OVERLAP", text: `Already on ${timesOf(clash[0].win)}` });
    const unavailable = reasons.length > 0;
    if (!unavailable && weekHoursAfter > WEEK_LIMIT_HOURS)
      reasons.push({ code: "OVER_40H", text: `${weekHoursAfter}h this week with this shift` });
    return {
      userId: u.id,
      name: nameOf(u),
      firstName: u.profile?.firstName || null,
      lastName: u.profile?.lastName || null,
      department: u.department || null,
      group: unavailable ? "unavailable" : reasons.length ? "check" : "free",
      reasons,
      weekHours,
      weekHoursAfter: unavailable ? weekHours : weekHoursAfter,
      knowsPatient: knows.has(u.id),
    };
  });
  const rank = { free: 0, check: 1, unavailable: 2 };
  employees.sort((a, b) =>
    rank[a.group] - rank[b.group] || Number(b.knowsPatient) - Number(a.knowsPatient) || a.weekHours - b.weekHours || a.name.localeCompare(b.name));

  return {
    slot: { shiftId: shift.id, date, timeLabel: timesOf(win), hours, locked: isPast(date, win, company.tz) },
    employees,
  };
}

function parseChanges(body) {
  const list = body?.changes;
  if (!Array.isArray(list) || !list.length) throw bad("changes is required.");
  if (list.length > MAX_CHANGES) throw bad(`At most ${MAX_CHANGES} changes can be saved at once.`);
  const seen = new Set();
  return list.map((c, i) => {
    const ref = String(c?.ref ?? i);
    const action = c?.action;
    if (!["add", "move", "remove"].includes(action)) throw bad(`Change ${ref}: action must be add, move or remove.`);
    const out = { ref, action };
    if (action === "add") {
      if (!c.userId) throw bad(`Change ${ref}: userId is required.`);
      out.userId = String(c.userId);
    } else {
      if (!c.userShiftId) throw bad(`Change ${ref}: userShiftId is required.`);
      out.userShiftId = String(c.userShiftId);
      if (seen.has(out.userShiftId)) throw bad(`Change ${ref}: the same assignment is changed twice.`);
      seen.add(out.userShiftId);
    }
    if (action !== "remove") {
      if (!c.shiftId) throw bad(`Change ${ref}: shiftId is required.`);
      if (!validDay(c.date)) throw bad(`Change ${ref}: date is required as YYYY-MM-DD.`);
      Object.assign(out, { shiftId: String(c.shiftId), date: c.date, custom: customTimes(c) });
    }
    return out;
  });
}

/** POST /api/usershifts/patient-roster/changes: every change, or none. */
async function saveChanges(actor, body) {
  const company = await loadCompany(actor.companyId);
  const changes = parseChanges(body);

  const result = await prisma.$transaction(async (tx) => {
    // One roster save at a time per company: two people can't fill the same gap blindly.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`patient-roster:${company.id}`}))`;

    const errors = [];
    const refuse = (c, code, message) => {
      c.refused = true;
      errors.push({ ref: c.ref, code, message });
    };

    const [oldRows, shifts] = await Promise.all([
      tx.userShift.findMany({
        where: {
          id: { in: changes.map((c) => c.userShiftId).filter(Boolean) },
          status: { not: "cancelled" },
          shift: { companyId: company.id, patientId: { not: null } },
          user: { ...HUMAN_ONLY, companyId: company.id },
        },
        select: ROW_SELECT,
      }),
      tx.shift.findMany({
        where: { id: { in: changes.map((c) => c.shiftId).filter(Boolean) }, companyId: company.id, patientId: { not: null } },
        select: SHIFT_SELECT,
      }),
    ]);
    const oldById = new Map(oldRows.map((r) => [r.id, withWindow(r, company)]));
    const shiftById = new Map(shifts.map((s) => [s.id, s]));

    for (const c of changes) {
      if (c.action !== "add") {
        c.old = oldById.get(c.userShiftId);
        if (!c.old) { refuse(c, "NOT_FOUND", "This assignment was changed or removed by someone else."); continue; }
        c.userId = c.old.userId;
      }
      if (c.action === "remove") continue;
      const shift = shiftById.get(c.shiftId);
      if (!shift) { refuse(c, "NOT_FOUND", "This patient shift no longer exists."); continue; }
      c.next = withWindow({ userId: c.userId, shiftId: shift.id, shift, date: c.date, ...c.custom }, company);
      // Dropped back where it was
      if (c.old && c.old.shiftId === c.shiftId && c.old.date === c.date
        && c.old.win.start.isSame(c.next.win.start) && c.old.win.end.isSame(c.next.win.end)) c.same = true;
    }

    const live = changes.filter((c) => !c.refused && !c.same);
    const userIds = [...new Set(live.map((c) => c.userId))];
    const days = live.flatMap((c) => [c.old?.date, c.next?.date]).filter(Boolean).sort();
    if (days.length) {
      const from = days[0];
      const to = days[days.length - 1];
      const users = new Map((await tx.user.findMany({
        where: { ...HUMAN_ONLY, id: { in: userIds }, companyId: company.id },
        select: { ...USER_SELECT, status: true },
      })).map((u) => [u.id, u]));
      const rows = await loadRows(tx, company, userIds, shiftDay(from, -1), shiftDay(to, 1));
      const leave = await loadLeave(tx, company, userIds, from, to);
      const punches = await loadPunches(tx, userIds, company.tz);

      for (const c of live) {
        const who = users.get(c.userId);
        if (!who || (c.next && who.status !== "active")) { refuse(c, "NOT_FOUND", "This employee is no longer active."); continue; }
        const name = nameOf(who);
        if (c.old) {
          const onLeave = (leave.get(`${c.userId}|${c.old.date}`) || []).some((l) => !l.excluded.has(c.old.id));
          const lock = lockOf({ date: c.old.date, win: c.old.win, punches: punches.get(c.userId), onLeave, companyTz: company.tz });
          if (lock === "PAST") { refuse(c, "PAST_DATE", "This shift is already over."); continue; }
          if (lock === "PUNCHED") { refuse(c, "HAS_PUNCH", `${name} already clocked in for this shift.`); continue; }
          if (lock === "ON_LEAVE") { refuse(c, "ON_LEAVE_LOCKED", `${name} is on leave for this shift. Add a replacement instead.`); continue; }
        }
        if (!c.next) continue;
        if (isPast(c.next.date, c.next.win, company.tz)) { refuse(c, "PAST_DATE", "This day or shift is already over."); continue; }
        if (c.next.shift.patient?.status !== "active") { refuse(c, "PATIENT_INACTIVE", "This patient is inactive."); continue; }
        const off = (leave.get(`${c.userId}|${c.next.date}`) || [])[0];
        if (off) { refuse(c, off.status === "approved" ? "ON_LEAVE" : "PENDING_LEAVE", `${name}: ${leaveText(off)} that day.`); continue; }
      }

      // Overlaps are checked on the roster as it will be after ALL changes, so two people can swap.
      const gone = new Set(live.filter((c) => c.old).map((c) => c.old.id));
      const after = [...rows.filter((r) => !gone.has(r.id)), ...live.filter((c) => c.next).map((c) => c.next)];
      for (const c of live.filter((x) => x.next && !x.refused)) {
        const clash = after.find((r) => r !== c.next && r.userId === c.userId && overlaps(r.win, c.next.win));
        if (!clash) continue;
        const slot = clash.shiftId === c.next.shiftId && clash.date === c.next.date;
        refuse(c, slot ? "ALREADY_ON_SLOT" : "SHIFT_OVERLAP",
          `${nameOf(users.get(c.userId))} is already on ${slot ? "this shift" : `${timesOf(clash.win)} that day`}.`);
      }
    }
    if (errors.length) {
      const e = err(409, "Nothing was saved. Fix the marked changes and save again.", "ROSTER_CHANGES_REFUSED");
      e.errors = errors;
      throw e;
    }

    for (const c of live) {
      const custom = { customStartTime: c.custom?.customStartTime || null, customEndTime: c.custom?.customEndTime || null, isSplitShift: Boolean(c.custom) };
      if (c.action === "add") {
        await tx.userShift.create({
          data: { userId: c.userId, shiftId: c.shiftId, assignedDate: dbDate(c.date), ...custom, createdFrom: "manual", status: "scheduled" },
        });
        continue;
      }
      // Only if it's still as checked (schedules and the calendar write here too)
      const where = { id: c.old.id, userId: c.old.userId, shiftId: c.old.shiftId, assignedDate: c.old.assignedDate };
      const { count } = c.action === "remove"
        ? await tx.userShift.deleteMany({ where })
        : await tx.userShift.updateMany({
            where,
            data: { shiftId: c.shiftId, assignedDate: dbDate(c.date), ...custom, createdFrom: "manual", scheduleId: null },
          });
      if (count !== 1) {
        const e = err(409, "Nothing was saved. Fix the marked changes and save again.", "ROSTER_CHANGES_REFUSED");
        e.errors = [{ ref: c.ref, code: "NOT_FOUND", message: "This assignment was changed or removed by someone else." }];
        throw e;
      }
    }
    return live;
  }, { maxWait: 10000, timeout: 30000 });

  notify(company, result, actor);
  const count = (a) => result.filter((c) => c.action === a).length;
  return { added: count("add"), moved: count("move"), removed: count("remove"), notified: new Set(result.map((c) => c.userId)).size };
}

/** One notification per employee per save. Times only: no patient name or number on a lock screen. */
function notify(company, changes, actor) {
  const label = (r) => `${r.win.start.format("ddd, MMM D")}, ${timesOf(r.win)}`;
  const byUser = new Map();
  for (const c of changes) {
    if (!byUser.has(c.userId)) byUser.set(c.userId, []);
    byUser.get(c.userId).push(
      c.action === "add" ? `Added: ${label(c.next)}` : c.action === "remove" ? `Removed: ${label(c.old)}` : `Moved: ${label(c.old)} → ${label(c.next)}`
    );
  }
  for (const [userId, lines] of byUser) {
    const more = lines.length > 3 ? ` and ${lines.length - 3} more` : "";
    Promise.resolve(createNotification({
      userId,
      companyId: company.id,
      notificationCode: "SCHEDULE_UPDATED",
      title: "Schedule Updated",
      message: `${lines.slice(0, 3).join(". ")}${more}.`,
      payload: { source: "patient-roster", changes: lines.length, changedBy: actor.id },
    })).catch((e) => console.error("[BB-173] notification failed:", e.message));
  }
}

module.exports = { listAvailable, saveChanges };
