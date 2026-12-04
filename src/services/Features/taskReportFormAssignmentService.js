// src/services/Features/taskReportFormAssignmentService.js
//
// BB-129 phase 2: which custom form goes to whom, and which form a punch gets.
//
// Rules (agreed 2026-11-18):
//   - Scopes: all | department | employee | patient (BB-155) | shift. One form per
//     target; assigning again replaces the form. Admin / superadmin only.
//     BB-155: several targets of one scope at once (targetIds), and conflict flags.
//   - A punch gets the most specific form: shift → patient → employee → department → all.
//     Patient = the patient on the punch's shift template (BB-154); patient
//     assignments are skipped while Company.patientBillingEnabled is off.
//     No match → no questionnaire.
//   - Archived forms are skipped (the punch falls back to the next scope). Their
//     assignments are kept, so restoring the form brings them back.
//   - The punch's shift is the one its clock-in/out overlaps most
//     (matchShiftToWindow, same as cutoffs). Shift dates are read as UTC
//     calendar dates (@db.Date), like timeLogComputeService does. (Until the
//     BB-129 fix of 2026-11-20, resolveShiftForTimeLog used a company-zone day
//     range and picked the next day's shift for zones west of UTC.)

const moment = require("moment-timezone");
const { prisma } = require("@config/connection");
const { HUMAN_ONLY } = require("@utils/systemAgent");
const { matchShiftToWindow } = require("@services/timeLogComputeUtils");

const SCOPES = ["shift", "patient", "employee", "department", "all"]; // most specific first (BB-155: patient)
const ALL_TARGET = "*";

class TaskReportFormAssignmentError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const personName = (u) => {
  if (!u) return null;
  const name = `${u.profile?.firstName || ""} ${u.profile?.lastName || ""}`.trim();
  return name || u.email || null;
};
const shiftTime = (t) => moment.utc(t).format("h:mm A"); // @db.Time holds wall-clock time as UTC
const shiftLabel = (s) => (s ? `${s.shiftName} (${shiftTime(s.startTime)} – ${shiftTime(s.endTime)})` : null);

// ── Admin: manage assignments ─────────────────────────────────────────────────

const patientName = (p) => (p ? `${p.patientNumber} – ${p.label}` : null);
const shiftLabelWithPatient = (s) =>
  s ? `${shiftLabel(s)}${s.patient ? ` · ${s.patient.patientNumber}` : ""}` : null;

async function billingOn(companyId) {
  const c = await prisma.company.findUnique({ where: { id: companyId }, select: { patientBillingEnabled: true } });
  return Boolean(c?.patientBillingEnabled);
}

/** Scopes the dialog may offer: "patient" only while Patient billing is on (BB-155). */
async function scopesFor(companyId) {
  return (await billingOn(companyId)) ? SCOPES : SCOPES.filter((s) => s !== "patient");
}

/** id → display name for each scope's targets. */
async function targetNames(companyId, rows) {
  const idsOf = (scope) => [...new Set(rows.filter((r) => r.scope === scope).map((r) => r.targetId))];
  const [departments, users, shifts, patients] = await Promise.all([
    prisma.department.findMany({ where: { id: { in: idsOf("department") } }, select: { id: true, name: true } }),
    prisma.user.findMany({
      where: { id: { in: idsOf("employee") } },
      select: { id: true, email: true, employeeId: true, profile: { select: { firstName: true, lastName: true } } },
    }),
    prisma.shift.findMany({
      where: { id: { in: idsOf("shift") } },
      select: { id: true, shiftName: true, startTime: true, endTime: true, patient: { select: { patientNumber: true } } },
    }),
    prisma.patient.findMany({
      where: { id: { in: idsOf("patient") }, companyId },
      select: { id: true, patientNumber: true, label: true },
    }),
  ]);
  return {
    department: new Map(departments.map((d) => [d.id, d.name])),
    employee: new Map(users.map((u) => [u.id, personName(u)])),
    shift: new Map(shifts.map((s) => [s.id, shiftLabelWithPatient(s)])),
    patient: new Map(patients.map((p) => [p.id, patientName(p)])),
  };
}

