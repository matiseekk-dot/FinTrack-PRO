import { useMemo, useRef, useState } from "react";
import { ClipboardPaste, FileUp } from "lucide-react";
import { Modal } from "./ui/Modal.jsx";
import { primaryBtn, card, Stat, CheckRow } from "./ModuleUI.jsx";
import { t, getLocale } from "../i18n.js";
import { fmtDisplay } from "../utils.js";
import { newId } from "../lib/ledger.js";
import { holdingStats, portfolioTotals } from "../lib/investments.js";
import { parsePortfolioExport, findManualMatches, planPortfolioImport, isImported } from "../lib/portfolioImport.js";

/** „2026-12-01T13:02” → 1 gru 2026, 13:02; sama data → 1 gru 2026. */
function fmtAt(at) {
  if (!at) return "";
  const dateOnly = at.length <= 10;
  const d = new Date(dateOnly ? `${at.slice(0, 10)}T00:00:00` : at);
  if (isNaN(d)) return at;
  const opts = { day: "numeric", month: "short", year: "numeric", ...(dateOnly ? {} : { hour: "2-digit", minute: "2-digit" }) };
  return d.toLocaleString(getLocale(), opts);
}

function errorText(e) {
  if (!e) return "";
  if (e.code === "json") return t("inv.imp.err.json", "To nie jest poprawny JSON — skopiuj eksport jeszcze raz, w całości.");
  if (e.code === "format") return t("inv.imp.err.format", "To nie jest eksport portfela — brakuje \"sidegig\": \"portfel-v1\".");
  if (e.code === "list") return t("inv.imp.err.list", "W eksporcie brakuje listy \"pozycje\".");
  const problems = {
    shape: t("inv.imp.p.shape", "to nie jest obiekt"),
    ext: t("inv.imp.p.ext", "brakuje pola ext"),
    extDup: t("inv.imp.p.extDup", "ext „{v}” powtarza się"),
    kind: t("inv.imp.p.kind", "nieznany rodzaj „{v}”"),
    mode: t("inv.imp.p.mode", "tryb musi być units albo value"),
    name: t("inv.imp.p.name", "brakuje nazwy"),
    currency: t("inv.imp.p.currency", "nieznana waluta „{v}”"),
    qty: t("inv.imp.p.qty", "zła ilość „{v}”"),
    avg: t("inv.imp.p.avg", "zła średnia cena „{v}”"),
    price: t("inv.imp.p.price", "zła cena „{v}”"),
    value: t("inv.imp.p.value", "zła wartość „{v}”"),
    invested: t("inv.imp.p.invested", "zła kwota wpłat „{v}”"),
  };
  return t("inv.imp.err.item", "Pozycja {n} ({name}): {problem}.")
    .replace("{n}", e.n).replace("{name}", e.name || "—")
    .replace("{problem}", (problems[e.problem] || e.problem).replace("{v}", e.v));
}

/**
 * Import portfela z trackera (JSON „portfel-v1”): wklej / plik → podgląd zmian → zapis → podsumowanie.
 * Zapisuje tylko listę pozycji (bez wpisów); błąd w eksporcie = zero zmian.
 */
