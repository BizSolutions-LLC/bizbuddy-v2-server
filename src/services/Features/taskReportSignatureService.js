// src/services/Features/taskReportSignatureService.js
//
// BB-158: "signature" questions on clock-out questionnaires (e.g. the patient
// signs at the end of a visit). Agreed with the user 2026-12-04:
//   - Signer = the patient OR a representative (then a relationship is required).
//   - Printed name + drawn signature; the time stamp is the SERVER's time
//     (signedAt), the phone's own time is kept as clientSignedAt.
//   - The image goes to a private S3 bucket (AWS_S3_SIGNATURE_BUCKET, prefix
//     signatures/, NO auto-delete for now); the answer JSON keeps only a
//     reference + SHA-256 of the stored PNG, so no schema change.
//   - Shown through 5-minute signed links; PDF prints the image; Excel says
//     "Signature included: name (patient), signed …".
//
// Flow: cleanAnswer → cleanSignature (sync checks, returns a PENDING value) →
// storeSignatures (async: normalise with sharp, upload, replace with the stored
// shape) → save. Answers sent to clients go through publicAnswers (no S3 key).

const crypto = require("crypto");
const moment = require("moment-timezone");
const sharp = require("sharp");
const s3 = require("@utils/s3");

const BUCKET = "signatures";
const SIGNER_TYPES = ["patient", "representative"];
const MAX_IMAGE_BYTES = 200 * 1024; // decoded upload
const MAX_NAME = 120;
const MAX_RELATIONSHIP = 60;
const MAX_WIDTH = 800;
const MAX_HEIGHT = 400;
const INK_LEVEL = 200; // a pixel darker than this (0–255) counts as ink
const DATA_URL = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/;
const PENDING = "__pendingSignature";

const isSignatureValue = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));

/**
 * Sync checks for one signature answer. `previous` = the stored answer for this
 * question (draft re-save), `fail(msg)` throws the caller's INVALID_ANSWER error.
 * Returns the previous stored value (kept), or a PENDING value for storeSignatures.
 */
function cleanSignature(v, { previous, fail, questionNumber, questionLabel }) {
  if (!isSignatureValue(v)) fail("must be a signature { signerType, name, image }.");

  // Keep the one already stored: the client sends back the signatureId it got from us.
  if (!v.image && v.signatureId) {
    if (previous && previous.signatureId === v.signatureId) return previous;
    fail("sign again (that signature isn't on this questionnaire).");
  }

  const signerType = v.signerType == null || v.signerType === "" ? "patient" : v.signerType;
  if (!SIGNER_TYPES.includes(signerType)) fail('signerType must be "patient" or "representative".');

  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name) fail("the signer's printed name is required.");
  if (name.length > MAX_NAME) fail(`the name can be at most ${MAX_NAME} characters.`);

  let relationship = null;
  if (signerType === "representative") {
    relationship = typeof v.relationship === "string" ? v.relationship.trim() : "";
    if (!relationship) fail("the representative's relationship to the patient is required.");
    if (relationship.length > MAX_RELATIONSHIP) fail(`the relationship can be at most ${MAX_RELATIONSHIP} characters.`);
  }

  const m = typeof v.image === "string" ? v.image.match(DATA_URL) : null;
  if (!m) fail("the signature must be a PNG or JPEG image (data URL).");
  const image = Buffer.from(m[2].replace(/\s+/g, ""), "base64");
  if (!image.length) fail("the signature image is empty.");
  if (image.length > MAX_IMAGE_BYTES) fail(`the signature image can be at most ${MAX_IMAGE_BYTES / 1024} KB.`);

  let clientSignedAt = null;
  if (v.signedAt) {
    const t = new Date(v.signedAt);
    if (!Number.isNaN(t.getTime())) clientSignedAt = t.toISOString();
  }

  return { [PENDING]: true, signerType, name, relationship, clientSignedAt, image, questionNumber, questionLabel };
}

/** Normalised black-on-white PNG, or throws when there's no drawing. */
async function normalise(image) {
  const out = await sharp(image, { limitInputPixels: 16e6 })
    .flatten({ background: "#ffffff" }) // canvas exports are often transparent
    .greyscale()
    .resize({ width: MAX_WIDTH, height: MAX_HEIGHT, fit: "inside", withoutEnlargement: true })
    .png({ compressionLevel: 9, palette: true, colours: 16 })
    .toBuffer({ resolveWithObject: true });
  const stats = await sharp(out.data).stats();
  const darkest = Math.min(...stats.channels.slice(0, 3).map((c) => c.min));
  if (darkest > INK_LEVEL) throw new Error("blank");
  return out;
}

/**
 * Uploads every PENDING signature in `answers` (in place) and returns the new
 * S3 keys (so the caller can discard them if its own write fails).
 * makeError(status, message, code) builds the caller's error type.
 */
