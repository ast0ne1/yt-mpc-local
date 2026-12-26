import {
  KEY_BINDINGS,
  PAD_COUNT,
  SLICE_VALUES,
  SLICE_LABELS,
  createDefaultPads,
  parseYouTubeInput,
  formatTimestamp,
} from "./js/utils.js";
import {
  loadTheme,
  saveTheme,
  loadMobileNoticeDismissed,
  saveMobileNoticeDismissed,
  savePads,
  loadSavedPads,
  saveSequence,
  loadSequence,
  saveLockedOverlay,
  loadLockedOverlay,
  clearLegacyMultiKeys,
  loadCuts,
  saveCuts,
  loadPadFlip,
  savePadFlip,
  loadPadLights,
  savePadLights,
} from "./js/storage.js";
import { createPool, POOL_SIZE, SCOUT_INDEX } from "./js/pool.js";
import { createMidi, padForNote } from "./js/midi.js";
import { createPadSetup } from "./js/pad-setup.js";
import { defaultSequence } from "./js/sequencer.js";
import { createPadEditor } from "./js/editor.js";
import { createSequencerUi } from "./js/seq-ui.js";
import { createKitIo } from "./js/kit-io.js";
import { track, trackOnce, installErrorTracking } from "./js/analytics.js";
import { DEMO_KIT_HASH } from "./js/demo.js";
import { createPlaylistUi } from "./js/playlist-ui.js";
import { createPlaylistEnricher } from "./js/playlist-enrich.js";
import { createSampler } from "./js/sampler.js";
import { createSamplerUi } from "./js/sampler-ui.js";
import { createCutsUi } from "./js/cuts-ui.js";
import { padSeconds, sanitizeLength } from "./js/cuts-core.js";

const THEMES = ["2000xl", "modern", "sample"];
const DEFAULT_VIDEO = "UYIAfiVGluk";
const PLAYBACK_QUALITY = "small";
const DURATION_POLL_MS = 250;
const DURATION_POLL_MAX = 40;
const PLAYLIST_POLL_MS = 300;
const PLAYLIST_POLL_MAX = 40;

const state = {
  playerReady: false,
  videoId: "",
  // The video whose pads and cuts are on screen.
  loadedVideoId: "",
  duration: 0,
  selectedPad: 0,
  pads: createDefaultPads(),
  // Hand-made cuts for this video that aren't on a pad yet.
  cuts: [],
  apiFailed: false,
  apiTimeout: null,
  durationPollTimer: null,
  durationPollTries: 0,
  undoSnapshot: null,
  pendingPads: null,
  pendingSequence: null,
  pendingVideoId: "",
  pendingAutoLoad: false,
  midiEnabled: false,
  savePadsTimer: null,
  playlistId: "",
  playlistItems: [],
  playlistIndex: -1,
  playlistOpen: false,
  playlistPollTimer: null,
  playlistPollTries: 0,
  skipPlaylistDiscovery: false,
  pendingLockedKit: false,
};

const els = {};
let padEditor = null;
let seqUi = null;
let kitIo = null;
let playlistUi = null;
let playlistEnricher = null;
let cutsUi = null;

const pool = createPool({
  playbackQuality: PLAYBACK_QUALITY,
  getVideoId: () => state.videoId,
  onPrimaryReady: onPrimaryReady,
  onStateChange: onPlayerStateChange,
  onError: onPlayerError,
  onSlotCleared: refreshPadActive,
});

// Recorded pads sit on top of the YouTube bank, which stays untouched underneath.
const sampler = createSampler({
  onChange: onSamplerChange,
  onActive: () => refreshPadActive(),
  onError: setStatus,
});
let samplerUi = null;

let padSetup = null;
const midi = createMidi({
  onNote: onMidiNote,
  onStatus: setStatus,
  onTakenOver: () => {
    state.midiEnabled = false;
    els.midiBtn.setAttribute("aria-pressed", "false");
    padSetup?.updateLights();
  },
});

window.onYouTubeIframeAPIReady = () => {
  if (!pool.entries.length) {
    clearTimeout(state.apiTimeout);
    pool.initAll();
  }
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}

