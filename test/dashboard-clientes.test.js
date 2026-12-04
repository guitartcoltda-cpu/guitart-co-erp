/* Teste — Dashboard: ranking de clientes e KPIs de clientes.
   Uso: node test/dashboard-clientes.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
console.log("=== Dashboard: ranking de clientes ===");

const NOW = new Date(2026, 11, 4, 10, 0, 0).getTime();
const tx = (id, cli, date, amount, extra) => Object.assign({ id, type: "receita", status: "pago", clientId: cli, date, amount, categoryId: "cs", paymentMethod: "Pix" }, extra || {});
const ap = (id, cli, date, price, extra) => Object.assign({ id, clientId: cli, date, time: "10:00", price, status: "concluido", serviceId: "s1", employeeId: "e1" }, extra || {});
const store = {
  clients: [{ id: "ana", name: "Ana" }, { id: "bia", name: "Bia" }, { id: "cris", name: "Cris" }, { id: "dani", name: "Dani" }, { id: "eva", name: "Eva" }],
  categories: [{ id: "cs", name: "Serviços - Cabelo", type: "receita" }, { id: "cp", name: "Serviços - Pacotes de Tratamento", type: "receita" }, { id: "cv", name: "Venda de Produtos", type: "receita" }, { id: "cg", name: "Gorjetas", type: "receita" }],
  services: [{ id: "s1", name: "Corte" }], employees: [{ id: "e1", name: "Marina" }],
  appointments: [
    ap("a1", "ana", "2026-12-01", 300), ap("a2", "ana", "2026-12-02", 200),
    ap("b1", "bia", "2026-12-01", 150),
    ap("c1", "cris", "2026-12-02", 0, { paymentMethod: "Pacote" }), // sessão de pacote: sem lançamento
    ap("h1", "dani", "2026-08-10", 500, { _importBatch: "x" }),     // histórico importado
    ap("h2", "dani", "2026-12-03", 120),
    ap("p1", "eva", "2026-11-05", 400),
    ap("old", "bia", "2025-12-10", 999, { _importBatch: "x" }),
    ap("canc", "ana", "2026-12-03", 999, { status: "cancelado" })
  ],
  transactions: [
    tx("t1", "ana", "2026-12-01", 300, { appointmentId: "a1" }),
    tx("t2", "ana", "2026-12-02", 200, { appointmentId: "a2" }),
    tx("t3", "ana", "2026-12-02", 80, { categoryId: "cv", productId: "prod1" }),
    tx("tip", "ana", "2026-12-02", 20, { isTip: true, categoryId: "cg" }),
    tx("t4", "bia", "2026-12-01", 150, { appointmentId: "b1" }),
    tx("t5", "cris", "2026-11-20", 900, { categoryId: "cp" }), // pacote comprado no mês anterior
    tx("t6", "dani", "2026-12-03", 120, { appointmentId: "h2" }),
    tx("t7", "eva", "2026-11-05", 400, { appointmentId: "p1" }),
    tx("pend", "bia", "2026-12-02", 70, { status: "pendente" }),
    { id: "desp", type: "despesa", status: "pago", date: "2026-12-01", amount: 5000 }
  ]
};
const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/index.html", pretendToBeVisual: true });
const w = dom.window;
const RealDate = w.Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
w.Date = FakeDate;
w.DB = { ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null };
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
["utils.js", "dashboard-clientes.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
let csv = "";
w.Utils.downloadFile = (n, c) => { csv = c; };
const DC = w.DashClientes, d = w.document, $ = id => d.getElementById(id);
const txt = el => { if (!el) return ""; const c = el.cloneNode(true); c.querySelectorAll("td, th, div, span").forEach(n => n.insertAdjacentText("beforeend", " ")); return c.textContent.replace(/ /g, " ").replace(/\s+/g, " ").trim(); };

// ---- cálculo: dezembro ----
const dec = DC.compute({ start: "2026-12-01", end: "2026-12-04" });
const r = id => dec.cur.rows.find(x => x.clientId === id);
ok(dec.cur.rows.map(x => x.clientId).join() === "ana,bia,dani,cris", "ordem do ranking por gasto: " + dec.cur.rows.map(x => x.clientId + ":" + x.total).join());
ok(r("ana").total === 580 && r("ana").servico === 500 && r("ana").produto === 80 && r("ana").tips === 20, "Ana: serviços + produto, gorjeta fora: " + JSON.stringify(r("ana")));
ok(r("ana").visits === 2 && r("ana").ticket === 290 && r("ana").lastVisit === "2026-12-02", "Ana: 2 visitas, ticket 290 (cancelado não conta)");
ok(r("bia").total === 150, "Bia: receita pendente não entra: " + r("bia").total);
ok(r("cris") && r("cris").total === 0 && r("cris").visits === 1, "Cris: sessão de pacote conta visita, sem valor (pacote foi pago antes)");
ok(dec.cur.clients === 4 && dec.cur.total === 850, "4 clientes, total 850: " + dec.cur.clients + " / " + dec.cur.total);
ok(dec.cur.newClients === 1 && r("ana").isNew && !r("dani").isNew && !r("bia").isNew, "novos: só a Ana (Dani tem histórico, Bia tem histórico antigo): " + dec.cur.newClients);
ok(dec.cur.avgSpend === 212.5 && dec.cur.avgVisits === 1.3, "gasto médio 212,50 e frequência 1,3: " + dec.cur.avgSpend + " / " + dec.cur.avgVisits);
ok(dec.cur.top10Share === 100, "top10 = 100% com poucos clientes");
ok(dec.prev.total === 0 && dec.prev.clients === 0, "período anterior (27/11 a 30/11) sem movimento: " + dec.prev.total + " / " + dec.prev.clients);

const nov = DC.compute({ start: "2026-11-01", end: "2026-11-30" });
ok(nov.cur.total === 1300 && nov.cur.clients === 2, "novembro: Cris (pacote 900) + Eva (400): " + nov.cur.total);

// ---- histórico importado e pacote ----
const all = DC.compute({ start: "2025-01-01", end: "2026-12-04" });
const ra = id => all.cur.rows.find(x => x.clientId === id);
ok(ra("dani").total === 620 && ra("dani").historico === 500, "Dani: histórico importado (500) + sistema (120)");
ok(ra("bia").total === 1149 && ra("bia").historico === 999, "Bia: histórico antigo entra no 'Tudo'");
ok(ra("cris").total === 900 && ra("cris").pacote === 900, "Cris: pacote comprado conta como Pacote");
ok(all.cur.historico === 1499, "total de histórico importado: " + all.cur.historico);

// ---- tela ----
DC.wire(() => ({ start: "2026-12-01", end: "2026-12-04" }));
DC.render({ start: "2026-12-01", end: "2026-12-04" });
const k = txt($("cli-kpi-grid"));
ok(/Clientes Ativos 4/.test(k) && /1 novo\(s\) · 3 recorrente\(s\)/.test(k), "KPI clientes ativos: " + k.slice(0, 200));
// Clientes Atendidos: Ana (2 atend.), Bia, Cris (pacote), Dani = 4 clientes, 5 atendimentos concluídos (cancelado fora)
ok(/Clientes Atendidos 4/.test(k) && /5 atendimento\(s\) concluído\(s\) · 5 cliente\(s\) já atendidos no salão/.test(k), "KPI clientes que realizaram atendimento: " + k.slice(0, 200));
ok(dec.cur.servedClients === 4 && dec.cur.apptCount === 5 && dec.cur.everServed === 5, "servedClients/apptCount/everServed: " + [dec.cur.servedClients, dec.cur.apptCount, dec.cur.everServed]);
ok(/Gasto Médio por Cliente R\$ 212,50/.test(k) && /Frequência Média 1,3 visita\(s\)/.test(k) && /Concentração Top 10 100,0%/.test(k) && /Maior Cliente R\$ 580,00 Ana · 2 visita\(s\)/.test(k), "demais KPIs: " + k);
const rows = [...$("tbl-top-clients").tBodies[0].rows];
ok(rows.length === 4 && /Ana/.test(txt(rows[0])) && rows[0].querySelector(".fa-medal"), "tabela: Ana em 1º com medalha");
ok(/R\$ 580,00 68,2%/.test(txt(rows[0])), "total e % do total: " + txt(rows[0]));
ok(/Novo/.test(txt(rows[0])), "selo Novo");
ok(/R\$ 500,00 R\$ 80,00 02\/12\/2026/.test(txt(rows[0])), "serviços, produtos e última visita: " + txt(rows[0]));
ok(/04\/12\/2026 · 4 cliente\(s\) · total R\$ 850,00/.test($("cli-rank-sub").textContent.replace(/ /g, " ")), "subtítulo: " + $("cli-rank-sub").textContent);
// extrato do cliente
rows[0].click();
const modal = d.querySelector(".modal-box") || d.body;
const mt = txt(modal);
ok(/Ana — 01\/12\/2026 a 04\/12\/2026/.test(mt) && /Gorjetas \(fora do total\) R\$ 20,00/.test(mt), "extrato abre com resumo: " + mt.slice(0, 160));
ok(/02\/12\/2026 .*Produto · Pix R\$ 80,00/.test(mt) && /Corte|Serviço/.test(mt), "extrato lista lançamentos com tipo e forma: " + mt);
d.querySelectorAll("[data-close-modal]").forEach(b => b.click());
// CSV
$("cli-rank-export").click();
ok(/"Posição";"Cliente";"Total gasto"/.test(csv) && /"1";"Ana";"580";"68,24";"2"/.test(csv), "CSV: " + csv.split("\n")[1]);
// período sem movimento
DC.render({ start: "2027-01-01", end: "2027-01-31" });
ok(/Nenhum cliente com movimento/.test(txt($("tbl-top-clients"))), "período vazio: mensagem");

ok(errors.length === 0, "sem erros: " + errors.join(" | "));
console.log("\n" + passed + " passaram, " + failed + " falharam");
process.exit(failed ? 1 : 0);
