// Select three videos in the gallery, reorder and trim them, then hand off
// editable originals. A card removed during the edit must block the write.
const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { launchApp, closeApp, importAndWait, galleryCards } = require("./helpers/app");

test("three-shot cut keeps same-name files distinct and recovers after reconnect", async () => {
  test.skip(process.platform !== "darwin", "Final Cut Pro is on macOS");
  test.setTimeout(150_000);
  const ctx = await launchApp({ testName: "three-shot" });
  try {
    const w = ctx.window;
    const sample = path.join(__dirname, "fixtures/test-videos/z-sample-video.mp4");
    const folder = path.join(ctx.userDataDir, "footage");
    const files = ["Phone", "Action"].map((card) => {
      fs.mkdirSync(path.join(folder, card), { recursive: true });
      return path.join(folder, card, "镜头 #1 & 2.mov");
    });
    execFileSync("xcrun", ["swift", path.join(__dirname, "helpers/three-shot.swift"), sample, ...files], { timeout: 90000 });
    expect((await importAndWait(ctx.mcpPort, { image_dirs: [folder] })).status).toBe("succeeded");
    const cards = galleryCards(w).and(w.locator('[data-asset-type="video"]'));
    await expect(cards).toHaveCount(3, { timeout: 15000 });
    const order = await cards.evaluateAll((nodes) => nodes.map((node) => node.dataset.imagePath));
    await w.evaluate(() => window.__afterframeTest.setLocale("zh-CN"));
    await cards.first().click();
    await cards.nth(1).click({ modifiers: ["ControlOrMeta"] });
    await cards.last().click({ modifiers: ["ControlOrMeta"] });
    await cards.first().click({ button: "right" });
    await w.getByTestId("gallery-context-menu").getByText("三段试剪 → Final Cut…").click();
    const modal = w.getByRole("dialog", { name: "三段试剪" });
    const shots = modal.getByTestId("three-shot-clip");
    await expect(shots).toHaveCount(3);
    await expect(shots.first().locator("button[title]")).toHaveAttribute("title", order[0]);
    // The two imports are newer than the seeded video, so both are long
    // enough for the preset. The short third clip ends at its last frame.
    await expect(shots.first()).toContainText("4.00 秒");
    for (const theme of ["light", "dark"]) {
      await w.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      await test.info().attach("three-shot-" + theme, {
        body: await modal.screenshot({ animations: "disabled" }), contentType: "image/png",
      });
    }
    await shots.first().dragTo(shots.nth(1));
    await expect(shots.first().locator("button[title]")).toHaveAttribute("title", order[1]);
    await shots.first().locator("button[title]").click();
    const inPoint = modal.getByRole("spinbutton", { name: "入点" });
    await inPoint.fill("1");
    await inPoint.press("Enter");
    const outPoint = modal.getByRole("spinbutton", { name: "出点" });
    await outPoint.fill("2");
    await outPoint.press("Enter");
    const file = path.join(ctx.userDataDir, "Trip.fcpxml");
    await ctx.app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, file);
    const save = modal.getByRole("button", { name: "导出到 Final Cut" });
    const card = path.dirname(files[0]);
    fs.renameSync(card, card + "-offline");
    await save.click();
    await expect(modal.getByRole("alert")).toContainText(files[0]);
    expect(fs.existsSync(file)).toBe(false);
    fs.renameSync(card + "-offline", card);
    await save.click();
    await expect(modal.getByRole("status")).toContainText("已保存");
    const xml = fs.readFileSync(file, "utf8");
    const paths = [...xml.matchAll(/<media-rep .*?src="([^"]+)"/g)].map((match) => match[1].replaceAll("&amp;", "&"));
    expect(paths).toEqual([order[1], order[0], order[2]].map((f) => pathToFileURL(f).href));
    const second = order[1].includes("/Phone/") ? "25/25s" : "30030/30000s";
    expect(xml).toContain(`offset="0s" start="${second}" duration="${second}"`);
    expect(xml).toMatch(/<asset id="a2".*hasAudio="1"/);
    await w.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
  } finally { await closeApp(ctx.app, ctx.userDataDir); }
});