function boot() {
  installErrorTracking();
  cacheElements();
  createPoolSlots();
  applyStoredTheme();
  bindThemeButtons();

  padEditor = createPadEditor({
    state,
    els,
    setStatus,
    savePads: scheduleSavePads,
    updatePadContent,
    snapshotForUndo,
    onPadMutate: null,
  });

  seqUi = createSequencerUi({
    els,
    getPads: () => state.pads,
    isReady: () => (state.playerReady && !!state.videoId) || sampler.any(),
    triggerPad,
    selectPad,
    setStatus,
    persist: (seq) => saveSequence(state.videoId, seq),
  });

  kitIo = createKitIo({
    state,
    els,
    setStatus,
    snapshotForUndo,
    savePads: scheduleSavePads,
    renderPads,
    updateEditor: () => padEditor.update(),
    clampAllPads: () => padEditor.clampAllPads(),
    loadVideoFromInput: loadFromInput,
    getSequence: () => seqUi.current(),
    applySequence: (seq) => seqUi.apply(seq),
    persistSequence: saveSequence,
  });

  playlistUi = createPlaylistUi({
    els,
    onToggle: togglePlaylistDrawer,
    onSelectTrack: selectPlaylistTrack,
  });

  playlistEnricher = createPlaylistEnricher({
    getScout: () => pool.getScout(),
    getScoutVideoData: () => pool.getSlotVideoData(SCOUT_INDEX),
    playbackQuality: PLAYBACK_QUALITY,
    onTitle: applyDiscoveredTrackTitle,
  });

  clearLegacyMultiKeys();
  kitIo.applyShareHash();
  maybeShowMobileNotice();
  maybePrefillDefaultUrl();
  // Local locks only when not opening a shared/imported kit.
  if (!state.pendingPads) restoreLockedOverlayIntoState();
  renderPads();
  padEditor.update();
  seqUi.buildGrid();
  bindGlobalEvents();
  padEditor.bindEvents();
  seqUi.bindEvents();
  kitIo.bindEvents();
  playlistUi.bindEvents();
  padSetup = createPadSetup({
    getPads: () => state.pads,
    getFlip: loadPadFlip,
    setFlip: savePadFlip,
    getLights: loadPadLights,
    setLights: savePadLights,
    // Another tab may be using the pad when MIDI is off here, so leave its lights alone.
    getPlaying: () => (state.midiEnabled ? state.pads.map((_, i) => i).filter(isPadActive) : []),
  });
  padSetup.bindEvents();
  samplerUi = createSamplerUi({
    sampler,
    getPads: () => state.pads,
    getSelected: () => state.selectedPad,
    onPick: (index) => {
      triggerPad(index);
      selectPad(index);
    },
  });
  samplerUi.bindEvents();
  cutsUi = createCutsUi({
    state,
    pool,
    setStatus,
    snapshotForUndo,
    savePads: scheduleSavePads,
    setPadLoop,
    silencePad,
    refreshPads: () => {
      updatePadContent();
      padEditor.update();
    },
    sampler,
    globalSlice: globalSliceSeconds,
  });
  cutsUi.bindEvents();
  sampler.restore().catch(() => setStatus("Couldn't load your recordings from this browser"));
  updateSliceReadout();
  waitForYouTubeApi();
  syncPlaylistChrome();
}

function maybePrefillDefaultUrl() {
  if (state.pendingAutoLoad || els.youtubeUrl.value.trim()) return;
  els.youtubeUrl.value = DEFAULT_VIDEO;
  state.pendingAutoLoad = true;
}

function maybeShowMobileNotice() {
  const coarse = window.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches ?? false;
  if (!coarse || loadMobileNoticeDismissed()) return;
  els.mobileNotice.hidden = false;
  els.mobileNoticeClose.addEventListener(
    "click",
    () => {
      els.mobileNotice.hidden = true;
      saveMobileNoticeDismissed();
    },
    { once: true },
  );
}

function createPoolSlots() {
  const frame = document.querySelector(".player-frame");
  for (let i = 1; i < POOL_SIZE; i += 1) {
    const slot = document.createElement("div");
    slot.id = `player-pool-${i}`;
    slot.className = "player-pool-slot";
    frame.append(slot);
  }
}

function cacheElements() {
  Object.assign(els, {
    form: document.querySelector("#load-form"),
    youtubeUrl: document.querySelector("#youtube-url"),
    demoBtn: document.querySelector("#demo-btn"),
    videoStatus: document.querySelector("#video-status"),
    durationStatus: document.querySelector("#duration-status"),
    padGrid: document.querySelector("#pad-grid"),
    editorPadTitle: document.querySelector("#editor-pad-title"),
    selectedPadLabel: document.querySelector("#selected-pad-label"),
    selectedTimeLabel: document.querySelector("#selected-time-label"),
    timestampInput: document.querySelector("#timestamp-input"),
    randomizeBtn: document.querySelector("#randomize-btn"),
    resetBtn: document.querySelector("#reset-btn"),
    sliceLength: document.querySelector("#slice-length"),
    sliceLengthReadout: document.querySelector("#slice-length-readout"),
    timeline: document.querySelector("#timeline"),
    timelineMarkers: document.querySelector("#timeline-markers"),
    timelineHandle: document.querySelector("#timeline-handle"),
    playerError: document.querySelector("#player-error"),
    timestampJog: document.querySelector("#timestamp-jog"),
    themeButtons: document.querySelectorAll("[data-theme-option]"),
    padNameInput: document.querySelector("#pad-name-input"),
    padSliceSelect: document.querySelector("#pad-slice-select"),
    padRateSelect: document.querySelector("#pad-rate-select"),
    undoBtn: document.querySelector("#undo-btn"),
    shareBtn: document.querySelector("#share-btn"),
    exportBtn: document.querySelector("#export-btn"),
    importBtn: document.querySelector("#import-btn"),
    importFile: document.querySelector("#import-file"),
    midiBtn: document.querySelector("#midi-btn"),
    padLoopBtn: document.querySelector("#pad-loop-btn"),
    padLockBtn: document.querySelector("#pad-lock-btn"),
    seqBtn: document.querySelector("#seq-btn"),
    seqPanel: document.querySelector("#seq-panel"),
    seqPlayBtn: document.querySelector("#seq-play-btn"),
    seqRecordBtn: document.querySelector("#seq-record-btn"),
    seqBpmInput: document.querySelector("#seq-bpm"),
    seqSwingInput: document.querySelector("#seq-swing"),
    seqBarsSelect: document.querySelector("#seq-bars"),
    seqClearBtn: document.querySelector("#seq-clear-btn"),
    seqGrid: document.querySelector("#seq-grid"),
    mobileNotice: document.querySelector("#mobile-notice"),
    mobileNoticeClose: document.querySelector("#mobile-notice-close"),
    playlistBadge: document.querySelector("#playlist-badge"),
    playlistEdge: document.querySelector("#playlist-edge"),
    playlistDrawer: document.querySelector("#playlist-drawer"),
    playlistList: document.querySelector("#playlist-list"),
    chassis: document.querySelector(".chassis"),
    padTrackLabel: document.querySelector("#pad-track-label"),
  });
  els.padButtons = [];
  els.timelineMarkerEls = [];
  els.seqCells = [];
  els.seqRowLabels = [];
}

