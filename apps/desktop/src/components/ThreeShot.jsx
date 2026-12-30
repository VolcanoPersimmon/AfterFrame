import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Clapperboard, GripVertical, Pause, Play, X } from "lucide-react";
import { framesAt, seconds, threeShotPlan } from "../../shared/threeShot.mjs";
import api from "../api";
import { Button, Modal, NumberInput } from "../ui";
import { fileName, httpMediaUrl, localFileUrl } from "../utils/format";
import { cardImagePath } from "./galleryRepair";

const roles = ["wide", "detail", "moment"];
const fps = (rate) => Number((rate.num / rate.den).toFixed(3));
const useCopy = () => useTranslation("app", { keyPrefix: "threeShot" });

// Proxies are only for monitoring. Neither their paths nor their frame
// rates participate in the edit or go into the XML.
function Monitor({ shot, mode, setMode, advance, trim }) {
  const { t } = useCopy();
  const video = useRef(null);
  const [position, setPosition] = useState(shot.start);
  const [source, setSource] = useState(shot.file);
  const [message, setMessage] = useState("");
  const { start, end, frames, rate } = shot;
  const toSeconds = (value) => seconds(value, rate);

  function seek(frame) {
    setMode(null);
    setPosition(frame);
    video.current.currentTime = toSeconds(frame);
  }

  async function fallback() {
    setMode(null);
    if (message === "proxy") return;
    if (source !== shot.file) return setMessage("unavailable");
    setMessage("proxy");
    const proxy = await api.videoProxy(shot.file).catch(() => null);
    if (proxy) setSource(proxy);
    setMessage(proxy ? "" : "unavailable");
  }

  useEffect(() => {
    const player = video.current;
    if (!mode) { player.pause(); return; }
    if (mode === "sequence") player.currentTime = seconds(start, rate);
    player.play().catch((error) => {
      if (error.name !== "AbortError" && video.current === player) setMode(null);
    });
    let timer;
    function tick() {
      const frame = Math.floor(player.currentTime * rate.num / rate.den);
      if (mode === "sequence" && (frame >= end || player.ended)) {
        player.pause();
        setPosition(end);
        advance();
        return;
      }
      setPosition(Math.min(frames, frame));
      if (player.ended) setMode(null);
      else timer = requestAnimationFrame(tick);
    }
    timer = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(timer); player.pause(); };
  }, [mode, start, end, rate, frames, advance, setMode]);

  function change(edge, frame) {
    trim(edge, frame);
    seek(frame);
  }

  return (
    <section className="min-w-0 flex-1">
      <div className="relative h-[min(36vh,310px)] overflow-hidden rounded-lg bg-black">
        <video ref={video} key={source} src={httpMediaUrl(source)} className="h-full w-full object-contain"
          onLoadedMetadata={(event) => {
            if (!event.currentTarget.videoWidth) void fallback();
            else event.currentTarget.currentTime = toSeconds(position);
          }}
          onError={fallback} onClick={() => setMode(mode ? null : "source")} />
        {message && <div className="absolute inset-0 grid place-items-center bg-black/75 text-white">{t(message)}</div>}
      </div>
      <div className="mt-2 flex items-center gap-2 tabular-nums">
        <Button variant="icon" aria-label={t(mode ? "pause" : "play")} disabled={!!message}
          onClick={() => setMode(mode ? null : "source")}>
          {mode ? <Pause size={16} /> : <Play size={16} />}
        </Button>
        <div className="relative flex h-6 flex-1 items-center">
          <div className="absolute h-1.5 w-full rounded bg-[var(--fill-3)]" />
          <div className="absolute h-1.5 rounded bg-accent" style={{ left: `${100 * start / frames}%`, width: `${100 * (end - start) / frames}%` }} />
          <div className="absolute h-4 w-1 -translate-x-1/2 rounded bg-text" style={{ left: `${100 * position / frames}%` }} />
          <input className="absolute w-full cursor-pointer opacity-0" type="range" aria-label={t("seek")}
            min={0} max={frames} step={1} value={position} onChange={(e) => seek(Number(e.target.value))} />
        </div>
        <span className="text-[11px] text-muted">{toSeconds(position).toFixed(3)} / {toSeconds(frames).toFixed(3)} s</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {["start", "end"].map((edge) => {
          const isIn = edge === "start";
          const min = isIn ? 0 : start + 1;
          const max = isIn ? frames - 1 : frames;
          return (
            <div key={edge} className="flex items-center gap-2">
              <Button size="sm" disabled={position < min || position > max} className="disabled:opacity-40"
                onClick={() => change(edge, position)}>{t(isIn ? "markIn" : "markOut")}</Button>
              <NumberInput size="md" className="w-24" ariaLabel={t(isIn ? "in" : "out")} decimals={3}
                value={toSeconds(shot[edge])} min={toSeconds(min)} max={toSeconds(max)} step={toSeconds(1)}
                onChange={(value) => change(edge, framesAt(value, rate))} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Editor({ shots, setShots, clearResult, saving, onSave }) {
  const { t } = useCopy();
  const [active, setActive] = useState(0);
  const [mode, setMode] = useState(null);
  const [drag, setDrag] = useState(null);
  const plan = threeShotPlan(shots);
  const tooShort = plan.edits.some((edit) => !edit.duration);
  const duration = (count) => t("second", { value: seconds(count, plan.rate).toFixed(2) });

  // Parent renders (e.g. the gallery refreshing) must not restart playback.
  const advance = useCallback(() => {
    if (active < 2) setActive(active + 1);
    else setMode(null);
  }, [active]);

  function move(from, to) {
    if (from === null || from === to) return;
    const next = shots.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    setMode(null);
    clearResult();
    setShots(next);
    setActive(to);
  }

  function trim(edge, frame) {
    clearResult();
    setShots(shots.map((shot, index) => {
      if (index !== active) return shot;
      // Let a user find a later moment and mark In first. Carry the length
      // forward when the new In would cross the previous Out.
      if (edge === "start" && frame >= shot.end) {
        return { ...shot, start: frame, end: Math.min(shot.frames, frame + shot.end - shot.start) };
      }
      return { ...shot, [edge]: frame };
    }));
  }

  return (
    <>
      <div className="flex gap-5" inert={saving}>
        <Monitor key={shots[active].file} shot={shots[active]} mode={mode} setMode={setMode} trim={trim}
          advance={advance} />
        <section className="flex w-[35%] min-w-[240px] flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums text-muted">
            <span>{shots[0].width} × {shots[0].height} · {fps(plan.rate)} fps</span>
            <strong className="text-text">{duration(plan.total)}</strong>
          </div>
          {shots.map((shot, i) => (
            <div key={shot.file} draggable data-testid="three-shot-clip"
              className={`flex flex-1 cursor-grab items-center gap-1.5 rounded-lg border px-2 py-2 ${i === active ? "border-accent bg-accent/10" : "border-border/60 bg-app hover:bg-hover"} ${drag === i ? "opacity-50" : ""}`}
              onDragStart={(e) => { e.stopPropagation(); setDrag(i); e.dataTransfer.effectAllowed = "move"; }}
              onDragEnd={() => setDrag(null)}
              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
              onDrop={(e) => { e.preventDefault(); e.stopPropagation(); move(drag, i); setDrag(null); }}>
              <GripVertical size={14} className="shrink-0 text-muted2" />
              <button className="min-w-0 flex-1 text-left" title={shot.file} aria-pressed={i === active}
                onClick={() => { setActive(i); setMode(null); }}>
                <span className="flex items-center justify-between font-medium">
                  <span>0{i + 1} · {t(roles[i])}</span>
                  <span className="text-[11px] tabular-nums">{duration(plan.edits[i].duration)}</span>
                </span>
                <span className="mt-1.5 flex items-center gap-2">
                  {shot.poster && <img src={localFileUrl(shot.poster)} alt="" draggable={false} className="h-9 w-12 rounded object-cover" />}
                  <span className="min-w-0 text-[11px] text-muted">
                    <span className="block truncate">{fileName(shot.file)}</span>
                    <span className="block truncate">{shot.file.split("/").at(-2)} · {fps(shot.rate)} fps{!shot.hasAudio && ` · ${t("silent")}`}</span>
                  </span>
                </span>
              </button>
              <div className="flex flex-col">
                <Button size="xs" variant="icon" aria-label={t("prev")} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={13} /></Button>
                <Button size="xs" variant="icon" aria-label={t("next")} disabled={i === 2} onClick={() => move(i, i + 1)}><ArrowDown size={13} /></Button>
              </div>
            </div>
          ))}
          <Button variant="soft" className="gap-2" onClick={() => {
            if (mode === "sequence") setMode(null);
            else { setActive(0); setMode("sequence"); }
          }}>{mode === "sequence" ? <Pause size={14} /> : <Play size={14} />}{t(mode === "sequence" ? "pause" : "preview")}</Button>
        </section>
      </div>
      <div className="mt-4 flex items-center justify-between gap-4 border-t border-border/60 pt-4">
        <div className="text-[11px] text-muted">
          {t("note")}
          {shots.some((shot) => shot.approximate) && <p>{t("approximate")}</p>}
          {tooShort && <p role="alert">{t("short")}</p>}
        </div>
        <Button variant="primary" className="shrink-0 disabled:opacity-50" disabled={saving || tooShort}
          onClick={() => { setMode(null); onSave(); }}>{t(saving ? "saving" : "save")}</Button>
      </div>
    </>
  );
}

export default function ThreeShot({ items, onClose }) {
  const { t } = useCopy();
  const [shots, setShots] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  useEffect(() => {
    let cancelled = false;
    api.inspectThreeShot(items.map((item) => item.image_path)).then((response) => {
      if (cancelled) return;
      if (response.error) setResult(response);
      else setShots(response.shots.map((shot, i) => ({
        ...shot, poster: cardImagePath(items[i]), start: 0, end: Math.min(shot.frames, framesAt([4, 3, 5][i], shot.rate)),
      })));
    }).catch(() => { if (!cancelled) setResult({ error: "unreadable" }); });
    return () => { cancelled = true; };
  }, [items, attempt]);

  async function save() {
    setSaving(true);
    try {
      const response = await api.saveThreeShot({
        title: t("save"), name: t("title"), clips: shots.map(({ file, version, start, end }) => ({ file, version, start, end })),
      });
      if (!response.cancelled) setResult(response);
    } catch (error) {
      setResult({ error: "failed", message: error.spaceError ? error.message : "" });
    } finally { setSaving(false); }
  }

  return (
    <Modal portal onClose={saving ? undefined : onClose} size="w-full max-w-[940px]"
      className="max-h-[95vh] overflow-y-auto p-5 text-[12px] text-text"
      cardProps={{ role: "dialog", "aria-label": t("title") }}>
      <div className="mb-4 flex items-center gap-3">
        <Clapperboard size={18} />
        <h2 className="text-sm font-semibold">{t("title")}</h2>
        <p className="flex-1 text-muted">{t("intro")}</p>
        <Button variant="icon" size="xs" disabled={saving} aria-label={t("close")} onClick={onClose}><X size={16} /></Button>
      </div>
      {shots && <Editor shots={shots} setShots={setShots} clearResult={() => setResult(null)} saving={saving} onSave={save} />}
      {!shots && !result && <p>{t("loading")}</p>}
      {result && <div role={result.error ? "alert" : "status"} className="mt-3 break-all rounded-lg bg-app p-3">
        <p className={result.error ? "text-error" : "text-text"}>{result.message || t(result.error || "saved")}</p>
        {result.file && <p className="mt-1 select-text text-muted">{result.file}</p>}
        {!shots && <Button size="sm" className="mt-2" onClick={() => { setResult(null); setAttempt(attempt + 1); }}>{t("retry")}</Button>}
      </div>}
    </Modal>
  );
}
