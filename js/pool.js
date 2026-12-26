const POOL_SIZE = 4;
const SCOUT_INDEX = POOL_SIZE - 1;
const BUSY_MS = 300;

function createPool({ playbackQuality, getVideoId, onPrimaryReady, onStateChange, onError, onSlotCleared }) {
  const entries = [];
  let reserved = false;

  function initAll() {
    for (let e = 0; e < POOL_SIZE; e += 1) initSlot(e);
  }

  function isPadSlot(l) {
    return l.index !== SCOUT_INDEX;
  }

  function initSlot(e) {
    const r = e === 0 ? "player" : `player-pool-${e}`;
    const l = {
      index: e,
      player: null,
      ready: false,
      failed: false,
      activePad: null,
      // The pad this voice played last. It can still sound after activePad is cleared.
      lastPad: null,
      silencedUntil: 0,
      pendingSliceMs: null,
      loop: false,
      sliceTimer: null,
      flashTimer: null,
      lastUsedAt: 0,
      videoId: "",
    };
    entries[e] = l;
    l.player = new YT.Player(r, {
      width: "100%",
      height: "100%",
      playerVars: {
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        origin: window.location.origin,
      },
      events: {
        onReady: () => {
          l.ready = true;
          l.player.setPlaybackQuality(playbackQuality);
          // Scout stays idle until playlist title enrichment; don't cue current video.
          if (e !== SCOUT_INDEX) {
            const t = getVideoId();
            if (t) {
              l.player.cueVideoById({ videoId: t, suggestedQuality: playbackQuality });
              l.videoId = t;
            }
          }
          if (e === 0) onPrimaryReady();
        },
        onStateChange: (t) => onStateChange(e, t),
        onError: (t) => {
          // Scout errors are per-video skips — don't kill the enricher slot.
          if (e !== SCOUT_INDEX) l.failed = true;
          onError(e, t);
        },
      },
    });
  }

  function padEntries() {
    return entries.filter((l) => l?.ready && !l.failed && isPadSlot(l) && !(reserved && l.index === 0));
  }

  function pickSlot() {
    const e = padEntries();
    if (!e.length) return null;
    const r = e.find((l) => !isBusy(l));
    return r || e.reduce((l, t) => (t.lastUsedAt < l.lastUsedAt ? t : l));
  }

  /** Prefer a free slot already cued to videoId, else any free / LRU slot. */
  function pickSlotForVideo(videoId) {
    const ready = padEntries();
    if (!ready.length) return null;
    const freeMatch = ready.find((l) => !isBusy(l) && l.videoId === videoId);
    if (freeMatch) return freeMatch;
    const free = ready.find((l) => !isBusy(l));
    if (free) return free;
    return ready.reduce((l, t) => (t.lastUsedAt < l.lastUsedAt ? t : l));
  }

  function isBusy(e) {
    return e.activePad !== null || performance.now() - e.lastUsedAt < BUSY_MS;
  }

  function clearSlotActive(e) {
    clearTimeout(e.sliceTimer);
    clearTimeout(e.flashTimer);
    e.sliceTimer = null;
    e.flashTimer = null;
    e.pendingSliceMs = null;
    e.loop = false;
    e.activePad = null;
    onSlotCleared();
  }

  function pauseSlot(e) {
    clearSlotActive(e);
    try {
      e.player?.pauseVideo?.();
    } catch {
      /* ignore */
    }
  }

  function clearAll() {
    entries.forEach((e) => {
      if (e.index === SCOUT_INDEX) return;
      pauseSlot(e);
    });
  }

  /** Keep pads off the on-screen player, so it can be watched while they play. */
  function setReserved(on) {
    reserved = on;
  }

  function pausePrimary() {
    if (!entries[0]) return;
    pauseSlot(entries[0]);
    entries[0].lastPad = null;
    entries[0].silencedUntil = 0;
  }

  function pauseSecondaries() {
    entries.forEach((e, i) => {
      if (i === SCOUT_INDEX) return;
      if (i === 0) {
        clearSlotActive(e);
        return;
      }
      pauseSlot(e);
    });
  }

  function resetFailures() {
    entries.forEach((e) => {
      e.failed = false;
    });
  }

  function cueSlot(slot, videoId) {
    if (!slot?.ready || !videoId) return;
    if (slot.videoId === videoId) return;
    slot.player.cueVideoById({ videoId, suggestedQuality: playbackQuality });
    slot.videoId = videoId;
  }

  function cueAll(videoId) {
    entries.forEach((r) => {
      if (r.ready && r.index !== SCOUT_INDEX) {
        r.player.cueVideoById({ videoId, suggestedQuality: playbackQuality });
        r.videoId = videoId;
      }
    });
  }

  /** Cue only the primary (on-screen) player. */
  function cuePrimary(videoId) {
    const primary = entries[0];
    if (!primary?.ready || !videoId) return;
    primary.player.cueVideoById({ videoId, suggestedQuality: playbackQuality });
    primary.videoId = videoId;
  }

  function cuePlaylist(playlistId, index = 0) {
    const primary = entries[0];
    if (!primary?.ready) return;
    primary.player.cuePlaylist({
      listType: "playlist",
      list: playlistId,
      index,
      suggestedQuality: playbackQuality,
    });
    primary.videoId = "";
  }

  function getPlaylistIds() {
    const ids = entries[0]?.player?.getPlaylist?.();
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string" && id.length === 11) : [];
  }

  function getVideoData() {
    try {
      return entries[0]?.player?.getVideoData?.() || null;
    } catch {
      return null;
    }
  }

  function getSlotVideoData(index) {
    try {
      return entries[index]?.player?.getVideoData?.() || null;
    } catch {
      return null;
    }
  }

  function getScout() {
    return entries[SCOUT_INDEX] || null;
  }

  return {
    entries,
    initAll,
    pickSlot,
    pickSlotForVideo,
    clearSlotActive,
    clearAll,
    setReserved,
    pausePrimary,
    pauseSecondaries,
    resetFailures,
    cueSlot,
    cueAll,
    cuePrimary,
    cuePlaylist,
    getPlaylistIds,
    getVideoData,
    getSlotVideoData,
    getScout,
    get primary() {
      return entries[0] || null;
    },
  };
}

export { POOL_SIZE, SCOUT_INDEX, createPool };
