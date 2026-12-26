import { sanitizeLength } from "./cuts-core.js";

const KEY_BINDINGS = ["1", "2", "3", "4", "q", "w", "e", "r", "a", "s", "d", "f", "z", "x", "c", "v"];
const PAD_COUNT = 16;
const SLICE_VALUES = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 2, 3, 4, 5, 6, 7, 8];
const SLICE_LABELS = ["Off", "0.1s", "0.2s", "0.3s", "0.4s", "0.5s", "0.6s", "0.7s", "0.8s", "0.9s", "1s", "2s", "3s", "4s", "5s", "6s", "7s", "8s"];
const RATE_VALUES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
const MAX_LABEL_LENGTH = 24;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const PLAYLIST_ID_RE = /^[a-zA-Z0-9_-]{10,}$/;

function createDefaultPads() {
  return Array.from({ length: 16 }, (_, e) => ({
    id: e,
    label: `Pad ${e + 1}`,
    timestamp: 0,
    keyBinding: KEY_BINDINGS[e],
    colorIndex: e % 4,
    slice: null,
    length: null,
    loop: false,
    rate: 1,
    videoId: "",
    trackTitle: "",
    locked: false,
  }));
}

function sanitizePads(r) {
  if (!Array.isArray(r) || r.length !== 16) return null;
  const e = createDefaultPads();
  return r.map((n, s) => {
    const t = n && typeof n === "object" ? n : {};
    const i = Number(t.timestamp);
    const a = t.slice === null || t.slice === undefined ? null : Number(t.slice);
    const o = Number(t.rate);
    const vid = typeof t.videoId === "string" ? t.videoId.trim() : "";
    const title = typeof t.trackTitle === "string" ? t.trackTitle.trim() : "";
    const locked = Boolean(t.locked) && VIDEO_ID_RE.test(vid);
    return {
      ...e[s],
      label: typeof t.label === "string" && t.label.trim() ? t.label.trim().slice(0, MAX_LABEL_LENGTH) : e[s].label,
      timestamp: Number.isFinite(i) && i >= 0 ? i : 0,
      slice: a !== null && SLICE_VALUES.includes(a) ? a : null,
      length: sanitizeLength(t.length),
      loop: Boolean(t.loop),
      rate: RATE_VALUES.includes(o) ? o : 1,
      videoId: locked ? vid : "",
      trackTitle: locked && title ? title.slice(0, 80) : "",
      locked,
    };
  });
}

/** @returns {{ videoId: string, playlistId: string }} */
function parseYouTubeInput(input) {
  const raw = String(input || "").trim();
  if (!raw) return { videoId: "", playlistId: "" };
  if (VIDEO_ID_RE.test(raw)) return { videoId: raw, playlistId: "" };
  if (PLAYLIST_ID_RE.test(raw) && raw.startsWith("PL")) return { videoId: "", playlistId: raw };

  try {
    const href = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) ? raw : `https://${raw}`;
    const url = new URL(href);
    const playlistId = PLAYLIST_ID_RE.test(url.searchParams.get("list") || "")
      ? url.searchParams.get("list")
      : "";

    let videoId = "";
    if (url.searchParams.has("v")) {
      videoId = url.searchParams.get("v") || "";
    } else if (url.hostname.includes("youtu.be")) {
      videoId = url.pathname.split("/").filter(Boolean)[0] || "";
    } else {
      const parts = url.pathname.split("/").filter(Boolean);
      const idx = parts.findIndex((t) => ["embed", "shorts", "live"].includes(t));
      if (idx >= 0) videoId = parts[idx + 1] || "";
    }

    return {
      videoId: VIDEO_ID_RE.test(videoId) ? videoId : "",
      playlistId: playlistId || "",
    };
  } catch {
    return { videoId: "", playlistId: "" };
  }
}

function parseYouTubeId(input) {
  return parseYouTubeInput(input).videoId;
}

function parseTimestamp(r) {
  const e = r.trim();
  if (!e) return Number.NaN;
  if (!e.includes(":")) {
    const t = Number(e);
    return Number.isFinite(t) && t >= 0 ? t : Number.NaN;
  }
  const n = e.split(":");
  if (n.length > 3) return Number.NaN;
  const s = n.map((t) => (t.trim() === "" ? Number.NaN : Number(t)));
  if (s.some((t) => !Number.isFinite(t) || t < 0) || s.slice(0, -1).some((t) => !Number.isInteger(t)) || s.slice(1).some((t) => t >= 60)) {
    return Number.NaN;
  }
  return s.reduce((t, i) => t * 60 + i, 0);
}

function formatTimestamp(r, e = true) {
  const n = Math.max(0, Math.round((Number(r) || 0) * 1e3));
  const s = Math.floor(n / 6e4);
  const t = Math.floor(n / 1e3) % 60;
  const i = n % 1e3;
  const a = `${String(s).padStart(2, "0")}:${String(t).padStart(2, "0")}`;
  return e ? `${a}.${String(i).padStart(3, "0")}` : a;
}

function clampTime(r, e) {
  if (!Number.isFinite(r)) return 0;
  const n = e ? Math.min(e, Math.max(0, r)) : Math.max(0, r);
  return Math.round(n * 1e3) / 1e3;
}

export {
  KEY_BINDINGS,
  MAX_LABEL_LENGTH,
  PAD_COUNT,
  RATE_VALUES,
  SLICE_LABELS,
  SLICE_VALUES,
  VIDEO_ID_RE,
  clampTime,
  createDefaultPads,
  formatTimestamp,
  parseTimestamp,
  parseYouTubeId,
  parseYouTubeInput,
  sanitizePads,
};