const CONFLICT_DAYS = 30;

/**
 * BB-155: overlapping assignments that give DIFFERENT forms to the same punches.
 * "Everyone" never counts (it is the default fallback). Patient assignments only
 * count while Patient billing is on. Employee / department overlaps with a shift
 * or patient come from the schedule (UserShifts in the next 30 days); recurring
 * schedules are not looked at. Returns Map assignmentId → conflicts[].
 */
async function findConflicts(companyId, rows, names, billing) {
  const live = rows.filter((r) => r.form.status !== "archived" && r.scope !== "all" && (billing || r.scope !== "patient"));
  const out = new Map(live.map((r) => [r.id, []]));
  if (live.length < 2) return out;

  const by = { shift: new Map(), patient: new Map(), employee: new Map(), department: new Map() };
  for (const r of live) by[r.scope].set(r.targetId, r);

  const label = (r) => `${SCOPE_LABEL[r.scope]} "${names[r.scope]?.get(r.targetId) ?? "?"}"`;
  const add = (a, b, winner, where, extra = {}) => {
    if (a.formId === b.formId) return; // same form: nothing to resolve
    const push = (self, other) =>
      out.get(self.id).push({
        withAssignmentId: other.id,
        scope: other.scope,
        target: { id: other.targetId, name: names[other.scope]?.get(other.targetId) ?? null },
        form: { id: other.form.id, name: other.form.name },
        wins: winner === self ? "this" : "other",
        message: `${label(other)} has "${other.form.name}". ${where}, "${winner.form.name}" (${label(winner)}) is used.`,
        ...extra,
      });
    push(a, b);
    push(b, a);
  };

  // 1. shift ↔ its patient (template link, no schedule needed)
  if (by.shift.size && by.patient.size) {
    const shifts = await prisma.shift.findMany({
      where: { companyId, id: { in: [...by.shift.keys()] }, patientId: { not: null } },
      select: { id: true, patientId: true },
    });
    for (const s of shifts) {
      const pa = by.patient.get(s.patientId);
      if (pa) add(by.shift.get(s.id), pa, by.shift.get(s.id), "On that shift");
    }
  }

  // 2. employee ↔ their department
  if (by.employee.size && by.department.size) {
    const users = await prisma.user.findMany({
      where: { companyId, ...HUMAN_ONLY, id: { in: [...by.employee.keys()] }, departmentId: { in: [...by.department.keys()] } },
      select: { id: true, departmentId: true },
    });
    for (const u of users) add(by.employee.get(u.id), by.department.get(u.departmentId), by.employee.get(u.id), "For that employee");
  }

  // 3. employee / department ↔ shift / patient, from the upcoming schedule
  if ((by.employee.size || by.department.size) && (by.shift.size || by.patient.size)) {
    const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const until = new Date(today.getTime() + CONFLICT_DAYS * 86400000);
    const scheduled = await prisma.userShift.findMany({
      where: {
        assignedDate: { gte: today, lte: until },
        status: { not: "cancelled" },
        shift: { companyId },
        user: {
          companyId, ...HUMAN_ONLY,
          OR: [{ id: { in: [...by.employee.keys()] } }, { departmentId: { in: [...by.department.keys()] } }],
        },
      },
      select: { userId: true, user: { select: { departmentId: true } }, shift: { select: { id: true, patientId: true } } },
    });
    // pair key → { a, b, winner, where, count }
    const pairs = new Map();
    const note = (lower, higher, where) => {
      if (!lower || !higher || lower.formId === higher.formId) return;
      const key = `${lower.id}|${higher.id}`;
      const p = pairs.get(key) || { lower, higher, where, count: 0 };
      p.count += 1;
      pairs.set(key, p);
    };
    for (const us of scheduled) {
      // what the punch would get from the shift side (shift beats patient)
      const shiftSide = by.shift.get(us.shift.id) || (us.shift.patientId ? by.patient.get(us.shift.patientId) : null);
      if (!shiftSide) continue;
      const emp = by.employee.get(us.userId);
      const dep = us.user?.departmentId ? by.department.get(us.user.departmentId) : null;
      // the employee's own form would win over the department, so only one of them meets the shift side
      note(emp || dep, shiftSide, "On those shifts");
    }
    for (const p of pairs.values())
      add(p.lower, p.higher, p.higher, `On ${p.count} scheduled shift${p.count === 1 ? "" : "s"} in the next ${CONFLICT_DAYS} days`, { upcomingShifts: p.count });
  }
  return out;
}

