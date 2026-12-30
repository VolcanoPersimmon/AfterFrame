const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { writeOver } = require("./atomicReplace");
const originals = require("./media/originalFiles");
const { framesAt, threeShotPlan } = require("../shared/threeShot.mjs");

const run = promisify(execFile);
const rates = [
  ...[24, 25, 30, 48, 50, 60, 100, 120].map((num) => ({ num, den: 1 })),
  ...[24000, 30000, 48000, 60000, 120000].map((num) => ({ num, den: 1001 })),
];

function describe({ fps, minFrame, origin, duration, width, height, hasAudio }) {
  if (![fps, duration, width, height].every((v) => Number.isFinite(v) && v > 0)
      || !Number.isFinite(origin)) throw new Error("Missing video timing");
  const delta = (r) => Math.abs(r.num / r.den - fps);
  // An edit list or a hidden preroll can depress nominalFrameRate on
  // short phone clips. Prefer a matching, standard sample clock then.
  const nominal = rates.reduce((a, b) => delta(a) < delta(b) ? a : b);
  const clock = rates.find((r) => Math.abs(minFrame * r.num / r.den - 1) < 0.0001);
  const rate = delta(nominal) > 0.005 && clock && delta(clock) < fps * 0.05 ? clock : nominal;
  const frames = framesAt(duration, rate);
  if (delta(rate) > fps * 0.05 || frames < 1 || !Number.isSafeInteger(frames)) throw new Error("Unsupported timing");
  const approximate = delta(rate) > 0.005 || (minFrame > 0 && Math.abs(minFrame * fps - 1) > 0.01);
  return { width, height, rate, frames, approximate, origin: framesAt(origin, rate), hasAudio };
}

async function inspectShots(files, media, tool) {
  if (!Array.isArray(files) || files.length !== 3 || new Set(files).size !== 3) throw new Error("Expected three videos");
  const shots = await Promise.all(files.map(async (file) => {
    if (!path.isAbsolute(file) || !await media.isAllowedMediaPathLoaded(file)) return { error: "missing", file };
    const stat = await originals.statOrNull(file);
    if (!stat?.isFile()) return { error: "missing", file };
    try {
      const { stdout } = await run(tool, ["timeline", file], { timeout: 15000, killSignal: "SIGKILL" });
      const version = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(":");
      return { file, version, ...describe(JSON.parse(stdout)) };
    } catch (error) {
      return { error: error.code === 66 ? "missing" : "unreadable", file };
    }
  }));
  return shots.find((shot) => shot.error) || { shots };
}

function escape(value) {
  return value.replace(/[\p{Cc}\ufffe\uffff]/gu, " ").replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function time(frames, { num, den }) {
  return frames === 0 ? "0s" : `${frames * den}/${num}s`;
}

function format(id, { width, height }, rate) {
  return `    <format id="${id}" width="${width}" height="${height}" frameDuration="${time(1, rate)}"/>`;
}

function fcpxml(shots, name) {
  const plan = threeShotPlan(shots);
  const resources = [format("projectFormat", shots[0], plan.rate)];
  const spine = shots.map((shot, i) => {
    const { file, rate, frames, origin, hasAudio, start, end } = shot;
    const { duration, offset } = plan.edits[i];
    if (![start, end].every(Number.isSafeInteger) || start < 0 || start >= end || end > frames || duration < 1) {
      throw new Error("Invalid source range");
    }
    const label = escape(path.basename(file));
    resources.push(format(`f${i}`, shot, rate),
      `    <asset id="a${i}" name="${label}" start="${time(origin, rate)}" duration="${time(frames, rate)}" format="f${i}" hasVideo="1" hasAudio="${hasAudio ? 1 : 0}">`,
      `      <media-rep kind="original-media" src="${escape(pathToFileURL(file).href)}"/>`,
      "    </asset>");
    const conform = rate.num === plan.rate.num && rate.den === plan.rate.den ? "" : '<conform-rate scaleEnabled="0"/>';
    return `        <asset-clip ref="a${i}" name="${label}" format="f${i}" offset="${time(offset, plan.rate)}" start="${time(origin + start, rate)}" duration="${time(duration, plan.rate)}">${conform}</asset-clip>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
${resources.join("\n")}
  </resources>
  <project name="${escape(name)}">
    <sequence format="projectFormat" duration="${time(plan.total, plan.rate)}" tcStart="0s" tcFormat="NDF">
      <spine>
${spine.join("\n")}
      </spine>
    </sequence>
  </project>
</fcpxml>
`;
}

async function saveTimeline({ clips, title, name }, showDialog, inspect) {
  const { canceled, filePath } = await showDialog({
    title, defaultPath: path.basename(name) + ".fcpxml", filters: [{ name: "Final Cut Pro XML", extensions: ["fcpxml"] }],
  });
  if (canceled || !filePath) return { cancelled: true };
  if (path.extname(filePath).toLowerCase() !== ".fcpxml") return { error: "target" };
  // A volume can disappear or be replaced even while the save panel is up.
  // Only the cut points come from the editor. Re-read all source metadata.
  const result = await inspect(clips.map((clip) => clip.file));
  if (result.error) return result;
  const changed = result.shots.find((shot, i) => shot.version !== clips[i].version);
  if (changed) return { error: "changed", file: changed.file };
  const shots = result.shots.map((shot, i) => ({ ...shot, start: clips[i].start, end: clips[i].end }));
  const xml = fcpxml(shots, path.parse(filePath).name);
  await writeOver(filePath, (temp) => fs.writeFile(temp, xml), { bytes: Buffer.byteLength(xml) });
  return { saved: true, file: filePath };
}

module.exports = { inspectShots, saveTimeline, describe, fcpxml };
