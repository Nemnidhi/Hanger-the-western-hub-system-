import { clientFromConfig } from "./whatsapp/client.js";
import { razorpayFromConfig } from "./payments/razorpay.js";
import { smsFromConfig } from "./sms/msg91.js";
import { shiprocketFromConfig } from "./shipping/shiprocket.js";
import { copywriterFromConfig } from "./studio/copywriter.js";
import { cutoutFromConfig, photoroomFromConfig } from "./studio/photoroom.js";
import { geminiFromConfig } from "./studio/gemini.js";
import { matcherFromConfig } from "./instagram/matcher.js";
import { createStandInCopywriter, createStandInGemini, createStandInImages } from "./studio/standIn.js";

/** The outside services, built once per process from the settings. Tests pass a stand-in fetch. */
export function createServices(config, { fetchImpl } = {}) {
  return {
    fetchImpl: fetchImpl || fetch,
    client: clientFromConfig(config, fetchImpl),
    razorpay: razorpayFromConfig(config, fetchImpl),
    sms: smsFromConfig(config, fetchImpl),
    courier: shiprocketFromConfig(config, fetchImpl),
    // Photo studio: Photoroom for photos, Claude for write-ups; the stand-in only in development.
    studioImages: photoroomFromConfig(config, fetchImpl) || (config.STUDIO_STAND_IN ? createStandInImages() : null),
    copywriter: copywriterFromConfig(config, fetchImpl) || (config.STUDIO_STAND_IN ? createStandInCopywriter() : null),
    // The cheaper routes: Photoroom's cut-out for the white and backdrop photos, Gemini for model photos.
    studioCutout: cutoutFromConfig(config, fetchImpl),
    studioGemini: geminiFromConfig(config, fetchImpl) || (config.STUDIO_STAND_IN && config.STUDIO_STAND_IN_GEMINI ? createStandInGemini() : null),
    // Finds our pieces in a photo she sends on Instagram (a screenshot of a reel), and in reel covers.
    photoMatcher: matcherFromConfig(config, fetchImpl),
  };
}
