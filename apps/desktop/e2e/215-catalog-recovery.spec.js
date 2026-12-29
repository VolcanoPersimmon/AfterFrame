// A live RAW+JPG pair can be restored twice without switching or changing
// the original catalog. A moved RAW is reported even when the pair is folded.
const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { launchApp, closeApp, galleryCards, importAndWait } = require("./helpers/app");
const { sqlite } = require("./helpers/sqlite");

test("save a dated snapshot, rehearse offline and open the recovered pair", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const { app, window: w, userDataDir, catalogDir, mcpPort } = await launchApp({
    testName: "catalog-recovery", catalogFixture: "empty",
  });
  const copies = [];
  const pick = (target) => app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, target);
  const records = (dir) => sqlite(path.join(dir, "catalog.sqlite3"), `
    SELECT asset_id, canonical_path, app_rating, exists_on_disk FROM assets ORDER BY asset_id;
    SELECT * FROM raw_pairs;
    SELECT * FROM asset_tags ORDER BY asset_id;
  `);
  try {
    const shoot = fs.mkdtempSync(path.join(userDataDir, "shoot-"));
    for (const ext of ["jpg", "dng"]) {
      fs.copyFileSync(path.join(__dirname, "fixtures", "raw", "luna-morning." + ext), path.join(shoot, "sunrise." + ext));
    }
    expect((await importAndWait(mcpPort, { image_dirs: [shoot] })).status).toBe("succeeded");
    const card = galleryCards(w).first();
    await expect(card.locator("[data-raw-pair-badge]")).toBeVisible({ timeout: 15_000 });
    await card.click();
    await w.keyboard.press("5");
    const id = await card.getAttribute("data-asset-id");
    const rating = () => w.evaluate(async (asset) => (await window.mediaWorkspace.getAssetDetailById(asset)).app_rating, id);
    await expect.poll(rating).toBe(5);
    await w.evaluate((asset) => window.mediaWorkspace.addAssetTags([asset], ["sunrise"]), id);
    const before = records(catalogDir);
    expect(before).toContain("sunrise");
    await w.keyboard.press("ControlOrMeta+,");
    await w.getByRole("button", { name: "Library", exact: true }).click();
    const section = w.getByTestId("catalog-recovery");
    await pick(catalogDir);
    await section.getByRole("button", { name: /Save snapshot/ }).click();
    await expect(section.getByRole("alert")).toContainText("outside any catalog");
    expect(fs.readdirSync(catalogDir).some((file) => file.endsWith(".afsnapshot"))).toBe(false);
    await pick(userDataDir);
    await section.getByRole("button", { name: /Save snapshot/ }).click();
    await expect(section).toContainText("All recorded files", { timeout: 15_000 });
    await expect(section).toContainText("Rated 2 · Tagged 2");
    const snapshot = await section.getByTestId("snapshot").textContent();
    expect(snapshot).toMatch(/\d{4}-\d{2}-\d{2}_.*\.afsnapshot$/);
    const bytes = fs.readFileSync(snapshot);
    copies.push(await section.getByTestId("restored").textContent());
    expect(records(copies[0])).toBe(before);
    expect(records(catalogDir)).toBe(before);

    const raw = path.join(shoot, "sunrise.dng");
    fs.renameSync(raw, raw + ".moved");
    const broken = path.join(userDataDir, "broken.afsnapshot");
    fs.writeFileSync(broken, "truncated");
    await pick(broken);
    await section.getByRole("button", { name: /Test existing snapshot/ }).click();
    await expect(section.getByRole("alert")).toContainText("trial restore failed");
    await expect(section.getByTestId("restored")).toHaveCount(0);
    await pick(snapshot);
    await section.getByRole("button", { name: /Test existing snapshot/ }).click();
    await expect(section).toContainText("Paths to relink (1)", { timeout: 15_000 });
    await expect(section.getByRole("listitem")).toHaveText(fs.realpathSync(shoot) + path.sep + "sunrise.dng");
    await expect(section).toContainText("RAW+JPG pairs 1");
    copies.push(await section.getByTestId("restored").textContent());
    expect(new Set([...copies, fs.realpathSync(catalogDir)]).size).toBe(3);
    for (const dir of [...copies, catalogDir]) expect(records(dir)).toBe(before);
    expect(fs.readFileSync(snapshot).equals(bytes)).toBe(true);
    await w.evaluate(() => window.__afterframeTest.setLocale("zh-CN"));
    await expect(section).toContainText("需重新定位的路径（1）");
    for (const theme of ["dark", "light"]) {
      await w.evaluate((name) => { document.documentElement.dataset.theme = name; }, theme);
      await section.locator("..").locator("..").screenshot({ path: testInfo.outputPath("recovery-" + theme + ".png") });
    }

    await w.evaluate(() => window.__afterframeTest.setLocale("en"));
    fs.renameSync(raw + ".moved", raw);
    await pick(copies[1]);
    await w.getByRole("button", { name: "Open…", exact: true }).click();
    await expect(section).toHaveCount(0);
    await expect(w.getByText("Restored.afcatalog", { exact: true }).first()).toBeVisible();
    await expect(card.locator("[data-raw-pair-badge]")).toBeVisible({ timeout: 15_000 });
    await card.click();
    await expect(w.getByTestId("inspector-tags")).toContainText("sunrise");
    expect(await rating()).toBe(5);
    expect(records(catalogDir)).toBe(before);
  } finally {
    await closeApp(app, userDataDir);
    for (const copy of copies) {
      if (path.basename(copy) === "Restored.afcatalog" && path.basename(path.dirname(copy)).startsWith("AfterFrame-")) {
        fs.rmSync(path.dirname(copy), { recursive: true, force: true });
      }
    }
  }
});
