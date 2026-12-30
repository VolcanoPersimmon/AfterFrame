const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { pathToFileURL } = require("node:url");
const { describe, fcpxml, saveTimeline, inspectShots } = require("./threeShot");
const { framesAt, threeShotPlan } = require("../shared/threeShot.mjs");

function clip(fps, i, length, origin = 0) {
  const info = describe({ fps, duration: 20, origin, width: 1920, height: 1080, hasAudio: i !== 1 });
  const start = framesAt(1, info.rate);
  return { ...info, file: path.resolve("card " + i, '影像 & #1.mov'), start, end: start + framesAt(length, info.rate) };
}

test("a 4/3/5 cut uses source timecode and a continuous project clock", () => {
  const shots = [clip(25, 0, 4), clip(30000 / 1001, 1, 3, 3600), clip(59.94, 2, 5)];
  const xml = fcpxml(shots, 'A & B "day"');
  assert.match(xml, /<project name="A &amp; B &quot;day&quot;">/);
  assert.match(xml, /<sequence .*duration="300\/25s"/);
  assert.match(xml, /<asset-clip ref="a1".*offset="100\/25s" start="108029922\/30000s" duration="75\/25s"/);
  assert.match(xml, /<asset-clip ref="a2".*offset="175\/25s" start="60060\/60000s" duration="125\/25s"/);
  assert.match(xml, /frameDuration="1001\/30000s"/);
  assert.match(xml, /<asset id="a1".*hasAudio="0"/);
  for (const shot of shots) assert.ok(xml.includes(pathToFileURL(shot.file).href.replaceAll("&", "&amp;")));
});

test("fractional project rate, high-speed sources and end-of-media bounds", () => {
  const shots = [clip(23.976, 0, 4), clip(120, 1, 3), clip(30, 2, 5)];
  assert.equal(threeShotPlan(shots).total, 288);
  assert.match(fcpxml(shots, "test"), /duration="288288\/24000s"/);
  assert.deepEqual(threeShotPlan([shots[1], shots[0], shots[2]]).rate, { num: 60, den: 1 });
  for (const [start, end] of [[-1, 3], [2, 2], [4, 2], [0.5, 2], [0, 601], [599, 600]]) {
    assert.throws(() => fcpxml([shots[0], shots[1], { ...shots[2], start, end }], "bad"), /Invalid source range/);
  }
  assert.throws(() => describe({ fps: 0 }), /Missing/);
});

test("the save panel can cancel, and invalid targets and changed files cannot overwrite an export", async () => {
  const clips = [clip(24, 0, 4), clip(30, 1, 3), clip(50, 2, 5)];
  assert.deepEqual(await saveTimeline({ clips, name: "cut" }, async () => ({ canceled: true })), { cancelled: true });
  const panel = (filePath) => async () => ({ filePath });
  assert.deepEqual(await saveTimeline({ clips, name: "cut" }, panel("cut.mov")), { error: "target" });
  const changed = await saveTimeline({ clips, name: "cut" }, panel("cut.fcpxml"), async () => ({
    shots: clips.map((shot, i) => i === 2 ? { ...shot, version: "other" } : shot),
  }));
  assert.deepEqual(changed, { error: "changed", file: clips[2].file });
});

test("Mac video-tool to Final Cut XML with mixed rates, original audio and a disconnected card", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "afterframe-three-"));
  t.after(() => fs.rmSync(folder, { force: true, recursive: true }));
  const fixture = path.resolve(__dirname, "../e2e/fixtures/test-videos/z-sample-video.mp4");
  const files = ["Phone", "Action"].map((card) => {
    fs.mkdirSync(path.join(folder, card));
    return path.join(folder, card, "镜头 #1 & 2.mov");
  });
  execFileSync("xcrun", ["swift", path.resolve(__dirname, "../e2e/helpers/three-shot.swift"), fixture, ...files], { timeout: 90000 });
  files.push(fixture);
  const media = { isAllowedMediaPathLoaded: async (file) => files.includes(file) };
  const inspect = (paths) => inspectShots(paths, media, path.resolve(__dirname, "../native/bin/video-tool"));
  const { shots } = await inspect(files);
  assert.deepEqual(shots.map((shot) => shot.rate), [{ num: 25, den: 1 }, { num: 30000, den: 1001 }, { num: 30, den: 1 }]);
  const clips = shots.map((shot, i) => ({ ...shot, start: [10, 30, 0][i], end: [110, 120, 65][i] }));
  const filePath = path.join(folder, "Three & 一.fcpxml");
  const save = () => saveTimeline({ clips, name: "cut" }, async () => ({ filePath }), inspect);
  assert.equal((await save()).saved, true);
  const xml = fs.readFileSync(filePath, "utf8");
  assert.match(xml, /<asset id="a2".*hasAudio="1"/);
  assert.match(xml, /<asset-clip ref="a1".*offset="100\/25s" start="30030\/30000s" duration="75\/25s"/);
  assert.match(xml, /<asset-clip ref="a2".*offset="175\/25s" start="0s" duration="54\/25s"/);
  for (const file of files) assert.ok(xml.includes(pathToFileURL(file).href.replaceAll("&", "&amp;")));
  const dtd = "/Applications/Final Cut Pro.app/Contents/Frameworks/Interchange.framework/Versions/A/Resources/FCPXMLv1_10.dtd";
  const validate = fs.existsSync(dtd) ? ["--dtdvalid", pathToFileURL(dtd).href] : [];
  execFileSync("xmllint", ["--noout", ...validate, filePath]);
  t.diagnostic(validate.length ? "Validated against Final Cut Pro FCPXML 1.10 DTD" : "Checked well-formed XML");
  fs.renameSync(path.dirname(files[1]), path.join(folder, "offline"));
  assert.deepEqual(await save(), { error: "missing", file: files[1] });
  assert.equal(fs.readFileSync(filePath, "utf8"), xml);
});