function applyStoredTheme() {
  const saved = loadTheme();
  setTheme(THEMES.includes(saved) ? saved : THEMES[0]);
}

function setTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  saveTheme(theme);
  els.themeButtons?.forEach((btn) => {
    btn.setAttribute("aria-checked", String(btn.dataset.themeOption === theme));
  });
}

function bindThemeButtons() {
  els.themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => setTheme(btn.dataset.themeOption));
  });
}

function waitForYouTubeApi() {
  if (window.YT?.Player) {
    window.onYouTubeIframeAPIReady();
    return;
  }
  const script = document.querySelector("script[src*='youtube.com/iframe_api']");
  if (!script) {
    markApiFailed();
    return;
  }
  script.addEventListener("error", markApiFailed);
  state.apiTimeout = setTimeout(() => {
    if (!state.playerReady) markApiFailed();
  }, 8000);
}

function markApiFailed() {
  state.apiFailed = true;
  clearTimeout(state.apiTimeout);
  setStatus("YouTube unreachable");
  showPlayerError("YouTube could not be reached from this browser or network.");
}

function showPlayerError(message) {
  if (!els.playerError) return;
  els.playerError.hidden = false;
  els.playerError.textContent = message;
}

function clearPlayerError() {
  if (!els.playerError) return;
  els.playerError.hidden = true;
  els.playerError.textContent = "";
}

function bindGlobalEvents() {
  els.form.addEventListener("submit", (e) => {
    e.preventDefault();
    loadFromInput();
  });

  if (DEMO_KIT_HASH) {
    els.demoBtn.hidden = false;
    els.demoBtn.closest(".url-row").classList.add("has-demo");
    els.demoBtn.addEventListener("click", () => {
      track("demo-loaded");
      kitIo.loadKitFromHash(DEMO_KIT_HASH);
    });
  }

  els.randomizeBtn.addEventListener("click", () => randomizePads(true));
  els.resetBtn.addEventListener("click", resetPads);
  els.undoBtn.addEventListener("click", undoPads);
  els.midiBtn.addEventListener("click", toggleMidi);
  els.padLockBtn?.addEventListener("click", togglePadLock);
  els.padLoopBtn.addEventListener("click", () => setPadLoop(state.selectedPad, !state.pads[state.selectedPad].loop));
  els.sliceLength.addEventListener("input", updateSliceReadout);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("pagehide", flushSavePads);
  window.addEventListener("pagehide", () => sampler.flush());
  document.addEventListener("pointerdown", sampler.wake, true);
  document.addEventListener("keydown", sampler.wake, true);
}

function clearPlaylistState() {
  clearTimeout(state.playlistPollTimer);
  state.playlistPollTimer = null;
  state.playlistPollTries = 0;
  state.playlistId = "";
  state.playlistItems = [];
  state.playlistIndex = -1;
  state.playlistOpen = false;
  state.skipPlaylistDiscovery = false;
  playlistEnricher?.stop();
  syncPlaylistChrome();
}

function syncPlaylistChrome() {
  const active = Boolean(state.playlistId);
  const resolving = active && !state.playlistItems.length && !state.skipPlaylistDiscovery;
  playlistUi?.setBadgeVisible(active);
  playlistUi?.setOpen(state.playlistOpen);
  playlistUi?.render(state.playlistItems, state.videoId, {
    hasPlaylist: active,
    resolving,
  });
}

function togglePlaylistDrawer() {
  state.playlistOpen = !state.playlistOpen;
  playlistUi.setOpen(state.playlistOpen);
  // Refresh empty-state copy whenever the drawer opens.
  if (state.playlistOpen) syncPlaylistChrome();
}

function loadFromInput() {
  const parsed = parseYouTubeInput(els.youtubeUrl.value.trim());
  if (!parsed.videoId && !parsed.playlistId) {
    setStatus("Paste a valid YouTube URL");
    return;
  }
  if (state.apiFailed) {
    markApiFailed();
    return;
  }
  if (!state.playerReady || !pool.primary?.player) {
    setStatus("YouTube player is still loading");
    return;
  }

  flushSavePads();
  seqUi.stop();
  pool.clearAll();
  pool.resetFailures();

  if (parsed.playlistId) {
    beginPlaylistLoad(parsed);
  } else {
    clearPlaylistState();
    beginVideoLoad(parsed.videoId);
  }
}

function beginPlaylistLoad(parsed) {
  playlistEnricher?.stop();
  state.playlistId = parsed.playlistId;
  state.playlistItems = [];
  state.playlistIndex = -1;
  state.playlistOpen = false;
  state.skipPlaylistDiscovery = false;
  state.playlistPollTries = 0;
  clearTimeout(state.playlistPollTimer);

  state.videoId = parsed.videoId || "";
  state.duration = 0;
  state.durationPollTries = 0;
  clearTimeout(state.durationPollTimer);
  els.durationStatus.textContent = "--:--";

  // Discover IDs via playlist cue on primary, then lock pad voices to one video.
  pool.cuePlaylist(parsed.playlistId, 0);
  if (parsed.videoId) {
    pool.entries.forEach((slot) => {
      if (slot.index === 0 || slot.index === SCOUT_INDEX) return;
      pool.cueSlot(slot, parsed.videoId);
    });
  }

  setStatus("Loading playlist");
  syncPlaylistChrome();
  pollPlaylistIds();
}

