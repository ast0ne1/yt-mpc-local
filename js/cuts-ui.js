import { formatTimestamp } from "./utils.js";
import { saveCuts } from "./storage.js";
import { DEFAULT_CUT_SEC, clampCut, freePads, markPoint, moveEdge, padSeconds, viewWindow } from "./cuts-core.js";

const MIN_SPAN = 2;
const EDGE_PREVIEW_SEC = 0.8;
const SEEK_SETTLE_MS = 1200;

/**
 * The Chop panel: watch the video, mark cuts, trim them and put them on pads. It drives the
 * on-screen player itself, so pads use the other voices while it's open.
 */
function createCutsUi({ state, pool, setStatus, snapshotForUndo, savePads, refreshPads, setPadLoop, silencePad, sampler, globalSlice }) {
  const isCovered = (index) => sampler.has(index);
  const $ = (name) => document.querySelector(`#cuts-${name}`);
  const el = {};
  let open = false;
  let target = null; // { cut: id } or { pad: index }
  let edge = "start";
  let view = { from: 0, to: 10 };
  let armed = false;
  let drag = null;
  let preview = null;
  let holdPauseUntil = 0;
  let frame = 0;
  let nextId = 1;
  let recordingLoop = null;
  let shown = "";

  // ---- The player ----

  const player = () => (pool.primary?.ready ? pool.primary.player : null);
  const now = () => Number(player()?.getCurrentTime?.()) || 0;
  const isPlaying = () => [1, 3].includes(player()?.getPlayerState?.());

  function seek(time, play) {
    const p = player();
    if (!p || !state.duration) return;
    // A player that hasn't started yet begins playing when it's moved.
    if (!play && !isPlaying()) holdPauseUntil = performance.now() + SEEK_SETTLE_MS;
    else holdPauseUntil = 0;
    p.seekTo(Math.min(Math.max(0, time), state.duration), true);
    if (play) p.playVideo();
    state.cuts.forEach((c) => { c.open = false; });
  }

  function watch(time) {
    preview = null;
    seek(time, isPlaying());
  }

  function togglePlay() {
    const p = player();
    if (!p || !state.duration) return setStatus("Load a video first");
    preview = null;
    holdPauseUntil = 0;
    if (isPlaying()) p.pauseVideo();
    else p.playVideo();
  }

  /** Play from one time to another on the on-screen player. */
  function audition(from, to, loop) {
    preview = { from, to, loop, askedAt: performance.now(), stopAt: 0 };
    seek(from, true);
  }

  /** Play part of what's being trimmed: a recorded pad from its recording, anything else on the video. */
  function auditionPart(t, from, to, loop) {
    clearTimeout(recordingLoop);
    recordingLoop = null;
    if (!t.take) return audition(from, to, loop);
    const rate = state.pads[target.pad].rate || 1;
    sampler.play(target.pad, 1, { rate, from, to });
    if (loop) {
      recordingLoop = setTimeout(() => {
        const next = current();
        if (el.loop.checked && next?.take) auditionPart(next, next.start, next.start + next.length, true);
        else recordingLoop = null;
      }, ((to - from) / rate) * 1000);
    }
  }

  /** Stops a loop. Returns true if one was running. */
  function stopLoop() {
    const running = Boolean(recordingLoop || preview?.loop);
    clearTimeout(recordingLoop);
    recordingLoop = null;
    if (preview?.loop) player()?.pauseVideo();
    preview = null;
    return running;
  }

  /** Stops a preview, but not a video that's just being watched. */
  function stopPreview() {
    const playing = Boolean(preview);
    stopLoop();
    if (playing) holdStill();
  }

  /** Pause, also when the player is still loading and would start a moment later. */
  function holdStill() {
    holdPauseUntil = performance.now() + SEEK_SETTLE_MS;
    player()?.pauseVideo();
  }

  /** A pad was hit: only the pad should be heard, so the video on screen waits. */
  function padPlayed() {
    if (!open) return;
    stopPreview();
    if (isPlaying()) holdStill();
  }

  function auditionTarget() {
    if (stopLoop()) return;
    const t = current();
    if (t && !t.blocked) auditionPart(t, t.start, t.start + t.length, Boolean(t.loop));
  }

  /** Loop belongs to the cut or pad, and goes with a cut when it's put on a pad. */
  function setLoop(on) {
    if (target?.cut) {
      state.cuts.forEach((c) => { if (c.id === target.cut) c.loop = on; });
      saveCuts(state.videoId, state.cuts);
    } else if (target) {
      setPadLoop(target.pad, on);
    }
    if (!on) stopLoop();
    render();
  }

  function runPreview(time) {
    if (!preview) return;
    const t = performance.now();
    if (!preview.stopAt) {
      // Straight after a seek the player can still report the old position.
      const arrived = player().getPlayerState() === 1 && time >= preview.from - 0.3 && time <= preview.from + 0.6;
      if (arrived) preview.stopAt = t + ((preview.to - Math.max(time, preview.from)) / speed()) * 1000;
      else if (t - preview.askedAt > 8000) preview = null;
      return;
    }
    if (t < preview.stopAt) return;
    if (preview.loop && el.loop.checked) return audition(preview.from, preview.to, true);
    preview = null;
    player().pauseVideo();
  }

  const speed = () => Number(el.speed.value) || 1;

  function onPlayerState(code) {
    if (code === 1 && open && performance.now() < holdPauseUntil) player().pauseVideo();
  }

  // ---- What is being trimmed ----

  function current() {
    if (target?.cut) {
      const cut = state.cuts.find((c) => c.id === target.cut);
      return cut ? { ...cut, name: `Cut ${state.cuts.indexOf(cut) + 1}` } : null;
    }
    const pad = target && state.pads[target.pad];
    if (!pad) return null;
    const chop = sampler.pad(target.pad);
    if (chop) {
      const take = sampler.take(chop.takeId);
      return { start: chop.start, length: chop.end - chop.start, name: pad.label, loop: pad.loop, take, total: take.buffer.duration };
    }
    if (pad.locked && pad.videoId !== state.videoId) return { name: pad.label, blocked: "This pad is locked to another track. Load that track to trim it." };
    const length = padSeconds(pad, globalSlice()) * (pad.length ? pad.rate || 1 : 1) || DEFAULT_CUT_SEC;
    return { ...clampCut({ start: pad.timestamp, length }, state.duration), name: pad.label, loop: pad.loop };
  }

  /** How long the thing being trimmed comes from: the recording or the video. */
  const totalOf = (t) => t?.total || state.duration;

  function change({ start, length }) {
    if (current()?.take) {
      sampler.setRange(target.pad, start, start + length);
      return;
    }
    if (target?.cut) {
      state.cuts = state.cuts.map((c) => (c.id === target.cut ? { ...c, start, length, open: false } : c)).sort((a, b) => a.start - b.start);
      saveCuts(state.videoId, state.cuts);
    } else {
      Object.assign(state.pads[target.pad], { timestamp: start, length });
      savePads();
      refreshPads();
    }
    render();
  }

  function setTarget(next) {
    if (recordingLoop) stopLoop();
    target = next;
    edge = "start";
    fit();
    render();
  }

  function fit(zoom = 1) {
    const t = current();
    if (!t || t.blocked) return;
    const span = Math.max(MIN_SPAN, t.length * 1.8 * zoom);
    view = viewWindow(t.start + t.length / 2, span, totalOf(t));
    shown = t.take?.id || "video";
  }

  function zoom(factor) {
    const t = current();
    if (!t || t.blocked) return;
    const span = Math.max(0.5, (view.to - view.from) * factor);
    const middle = edge === "end" ? t.start + t.length : t.start;
    view = viewWindow(t.length < span ? t.start + t.length / 2 : middle, span, totalOf(t));
    render();
  }

  function nudge(which, seconds) {
    const t = current();
    if (!t || t.blocked) return;
    edge = which;
    change(moveEdge(t, which, (which === "end" ? t.start + t.length : t.start) + seconds, totalOf(t)));
    keepInView();
  }

  function keepInView() {
    const t = current();
    if (t && !t.blocked && (t.start < view.from || t.start + t.length > view.to)) {
      fit();
      render();
    }
  }

  // ---- Cuts ----

  function mark() {
    if (!state.duration) return setStatus("Load a video first");
    const result = markPoint(state.cuts, now(), state.duration, nextId);
    if (!result) return setStatus("That's the most cuts a video can have. Put some on pads first");
    snapshotForUndo();
    nextId += 1;
    state.cuts = result.cuts;
    preview = null;
    saveCuts(state.videoId, state.cuts);
    setTarget({ cut: result.id });
    setStatus("Cut started. Press N to end it");
  }

  function endHere() {
    const t = current();
    if (!t || t.blocked) return setStatus("Start a cut first");
    if (t.take) return setStatus("This pad is a recording. Drag its ends to trim it");
    const time = now();
    if (time <= t.start) return setStatus("The end has to come after the start");
    snapshotForUndo();
    edge = "end";
    change(moveEdge(t, "end", time, state.duration));
    fit();
    render();
    setStatus(`${t.name} ended`);
  }

  function remove() {
    if (!target?.cut) return;
    snapshotForUndo();
    const at = state.cuts.findIndex((c) => c.id === target.cut);
    state.cuts = state.cuts.filter((c) => c.id !== target.cut);
    saveCuts(state.videoId, state.cuts);
    const next = state.cuts[Math.min(at, state.cuts.length - 1)];
    setTarget(next ? { cut: next.id } : { pad: state.selectedPad });
    setStatus("Cut deleted");
  }

  function place(cut, index) {
    silencePad(index);
    const pad = state.pads[index];
    const old = pad.length ? { id: nextId++, start: pad.timestamp, length: pad.length, loop: Boolean(pad.loop), open: false } : null;
    Object.assign(pad, { timestamp: cut.start, length: cut.length, loop: Boolean(cut.loop), slice: null, rate: 1 });
    state.cuts = [...state.cuts.filter((c) => c.id !== cut.id), ...(old ? [old] : [])].sort((a, b) => a.start - b.start);
    return Boolean(old);
  }

  function placed() {
    saveCuts(state.videoId, state.cuts);
    savePads();
    refreshPads();
  }

  function arm(on) {
    armed = on && Boolean(target?.cut);
    document.body.classList.toggle("cut-armed", armed);
    if (armed) setStatus("Press the pad you want it on");
    render();
  }

  /** While a cut is waiting for a pad, the next pad hit takes it instead of playing. */
  function takePad(index) {
    if (!armed) return false;
    const pad = state.pads[index];
    const cut = state.cuts.find((c) => c.id === target?.cut);
    if (!cut) {
      arm(false);
      return false;
    }
    if (pad.locked || isCovered(index)) {
      setStatus(pad.locked ? `${pad.label} is locked. Pick another pad` : `${pad.label} has a recording. Pick another pad`);
      return true;
    }
    snapshotForUndo();
    stopPreview();
    const swapped = place(cut, index);
    arm(false);
    target = { pad: index };
    placed();
    setStatus(swapped ? `Now on ${pad.label}. Its old cut is back in the list` : `Now on ${pad.label}`);
    return true;
  }

  function fillPads() {
    const free = freePads(state.pads, isCovered);
    const cuts = state.cuts.slice(0, free.length);
    if (!cuts.length) return setStatus(state.cuts.length ? "No free pads. Reset or replace one first" : "Mark some cuts first");
    snapshotForUndo();
    cuts.forEach((cut, i) => place(cut, free[i]));
    placed();
    setTarget({ pad: free[0] });
    setStatus(`${cuts.length} cut${cuts.length === 1 ? "" : "s"} put on pads`);
  }

  // ---- Drawing ----

  const percent = (time, from, to) => ((time - from) / (to - from || 1)) * 100;

  function region(box, start, end, from, to, className) {
    if (end < from || start > to) return;
    const a = Math.max(0, percent(start, from, to));
    const node = document.createElement("span");
    node.className = className;
    node.style.left = `${a}%`;
    node.style.width = `${Math.min(100, percent(end, from, to)) - a}%`;
    box.append(node);
  }

  function render() {
    if (!open) return;
    const t = current();
    const ready = Boolean(t && !t.blocked && totalOf(t));
    if (ready && shown !== (t.take?.id || "video")) fit();
    const total = state.duration || 1;

    el.name.textContent = t ? t.name : "Nothing selected";
    el.info.textContent = t?.blocked || (ready ? `${formatTimestamp(t.start)} to ${formatTimestamp(t.start + t.length)} · ${t.length.toFixed(2)}s` : "");

    el.overviewMarks.replaceChildren();
    state.pads.forEach((pad, i) => {
      if (isCovered(i) || (pad.locked && pad.videoId !== state.videoId)) return;
      region(el.overviewMarks, pad.timestamp, pad.timestamp + (pad.length || 0), 0, total, "cuts-pad-mark");
    });
    state.cuts.forEach((c) => region(el.overviewMarks, c.start, c.start + c.length, 0, total, `cuts-region${c.id === target?.cut ? " is-selected" : ""}`));
    if (ready && !t.take) region(el.overviewMarks, view.from, view.to, 0, total, "cuts-view");

    el.stripMarks.replaceChildren();
    if (ready) {
      const span = view.to - view.from;
      const step = [0.1, 0.5, 1, 5, 10, 30, 60].find((s) => span / s <= 12) || 120;
      for (let s = Math.ceil(view.from / step) * step; s < view.to; s += step) {
        const tick = document.createElement("span");
        tick.className = "cuts-tick";
        tick.style.left = `${percent(s, view.from, view.to)}%`;
        tick.textContent = formatTimestamp(s, step < 1).replace(/00$/, "");
        el.stripMarks.append(tick);
      }
      if (!t.take) state.cuts.forEach((c) => c.id !== target?.cut && region(el.stripMarks, c.start, c.start + c.length, view.from, view.to, "cuts-region"));
      region(el.stripMarks, t.start, t.start + t.length, view.from, view.to, "cuts-region is-selected");
    }
    drawWave(ready ? t.take : null);
    for (const [which, node] of [["start", el.handleStart], ["end", el.handleEnd]]) {
      node.hidden = !ready;
      if (!ready) continue;
      const time = which === "end" ? t.start + t.length : t.start;
      node.style.left = `${percent(time, view.from, view.to)}%`;
      node.classList.toggle("is-active", edge === which);
      node.setAttribute("aria-valuenow", time.toFixed(2));
      node.setAttribute("aria-valuetext", formatTimestamp(time));
    }

    el.list.replaceChildren(
      ...state.cuts.map((c, i) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "cuts-chip";
        chip.setAttribute("aria-pressed", String(c.id === target?.cut));
        chip.textContent = `${i + 1} · ${formatTimestamp(c.start, false)} · ${c.length.toFixed(1)}s`;
        chip.addEventListener("click", () => {
          arm(false);
          setTarget({ cut: c.id });
          auditionTarget();
        });
        return chip;
      }),
    );
    el.list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    el.empty.hidden = state.cuts.length > 0;

    el.panel.querySelectorAll("[data-trim]").forEach((b) => { b.disabled = !ready; });
    el.audition.disabled = !ready;
    el.loop.disabled = !ready;
    el.loop.checked = Boolean(t?.loop);
    el.put.disabled = !target?.cut;
    el.put.setAttribute("aria-pressed", String(armed));
    el.put.textContent = armed ? "Now press a pad…" : "Put on a pad";
    el.fill.disabled = !state.cuts.length;
    el.remove.disabled = !target?.cut;
  }

  /** YouTube's sound can't be read, so only recordings have a waveform. */
  function drawWave(take) {
    el.wave.hidden = !take;
    if (!take) return;
    const { clientWidth: w, clientHeight: h } = el.wave;
    const scale = window.devicePixelRatio || 1;
    el.wave.width = w * scale;
    el.wave.height = h * scale;
    const c = el.wave.getContext("2d");
    c.scale(scale, scale);
    c.fillStyle = "#d8d8d8";
    const data = take.buffer.getChannelData(0);
    const rate = take.buffer.sampleRate;
    const each = ((view.to - view.from) * rate) / w;
    for (let x = 0; x < w; x += 1) {
      const from = Math.floor(view.from * rate + x * each);
      const to = Math.min(data.length, Math.ceil(from + each));
      const step = Math.max(1, Math.floor((to - from) / 200));
      let peak = 0;
      for (let i = from; i < to; i += step) peak = Math.max(peak, Math.abs(data[i]));
      const bar = Math.max(1, peak * (h - 6));
      c.fillRect(x, (h - bar) / 2, 1, bar);
    }
  }

  function tick() {
    frame = requestAnimationFrame(tick);
    if (!player()) return;
    const time = now();
    el.time.textContent = formatTimestamp(time);
    el.play.textContent = isPlaying() ? "Pause" : "Play";
    el.overviewHead.style.left = `${percent(time, 0, state.duration || 1)}%`;
    const at = percent(time, view.from, view.to);
    el.stripHead.hidden = shown !== "video" || at < 0 || at > 100;
    el.stripHead.style.left = `${at}%`;
    runPreview(time);
  }

  // ---- Pointer ----

  function timeAt(box, event, from, to) {
    const r = box.getBoundingClientRect();
    return from + Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)) * (to - from);
  }

  function grab(which) {
    return (event) => {
      event.preventDefault();
      event.stopPropagation();
      const t = current();
      if (!t.take) snapshotForUndo();
      edge = which;
      const time = which === "end" ? t.start + t.length : t.start;
      drag = { which, offset: time - timeAt(el.strip, event, view.from, view.to), moved: false };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      event.currentTarget.focus({ preventScroll: true });
      render();
    };
  }

  function onMove(event) {
    if (!drag) return;
    drag.moved = true;
    change(moveEdge(current(), drag.which, timeAt(el.strip, event, view.from, view.to) + drag.offset, totalOf(current())));
  }

  /** Letting go plays the part you just moved: the opening for a start, the last moment for an end. */
  function onUp() {
    if (!drag) return;
    const { which, moved } = drag;
    drag = null;
    const t = current();
    if (!moved || !t || t.blocked) return;
    const end = t.start + t.length;
    if (which === "start") auditionPart(t, t.start, Math.min(end, t.start + EDGE_PREVIEW_SEC), false);
    else auditionPart(t, Math.max(t.start, end - EDGE_PREVIEW_SEC), end, false);
  }

  // ---- Opening, closing, keys ----

  function toggle(on = !open) {
    if (on === open) return;
    open = on;
    arm(false);
    el.panel.hidden = !open;
    el.button.setAttribute("aria-pressed", String(open));
    document.body.classList.toggle("cuts-visible", open);
    pool.setReserved(open);
    cancelAnimationFrame(frame);
    stopLoop();
    if (open) {
      pool.pausePrimary();
      pool.cueSlot(pool.primary, state.videoId);
      player()?.setVolume?.(100);
      player()?.setPlaybackRate?.(speed());
      setTarget({ pad: state.selectedPad });
      tick();
    } else {
      player()?.pauseVideo?.();
      player()?.setPlaybackRate?.(1);
    }
  }

  /** Returns true when the key was for this panel. */
  function onKey(event) {
    if (!open) return false;
    const key = event.key.toLowerCase();
    const step = event.shiftKey ? 0.1 : 0.01;
    const actions = {
      m: mark,
      n: endHere,
      b: auditionTarget,
      " ": togglePlay,
      arrowleft: () => nudge(edge, -step),
      arrowright: () => nudge(edge, step),
      delete: remove,
      escape: () => (armed ? arm(false) : toggle(false)),
    };
    if (!actions[key]) return false;
    event.preventDefault();
    if (!event.repeat || key.startsWith("arrow")) actions[key]();
    return true;
  }

  function bindEvents() {
    const names = ["panel", "play", "time", "speed", "close", "overview", "strip", "mark", "end", "name", "info", "audition", "loop", "list", "empty", "put", "fill", "remove", "wave"];
    names.forEach((name) => { el[name] = $(name); });
    Object.assign(el, {
      button: document.querySelector("#cuts-btn"),
      overviewMarks: $("overview-marks"), overviewHead: $("overview-head"),
      stripMarks: $("strip-marks"), stripHead: $("strip-head"),
      handleStart: $("handle-start"), handleEnd: $("handle-end"),
    });
    el.button.addEventListener("click", () => toggle());
    el.close.addEventListener("click", () => toggle(false));
    document.querySelector("#seq-btn").addEventListener("click", () => toggle(false));
    el.play.addEventListener("click", togglePlay);
    el.speed.addEventListener("change", () => {
      player()?.setPlaybackRate?.(speed());
      el.speed.blur();
    });
    el.mark.addEventListener("click", mark);
    el.end.addEventListener("click", endHere);
    el.audition.addEventListener("click", auditionTarget);
    el.loop.addEventListener("change", () => {
      setLoop(el.loop.checked);
      el.loop.blur();
    });
    el.put.addEventListener("click", () => arm(!armed));
    el.fill.addEventListener("click", fillPads);
    el.remove.addEventListener("click", remove);
    el.panel.querySelectorAll("[data-skip]").forEach((b) => b.addEventListener("click", () => watch(now() + Number(b.dataset.skip))));
    el.panel.querySelectorAll("[data-zoom]").forEach((b) => b.addEventListener("click", () => zoom(Number(b.dataset.zoom))));
    el.panel.querySelectorAll("[data-cut-edge]").forEach((b) => b.addEventListener("click", () => nudge(b.dataset.cutEdge, Number(b.dataset.by))));
    el.overview.addEventListener("pointerdown", (e) => watch(timeAt(el.overview, e, 0, state.duration)));
    el.strip.addEventListener("pointerdown", (e) => {
      const t = current();
      const time = timeAt(el.strip, e, view.from, view.to);
      if (!t?.take) return watch(time);
      stopLoop();
      const end = t.start + t.length;
      auditionPart(t, time < end ? time : t.start, end, false);
    });
    el.handleStart.addEventListener("pointerdown", grab("start"));
    el.handleEnd.addEventListener("pointerdown", grab("end"));
    el.handleStart.addEventListener("focus", () => { edge = "start"; render(); });
    el.handleEnd.addEventListener("focus", () => { edge = "end"; render(); });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    // Clicking the video moves the keyboard into YouTube's frame; take it back so M and N keep working.
    window.addEventListener("blur", () => {
      setTimeout(() => {
        if (open && document.activeElement?.tagName === "IFRAME") {
          document.activeElement.blur();
          window.focus();
        }
      }, 0);
    });
  }

  return {
    bindEvents,
    onKey,
    takePad,
    padPlayed,
    onPlayerState,
    isOpen: () => open,
    /** A pad was picked: trim that one. */
    padSelected: (index) => { if (open && !armed) setTarget({ pad: index }); },
    /** Pads or cuts were replaced from outside (undo, a new video, Random). */
    reload() {
      state.cuts.forEach((c) => { nextId = Math.max(nextId, c.id + 1); });
      if (!open) return;
      if (target?.cut && !state.cuts.some((c) => c.id === target.cut)) target = { pad: state.selectedPad };
      preview = null;
      if (!drag) fit();
      render();
    },
    render,
  };
}

export { createCutsUi };
