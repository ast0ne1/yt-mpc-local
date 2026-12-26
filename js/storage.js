import { sanitizePads, VIDEO_ID_RE } from "./utils.js";
import { sanitizeSequence } from "./sequencer.js";
import { sanitizeCuts } from "./cuts-core.js";

const THEME_KEY = "yt-mpc:theme";
const MOBILE_NOTICE_KEY = "yt-mpc:mobile-notice-dismissed";
const PAD_FLIP_KEY = "yt-mpc:smc-pad-flip";
const PAD_LIGHTS_KEY = "yt-mpc:smc-pad-lights";
const LOCKED_PADS_KEY = "yt-mpc:pads:locked";

function padsKey(videoId) {
  return `yt-mpc:pads:${videoId}`;
}

function seqKey(videoId) {
  return `yt-mpc:seq:${videoId}`;
}

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore quota / private mode */
  }
}

function loadTheme() {
  return read(THEME_KEY);
}

function saveTheme(theme) {
  write(THEME_KEY, theme);
}

function loadMobileNoticeDismissed() {
  return read(MOBILE_NOTICE_KEY) === "1";
}

function saveMobileNoticeDismissed() {
  write(MOBILE_NOTICE_KEY, "1");
}

/** Whether the SMC-PAD's rows are turned around to match the screen. */
function loadPadFlip() {
  return read(PAD_FLIP_KEY) === "1";
}

function savePadFlip(on) {
  write(PAD_FLIP_KEY, on ? "1" : "0");
}

function loadPadLights() {
  return read(PAD_LIGHTS_KEY) === "1";
}

function savePadLights(on) {
  write(PAD_LIGHTS_KEY, on ? "1" : "0");
}

function savePads(videoId, pads) {
  if (videoId) write(padsKey(videoId), JSON.stringify(pads));
}

function loadSavedPads(videoId) {
  try {
    const raw = read(padsKey(videoId));
    return raw ? sanitizePads(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveSequence(videoId, sequence) {
  if (videoId) write(seqKey(videoId), JSON.stringify(sequence));
}

function loadSequence(videoId) {
  try {
    const raw = read(seqKey(videoId));
    return raw ? sanitizeSequence(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Cuts that aren't on a pad yet, per video. */
function saveCuts(videoId, cuts) {
  if (videoId) write(`yt-mpc:cuts:${videoId}`, JSON.stringify(cuts.map(({ start, length, loop }) => ({ start, length, loop }))));
}

function loadCuts(videoId) {
  try {
    return sanitizeCuts(JSON.parse(read(`yt-mpc:cuts:${videoId}`)));
  } catch {
    return [];
  }
}

/** Persist only locked pads (sparse list) so they survive track switches + reload. */
function saveLockedOverlay(pads) {
  if (!Array.isArray(pads)) return;
  const locked = pads
    .map((pad, index) => {
      if (!pad?.locked || !pad.videoId) return null;
      return {
        index,
        label: pad.label,
        timestamp: pad.timestamp,
        slice: pad.slice,
        length: pad.length ?? null,
        loop: Boolean(pad.loop),
        rate: pad.rate,
        colorIndex: pad.colorIndex,
        videoId: pad.videoId,
        trackTitle: pad.trackTitle || "",
        locked: true,
      };
    })
    .filter(Boolean);
  write(LOCKED_PADS_KEY, JSON.stringify(locked));
}

/**
 * @returns {Array<{ index: number } & object> | null}
 */
function loadLockedOverlay() {
  try {
    const raw = read(LOCKED_PADS_KEY);
    if (!raw) return null;
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return null;
    return list.filter(
      (row) =>
        row &&
        Number.isInteger(row.index) &&
        row.index >= 0 &&
        row.index < 16 &&
        typeof row.videoId === "string" &&
        VIDEO_ID_RE.test(row.videoId),
    );
  } catch {
    return null;
  }
}

/** Drop leftover Multi-mode keys from earlier builds. */
function clearLegacyMultiKeys() {
  try {
    const doomed = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && /yt-mpc:.*multi/i.test(key)) doomed.push(key);
    }
    doomed.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* ignore */
  }
}

export {
  loadPadFlip,
  savePadFlip,
  loadPadLights,
  savePadLights,
  clearLegacyMultiKeys,
  loadCuts,
  loadLockedOverlay,
  loadMobileNoticeDismissed,
  loadSavedPads,
  loadSequence,
  loadTheme,
  saveCuts,
  saveLockedOverlay,
  saveMobileNoticeDismissed,
  savePads,
  saveSequence,
  saveTheme,
};
