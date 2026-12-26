/** Recordings live in IndexedDB: localStorage is far too small for audio. */
const DB_NAME = "yt-mpc-samples";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("takes", { keyPath: "id" });
      req.result.createObjectStore("meta");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function finished(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function result(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadAll() {
  const db = await open();
  try {
    const tx = db.transaction(["takes", "meta"]);
    const [takes, pads] = await Promise.all([
      result(tx.objectStore("takes").getAll()),
      result(tx.objectStore("meta").get("pads")),
    ]);
    return { takes, pads: Array.isArray(pads) ? pads : [] };
  } finally {
    db.close();
  }
}

/** Save the pad map and new takes, and drop takes that are no longer kept, in one transaction. */
async function saveAll({ takes, pads }) {
  const db = await open();
  try {
    const tx = db.transaction(["takes", "meta"], "readwrite");
    const done = finished(tx);
    const store = tx.objectStore("takes");
    const known = new Set(await result(store.getAllKeys()));
    for (const take of takes) {
      if (!known.has(take.id)) store.put(take);
      known.delete(take.id);
    }
    known.forEach((id) => store.delete(id));
    tx.objectStore("meta").put(pads, "pads");
    await done;
  } finally {
    db.close();
  }
}

export { loadAll, saveAll };