const SCOPE_LABEL = { shift: "Shift", patient: "Patient", employee: "Employee", department: "Department", all: "Everyone" };

/** GET /assignments — every assignment in the company with target + form names + conflicts. */
async function list(actor, { onlyIds = null } = {}) {
  const [rows, billing] = await Promise.all([
    prisma.taskReportFormAssignment.findMany({
      where: { companyId: actor.companyId },
      include: { form: { select: { id: true, name: true, status: true } } },
      orderBy: { createdAt: "asc" },
    }),
    billingOn(actor.companyId),
  ]);
  const names = await targetNames(actor.companyId, rows);
  const conflicts = await findConflicts(actor.companyId, rows, names, billing);

  return rows
    .filter((r) => !onlyIds || onlyIds.includes(r.id))
    .map((r) => ({
      id: r.id,
      scope: r.scope,
      target:
        r.scope === "all"
          ? null
          : { id: r.targetId, name: names[r.scope]?.get(r.targetId) ?? null, missing: !names[r.scope]?.has(r.targetId) },
      form: { id: r.form.id, name: r.form.name, status: r.form.status },
      formArchived: r.form.status === "archived",
      // BB-155: patient assignments are kept but skipped while Patient billing is off
      inactive: r.scope === "patient" && !billing,
      conflicts: conflicts.get(r.id) || [],
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }))
    .sort((a, b) => SCOPES.indexOf(b.scope) - SCOPES.indexOf(a.scope)); // all → department → employee → patient → shift
}

/** Every id must exist in the company (patients: active, and billing on). */
async function assertTargets(companyId, scope, ids) {
  let found = [];
  if (scope === "department") {
    found = await prisma.department.findMany({ where: { id: { in: ids }, companyId }, select: { id: true } });
  } else if (scope === "employee") {
    found = await prisma.user.findMany({ where: { id: { in: ids }, companyId, ...HUMAN_ONLY }, select: { id: true } });
  } else if (scope === "shift") {
    found = await prisma.shift.findMany({ where: { id: { in: ids }, companyId }, select: { id: true } });
  } else if (scope === "patient") {
    if (!(await billingOn(companyId)))
      throw new TaskReportFormAssignmentError(403, "Patient billing is off. Turn it on in Company Settings to assign forms to patients.", "PATIENT_BILLING_OFF");
    const patients = await prisma.patient.findMany({
      where: { id: { in: ids }, companyId },
      select: { id: true, status: true, patientNumber: true, label: true },
    });
    const inactive = patients.filter((p) => p.status !== "active");
    if (inactive.length)
      throw new TaskReportFormAssignmentError(400, `Inactive patient(s): ${inactive.map(patientName).join(", ")}. Set them active first.`, "PATIENT_INACTIVE");
    found = patients;
  }
  const have = new Set(found.map((x) => x.id));
  const missing = ids.filter((id) => !have.has(id));
  if (missing.length)
    throw new TaskReportFormAssignmentError(404, `${missing.length} selected ${scope}${missing.length === 1 ? " was" : "s were"} not found in your company.`, "TARGET_NOT_FOUND");
}

const MAX_TARGETS = 200;

/**
 * PUT /assignments
 *   { scope, formId, targetId }    — one target (original call; response unchanged + conflicts)
 *   { scope, formId, targetIds[] } — BB-155 multi-select: all saved together or none.
 *     Response { assignments[], created, replaced[{ target, previousForm }], conflicts }.
 */
