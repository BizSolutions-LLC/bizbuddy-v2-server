// src/services/Cutoff/cutoffSyncService.js
//
// BB-121 follow-up: Sync Records as a job with live steps.
//
// A sync runs in the background and reports three steps the page can show while
// it keeps the review page usable:
//   1. employees   — people with punches in this cutoff who had no rows yet (new to it)
//   2. punches     — new pending approval rows created (syncApprovalRecords)
//   3. recalculate — every punch of the CUTOFF'S people recomputed (auto-breaks,
//                    computeTimeLogSummary, approved hours restored), then OT
//
// While a sync runs on a cutoff, every write on that cutoff is refused with 409
// SYNC_IN_PROGRESS (blockWhileSyncing middleware): the recompute reads and restores
// approved hours, so an approval landing mid-sync could be overwritten.
//
// Jobs live in memory (one Render instance, like locateRequestService), kept 10 min
// after they finish. A restart loses a running job: polling it returns 404 and the
// page asks to run Sync again. The finished sync is logged in CutoffStatusEvent
// (action "sync") — that is "Last synced" (no schema change).
//
// Fixed here vs the old blocking handler:
//   - the recompute was company-wide on a department cutoff (other departments'
//     approved punches got their net hours overwritten and never restored);
//   - only full DRIVER_AIDE days had their approved segment hours restored after
//     the recompute — DRIVER_AIDE_AM / _PM now too.

const { randomUUID } = require("crypto");
const moment          = require("moment-timezone");
const { prisma }      = require("@config/connection");
const { HUMAN_ONLY }  = require("@utils/systemAgent");
const { applyAutoBreaks }       = require("@services/autoBreakService");
const { computeTimeLogSummary } = require("@services/timeLogComputeService");
const { recomputeAllOtForCutoff } = require("./cutoffOtService");
const { syncApprovedSegmentsToTimeLog, syncApprovedRegularToTimeLog } = require("./daycareCutoffStrategy");
const { isDriverSegmentPunchType } = require("@utils/punchTypeUtils");
const { recordStatusEvent, lastSyncFor } = require("./cutoffStatusEventService");

const KEEP_MS = 10 * 60 * 1000;
const BATCH   = 20;

const jobs            = new Map(); // syncId → job
const runningByCutoff = new Map(); // cutoffPeriodId → syncId
const latestByCutoff  = new Map(); // cutoffPeriodId → syncId (running or finished)

/** True while a sync runs on this cutoff. */
function isSyncing(cutoffPeriodId) {
  return runningByCutoff.has(cutoffPeriodId);
}

function publicJob(job) {
  if (!job) return null;
  return {
    syncId:     job.syncId,
    status:     job.status,
    startedAt:  job.startedAt,
    since:      job.since,
    finishedAt: job.finishedAt,
    error:      job.error,
    steps:      job.steps,
  };
}

function getJob(cutoffPeriodId, syncId) {
  const job = jobs.get(syncId);
  return job && job.cutoffPeriodId === cutoffPeriodId ? job : null;
}

/** The running sync of a cutoff, else the latest finished one still kept, else null. */
function currentJob(cutoffPeriodId) {
  const id = runningByCutoff.get(cutoffPeriodId) || latestByCutoff.get(cutoffPeriodId);
  return id ? jobs.get(id) || null : null;
}

function step(job, key) {
  return job.steps.find((s) => s.key === key);
}

/** The cutoff's people + period window (same as syncApprovalRecords). */
function scope(cutoffPeriod, companyId, companyTimezone) {
  const userWhere = { companyId };
  if (cutoffPeriod.departmentId) userWhere.departmentId = cutoffPeriod.departmentId;
  const endDateStr   = new Date(cutoffPeriod.periodEnd).toISOString().slice(0, 10);
  const periodEndEOD = moment.tz(endDateStr, companyTimezone).endOf("day").toDate();
  return {
    userWhere,
    timeLogWhere: {
      timeIn:  { gte: cutoffPeriod.periodStart, lte: periodEndEOD },
      timeOut: { not: null },
      user:    userWhere,
    },
  };
}

