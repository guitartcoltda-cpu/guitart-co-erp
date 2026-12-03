/* Teste — Comissionamento abre no "último corte em aberto" e avisa as
   pendências antigas (semanas sem pagamento / quem nunca recebeu).
   Uso: node test/comissao-corte-aberto.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Comissionamento: último corte em aberto ===");

const NOW = new Date(2026, 11, 3, 14, 0, 0).getTime(); // quinta 03/12/2026
const ap = (id, emp, date, price) => ({ id, employeeId: emp, date, time: "10:00", serviceId: "s1", clientId: "c1", price, status: "concluido" });
const pay = (id, emp, date, amount, s, e) => ({ id, type: "despesa", categoryId: "cat", employeeId: emp, date, amount, status: "pago", paymentMethod: "Pix", relatedRangeStart: s, relatedRangeEnd: e });
const store = {
  employees: [
    { id: "ana", name: "Ana", role: "Cabeleireira", status: "ativo", commissionRate: 50 },
    { id: "rob", name: "Roberto", role: "Cabeleireiro", status: "ativo", commissionRate: 50 },
    { id: "kai", name: "Kaio", role: "Gerente", status: "ativo", commissionRate: 50 },
    { id: "cat", name: "Cátia", role: "Esteticista", status: "ativo", commissionRate: 100 }
  ],
  appointments: [
    ap("a1", "ana", "2026-11-25", 100), ap("a2", "ana", "2026-11-28", 100), ap("a3", "ana", "2026-12-02", 100),
    ap("r1", "rob", "2026-11-28", 100), ap("r2", "rob", "2026-12-03", 100),
    ap("k1", "kai", "2026-10-20", 100), ap("k2", "kai", "2026-10-27", 200), ap("k3", "kai", "2026-11-10", 300), ap("k4", "kai", "2026-11-25", 100), ap("k5", "kai", "2026-12-01", 100),
    ap("c1", "cat", "2026-11-10", 290), ap("cfut", "cat", "2026-12-15", 1200),
    ap("old1", "ana", "2025-09-10", 500) // histórico importado de antes do controle (ignorado)
  ],
  services: [{ id: "s1", name: "Corte" }], clients: [{ id: "c1", name: "Maria" }],
  categories: [{ id: "cat", name: "Comissões" }], costCenters: [], users: [], commissionBonuses: [], productConsumptions: [],
  transactions: [
    pay("p1", "ana", "2026-11-28", 50, "2026-11-21", "2026-11-27"),
    pay("p2", "rob", "2026-11-28", 50, "2026-11-22", "2026-11-28"),
    pay("p3", "kai", "2026-10-24", 50, "2026-10-17", "2026-10-23"),
    pay("p4", "kai", "2026-11-28", 50, "2026-11-21", "2026-11-27")
  ]
};
const html = fs.readFileSync(path.join(root, "comissoes.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/comissoes.html", pretendToBeVisual: true });
const w = dom.window;
const RealDate = w.Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
w.Date = FakeDate;
w.DB = {
  ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
  findOne: (t, fn) => (store[t] || []).find(fn) || null, find: (t, fn) => (store[t] || []).filter(fn),
  getSettings: () => ({}), log: () => {}
};
w.CurrentUser = { get: () => ({ id: "u1", role: "Administrador" }) };
w.Charts = { palette: ["#1", "#2", "#3"], bar: () => {}, line: () => {}, ranking: () => {}, hbar: () => {}, rankingList: () => {} };
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
["utils.js", "consumo.js", "comissoes.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
const d = w.document;
const $ = id => d.getElementById(id);
const txt = el => {
  if (!el) return "";
  const c = el.cloneNode(true);
  c.querySelectorAll("td, th, button, div, span, li, b").forEach(n => n.insertAdjacentText("beforeend", " "));
  return c.textContent.replace(/ /g, " ").replace(/\s+/g, " ").trim();
};

(async function () {
  await wait(150);
  const relevant = errors.filter(e => !/Charts\.|is not a function/.test(e));
  ok(relevant.length === 0, "sem erros: " + errors.join(" | "));

  // ---- abre no último corte em aberto ----
  ok($("cm-date-start").value === "2026-11-28" && $("cm-date-end").value === "2026-12-03", "abre de 28/11 a 03/12: " + $("cm-date-start").value + " a " + $("cm-date-end").value);
  ok($("cm-btn-open-cut").classList.contains("is-active"), "botão do corte destacado");

  // ---- aviso de pendências antigas ----
  const g = $("cm-open-gaps");
  ok(g.style.display === "", "aviso de pendências visível");
  const gt = txt(g);
  ok(/Pendências fora deste período: R\$ 540,00/.test(gt), "total fora do período (Kaio 250 + Cátia 290): " + gt);
  ok(/Kaio : R\$ 250,00 em 2 itens, desde 27\/10\/2026 \(último pago até 27\/11\/2026\)/.test(gt), "Kaio: semanas sem pagamento: " + gt);
  ok(/Cátia : R\$ 290,00 em 1 item, desde 10\/11\/2026 \(nenhum pagamento registrado\)/.test(gt), "Cátia: nunca recebeu (item com data futura ignorado): " + gt);
  ok(!/Ana|Roberto/.test(gt), "quem está em dia não aparece no aviso");

  // ---- "Pago até" na tabela ----
  const tb = txt($("tbl-commission"));
  ok(/Ana Cabeleireira Pago até 27\/11\/2026/.test(tb) && /Roberto Cabeleireiro Pago até 28\/11\/2026/.test(tb), "linha mostra pago até: " + tb.slice(0, 200));
  ok(/Cátia Esteticista Nenhum pagamento registrado/.test(tb), "quem nunca recebeu");

  // ---- Ver desde (inclui as pendências) ----
  g.querySelector("[data-gap-from]").click();
  ok($("cm-date-start").value === "2026-10-27" && $("cm-date-end").value === "2026-12-03", "Ver desde: abre a partir da pendência mais antiga");
  ok(g.style.display === "none", "com as pendências no período, o aviso some");
  ok(!$("cm-btn-open-cut").classList.contains("is-active"), "botão do corte deixa de ficar destacado");

  // ---- Mês atual e volta ao corte ----
  $("cm-btn-month").click();
  ok($("cm-date-start").value === "2026-12-01" && $("cm-date-end").value === "2026-12-03", "Mês atual: 01/12 a 03/12");
  $("cm-btn-open-cut").click();
  ok($("cm-date-start").value === "2026-11-28", "Último corte em aberto volta a 28/11");

  // ---- depois de pagar a semana, o corte avança ----
  store.transactions.push(pay("p5", "ana", "2026-12-05", 100, "2026-11-28", "2026-12-04"));
  store.transactions.push(pay("p6", "rob", "2026-12-05", 50, "2026-11-29", "2026-12-04"));
  store.transactions.push(pay("p7", "kai", "2026-12-05", 50, "2026-11-28", "2026-12-04"));
  w.Utils.invalidateCommissionLedger();
  $("cm-btn-open-cut").click();
  ok($("cm-date-start").value === "2026-12-03", "tudo pago até 04/12: corte vai para hoje: " + $("cm-date-start").value);

  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
