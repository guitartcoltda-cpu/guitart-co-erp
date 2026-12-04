/* Teste — Dashboard: comparativo do período com o mesmo período do mês anterior.
   Uso: node test/dashboard-mes-anterior.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Dashboard: comparativo com o mês anterior ===");

const NOW = new Date(2026, 11, 3, 10, 0, 0).getTime();
const tx = (id, type, date, amount, extra) => Object.assign({ id, type, status: "pago", date, amount, paymentMethod: "Pix" }, extra || {});
const ap = (id, cli, date, price, extra) => Object.assign({ id, clientId: cli, date, time: "10:00", price, status: "concluido", serviceId: "s1", employeeId: "e1" }, extra || {});
const store = {
  clients: [{ id: "c1", name: "Ana" }, { id: "c2", name: "Bia" }, { id: "c3", name: "Cris" }],
  categories: [], services: [{ id: "s1", name: "Corte" }], employees: [{ id: "e1", name: "Marina" }], products: [],
  appointments: [
    ap("d1", "c1", "2026-12-01", 200), ap("d2", "c2", "2026-12-02", 100), ap("d3", "c3", "2026-12-03", 300),
    ap("n1", "c1", "2026-11-02", 100), ap("n2", "c2", "2026-11-03", 100),
    ap("nfora", "c3", "2026-11-04", 999) // fora de 01–03/11
  ],
  transactions: [
    tx("r1", "receita", "2026-12-01", 200, { clientId: "c1", appointmentId: "d1" }),
    tx("r2", "receita", "2026-12-02", 100, { clientId: "c2", appointmentId: "d2" }),
    tx("r3", "receita", "2026-12-03", 300, { clientId: "c3", appointmentId: "d3" }),
    tx("x1", "despesa", "2026-12-02", 150),
    tx("r4", "receita", "2026-11-02", 100, { clientId: "c1", appointmentId: "n1" }),
    tx("r5", "receita", "2026-11-03", 100, { clientId: "c2", appointmentId: "n2" }),
    tx("x2", "despesa", "2026-11-03", 300),
    tx("r6", "receita", "2026-11-04", 999, { clientId: "c3", appointmentId: "nfora" })
  ]
};
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/index.html", pretendToBeVisual: true });
const w = dom.window;
const RealDate = w.Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
w.Date = FakeDate;
w.DB = { ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null };
let range = { start: "2026-12-01", end: "2026-12-03" };
w.PeriodFilter = { mount: (el, opts) => { w.__pfOpts = opts; return { getRange: () => range }; } };
w.Charts = { palette: ["#1", "#2", "#3", "#4", "#5", "#6", "#7", "#8"], line: () => {}, bar: () => {}, rankingList: () => {} };
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
w.console.error = (...a) => errors.push(a.map(String).join(" "));
["utils.js", "dashboard-clientes.js", "dashboard.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
const d = w.document, $ = id => d.getElementById(id);
const txt = el => { if (!el) return ""; const c = el.cloneNode(true); c.querySelectorAll("td, th, div").forEach(n => n.insertAdjacentText("beforeend", " ")); return c.textContent.replace(/ /g, " ").replace(/\s+/g, " ").trim(); };
const row = label => [...$("dash-month-compare").querySelectorAll("tbody tr")].find(r => r.textContent.indexOf(label) !== -1);

(async function () {
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  await wait(120);
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));
  const card = $("dash-month-compare");
  ok(/Comparativo com o Mês Anterior/.test(txt(card)), "card aparece");
  ok(/01\/12\/2026 a 03\/12\/2026 x 01\/11\/2026 a 03\/11\/2026/.test(txt(card)), "compara com o mesmo período do mês anterior: " + txt(card).slice(0, 160));
  ok(/Receita R\$ 600,00 R\$ 200,00 \+R\$ 400,00 \+200,0%/.test(txt(row("Receita"))), "receita: " + txt(row("Receita")));
  ok(row("Receita").cells[4].classList.contains("text-success"), "receita subiu: verde");
  ok(/Despesas R\$ 150,00 R\$ 300,00 −R\$ 150,00 −50,0%/.test(txt(row("Despesas"))) && row("Despesas").cells[4].classList.contains("text-success"), "despesa caiu: verde (invertido): " + txt(row("Despesas")));
  ok(/Saldo R\$ 450,00 -?R\$ 100,00/.test(txt(row("Saldo"))) || /Saldo R\$ 450,00 -R\$ 100,00/.test(txt(row("Saldo"))), "saldo: " + txt(row("Saldo")));
  ok(/Atendimentos concluídos 3 2 \+1 \+50,0%/.test(txt(row("Atendimentos"))), "atendimentos: " + txt(row("Atendimentos")));
  ok(/Ticket médio R\$ 200,00 R\$ 100,00/.test(txt(row("Ticket"))), "ticket médio: " + txt(row("Ticket")));
  ok(/Clientes atendidos 3 2/.test(txt(row("Clientes atendidos"))), "clientes atendidos: " + txt(row("Clientes atendidos")));
  ok(/Clientes novos 0 2 −2 −100,0%/.test(txt(row("Clientes novos"))) && row("Clientes novos").cells[4].classList.contains("text-danger"), "clientes novos: Ana e Bia novas em nov; em dez ninguém (Cris já veio em 04/11): " + txt(row("Clientes novos")));
  ok(/Gasto médio por cliente R\$ 200,00 R\$ 100,00/.test(txt(row("Gasto médio"))), "gasto médio: " + txt(row("Gasto médio")));

  // fim de mês ajustado: março inteiro x fevereiro inteiro
  range = { start: "2026-03-01", end: "2026-03-31" };
  w.__pfOpts.onChange(range);
  ok(/01\/03\/2026 a 31\/03\/2026 x 01\/02\/2026 a 28\/02\/2026/.test(txt($("dash-month-compare"))), "fim de mês ajustado: " + txt($("dash-month-compare")).slice(0, 140));
  ok(/Receita R\$ 0,00 R\$ 0,00 0,00 0,0%|Receita R\$ 0,00 R\$ 0,00/.test(txt(row("Receita"))), "sem movimento: zeros: " + txt(row("Receita")));
  ok(errors.length === 0, "sem erros no fim: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
