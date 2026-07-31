/**
 * Walk playlist video IDs on a dedicated scout player (no playback).
 * Uses cueVideoById + getVideoData().title — no Data API / oEmbed.
 */

function createPlaylistEnricher({
  getScout,
  getScoutVideoData,
  playbackQuality = "small",
  onTitle,
  onProgress,
  gapMs = 200,
  timeoutMs = 4500,
}) {
  let generation = 0;
  let queue = [];
  let waitingFor = "";
  let timer = null;
  let active = false;

  function clearTimer() {
    clearTimeout(timer);
    timer = null;
  }

  function stop() {
    generation += 1;
    queue = [];
    waitingFor = "";
    active = false;
    clearTimer();
  }

  function isActive() {
    return active;
  }

  /** @param {string[]} videoIds ids still missing titles */
  function start(videoIds) {
    stop();
    const ids = (videoIds || []).filter((id) => typeof id === "string" && id.length === 11);
    if (!ids.length) return;
    const gen = generation;
    queue = [...ids];
    active = true;
    onProgress?.({ done: 0, total: ids.length, remaining: ids.length });
    step(gen);
  }

  function step(gen) {
    if (gen !== generation) return;
    if (!queue.length) {
      active = false;
      waitingFor = "";
      onProgress?.({ done: true, remaining: 0 });
      return;
    }

    const scout = getScout();
    if (!scout?.ready || !scout.player) {
      timer = setTimeout(() => step(gen), 300);
      return;
    }

    const videoId = queue[0];
    waitingFor = videoId;
    try {
      scout.player.cueVideoById({ videoId, suggestedQuality: playbackQuality });
      scout.videoId = videoId;
    } catch {
      queue.shift();
      timer = setTimeout(() => step(gen), gapMs);
      return;
    }

    clearTimer();
    timer = setTimeout(() => {
      if (gen !== generation) return;
      // Timed out — skip this id.
      if (queue[0] === videoId) queue.shift();
      waitingFor = "";
      onProgress?.({ remaining: queue.length });
      step(gen);
    }, timeoutMs);
  }

  function finishCurrent(gen, title) {
    if (gen !== generation) return;
    const videoId = waitingFor || queue[0];
    if (!videoId) return;
    if (queue[0] === videoId) queue.shift();
    waitingFor = "";
    clearTimer();
    if (title) onTitle?.(videoId, title);
    onProgress?.({ remaining: queue.length });
    timer = setTimeout(() => step(gen), gapMs);
  }

  /** Call from player onStateChange for the scout slot. */
  function onScoutState(eventData) {
    if (!active || !waitingFor) return;
    const gen = generation;

    if (eventData === YT.PlayerState.PLAYING) {
      try {
        getScout()?.player?.pauseVideo?.();
      } catch {
        /* ignore */
      }
    }

    if (eventData !== YT.PlayerState.CUED && eventData !== YT.PlayerState.PLAYING) return;

    const data = getScoutVideoData();
    const reportedId = typeof data?.video_id === "string" ? data.video_id : "";
    if (reportedId && reportedId !== waitingFor) return;

    const title = typeof data?.title === "string" ? data.title.trim() : "";
    finishCurrent(gen, title);
  }

  /** Call from player onError for the scout slot. */
  function onScoutError() {
    if (!active) return;
    const gen = generation;
    finishCurrent(gen, "");
  }

  return { start, stop, isActive, onScoutState, onScoutError };
}

export { createPlaylistEnricher };
