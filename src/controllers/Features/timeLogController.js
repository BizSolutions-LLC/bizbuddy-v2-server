// src/controllers/Features/timeLogController.js

const { prisma } = require("@config/connection");
const { Prisma } = require("@prisma/client");
const { getIO } = require("@config/socket");
const { computeTimeLogSummary } = require("@services/timeLogComputeService");
const { createLiveUser, removeLiveUser } = require("@services/liveUserService");
const { applyAutoBreaks } = require("@services/autoBreakService");
const { clockOutPrompt, prepareClockOutTaskReport, TaskReportFormResponseError } = require("@services/Features/taskReportFormResponseService"); // BB-129 phase 2
const { discard: discardSignatures } = require("@services/Features/taskReportSignatureService"); // BB-158
const { BNC_COMPANY_IDS } = require("@config/companyTypes");
const { matchShiftToWindow } = require("@services/timeLogComputeUtils");
const moment = require("moment-timezone");
const {
  resolvePunchType, punchTypeFromReason, allowedPunchType, companyDriverAideEnabled,
  isDriverSegmentPunchType, DRIVER_AIDE_OFF, DRIVER_AIDE_OFF_MESSAGE,
} = require("@utils/punchTypeUtils");
const { resolvePunchProof, withPunchProof } = require("@utils/punchDeviceProof"); // BB-134
const facePhotos = require("@services/Features/punchFacePhotoService"); // BB-141
const { punchDisplay } = require("@services/TimeLogs/punchDisplay"); // BB-126

// Multipart punches (BB-141 face photo) send object fields as JSON strings.
const readJson = (value) => {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
};

// BB-141: refused punch (web while face capture applies, missing/unreadable photo,
// upload failure) → its status + code; anything else is rethrown.
function sendFacePhotoError(res, e) {
  if (e instanceof facePhotos.FacePhotoError)
    return res.status(e.status).json({ message: e.message, ...(e.code && { code: e.code }) });
  throw e;
}

// BB-134: never lets the proof lookup fail a punch.
async function safePunchProof(req, userId) {
  try {
    return await resolvePunchProof(prisma, req, userId);
  } catch (err) {
    console.error("[BB-134] punch proof skipped:", err.message);
    return null;
  }
}

function calculateDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

async function recalcLateHours(userId, newTimeIn) {
  if (!newTimeIn) return null;
  return await calculateLateHoursForUser(userId, new Date(newTimeIn));
}

async function verifyLocationRestriction(userId, userLat, userLng) {
  const restrictions = await prisma.locationRestriction.findMany({
    where: { userId, restrictionStatus: true },
    include: { location: true },
  });

  if (!restrictions.length) return { allowed: true };

  if (userLat == null || userLng == null) {
    return {
      allowed: false,
      reason:
        "Location services disabled or location data missing. You must enable location to Time In/Out.",
    };
  }

  for (const r of restrictions) {
    const loc = r.location;
    if (!loc) continue;
    const distKm = calculateDistanceKm(
      Number(loc.latitude),
      Number(loc.longitude),
      Number(userLat),
      Number(userLng)
    );
    if (distKm * 1000 <= loc.radius) return { allowed: true };
  }

  return {
    allowed: false,
    reason: "You are not within any assigned location radius.",
  };
}

async function calculateLateHoursForUser(userId, punchInDate) {
  const dayStart = new Date(punchInDate);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setHours(23, 59, 59, 999);

  const userShift = await prisma.userShift.findFirst({
    where: { userId, assignedDate: { gte: dayStart, lte: dayEnd } },
    include: { shift: true },
  });
  if (!userShift?.shift?.startTime) return null;

  const shiftRef = new Date(userShift.shift.startTime);
  const shiftStart = new Date(punchInDate);
  shiftStart.setHours(shiftRef.getUTCHours(), shiftRef.getUTCMinutes(), 0, 0);

  if (punchInDate <= shiftStart) return 0;

  const minutesLate = (punchInDate - shiftStart) / 60000;
  return +(minutesLate / 60).toFixed(2);
}

