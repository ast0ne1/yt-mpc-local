import { MAX_TAKE_SEC, barsToSeconds, encodeWav, pickInput } from "./sampler-core.js";

const EDGE_PX = 8;

/** The "Record an input" window: choose an input, record, chop, and adjust chops on the waveform. */
function createSamplerUi({ sampler, getPads, getSelected, onPick }) {
  const $ = (id) => document.querySelector(`#sampler-${id}`);
  const els = Object.fromEntries(
    ["btn", "dialog", "close", "status", "connect", "input", "device", "level", "length", "bpm", "wait", "record", "take",
      "wave", "range", "chop", "wav", "choke", "edit", "pad", "clear-pad", "clear-all"].map((id) => [id, $(id)]),
  );
  let recording = false;
  let lost = false;
  let drag = null;
  let shape = null;

  function status(message, isError = false) {
    els.status.textContent = message;
    els.status.classList.toggle("is-error", isError);
  }

  function describe(error) {
    if (error?.name === "NotAllowedError") {
      return "No access to the input. Allow the microphone for this page in the browser, and in Windows under Settings > Privacy & security > Microphone. The FM-1 counts as a microphone.";
    }
    if (error?.name === "NotFoundError" || error?.name === "OverconstrainedError") {
      return "That input isn't there any more. Check the cable and connect again.";
    }
    if (error?.name === "NotReadableError") return "Another program is using that input. Close it and connect again.";
    return `Couldn't open the input: ${error?.message || error}`;
  }

  async function connect(deviceId = "") {
    if (!navigator.mediaDevices?.getUserMedia) {
      status("Recording only works at localhost or over https.", true);
      return;
    }
    els.connect.disabled = true;
    lost = false;
    status("Connecting...");
    try {
      const inputs = await sampler.listInputs();
      if (!inputs.length) {
        status("No audio inputs found. Check the cable and connect again.", true);
        return;
      }
      const chosen = pickInput(inputs, deviceId);
      els.device.replaceChildren(...inputs.map((d) => new Option(d.label || "Audio input", d.deviceId)));
      els.device.value = chosen.deviceId;
      await sampler.openInput(chosen.deviceId, { onLevel, onStarted, onDone, onLost });
      // Closed while the browser was asking for access.
      if (!els.dialog.open) {
        sampler.closeInput();
        return;
      }
      els.input.hidden = false;
      els.connect.hidden = true;
      status("Play something: the level should move. For a loop that starts on the beat, stop the FM-1, press Record, then press play on it.");
    } catch (error) {
      disconnect();
      status(describe(error), true);
    } finally {
      els.connect.disabled = false;
    }
  }

  function disconnect() {
    sampler.closeInput();
    setRecording(false);
    els.input.hidden = true;
    els.connect.hidden = false;
    els.level.value = 0;
  }

  function onLevel(peak) {
    els.level.value = Math.min(1, peak);
  }

  function onStarted() {
    status("Recording...");
  }

  function onDone(take) {
    setRecording(false);
    if (!take) status("Nothing was recorded.");
    else if (lost && !take.silent) status("The input was unplugged. What was recorded so far is kept.", true);
    else if (take.silent) status("Only silence came in. Turn up MASTER on the FM-1 and check that it's playing.", true);
    else {
      status(
        take.clipped
          ? "Recorded, but the level hit the top. Turn the FM-1 down a little if it sounds rough. Now chop it onto the pads."
          : "Recorded. Now chop it onto the pads.",
      );
    }
    sync();
  }

  function onLost() {
    disconnect();
    lost = true;
    status("The input was unplugged.", true);
  }

  function setRecording(on) {
    recording = on;
    els.record.textContent = on ? "Stop" : "Record";
    els.record.setAttribute("aria-pressed", String(on));
    for (const el of [els.device, els.length, els.bpm, els.wait, els.chop]) el.disabled = on;
  }

  function toggleRecord() {
    if (recording) {
      sampler.stopRecording();
      return;
    }
    const bpm = Math.min(240, Math.max(40, Number(els.bpm.value) || 96));
    els.bpm.value = String(bpm);
    const bars = Number(els.length.value);
    const waitForSound = els.wait.checked;
    const seconds = bars ? barsToSeconds(bars, bpm) : MAX_TAKE_SEC;
    if (!sampler.startRecording({ seconds, waitForSound })) return;
    setRecording(true);
    status(waitForSound ? "Ready. Press play on the FM-1." : "Recording...");
  }

  // ---- Waveform ----

  /** The take on show: the selected pad's own, or else the latest. */
  function shownTake() {
    const pad = sampler.pad(getSelected());
    return (pad && sampler.take(pad.takeId)) || sampler.latestTake();
  }

  function chopsOf(take) {
    return getPads()
      .map((pad, index) => ({ index, label: pad.label, key: pad.keyBinding.toUpperCase(), chop: sampler.pad(index) }))
      .filter((row) => row.chop?.takeId === take.id);
  }

  /** Highest value per pixel column, worked out once per take and width. */
  function peaks(take, width) {
    if (shape?.id === take.id && shape.width === width) return shape.values;
    const [left, right] = take.channels;
    const per = left.length / width;
    const values = new Float32Array(width);
    for (let x = 0; x < width; x += 1) {
      const end = Math.min(left.length, Math.ceil((x + 1) * per));
      for (let i = Math.floor(x * per); i < end; i += 1) {
        values[x] = Math.max(values[x], Math.abs(left[i]), Math.abs(right[i]));
      }
    }
    shape = { id: take.id, width, values };
    return values;
  }

  function draw() {
    const take = shownTake();
    if (!take || !els.dialog.open) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(els.wave.clientWidth * ratio);
    const height = Math.round(els.wave.clientHeight * ratio);
    if (!width || !height) return;
    els.wave.width = width;
    els.wave.height = height;
    const g = els.wave.getContext("2d");
    const css = getComputedStyle(els.wave);
    const x = (seconds) => (seconds / take.buffer.duration) * width;
    const rows = chopsOf(take);
    const selected = rows.find((row) => row.index === getSelected());

    if (selected) {
      g.fillStyle = css.getPropertyValue("--wave-selected");
      g.fillRect(x(selected.chop.start), 0, x(selected.chop.end) - x(selected.chop.start), height);
    }
    g.fillStyle = css.getPropertyValue("--wave-line");
    peaks(take, width).forEach((v, i) => {
      const h = Math.max(1, v * height * 0.8);
      g.fillRect(i, (height - h) / 2, 1, h);
    });
    g.font = `${11 * ratio}px ${css.fontFamily}`;
    rows.forEach((row) => {
      const on = row === selected;
      g.fillStyle = css.getPropertyValue(on ? "--wave-edge" : "--wave-mark");
      g.fillRect(Math.round(x(row.chop.start)), 0, (on ? 2 : 1) * ratio, height);
      if (on) g.fillRect(Math.round(x(row.chop.end)) - 2 * ratio, 0, 2 * ratio, height);
      g.fillText(row.key, x(row.chop.start) + 5 * ratio, 13 * ratio);
    });
  }

  function secondsAt(event, take) {
    const box = els.wave.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * take.buffer.duration;
  }

  /** Which edge of the selected chop is under the pointer, if any. */
  function edgeAt(event, take) {
    const pad = sampler.pad(getSelected());
    if (pad?.takeId !== take.id) return "";
    const at = secondsAt(event, take);
    const reach = (EDGE_PX / els.wave.clientWidth) * take.buffer.duration;
    const near = [["start", Math.abs(at - pad.start)], ["end", Math.abs(at - pad.end)]].sort((a, b) => a[1] - b[1])[0];
    return near[1] <= reach ? near[0] : "";
  }

  function onWaveDown(event) {
    const take = shownTake();
    if (!take) return;
    event.preventDefault();
    const edge = edgeAt(event, take);
    if (edge) {
      drag = { edge, index: getSelected() };
      els.wave.setPointerCapture(event.pointerId);
      return;
    }
    const at = secondsAt(event, take);
    const hit = chopsOf(take).find(({ chop }) => at >= chop.start && at < chop.end);
    if (hit) onPick(hit.index);
  }

  function onWaveMove(event) {
    const take = shownTake();
    if (!take) return;
    if (drag) sampler.moveEdge(drag.index, drag.edge, secondsAt(event, take));
    else els.wave.style.cursor = edgeAt(event, take) ? "ew-resize" : "pointer";
  }

  function onWaveUp() {
    if (!drag) return;
    const { index } = drag;
    drag = null;
    onPick(index);
  }

  // ---- Buttons ----

  function chop() {
    const count = sampler.chop(els.range.value);
    if (count) status(`Chopped onto ${count} pads. Play them, or click a chop and drag its edges.`);
  }

  function downloadWav() {
    const take = shownTake();
    if (!take) return;
    const url = URL.createObjectURL(new Blob([encodeWav(take.channels, take.sampleRate)], { type: "audio/wav" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `yt-mpc-${take.id}.wav`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function nudge(event) {
    const button = event.target.closest("[data-edge]");
    const pad = button && sampler.pad(getSelected());
    if (!pad) return;
    const { edge } = button.dataset;
    sampler.moveEdge(getSelected(), edge, pad[edge] + Number(button.dataset.ms) / 1000);
    onPick(getSelected());
  }

  function sync() {
    if (!els.dialog.open) return;
    const index = getSelected();
    const pad = sampler.pad(index);
    els.take.hidden = !shownTake();
    els.edit.hidden = !pad;
    els["clear-pad"].disabled = !pad;
    els["clear-all"].disabled = !sampler.any();
    if (pad) els.pad.textContent = `${getPads()[index].label}: ${Math.round((pad.end - pad.start) * 1000)} ms`;
    draw();
  }

  function bindEvents() {
    els.btn.addEventListener("click", () => {
      els.dialog.showModal();
      sync();
    });
    els.close.addEventListener("click", () => els.dialog.close());
    els.dialog.addEventListener("close", () => {
      if (recording) sampler.stopRecording();
      disconnect();
      status("Plug in the FM-1 by USB, then connect.");
    });
    els.connect.addEventListener("click", () => connect());
    els.device.addEventListener("change", () => connect(els.device.value));
    els.record.addEventListener("click", toggleRecord);
    els.chop.addEventListener("click", chop);
    els.wav.addEventListener("click", downloadWav);
    els.choke.addEventListener("change", () => sampler.setChoke(els.choke.checked));
    els.edit.addEventListener("click", nudge);
    els["clear-pad"].addEventListener("click", () => sampler.clear(getSelected()));
    els["clear-all"].addEventListener("click", () => sampler.clear());
    els.wave.addEventListener("pointerdown", onWaveDown);
    els.wave.addEventListener("pointermove", onWaveMove);
    els.wave.addEventListener("pointerup", onWaveUp);
    els.wave.addEventListener("pointercancel", onWaveUp);
    window.addEventListener("resize", draw);
  }

  return { bindEvents, sync };
}

export { createSamplerUi };
