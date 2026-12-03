// Testy importu portfela (format portfel-v1): node scripts/test-portfolio-import.mjs  (albo npm test)
import assert from "node:assert/strict";
import { parsePortfolioExport, findManualMatches, planPortfolioImport } from "../src/lib/portfolioImport.js";
import { holdingStats } from "../src/lib/investments.js";

const TODAY = "2026-12-03";
let n = 0, failed = 0;
function test(name, fn) {
  n++;
  try { fn(); console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message.split("\n").join("\n    ")}`); }
}

const exportOf = (pozycje, at = "2026-12-01T13:02") => JSON.stringify({ sidegig: "portfel-v1", at, zrodlo: "Portfel Mateusza", pozycje });
const PKO = { ext: "tracker:pko", kind: "stock", mode: "units", name: "PKO BP", ticker: "PKO", platform: "XTB", currency: "PLN", qty: 4.9557, avg: 114.5, price: 116.42, priceAt: "2026-12-01" };
const VWCE = { ext: "tracker:vwce", kind: "etf", mode: "units", name: "Vanguard FTSE All-World", ticker: "VWCE", platform: "XTB", currency: "EUR", qty: 3, avg: 120, price: null, priceAt: "2026-12-01" };
const MSFT = { ext: "tracker:msft", kind: "stock", mode: "value", name: "Microsoft", ticker: "", platform: "Trade Republic", currency: "PLN", value: 156.77, invested: 50, priceAt: "2026-12-01" };
const IKZE = { ext: "tracker:acc:IKZE", kind: "retirement", mode: "value", name: "IKZE (XTB)", ticker: "", platform: "IKZE", currency: "PLN", value: 10048.59, invested: null, priceAt: "2026-12-03" };
const BTC = { id: 1, kind: "crypto", mode: "units", name: "Bitcoin", ticker: "BTC", coinId: "bitcoin", platform: "Binance", currency: "PLN", qty: 0.01, avgPrice: 250000, currentPrice: 380000, priceSource: "coingecko" };

let idSeq = 100;
const idFor = () => idSeq++;
function run(portfolio, text, opts = {}) {
  const p = parsePortfolioExport(text);
  assert.equal(p.ok, true, `parse failed: ${JSON.stringify(p.error)}`);
  return planPortfolioImport(portfolio, p.data, { today: TODAY, idFor, ...opts });
}
const byExt = (list, ext) => list.find(h => h && h.ext === ext);

console.log("Import portfela (portfel-v1)");

test("pierwszy import dodaje wszystkie pozycje z poprawnymi polami", () => {
  const r = run([BTC], exportOf([PKO, VWCE, MSFT, IKZE]));
  assert.equal(r.added.length, 4);
  assert.equal(r.updated.length + r.closed.length + r.unchanged.length, 0);
  assert.equal(r.next.length, 5);
  const pko = byExt(r.next, "tracker:pko");
  assert.equal(pko.qty, 4.9557);
  assert.equal(pko.avgPrice, 114.5);
  assert.equal(pko.currentPrice, 116.42);
  assert.equal(pko.priceAt, "2026-12-01");
  assert.equal(pko.priceSource, "import");
  assert.equal(pko.mode, "units");
  // price: null → wycena po średniej
  assert.equal(byExt(r.next, "tracker:vwce").currentPrice, 120);
  assert.equal(byExt(r.next, "tracker:vwce").currency, "EUR");
  const msft = byExt(r.next, "tracker:msft");
  assert.equal(msft.mode, "value");
  assert.equal(msft.kind, "stock");
  assert.equal(msft.value, 156.77);
  assert.equal(msft.invested, 50);
  // nowa pozycja z invested: null → wpłaty = wartość (wynik od dziś, nie „cała wartość to zysk”)
  assert.equal(byExt(r.next, "tracker:acc:IKZE").invested, 10048.59);
  assert.equal(r.next.every(h => h.extSource === "Portfel Mateusza" || h === BTC), true);
});

test("wycena: sztuki = ilość × (cena ?? średnia), wartość = value", () => {
  const r = run([], exportOf([PKO, VWCE, IKZE]));
  const st = (ext) => holdingStats(byExt(r.next, ext), TODAY);
  assert.equal(Math.abs(st("tracker:pko").value - 4.9557 * 116.42) < 1e-9, true);
  assert.equal(st("tracker:pko").cost, 4.9557 * 114.5);
  assert.equal(st("tracker:vwce").value, 360, "3 × średnia 120, w EUR");
  assert.equal(st("tracker:vwce").currency, "EUR");
  assert.equal(st("tracker:acc:IKZE").value, 10048.59);
  assert.equal(st("tracker:acc:IKZE").gain, 0);
});

test("ponowny import tego samego JSON-a nie dubluje i niczego nie zmienia", () => {
  const text = exportOf([PKO, VWCE, MSFT, IKZE]);
  const first = run([BTC], text).next;
  const second = run(first, text);
  assert.equal(second.added.length, 0);
  assert.equal(second.updated.length, 0);
  assert.equal(second.closed.length, 0);
  assert.equal(second.unchanged.length, 4);
  assert.equal(second.next.length, first.length);
  second.next.forEach((h, i) => assert.equal(h, first[i], "ta sama referencja — brak zapisu"));
  const third = run(second.next, text);
  assert.deepEqual(third.next, first);
});

test("zmiana wartości w trackerze aktualizuje pozycję zamiast dodawać nową", () => {
  const first = run([BTC], exportOf([PKO, IKZE])).next;
  const r = run(first, exportOf([{ ...PKO, qty: 6, price: 120.1 }, { ...IKZE, value: 11000 }], "2026-12-05T09:00"));
  assert.equal(r.added.length, 0);
  assert.equal(r.updated.length, 2);
  assert.equal(r.next.length, 3);
  const pko = byExt(r.next, "tracker:pko");
  assert.equal(pko.qty, 6);
  assert.equal(pko.currentPrice, 120.1);
  assert.equal(pko.id, byExt(first, "tracker:pko").id, "to samo id");
  assert.equal(pko.extAt, "2026-12-05T09:00");
});

test("import bez jednej pozycji zamyka ją (zostaje w historii)", () => {
  const first = run([BTC], exportOf([PKO, VWCE, MSFT])).next;
  const r = run(first, exportOf([PKO, MSFT], "2026-12-02T10:00"));
  assert.equal(r.closed.length, 1);
  assert.equal(r.next.length, first.length, "nic nie znika z listy");
  const vwce = byExt(r.next, "tracker:vwce");
  assert.equal(vwce.closed, true);
  assert.equal(vwce.closedBy, "import");
  assert.equal(vwce.closedAt, TODAY);
  assert.equal(vwce.qty, 3, "dane pozycji zachowane");
  // Drugi raz ten sam eksport: nic nowego do zamknięcia
  const again = run(r.next, exportOf([PKO, MSFT], "2026-12-02T10:00"));
  assert.equal(again.closed.length, 0);
  // Pozycja wraca w kolejnym eksporcie → otwarta ponownie, bez duplikatu
  const back = run(r.next, exportOf([PKO, MSFT, VWCE], "2026-12-03T10:00"));
  assert.equal(back.reopened.length, 1);
  assert.equal(back.added.length, 0);
  const v2 = byExt(back.next, "tracker:vwce");
  assert.equal(v2.closed, false);
  assert.equal("closedAt" in v2, false);
});

test("ilość 0 w trackerze = sprzedane → zamknięte, nowej nie dodaje", () => {
  const first = run([], exportOf([PKO])).next;
  const r = run(first, exportOf([{ ...PKO, qty: 0 }, { ...VWCE, ext: "tracker:old", qty: 0 }]));
  assert.equal(r.closed.length, 1);
  assert.equal(r.added.length, 0);
  assert.equal(byExt(r.next, "tracker:pko").closed, true);
});

test("krypto i pozycje dodane ręcznie zostają nietknięte", () => {
  const manual = { id: 2, kind: "savings", mode: "value", name: "Lokata", platform: "mBank", currency: "PLN", value: 5000, invested: 5000 };
  const first = run([BTC, manual], exportOf([PKO, IKZE])).next;
  assert.equal(first[0], BTC);
  assert.equal(first[1], manual);
  // nawet gdy eksport jest pusty albo pozycje znikają
  const r = run(first, exportOf([], "2026-12-04T10:00"));
  assert.equal(r.empty, true);
  assert.equal(r.closed.length, 2);
  assert.equal(r.next[0], BTC);
  assert.equal(r.next[1], manual);
  assert.equal(r.next[0].closed, undefined);
});

test("invested: null zachowuje dotychczasowe wpłaty", () => {
  const first = run([], exportOf([{ ...IKZE, invested: 8000 }])).next;
  assert.equal(byExt(first, "tracker:acc:IKZE").invested, 8000);
  const r = run(first, exportOf([{ ...IKZE, value: 10500, invested: null }], "2026-12-06T10:00"));
  const ikze = byExt(r.next, "tracker:acc:IKZE");
  assert.equal(ikze.invested, 8000, "nie nadpisane zerem ani wartością");
  assert.equal(ikze.value, 10500);
  assert.equal(r.updated.length, 1);
});

test("pola ustawione w Sidegig zostają (notowanie, dywidendy dotąd, cena na żywo przy price: null)", () => {
  const first = run([], exportOf([VWCE])).next;
  const own = first.map(h => ({ ...h, quote: { sym: "VWCE.DE", exch: "XETRA" }, pastIncome: 42, currentPrice: 131.5, priceSource: "yahoo", priceAt: "2026-12-03" }));
  const r = run(own, exportOf([VWCE], "2026-12-04T10:00"));
  const v = byExt(r.next, "tracker:vwce");
  assert.deepEqual(v.quote, { sym: "VWCE.DE", exch: "XETRA" });
  assert.equal(v.pastIncome, 42);
  assert.equal(v.currentPrice, 131.5, "cena na żywo nie zastąpiona średnią");
  assert.equal(v.priceSource, "yahoo");
});

test("ręcznie dodana ta sama pozycja: dopasowanie i połączenie bez duplikatu", () => {
  const mine = { id: 7, kind: "stock", name: "PKO BP", ticker: "PKO", platform: "XTB", currency: "PLN", qty: 4, avgPrice: 110, currentPrice: 112 };
  const ikzeMine = { id: 8, kind: "retirement", mode: "value", name: "IKZE w XTB", platform: "IKZE", currency: "PLN", value: 9000, invested: 7000 };
  const p = parsePortfolioExport(exportOf([PKO, IKZE, MSFT]));
  const m = findManualMatches([BTC, mine, ikzeMine], p.data);
  assert.equal(m.get("tracker:pko"), 7);
  assert.equal(m.get("tracker:acc:IKZE"), 8);
  assert.equal(m.has("tracker:msft"), false);
  const r = planPortfolioImport([BTC, mine, ikzeMine], p.data, { today: TODAY, link: m, idFor });
  assert.equal(r.added.length, 1, "tylko Microsoft jest nowy");
  assert.equal(r.linked.length, 2);
  assert.equal(r.next.length, 4);
  const pko = r.next.find(h => h.id === 7);
  assert.equal(pko.ext, "tracker:pko");
  assert.equal(pko.qty, 4.9557);
  assert.equal(r.next.find(h => h.id === 8).invested, 7000, "invested: null → wpłaty z ręcznej pozycji");
  // bez połączenia (odznaczone) — ręczna zostaje, import dodaje swoją
  const r2 = planPortfolioImport([BTC, mine], p.data, { today: TODAY, link: new Map(), idFor });
  assert.equal(r2.next.find(h => h.id === 7), mine);
  assert.equal(r2.added.length, 3);
});

test("dwuznaczne dopasowanie nie łączy niczego samo", () => {
  const a = { id: 11, kind: "stock", name: "PKO BP", ticker: "PKO", platform: "", currency: "PLN", qty: 1, avgPrice: 100 };
  const b = { id: 12, kind: "stock", name: "PKO BP", ticker: "PKO", platform: "", currency: "PLN", qty: 2, avgPrice: 100 };
  const p = parsePortfolioExport(exportOf([PKO]));
  assert.equal(findManualMatches([a, b], p.data).size, 0);
});

test("starszy eksport niż ostatnio zaimportowany jest oznaczony", () => {
  const first = run([], exportOf([PKO], "2026-12-05T10:00")).next;
  const r = run(first, exportOf([PKO], "2026-12-01T13:02"));
  assert.equal(r.older, "2026-12-05T10:00");
  assert.equal(run(first, exportOf([PKO], "2026-12-06T10:00")).older, null);
});

test("błędny JSON i zły format → błąd, bez danych do zapisu", () => {
  assert.deepEqual(parsePortfolioExport("").error, { code: "empty" });
  assert.equal(parsePortfolioExport("{ nie json").error.code, "json");
  assert.equal(parsePortfolioExport(JSON.stringify({ sidegig: "portfel-v2", pozycje: [] })).error.code, "format");
  assert.equal(parsePortfolioExport(JSON.stringify([1, 2])).error.code, "format");
  assert.equal(parsePortfolioExport(JSON.stringify({ sidegig: "portfel-v1" })).error.code, "list");
});

test("jedna zła pozycja odrzuca cały import i mówi, która", () => {
  const cases = [
    [{ ...PKO, ext: "" }, "ext"],
    [{ ...PKO, qty: "abc" }, "qty"],
    [{ ...PKO, avg: -1 }, "avg"],
    [{ ...PKO, price: "x" }, "price"],
    [{ ...PKO, kind: "nft" }, "kind"],
    [{ ...PKO, mode: "both" }, "mode"],
    [{ ...PKO, currency: "XYZ" }, "currency"],
    [{ ...IKZE, value: null }, "value"],
    [{ ...MSFT, invested: "dużo" }, "invested"],
  ];
  for (const [bad, problem] of cases) {
    const p = parsePortfolioExport(exportOf([VWCE, bad]));
    assert.equal(p.ok, false, problem);
    assert.equal(p.error.code, "item");
    assert.equal(p.error.n, 2);
    assert.equal(p.error.problem, problem);
  }
  const dup = parsePortfolioExport(exportOf([PKO, { ...PKO }]));
  assert.equal(dup.error.problem, "extDup");
});

test("wklejone w bloku kodu, z BOM i z przecinkiem dziesiętnym", () => {
  const text = "﻿```json\n" + exportOf([{ ...PKO, qty: "4,9557", price: "116,42" }]) + "\n```";
  const p = parsePortfolioExport(text);
  assert.equal(p.ok, true);
  assert.equal(p.data.items[0].qty, 4.9557);
  assert.equal(p.data.items[0].price, 116.42);
  assert.equal(p.data.source, "Portfel Mateusza");
  assert.equal(p.data.at, "2026-12-01T13:02");
});

console.log(failed ? `\n${failed}/${n} testów nie przeszło` : `\nWszystkie testy przeszły (${n})`);
process.exit(failed ? 1 : 0);
