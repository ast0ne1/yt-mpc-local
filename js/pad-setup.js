import { MIDI_BASE_NOTE } from "./midi.js";
import { createPadDevice } from "./pad-device.js";
import { ALL_SIZE, BANKS, PADS, PRESETS, flipRows, ledColor, readPad, screenPadFor } from "./pad-protocol.js";

const CONTROL_NAMES = ["", "Repeat", "Rate +", "Rate −", "Swing +", "Swing −", "Bank +", "Bank −", "Latch"];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The Pad setup dialog: reads, recolours and remaps an SMC-PAD Pocket. */
export function createPadSetup({ getPads, getFlip, setFlip, getLights, setLights, getPlaying }) {
  const $ = (id) => document.querySelector(`#pad-setup-${id}`);
  const ui = {};
  let device = null;
  let busy = false;
  let confirmTimer = null;

  const preset = () => Number(ui.preset.value);
  const bank = () => Number(ui.bank.value);

  function say(text, isError = false) {
    ui.status.textContent = text;
    ui.status.classList.toggle("is-error", isError);
  }

  // With flipped rows, a note plays the pad in the mirrored row. Works both ways.
  const flipped = (pad) => (getFlip() ? flipRows(pad) : pad);

  /** The LED colour for whichever app pad a hardware pad's note plays. */
  function colorForNote(note) {
    const pad = getPads()[flipped(note - MIDI_BASE_NOTE)];
    if (!pad) return null;
    return ledColor(getComputedStyle(document.documentElement).getPropertyValue(`--pad-color-${pad.colorIndex}`));
  }

  const cells = () => Array.from({ length: PADS }, (_, pad) => readPad(device.presets, preset(), bank(), pad));
  const playsApp = (cell) =>
    cell.type === 0 && !cell.control && cell.number >= MIDI_BASE_NOTE && cell.number < MIDI_BASE_NOTE + PADS;

  const WHITE = [250, 250, 250];

  /** Lights the pads that are playing, if that's switched on. */
  function updateLights() {
    if (!device?.info) return;
    const playing = getLights() ? new Set(getPlaying()) : new Set();
    const lights = new Map();
    if (playing.size) {
      const active = device.activePreset;
      for (let pad = 0; pad < PADS; pad += 1) {
        const cell = readPad(device.presets, active, device.activeBank(active), pad);
        if (!playsApp(cell) || !playing.has(flipped(cell.number - MIDI_BASE_NOTE))) continue;
        // A pad that's already white turns red, or nothing would seem to happen.
        lights.set(pad, cell.rgb.every((v) => v > 200) ? [250, 0, 0] : WHITE);
      }
    }
    device.setLights(lights);
  }

  /** Reaches the pad without opening the dialog, so the lights work right after switching MIDI on. */
  async function connectForLights() {
    if (!getLights() || device.info || busy) return;
    await connect();
    updateLights();
  }

  const pickedColor = () => [1, 3, 5].map((i) => Math.min(250, parseInt(ui.color.value.slice(i, i + 2), 16)));

  /** Gives one pad, or all of them, the picked colour. */
  function paint(only) {
    const colors = Array.from({ length: PADS }, (_, pad) => (only === undefined || pad === only ? pickedColor() : null));
    return run("Colouring…", () => device.setColors(preset(), bank(), colors),
      only === undefined ? "All pads coloured" : `Hardware pad ${only + 1} coloured`);
  }

  function describe(cell) {
    if (cell.control) return CONTROL_NAMES[cell.control];
    if (playsApp(cell)) return `Pad ${flipped(cell.number - MIDI_BASE_NOTE) + 1}`;
    return cell.type === 0 ? `Note ${cell.number}` : ["", "CC", "CC", "Prog", "Custom"][cell.type];
  }

  function render() {
    const info = device.info;
    ui.body.hidden = !info;
    ui.connect.hidden = Boolean(info);
    ui.connect.disabled = busy;
    if (!info) return;

    const writable = info.writable && !busy;
    const visible = device.activePreset === preset() && device.activeBank(preset()) === bank();
    const list = cells();
    list.forEach((cell, pad) => {
      const button = ui.pads[pad];
      button.style.setProperty("--hw", `rgb(${cell.rgb.join(" ")})`);
      button.querySelector(".hw-pad-role").textContent = describe(cell);
      button.disabled = !writable || !visible;
      button.setAttribute("aria-label", `${ui.click.value === "paint" ? "Colour" : "Flash"} hardware pad ${pad + 1}, ${describe(cell)}`);
    });
    const playable = list.filter(playsApp).length;
    const controls = list.filter((cell) => cell.control).length;
    ui.summary.textContent = [
      `${playable} of ${PADS} pads play yt-mpc.`,
      controls ? `Setup will replace ${plural(controls, "control button")} in this preset.` : "",
      visible ? (ui.click.value === "paint" ? "Click a pad to give it the picked colour." : "Click a pad to flash it on the hardware.") : "The pad is showing a different bank.",
    ].filter(Boolean).join(" ");

    ui.show.hidden = visible;
    ui.show.disabled = !writable;
    ui.setup.disabled = !writable;
    ui.fill.disabled = !writable;
    ui.color.disabled = !writable;
    ui.click.disabled = !writable;
    ui.colors.disabled = !writable || !playable;
    ui.revert.disabled = !writable || !device.changed;
    ui.restore.disabled = !writable;
    ui.save.disabled = !writable;
    ui.backup.disabled = busy;
    ui.refresh.disabled = busy;
    ui.preset.disabled = busy;
    ui.bank.disabled = busy;
    ui.unsaved.hidden = !device.unsaved;
  }

  async function run(working, task, done) {
    if (busy) return;
    busy = true;
    resetConfirm();
    say(working);
    render();
    try {
      await task();
      say(done);
    } catch (error) {
      say(error.message, true);
    } finally {
      busy = false;
      render();
    }
  }

  function showActive() {
    ui.preset.value = String(device.activePreset);
    ui.bank.value = String(device.activeBank(device.activePreset));
  }

  async function connect() {
    await run("Looking for the pad…", async () => {
      await device.connect();
      showActive();
    }, "Connected");
    if (!device.info) return;
    say(device.info.writable
      ? `Connected to ${device.info.identity}`
      : `Connected to ${device.info.identity}. This firmware is untested, so you can look and back up but not change anything.`);
  }

  const setup = () => run("Setting up the bank…", () => {
    const notes = Array.from({ length: PADS }, (_, pad) => MIDI_BASE_NOTE + flipped(screenPadFor(pad, ui.layout.value)));
    return device.setupBank(preset(), bank(), notes, notes.map(colorForNote));
  }, "Ready to play. Turn on MIDI in yt-mpc if it is off.");

  const matchColors = () => run("Matching colours…", () =>
    device.setColors(preset(), bank(), cells().map((cell) => (playsApp(cell) ? colorForNote(cell.number) : null))),
  "Pad colours match the screen");

  function backup() {
    const url = URL.createObjectURL(new Blob([device.presets], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `smc-pad-pocket-${new Date().toISOString().slice(0, 10)}.bin`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say("Backup of all four presets downloaded");
  }

  async function restoreFile() {
    const file = ui.file.files[0];
    ui.file.value = "";
    if (!file) return;
    const target = preset();
    await run("Restoring…", async () => {
      if (file.size > ALL_SIZE) throw new Error("That file is not an SMC-PAD Pocket backup");
      await device.restore(new Uint8Array(await file.arrayBuffer()), target);
    }, file.size === ALL_SIZE ? "All four presets restored" : `Restored into preset ${target + 1}`);
  }

  function resetConfirm() {
    clearTimeout(confirmTimer);
    confirmTimer = null;
    ui.save.textContent = "Save to pad";
  }

  /** Saving overwrites the pad's stored presets, so it takes a second click. */
  function save() {
    if (!confirmTimer) {
      ui.save.textContent = "Confirm save";
      say("This permanently stores all four presets as they are now. Click again to confirm.");
      confirmTimer = setTimeout(() => {
        resetConfirm();
        say("Not saved");
      }, 6000);
      return;
    }
    run("Saving…", () => device.save(), "Saved to the pad");
  }

  function buildGrid() {
    ui.pads = [];
    // The hardware counts from the bottom left; draw it the way it looks.
    for (let row = 3; row >= 0; row -= 1) {
      for (let col = 0; col < 4; col += 1) {
        const pad = row * 4 + col;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "hw-pad";
        const role = document.createElement("span");
        role.className = "hw-pad-role";
        button.append(role);
        button.addEventListener("click", () => (ui.click.value === "paint" ? paint(pad) : run(
          `Flashing pad ${pad + 1}…`, () => device.flash(preset(), bank(), pad), `Pad ${pad + 1} flashed`,
        )));
        ui.grid.append(button);
        ui.pads[pad] = button;
      }
    }
  }

  function bindEvents() {
    for (const id of ["dialog", "close", "status", "connect", "body", "grid", "summary", "preset", "bank", "layout",
      "show", "setup", "colors", "revert", "refresh", "backup", "restore", "file", "save", "unsaved", "flip", "lights", "click", "color", "fill"]) ui[id] = $(id);
    device = createPadDevice({
      onDisconnect: () => {
        say("The pad was disconnected", true);
        render();
      },
    });
    for (let i = 0; i < PRESETS; i += 1) ui.preset.append(new Option(`Preset ${i + 1}`, i));
    for (let i = 0; i < BANKS; i += 1) ui.bank.append(new Option(`Bank ${i + 1}`, i));
    buildGrid();

    document.querySelector("#pad-setup-btn").addEventListener("click", () => {
      ui.dialog.showModal();
      render();
      if (!device.info) connect();
    });
    ui.close.addEventListener("click", () => ui.dialog.close());
    // Keep typing in the dialog from firing the app's keyboard pads.
    ui.lights.checked = getLights();
    ui.lights.addEventListener("change", () => {
      setLights(ui.lights.checked);
      say(ui.lights.checked ? "Pads light up while they play. MIDI has to be on in yt-mpc" : "Live lights off");
      updateLights();
    });
    ui.click.addEventListener("change", render);
    ui.color.addEventListener("input", () => {
      if (ui.click.value === "paint") return;
      ui.click.value = "paint";
      render();
    });
    ui.fill.addEventListener("click", () => paint());
    window.addEventListener("pagehide", () => device.dropLights());
    ui.flip.checked = getFlip();
    ui.flip.addEventListener("change", () => {
      setFlip(ui.flip.checked);
      say(ui.flip.checked ? "Rows flipped: the bottom row plays the bottom row on screen" : "Rows not flipped");
      if (device.info) render();
    });
    ui.dialog.addEventListener("keydown", (event) => event.stopPropagation());
    ui.connect.addEventListener("click", connect);
    ui.preset.addEventListener("change", () => {
      ui.bank.value = String(device.activeBank(preset()));
      render();
    });
    ui.bank.addEventListener("change", render);
    ui.show.addEventListener("click", () => run("Switching…", () => device.activate(preset(), bank()), "Now showing on the pad"));
    ui.setup.addEventListener("click", setup);
    ui.colors.addEventListener("click", matchColors);
    ui.revert.addEventListener("click", () => run("Undoing changes…", async () => {
      await device.revert();
      showActive();
    }, "The pad is back to how it was when you connected"));
    ui.refresh.addEventListener("click", () => run("Reading the pad…", async () => {
      await device.refresh();
      showActive();
    }, "Up to date"));
    ui.backup.addEventListener("click", backup);
    ui.restore.addEventListener("click", () => ui.file.click());
    ui.file.addEventListener("change", restoreFile);
    ui.save.addEventListener("click", save);
  }

  return { bindEvents, updateLights, connectForLights };
}
