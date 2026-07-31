import { buildShareHash, parseShareHash, buildExportPayload, parseImportPayload } from "./share.js";
import { track } from "./analytics.js";

function createKitIo({
  state,
  els,
  setStatus,
  snapshotForUndo,
  savePads,
  renderPads,
  updateEditor,
  clampAllPads,
  loadVideoFromInput,
  getSequence,
  applySequence,
  persistSequence,
}) {
  function stageKit(o) {
    els.youtubeUrl.value = o.videoId;
    state.pendingPads = o.pads;
    state.pendingSequence = o.sequence;
    state.pendingVideoId = o.videoId;
    state.pendingLockedKit = Boolean(o.hasLocked);
  }

  function applyShareHash() {
    const o = parseShareHash(window.location.hash);
    if (o) {
      stageKit(o);
      state.pendingAutoLoad = true;
    }
  }

  function loadKitFromHash(o) {
    const n = parseShareHash(o);
    if (!n) return;
    stageKit(n);
    if (state.playerReady) loadVideoFromInput();
    else state.pendingAutoLoad = true;
  }

  async function shareKit() {
    if (!state.videoId) {
      setStatus("Load a video first");
      return;
    }
    const o = buildShareHash(state.videoId, state.pads, getSequence());
    const n = `${window.location.origin}${window.location.pathname}${o}`;
    const lockedCount = state.pads.filter((p) => p.locked && p.videoId).length;
    try {
      await navigator.clipboard.writeText(n);
      setStatus(
        lockedCount
          ? `Share link copied (${lockedCount} locked pad${lockedCount === 1 ? "" : "s"})`
          : "Share link copied to clipboard",
      );
    } catch {
      window.history.replaceState(null, "", n);
      setStatus(
        lockedCount
          ? `Share link in address bar (${lockedCount} locked pad${lockedCount === 1 ? "" : "s"})`
          : "Share link placed in the address bar",
      );
    }
    track("share-copied");
  }

  function exportKit() {
    const o = buildExportPayload(state.videoId, state.pads, getSequence());
    const n = new Blob([JSON.stringify(o, null, 2)], { type: "application/json" });
    const a = URL.createObjectURL(n);
    const i = document.createElement("a");
    i.href = a;
    i.download = `ypc-${state.videoId || "pads"}.json`;
    document.body.append(i);
    i.click();
    i.remove();
    setTimeout(() => URL.revokeObjectURL(a), 1000);
    setStatus("Kit exported");
    track("kit-exported");
  }

  async function importKit(o) {
    const n = o.target.files?.[0];
    els.importFile.value = "";
    if (!n) return;
    let a;
    try {
      a = JSON.parse(await n.text());
    } catch {
      setStatus("Import failed — not a JSON file");
      return;
    }
    const i = parseImportPayload(a);
    if (!i) {
      setStatus("Import failed — not a valid pad bank");
      return;
    }

    if (state.videoId && (!i.videoId || i.videoId === state.videoId || i.hasLocked)) {
      snapshotForUndo();
      state.pads = i.pads;
      clampAllPads();
      savePads();
      renderPads();
      updateEditor();
      if (i.sequence) {
        applySequence(i.sequence);
        if (state.videoId) persistSequence(state.videoId, i.sequence);
      }
      setStatus(i.hasLocked ? "Kit with locked pads imported" : "Pads imported");
      track("kit-imported");
      return;
    }

    if (!i.videoId) {
      setStatus("Load a video before importing this pad bank");
      return;
    }

    els.youtubeUrl.value = i.videoId;
    state.pendingPads = i.pads;
    state.pendingSequence = i.sequence;
    state.pendingVideoId = i.videoId;
    state.pendingLockedKit = Boolean(i.hasLocked);
    if (state.playerReady) loadVideoFromInput();
    else state.pendingAutoLoad = true;
    track("kit-imported");
  }

  function bindEvents() {
    els.shareBtn.addEventListener("click", shareKit);
    els.exportBtn.addEventListener("click", exportKit);
    els.importBtn.addEventListener("click", () => els.importFile.click());
    els.importFile.addEventListener("change", importKit);
  }

  return { bindEvents, applyShareHash, loadKitFromHash };
}

export { createKitIo };
