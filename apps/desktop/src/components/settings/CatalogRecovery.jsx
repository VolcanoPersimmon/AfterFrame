import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import api from "../../api";
import { Group, SecondaryButton } from "./SettingsPrimitives";

const pageSize = 20;

function PathList({ kind, paths, t }) {
  const [start, setStart] = useState(0);
  if (!paths.length) return null;
  return (
    <div className="mt-2">
      <div className="font-medium text-text">{t(kind, { count: paths.length })}</div>
      <ul className="mt-1 max-h-32 select-text overflow-y-auto break-all rounded bg-app px-2 py-1" key={start}>
        {paths.slice(start, start + pageSize).map((file) => <li key={file}>{file}</li>)}
      </ul>
      {paths.length > pageSize && (
        <div className="mt-1 flex items-center gap-2">
          <SecondaryButton disabled={!start} onClick={() => setStart(start - pageSize)}>{t("previous")}</SecondaryButton>
          {start / pageSize + 1} / {Math.ceil(paths.length / pageSize)}
          <SecondaryButton disabled={start + pageSize >= paths.length} onClick={() => setStart(start + pageSize)}>{t("next")}</SecondaryButton>
        </div>
      )}
    </div>
  );
}

export default function CatalogRecovery() {
  const { t } = useTranslation("settings", { keyPrefix: "library.recovery" });
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stopped = false;
    let timer;
    async function refresh() {
      const result = await api.catalogRecovery("status").catch(() => null);
      if (stopped) return;
      setBusy(Boolean(result?.pending));
      if (result?.pending) timer = setTimeout(refresh, 1500);
      else setReport(result);
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);

  async function run(action) {
    setBusy(true);
    try {
      const result = await api.catalogRecovery(action);
      if (result) setReport(result);
    } catch {
      setReport({ error: "failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Group title={t("title")} subtitle={t("hint")}>
      <div className="pb-3 pt-1 text-[11px] leading-relaxed text-muted" data-testid="catalog-recovery" aria-busy={busy}>
        <div className="flex flex-wrap gap-2">
          <SecondaryButton disabled={busy} onClick={() => run("create")}>{t("create")}</SecondaryButton>
          <SecondaryButton disabled={busy} onClick={() => run("open")}>{t("open")}</SecondaryButton>
        </div>
        {busy && <div className="mt-2" role="status">{t("working")}</div>}
        {!busy && report && (
          <div className="mt-3 border-t border-border/50 pt-2">
            {report.error ? <div role="alert">{t(report.error)}</div> : (
              <>
                <div className="font-medium text-text" role="status">{t("verified")}</div>
                <div className="tabular-nums">{t("summary", report.counts)}</div>
                {Object.values(report.issues).every((paths) => !paths.length) && <div>{t("present")}</div>}
                {Object.entries(report.issues).map(([kind, paths]) => <PathList key={kind} kind={kind} paths={paths} t={t} />)}
              </>
            )}
            {["snapshot", "restored"].map((key) => report[key] && (
              <div key={key} className="mt-2 flex items-center gap-3">
                <span className="min-w-0 flex-1 select-text break-all" data-testid={key}>{report[key]}</span>
                <SecondaryButton onClick={() => api.revealPath(report[key])}>{t(key)}</SecondaryButton>
              </div>
            ))}
            {report.restored && <p className="mt-1 text-muted2">{t("cleanup")}</p>}
          </div>
        )}
      </div>
    </Group>
  );
}