function pollPlaylistIds() {
  const ids = pool.getPlaylistIds();
  if (ids.length) {
    mergePlaylistIds(ids);
    const preferred = state.videoId && ids.includes(state.videoId) ? state.videoId : ids[0];
    const index = ids.indexOf(preferred);
    state.playlistIndex = index;
    state.skipPlaylistDiscovery = true;
    beginVideoLoad(preferred, { keepPlaylist: true });
    return;
  }

  if (state.playlistPollTries >= PLAYLIST_POLL_MAX) {
    if (state.videoId) {
      setStatus("Playlist list unavailable — loaded linked video");
      state.skipPlaylistDiscovery = true;
      beginVideoLoad(state.videoId, { keepPlaylist: true });
    } else {
      setStatus("Couldn't read playlist items — try another link");
    }
    syncPlaylistChrome();
    return;
  }

  state.playlistPollTries += 1;
  state.playlistPollTimer = setTimeout(pollPlaylistIds, PLAYLIST_POLL_MS);
}

function mergePlaylistIds(ids) {
  const byId = new Map(state.playlistItems.map((item) => [item.videoId, item]));
  state.playlistItems = ids.map((videoId) => {
    const prev = byId.get(videoId);
    return prev || { videoId, title: "", durationSec: null };
  });
  syncPlaylistChrome();
  startPlaylistTitleEnrichment();
}

function startPlaylistTitleEnrichment() {
  if (!state.playlistId || !playlistEnricher) return;
  const missing = state.playlistItems
    .filter((item) => item.videoId && !item.title)
    .map((item) => item.videoId);
  if (!missing.length) return;
  playlistEnricher.start(missing);
}

/** Titles discovered by the scout player (cue-only, no play). */
function applyDiscoveredTrackTitle(videoId, title) {
  if (!videoId || !title) return;

  const item = state.playlistItems.find((row) => row.videoId === videoId);
  if (item && item.title !== title) {
    item.title = title;
    syncPlaylistChrome();
  }

  let padChanged = false;
  state.pads.forEach((pad) => {
    if (pad.locked && pad.videoId === videoId && pad.trackTitle !== title) {
      pad.trackTitle = title;
      padChanged = true;
    }
  });
  if (padChanged) {
    scheduleSavePads();
    updatePadContent();
    padEditor?.update();
  }
}

function beginVideoLoad(videoId, { keepPlaylist = false } = {}) {
  if (!keepPlaylist) clearPlaylistState();

  state.videoId = videoId;
  state.duration = 0;
  state.durationPollTries = 0;
  state.cuts = [];
  state.loadedVideoId = "";
  cutsUi?.reload();
  clearTimeout(state.durationPollTimer);
  els.durationStatus.textContent = "--:--";

  // Always cue all voices for the loaded video so pad polyphony works.
  // Locked pads from other tracks still switch a slot via loadVideoById when needed.
  pool.cueAll(videoId);

  setStatus("Loading video");

  if (keepPlaylist && state.playlistItems.length) {
    state.playlistIndex = state.playlistItems.findIndex((item) => item.videoId === videoId);
    syncPlaylistChrome();
  }
}

function selectPlaylistTrack(videoId, index) {
  if (!state.playlistId || !videoId || videoId === state.videoId) return;
  flushSavePads();
  seqUi.stop();
  pool.clearAll();
  pool.resetFailures();
  state.playlistIndex = index;
  state.skipPlaylistDiscovery = true;
  beginVideoLoad(videoId, { keepPlaylist: true });
}

function enrichCurrentPlaylistItem() {
  if (!state.playlistId || !state.videoId) return;
  let item = state.playlistItems.find((row) => row.videoId === state.videoId);
  if (!item) {
    item = { videoId: state.videoId, title: "", durationSec: null };
    state.playlistItems = [...state.playlistItems, item];
  }

  const data = pool.getVideoData();
  const title = typeof data?.title === "string" ? data.title.trim() : "";
  if (title) item.title = title;
  if (state.duration > 0) item.durationSec = state.duration;

  if (state.playlistIndex < 0) {
    state.playlistIndex = state.playlistItems.findIndex((row) => row.videoId === state.videoId);
  }
  syncPlaylistChrome();
  if (title) applyDiscoveredTrackTitle(state.videoId, title);
}

function onPrimaryReady() {
  state.playerReady = true;
  clearPlayerError();
  setStatus("Player ready");
  if (state.pendingAutoLoad) {
    state.pendingAutoLoad = false;
    loadFromInput();
  }
}

function onPlayerStateChange(index, event) {
  if (index === SCOUT_INDEX) {
    playlistEnricher?.onScoutState(event.data);
    return;
  }
  if (event.data === YT.PlayerState.PLAYING && performance.now() < pool.entries[index].silencedUntil) {
    pool.entries[index].player.pauseVideo();
    return;
  }
  if (index === 0) cutsUi?.onPlayerState(event.data);
  if (event.data === YT.PlayerState.PLAYING) armSliceAfterPlay(pool.entries[index]);
  if (index === 0 && (event.data === YT.PlayerState.PLAYING || event.data === YT.PlayerState.CUED)) {
    clearPlayerError();
    onDurationAvailable();
  }
}

