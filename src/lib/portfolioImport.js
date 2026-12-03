// Import portfela z zewnętrznego trackera — JSON w formacie „portfel-v1”, wklejany w Inwestycjach.
//
// {
//   "sidegig": "portfel-v1", "at": "2026-12-01T13:02", "zrodlo": "Portfel Mateusza",
//   "pozycje": [ { "ext": "tracker:ID", "kind": "stock"|"etf"|"retirement"|…, "mode": "units"|"value", … } ]
// }
// units — qty, avg, price (null → wycena po średniej) w walucie pozycji;
// value — value, invested (null → wpłaty bez zmian).
//
// Zasady:
//   – najpierw sprawdzamy cały eksport; jeden błąd = zero zmian (pominięta pozycja zamknęłaby się w portfelu),
//   – upsert po `ext`; nadpisujemy tylko pola z eksportu — to, co ustawiono w Sidegig (notowanie, dywidendy dotąd…), zostaje,
//   – pozycje z ext „tracker:”, których nie ma w eksporcie → zamknięte (zostają w „Zamkniętych pozycjach”),
//   – pozycje bez ext (krypto, dodane ręcznie) — nietknięte, chyba że użytkownik połączy je z importem,
//   – priceAt to data wyceny; import zmienia tylko listę pozycji, nie tworzy wpisów,
//   – ten sam eksport drugi raz niczego nie zmienia.

import { KINDS, kindOf, modeOf } from "./investments.js";
import { SUPPORTED_CURRENCIES } from "./fx.js";

const FORMAT = "portfel-v1";
const MANAGED_PREFIX = "tracker:";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Pozycja prowadzona przez tracker (aktualizuje i zamyka ją import). */
const isManaged = (h) => !!h && typeof h.ext === "string" && h.ext.startsWith(MANAGED_PREFIX);
/** Pozycja z importu (dowolne ext) — do dopisków w szczegółach. */
const isImported = (h) => !!h && typeof h.ext === "string" && h.ext !== "";

const isBlank = (v) => v == null || (typeof v === "string" && v.trim() === "");
function toNum(v) {
  if (typeof v === "number") return isFinite(v) ? v : NaN;
  if (typeof v === "string") {
    const s = v.trim().replace(/\s/g, "").replace(",", ".");
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }
  return NaN;
}
const num = (v) => { const n = Number(v); return v != null && isFinite(n) ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const r8 = (n) => Math.round(n * 1e8) / 1e8;
const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Czyta i sprawdza eksport. Zwraca { ok: true, data: { at, source, items } }
 * albo { ok: false, error: { code: "empty"|"json"|"format"|"list"|"item", n?, name?, problem?, v? } }.
 */
function parsePortfolioExport(text) {
  let raw = String(text ?? "").replace(/^﻿/, "").trim();
  if (!raw) return { ok: false, error: { code: "empty" } };
  // Wklejone z bloku kodu (```json … ```)
  const fence = raw.match(/^```[a-z]*\s*([\s\S]*?)\s*```$/i);
  if (fence) raw = fence[1];
  let j;
  try { j = JSON.parse(raw); } catch { return { ok: false, error: { code: "json" } }; }
  if (!j || typeof j !== "object" || Array.isArray(j) || j.sidegig !== FORMAT) return { ok: false, error: { code: "format" } };
  if (!Array.isArray(j.pozycje)) return { ok: false, error: { code: "list" } };

  const at = typeof j.at === "string" && /^\d{4}-\d{2}-\d{2}/.test(j.at.trim()) ? j.at.trim() : null;
  const atDate = at ? at.slice(0, 10) : null;
  const items = [];
  const seen = new Set();
  for (let i = 0; i < j.pozycje.length; i++) {
    const p = j.pozycje[i];
    const label = p && typeof p === "object" ? String(p.name || p.ticker || p.ext || "").trim() : "";
    const fail = (problem, v) => ({ ok: false, error: { code: "item", n: i + 1, name: label, problem, v: v == null ? "" : String(v) } });
    if (!p || typeof p !== "object" || Array.isArray(p)) return fail("shape");

    const ext = typeof p.ext === "string" ? p.ext.trim() : "";
    if (!ext) return fail("ext");
    if (seen.has(ext)) return fail("extDup", ext);
    seen.add(ext);
    const kind = String(p.kind ?? "").trim();
    if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) return fail("kind", p.kind);
    const mode = isBlank(p.mode) ? KINDS[kind].mode : p.mode;
    if (mode !== "units" && mode !== "value") return fail("mode", p.mode);
    const ticker = typeof p.ticker === "string" ? p.ticker.trim().toUpperCase() : "";
    const name = (typeof p.name === "string" ? p.name.trim() : "") || ticker;
    if (!name) return fail("name");
    const currency = isBlank(p.currency) ? "PLN" : String(p.currency).trim().toUpperCase();
    if (currency !== "PLN" && !SUPPORTED_CURRENCIES.includes(currency)) return fail("currency", p.currency);
    const platform = typeof p.platform === "string" ? p.platform.trim() : "";
    const priceAt = typeof p.priceAt === "string" && DATE_RE.test(p.priceAt.trim()) ? p.priceAt.trim() : atDate;

    const item = { ext, kind, mode, name, ticker, platform, currency, priceAt };
    if (mode === "units") {
      const qty = toNum(p.qty), avg = toNum(p.avg);
      if (!(qty >= 0)) return fail("qty", p.qty);
      if (!(avg >= 0)) return fail("avg", p.avg);
      let price = null;
      if (!isBlank(p.price)) { price = toNum(p.price); if (!(price >= 0)) return fail("price", p.price); }
      Object.assign(item, { qty: r8(qty), avg: r6(avg), price: price == null ? null : r6(price) });
    } else {
      const value = toNum(p.value);
      if (!(value >= 0)) return fail("value", p.value);
      let invested = null;
      if (!isBlank(p.invested)) { invested = toNum(p.invested); if (!(invested >= 0)) return fail("invested", p.invested); }
      Object.assign(item, { value: r2(value), invested: invested == null ? null : r2(invested) });
    }
    items.push(item);
  }
  return { ok: true, data: { at, source: typeof j.zrodlo === "string" ? j.zrodlo.trim() : "", items } };
}