function PortfolioImportModal({ portfolio, setPortfolio, today, onClose }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [unlink, setUnlink] = useState(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [done, setDone] = useState(null);
  const fileRef = useRef(null);
  // Te same id nowych pozycji w podglądzie i przy zapisie
  const idsRef = useRef(new Map());
  const idFor = (ext) => { const m = idsRef.current; if (!m.has(ext)) m.set(ext, newId()); return m.get(ext); };

  const parsed = useMemo(() => (text.trim() ? parsePortfolioExport(text) : null), [text]);
  const data = parsed && parsed.ok ? parsed.data : null;
  const matches = useMemo(() => (data ? findManualMatches(portfolio, data) : new Map()), [portfolio, data]);
  const link = useMemo(() => new Map([...matches].filter(([ext]) => !unlink.has(ext))), [matches, unlink]);
  const plan = useMemo(() => (data ? planPortfolioImport(portfolio, data, { today, link, idFor }) : null), [portfolio, data, link, today]);

  const sums = useMemo(() => {
    if (!plan) return null;
    const exts = new Set(data.items.map(i => i.ext));
    const fromImport = plan.next.filter(h => h && !h.closed && exts.has(h.ext));
    return { imported: portfolioTotals(fromImport, today).value, all: portfolioTotals(plan.next, today).value };
  }, [plan, data, today]);
  const linkedIds = new Set(link.values());
  const untouched = portfolio.filter(h => h && !h.closed && !isImported(h) && !linkedIds.has(h.id)).length;

  const pasteClip = async () => {
    setNote("");
    try {
      const s = await navigator.clipboard.readText();
      if (s && s.trim()) setText(s); else throw new Error("empty");
    } catch { setNote(t("inv.imp.pasteFail", "Nie udało się odczytać schowka — przytrzymaj pole i wybierz „Wklej”.")); }
  };
  const pickFile = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    setNote("");
    try { setText(await f.text()); } catch { setNote(t("inv.imp.fileFail", "Nie udało się odczytać pliku.")); }
  };

  const run = () => {
    if (!plan) return;
    if (plan.empty && plan.closed.length && !window.confirm(
      t("inv.imp.emptyQ", "Eksport nie ma żadnych pozycji. Zamknąć wszystkie pozycje z poprzedniego importu ({n})?").replace("{n}", plan.closed.length))) return;
    // Plan liczony jeszcze raz na najświeższej liście (sync mógł ją zmienić); id nowych pozycji te same
    setPortfolio(prev => planPortfolioImport(prev, data, { today, link, idFor }).next);
    setDone({
      added: plan.added.length, updated: plan.updated.length, closed: plan.closed.length, unchanged: plan.unchanged.length,
      value: sums.imported, all: sums.all, at: data.at, source: data.source,
    });
  };

  const badge = (label, color) => (
    <span style={{ fontSize: 9, fontWeight: 800, padding: "1px 6px", borderRadius: 4, background: color + "22", color, flexShrink: 0, textTransform: "uppercase" }}>{label}</span>
  );

  if (done) {
    return (
      <Modal open onClose={onClose} title={t("inv.imp.doneTitle", "Portfel zaktualizowany ✓")}>
        <div style={{ fontSize: 13, color: "#cbd5e1", lineHeight: 1.6 }}>
          {t("inv.imp.doneSum", "Dodano: {a} · zaktualizowano: {u} · zamknięto: {c} · bez zmian: {s}")
            .replace("{a}", done.added).replace("{u}", done.updated).replace("{c}", done.closed).replace("{s}", done.unchanged)}
        </div>
        <div style={{ ...card, background: "#060b14", padding: "12px 14px", margin: "14px 0", display: "flex", gap: 10 }}>
          <Stat label={t("inv.imp.valueImp", "Wartość z importu")} value={fmtDisplay(done.value)}/>
          <Stat label={t("inv.imp.valueAll", "Cały portfel")} value={fmtDisplay(done.all)}/>
        </div>
        {(done.source || done.at) && (
          <div style={{ fontSize: 12, color: "#64748b", marginBottom: 14 }}>
            {[done.source, done.at ? t("inv.imp.asOf", "stan z {date}").replace("{date}", fmtAt(done.at)) : null].filter(Boolean).join(" · ")}
          </div>
        )}
        <button onClick={onClose} style={primaryBtn}>{t("common.done", "Gotowe")}</button>
      </Modal>
    );
  }

  const changes = plan ? [
    ...plan.added.map(h => ({ h, kind: "new" })),
    ...plan.updated.map(h => ({ h, kind: plan.reopened.includes(h) ? "reopen" : "upd" })),
    ...plan.closed.map(h => ({ h, kind: "closed" })),
  ] : [];
  const nothing = plan && !plan.added.length && !plan.updated.length && !plan.closed.length;

  return (
    <Modal open onClose={onClose} title={t("inv.imp.title", "Import portfela")}>
      <div style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.5, marginBottom: 12 }}>
        {t("inv.imp.desc", "Wklej eksport z trackera (JSON w formacie portfel-v1). Pozycje z importu zaktualizujemy, nowe dodamy, a te, których już w nim nie ma, zamkniemy. Krypto i pozycji dodanych ręcznie nie ruszamy.")}
      </div>

      <textarea value={text} onChange={e => { setText(e.target.value); setNote(""); }} rows={data ? 3 : 7} spellCheck={false}
        placeholder={'{ "sidegig": "portfel-v1", … }'} aria-label={t("inv.imp.title", "Import portfela")}
        style={{
          width: "100%", boxSizing: "border-box", background: "#060b14", border: `1px solid ${parsed && !parsed.ok ? "#f8717188" : "#1a2744"}`, borderRadius: 10,
          padding: "10px 12px", color: "#e2e8f0", fontSize: 12, fontFamily: "'DM Mono', monospace", outline: "none", resize: "vertical",
        }}/>
      <div style={{ display: "flex", gap: 8, margin: "8px 0 12px" }}>
        {[[ClipboardPaste, t("inv.imp.paste", "Wklej ze schowka"), pasteClip], [FileUp, t("inv.imp.file", "Z pliku"), () => fileRef.current && fileRef.current.click()]].map(([Icon, label, fn]) => (
          <button key={label} type="button" onClick={fn} style={{
            flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 6, background: "#060b14", border: "1px solid #1a2744", borderRadius: 10,
            padding: "9px 8px", color: "#cbd5e1", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
          }}><Icon size={14}/> {label}</button>
        ))}
        <input ref={fileRef} type="file" accept=".json,application/json,text/plain" onChange={pickFile} style={{ display: "none" }}/>
      </div>
      {note && <div style={{ fontSize: 12, color: "#f59e0b", marginBottom: 10 }}>{note}</div>}

      {parsed && !parsed.ok && parsed.error.code !== "empty" && (
        <div role="alert" style={{ fontSize: 12, color: "#f87171", lineHeight: 1.5, marginBottom: 12 }}>
          {errorText(parsed.error)} <span style={{ color: "#94a3b8" }}>{t("inv.imp.noChange", "Nic nie zostało zmienione.")}</span>
        </div>
      )}

      {plan && <>
        {(data.source || data.at) && (
          <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 8 }}>
            {[data.source, data.at ? t("inv.imp.asOf", "stan z {date}").replace("{date}", fmtAt(data.at)) : null].filter(Boolean).join(" · ")}
          </div>
        )}
        <div style={{ ...card, background: "#060b14", padding: "12px 14px", marginBottom: 10 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <Stat label={t("inv.imp.added", "Nowe")} value={plan.added.length}/>
            <Stat label={t("inv.imp.updated", "Zmienione")} value={plan.updated.length}/>
            <Stat label={t("inv.imp.same", "Bez zmian")} value={plan.unchanged.length}/>
            <Stat label={t("inv.imp.closedN", "Zamknięte")} value={plan.closed.length} color={plan.closed.length ? "#f59e0b" : undefined}/>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 12, paddingTop: 10, borderTop: "1px solid #1a2744" }}>
            <Stat label={t("inv.imp.valueImp", "Wartość z importu")} value={fmtDisplay(sums.imported)}/>
            <Stat label={t("inv.imp.valueAll", "Cały portfel")} value={fmtDisplay(sums.all)}/>
          </div>
        </div>

        {plan.older && (
          <div style={{ fontSize: 12, color: "#f59e0b", lineHeight: 1.5, marginBottom: 10 }}>
            {t("inv.imp.older", "Ten eksport jest starszy niż ostatnio zaimportowany ({date}). Pozycje, których w nim nie ma, zostaną zamknięte.").replace("{date}", fmtAt(plan.older))}
          </div>
        )}
        {nothing && <div style={{ fontSize: 12, color: "#34d399", marginBottom: 10 }}>{t("inv.imp.nothing", "Wszystko aktualne — import niczego nie zmieni.")}</div>}

        {matches.size > 0 && (
          <div style={{ marginBottom: 6 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "#cbd5e1", marginBottom: 4 }}>{t("inv.imp.matchTitle", "Te pozycje już masz")}</div>
            <div style={{ fontSize: 11, color: "#64748b", lineHeight: 1.45, marginBottom: 8 }}>
              {t("inv.imp.matchHint", "Zaznaczone połączymy z importem — od teraz będą się aktualizować, zamiast się dublować.")}
            </div>
            {[...matches].map(([ext, id]) => {
              const mine = portfolio.find(h => h && h.id === id);
              const theirs = data.items.find(i => i.ext === ext);
              if (!mine || !theirs) return null;
              return (
                <CheckRow key={ext} checked={!unlink.has(ext)} style={{ marginBottom: 6 }}
                  onChange={(on) => setUnlink(s => { const n = new Set(s); if (on) n.delete(ext); else n.add(ext); return n; })}>
                  <b>{mine.name || mine.ticker}</b>{mine.platform ? ` · ${mine.platform}` : ""}
                  <span style={{ display: "block", color: "#64748b", fontSize: 11 }}>{t("inv.imp.inImport", "w imporcie: {name}").replace("{name}", [theirs.name, theirs.platform].filter(Boolean).join(" · "))}</span>
                </CheckRow>
              );
            })}
          </div>
        )}

        {changes.length > 0 && (
          <div style={{ ...card, background: "#060b14", padding: "2px 12px", marginBottom: 10 }}>
            {(showAll ? changes : changes.slice(0, 8)).map(({ h, kind }, i, arr) => {
              const s = kind === "closed" ? null : holdingStats(h, today);
              return (
                <div key={`${kind}-${h.id}`} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", borderBottom: i < arr.length - 1 ? "1px solid #0f1a2e" : "none" }}>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: 12, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.name || h.ticker}</span>
                    {h.platform && <span style={{ display: "block", fontSize: 10, color: "#64748b" }}>{h.platform}</span>}
                  </span>
                  {kind === "new" && badge(t("inv.imp.b.new", "nowa"), "#34d399")}
                  {kind === "upd" && badge(t("inv.imp.b.upd", "zmiana"), "#60a5fa")}
                  {kind === "reopen" && badge(t("inv.imp.b.reopen", "wraca"), "#60a5fa")}
                  {kind === "closed" && badge(t("inv.imp.b.closed", "zamknięta"), "#f59e0b")}
                  {s && <span style={{ fontFamily: "'DM Mono', monospace", fontSize: 12, fontWeight: 700, flexShrink: 0 }}>{fmtDisplay(s.valueDisp)}</span>}
                </div>
              );
            })}
            {changes.length > 8 && (
              <button type="button" onClick={() => setShowAll(v => !v)} style={{ width: "100%", background: "none", border: "none", borderTop: "1px solid #0f1a2e", padding: "8px 0", color: "#94a3b8", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
                {showAll ? t("common.showLess", "Pokaż mniej") : `${t("common.showMore", "Pokaż więcej")} (${changes.length - 8})`}
              </button>
            )}
          </div>
        )}

        {untouched > 0 && (
          <div style={{ fontSize: 11, color: "#64748b", lineHeight: 1.45, marginBottom: 12 }}>
            {t("inv.imp.untouched", "Pozycje dodane ręcznie (np. krypto) zostają bez zmian: {n}.").replace("{n}", untouched)}
          </div>
        )}

        <button onClick={run} style={primaryBtn}>{t("inv.imp.go", "Importuj")}</button>
      </>}
    </Modal>
  );
}

export { PortfolioImportModal, fmtAt };