function onPlayerError(index, event) {
  if (index === SCOUT_INDEX) {
    playlistEnricher?.onScoutError();
    return;
  }
  if (index !== 0) {
    if (els.playerError?.hidden) setStatus(`Voice ${index + 1} unavailable — polyphony reduced`);
    return;
  }
  const messages = {
    2: "The video ID looks invalid.",
    5: "This video cannot play in the HTML5 player.",
    100: "This video is private, removed, or unavailable.",
    101: "The video owner does not allow embedded playback.",
    150: "The video owner does not allow embedded playback.",
  };
  const message =
    isIpHostname() && (event.data === 101 || event.data === 150)
      ? `Music and label videos won't embed on ${window.location.host} because it's an IP, not a domain. Open the app at localhost instead.`
      : messages[event.data] || "YouTube refused to play this video.";
  console.warn(`[ypc] YouTube player error ${event.data} for video ${state.videoId} (origin ${window.location.origin})`);
  setStatus(message);
  showPlayerError(message);
}

function isIpHostname() {
  const host = window.location.hostname;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[");
}

function onDurationAvailable() {
  // Ignore CUED/PLAYING from the temporary playlist cue used only to discover IDs.
  if (state.playlistId && !state.skipPlaylistDiscovery) return;
  if (!state.videoId) return;

  // Ignore stale events from a previous video still finishing cue/play.
  const data = pool.getVideoData();
  const reportedId = typeof data?.video_id === "string" ? data.video_id : "";
  if (reportedId && reportedId !== state.videoId) return;

  const duration = pool.primary?.player?.getDuration?.() || 0;
  if (!duration) {
    if (!state.videoId) return;
    if (state.durationPollTries < DURATION_POLL_MAX) {
      state.durationPollTries += 1;
      clearTimeout(state.durationPollTimer);
      state.durationPollTimer = setTimeout(onDurationAvailable, DURATION_POLL_MS);
    } else {
      setStatus("Couldn't read the video duration — try reloading");
    }
    return;
  }
  if (duration === state.duration) {
    enrichCurrentPlaylistItem();
    return;
  }

  state.duration = duration;
  els.durationStatus.textContent = formatTimestamp(duration, false);
  els.timeline.setAttribute("aria-valuemax", String(Math.floor(duration)));

  // YouTube corrects the length a little once a video plays. That's not a new video, so the pads stay.
  if (state.loadedVideoId === state.videoId) {
    enrichCurrentPlaylistItem();
    return;
  }
  state.loadedVideoId = state.videoId;

  const shared = state.pendingVideoId === state.videoId;
  const pendingPads = shared ? state.pendingPads : null;
  const pendingSequence = shared ? state.pendingSequence : null;
  const pendingLockedKit = shared && state.pendingLockedKit;
  state.pendingPads = null;
  state.pendingSequence = null;
  state.pendingVideoId = "";
  state.pendingLockedKit = false;

  if (pendingPads) {
    // Share/import replaces the kit wholesale (including locks).
    state.pads = pendingPads.map((pad) =>
      pad.locked && pad.videoId
        ? pad
        : { ...pad, locked: false, videoId: "", trackTitle: "" },
    );
    padEditor.clampAllPads();
    scheduleSavePads();
    setStatus(pendingLockedKit ? "Kit with locked pads loaded" : "Shared pads loaded");
  } else {
    applyClassicLoadPads();
  }

  state.cuts = loadCuts(state.videoId);
  renderPads();
  padEditor.update();
  cutsUi.reload();

  if (pendingSequence) {
    saveSequence(state.videoId, pendingSequence);
    seqUi.apply(pendingSequence);
  } else {
    const sequence = loadSequence(state.videoId) || defaultSequence();
    seqUi.apply(sequence);
  }

  track("video-loaded", { via: pendingPads ? "shared-kit" : "url" });
  enrichCurrentPlaylistItem();
  enrichLockedTrackTitles();
}

function padsBankUsable(pads) {
  if (!Array.isArray(pads) || pads.length !== PAD_COUNT) return false;
  if (pads.some((pad) => pad.length)) return true;
  // Earlier Multi bugs saved banks with only Pad 1 set. The original site
  // randomizes whenever there is no complete save — require a real kit.
  const withTime = pads.filter((pad) => pad.timestamp > 0).length;
  return withTime >= Math.ceil(PAD_COUNT / 2);
}

function scrubPadBindings(pads) {
  return pads.map((pad) => ({
    ...pad,
    videoId: "",
    trackTitle: "",
    locked: false,
  }));
}

function snapshotLockedPads() {
  return state.pads.map((pad) => (pad.locked && pad.videoId ? { ...pad } : null));
}

function restoreLockedOverlayIntoState() {
  const overlay = loadLockedOverlay();
  if (!overlay?.length) return;
  overlay.forEach((row) => {
    const index = row.index;
    if (index < 0 || index >= PAD_COUNT) return;
    const base = state.pads[index] || createDefaultPads()[index];
    state.pads[index] = {
      ...base,
      label: row.label || base.label,
      timestamp: Number(row.timestamp) || 0,
      slice: row.slice ?? null,
      length: sanitizeLength(row.length),
      loop: Boolean(row.loop),
      rate: row.rate || 1,
      colorIndex: row.colorIndex ?? base.colorIndex,
      videoId: row.videoId,
      trackTitle: row.trackTitle || "",
      locked: true,
    };
  });
}

/** Classic Load for unlocked pads; locked pads keep their bound track. */
function applyClassicLoadPads() {
  const locked = snapshotLockedPads();
  const saved = loadSavedPads(state.videoId);
  const usable = padsBankUsable(saved);
  const next = usable ? scrubPadBindings(saved) : createDefaultPads();

  state.pads = next.map((pad, index) => locked[index] || { ...pad, locked: false, videoId: "", trackTitle: "" });

  if (!usable) {
    randomizePads(false);
    const kept = locked.filter(Boolean).length;
    setStatus(kept ? `Pads randomized (${kept} locked kept)` : "Pads randomized");
  } else {
    state.pads = state.pads.map((pad) => {
      if (pad.locked) return pad;
      return { ...pad, timestamp: padEditor.clampPadTime(pad.timestamp, pad) };
    });
    scheduleSavePads();
    const kept = locked.filter(Boolean).length;
    setStatus(kept ? `Saved pads restored (${kept} locked kept)` : "Saved pads restored");
  }
}

function randomizePads(snapshot) {
  if (snapshot) snapshotForUndo();
  const duration = state.duration || 0;
  const start = duration > 12 ? 2 : 0;
  const end = duration > 12 ? duration - 3 : duration;
  const span = Math.max(0, end - start) / PAD_COUNT;

  let touched = 0;
  state.pads = state.pads.map((pad, index) => {
    // Random only refills the pads you haven't cut yourself.
    if (pad.locked || pad.length) return pad;
    touched += 1;
    return {
      ...pad,
      timestamp: padEditor.clampPadTime(start + span * (index + Math.random()), pad),
      videoId: "",
      trackTitle: "",
      locked: false,
    };
  });

  scheduleSavePads();
  renderPads();
  padEditor.update();
  setStatus(
    touched === 0
      ? "Every pad is locked or your own cut, so nothing was randomized"
      : touched < PAD_COUNT
        ? `Randomized ${touched} pads, kept your cuts and locks`
        : "Pads randomized",
  );
}

function resetPads() {
  snapshotForUndo();
  const defaults = createDefaultPads();
  let touched = 0;
  state.pads = state.pads.map((pad, index) => {
    if (pad.locked) return pad;
    touched += 1;
    return { ...defaults[index] };
  });
  setStatus(
    touched === 0
      ? "All pads are locked — unlock a pad to reset it"
      : touched < PAD_COUNT
        ? `Reset ${touched} unlocked pads`
        : "Pads reset",
  );
  scheduleSavePads();
  renderPads();
  padEditor.update();
  cutsUi.reload();
  cutsUi.reload();
}

function snapshotForUndo() {
  state.undoSnapshot = {
    videoId: state.videoId,
    pads: state.pads.map((pad) => ({ ...pad })),
    cuts: state.cuts.map((cut) => ({ ...cut, open: false })),
  };
  els.undoBtn.disabled = false;
}

function undoPads() {
  if (!state.undoSnapshot) return;
  const { videoId, pads, cuts } = state.undoSnapshot;
  state.pads = pads;
  if (videoId === state.videoId) {
    state.cuts = cuts;
    saveCuts(videoId, cuts);
  }
  state.undoSnapshot = null;
  els.undoBtn.disabled = true;
  scheduleSavePads();
  renderPads();
  padEditor.update();
  cutsUi.reload();
  setStatus("Undone");
}

async function toggleMidi() {
  if (state.midiEnabled) {
    midi.disable();
    state.midiEnabled = false;
    els.midiBtn.setAttribute("aria-pressed", "false");
    padSetup?.updateLights();
    return;
  }
  state.midiEnabled = await midi.enable();
  els.midiBtn.setAttribute("aria-pressed", String(state.midiEnabled));
  if (state.midiEnabled) {
    track("midi-enabled");
    padSetup?.connectForLights();
  }
}

function onMidiNote(note, velocity, port) {
  const pad = padForNote(note, port, loadPadFlip());
  if (pad < 0) return;
  triggerPad(pad, velocity);
  selectPad(pad);
}

function buildPadButtons() {
  els.padGrid.innerHTML = "";
  els.padButtons = state.pads.map((pad, index) => {
    const button = document.createElement("button");
    button.className = "pad";
    button.type = "button";
    button.dataset.pad = String(index);
    button.dataset.color = String(pad.colorIndex);
    const key = document.createElement("span");
    key.className = "pad-key";
    key.textContent = pad.keyBinding.toUpperCase();
    const time = document.createElement("span");
    time.className = "pad-time";
    const track = document.createElement("span");
    track.className = "pad-track";
    button.append(key, time, track);
    button.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      triggerPad(index);
      selectPad(index);
    });
    els.padGrid.append(button);
    return { button, timeEl: time, trackEl: track };
  });
}

