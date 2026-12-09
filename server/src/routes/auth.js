import express from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Session, User, publicUser } from "../models/index.js";
import { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from "../security/password.js";
import { generateRecoveryCodes, generateTotpSecret, hashRecoveryCode, otpauthUrl, verifyTotp } from "../security/totp.js";
import { decryptField, encryptField } from "../security/fieldEncryption.js";
import { createSession, clearSessionCookie, setSessionCookie } from "../auth/sessions.js";
import { requireAuth } from "../auth/middleware.js";
import { permissionsFor, TWO_FACTOR_REQUIRED_ROLES } from "../auth/permissions.js";
import { audit } from "../audit.js";
import { getSettings } from "../models/Settings.js";
import { httpError, parseBody, route } from "./validate.js";
import { countTry, forget, giveBack, minutesLeft } from "../security/throttle.js";
import { raiseAlert } from "../alerts/alerts.js";

const MAX_FAILURES = 5;
const LOCK_MS = 15 * 60 * 1000;
// Password tries: 5 for one email from one device, 20 for any emails from one device, per 15 minutes.
// The device waits; the account is never locked by password guesses, so nobody can lock the owner out
// by typing her email. A run of wrong passwords on one account alerts the owner.
const TRIES_PER_EMAIL = 5;
const TRIES_PER_DEVICE = 20;
const TRY_WINDOW_MS = 15 * 60 * 1000;
const ALERT_AFTER_WRONG = 10;

/** What the person must do next before they can use the app, or null. */
export function nextStep(user, session) {
  if (session?.twoFactorPending) return "two_factor";
  if (user.mustChangePassword) return "change_password";
  if (TWO_FACTOR_REQUIRED_ROLES.has(user.role) && !user.twoFactor?.enabled) return "two_factor_setup";
  return null;
}

function meResponse(user, session) {
  return { user: publicUser(user), next: nextStep(user, session), permissions: permissionsFor(user.role) };
}

// The count goes up in the database itself, so guesses sent all at once are each counted: reading the
// count and writing it back would let a burst of parallel guesses count as one.
async function recordFailure(user, now) {
  const counted = await User.findOneAndUpdate({ _id: user._id }, { $inc: { failedLogins: 1 } }, { new: true, projection: { failedLogins: 1 } });
  const failures = counted?.failedLogins || 0;
  if (failures < MAX_FAILURES) return false;
  await User.updateOne({ _id: user._id }, { $set: { failedLogins: 0, lockedUntil: new Date(now.getTime() + LOCK_MS) } });
  return true;
}

function lockedMessage(user, now) {
  const minutes = Math.max(1, Math.ceil((user.lockedUntil - now) / 60000));
  return `Too many wrong attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

export function createAuthRouter({ config, logger }) {
  const router = express.Router();
  const secure = config.NODE_ENV === "production";
  const key = config.DATA_ENCRYPTION_KEY;

  router.post(
    "/api/auth/login",
    route(async (req, res) => {
      const body = parseBody(z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) }), req);
      const now = new Date();
      // Each try is counted before the password is checked, so a burst of parallel guesses is counted too.
      const device = `login:ip:${req.ip}`;
      const pair = `login:ip:${req.ip}:${body.email}`;
      const [byDevice, byPair] = await Promise.all([countTry(device, { windowMs: TRY_WINDOW_MS, now }), countTry(pair, { windowMs: TRY_WINDOW_MS, now })]);
      if (byPair.count > TRIES_PER_EMAIL || byDevice.count > TRIES_PER_DEVICE) {
        const until = byPair.count > TRIES_PER_EMAIL ? byPair.expiresAt : byDevice.expiresAt;
        if (byDevice.count === TRIES_PER_DEVICE + 1) {
          await raiseAlert({ tenantId: config.TENANT_ID, key: `security:login-device:${req.ip}`, kind: "security", severity: "high", title: "Someone is guessing staff passwords", detail: `Over ${TRIES_PER_DEVICE} sign-in tries in 15 minutes from address ${req.ip}. That address now has to wait. If this was not your team, nothing else is needed: the accounts are safe.`, now }).catch(() => undefined);
        }
        throw httpError(429, `Too many tries from this device. Try again in ${minutesLeft(until, now)} minute${minutesLeft(until, now) === 1 ? "" : "s"}.`, "TOO_MANY_TRIES");
      }
      const user = await User.findOne({ tenantId: config.TENANT_ID, email: body.email });
      if (!user) {
        await burnPasswordCheck(body.password);
        await audit({ req, tenantId: config.TENANT_ID, action: "auth.login_failed", meta: { reason: "unknown_email" }, logger });
        throw httpError(401, "Email or password is wrong.", "INVALID_CREDENTIALS");
      }

      const passwordOk = await verifyPassword(body.password, user.passwordHash);
      if (!passwordOk || user.status !== "active") {
        if (!passwordOk) {
          const counted = await User.findOneAndUpdate({ _id: user._id }, { $inc: { failedLogins: 1 } }, { new: true, projection: { failedLogins: 1 } });
          if (counted?.failedLogins === ALERT_AFTER_WRONG) {
            await raiseAlert({ tenantId: config.TENANT_ID, key: `security:login-account:${user._id}`, kind: "security", severity: "high", title: `Many wrong passwords for ${user.name}`, detail: `${ALERT_AFTER_WRONG} wrong passwords in a row for ${user.email}. The account is not locked; each device has to wait after a few tries. If it was not them, give them a new password in Team.`, now }).catch(() => undefined);
          }
        }
        await audit({ req, actor: user, action: "auth.login_failed", targetType: "user", targetId: user._id, meta: { reason: passwordOk ? "disabled" : "password" }, logger });
        throw httpError(401, "Email or password is wrong.", "INVALID_CREDENTIALS");
      }
      // Locked only by wrong two-step codes, which needs the password: shown only to who knows it.
      if (user.lockedUntil && user.lockedUntil > now) throw httpError(429, lockedMessage(user, now), "LOCKED");
      await Promise.all([forget(pair), giveBack(device)]);

      await User.updateOne({ _id: user._id }, { $set: { failedLogins: 0, lockedUntil: null, lastLoginAt: now } });
      const twoFactorPending = Boolean(user.twoFactor?.enabled);
      const token = await createSession({ user, req, twoFactorPending, now });
      setSessionCookie(res, token, { secure });
      await audit({ req, actor: user, action: "auth.login", targetType: "user", targetId: user._id, logger });
      res.json(meResponse(user, { twoFactorPending }));
    }),
  );

  router.get(
    "/api/auth/me",
    requireAuth({ allowIncomplete: true }),
    route(async (req, res) => res.json(meResponse(req.user, req.authSession))),
  );

  router.post(
    "/api/auth/logout",
    requireAuth({ allowIncomplete: true }),
    route(async (req, res) => {
      await Session.deleteOne({ _id: req.authSession._id });
      clearSessionCookie(res, { secure });
      await audit({ req, action: "auth.logout", targetType: "user", targetId: req.user._id, logger });
      res.json({ ok: true });
    }),
  );

  // Second step of signing in: a code from the authenticator app.
  router.post(
    "/api/auth/2fa/verify",
    requireAuth({ allowIncomplete: true }),
    route(async (req, res) => {
      const { code } = parseBody(z.object({ code: z.string().trim().min(6).max(10) }), req);
      const user = req.user;
      const now = new Date();
      if (!req.authSession.twoFactorPending) return res.json(meResponse(user, req.authSession));
      if (user.lockedUntil && user.lockedUntil > now) throw httpError(429, lockedMessage(user, now), "LOCKED");

      const step = verifyTotp(decryptField(user.twoFactor.secretEnc, key), code, { now: now.getTime(), lastStep: user.twoFactor.lastStep });
      // The step is claimed atomically, so the same code cannot pass twice even in parallel.
      const claimed = step !== null && (await User.updateOne({ _id: user._id, "twoFactor.lastStep": mongoose.trusted({ $lt: step }) }, { $set: { "twoFactor.lastStep": step, failedLogins: 0 } })).modifiedCount === 1;
      if (!claimed) {
        const locked = await recordFailure(user, now);
        await audit({ req, action: "auth.two_factor_failed", targetType: "user", targetId: user._id, logger });
        if (locked) await Session.deleteOne({ _id: req.authSession._id });
        throw httpError(401, "That code is not right. Use the current code from your authenticator app.", "INVALID_CODE");
      }
      await Session.updateOne({ _id: req.authSession._id }, { $set: { twoFactorPending: false } });
      await audit({ req, action: "auth.two_factor_passed", targetType: "user", targetId: user._id, logger });
      res.json(meResponse(user, { twoFactorPending: false }));
    }),
  );

  // Lost phone: a one-time recovery code instead of the app's code.
  router.post(
    "/api/auth/2fa/recovery",
    requireAuth({ allowIncomplete: true }),
    route(async (req, res) => {
      const { code } = parseBody(z.object({ code: z.string().trim().min(6).max(20) }), req);
      const user = req.user;
      if (!req.authSession.twoFactorPending) return res.json(meResponse(user, req.authSession));
      const now = new Date();
      if (user.lockedUntil && user.lockedUntil > now) throw httpError(429, lockedMessage(user, now), "LOCKED");
      const hash = hashRecoveryCode(code);
      const used = (await User.updateOne({ _id: user._id, "twoFactor.recoveryCodeHashes": hash }, { $pull: { "twoFactor.recoveryCodeHashes": hash } })).modifiedCount === 1;
      if (!used) {
        const locked = await recordFailure(user, now);
        await audit({ req, action: "auth.recovery_code_failed", targetType: "user", targetId: user._id, logger });
        if (locked) await Session.deleteOne({ _id: req.authSession._id });
        throw httpError(401, "That recovery code is not right, or was already used.", "INVALID_CODE");
      }
      await Session.updateOne({ _id: req.authSession._id }, { $set: { twoFactorPending: false } });
      await audit({ req, action: "auth.recovery_code_used", targetType: "user", targetId: user._id, logger });
      res.json(meResponse(user, { twoFactorPending: false }));
    }),
  );

  function requireFirstStepDone(req) {
    if (req.authSession.twoFactorPending) throw httpError(403, "Finish signing in first.", "TWO_FACTOR_REQUIRED");
  }

  router.post(
    "/api/auth/password",
    requireAuth({ allowIncomplete: true }),
    route(async (req, res) => {
      requireFirstStepDone(req);
      const body = parseBody(z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().max(200) }), req);
      const user = req.user;
      if (!(await verifyPassword(body.currentPassword, user.passwordHash))) throw httpError(400, "The current password is not right.", "INVALID_PASSWORD");
      const problem = passwordProblem(body.newPassword);
      if (problem) throw httpError(400, problem, "WEAK_PASSWORD");
      if (body.newPassword === body.currentPassword) throw httpError(400, "Choose a password different from the current one.", "SAME_PASSWORD");
      await User.updateOne({ _id: user._id }, { $set: { passwordHash: await hashPassword(body.newPassword), mustChangePassword: false } });
      // Every other signed-in browser of this person is signed out.
      await Session.deleteMany({ userId: user._id, _id: mongoose.trusted({ $ne: req.authSession._id }) });
      await audit({ req, action: "auth.password_changed", targetType: "user", targetId: user._id, logger });
      const fresh = await User.findById(user._id);
      res.json(meResponse(fresh, req.authSession));
    }),
  );

  // Turning on two-step login: 1) setup returns a secret for the authenticator app, 2) enable checks a code.
  router.post(
    "/api/auth/2fa/setup",
    requireAuth({ allowIncomplete: true }),
    route(async (req, res) => {
      requireFirstStepDone(req);
      if (req.user.mustChangePassword) throw httpError(403, "Change your temporary password first.", "PASSWORD_CHANGE_REQUIRED");
      if (req.user.twoFactor?.enabled) throw httpError(409, "Two-step login is already on.", "ALREADY_ENABLED");
      const secret = generateTotpSecret();
      await User.updateOne({ _id: req.user._id }, { $set: { "twoFactor.pendingSecretEnc": encryptField(secret, key) } });
      res.json({ secret, otpauthUrl: otpauthUrl({ secret, account: req.user.email, issuer: (await getSettings(config.TENANT_ID)).brandName }) });
    }),
  );

  router.post(
    "/api/auth/2fa/enable",
    requireAuth({ allowIncomplete: true }),
    route(async (req, res) => {
      requireFirstStepDone(req);
      const { code } = parseBody(z.object({ code: z.string().trim().min(6).max(10) }), req);
      const user = req.user;
      if (user.twoFactor?.enabled) throw httpError(409, "Two-step login is already on.", "ALREADY_ENABLED");
      if (!user.twoFactor?.pendingSecretEnc) throw httpError(400, "Start the setup again.", "NO_SETUP");
      const secret = decryptField(user.twoFactor.pendingSecretEnc, key);
      const step = verifyTotp(secret, code);
      if (step === null) throw httpError(400, "That code is not right. Check the time on your phone and try the current code.", "INVALID_CODE");
      const recoveryCodes = generateRecoveryCodes();
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            "twoFactor.enabled": true,
            "twoFactor.secretEnc": encryptField(secret, key),
            "twoFactor.pendingSecretEnc": "",
            "twoFactor.lastStep": step,
            "twoFactor.recoveryCodeHashes": recoveryCodes.map(hashRecoveryCode),
          },
        },
      );
      await audit({ req, action: "auth.two_factor_enabled", targetType: "user", targetId: user._id, logger });
      const fresh = await User.findById(user._id);
      // Recovery codes are shown once, here, and never again.
      res.json({ ...meResponse(fresh, req.authSession), recoveryCodes });
    }),
  );

  // My account > Signed-in devices: this person's own sessions, and signing out any of them.
  const device = (agent) => {
    const ua = String(agent || "");
    const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
    const system = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Windows/.test(ua) ? "Windows computer" : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux computer" : "Unknown device";
    return `${browser} on ${system}`;
  };
  router.get(
    "/api/auth/sessions",
    requireAuth(),
    route(async (req, res) => {
      const rows = await Session.find({ userId: req.user._id, expiresAt: mongoose.trusted({ $gt: new Date() }) }).sort({ lastSeenAt: -1 }).limit(50).lean();
      res.json({
        sessions: rows.map((row) => ({ id: row._id, device: device(row.userAgent), ip: row.ip, signedInAt: row.createdAt, lastSeenAt: row.lastSeenAt, current: String(row._id) === String(req.authSession._id) })),
      });
    }),
  );
  router.delete(
    "/api/auth/sessions/:id",
    requireAuth(),
    route(async (req, res) => {
      if (!/^[0-9a-f]{24}$/i.test(req.params.id)) throw httpError(404, "Not found.", "NOT_FOUND");
      if (String(req.params.id) === String(req.authSession._id)) throw httpError(409, "To sign out this device, use Sign out.", "CURRENT_SESSION");
      const gone = await Session.deleteOne({ _id: req.params.id, userId: req.user._id });
      if (!gone.deletedCount) throw httpError(404, "Not found.", "NOT_FOUND");
      await audit({ req, action: "auth.sessions_ended", targetType: "user", targetId: req.user._id, meta: { others: false }, logger });
      res.json({ ok: true });
    }),
  );
  router.post(
    "/api/auth/sessions/sign-out-others",
    requireAuth(),
    route(async (req, res) => {
      const gone = await Session.deleteMany({ userId: req.user._id, _id: mongoose.trusted({ $ne: req.authSession._id }) });
      await audit({ req, action: "auth.sessions_ended", targetType: "user", targetId: req.user._id, meta: { others: true, count: gone.deletedCount }, logger });
      res.json({ ended: gone.deletedCount });
    }),
  );

  return router;
}
