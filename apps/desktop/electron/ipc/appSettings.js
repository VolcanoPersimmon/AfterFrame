// Settings for preview generation, caches, shortcuts and menu accelerators,
// plus a read-only view of the active catalog and shared files.

const path = require("node:path");
const fs = require("node:fs");
const { createStorageReader } = require("../catalogStorage");
const { sanitizeOverrides: sanitizeShortcutOverrides } = require("../../shared/shortcuts.mjs");

// The caches a user may want to clear by hand, under userData.
function cacheDirs(userData) {
  return {
    depth: path.join(userData, "depth-cache"),
    stickers: path.join(userData, "stickers"),
    videoProxies: path.join(userData, "video-proxies"),
    videoFrames: path.join(userData, "video-keyframes"),
    // JPEG renders of originals the renderer can't decode (electron/media/protocol.js).
    renders: path.join(userData, "transcode-cache"),
    luts: path.join(userData, "afterframe", "luts"),
  };
}

function register({
  ipcMain,
  shell,
  dialogs,
  commands,
  t,
  getUserDataPath,
  catalog,
  readAppSettings,
  updateAppSettings,
  platform = process.platform,
  appShell: { installMenu, setMenuAccelerators },
}) {
  const storage = createStorageReader(() => catalog.path(), getUserDataPath, cacheDirs);
  ipcMain.handle("app:catalog-storage", storage);

  // Keep the last report available if Settings is closed during a long copy.
  // Only the native picker supplies paths. Recheck the active catalog after it.
  let recovery;
  ipcMain.handle("app:catalog-recovery", async (event, action) => {
    const current = catalog.path();
    if (!current) return null;
    if (action === "status") {
      if (recovery?.catalog !== current) return null;
      return recovery.pending ? { pending: true } : recovery.report;
    }
    if (action !== "create" && action !== "open") return null;
    if (recovery?.pending) return { error: "busy" };
    const create = action === "create";
    const picked = await dialogs.showOpenDialogFor(event, create ? {
      title: t()("dialog.snapshotDestination"),
      properties: ["openDirectory", "createDirectory"],
    } : {
      title: t()("dialog.snapshotOpen"),
      properties: ["openFile"],
      filters: [{ name: "AfterFrame", extensions: ["afsnapshot"] }],
    });
    if (picked.canceled || !picked.filePaths[0] || catalog.path() !== current) return null;
    if (recovery?.pending) return { error: "busy" };
    recovery = { pending: true, catalog: current };
    try {
      recovery.report = await commands.catalogRecovery(create, picked.filePaths[0]);
    } catch {
      recovery.report = { error: "failed" };
    } finally {
      recovery.pending = false;
    }
    return recovery.report;
  });

  // Open an app cache directory in Finder / Explorer (for manual cleanup).
  ipcMain.handle("app:open-cache-dir", (_event, kind) => {
    const dir = cacheDirs(getUserDataPath())[kind];
    if (!dir) return false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      void shell.openPath(dir);
      return true;
    } catch {
      return false;
    }
  });

  // Preview settings (e.g. HD generation toggle). Stored under settings.previews.
  ipcMain.handle("app:get-preview-settings", () => readAppSettings()?.previews ?? {});
  ipcMain.handle("app:save-preview-settings", async (_event, next) => {
    const persisted = await updateAppSettings((s) => ({
      ...s,
      previews: { ...(s?.previews || {}), ...(next || {}) },
    }));
    return persisted.previews ?? {};
  });

  // Keyboard shortcuts the user rebound (Settings → Keyboard Shortcuts), stored
  // as overrides of shared/shortcuts.mjs's defaults under settings.shortcuts.
  // Saving reinstalls the menu so its accelerators follow.
  ipcMain.handle("app:get-shortcuts", () => sanitizeShortcutOverrides(readAppSettings()?.shortcuts, platform));
  ipcMain.handle("app:save-shortcuts", async (_event, next) => {
    const clean = sanitizeShortcutOverrides(next, platform);
    const persisted = await updateAppSettings((s) => ({ ...s, shortcuts: clean }));
    installMenu();
    return persisted.shortcuts ?? {};
  });
  ipcMain.handle("app:set-menu-accelerators", (_event, on) => {
    setMenuAccelerators(on !== false);
    return true;
  });
}

module.exports = { register, cacheDirs };