function updatePadContent() {
  state.pads.forEach((pad, index) => {
    const row = els.padButtons[index];
    if (!row) return;
    const chop = sampler.pad(index);
    const stamp = formatTimestamp(chop ? chop.start : pad.timestamp);
    row.timeEl.textContent = stamp;
    row.button.classList.toggle("is-sample-pad", Boolean(chop));
    const lockedForeign = pad.locked && pad.videoId && pad.videoId !== state.videoId;
    row.button.classList.toggle("is-locked-pad", Boolean(pad.locked) && !chop);
    row.button.classList.toggle("is-foreign-track", Boolean(lockedForeign) && !chop);
    if (row.trackEl) {
      if (chop) {
        row.trackEl.hidden = false;
        row.trackEl.textContent = "Rec";
      } else if (pad.locked && pad.videoId) {
        row.trackEl.hidden = false;
        row.trackEl.textContent = pad.trackTitle
          ? pad.trackTitle.slice(0, 10)
          : pad.videoId.slice(-4);
      } else if (pad.length) {
        row.trackEl.hidden = false;
        row.trackEl.textContent = `${pad.length.toFixed(1)}s cut`;
      } else {
        row.trackEl.hidden = true;
        row.trackEl.textContent = "";
      }
    }
    row.button.setAttribute(
      "aria-label",
      `${pad.label}, ${stamp}, key ${pad.keyBinding.toUpperCase()}${
        chop ? ", recording" : pad.locked ? `, locked ${pad.trackTitle || pad.videoId}` : ""
      }`,
    );
  });
  state.pads.forEach((pad, index) => {
    const trackEl = els.padButtons[index]?.trackEl;
    if (!pad.loop || !trackEl) return;
    trackEl.textContent = `${trackEl.hidden ? "" : `${trackEl.textContent} `}⟳`;
    trackEl.hidden = false;
  });
  seqUi?.syncPadLabels(state.pads);
}