/** Step 1 — people with punches in the period and no rows in this cutoff yet. */
async function newEmployees(cutoffPeriodId, timeLogWhere) {
  const [punchUsers, rowUsers] = await Promise.all([
    prisma.timeLog.findMany({ where: timeLogWhere, select: { userId: true }, distinct: ["userId"] }),
    prisma.timeLogApproval.findMany({
      where:    { cutoffPeriodId },
      select:   { timeLog: { select: { userId: true } } },
    }),
  ]);
  const known = new Set(rowUsers.map((r) => r.timeLog?.userId).filter(Boolean));
  const ids   = punchUsers.map((r) => r.userId).filter((id) => !known.has(id));
  if (!ids.length) return [];
  const users = await prisma.user.findMany({
    where:  { ...HUMAN_ONLY, id: { in: ids } },
    select: { id: true, email: true, createdAt: true, profile: { select: { firstName: true, lastName: true } } },
  });
  return users.map((u) => ({
    id:      u.id,
    name:    `${u.profile?.firstName || ""} ${u.profile?.lastName || ""}`.trim() || u.email,
    addedAt: u.createdAt,
  }));
}

async function otSnapshot(cutoffPeriodId) {
  const rows = await prisma.cutoffOtBlock.findMany({
    where:  { cutoffPeriodId },
    select: { userId: true, date: true, otHours: true, status: true },
  });
  return new Map(rows.map((r) => [`${r.userId}|${r.date.toISOString().slice(0, 10)}`, `${r.otHours}|${r.status}`]));
}

async function run(job, { cutoffPeriod, companyId, companyTimezone, actor, createRows }) {
  const { timeLogWhere } = scope(cutoffPeriod, companyId, companyTimezone);

  // 1. New employees (before rows are created)
  const s1 = step(job, "employees");
  s1.status = "running";
  const people = await newEmployees(cutoffPeriod.id, timeLogWhere);
  s1.items  = people;
  s1.count  = people.length;
  s1.status = "done";

  // 2. New punches → pending rows
  const s2 = step(job, "punches");
  s2.status = "running";
  const created = await createRows();
  s2.count  = created;
  s2.status = "done";

  // 3. Recalculate the cutoff's punches, restore approved hours, then OT
  const s3 = step(job, "recalculate");
  s3.status = "running";
  const timelogs = await prisma.timeLog.findMany({
    where:  timeLogWhere,
    select: { id: true, userId: true, punchType: true },
  });
  s3.total = timelogs.length;
  s3.done  = 0;
  s3.recomputed = 0;
  s3.failed     = 0;

  for (let i = 0; i < timelogs.length; i += BATCH) {
    const batch = timelogs.slice(i, i + BATCH);
    const results = await Promise.allSettled(batch.map(async (tl) => {
      await applyAutoBreaks(tl.id, tl.userId);
      await computeTimeLogSummary(tl.id);
      // The recompute overwrites the punch's net / segment hours with raw values;
      // put the approved ones back (BB-040). All Driver/Aide types, not only full days.
      if (isDriverSegmentPunchType(tl.punchType)) {
        await syncApprovedSegmentsToTimeLog(tl.id, cutoffPeriod.id);
      } else if (tl.punchType === "REGULAR") {
        const approval = await prisma.timeLogApproval.findFirst({
          where:  { timeLogId: tl.id, cutoffPeriodId: cutoffPeriod.id, status: "approved" },
          select: { actualHours: true },
        });
        if (approval?.actualHours != null) {
          await syncApprovedRegularToTimeLog(tl.id, parseFloat(approval.actualHours.toString()));
        }
      }
    }));
    for (const r of results) {
      if (r.status === "fulfilled") s3.recomputed++;
      else {
        s3.failed++;
        console.error("[sync] recompute failed:", r.reason?.message);
      }
    }
    s3.done = Math.min(timelogs.length, i + batch.length);
  }

  const before = await otSnapshot(cutoffPeriod.id);
  let otRecomputed = false;
  try {
    await recomputeAllOtForCutoff(cutoffPeriod.id, companyId);
    otRecomputed = true;
  } catch (err) {
    console.error("[sync] OT recompute failed:", err.message);
  }
  const after = await otSnapshot(cutoffPeriod.id);
  let otChanged = 0;
  for (const [k, v] of after) if (before.get(k) !== v) otChanged++;
  for (const k of before.keys()) if (!after.has(k)) otChanged++;
  s3.otChanged    = otChanged;
  s3.otRecomputed = otRecomputed;
  s3.status       = "done";

  const total = await prisma.timeLogApproval.count({ where: { cutoffPeriodId: cutoffPeriod.id } });

  // "Last synced" = this event (CutoffStatusEvent, action "sync", status unchanged).
  await recordStatusEvent({
    cutoffPeriodId: cutoffPeriod.id, companyId,
    fromStatus: cutoffPeriod.status, toStatus: cutoffPeriod.status,
    actor, action: "sync",
  });

  // Shape of the old blocking response, for the legacy call.
  return { created, total, recomputed: s3.recomputed, recomputeFailed: s3.failed, otRecomputed };
}