const EQUITY = new Set(["etf", "stock"]);
/** Czy ręcznie dodana pozycja to najpewniej ta sama rzecz co pozycja z eksportu. */
function sameThing(h, it) {
  const k = kindOf(h);
  if (!(k === it.kind || (EQUITY.has(k) && EQUITY.has(it.kind)))) return false;
  const hp = norm(h.platform), ip = norm(it.platform);
  if (hp && hp !== ip) return false;
  const ht = norm(h.ticker), itk = norm(it.ticker);
  if (ht && itk) return ht === itk;
  if (norm(h.name) && norm(h.name) === norm(it.name)) return true;
  // Konto emerytalne bez tickera: ten sam rodzaj i ta sama platforma (IKZE, IKE, PPE)
  return it.kind === "retirement" && k === "retirement" && !!ip && hp === ip;
}

/**
 * Ręcznie dodane pozycje (bez ext), które wyglądają na te z eksportu — do połączenia.
 * Tylko jednoznaczne pary. Zwraca Map: ext → id pozycji.
 */
function findManualMatches(portfolio, data) {
  const list = (Array.isArray(portfolio) ? portfolio : []).filter(Boolean);
  const known = new Set(list.filter(isImported).map(h => h.ext));
  const free = list.filter(h => !h.closed && !isImported(h));
  const cand = new Map();
  const uses = new Map();
  for (const it of data.items) {
    if (known.has(it.ext)) continue;
    if (it.mode === "units" && it.qty === 0) continue;
    const ids = free.filter(h => sameThing(h, it)).map(h => h.id);
    cand.set(it.ext, ids);
    for (const id of ids) uses.set(id, (uses.get(id) || 0) + 1);
  }
  const out = new Map();
  for (const [ext, ids] of cand) if (ids.length === 1 && uses.get(ids[0]) === 1) out.set(ext, ids[0]);
  return out;
}

/** Pozycja po imporcie: istniejąca (h) z polami z eksportu albo nowa. */
function applyItem(h, it, meta, id) {
  const old = h || {};
  const priceAt = it.priceAt || meta.today;
  const out = {
    ...old,
    id: h ? h.id : id,
    ext: it.ext,
    extSource: meta.source || old.extSource || null,
    extAt: meta.at || old.extAt || null,
    kind: it.kind, mode: it.mode, name: it.name, ticker: it.ticker, platform: it.platform, currency: it.currency,
    createdAt: old.createdAt || meta.today,
    closed: false,
  };
  delete out.closedAt;
  delete out.closedBy;
  const sameCur = (old.currency || "PLN") === it.currency;
  if (it.mode === "units") {
    // Bez ceny w eksporcie: zostaje cena na żywo z Sidegig (jeśli jest), inaczej wycena po średniej
    const keepLive = it.price == null && !!h && sameCur && (old.priceSource === "yahoo" || old.priceSource === "coingecko") && num(old.currentPrice) != null;
    Object.assign(out, {
      qty: it.qty, avgPrice: it.avg,
      currentPrice: it.price != null ? it.price : keepLive ? old.currentPrice : it.avg,
      priceAt: keepLive ? old.priceAt : priceAt,
      priceSource: keepLive ? old.priceSource : "import",
      invested: null, value: null,
    });
  } else {
    // invested: null → dotychczasowe wpłaty; nowa pozycja → wpłaty = wartość (wynik liczony od dziś)
    let prevCost = null;
    if (h && sameCur) {
      prevCost = modeOf(h) === "value"
        ? num(old.invested)
        : (num(old.qty) != null && num(old.avgPrice) != null ? r2(old.qty * old.avgPrice) : null);
    }
    Object.assign(out, {
      value: it.value,
      invested: it.invested != null ? it.invested : prevCost != null ? prevCost : it.value,
      priceAt, priceSource: "import",
      startDate: old.startDate || priceAt,
      qty: null, avgPrice: null, currentPrice: null,
    });
  }
  return out;
}

