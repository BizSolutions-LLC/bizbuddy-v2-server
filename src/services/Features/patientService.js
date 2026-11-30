// src/services/Features/patientService.js
//
// BB-154 (patient billing), slice 1: the patient registry.
//
//   - Only when Company.patientBillingEnabled is on (403 PATIENT_BILLING_OFF otherwise).
//     Turning the setting off hides patients; nothing is deleted.
//   - Patient Number: unique per company (case-insensitive), 1–30 characters,
//     letters, digits, "-" and "_".
//   - Label: initials-style name only, e.g. "Carlo C." (1–60 characters). Patient
//     records are health information: never full names, birthdays or medical details.
//   - Inactive patients keep their history but can't be put on a shift.
//   - Delete only when no shift uses the patient; otherwise deactivate.
//
// Reads: admins, supervisors (they build shifts). Writes: admins / superadmins
// (B. Buddy included).

const { prisma } = require("@config/connection");

const NUMBER_RE = /^[A-Za-z0-9_-]{1,30}$/;
const MAX_LABEL = 60;
const STATUSES = ["active", "inactive"];

class PatientError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const err = (status, message, code) => new PatientError(status, message, code);

async function requireBillingOn(companyId) {
  const company = await prisma.company.findUnique({
    where: { id: companyId },
    select: { patientBillingEnabled: true },
  });
  if (!company?.patientBillingEnabled)
    throw err(403, "Patient billing is off for this company. Turn it on in Company Settings first.", "PATIENT_BILLING_OFF");
}

function cleanNumber(v) {
  const n = String(v ?? "").trim();
  if (!NUMBER_RE.test(n))
    throw err(400, "Patient Number must be 1–30 characters: letters, digits, - or _.", "INVALID_PATIENT");
  return n;
}

function cleanLabel(v) {
  const l = String(v ?? "").trim().replace(/\s+/g, " ");
  if (!l) throw err(400, "Patient name (label) is required, e.g. \"Carlo C.\".", "INVALID_PATIENT");
  if (l.length > MAX_LABEL) throw err(400, `Patient name can be at most ${MAX_LABEL} characters.`, "INVALID_PATIENT");
  return l;
}

async function assertNumberFree(companyId, patientNumber, exceptId = null) {
  const clash = await prisma.patient.findFirst({
    where: {
      companyId,
      patientNumber: { equals: patientNumber, mode: "insensitive" },
      ...(exceptId && { id: { not: exceptId } }),
    },
    select: { id: true, label: true },
  });
  if (clash) throw err(409, `Patient Number ${patientNumber} is already used (${clash.label}).`, "PATIENT_NUMBER_TAKEN");
}

const shape = (p) => ({
  id: p.id,
  patientNumber: p.patientNumber,
  label: p.label,
  displayName: `${p.patientNumber} – ${p.label}`,
  status: p.status,
  shiftCount: p._count?.shifts ?? undefined,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

/** GET /api/patients?status=active|inactive|all&q= */
async function list(actor, query = {}) {
  await requireBillingOn(actor.companyId);
  const status = String(query.status || "all");
  if (![...STATUSES, "all"].includes(status))
    throw err(400, "status must be active, inactive or all.", "INVALID_QUERY");
  const q = String(query.q || "").trim();
  const rows = await prisma.patient.findMany({
    where: {
      companyId: actor.companyId,
      ...(status !== "all" && { status }),
      ...(q && {
        OR: [
          { patientNumber: { contains: q, mode: "insensitive" } },
          { label: { contains: q, mode: "insensitive" } },
        ],
      }),
    },
    include: { _count: { select: { shifts: true } } },
    orderBy: [{ status: "asc" }, { patientNumber: "asc" }],
  });
  return rows.map(shape);
}

async function loadOwn(actor, id) {
  const p = await prisma.patient.findFirst({
    where: { id: String(id), companyId: actor.companyId },
    include: { _count: { select: { shifts: true } } },
  });
  if (!p) throw err(404, "Patient not found.", "PATIENT_NOT_FOUND");
  return p;
}

/** GET /api/patients/:id — with the shift templates billed to this patient. */
async function getOne(actor, id) {
  await requireBillingOn(actor.companyId);
  const p = await loadOwn(actor, id);
  const shifts = await prisma.shift.findMany({
    where: { companyId: actor.companyId, patientId: p.id },
    select: { id: true, shiftName: true, startTime: true, endTime: true, timeZone: true, crossesMidnight: true },
    orderBy: [{ startTime: "asc" }],
  });
  const hhmm = (t) => (t ? new Date(t).toISOString().slice(11, 16) : null);
  return {
    ...shape(p),
    shifts: shifts.map((s) => ({ ...s, startTime: hhmm(s.startTime), endTime: hhmm(s.endTime) })),
  };
}

/** POST /api/patients { patientNumber, label } */
async function create(actor, body = {}) {
  await requireBillingOn(actor.companyId);
  const patientNumber = cleanNumber(body.patientNumber);
  const label = cleanLabel(body.label);
  await assertNumberFree(actor.companyId, patientNumber);
  const p = await prisma.patient.create({
    data: { companyId: actor.companyId, patientNumber, label, createdById: actor.id, updatedById: actor.id },
    include: { _count: { select: { shifts: true } } },
  });
  return shape(p);
}

/** PATCH /api/patients/:id { patientNumber?, label?, status? } */
async function update(actor, id, body = {}) {
  await requireBillingOn(actor.companyId);
  const p = await loadOwn(actor, id);
  const data = { updatedById: actor.id };
  if (body.patientNumber !== undefined) {
    data.patientNumber = cleanNumber(body.patientNumber);
    if (data.patientNumber !== p.patientNumber) await assertNumberFree(actor.companyId, data.patientNumber, p.id);
  }
  if (body.label !== undefined) data.label = cleanLabel(body.label);
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw err(400, "status must be active or inactive.", "INVALID_PATIENT");
    data.status = body.status;
  }
  const saved = await prisma.patient.update({
    where: { id: p.id },
    data,
    include: { _count: { select: { shifts: true } } },
  });
  return shape(saved);
}

/** DELETE /api/patients/:id — only when no shift template uses it. */
async function remove(actor, id) {
  await requireBillingOn(actor.companyId);
  const p = await loadOwn(actor, id);
  if (p._count.shifts > 0)
    throw err(409, `${p.patientNumber} – ${p.label} is on ${p._count.shifts} shift template(s). Remove it from those shifts or set it inactive instead.`, "PATIENT_IN_USE");
  await prisma.patient.delete({ where: { id: p.id } });
  return { id: p.id };
}

/**
 * For shift create / update: the patientId to save.
 *   undefined → don't touch; null / "" → clear (always allowed);
 *   an id → billing must be on, patient in this company and active
 *           (an inactive patient may stay on a shift it was already on).
 */
async function resolveShiftPatient(companyId, patientId, currentPatientId = null) {
  if (patientId === undefined) return undefined;
  if (patientId === null || patientId === "") return null;
  await requireBillingOn(companyId);
  const p = await prisma.patient.findFirst({
    where: { id: String(patientId), companyId },
    select: { id: true, status: true, patientNumber: true, label: true },
  });
  if (!p) throw err(400, "That patient doesn't exist in this company.", "PATIENT_NOT_FOUND");
  if (p.status !== "active" && p.id !== currentPatientId)
    throw err(400, `${p.patientNumber} – ${p.label} is inactive. Set it active first.`, "PATIENT_INACTIVE");
  return p.id;
}

module.exports = { PatientError, list, getOne, create, update, remove, resolveShiftPatient };
