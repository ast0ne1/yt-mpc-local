import {
  SLICE_VALUES,
  SLICE_LABELS,
  MAX_LABEL_LENGTH,
  parseTimestamp,
  formatTimestamp,
  clampTime,
} from "./utils.js";

const JOG_SCALE = 0.05;

function createPadEditor({ state, els, setStatus, savePads, updatePadContent, snapshotForUndo, onPadMutate }) {
  let draggingTimeline = false;
  let draggingJog = false;
  let jogLastX = 0;

  function selected() {
    return state.pads[state.selectedPad];
  }

  function clampPadTime(time, pad = selected()) {
    // Locked pads bound to another video — don't clamp against this track's duration.
    if (pad?.locked && pad.videoId && pad.videoId !== state.videoId) {
      return Math.max(0, Number(time) || 0);
    }
    return clampTime(time, state.duration || 0);
  }

  function clampAllPads() {
    state.pads = state.pads.map((pad) => ({
      ...pad,
      timestamp: clampPadTime(pad.timestamp, pad),
    }));
  }

  function afterMutate() {
    onPadMutate?.(selected());
  }

  function setTimestamp(e) {
    selected().timestamp = clampPadTime(e);
    afterMutate();
    savePads();
    updatePadContent();
    update();
  }

  function nudgeSelected(e) {
    setTimestamp(selected().timestamp + e);
  }

  function commitTimestampInput() {
    const e = parseTimestamp(els.timestampInput.value);
    if (Number.isNaN(e)) {
      setStatus("Invalid timestamp");
      update();
      return;
    }
    setTimestamp(e);
  }

  function commitPadName() {
    const e = selected();
    const n = els.padNameInput.value.trim().slice(0, MAX_LABEL_LENGTH);
    if (!n || n === e.label) {
      els.padNameInput.value = e.label;
      return;
    }
    e.label = n;
    afterMutate();
    savePads();
    updatePadContent();
    update();
    setStatus(`Renamed to ${n}`);
  }

  function trackLabelText(pad) {
    if (!pad?.locked || !pad.videoId) return "";
    const title = pad.trackTitle || pad.videoId;
    return `Locked: ${title}`;
  }

  function syncLockButton(pad) {
    if (!els.padLockBtn) return;
    const locked = Boolean(pad?.locked && pad.videoId);
    els.padLockBtn.setAttribute("aria-pressed", String(locked));
    els.padLockBtn.textContent = locked ? "Unlock" : "Lock";
    els.padLockBtn.title = locked
      ? "Unlock this pad so it follows the current playlist track"
      : "Lock this pad to the current track so it survives playlist changes";
  }

  function update() {
    const e = selected();
    const n = formatTimestamp(e.timestamp);
    els.editorPadTitle.textContent = e.label;
    els.selectedPadLabel.textContent = e.label;
    els.selectedTimeLabel.textContent = n;
    els.timestampInput.value = n;
    if (document.activeElement !== els.padNameInput) els.padNameInput.value = e.label;
    if (e.length) els.padSliceSelect.querySelector('[value="cut"]').textContent = `Cut ${e.length.toFixed(2)}s`;
    els.padSliceSelect.value = e.length ? "cut" : e.slice === null ? "global" : String(SLICE_VALUES.indexOf(e.slice));
    els.padRateSelect.value = String(e.rate || 1);
    els.timeline.setAttribute("aria-valuenow", String(Math.floor(e.timestamp)));
    els.timestampJog.setAttribute("aria-valuenow", String(Math.floor(e.timestamp)));
    els.timestampJog.setAttribute("aria-valuemax", String(Math.floor(state.duration || 0)));
    els.timestampJog.setAttribute("aria-valuetext", n);
    if (els.padTrackLabel) {
      const text = trackLabelText(e);
      els.padTrackLabel.hidden = !text;
      els.padTrackLabel.textContent = text;
      els.padTrackLabel.title = text;
    }
    syncLockButton(e);
    els.padLoopBtn.setAttribute("aria-pressed", String(Boolean(e.loop)));
    updateTimeline();
  }

  function buildTimelineMarkers() {
    if (!els.timelineMarkers) return;
    els.timelineMarkers.innerHTML = "";
    els.timelineMarkerEls = state.pads.map(() => {
      const e = document.createElement("span");
      e.className = "timeline-marker";
      els.timelineMarkers.append(e);
      return e;
    });
  }

  function updateTimeline() {
    if (!els.timelineMarkers) return;
    const e = state.duration || 1;
    state.pads.forEach((m, w) => {
      const g = els.timelineMarkerEls[w];
      if (!g) return;
      g.style.left = `${(m.timestamp / e) * 100}%`;
      g.classList.toggle("is-selected", w === state.selectedPad);
    });
    const n = selected();
    els.timelineHandle.style.left = `${(n.timestamp / e) * 100}%`;
  }

  function onTimelineDown(e) {
    e.preventDefault();
    snapshotForUndo();
    draggingTimeline = true;
    els.timeline.setPointerCapture?.(e.pointerId);
    moveTimeline(e);
  }

  function onTimelineMove(e) {
    if (draggingTimeline) moveTimeline(e);
  }

  function onTimelineUp() {
    if (!draggingTimeline) return;
    draggingTimeline = false;
    afterMutate();
    savePads();
  }

  function moveTimeline(e) {
    const n = els.timeline.getBoundingClientRect();
    const m = Math.min(1, Math.max(0, (e.clientX - n.left) / n.width));
    selected().timestamp = clampPadTime(m * (state.duration || 0));
    updatePadContent();
    update();
  }

  function onJogDown(e) {
    e.preventDefault();
    draggingJog = true;
    jogLastX = e.clientX;
    els.timestampJog.setPointerCapture?.(e.pointerId);
  }

  function onJogMove(e) {
    if (!draggingJog) return;
    const n = e.clientX - jogLastX;
    jogLastX = e.clientX;
    if (n !== 0) nudgeSelected(n * JOG_SCALE);
  }

  function onJogUp() {
    draggingJog = false;
  }

  function onJogWheel(e) {
    e.preventDefault();
    const n = e.shiftKey ? 1 : 0.1;
    const m = e.deltaY < 0 ? 1 : -1;
    nudgeSelected(n * m);
  }

  function bindEvents() {
    els.timestampInput.addEventListener("change", commitTimestampInput);
    els.padNameInput.addEventListener("change", commitPadName);
    document.querySelectorAll("[data-nudge]").forEach((e) => {
      e.addEventListener("click", () => nudgeSelected(Number(e.dataset.nudge)));
    });
    els.padSliceSelect.addEventListener("change", () => {
      const e = els.padSliceSelect.value;
      const n = selected();
      n.length = null;
      n.slice = e === "global" ? null : SLICE_VALUES[Number(e)];
      afterMutate();
      savePads();
      setStatus(e === "global" ? `${n.label} uses global slice` : `${n.label} slice: ${SLICE_LABELS[Number(e)]}`);
    });
    els.padRateSelect.addEventListener("change", () => {
      const e = selected();
      e.rate = Number(els.padRateSelect.value) || 1;
      afterMutate();
      savePads();
      setStatus(`${e.label} rate: ${e.rate}x`);
    });
    els.timeline.addEventListener("pointerdown", onTimelineDown);
    els.timelineHandle.addEventListener("pointerdown", onTimelineDown);
    window.addEventListener("pointermove", onTimelineMove);
    window.addEventListener("pointerup", onTimelineUp);
    window.addEventListener("pointercancel", onTimelineUp);
    els.timestampJog.addEventListener("pointerdown", onJogDown);
    window.addEventListener("pointermove", onJogMove);
    window.addEventListener("pointerup", onJogUp);
    window.addEventListener("pointercancel", onJogUp);
    els.timestampJog.addEventListener("wheel", onJogWheel, { passive: false });
  }

  return {
    bindEvents,
    update,
    buildTimelineMarkers,
    updateTimeline,
    nudgeSelected,
    clampPadTime,
    clampAllPads,
  };
}

export { createPadEditor };