function refreshPadActive() {
  els.padButtons.forEach(({ button }, index) => {
    button.classList.toggle("is-selected", index === state.selectedPad);
    button.classList.toggle("is-active", isPadActive(index));
  });
  padSetup?.updateLights();
}

function renderPads() {
  buildPadButtons();
  updatePadContent();
  refreshPadActive();
  padEditor.buildTimelineMarkers();
  padEditor.updateTimeline();
}

function selectPad(index) {
  state.selectedPad = index;
  padEditor.update();
  refreshPadActive();
  syncSampleChrome();
  cutsUi?.padSelected(index);
}

function onSamplerChange() {
  updatePadContent();
  syncSampleChrome();
}

/** The timestamp controls belong to the YouTube pad, so they rest while a recording covers it. */
function syncSampleChrome() {
  document.body.classList.toggle("sample-pad-selected", sampler.has(state.selectedPad));
  samplerUi?.sync();
  cutsUi?.render();
}

function isPadActive(index) {
  return sampler.isActive(index) || pool.entries.some((slot) => slot?.activePad === index);
}

function triggerPad(index, velocity = 1, { fromSequencer = false } = {}) {
  const pad = state.pads[index];
  if (!fromSequencer && cutsUi?.takePad(index)) return;
  // The sequencer repeats by itself, so it plays looping pads once.
  const loop = Boolean(pad.loop) && !fromSequencer;
  if (loop && stopPadLoop(index)) {
    setStatus(`${pad.label} loop stopped`);
    return;
  }
  if (!fromSequencer) cutsUi?.padPlayed();
  silencePad(index);
  if (sampler.has(index)) {
    if (!fromSequencer) seqUi.recordHit(index);
    sampler.play(index, velocity, { rate: pad.rate || 1, slice: pad.slice, loop });
    if (!fromSequencer) setStatus(`${pad.label} fired (recording)`);
    return;
  }
  const playId = pad.locked && pad.videoId ? pad.videoId : state.videoId;
  if (!state.playerReady || !playId) {
    setStatus("Load a video first");
    return;
  }
  if (!fromSequencer) seqUi.recordHit(index);
  const slot = pool.pickSlotForVideo(playId);
  if (!slot) {
    setStatus("Player still loading");
    return;
  }
  clearTimeout(slot.sliceTimer);
  clearTimeout(slot.flashTimer);
  slot.activePad = index;
  slot.lastPad = index;
  slot.silencedUntil = 0;
  slot.lastUsedAt = performance.now();
  slot.player.setPlaybackRate?.(pad.rate || 1);
  slot.player.setVolume?.(Math.round(Math.min(1, Math.max(0, velocity)) * 100));

  // Switching videos: loadVideoById(+startSeconds) is reliable.
  // Same video: seek + play (avoids rebuffering).
  const switchedVideo = slot.videoId !== playId;
  if (switchedVideo) {
    slot.player.loadVideoById({
      videoId: playId,
      startSeconds: pad.timestamp,
      suggestedQuality: PLAYBACK_QUALITY,
    });
    slot.videoId = playId;
  } else {
    slot.player.seekTo(pad.timestamp, true);
    slot.player.playVideo();
  }

  if (!fromSequencer) {
    const tag = pad.locked && pad.videoId && pad.videoId !== state.videoId ? " (other track)" : "";
    setStatus(`${pad.label} fired${tag}`);
  }
  trackOnce("pad-played");

  const slice = padSeconds(pad, globalSliceSeconds());
  slot.loop = loop && slice > 0;
  if (loop && !slot.loop) setStatus(`${pad.label} needs an end to loop. Set a slice length or cut it under Chop`);
  if (slice > 0) {
    const ms = slice * 1000;
    if (switchedVideo) {
      // Arm from PLAYING — load often takes longer than the slice.
      slot.pendingSliceMs = ms;
    } else {
      // Seek while already playing may not re-fire PLAYING; start the slice now.
      slot.pendingSliceMs = null;
      slot.sliceTimer = setTimeout(() => endSlice(slot), ms);
    }
  } else {
    slot.pendingSliceMs = null;
    slot.flashTimer = setTimeout(() => {
      pool.clearSlotActive(slot);
    }, 220);
  }
  refreshPadActive();
}

function armSliceAfterPlay(slot) {
  if (!slot || slot.activePad === null || !slot.pendingSliceMs) return;
  const ms = slot.pendingSliceMs;
  slot.pendingSliceMs = null;
  clearTimeout(slot.sliceTimer);
  slot.sliceTimer = setTimeout(() => endSlice(slot), ms);
}