async function set(actor, body = {}) {
  const { scope, formId } = body;
  if (!SCOPES.includes(scope))
    throw new TaskReportFormAssignmentError(400, `scope must be one of: ${SCOPES.join(", ")}.`, "INVALID_ASSIGNMENT");

  const multi = Array.isArray(body.targetIds);
  let targetIds = [ALL_TARGET];
  if (scope !== "all") {
    const raw = multi ? body.targetIds : [body.targetId];
    targetIds = [...new Set(raw.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim()))];
    if (targetIds.length === 0)
      throw new TaskReportFormAssignmentError(400, `Pick at least one ${scope} to assign the form to.`, "INVALID_ASSIGNMENT");
    if (targetIds.length > MAX_TARGETS)
      throw new TaskReportFormAssignmentError(400, `At most ${MAX_TARGETS} at once.`, "INVALID_ASSIGNMENT");
    await assertTargets(actor.companyId, scope, targetIds);
  }

  if (typeof formId !== "string" || !formId)
    throw new TaskReportFormAssignmentError(400, "Pick a form.", "INVALID_ASSIGNMENT");
  const form = await prisma.taskReportForm.findFirst({
    where: { id: formId, companyId: actor.companyId },
    select: { id: true, status: true },
  });
  if (!form) throw new TaskReportFormAssignmentError(404, "Form not found.", "FORM_NOT_FOUND");
  if (form.status === "archived")
    throw new TaskReportFormAssignmentError(409, "Restore this form before assigning it.", "FORM_ARCHIVED");

  const before = await prisma.taskReportFormAssignment.findMany({
    where: { companyId: actor.companyId, scope, targetId: { in: targetIds } },
    include: { form: { select: { id: true, name: true } } },
  });
  const rows = await prisma.$transaction(
    targetIds.map((targetId) =>
      prisma.taskReportFormAssignment.upsert({
        where: { companyId_scope_targetId: { companyId: actor.companyId, scope, targetId } },
        create: { companyId: actor.companyId, scope, targetId, formId, createdById: actor.id },
        update: { formId, createdById: actor.id },
      })
    )
  );
  const assignments = await list(actor, { onlyIds: rows.map((r) => r.id) });
  if (!multi) return assignments[0] || null; // original single-target shape (now with conflicts)

  const byTarget = new Map(assignments.map((a) => [a.target?.id ?? ALL_TARGET, a]));
  return {
    assignments,
    created: targetIds.length - before.length,
    replaced: before
      .filter((b) => b.formId !== formId)
      .map((b) => ({ target: byTarget.get(b.targetId)?.target ?? null, previousForm: b.form })),
    conflicts: assignments.reduce((n, a) => n + a.conflicts.length, 0),
  };
}

/** DELETE /assignments/:id */
async function remove(actor, id) {
  const row = await prisma.taskReportFormAssignment.findFirst({
    where: { id: String(id), companyId: actor.companyId },
    select: { id: true },
  });
  if (!row) throw new TaskReportFormAssignmentError(404, "Assignment not found.", "ASSIGNMENT_NOT_FOUND");
  await prisma.taskReportFormAssignment.delete({ where: { id: row.id } });
  return { id: row.id };
}

// ── Resolution: which form does a punch get ───────────────────────────────────

/** Active-form assignments of a company, indexed by scope → targetId → form. */
async function loadAssignmentIndex(companyId) {
  const [rows, billing] = await Promise.all([
    prisma.taskReportFormAssignment.findMany({
      where: { companyId, form: { status: "active" } },
      include: { form: { select: { id: true, name: true, description: true, questions: true } } },
    }),
    billingOn(companyId),
  ]);
  const index = { shift: new Map(), patient: new Map(), employee: new Map(), department: new Map(), all: null };
  for (const r of rows) {
    if (r.scope === "patient" && !billing) continue; // BB-155: kept but skipped while billing is off
    if (r.scope === "all") index.all = r.form;
    else index[r.scope]?.set(r.targetId, r.form);
  }
  index.empty = rows.length === 0;
  return index;
}

/**
 * Builds a function punch → matched Shift (or null) for one user's punches,
 * with two queries in total (daily shifts + recurring schedules).
 */
