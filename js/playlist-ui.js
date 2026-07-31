import { formatTimestamp } from "./utils.js";

function createPlaylistUi({ els, onToggle, onSelectTrack }) {
  function setBadgeVisible(visible) {
    if (!els.playlistBadge) return;
    if (visible) els.playlistBadge.removeAttribute("hidden");
    else els.playlistBadge.setAttribute("hidden", "");
  }

  function setOpen(open) {
    if (!els.playlistDrawer || !els.chassis) return;
    if (open) els.playlistDrawer.removeAttribute("hidden");
    else els.playlistDrawer.setAttribute("hidden", "");
    els.chassis.classList.toggle("playlist-open", open);
    if (els.playlistEdge) {
      els.playlistEdge.setAttribute("aria-expanded", String(open));
      const label = els.playlistEdge.querySelector(".playlist-edge-label");
      if (label) label.textContent = open ? ">" : "<";
    }
  }

  function isOpen() {
    return Boolean(els.chassis?.classList.contains("playlist-open"));
  }

  function render(items, activeVideoId, { hasPlaylist = false, resolving = false } = {}) {
    if (!els.playlistList) return;
    els.playlistList.innerHTML = "";

    if (!hasPlaylist) {
      const empty = document.createElement("div");
      empty.className = "playlist-empty";
      empty.textContent = "No playlist loaded. Paste a YouTube playlist URL and press Load.";
      els.playlistList.append(empty);
      return;
    }

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "playlist-empty";
      empty.textContent = resolving ? "Resolving playlist…" : "No tracks found in this playlist.";
      els.playlistList.append(empty);
      return;
    }

    items.forEach((item, index) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "playlist-item";
      btn.dataset.videoId = item.videoId;
      if (item.videoId === activeVideoId) btn.classList.add("is-active");

      const num = document.createElement("span");
      num.className = "playlist-item-num";
      num.textContent = String(index + 1);

      const body = document.createElement("span");
      body.className = "playlist-item-body";

      const title = document.createElement("span");
      title.className = "playlist-item-title";
      title.textContent = item.title || item.videoId;

      const meta = document.createElement("span");
      meta.className = "playlist-item-meta";
      const parts = [];
      if (item.title) parts.push(item.videoId);
      if (Number.isFinite(item.durationSec) && item.durationSec > 0) {
        parts.push(formatTimestamp(item.durationSec, false));
      }
      meta.textContent = parts.join(" · ");

      body.append(title, meta);
      btn.append(num, body);
      btn.addEventListener("click", () => onSelectTrack(item.videoId, index));
      els.playlistList.append(btn);
    });
  }

  function bindEvents() {
    els.playlistEdge?.removeAttribute("hidden");
    els.playlistEdge?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onToggle();
    });
  }

  return { setBadgeVisible, setOpen, isOpen, render, bindEvents };
}

export { createPlaylistUi };
