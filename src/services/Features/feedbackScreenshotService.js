// src/services/Features/feedbackScreenshotService.js
//
// BB-112 (user, 2026-12-14): an optional screenshot with a Send Feedback report,
// seen by system admins only.
//
//   - The sender chooses to attach it (the panel shows a preview, it can be
//     removed). It may show employee or patient names: never put it in an email.
//   - Body: `screenshot` = data URL (PNG / JPEG / WebP), ≤ 3 MB decoded.
//   - Cleaned with sharp: turned upright, at most 1600 px wide, JPEG, metadata
//     stripped.
//   - Stored privately in the email-archive bucket (AWS_S3_EMAIL_BUCKET), key
//     feedback-screenshots/<companyId>/<yyyy-mm>/<feedbackId>.jpg. That bucket's
//     lifecycle deletes every object after 90 days, so screenshots go too.
//   - Shown in System Admin through a 5-minute signed link.
//   - A screenshot that can't be stored never loses the report: the report is
//     saved and the answer says why the screenshot wasn't.

const sharp = require("sharp");
const moment = require("moment-timezone");
const s3 = require("@utils/s3");
const { prisma } = require("@config/connection");

const BUCKET = "email";
const KEEP_DAYS = 90;                       // the bucket's lifecycle rule
const MAX_BYTES = 3 * 1024 * 1024;          // decoded upload
const MAX_WIDTH = 1600;
const LINK_SECONDS = 300;
const DATA_URL = /^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/s;

class ScreenshotError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
    this.code = "FEEDBACK_SCREENSHOT_INVALID";
  }
}

/**
 * Checks the body's screenshot before anything is saved.
 * @returns {null | { image: Buffer, capturedAt: string|null, source: string|null }}
 * Throws ScreenshotError (400) for something that isn't an image we take.
 */
function readScreenshot(body) {
  const v = body?.screenshot;
  if (v == null || v === "") return null;
  const m = typeof v === "string" ? v.match(DATA_URL) : null;
  if (!m) throw new ScreenshotError("The screenshot must be a PNG, JPEG or WebP image (data URL).");
  const image = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
  if (!image.length) throw new ScreenshotError("The screenshot is empty.");
  if (image.length > MAX_BYTES) throw new ScreenshotError(`The screenshot can be at most ${MAX_BYTES / (1024 * 1024)} MB.`);

  let capturedAt = null;
  if (body.screenshotCapturedAt) {
    const t = new Date(body.screenshotCapturedAt);
    if (!Number.isNaN(t.getTime())) capturedAt = t.toISOString();
  }
  const source = ["capture", "upload", "paste"].includes(body.screenshotSource) ? body.screenshotSource : null;
  return { image, capturedAt, source };
}

/**
 * Cleans, uploads and links the screenshot to the saved report. Never throws.
 * @returns {{ stored: boolean, reason?: string }}
 */
async function storeScreenshot(feedback, shot) {
  if (!shot) return { stored: false, reason: "none" };
  if (!s3.isConfigured(BUCKET)) {
    console.warn(`[feedback] #${feedback.logNumber}: screenshot not stored, AWS_S3_EMAIL_BUCKET / AWS_REGION not set.`);
    return { stored: false, reason: "storage_off" };
  }

  let out;
  try {
    out = await sharp(shot.image, { limitInputPixels: 50e6 })
      .rotate()                                   // upright; metadata is dropped on output
      .flatten({ background: "#ffffff" })
      .resize({ width: MAX_WIDTH, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch (err) {
    console.warn(`[feedback] #${feedback.logNumber}: screenshot unreadable (${err.message}).`);
    return { stored: false, reason: "unreadable" };
  }

  const key = `feedback-screenshots/${feedback.companyId}/${moment.utc(feedback.createdAt).format("YYYY-MM")}/${feedback.id}.jpg`;
  try {
    await s3.putObject(key, out.data, "image/jpeg", BUCKET);
  } catch (err) {
    console.error(`[feedback] #${feedback.logNumber}: screenshot upload failed:`, err.message);
    return { stored: false, reason: "upload_failed" };
  }

  try {
    await prisma.feedback.update({
      where: { id: feedback.id },
      data: {
        screenshotKey:  key,
        screenshotMeta: {
          width:          out.info.width,
          height:         out.info.height,
          bytes:          out.info.size,
          originalBytes:  shot.image.length,
          capturedAt:     shot.capturedAt,  // sender's device clock
          source:         shot.source,
          storedAt:       new Date().toISOString(),
        },
      },
    });
  } catch (err) {
    // Column missing (SQL not run / prisma generate not done) or DB error: remove the orphan.
    console.error(`[feedback] #${feedback.logNumber}: screenshot not linked:`, err.message);
    s3.deleteObject(key, BUCKET).catch(() => {});
    return { stored: false, reason: "not_linked" };
  }
  return { stored: true };
}

/** What System Admin shows for a report's screenshot. */
async function screenshotView(f) {
  if (!f.screenshotKey) return { attached: false };
  const meta = f.screenshotMeta || {};
  const deletesAt = moment(f.createdAt).add(KEEP_DAYS, "days");
  const base = {
    attached:   true,
    width:      meta.width ?? null,
    height:     meta.height ?? null,
    bytes:      meta.bytes ?? null,
    capturedAt: meta.capturedAt ?? null,
    source:     meta.source ?? null,
    deletesAt:  deletesAt.toISOString(),
  };
  if (moment().isAfter(deletesAt)) return { ...base, status: "expired", url: null };
  if (!s3.isConfigured(BUCKET)) return { ...base, status: "storage_off", url: null };
  try {
    const url = await s3.signedGetUrl(f.screenshotKey, LINK_SECONDS, BUCKET);
    return { ...base, status: "available", url, urlExpiresAt: new Date(Date.now() + LINK_SECONDS * 1000).toISOString() };
  } catch (err) {
    console.error("[feedback-admin] screenshot link failed:", err.message);
    return { ...base, status: "unavailable", url: null };
  }
}

module.exports = { readScreenshot, storeScreenshot, screenshotView, ScreenshotError, KEEP_DAYS };