// Valid punch types — mirrors the PunchType enum in the Prisma schema
const VALID_PUNCH_TYPES = [
  "REGULAR",
  "DRIVER_AIDE",
  "DRIVER_AIDE_AM",
  "DRIVER_AIDE_PM",
  "TRAINING",
];

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/timelogs/today-shift
// ─────────────────────────────────────────────────────────────────────────────
const getTodayShift = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;

    const now = new Date();
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart);
    dayEnd.setHours(23, 59, 59, 999);

    const userShift = await prisma.userShift.findFirst({
      where: {
        userId,
        assignedDate: { gte: dayStart, lte: dayEnd },
      },
      include: { shift: true },
    });

    if (!userShift) {
      return res.status(200).json({ data: null });
    }

    const parseShiftTime = (isoString) => {
      if (!isoString) return null;
      const d = new Date(isoString);
      return { hours: d.getUTCHours(), minutes: d.getUTCMinutes() };
    };

    const startParsed = parseShiftTime(userShift.shift?.startTime);
    const endParsed   = parseShiftTime(userShift.shift?.endTime);

    const toTodayMs = (parsed) => {
      if (!parsed) return null;
      const d = new Date(now);
      d.setHours(parsed.hours, parsed.minutes, 0, 0);
      return d.getTime();
    };

    return res.status(200).json({
      data: {
        userShiftId:      userShift.id,
        shiftId:          userShift.shiftId,
        shiftName:        userShift.shift?.shiftName   ?? null,
        assignedDate:     userShift.assignedDate,
        scheduledStartMs: toTodayMs(startParsed),
        scheduledEndMs:   toTodayMs(endParsed),
        crossesMidnight:  userShift.shift?.crossesMidnight ?? false,
      },
    });
  } catch (err) {
    console.error("getTodayShift error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/timelogs/time-in
// ─────────────────────────────────────────────────────────────────────────────
const timeIn = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;

    const activeLog = await prisma.timeLog.findFirst({
      where: { userId, status: true },
    });
    if (activeLog)
      return res.status(400).json({ message: "User already timed in." });

    // ✅ FIX: destructure `remarks` from request body
    let { localTimestamp, deviceInfo, location, punchType, reason, remarks } = req.body || {};
    deviceInfo = readJson(deviceInfo);
    location = readJson(location);
    remarks = readJson(remarks);

    const actualTimeIn = localTimestamp ? new Date(localTimestamp) : new Date();

    // BB-162: Driver/Aide types only while the company has them on; else REGULAR.
    const resolvedPunchType = allowedPunchType(
      resolvePunchType({ punchType, reason }),
      await companyDriverAideEnabled(req.user.companyId)
    );

    // ✅ Validate remarks — must be an array of objects with type + message
    // Sanitize to prevent storing arbitrary data
    const resolvedRemarks = Array.isArray(remarks)
      ? remarks
          .filter((r) => r && typeof r.type === "string" && typeof r.message === "string")
          .map((r) => ({
            type:      r.type.slice(0, 50),       // cap field lengths
            message:   r.message.slice(0, 500),
            timestamp: r.timestamp || new Date().toISOString(),
          }))
      : [];

    const locCheck = await verifyLocationRestriction(
      userId,
      location?.latitude,
      location?.longitude
    );
    if (!locCheck.allowed)
      return res.status(400).json({ message: locCheck.reason });

    // BB-141: face capture (web refused, photo required when the company asks).
    let photoIn = null;
    try {
      const face = await facePhotos.checkPunch(req, "in");
      if (face.required) {
        photoIn = await facePhotos.uploadPhoto({ req, kind: "in", capturedAt: actualTimeIn, location, deviceInfo });
      }
    } catch (faceErr) {
      return sendFacePhotoError(res, faceErr);
    }

    const lateHours = await calculateLateHoursForUser(userId, actualTimeIn);

    // BB-134: server-written device proof, only when the company has it on.
    const proofIn = await safePunchProof(req, userId);

    let newTimeLog;
    try {
      newTimeLog = await prisma.timeLog.create({
        data: {
          userId,
          timeIn:    actualTimeIn,
          lateHours,
          punchType: resolvedPunchType,
          // ✅ FIX: save remarks — stores [{type, message, timestamp}] or []
          remarks:   resolvedRemarks,
          deviceInfo: { start: withPunchProof(deviceInfo, proofIn), end: null },
          location:   { start: location   ?? null, end: null },
          coffeeBreaks: [],
          lunchBreak:   null,
          // BB-141: the punch and its photo row are written together
          ...(photoIn && { facePhotos: { create: photoIn.data } }),
        },
      });
    } catch (writeErr) {
      if (photoIn) facePhotos.discard(photoIn.key);
      throw writeErr;
    }

    let collectUntil = null;
    try {
      await createLiveUser(userId, newTimeLog.id, actualTimeIn);
      const live = await prisma.liveUser.findUnique({
        where: { userId },
        select: { closeAt: true },
      });
      collectUntil = live && live.closeAt ? live.closeAt.toISOString() : null;
    } catch (liveErr) {
      console.error("createLiveUser failed:", liveErr);
    }

    getIO()
      .to(userId)
      .emit("timeLogUpdated", { type: "timeIn", data: newTimeLog });

    return res.status(201).json({
      message: "Time in recorded successfully.",
      data: { ...newTimeLog, collectUntil, facePhotoId: photoIn?.data.id ?? null },
    });
  } catch (err) {
    console.error("Error in timeIn:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/timelogs/time-out
// ─────────────────────────────────────────────────────────────────────────────
const timeOut = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;

    const activeLog = await prisma.timeLog.findFirst({
      where: { userId, status: true },
    });
    if (!activeLog)
      return res.status(400).json({ message: "No active time log found." });

    let { localTimestamp, deviceInfo, location, punchType, reason, autoLunchApplied, autoLunchMinutes, answers } = req.body || {};
    deviceInfo = readJson(deviceInfo);
    location = readJson(location);
    if (typeof autoLunchApplied === "string") autoLunchApplied = autoLunchApplied === "true";
    if (typeof autoLunchMinutes === "string" && autoLunchMinutes !== "") autoLunchMinutes = Number(autoLunchMinutes);

    const actualTimeOut = localTimestamp ? new Date(localTimestamp) : new Date();

    const locCheck = await verifyLocationRestriction(
      userId,
      location?.latitude,
      location?.longitude
    );
    if (!locCheck.allowed)
      return res.status(400).json({ message: locCheck.reason });

    // BB-134: server-written device proof, only when the company has it on.
    const proofOut = await safePunchProof(req, userId);

    const updateData = {
      timeOut: actualTimeOut,
      status:  false,
      deviceInfo: {
        start: activeLog.deviceInfo?.start ?? null,
        end:   withPunchProof(deviceInfo, proofOut),
      },
      location: {
        start: activeLog.location?.start ?? null,
        end:   location ?? null,
      },
    };

    if (punchType && VALID_PUNCH_TYPES.includes(punchType)) {
      // BB-162: Driver/Aide types only while the company has them on; else REGULAR.
      updateData.punchType = isDriverSegmentPunchType(punchType)
        ? allowedPunchType(punchType, await companyDriverAideEnabled(req.user.companyId))
        : punchType;
    } else {
      const fromReason = punchTypeFromReason(reason);
      if (fromReason) updateData.punchType = fromReason;
    }

    if (autoLunchApplied === true && Number.isInteger(autoLunchMinutes) && autoLunchMinutes > 0) {
      updateData.autoLunchDeductionMinutes = autoLunchMinutes;
    }

    // BB-141: face capture check first (web refused, photo required when on).
    let face;
    try {
      face = await facePhotos.checkPunch(req, "out");
    } catch (faceErr) {
      return sendFacePhotoError(res, faceErr);
    }

    let prepared;
    try {
      prepared = await prepareClockOutTaskReport(req.user, activeLog, { answersRaw: answers });
    } catch (formErr) {
      if (formErr instanceof TaskReportFormResponseError) {
        return res.status(formErr.status).json({ message: formErr.message, ...(formErr.code && { code: formErr.code }) });
      }
      throw formErr;
    }

    // BB-141: upload only after every check passed; the row is written with the punch.
    let photoOut = null;
    if (face.required) {
      try {
        photoOut = await facePhotos.uploadPhoto({ req, kind: "out", capturedAt: actualTimeOut, location, deviceInfo });
      } catch (faceErr) {
        discardSignatures(prepared.signatureKeys); // BB-158
        return sendFacePhotoError(res, faceErr);
      }
      updateData.facePhotos = { create: photoOut.data };
    }

    let updatedTimeLog;
    let savedReport = false;
    try {
      if (prepared.apply) {
        const [log] = await prisma.$transaction([
          prisma.timeLog.update({ where: { id: activeLog.id }, data: updateData }),
          prisma.taskReportFormResponse.create({ data: prepared.response }),
        ]);
        updatedTimeLog = log;
        savedReport = true;
      } else {
        updatedTimeLog = await prisma.timeLog.update({
          where: { id: activeLog.id },
          data: updateData,
        });
      }
    } catch (writeErr) {
      if (photoOut) facePhotos.discard(photoOut.key);
      discardSignatures(prepared.signatureKeys); // BB-158
      if (writeErr?.code === "P2002") {
        return res.status(409).json({
          message: "This questionnaire was just saved elsewhere. Reload and try again.",
          code: "RESPONSE_CONFLICT",
        });
      }
      throw writeErr;
    }

    // Remove from LiveUser table (self clock-out — non-fatal)
    removeLiveUser(userId).catch(() => {});

    // ── Phase 2.5: Auto-break injection ──────────────────────────────────────
    // Injects lunch/coffee break records when company has auto-break configured
    // and the employee did not take them manually. Non-fatal.
    try {
      await applyAutoBreaks(updatedTimeLog.id, userId);
    } catch (autoBreakErr) {
      console.error(`[timeOut] applyAutoBreaks failed for ${updatedTimeLog.id}:`, autoBreakErr.message);
    }
    // ─────────────────────────────────────────────────────────────────────────

    // ── Phase 3: Eager compute of derived fields at clock-out ─────────────────
    // Runs synchronously before response is sent so the client immediately
    // receives accurate lateHours, undertimeHours, netWorkedHours, etc.
    // Failure is non-fatal — the clock-out itself is already persisted.
    try {
      const derived = await computeTimeLogSummary(updatedTimeLog.id);
      if (derived) {
        Object.assign(updatedTimeLog, derived);
      }
    } catch (computeErr) {
      console.error(`[timeOut] computeTimeLogSummary failed for ${updatedTimeLog.id}:`, computeErr.message);
    }
    // ─────────────────────────────────────────────────────────────────────────

    getIO()
      .to(userId)
      .emit("timeLogUpdated", { type: "timeOut", data: updatedTimeLog });

    // ── BB-129 phase 2: questionnaire prompt ─────────────────────────────────
    // { timeLogId, form: { id, name }, shiftName, closesAt } when this punch has a
    // custom form to answer, else null. Added field only — older apps ignore it.
    // Never fails the clock-out (clockOutPrompt catches its own errors).
    const taskReportForm = savedReport ? null : await clockOutPrompt(userId, updatedTimeLog);

    return res.status(200).json({
      message: "Time out recorded successfully.",
      data: { ...updatedTimeLog, facePhotoId: photoOut?.data.id ?? null },
      taskReportForm,
    });
  } catch (err) {
    console.error("Error in timeOut:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const VALID_PUNCH_TYPES_SET = new Set(["REGULAR", "DRIVER_AIDE_AM", "DRIVER_AIDE_PM", "DRIVER_AIDE", "TRAINING"]);

// ─────────────────────────────────────────────────────────────────────────────
// Shared TimeLogApproval helpers — used by both getUserTimeLogs and
// getCompanyTimeLogs so the two /api/timelogs* list endpoints stay in parity.
//
// BB-057: dedup TimeLogApproval rows by segmentType, preferring a decided row
// (approved/excluded) over a pending one. `syncApprovalRecords` has no guard
// against re-creating "pending" rows for a punch that's already been fully
// decided (no real DB unique constraint backs its `skipDuplicates`), so a stray
// pending duplicate can outrank the real decided row if we just took the most
// recently created row per segment — which is what the legacy `cutoffApproval`
// field still does on both endpoints, kept as-is for backward compatibility.
// ─────────────────────────────────────────────────────────────────────────────
function dedupApprovalsBySegment(approvals) {
  const bestBySegment = new Map();
  for (const a of approvals ?? []) {
    const key = a.segmentType ?? "__none__";
    const existing = bestBySegment.get(key);
    if (!existing || (existing.status === "pending" && a.status !== "pending")) {
      bestBySegment.set(key, a);
    }
  }
  return Array.from(bestBySegment.values()).map((a) => ({
    ...a,
    actualHours: a.actualHours != null ? parseFloat(a.actualHours) : null,
  }));
}

// Day-level rollup for the client's CutoffApprovalBadge. "approved" here means
// "cutoff decision is final" — i.e. every segment is terminal (approved and/or
// excluded) — not "payroll-approved". A day of excluded/approved/excluded is
// still "approved" in this field's sense: nothing is left outstanding. Only an
// actually-undecided segment keeps it at "pending". null when the punch has no
// TimeLogApproval rows yet (not synced into a cutoff period).
function computeDayCutoffStatus(dedupedApprovals) {
  return dedupedApprovals.length === 0
    ? null
    : dedupedApprovals.some((a) => a.status === "pending")
      ? "pending"
      : "approved";
}

// BB-058: raw TimeLog.timeIn/timeOut are never touched by approval (by design —
// ground truth stays intact), so an early-clockout day graced up to the scheduled
// window end (schedule-mode approval) has no way to surface that corrected time
// through timeIn/timeOut alone. Pick a single day-level approved clock time from
// whichever segment is chronologically first (In) / last (Out) among APPROVED
// segments only — excluded/pending segments never carry a meaningful clock time
// for this purpose. A day ending on `regular` (no PM segment worked) falls back
// to `regular`; a plain REGULAR punch (segmentType null) resolves via "__none__".
const IN_PRIORITY  = ["driver_am", "regular", "driver_pm", "__none__"];
const OUT_PRIORITY = ["driver_pm", "regular", "driver_am", "__none__"];
function pickApprovedClockTime(dedupedApprovals, priority, field) {
  const bySegment = new Map(dedupedApprovals.map((a) => [a.segmentType ?? "__none__", a]));
  for (const key of priority) {
    const a = bySegment.get(key);
    if (a && a.status === "approved" && a[field] != null) return a[field].toISOString();
  }
  return null;
}

const getUserTimeLogs = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;

    // ── Query params ──────────────────────────────────────────────────────────
    const page      = Math.max(1, parseInt(req.query.page)  || 1);
    const limit     = Math.min(10000, Math.max(1, parseInt(req.query.limit) || 10));
    const skip      = (page - 1) * limit;
    const punchType = VALID_PUNCH_TYPES_SET.has(req.query.punchType) ? req.query.punchType : null;

    // ── Timezone-aware date bounds ─────────────────────────────────────────────
    // from/to arrive as bare YYYY-MM-DD strings from the client.
    // Interpret them as start/end of day in the company's timezone so that
    // California (PDT = UTC-7) records — stored in UTC — are not excluded.
    const userRecord = await prisma.user.findUnique({
      where:  { id: userId },
      select: { company: { select: { timeZone: true } } },
    });
    const tz   = userRecord?.company?.timeZone || "UTC";
    const from = req.query.from ? moment.tz(req.query.from, "YYYY-MM-DD", tz).startOf("day").toDate() : null;
    const to   = req.query.to   ? moment.tz(req.query.to,   "YYYY-MM-DD", tz).endOf("day").toDate()   : null;

    // ── Prisma where clause ──────────────────────────────────────────────────
    const where = { userId };
    if (from || to) {
      where.timeIn = {};
      if (from) where.timeIn.gte = from;
      if (to)   where.timeIn.lte = to;
    }
    if (req.query.status === "active")    where.status = true;
    if (req.query.status === "completed") where.status = false;
    if (punchType) where.punchType = punchType;

    // ── Paginated data + total count (parallel) ───────────────────────────────
    const [logs, total] = await Promise.all([
      prisma.timeLog.findMany({
        where,
        orderBy: { timeIn: "desc" },
        skip,
        take: limit,
        include: {
          overtime: { orderBy: { createdAt: "desc" } },
          approvals: {
            select: {
              id:     true,
              status: true,
              segmentType: true,
              actualHours: true,
              approvedClockIn:  true,
              approvedClockOut: true,
              cutoffPeriod: {
                select: {
                  id:          true,
                  periodStart: true,
                  periodEnd:   true,
                  status:      true,
                },
              },
            },
            orderBy: { createdAt: "desc" },
          },
        },
      }),
      prisma.timeLog.count({ where }),
    ]);

    // ── Summary — active/completed counts + totalHours across full filtered set
    // totalHours uses raw SQL since Prisma can't SUM a computed interval.
    // Active/completed counts always reflect the full filter (date, punchType)
    // regardless of the status filter, so the cards show a breakdown of the range.
    const baseWhere = { userId };
    if (from || to) {
      baseWhere.timeIn = {};
      if (from) baseWhere.timeIn.gte = from;
      if (to)   baseWhere.timeIn.lte = to;
    }
    if (punchType) baseWhere.punchType = punchType;

    // Build raw SQL conditions for totalHours
    const hoursConditions = [
      Prisma.sql`"userId" = ${userId}`,
      Prisma.sql`"status" = false`,
      Prisma.sql`"timeOut" IS NOT NULL`,
    ];
    if (from)      hoursConditions.push(Prisma.sql`"timeIn" >= ${from}`);
    if (to)        hoursConditions.push(Prisma.sql`"timeIn" <= ${to}`);
    if (punchType) hoursConditions.push(Prisma.sql`"punchType"::text = ${punchType}`);

    const [activeCount, completedCount, [hoursRow]] = await Promise.all([
      prisma.timeLog.count({ where: { ...baseWhere, status: true } }),
      prisma.timeLog.count({ where: { ...baseWhere, status: false } }),
      prisma.$queryRaw`
        SELECT COALESCE(
          SUM(EXTRACT(EPOCH FROM ("timeOut" - "timeIn")) / 3600), 0
        )::float AS "totalHours"
        FROM "TimeLog"
        WHERE ${Prisma.join(hoursConditions, " AND ")}
      `,
    ]);

    // ── Batch UserShift lookup — one query covers all log dates in the page ──
    const shiftNameMap = {};
    if (logs.length) {
      const sorted = [...new Set(logs.map((l) => moment.tz(l.timeIn, tz).format("YYYY-MM-DD")))].sort();
      const rangeStart = moment.tz(sorted[0],                  "YYYY-MM-DD", tz).startOf("day").toDate();
      const rangeEnd   = moment.tz(sorted[sorted.length - 1],  "YYYY-MM-DD", tz).endOf("day").toDate();
      const userShifts = await prisma.userShift.findMany({
        where:  { userId, assignedDate: { gte: rangeStart, lte: rangeEnd } },
        select: { assignedDate: true, shift: { select: { shiftName: true } } },
      });
      userShifts.forEach((s) => {
        const key = s.assignedDate.toISOString().slice(0, 10);
        shiftNameMap[key] = s.shift?.shiftName ?? null;
      });
    }

    const liveUser = await prisma.liveUser.findUnique({
      where: { userId },
      select: { closeAt: true, timeLogId: true },
    });
    const collectUntil =
      liveUser && liveUser.closeAt ? liveUser.closeAt.toISOString() : null;

    // ── Shape response ────────────────────────────────────────────────────────
    const isBnC = BNC_COMPANY_IDS.has(req.user.companyId);
    const data = logs.map((l) => {
      const dedupedApprovals    = dedupApprovalsBySegment(l.approvals);
      const dayApprovedClockIn  = pickApprovedClockTime(dedupedApprovals, IN_PRIORITY,  "approvedClockIn");
      const dayApprovedClockOut = pickApprovedClockTime(dedupedApprovals, OUT_PRIORITY, "approvedClockOut");
      const dayCutoffStatus     = computeDayCutoffStatus(dedupedApprovals);

      return {
      ...l,
      timeIn:          l.timeIn  ? l.timeIn.toISOString()  : null,
      timeOut:         l.timeOut ? l.timeOut.toISOString() : null,
      netWorkedHours:        l.netWorkedHours        != null ? parseFloat(l.netWorkedHours)        : null,
      lateHours:             l.lateHours             != null ? parseFloat(l.lateHours)             : null,
      undertimeHours:        l.undertimeHours        != null ? parseFloat(l.undertimeHours)        : null,
      regularSegmentHours:   isBnC ? undefined : (l.regularSegmentHours   != null ? parseFloat(l.regularSegmentHours)   : null),
      driverAmSegmentHours:  isBnC ? undefined : (l.driverAmSegmentHours  != null ? parseFloat(l.driverAmSegmentHours)  : null),
      driverPmSegmentHours:  isBnC ? undefined : (l.driverPmSegmentHours  != null ? parseFloat(l.driverPmSegmentHours)  : null),
      grossHours:            l.grossHours            != null ? parseFloat(l.grossHours)            : null,
      scheduledHours:        l.scheduledHours        != null ? parseFloat(l.scheduledHours)        : null,
      cutoffApproval:  l.approvals?.[0]
        ? { ...l.approvals[0], actualHours: l.approvals[0].actualHours != null ? parseFloat(l.approvals[0].actualHours) : null }
        : null,
      // ✅ BB-057/BB-058 parity with getCompanyTimeLogs — see shared helpers above.
      segmentApprovals: dedupedApprovals,
      dayCutoffStatus,
      dayApprovedClockIn,
      dayApprovedClockOut,
      approvals:       undefined,
      overtime:        isBnC ? undefined : l.overtime,
      shiftName:       shiftNameMap[moment.tz(l.timeIn, tz).format("YYYY-MM-DD")] ?? null,
      collectUntil:    l.status === true && liveUser && liveUser.timeLogId === l.id ? collectUntil : null,
      };
    });

    return res.status(200).json({
      message:     "Time logs retrieved.",
      companyType: isBnC ? "BNC" : "DAYCARE",
      data,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
      summary: {
        total:      activeCount + completedCount,
        active:     activeCount,
        completed:  completedCount,
        totalHours: parseFloat((hoursRow.totalHours ?? 0).toFixed(2)),
      },
    });
  } catch (err) {
    console.error("Error fetching user logs:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const deleteTimeLog = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const { id } = req.params;
    const log = await prisma.timeLog.findUnique({ where: { id } });
    if (!log) return res.status(404).json({ message: "Time log not found." });
    if (log.userId !== req.user.id)
      return res.status(403).json({ message: "Not your time log." });
    await prisma.timeLog.delete({ where: { id } });
    getIO()
      .to(req.user.id)
      .emit("timeLogUpdated", { type: "delete", data: { id } });
    return res.status(200).json({ message: "Time log deleted." });
  } catch (err) {
    console.error("Error deleting log:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const coffeeBreakStart = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;
    const activeLog = await prisma.timeLog.findFirst({
      where: { userId, status: true },
    });
    if (!activeLog)
      return res.status(400).json({ message: "No active time log found." });
    let breaks = Array.isArray(activeLog.coffeeBreaks) ? activeLog.coffeeBreaks : [];
    if (breaks.find((b) => b.end === null))
      return res.status(400).json({ message: "A coffee break is already active." });
    if (breaks.length >= 2)
      return res.status(400).json({ message: "Maximum coffee breaks reached." });
    breaks.push({ start: new Date().toISOString(), end: null });
    const updated = await prisma.timeLog.update({
      where: { id: activeLog.id },
      data:  { coffeeBreaks: breaks },
    });
    getIO().to(userId).emit("timeLogUpdated", { type: "coffeeBreakStart", data: updated });
    return res.status(200).json({ message: "Coffee break started.", data: updated });
  } catch (err) {
    console.error("Coffee break start error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const coffeeBreakEnd = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;
    const activeLog = await prisma.timeLog.findFirst({
      where: { userId, status: true },
    });
    if (!activeLog)
      return res.status(400).json({ message: "No active time log found." });
    let breaks = Array.isArray(activeLog.coffeeBreaks) ? activeLog.coffeeBreaks : [];
    const i = breaks.findIndex((b) => b.end === null);
    if (i === -1)
      return res.status(400).json({ message: "No active coffee break to end." });
    breaks[i].end = new Date().toISOString();
    const updated = await prisma.timeLog.update({
      where: { id: activeLog.id },
      data:  { coffeeBreaks: breaks },
    });
    getIO().to(userId).emit("timeLogUpdated", { type: "coffeeBreakEnd", data: updated });
    return res.status(200).json({ message: "Coffee break ended.", data: updated });
  } catch (err) {
    console.error("Coffee break end error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const lunchBreakStart = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;
    const activeLog = await prisma.timeLog.findFirst({
      where: { userId, status: true },
    });
    if (!activeLog)
      return res.status(400).json({ message: "No active time log found." });
    if (activeLog.lunchBreak?.start && !activeLog.lunchBreak.end)
      return res.status(400).json({ message: "Lunch break already started." });
    const updated = await prisma.timeLog.update({
      where: { id: activeLog.id },
      data:  { lunchBreak: { start: new Date().toISOString(), end: null } },
    });
    getIO().to(userId).emit("timeLogUpdated", { type: "lunchBreakStart", data: updated });
    return res.status(200).json({ message: "Lunch break started.", data: updated });
  } catch (err) {
    console.error("Lunch break start error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const lunchBreakEnd = async (req, res) => {
  try {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const userId = req.user.id;
    const activeLog = await prisma.timeLog.findFirst({
      where: { userId, status: true },
    });
    if (!activeLog)
      return res.status(400).json({ message: "No active time log found." });
    if (!activeLog.lunchBreak?.start || activeLog.lunchBreak?.end)
      return res.status(400).json({ message: "No active lunch break to end." });
    const updated = await prisma.timeLog.update({
      where: { id: activeLog.id },
      data: {
        lunchBreak: { ...activeLog.lunchBreak, end: new Date().toISOString() },
      },
    });
    getIO().to(userId).emit("timeLogUpdated", { type: "lunchBreakEnd", data: updated });
    return res.status(200).json({ message: "Lunch break ended.", data: updated });
  } catch (err) {
    console.error("Lunch break end error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const getCompanyTimeLogs = async (req, res) => {
  try {
    const companyId   = req.user.companyId;
    const employeeId  = req.query.employeeId   || null;
    const departmentId= req.query.departmentId || null;
    const punchType   = VALID_PUNCH_TYPES_SET.has(req.query.punchType) ? req.query.punchType : null;
    const page        = parseInt(req.query.page)  > 0 ? parseInt(req.query.page)  : 1;
    const limit       = parseInt(req.query.limit) > 0 ? parseInt(req.query.limit) : 20;
    const skip        = (page - 1) * limit;

    // ── Timezone-aware date bounds ────────────────────────────────────────────
    // from/to arrive as bare YYYY-MM-DD strings.
    // Interpret as start/end of day in the company timezone so PDT records
    // stored in UTC are not cut off at UTC midnight.
    const company = await prisma.company.findUnique({
      where:  { id: companyId },
      select: { timeZone: true, dailyOtThresholdHours: true, otBasis: true, defaultShiftHours: true },
    });
    const tz   = company?.timeZone || "UTC";

    // ── BB-126: cutoff periods (same meaning as the report). A selected period that is
    // locked/processed shows its punches' reviewed (approved) values. Without from/to,
    // the range is the periods' span.
    const listParam = (v) => (v ? String(v).split(",").map((x) => x.trim()).filter(Boolean) : []);
    const cutoffPeriodIds = listParam(req.query.cutoffPeriodIds);
    let selectedPeriods = [];
    if (cutoffPeriodIds.length) {
      selectedPeriods = await prisma.cutoffPeriod.findMany({
        where:  { id: { in: cutoffPeriodIds }, OR: [{ companyId }, { creator: { companyId } }] },
        select: { id: true, periodStart: true, periodEnd: true, status: true },
      });
      if (selectedPeriods.length !== new Set(cutoffPeriodIds).size)
        return res.status(404).json({ message: "One or more cutoff periods weren't found." });
    }
    const lockedPeriodIds = new Set(selectedPeriods.filter((p) => ["locked", "processed"].includes(p.status)).map((p) => p.id));
    const ymd = (d) => new Date(d).toISOString().slice(0, 10);
    const fromYmd = req.query.from || (selectedPeriods.length ? selectedPeriods.map((p) => ymd(p.periodStart)).sort()[0] : null);
    const toYmd   = req.query.to   || (selectedPeriods.length ? selectedPeriods.map((p) => ymd(p.periodEnd)).sort().slice(-1)[0] : null);
    const from = fromYmd ? moment.tz(fromYmd, "YYYY-MM-DD", tz).startOf("day").toDate() : null;
    const to   = toYmd   ? moment.tz(toYmd,   "YYYY-MM-DD", tz).endOf("day").toDate()   : null;

    // BB-126: the client's own filters, now on the server so totals cover every page.
    const employeeIds = listParam(req.query.employeeIds);
    const search = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";

    // ── Prisma where clause ───────────────────────────────────────────────────
    const where = { user: { companyId } };
    if (employeeId)   where.userId    = employeeId;
    else if (employeeIds.length) where.userId = { in: employeeIds };
    if (departmentId) where.user      = { companyId, departmentId };
    if (search) {
      where.user = {
        ...where.user,
        OR: [
          { email: { contains: search, mode: "insensitive" } },
          { employeeId: { contains: search, mode: "insensitive" } },
          { profile: { firstName: { contains: search, mode: "insensitive" } } },
          { profile: { lastName: { contains: search, mode: "insensitive" } } },
        ],
      };
    }
    if (punchType)    where.punchType = punchType;
    if (req.query.status === "active")    where.status = true;
    if (req.query.status === "completed") where.status = false;
    if (from || to) {
      where.timeIn = {};
      if (from) where.timeIn.gte = from;
      if (to)   where.timeIn.lte = to;
    }

    // ── Build summary conditions once, shared by counts + hours ─────────────
    const summaryConditions = [Prisma.sql`u."companyId" = ${companyId}`];
    if (from)         summaryConditions.push(Prisma.sql`t."timeIn" >= ${from}`);
    if (to)           summaryConditions.push(Prisma.sql`t."timeIn" <= ${to}`);
    if (employeeId)   summaryConditions.push(Prisma.sql`t."userId" = ${employeeId}`);
    else if (employeeIds.length) summaryConditions.push(Prisma.sql`t."userId" IN (${Prisma.join(employeeIds)})`);
    if (departmentId) summaryConditions.push(Prisma.sql`u."departmentId" = ${departmentId}`);
    if (punchType)    summaryConditions.push(Prisma.sql`t."punchType"::text = ${punchType}`);

    // ── All independent queries in one round-trip ─────────────────────────────
    const [logs, total, [summaryRow]] = await Promise.all([
      prisma.timeLog.findMany({
        where,
        orderBy: { timeIn: "desc" },
        select: {
          id:                    true,
          timeIn:                true,
          timeOut:               true,
          status:                true,
          punchType:             true,
          lateHours:             true,
          undertimeHours:        true,
          netWorkedHours:        true,
          lunchDeductionMinutes: true,
          totalBreakMinutes:     true,
          regularSegmentHours:   true,
          driverAmSegmentHours:  true,
          driverPmSegmentHours:  true,
          rawOtMinutes:          true,
          grossHours:            true,
          scheduledHours:        true,
          coffeeBreaks:          true,
          lunchBreak:            true,
          deviceInfo:            true,
          location:              true,
          autoClockOut:          true,
          autoClockOutAt:        true,
          remarks:               true,
          user: {
            select: {
              id:         true,
              email:      true,
              employeeId: true,
              profile:          { select: { firstName: true, lastName: true } },
              department:       { select: { name: true } },
              presence:         { select: { presenceStatus: true } },
              employmentDetail: { select: { jobTitle: true } },
            },
          },
          approvals: {
            select: {
              id:     true,
              status: true,
              segmentType: true,
              actualHours: true,
              approvedClockIn:  true,
              approvedClockOut: true,
              segmentStart:     true, // BB-126: Driver/Aide payable hours
              segmentEnd:       true,
              cutoffPeriodId:   true,
              cutoffPeriod: {
                select: { id: true, periodStart: true, periodEnd: true, status: true },
              },
            },
            orderBy: { createdAt: "desc" },
          },
          overtime: {
            select: {
              id:               true,
              status:           true,
              requestedHours:   true,
              requesterReason:  true,
              approverComments: true,
              createdAt:        true,
              updatedAt:        true,
            },
            orderBy: { updatedAt: "desc" },
          },
        },
        skip,
        take: limit,
      }),
      prisma.timeLog.count({ where }),
      prisma.$queryRaw`
        SELECT
          COUNT(*) FILTER (WHERE t."status" = true)::int  AS "activeCount",
          COUNT(*) FILTER (WHERE t."status" = false)::int AS "completedCount",
          COALESCE(
            SUM(EXTRACT(EPOCH FROM (t."timeOut" - t."timeIn")) / 3600)
              FILTER (WHERE t."status" = false AND t."timeOut" IS NOT NULL),
            0
          )::float AS "totalHours"
        FROM "TimeLog" t
        INNER JOIN "User" u ON t."userId" = u.id
        WHERE ${Prisma.join(summaryConditions, " AND ")}
      `,
    ]);

    const activeCount   = Number(summaryRow.activeCount);
    const completedCount = Number(summaryRow.completedCount);
    const totalHours    = parseFloat(summaryRow.totalHours ?? 0);

    // ── shiftToday — use company timezone for day boundaries ──────────────────
    const isBnC = BNC_COMPANY_IDS.has(companyId);

    // ── BNC: fetch OT blocks for the queried date range ───────────────────────
    let otBlocks = [];
    if (isBnC) {
      const otBlockWhere = { cutoffPeriod: { companyId } };
      if (from || to) {
        otBlockWhere.date = {};
        if (from) otBlockWhere.date.gte = new Date(fromYmd); // BB-126: also when the range comes from cutoffPeriodIds
        if (to)   otBlockWhere.date.lte = new Date(toYmd);
      }
      if (employeeId)   otBlockWhere.userId = employeeId;
      if (departmentId) otBlockWhere.user   = { departmentId };

      const rawBlocks = await prisma.cutoffOtBlock.findMany({
        where:   otBlockWhere,
        orderBy: [{ date: "asc" }],
        select:  { id: true, userId: true, date: true, otHours: true, status: true, approvedAt: true, notes: true },
      });

      otBlocks = rawBlocks.map((b) => ({
        id:         b.id,
        userId:     b.userId,
        date:       b.date.toISOString().slice(0, 10),
        otHours:    parseFloat(b.otHours),
        status:     b.status,
        approvedAt: b.approvedAt ? b.approvedAt.toISOString() : null,
        notes:      b.notes ?? null,
      }));
    }
    const rows = logs.map((l) => {
      const dedupedApprovals    = dedupApprovalsBySegment(l.approvals);
      const dayApprovedClockIn  = pickApprovedClockTime(dedupedApprovals, IN_PRIORITY,  "approvedClockIn");
      const dayApprovedClockOut = pickApprovedClockTime(dedupedApprovals, OUT_PRIORITY, "approvedClockOut");
      const dayCutoffStatus     = computeDayCutoffStatus(dedupedApprovals);

      return {
      id:                   l.id,
      userId:               l.user.id,
      employeeName:         `${l.user.profile?.firstName || ""} ${l.user.profile?.lastName || ""}`.trim(),
      employeeRole:         l.user.employmentDetail?.jobTitle || null,
      employeeCode:         l.user.employeeId || null,
      email:                l.user.email,
      department:           l.user.department?.name || "—",
      timeIn:               l.timeIn  ? l.timeIn.toISOString()  : null,
      timeOut:              l.timeOut ? l.timeOut.toISOString() : null,
      status:               l.status ? "active" : "completed",
      punchType:            l.punchType ?? "REGULAR",
      // computed fields
      lateHours:            l.lateHours            != null ? parseFloat(l.lateHours)            : null,
      undertimeHours:       l.undertimeHours        != null ? parseFloat(l.undertimeHours)       : null,
      netWorkedHours:       l.netWorkedHours        != null ? parseFloat(l.netWorkedHours)       : null,
      lunchDeductionMinutes:l.lunchDeductionMinutes ?? null,
      totalBreakMinutes:    l.totalBreakMinutes     ?? null,
      ...(!isBnC && {
        regularSegmentHours:  l.regularSegmentHours  != null ? parseFloat(l.regularSegmentHours)  : null,
        driverAmSegmentHours: l.driverAmSegmentHours != null ? parseFloat(l.driverAmSegmentHours) : null,
        driverPmSegmentHours: l.driverPmSegmentHours != null ? parseFloat(l.driverPmSegmentHours) : null,
        rawOtMinutes:         l.rawOtMinutes         ?? null,
        otStatus:             null, // populated below for cutoff-basis OT companies
      }),
      grossHours:           l.grossHours            != null ? parseFloat(l.grossHours)           : null,
      scheduledHours:       l.scheduledHours        != null ? parseFloat(l.scheduledHours)       : null,
      // break details
      coffeeBreaks:         l.coffeeBreaks ?? [],
      lunchBreak:           l.lunchBreak  ?? null,
      coffeeCount:          (l.coffeeBreaks ?? []).length,
      lunchTaken:           !!l.lunchBreak?.end,
      // device / location
      deviceIn:             l.deviceInfo?.start ?? null,
      deviceOut:            l.deviceInfo?.end   ?? null,
      // BB-134: server-written proof (null when the company had it off)
      proofIn:              l.deviceInfo?.start?.proof ?? null,
      proofOut:             l.deviceInfo?.end?.proof   ?? null,
      locIn:                l.location?.start   ?? null,
      locOut:               l.location?.end     ?? null,
      // auto clock-out
      autoClockOut:         l.autoClockOut   ?? false,
      autoClockOutAt:       l.autoClockOutAt ?? null,
      // misc
      remarks:              l.remarks ?? [],
      presence:             l.user.presence?.presenceStatus || "unknown",
      shiftToday:           null,
      userShift:            null,
      userShifts:           [],
      cutoffApproval:       l.approvals?.[0]
        ? { ...l.approvals[0], actualHours: l.approvals[0].actualHours != null ? parseFloat(l.approvals[0].actualHours) : null }
        : null,
      // ✅ BB-057: one TimeLogApproval per segmentType (driver_am/regular/driver_pm) on
      // DRIVER_AIDE punches — the single `cutoffApproval` above only reflects the most
      // recently created row, not necessarily the AM/PM segment being displayed. Client
      // should match by segmentType to render per-segment exclusion status correctly.
      segmentApprovals:     dedupedApprovals,
      // ✅ BB-057 follow-up: single canonical day-level status for CutoffApprovalBadge —
      // see dayCutoffStatus computation above. Use this instead of cutoffApproval.status,
      // which is not deduped and can reflect a stray pending duplicate.
      dayCutoffStatus,
      // ✅ BB-058: approved/effective clock times for the day, distinct from raw
      // timeIn/timeOut above — see pickApprovedClockTime computation above. null
      // until the relevant segment is actually approved; prefer these over raw
      // timeIn/timeOut once dayCutoffStatus === "approved", same gating convention
      // already used elsewhere on the client for late/undertime columns.
      dayApprovedClockIn,
      dayApprovedClockOut,
      // OT requests linked to this punch log — DayCare only; B&C OT is cutoff-level aggregate
      ...(!isBnC && {
        overtime: (l.overtime ?? []).map((ot) => ({
          ...ot,
          requestedHours: ot.requestedHours != null ? parseFloat(ot.requestedHours) : null,
          createdAt:      ot.createdAt.toISOString(),
          updatedAt:      ot.updatedAt.toISOString(),
        })),
      }),
      };
    });

    if (rows.length) {
      const userIds = [...new Set(rows.map((r) => r.userId))];
      const DAY_MS  = 24 * 60 * 60 * 1000;

      // BB-121: a shift belongs to its assigned date IN THE SHIFT'S ZONE
      // (Shift.timeZone, else the company zone). A Manila shift in a Los Angeles
      // company is assigned to the Manila date, which is the NEXT LA day, so
      // filing shifts under the punch's company-zone date attached the wrong
      // day's shift (or none: LA Sunday punch = Manila Monday shift). Load the
      // company dates ±1 day, then keep the shifts whose assigned date is the
      // punch's date in that shift's zone. LA / no-zone shifts: same as before.
      const shiftZone  = (shift) => (shift?.timeZone && moment.tz.zone(shift.timeZone) ? shift.timeZone : tz);
      const punchDates = rows.map((r) => moment(r.timeIn).tz(tz).format("YYYY-MM-DD")).sort();
      const shiftRows  = await prisma.userShift.findMany({
        where: {
          userId:       { in: userIds },
          assignedDate: {
            gte: new Date(new Date(`${punchDates[0]}T00:00:00.000Z`).getTime() - DAY_MS),
            lte: new Date(new Date(`${punchDates[punchDates.length - 1]}T23:59:59.999Z`).getTime() + DAY_MS),
          },
          status:       { not: "cancelled" },
        },
        include: { shift: true },
      });

      // Map: "userId:YYYY-MM-DD" (assigned date) → [shaped shift objects]
      const shiftMap = {};
      shiftRows.forEach((s) => {
        const dateStr = s.assignedDate.toISOString().slice(0, 10);
        const key     = `${s.userId}:${dateStr}`;
        if (!shiftMap[key]) shiftMap[key] = [];
        if (s.shift?.id && shiftMap[key].some((x) => x.shift.id === s.shift.id)) return;
        shiftMap[key].push({
          id:           s.id,
          assignedDate: dateStr,
          shift: {
            id:              s.shift?.id        ?? null,
            shiftName:       s.shift?.shiftName ?? null,
            startTime:       s.shift?.startTime ?? null,
            endTime:         s.shift?.endTime   ?? null,
            timeZone:        s.shift?.timeZone  ?? null,          // BB-121
            crossesMidnight: s.shift?.crossesMidnight ?? false,   // BB-121
          },
        });
      });

      /** The punch's shifts: assigned on the punch's date in each shift's own zone. */
      const shiftsForPunch = (r) => {
        const companyDay = moment(r.timeIn).tz(tz);
        const out = [];
        for (const offset of [-1, 0, 1]) {
          const dateStr = companyDay.clone().add(offset, "day").format("YYYY-MM-DD");
          for (const us of shiftMap[`${r.userId}:${dateStr}`] ?? []) {
            if (moment(r.timeIn).tz(shiftZone(us.shift)).format("YYYY-MM-DD") === dateStr) out.push(us);
          }
        }
        return out;
      };

      if (isBnC) {
        // BNC: several shifts a day — pin each punch to its shift window.
        rows.forEach((r) => {
          const shifts  = shiftsForPunch(r);
          const matched = shifts.length > 1
            ? matchShiftToWindow(shifts, new Date(r.timeIn), new Date(r.timeOut ?? r.timeIn), shiftZone(shifts[0].shift))
            : shifts[0] ?? null;
          r.userShift  = matched;
          r.userShifts = shifts;
          r.shiftToday = shifts.map((s) => s.shift.shiftName).filter(Boolean);
        });
      } else {
        // BB-126: DayCare loads the shifts of each PUNCH'S date (not today's).
        rows.forEach((r) => {
          const shifts  = shiftsForPunch(r);
          r.shiftToday  = shifts.map((s) => s.shift.shiftName).filter(Boolean).join(", ") || "—";
          r.userShifts  = shifts;
          // Driver/Aide days have several shifts: the regular one is the punch's shift.
          // BB-168: a regular punch on a several-shift day takes the shift it overlaps
          // most (was the first one found, e.g. 8–10 AM for a 4:20 AM punch).
          r.userShift   = shifts.length > 1 && !String(r.punchType || "").startsWith("DRIVER_AIDE")
            ? matchShiftToWindow(shifts, new Date(r.timeIn), new Date(r.timeOut ?? r.timeIn), shiftZone(shifts[0].shift))
            : shifts.find((s) => /regular/i.test(s.shift.shiftName || "")) ?? shifts[0] ?? null;
          // The cutoff page reads the first shift of this list as the punch's shift:
          // the matching one goes first, the rest by start time.
          if (shifts.length > 1) {
            const at = (u) => new Date(u.shift.startTime ?? 0).getTime();
            r.userShifts = [...shifts].sort((a, b) =>
              (b === r.userShift) - (a === r.userShift) || at(a) - at(b));
          }
        });
      }
    }

    // ── DayCare cutoff-basis OT Status ───────────────────────────────────────
    // For companies where otBasis = "cutoff" (80h/period), per-punch rawOtMinutes
    // is irrelevant. OT Status is derived from the CutoffOtBlock for the employee's
    // cutoff period: "-" (no block), "Included" (block pending), "Approved" (block approved).
    if (!isBnC && company?.otBasis === "cutoff" && rows.length > 0) {
      const pairs  = [];
      const seen   = new Set();
      for (const r of rows) {
        const cpId = r.cutoffApproval?.cutoffPeriod?.id;
        if (cpId) {
          const key = `${r.userId}:${cpId}`;
          if (!seen.has(key)) { seen.add(key); pairs.push({ userId: r.userId, cpId }); }
        }
      }

      if (pairs.length > 0) {
        const userIds = [...new Set(pairs.map((p) => p.userId))];
        const cpIds   = [...new Set(pairs.map((p) => p.cpId))];

        const otBlocks = await prisma.cutoffOtBlock.findMany({
          where:  { userId: { in: userIds }, cutoffPeriodId: { in: cpIds } },
          select: { userId: true, cutoffPeriodId: true, status: true },
        });

        const blockMap = {};
        for (const b of otBlocks) blockMap[`${b.userId}:${b.cutoffPeriodId}`] = b.status;

        for (const r of rows) {
          const cpId       = r.cutoffApproval?.cutoffPeriod?.id;
          const blockStatus = cpId ? blockMap[`${r.userId}:${cpId}`] : undefined;
          r.otStatus = !blockStatus           ? "-"
                     : blockStatus === "approved" ? "Approved"
                     : "Included";
        }
      }
    }

    // ── BB-126: server-computed display values, the SAME maths as the punch-log
    // report (services/TimeLogs/punchDisplay.js). The client only shows them.
    const blockByDay = new Map((otBlocks || []).map((b) => [`${b.userId}|${b.date}`, b]));
    const isReviewedLog = (l) => (l.approvals || []).some((a) => a.cutoffPeriodId && lockedPeriodIds.has(a.cutoffPeriodId));
    const defaultShiftHours = Number(company?.defaultShiftHours ?? 8) || 8;
    const cutoffBasisOt = !isBnC && company?.otBasis === "cutoff";
    const displayOf = (l) =>
      punchDisplay({ ...l, userId: l.userId ?? l.user?.id }, { tz, isBnC, otBasis: company?.otBasis, blockByDay, reviewed: isReviewedLog(l) });
    const nowMs = Date.now();
    rows.forEach((r, i) => {
      const l = logs[i];
      const d = displayOf(l);
      r.display = {
        basis:          d.basis, // "live" | "decided" (all approvals decided, cutoff open) | "reviewed" (locked cutoff selected)
        clockIn:        d.clockIn,
        clockOut:       d.clockOut,
        clockAdjusted:  d.clockAdjusted,
        workedHours:    d.worked,
        grossHours:     d.gross,
        scheduledHours: d.scheduled,
        isScheduled:    d.isScheduled,
        lateHours:      d.late,
        undertimeHours: d.undertime,
        coffeeMinutes:  d.coffeeMinutes,
        lunchMinutes:   d.lunchMinutes,
        lunchAuto:      d.lunchAuto,
        otHours:        d.otHours,
        otStatus:       cutoffBasisOt ? (r.otStatus ?? "-") : d.otStatus,
        segments:       d.am != null || d.regular != null || d.pm != null ? { am: d.am, regular: d.regular, pm: d.pm } : null,
        cutoffStatus:   d.cutoffStatus,
        deviceIn:       d.deviceIn,
        deviceOut:      d.deviceOut,
        locationIn:     d.locationIn,
        locationOut:    d.locationOut,
        schedule:       r.userShifts ?? [],
        matchedShiftId: r.userShift?.shift?.id ?? null,
        missingClockOut: l.status === true && nowMs > new Date(l.timeIn).getTime() + defaultShiftHours * 3600000,
      };
    });

    // ── BB-126: meta.summary covers the WHOLE filtered set (every page), with the
    // same display rules. Computed from a light read; skipped above SUMMARY_CAP rows.
    const SUMMARY_CAP = 10000;
    let meta = { total, basis: "live", summary: null };
    if (total <= SUMMARY_CAP) {
      const light = await prisma.timeLog.findMany({
        where,
        select: {
          userId: true, timeIn: true, timeOut: true, status: true, punchType: true,
          netWorkedHours: true, grossHours: true, scheduledHours: true,
          regularSegmentHours: true, driverAmSegmentHours: true, driverPmSegmentHours: true,
          approvals: {
            select: { status: true, segmentType: true, actualHours: true, approvedClockIn: true, approvedClockOut: true, segmentStart: true, segmentEnd: true, cutoffPeriodId: true },
            orderBy: { createdAt: "desc" },
          },
        },
      });
      let active = 0, completed = 0, scheduled = 0, reviewedRows = 0, decidedRows = 0;
      let workedSum = 0, scheduledSum = 0;
      for (const l of light) {
        const d = displayOf(l);
        if (l.status === true) active += 1; else { completed += 1; workedSum += d.worked || 0; }
        if (d.isScheduled) { scheduled += 1; scheduledSum += Number(l.scheduledHours) || 0; }
        if (d.basis === "reviewed") reviewedRows += 1;
        if (d.basis === "decided") decidedRows += 1;
      }
      const round2 = (v) => Math.round(v * 100) / 100;
      meta = {
        total,
        basis: reviewedRows === 0 ? "live" : reviewedRows === light.length ? "reviewed" : "partial",
        summary: {
          active,
          completed,
          scheduled,
          decided: decidedRows,
          reviewed: reviewedRows,
          avgWorkedHours: completed ? round2(workedSum / completed) : 0,
          totalWorkedHours: round2(workedSum),
          totalScheduledHours: round2(scheduledSum),
        },
      };
    } else {
      meta.summaryNote = `Too many punches (${total}) to total; narrow the dates or filters.`;
    }

    return res.status(200).json({
      message:     "Time logs retrieved.",
      companyType: isBnC ? "BNC" : "DAYCARE",
      ...(isBnC && {
        dailyOtThresholdHours: parseFloat(company?.dailyOtThresholdHours ?? 8),
        otBlocks,
      }),
      data:        rows,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
      summary: {
        total:      activeCount + completedCount,
        active:     activeCount,
        completed:  completedCount,
        totalHours: parseFloat(totalHours.toFixed(2)),
      },
      meta, // BB-126: whole filtered set, display rules (legacy `summary` above kept as is)
    });
  } catch (err) {
    console.error("Error fetching company logs:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

const updateTimeLogDateTime = async (req, res) => {
  try {
    const { id } = req.params;
    const { timeIn, timeOut } = req.body;

    if (!timeIn && !timeOut)
      return res.status(400).json({ message: "No fields provided." });

    const log = await prisma.timeLog.findUnique({
      where: { id },
      include: { user: true },
    });
    if (!log) return res.status(404).json({ message: "Time log not found." });
    if (req.user.companyId !== log.user.companyId)
      return res.status(403).json({ message: "Access denied: different company." });

    const data = {};
    if (timeIn)  data.timeIn  = new Date(timeIn);
    if (timeOut) data.timeOut = new Date(timeOut);

    const updated = await prisma.timeLog.update({ where: { id }, data });

    // Recompute all derived fields whenever timeIn or timeOut is corrected.
    // Only runs if the log is completed (timeOut present) — active logs are
    // computed at clock-out.
    const resolvedTimeOut = timeOut ?? log.timeOut;
    if (resolvedTimeOut) {
      try {
        const derived = await computeTimeLogSummary(id);
        if (derived) Object.assign(updated, derived);
      } catch (computeErr) {
        console.error(`[updateTimeLogDateTime] computeTimeLogSummary failed for ${id}:`, computeErr.message);
      }
    }

    getIO()
      .to(log.userId)
      .emit("timeLogUpdated", { type: "manualUpdate", data: updated });

    return res.status(200).json({ message: "Time log updated.", data: updated });
  } catch (err) {
    console.error("updateTimeLogDateTime error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

/**
 * DELETE /api/time-logs/:id/auto-breaks
 * Admin-only. Removes auto-injected lunch and/or coffee breaks from a TimeLog
 * and resets the applied flags so the record is in a correctable state.
 * Triggers a full recompute after clearing.
 *
 * Body: { lunch: boolean, coffee: boolean }
 * At least one must be true.
 */
const ADMIN_ROLES = new Set(["admin", "superadmin", "hr", "supervisor"]);

// Checks whether a TimeLog is tied to a locked or processed cutoff period.
// Returns the conflicting CutoffPeriod if found, null otherwise.
async function getLockedCutoffForLog(timeLogId) {
  const approval = await prisma.timeLogApproval.findFirst({
    where: {
      timeLogId,
      cutoffPeriodId: { not: null },
      cutoffPeriod: { status: { in: ["locked", "processed"] } },
    },
    select: { cutoffPeriod: { select: { id: true, status: true, periodStart: true, periodEnd: true } } },
  });
  return approval?.cutoffPeriod ?? null;
}

// Date-based counterpart to getLockedCutoffForLog, for callers creating a NEW TimeLog
// (e.g. CSV bulk import, BB-077) where no TimeLog/TimeLogApproval exists yet to look up
// from. Finds the CutoffPeriod that covers `date` for this company/department — preferring
// a department-specific period over a company-wide one if both happen to cover the date —
// and returns it only if locked/processed, null otherwise.
// periodEnd is stored as UTC midnight of the last calendar day, so it's widened to end-of-day
// in the company timezone before comparing (same convention as cutoffPeriodController.js).
async function getLockedCutoffForDate(companyId, departmentId, date, companyTimezone) {
  const dateStr = new Date(date).toISOString().slice(0, 10);
  const dayStart = moment.tz(dateStr, companyTimezone).startOf("day").toDate();
  const dayEnd = moment.tz(dateStr, companyTimezone).endOf("day").toDate();

  const periods = await prisma.cutoffPeriod.findMany({
    where: {
      companyId,
      status: { in: ["locked", "processed"] },
      OR: [{ departmentId: departmentId || null }, { departmentId: null }],
      periodStart: { lte: dayEnd },
      periodEnd: { gte: dayStart },
    },
    select: { id: true, status: true, periodStart: true, periodEnd: true, departmentId: true },
  });

  if (periods.length === 0) return null;
  return periods.find((p) => p.departmentId === departmentId) || periods[0];
}

/**
 * PATCH /api/timelogs/:id/punch-type
 * Admin/HR/supervisor. Updates the punch type on an existing log and
 * immediately recomputes all segment/hour derived fields.
 * Blocked if the log is part of a locked or processed cutoff period.
 */
const updatePunchType = async (req, res) => {
  try {
    const { id } = req.params;
    const { punchType } = req.body;

    if (!ADMIN_ROLES.has(req.user.role))
      return res.status(403).json({ message: "Admin access required." });

    if (!VALID_PUNCH_TYPES.includes(punchType))
      return res.status(400).json({ message: `Invalid punchType. Allowed: ${VALID_PUNCH_TYPES.join(", ")}` });

    // BB-162: an admin can't set a Driver/Aide type while the company has them off.
    if (isDriverSegmentPunchType(punchType) && !(await companyDriverAideEnabled(req.user.companyId)))
      return res.status(400).json({ code: DRIVER_AIDE_OFF, message: DRIVER_AIDE_OFF_MESSAGE });

    const log = await prisma.timeLog.findUnique({
      where:  { id },
      select: { userId: true, timeOut: true, user: { select: { companyId: true } } },
    });
    if (!log) return res.status(404).json({ message: "Time log not found." });
    if (log.user.companyId !== req.user.companyId)
      return res.status(403).json({ message: "Access denied: different company." });

    const lockedCutoff = await getLockedCutoffForLog(id);
    if (lockedCutoff)
      return res.status(409).json({ message: "Cannot update a log that is part of a locked or processed cutoff period." });

    const updated = await prisma.timeLog.update({ where: { id }, data: { punchType } });

    if (log.timeOut) {
      // TRAINING included: computeTimeLogSummary routes it to applyTrainingHours (BB-149).
      try {
        const derived = await computeTimeLogSummary(id);
        if (derived) Object.assign(updated, derived);
      } catch (computeErr) {
        console.error(`[updatePunchType] computeTimeLogSummary failed for ${id}:`, computeErr.message);
      }
    }

    getIO().to(log.userId).emit("timeLogUpdated", { type: "punchTypeUpdated", data: updated });

    return res.status(200).json({ message: "Punch type updated.", data: updated });
  } catch (err) {
    console.error("updatePunchType error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

/**
 * DELETE /api/timelogs/:id
 * Admin/HR/supervisor hard-delete. Permanently removes a punch log.
 * Cascades to TimeLogApproval, ContestTimeLog, Overtime, etc. via schema.
 * Blocked if the log is part of a locked or processed cutoff period.
 */
const adminDeleteTimeLog = async (req, res) => {
  try {
    const { id } = req.params;

    if (!ADMIN_ROLES.has(req.user.role))
      return res.status(403).json({ message: "Admin access required." });

    const log = await prisma.timeLog.findUnique({
      where:  { id },
      select: { userId: true, user: { select: { companyId: true } } },
    });
    if (!log) return res.status(404).json({ message: "Time log not found." });
    if (log.user.companyId !== req.user.companyId)
      return res.status(403).json({ message: "Access denied: different company." });

    const lockedCutoff = await getLockedCutoffForLog(id);
    if (lockedCutoff)
      return res.status(409).json({ message: "Cannot delete a log that is part of a locked or processed cutoff period." });

    await prisma.timeLog.delete({ where: { id } });

    getIO().to(log.userId).emit("timeLogUpdated", { type: "delete", data: { id } });

    return res.status(200).json({ message: "Deleted successfully." });
  } catch (err) {
    console.error("adminDeleteTimeLog error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

const clearAutoBreaks = async (req, res) => {
  try {
    const { id } = req.params;
    const { lunch = false, coffee = false } = req.body;

    if (!lunch && !coffee)
      return res.status(400).json({ message: "Specify at least one: lunch or coffee." });

    if (!["admin", "superadmin"].includes(req.user.role))
      return res.status(403).json({ message: "Admin access required." });

    const log = await prisma.timeLog.findUnique({
      where:  { id },
      select: {
        userId:                    true,
        timeOut:                   true,
        autoLunchApplied:          true,
        autoCoffeeApplied:         true,
        lunchBreak:                true,
        coffeeBreaks:              true,
        user: { select: { companyId: true } },
      },
    });

    if (!log) return res.status(404).json({ message: "Time log not found." });
    if (log.user.companyId !== req.user.companyId)
      return res.status(403).json({ message: "Access denied: different company." });

    const data = {};

    if (lunch && log.autoLunchApplied) {
      data.lunchBreak                = null;
      data.autoLunchApplied          = false;
      data.autoLunchDeductionMinutes = null;
    }

    if (coffee && log.autoCoffeeApplied) {
      // Preserve any manual coffee breaks the employee took; remove only auto-injected ones.
      const existing = Array.isArray(log.coffeeBreaks) ? log.coffeeBreaks : [];
      const manual   = existing.filter((b) => !b.auto);
      data.coffeeBreaks      = manual.length > 0 ? manual : null;
      data.autoCoffeeApplied = false;
    }

    if (Object.keys(data).length === 0)
      return res.status(200).json({ message: "No auto-breaks were applied — nothing to clear." });

    const updated = await prisma.timeLog.update({ where: { id }, data });

    if (log.timeOut) {
      try {
        const derived = await computeTimeLogSummary(id);
        if (derived) Object.assign(updated, derived);
      } catch (computeErr) {
        console.error(`[clearAutoBreaks] computeTimeLogSummary failed for ${id}:`, computeErr.message);
      }
    }

    getIO().to(log.userId).emit("timeLogUpdated", { type: "autoBreakCleared", data: updated });

    return res.status(200).json({ message: "Auto-breaks cleared.", data: updated });
  } catch (err) {
    console.error("clearAutoBreaks error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

// ── BB-102: admin add / edit / delete lunch ───────────────────────────────────
const LUNCH_EDIT_ROLES = new Set(["admin", "superadmin", "supervisor"]);

// Loads the log and checks it can take a lunch edit: same company, completed
// (has timeOut), not in a locked/processed cutoff, and no approval past
// "pending" — approved hours are stored on the approval and wouldn't follow
// a recompute, so those need a Reset on the Cutoff page first.
// Sends the error response and returns null when the edit isn't allowed.
async function loadLogForLunchEdit(req, res) {
  if (!LUNCH_EDIT_ROLES.has(req.user.role)) {
    res.status(403).json({ message: "Admin access required." });
    return null;
  }

  const log = await prisma.timeLog.findUnique({
    where:  { id: req.params.id },
    select: {
      id:                        true,
      userId:                    true,
      timeIn:                    true,
      timeOut:                   true,
      lunchBreak:                true,
      autoLunchApplied:          true,
      autoLunchDeductionMinutes: true,
      user: { select: { companyId: true } },
    },
  });
  if (!log) {
    res.status(404).json({ message: "Time log not found." });
    return null;
  }
  if (log.user.companyId !== req.user.companyId) {
    res.status(403).json({ message: "Access denied: different company." });
    return null;
  }
  if (!log.timeOut) {
    res.status(400).json({ message: "Lunch can only be edited on a completed punch (clocked out)." });
    return null;
  }

  const lockedCutoff = await getLockedCutoffForLog(log.id);
  if (lockedCutoff) {
    res.status(409).json({ message: "Cannot edit lunch on a log that is part of a locked or processed cutoff period." });
    return null;
  }

  const decided = await prisma.timeLogApproval.findFirst({
    where:  { timeLogId: log.id, status: { not: "pending" } },
    select: { status: true },
  });
  if (decided) {
    res.status(409).json({
      message: `This punch is already ${decided.status} in its cutoff. Reset the approval on the Cutoff page before editing lunch.`,
    });
    return null;
  }

  return log;
}

// Recomputes derived hours (incl. BB-092 Driver/Aide segment deduction) and
// notifies the employee. Pending cutoff rows read these TimeLog fields live.
async function finishLunchEdit(log, updated, type) {
  try {
    const derived = await computeTimeLogSummary(log.id);
    if (derived) Object.assign(updated, derived);
  } catch (computeErr) {
    console.error(`[${type}] computeTimeLogSummary failed for ${log.id}:`, computeErr.message);
  }
  getIO().to(log.userId).emit("timeLogUpdated", { type, data: updated });
  return updated;
}

/**
 * PUT /api/timelogs/:id/lunch-break
 * Admin/superadmin/supervisor. Adds or replaces the lunch on a completed punch.
 * Body: { start, end } — ISO timestamps, start < end, both within timeIn..timeOut.
 * The previous lunch and the editor are kept on the lunchBreak JSON (TimeLog
 * has no audit trail of its own).
 */
const upsertLunchBreak = async (req, res) => {
  try {
    const { start, end } = req.body;
    const startAt = start ? new Date(start) : null;
    const endAt   = end   ? new Date(end)   : null;
    if (!startAt || !endAt || isNaN(startAt) || isNaN(endAt))
      return res.status(400).json({ message: "start and end are required ISO timestamps." });
    if (startAt >= endAt)
      return res.status(400).json({ message: "Lunch start must be before lunch end." });

    const log = await loadLogForLunchEdit(req, res);
    if (!log) return;

    if (startAt < log.timeIn || endAt > log.timeOut)
      return res.status(400).json({ message: "Lunch must be within the punch's clock-in and clock-out." });

    const previous = log.lunchBreak?.start
      ? { start: log.lunchBreak.start, end: log.lunchBreak.end ?? null, auto: log.lunchBreak.auto ?? false }
      : null;

    const updated = await prisma.timeLog.update({
      where: { id: log.id },
      data: {
        lunchBreak: {
          start:    startAt.toISOString(),
          end:      endAt.toISOString(),
          editedBy: req.user.id,
          editedAt: new Date().toISOString(),
          previous,
        },
        // A real lunch replaces any auto-injected one, and the explicit
        // autoLunchDeductionMinutes override (also used as the "no lunch"
        // marker by data fixes) would otherwise ignore it.
        autoLunchApplied:          false,
        autoLunchDeductionMinutes: null,
      },
    });

    await finishLunchEdit(log, updated, "lunchBreakEdited");
    return res.status(200).json({ message: previous ? "Lunch updated." : "Lunch added.", data: updated });
  } catch (err) {
    console.error("upsertLunchBreak error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

/**
 * DELETE /api/timelogs/:id/lunch-break
 * Admin/superadmin/supervisor. Removes the lunch (punched, admin-added or
 * auto-injected) from a completed punch. With no lunch the company's
 * minimumLunchMinutes rule applies again, same as a punch that never had one.
 */
const deleteLunchBreak = async (req, res) => {
  try {
    const log = await loadLogForLunchEdit(req, res);
    if (!log) return;

    if (!log.lunchBreak && !log.autoLunchApplied && log.autoLunchDeductionMinutes == null)
      return res.status(200).json({ message: "No lunch on this punch — nothing to delete." });

    const updated = await prisma.timeLog.update({
      where: { id: log.id },
      data: {
        lunchBreak:                Prisma.DbNull,
        autoLunchApplied:          false,
        autoLunchDeductionMinutes: null,
      },
    });
    console.log(`[deleteLunchBreak] ${log.id} by ${req.user.id} — removed ${JSON.stringify(log.lunchBreak)}`);

    await finishLunchEdit(log, updated, "lunchBreakDeleted");
    return res.status(200).json({ message: "Lunch deleted.", data: updated });
  } catch (err) {
    console.error("deleteLunchBreak error:", err);
    return res.status(500).json({ message: "Internal server error." });
  }
};

module.exports = {
  timeIn,
  timeOut,
  getTodayShift,
  getUserTimeLogs,
  deleteTimeLog,
  coffeeBreakStart,
  coffeeBreakEnd,
  lunchBreakStart,
  lunchBreakEnd,
  getCompanyTimeLogs,
  updateTimeLogDateTime,
  clearAutoBreaks,
  upsertLunchBreak,
  deleteLunchBreak,
  updatePunchType,
  adminDeleteTimeLog,
  getLockedCutoffForDate,
};