// Pola, które przychodzą z trackera — ich zmiana = „zaktualizowano”
const TRACKED = ["kind", "mode", "name", "ticker", "platform", "currency", "qty", "avgPrice", "currentPrice", "priceAt", "value", "invested", "closed"];
const sameTracked = (a, b) => TRACKED.every(k => Object.is(a[k] ?? null, b[k] ?? null));
function shallowEqual(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (!Object.is(a[k], b[k])) return false;
  return true;
}

/**
 * Co zrobi import — bez skutków ubocznych.
 * opts: today (YYYY-MM-DD), link (Map ext → id ręcznej pozycji do połączenia), idFor(ext) → id nowej pozycji.
 * Zwraca { next, added, updated, reopened, unchanged, closed, linked, lastAt, older, empty }.
 */
function planPortfolioImport(portfolio, data, { today, link = new Map(), idFor } = {}) {
  const list = Array.isArray(portfolio) ? portfolio : [];
  const meta = { at: data.at, source: data.source, today };
  const byExt = new Map();
  for (const h of list) if (isImported(h) && !byExt.has(h.ext)) byExt.set(h.ext, h);
  const linkTo = new Map(); // id ręcznej pozycji → ext
  for (const [ext, id] of link) if (!byExt.has(ext)) linkTo.set(id, ext);
  const incoming = new Map(data.items.map(it => [it.ext, it]));

  const res = { added: [], updated: [], reopened: [], unchanged: [], closed: [], linked: [] };
  const done = new Set();
  let lastAt = null;
  for (const h of list) if (isManaged(h) && h.extAt && (!lastAt || h.extAt > lastAt)) lastAt = h.extAt;

  const closeIt = (h, extra = {}) => {
    const nh = { ...h, ...extra, closed: true, closedAt: today, closedBy: "import" };
    res.closed.push(nh);
    return nh;
  };

  const next = list.map(h => {
    if (!h) return h;
    let ext = null;
    if (isImported(h)) { if (byExt.get(h.ext) === h) ext = h.ext; }
    else if (!h.closed && linkTo.has(h.id)) ext = linkTo.get(h.id);

    if (ext && incoming.has(ext) && !done.has(ext)) {
      done.add(ext);
      const it = incoming.get(ext);
      // Ilość 0 = sprzedane w trackerze
      if (it.mode === "units" && it.qty === 0) {
        if (h.closed) return h;
        return closeIt(h, isImported(h) ? {} : { ext, extSource: meta.source || null, extAt: meta.at || null });
      }
      const nh = applyItem(h, it, meta);
      if (!isImported(h)) res.linked.push(nh);
      if (h.closed) { res.reopened.push(nh); res.updated.push(nh); }
      else if (sameTracked(h, nh)) res.unchanged.push(nh);
      else res.updated.push(nh);
      return shallowEqual(h, nh) ? h : nh;
    }
    if (isManaged(h) && !incoming.has(h.ext) && !h.closed) return closeIt(h);
    return h;
  });

  let seq = 0;
  for (const it of data.items) {
    if (done.has(it.ext)) continue;
    if (it.mode === "units" && it.qty === 0) continue; // sprzedane, a u nas jej nie było
    const id = idFor ? idFor(it.ext) : `imp-${Date.now()}-${seq++}`;
    const nh = applyItem(null, it, meta, id);
    res.added.push(nh);
    next.push(nh);
  }

  return {
    next, ...res, lastAt,
    older: data.at && lastAt && data.at < lastAt ? lastAt : null,
    empty: data.items.length === 0,
  };
}

export { FORMAT, isManaged, isImported, parsePortfolioExport, findManualMatches, planPortfolioImport };