/**
 * Starts a sync, or returns the one already running on this cutoff.
 * @returns {{ job, promise: Promise<object>, alreadyRunning: boolean }}
 *          promise resolves to the legacy result ({ created, total, recomputed, ... }).
 */
async function startSync({ cutoffPeriod, companyId, companyTimezone, actor, createRows }) {
  const runningId = runningByCutoff.get(cutoffPeriod.id);
  if (runningId && jobs.has(runningId)) {
    const job = jobs.get(runningId);
    return { job, promise: job.promise, alreadyRunning: true };
  }

  const last = await lastSyncFor(cutoffPeriod.id);
  const job = {
    syncId:         randomUUID(),
    cutoffPeriodId: cutoffPeriod.id,
    status:         "running",
    startedAt:      new Date(),
    since:          last?.at ?? null,
    finishedAt:     null,
    error:          null,
    steps: [
      { key: "employees",   status: "waiting", count: null, items: [] },
      { key: "punches",     status: "waiting", count: null },
      { key: "recalculate", status: "waiting", done: null, total: null, recomputed: null, failed: null, otChanged: null },
    ],
  };
  jobs.set(job.syncId, job);
  runningByCutoff.set(cutoffPeriod.id, job.syncId);
  latestByCutoff.set(cutoffPeriod.id, job.syncId);

  job.promise = run(job, { cutoffPeriod, companyId, companyTimezone, actor, createRows })
    .then((result) => {
      job.status = "done";
      return result;
    })
    .catch((err) => {
      console.error("[sync] failed:", err);
      job.status = "failed";
      job.error  = "Sync stopped before it finished. Nothing approved was changed; run Sync again.";
      for (const s of job.steps) if (s.status === "running") s.status = "failed";
      throw err;
    })
    .finally(() => {
      job.finishedAt = new Date();
      runningByCutoff.delete(cutoffPeriod.id);
      setTimeout(() => {
        jobs.delete(job.syncId);
        if (latestByCutoff.get(cutoffPeriod.id) === job.syncId) latestByCutoff.delete(cutoffPeriod.id);
      }, KEEP_MS).unref?.();
    });
  // A background job must never crash the process with an unhandled rejection.
  job.promise.catch(() => {});

  return { job, promise: job.promise, alreadyRunning: false };
}

/**
 * Route middleware: refuses writes on a cutoff while it is syncing.
 * Uses req.params.id (the cutoff id on every /api/cutoff-periods/:id/... route).
 */
function blockWhileSyncing(req, res, next) {
  const id = req.params.id;
  if (id && isSyncing(id)) {
    return res.status(409).json({
      message: "Sync is running on this cutoff. Actions are paused until it finishes.",
      code:    "SYNC_IN_PROGRESS",
      syncId:  runningByCutoff.get(id),
    });
  }
  next();
}

module.exports = { startSync, getJob, currentJob, isSyncing, publicJob, blockWhileSyncing };
