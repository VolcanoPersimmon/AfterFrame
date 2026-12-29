const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { register, cacheDirs } = require("./appSettings");

function setup(initial = {}, { platform = "darwin", userData } = {}) {
  let settings = initial;
  const handlers = new Map();
  const opened = [];
  const menu = { installed: 0, accelerators: null };
  register({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
    shell: { openPath: async (p) => { opened.push(p); } },
    getUserDataPath: () => userData || "/userData",
    readAppSettings: () => settings,
    updateAppSettings: async (mutate) => { settings = mutate(settings); return settings; },
    platform,
    appShell: {
      installMenu: () => { menu.installed += 1; },
      setMenuAccelerators: (on) => { menu.accelerators = on; },
    },
  });
  return { handlers, opened, menu, settings: () => settings };
}

test("open-cache-dir: creates and opens a known cache folder, refuses an unknown kind", async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "af-appsettings-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const { handlers, opened } = setup({}, { userData });
  assert.equal(await handlers.get("app:open-cache-dir")({}, "luts"), true);
  assert.deepEqual(opened, [path.join(userData, "afterframe", "luts")]);
  assert.ok(fs.existsSync(path.join(userData, "afterframe", "luts")));
  assert.equal(await handlers.get("app:open-cache-dir")({}, "etc"), false);
  assert.deepEqual(Object.keys(cacheDirs(userData)).sort(), ["depth", "luts", "renders", "stickers", "videoFrames", "videoProxies"]);
});

test("preview settings: read the subtree, merge on save", async () => {
  const { handlers, settings } = setup({ previews: { generateHd: true } });
  assert.deepEqual(await handlers.get("app:get-preview-settings")(), { generateHd: true });
  assert.deepEqual(await handlers.get("app:save-preview-settings")({}, { analyzeColors: false }), { generateHd: true, analyzeColors: false });
  assert.deepEqual(settings().previews, { generateHd: true, analyzeColors: false });
  assert.deepEqual(await setup({}).handlers.get("app:get-preview-settings")(), {});
});

test("shortcuts: sanitized on the way in and out, saving reinstalls the menu", async () => {
  const { handlers, menu, settings } = setup({ shortcuts: { "photo.edit": ["Mod+KeyE"], bogus: 42 } });
  assert.deepEqual(await handlers.get("app:get-shortcuts")(), { "photo.edit": ["Mod+KeyE"] });
  const saved = await handlers.get("app:save-shortcuts")({}, { "photo.edit": ["KeyW"], nope: null });
  assert.deepEqual(saved, { "photo.edit": ["KeyW"] });
  assert.deepEqual(settings().shortcuts, { "photo.edit": ["KeyW"] });
  assert.equal(menu.installed, 1);
  assert.equal(await handlers.get("app:set-menu-accelerators")({}, false), true);
  assert.equal(menu.accelerators, false);
  await handlers.get("app:set-menu-accelerators")({}, undefined);
  assert.equal(menu.accelerators, true, "anything but false means on");
});

test("catalog drill: a picker cannot run on a switched catalog, and a pending report follows only its own catalog", async () => {
  let current = "A";
  let finish;
  const handlers = new Map();
  const calls = [];
  const dialogs = { showOpenDialogFor: async () => ({ filePaths: ["folder"] }) };
  register({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
    appShell: {}, catalog: { path: () => current }, dialogs, t: () => (key) => key,
    commands: { catalogRecovery: (...args) => {
      calls.push(args);
      return new Promise((resolve) => { finish = resolve; });
    } },
  });
  const request = (action) => handlers.get("app:catalog-recovery")({}, action);
  const switched = request("create");
  current = "B";
  assert.equal(await switched, null);
  assert.equal(await request("/arbitrary/path"), null);
  const saving = request("create");
  await Promise.resolve();
  assert.deepEqual(await request("status"), { pending: true });
  assert.deepEqual(await request("open"), { error: "busy" });
  assert.deepEqual(calls, [[true, "folder"]]);
  current = "A";
  finish({ snapshot: "saved" });
  await saving;
  assert.equal(await request("status"), null);
  current = "B";
  assert.deepEqual(await request("status"), { snapshot: "saved" });
});
