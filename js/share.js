import { sanitizePads, VIDEO_ID_RE } from "./utils.js";
import { STEPS_PER_BAR, sanitizeSequence } from "./sequencer.js";

const EXPORT_VERSION = 3;

function bytesToBase64Url(bytes) {
  let t = "";
  bytes.forEach((r) => {
    t += String.fromCharCode(r);
  });
  return btoa(t).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlToBytes(e) {
  const t = e.replaceAll("-", "+").replaceAll("_", "/");
  const r = atob(t.padEnd(t.length + ((4 - (t.length % 4)) % 4), "="));
  return Uint8Array.from(r, (n) => n.charCodeAt(0));
}

function encodeJson(e) {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(e)));
}

function decodeJson(e) {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(e)));
}

/**
 * Compact share payload.
 * Unlocked: [timestamp, slice, rate, label]
 * Locked:   [timestamp, slice, rate, label, videoId, trackTitle?]
 * A pad with its own cut length or a loop goes on: [..., videoId or "", trackTitle or "", length or null, loop?]
 */
function encodeSharePayload(e) {
  const t = e.map((r) => {
    const row = [Math.round(r.timestamp * 1e3) / 1e3, r.slice ?? null, r.rate ?? 1, r.label];
    if (r.locked && typeof r.videoId === "string" && VIDEO_ID_RE.test(r.videoId)) {
      row.push(r.videoId);
      if (r.trackTitle) row.push(String(r.trackTitle).slice(0, 80));
    }
    if (r.length || r.loop) {
      while (row.length < 6) row.push("");
      row.push(r.length ?? null);
      if (r.loop) row.push(1);
    }
    return row;
  });
  return encodeJson(t);
}

function decodeSharePayload(e) {
  try {
    const t = decodeJson(e);
    return Array.isArray(t)
      ? sanitizePads(
          t.map((r) => {
            if (!Array.isArray(r)) return {};
            const [n, o, a, c, videoId, trackTitle, length, loop] = r;
            const locked = typeof videoId === "string" && VIDEO_ID_RE.test(videoId);
            return {
              timestamp: n,
              slice: o,
              length,
              loop,
              rate: a,
              label: c,
              videoId: locked ? videoId : "",
              trackTitle: locked && typeof trackTitle === "string" ? trackTitle : "",
              locked,
            };
          }),
        )
      : null;
  } catch {
    return null;
  }
}

function encodePatternRow(e) {
  let t = "";
  for (let r = 0; r < e.length; r += 4) {
    const n = (e[r] ? 8 : 0) | (e[r + 1] ? 4 : 0) | (e[r + 2] ? 2 : 0) | (e[r + 3] ? 1 : 0);
    t += n.toString(16);
  }
  return t;
}

function decodePatternRow(e, t) {
  const r = new Array(t).fill(0);
  if (typeof e !== "string") return r;
  for (let n = 0; n < t; n += 1) {
    const o = parseInt(e[n >> 2] ?? "0", 16) || 0;
    r[n] = (o >> (3 - (n & 3))) & 1;
  }
  return r;
}

function encodeSequencePayload(e) {
  return encodeJson([e.bpm, e.swing, e.bars, e.pattern.map(encodePatternRow)]);
}

function decodeSequencePayload(e) {
  try {
    const t = decodeJson(e);
    if (!Array.isArray(t)) return null;
    const [r, n, o, a] = t;
    const c = (Number(o) || 1) * STEPS_PER_BAR;
    return sanitizeSequence({
      bpm: r,
      swing: n,
      bars: o,
      pattern: Array.isArray(a) ? a.map((d) => decodePatternRow(d, c)) : [],
    });
  } catch {
    return null;
  }
}

function buildShareHash(e, t, r) {
  const n = `#v=${e}&p=${encodeSharePayload(t)}`;
  return r ? `${n}&s=${encodeSequencePayload(r)}` : n;
}

function parseShareHash(e) {
  if (!e || e.length < 2) return null;
  const t = new URLSearchParams(e.slice(1));
  const r = t.get("v") || "";
  if (!VIDEO_ID_RE.test(r)) return null;
  const n = t.get("p");
  const o = t.get("s");
  const pads = n ? decodeSharePayload(n) : null;
  return {
    videoId: r,
    pads,
    sequence: o ? decodeSequencePayload(o) : null,
    hasLocked: Boolean(pads?.some((pad) => pad.locked && pad.videoId)),
  };
}

function buildExportPayload(e, t, r) {
  return {
    app: "yt-mpc",
    version: EXPORT_VERSION,
    videoId: e,
    pads: t.map((pad) =>
      pad.locked && pad.videoId
        ? pad
        : { ...pad, videoId: "", trackTitle: "", locked: false },
    ),
    sequence: r,
  };
}

function parseImportPayload(e) {
  const rawPads = Array.isArray(e) ? e : e?.pads;
  // Legacy Multi exports used videoId without locked — promote those to locked.
  let prepared = rawPads;
  if (Array.isArray(rawPads) && e?.multiTrack === true) {
    prepared = rawPads.map((pad) => {
      if (!pad || typeof pad !== "object") return pad;
      if (pad.locked) return pad;
      const vid = typeof pad.videoId === "string" ? pad.videoId.trim() : "";
      return vid ? { ...pad, locked: true } : pad;
    });
  }
  const t = sanitizePads(prepared);
  if (!t) return null;
  const r = typeof e?.videoId === "string" && VIDEO_ID_RE.test(e.videoId) ? e.videoId : "";
  const hasLocked = t.some((pad) => pad.locked && pad.videoId);
  return {
    pads: t,
    videoId: r,
    sequence: sanitizeSequence(e?.sequence),
    hasLocked,
  };
}

export {
  EXPORT_VERSION,
  buildExportPayload,
  buildShareHash,
  decodeSequencePayload,
  decodeSharePayload,
  encodeSequencePayload,
  encodeSharePayload,
  parseImportPayload,
  parseShareHash,
};