async function storeSignatures(answers, { companyId, makeError, now = new Date() }) {
  const pending = Object.entries(answers || {}).filter(([, v]) => v && v[PENDING]);
  if (!pending.length) return [];
  if (!s3.isConfigured(BUCKET))
    throw makeError(503, "Signatures can't be saved right now. Please try again later.", "SIGNATURE_STORAGE_OFF");

  // Check every image first, so nothing is uploaded when one is bad.
  const prepared = [];
  for (const [qid, v] of pending) {
    let png;
    try {
      png = await normalise(v.image);
    } catch (e) {
      const what = e.message === "blank" ? "the signature is blank. Please sign in the box." : "the signature image can't be read.";
      throw makeError(400, `Question ${v.questionNumber} ("${v.questionLabel}"): ${what}`, "INVALID_ANSWER");
    }
    const signatureId = crypto.randomBytes(12).toString("hex");
    const key = `signatures/${companyId}/${moment.utc(now).format("YYYY-MM")}/${signatureId}.png`;
    prepared.push({ qid, v, png, signatureId, key });
  }

  const uploaded = [];
  try {
    for (const p of prepared) {
      await s3.putObject(p.key, p.png.data, "image/png", BUCKET);
      uploaded.push(p.key);
    }
  } catch (e) {
    console.error("[BB-158 signatures] upload failed:", e.message);
    discard(uploaded);
    throw makeError(503, "Signatures can't be saved right now. Please try again later.", "SIGNATURE_STORAGE_FAILED");
  }

  for (const p of prepared) {
    answers[p.qid] = {
      signerType: p.v.signerType,
      name: p.v.name,
      relationship: p.v.relationship,
      signedAt: now.toISOString(), // server time, the official time stamp
      clientSignedAt: p.v.clientSignedAt,
      signatureId: p.signatureId,
      sha256: crypto.createHash("sha256").update(p.png.data).digest("hex"),
      width: p.png.info.width,
      height: p.png.info.height,
      key: p.key, // internal: never sent to clients (publicAnswers)
    };
  }
  return uploaded;
}

/** Best effort delete (replaced draft signature, or a write that failed after upload). */
function discard(keys) {
  for (const key of keys || []) {
    if (!key) continue;
    s3.deleteObject(key, BUCKET).catch((e) => console.error(`[BB-158 signatures] delete failed for ${key}:`, e.message));
  }
}

/** S3 keys in `before` that are no longer in `after` (re-signed or cleared drafts). */
function replacedKeys(questions, before, after) {
  const keys = [];
  for (const q of questions || []) {
    if (q.type !== "signature") continue;
    const old = before?.[q.id]?.key;
    if (old && after?.[q.id]?.key !== old) keys.push(old);
  }
  return keys;
}

/** Answers as clients see them: signature values without the S3 key. */
function publicAnswers(answers) {
  if (!answers || typeof answers !== "object") return {};
  const out = {};
  for (const [qid, v] of Object.entries(answers)) {
    if (isSignatureValue(v) && v.signatureId) {
      const { key, ...rest } = v;
      out[qid] = rest;
    } else out[qid] = v;
  }
  return out;
}

/** { questionId: { url, expiresAt } } — 5-minute links for each stored signature. */
async function signatureLinks(answers, expiresIn = 300) {
  const out = {};
  const entries = Object.entries(answers || {}).filter(([, v]) => isSignatureValue(v) && v.key);
  if (!entries.length || !s3.isConfigured(BUCKET)) return out;
  const expiresAt = new Date(Date.now() + expiresIn * 1000);
  await Promise.all(
    entries.map(async ([qid, v]) => {
      try {
        out[qid] = { url: await s3.signedGetUrl(v.key, expiresIn, BUCKET), expiresAt };
      } catch (e) {
        console.error(`[BB-158 signatures] link failed for ${v.key}:`, e.message);
      }
    })
  );
  return out;
}

/** { questionId: Buffer } for the PDF; missing or unreadable images are left out. */
async function signatureImages(answers) {
  const out = {};
  const entries = Object.entries(answers || {}).filter(([, v]) => isSignatureValue(v) && v.key);
  if (!entries.length || !s3.isConfigured(BUCKET)) return out;
  await Promise.all(
    entries.map(async ([qid, v]) => {
      try {
        const buf = await s3.getObjectBuffer(v.key, BUCKET);
        if (buf) out[qid] = buf;
      } catch (e) {
        console.error(`[BB-158 signatures] read failed for ${v.key}:`, e.message);
      }
    })
  );
  return out;
}

module.exports = {
  cleanSignature,
  storeSignatures,
  discard,
  replacedKeys,
  publicAnswers,
  signatureLinks,
  signatureImages,
  PENDING,
};
