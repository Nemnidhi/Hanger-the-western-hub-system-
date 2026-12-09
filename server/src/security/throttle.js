import mongoose from "mongoose";
import { Throttle } from "../models/index.js";

/**
 * Counts one try against `key` and returns { count, expiresAt }. The count lives for `windowMs` from
 * the first try; the update is one database step, so tries sent all at once are each counted.
 */
export async function countTry(key, { windowMs, now = new Date() }) {
  const end = new Date(now.getTime() + windowMs);
  const live = { $gt: ["$expiresAt", now] };
  const result = await Throttle.collection.findOneAndUpdate(
    { key },
    [{ $set: { key, count: { $cond: [live, { $add: ["$count", 1] }, 1] }, expiresAt: { $cond: [live, "$expiresAt", end] } } }],
    { upsert: true, returnDocument: "after" },
  );
  const doc = result && "value" in result && !("count" in result) ? result.value : result;
  return { count: doc?.count || 1, expiresAt: doc?.expiresAt || end };
}

/** Takes one try back (a sign-in that worked should not use up the device's allowance). */
export async function giveBack(key) {
  await Throttle.updateOne({ key, count: mongoose.trusted({ $gt: 0 }) }, { $inc: { count: -1 } });
}

export async function forget(key) {
  await Throttle.deleteOne({ key });
}

export const minutesLeft = (expiresAt, now = new Date()) => Math.max(1, Math.ceil((new Date(expiresAt) - now) / 60000));