/** The end of a pad: a looping one jumps back to its start, read afresh so trims are heard at once. */
function endSlice(slot) {
  const pad = state.pads[slot.activePad];
  const seconds = pad ? padSeconds(pad, globalSliceSeconds()) : 0;
  if (slot.loop && pad?.loop && seconds > 0) {
    slot.player.seekTo(pad.timestamp, true);
    slot.lastUsedAt = performance.now();
    slot.sliceTimer = setTimeout(() => endSlice(slot), seconds * 1000);
    return;
  }
  slot.player.pauseVideo();
  pool.clearSlotActive(slot);
}

/** Stops what a pad is still playing on YouTube, so a new hit replaces it instead of adding to it. */
function silencePad(index) {
  pool.entries.forEach((slot) => {
    if (!slot || slot.lastPad !== index) return;
    slot.lastPad = null;
    // Paused or ended already. Any other state may be about to start, which is caught when it does.
    if ([0, 2].includes(slot.player?.getPlayerState?.())) return;
    slot.silencedUntil = performance.now() + 1500;
    slot.player.pauseVideo();
    pool.clearSlotActive(slot);
  });
}

/** Stops a pad that's looping. Returns true if it was. */
function stopPadLoop(index) {
  const slots = pool.entries.filter((slot) => slot?.loop && slot.activePad === index);
  slots.forEach((slot) => {
    slot.player.pauseVideo();
    pool.clearSlotActive(slot);
  });
  return sampler.stopLoop(index) || slots.length > 0;
}

function setPadLoop(index, on) {
  const pad = state.pads[index];
  pad.loop = on;
  if (!on) stopPadLoop(index);
  scheduleSavePads();
  updatePadContent();
  padEditor.update();
  cutsUi.render();
  setStatus(on ? `${pad.label} loops until you hit it again` : `${pad.label} plays once`);
}

function onKeyDown(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const tag = event.target?.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;

  if (cutsUi.onKey(event)) return;
  const key = event.key.toLowerCase();
  const pad = KEY_BINDINGS.indexOf(key);
  if (pad >= 0) {
    event.preventDefault();
    if (event.repeat) return;
    triggerPad(pad);
    selectPad(pad);
    return;
  }
  if (event.key === " " && seqUi.isVisible()) {
    event.preventDefault();
    seqUi.togglePlay();
    return;
  }
  if (sampler.has(state.selectedPad) && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
    event.preventDefault();
    const step = (event.shiftKey ? 0.1 : 0.01) * (event.key === "ArrowLeft" ? -1 : 1);
    sampler.moveEdge(state.selectedPad, "start", sampler.pad(state.selectedPad).start + step);
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    padEditor.nudgeSelected(event.shiftKey ? -1 : -0.1);
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    padEditor.nudgeSelected(event.shiftKey ? 1 : 0.1);
  }
}

function globalSliceSeconds() {
  return SLICE_VALUES[Number(els.sliceLength.value)] ?? 0;
}

function updateSliceReadout() {
  els.sliceLengthReadout.textContent = SLICE_LABELS[Number(els.sliceLength.value)] ?? "Off";
}

function scheduleSavePads() {
  clearTimeout(state.savePadsTimer);
  state.savePadsTimer = setTimeout(flushSavePads, 250);
}

function flushSavePads() {
  clearTimeout(state.savePadsTimer);
  state.savePadsTimer = null;
  saveLockedOverlay(state.pads);
  if (!state.videoId) return;

  // Per-track bank stores unlocked pads only; locked slots keep prior classic values.
  const prev = loadSavedPads(state.videoId) || createDefaultPads();
  const classic = state.pads.map((pad, index) => {
    if (pad.locked) {
      return { ...prev[index], videoId: "", trackTitle: "", locked: false };
    }
    return { ...pad, videoId: "", trackTitle: "", locked: false };
  });
  savePads(state.videoId, classic);
}

function currentTrackTitle() {
  const data = pool.getVideoData();
  const title = typeof data?.title === "string" ? data.title.trim() : "";
  if (title) return title;
  const pl = state.playlistItems.find((item) => item.videoId === state.videoId);
  return pl?.title || "";
}

function enrichLockedTrackTitles() {
  if (!state.videoId) return;
  const title = currentTrackTitle();
  if (!title) return;
  let changed = false;
  state.pads.forEach((pad) => {
    if (pad.locked && pad.videoId === state.videoId && pad.trackTitle !== title) {
      pad.trackTitle = title;
      changed = true;
    }
  });
  if (changed) {
    scheduleSavePads();
    updatePadContent();
    padEditor?.update();
  }
}

function togglePadLock() {
  if (!padEditor) return;
  const pad = state.pads[state.selectedPad];
  if (!pad) return;

  if (pad.locked) {
    pad.locked = false;
    pad.videoId = "";
    pad.trackTitle = "";
    scheduleSavePads();
    updatePadContent();
    padEditor.update();
    setStatus(`${pad.label} unlocked — Load to refill from this track`);
    return;
  }

  if (!state.videoId) {
    setStatus("Load a video first");
    return;
  }

  pad.locked = true;
  pad.videoId = state.videoId;
  pad.trackTitle = currentTrackTitle() || pad.trackTitle || "";
  scheduleSavePads();
  updatePadContent();
  padEditor.update();
  setStatus(`${pad.label} locked to this track`);
}

function setStatus(message) {
  els.videoStatus.textContent = message;
}