async function buildShiftMatcher(user, punches, tz) {
  const dayOf = (p) => moment(p.timeIn).tz(tz).format("YYYY-MM-DD");
  const days = [...new Set(punches.map(dayOf))].sort();
  if (days.length === 0) return () => null;
  const first = days[0];
  const last = days[days.length - 1];

  const [userShifts, schedules] = await Promise.all([
    prisma.userShift.findMany({
      where: {
        userId: user.id,
        assignedDate: { gte: new Date(`${first}T00:00:00.000Z`), lte: new Date(`${last}T23:59:59.999Z`) },
        status: { not: "cancelled" },
      },
      include: { shift: true },
      orderBy: { shift: { startTime: "asc" } },
    }),
    prisma.shiftSchedule.findMany({
      where: {
        companyId: user.companyId,
        isActive: true,
        startDate: { lte: new Date(`${last}T00:00:00.000Z`) },
        endDate: { gte: new Date(`${first}T00:00:00.000Z`) },
        OR: [
          { assignmentType: "individual", targetId: user.id },
          { assignmentType: "all" },
          ...(user.departmentId ? [{ assignmentType: "department", targetId: user.departmentId }] : []),
        ],
      },
      include: { shift: true },
    }),
  ]);

  const byDay = new Map();
  for (const us of userShifts) {
    const key = moment.utc(us.assignedDate).format("YYYY-MM-DD");
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(us);
  }
  const PRIORITY = { individual: 0, department: 1, all: 2 };
  schedules.sort((a, b) => (PRIORITY[a.assignmentType] ?? 99) - (PRIORITY[b.assignmentType] ?? 99));

  return (punch) => {
    const ymd = dayOf(punch);
    let candidates = byDay.get(ymd) || [];
    if (candidates.length === 0) {
      // Recurring schedule fallback, same rule as timeLogComputeService.
      const dayStart = new Date(`${ymd}T00:00:00.000Z`);
      const dow = moment(ymd).day();
      const s = schedules.find(
        (x) => x.startDate <= dayStart && x.endDate >= dayStart && Array.isArray(x.daysOfWeek) && x.daysOfWeek.includes(dow)
      );
      if (s?.shift) candidates = [{ id: s.id, shift: s.shift }];
    }
    if (candidates.length === 0) return null;
    const us = matchShiftToWindow(candidates, punch.timeIn, punch.timeOut || punch.timeIn, tz);
    return us?.shift || null;
  };
}

/**
 * Resolves the form for each punch of ONE user.
 * user: { id, companyId, departmentId }. punches: [{ id, timeIn, timeOut }].
 * Returns Map timeLogId → { form, assignedVia, shift: { id, name, patientId } | null } | null.
 */
async function resolveForPunches(user, punches, tz, index = null) {
  const idx = index || (await loadAssignmentIndex(user.companyId));
  const out = new Map();
  if (punches.length === 0) return out;
  if (idx.empty) {
    for (const p of punches) out.set(p.id, null); // nothing assigned — skip the shift lookups
    return out;
  }
  const matchShift = await buildShiftMatcher(user, punches, tz);

  for (const p of punches) {
    const shift = matchShift(p);
    const shiftInfo = shift ? { id: shift.id, name: shift.shiftName, patientId: shift.patientId ?? null } : null; // patientId: BB-158 name hint
    let hit = null;
    if (shift && idx.shift.has(shift.id)) hit = { form: idx.shift.get(shift.id), assignedVia: "shift" };
    else if (shift?.patientId && idx.patient.has(shift.patientId))
      hit = { form: idx.patient.get(shift.patientId), assignedVia: "patient" }; // BB-155
    else if (idx.employee.has(user.id)) hit = { form: idx.employee.get(user.id), assignedVia: "employee" };
    else if (user.departmentId && idx.department.has(user.departmentId))
      hit = { form: idx.department.get(user.departmentId), assignedVia: "department" };
    else if (idx.all) hit = { form: idx.all, assignedVia: "all" };
    out.set(p.id, hit ? { ...hit, shift: shiftInfo } : null);
  }
  return out;
}

module.exports = {
  TaskReportFormAssignmentError,
  SCOPES,
  scopesFor,
  list,
  set,
  remove,
  loadAssignmentIndex,
  resolveForPunches,
  buildShiftMatcher, // BB-154 Patient Hours report: punch → shift (→ patient)
};
