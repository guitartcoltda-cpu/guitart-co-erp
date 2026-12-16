/* ============================================================
   Teste — taxas de maquininha no comissionamento e Caixa do Salão
   (16/12/2026). Pedido do João (resumido): o Francisco passa a 60% de
   comissão nos atendimentos a partir de 12/12 e paga 60% das taxas das
   maquininhas (InfinitePay ter–qui, PagBank sex–sáb; taxas por bandeira pela
   média); o salão paga 40%. Comissionamento e Extrato precisam detalhar os
   descontos e os pagamentos (dia e valor); e uma tela de Caixa do Salão.
   Uso: node test/taxas-maquininha-comissao.test.js
   ============================================================ */
"use strict";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const ROOT = path.join(__dirname, "..");

const HTML = '<!doctype html><html><body>' +
  '<input type="date" id="cm-date-start"><input type="date" id="cm-date-end">' +
  '<button id="btn-com-pdf"></button><button id="btn-com-send-admins"></button><button id="btn-new-bonus"></button>' +
  '<div id="com-summary"></div><div id="com-chart-sub"></div><div id="com-ranking-sub"></div>' +
  '<div id="chart-commission"></div><div id="chart-commission-ranking"></div>' +
  '<div id="com-bulk-bar"><div id="com-bulk-count"></div><button id="btn-com-bulk-pay"></button></div>' +
  '<table id="tbl-commission"></table><div id="toast-stack"></div><div id="modal-root"></div></body></html>';
const dom = new JSDOM(HTML, { url: "http://localhost/comissoes.html", runScripts: "dangerously" });
const window = dom.window, document = window.document;
function load(rel) { const el = document.createElement("script"); el.textContent = fs.readFileSync(path.join(ROOT, rel), "utf8"); document.body.appendChild(el); }
load("assets/js/utils.js");
const Utils = window.Utils;

const INF = { id: "inf", name: "InfinitePay", active: true, feeDebitPercent: 1.975, feeCreditPercent: 4.03, feePixPercent: 0, installmentFeesCredit: { "2": 5.93, "3": 6.66 }, otherTaxesPercent: 0 };
const PAG = { id: "pag", name: "PagBank", active: true, feeDebitPercent: 2.39, feeCreditPercent: 4.46, feePixPercent: 0.99, installmentFeesCredit: { "2": 3.46, "3": 3.46 }, otherTaxesPercent: 0 };
const settings = { cardMachineSchedule: { from: "2026-12-12", days: { "2": "inf", "3": "inf", "4": "inf", "5": "pag", "6": "pag" } } };
const tables = {
  employees: [
    { id: "fra", name: "Francisco", role: "Cabeleireiro", status: "ativo", commissionRate: 60, machineFeeShare: { percent: 60, from: "2026-12-12" } },
    { id: "ana", name: "Ana", role: "Manicure", status: "ativo", commissionRate: 50 }
  ],
  cardMachines: [INF, PAG],
  appointments: [
    // 11/12 (sex): antes da regra — sem desconto de taxa, 55% congelado
    { id: "f11", date: "2026-12-11", time: "10:00", employeeId: "fra", serviceId: "s", clientId: "c", price: 100, status: "concluido", commissionPercent: 55 },
    // 12/12 (sáb, PagBank): crédito 1x
    { id: "f12", date: "2026-12-12", time: "10:00", employeeId: "fra", serviceId: "s", clientId: "c", price: 200, status: "concluido", commissionPercent: 60 },
    // 15/12 (ter, InfinitePay): débito; e um Pix (InfinitePay = sem taxa)
    { id: "f15", date: "2026-12-15", time: "10:00", employeeId: "fra", serviceId: "s", clientId: "c", price: 100, status: "concluido", commissionPercent: 60 },
    { id: "f15b", date: "2026-12-15", time: "11:00", employeeId: "fra", serviceId: "s", clientId: "c", price: 50, status: "concluido", commissionPercent: 60 },
    // 18/12 (sex, PagBank): Pix 0,99% + crédito 3x com maquininha informada (InfinitePay)
    { id: "f18", date: "2026-12-18", time: "10:00", employeeId: "fra", serviceId: "s", clientId: "c", price: 300, status: "concluido", commissionPercent: 60 },
    { id: "f18b", date: "2026-12-18", time: "11:00", employeeId: "fra", serviceId: "s", clientId: "c", price: 100, status: "concluido", commissionPercent: 60 },
    // Ana não divide taxa
    { id: "a12", date: "2026-12-12", time: "12:00", employeeId: "ana", serviceId: "s", clientId: "c", price: 100, status: "concluido", commissionPercent: 50 }
  ],
  services: [{ id: "s", name: "Corte" }], clients: [{ id: "c", name: "Maria" }],
  categories: [{ id: "catc", name: "Comissões" }, { id: "cats", name: "Serviços - Cabelo" }, { id: "catp", name: "Venda de Produtos" }, { id: "catg", name: "Gorjetas" }, { id: "catx", name: "Aluguel" }],
  costCenters: [], commissionBonuses: [], productConsumptions: [],
  transactions: [
    { id: "t11", type: "receita", status: "pago", date: "2026-12-11", amount: 100, paymentMethod: "Cartão de Crédito", installments: 1, appointmentId: "f11", categoryId: "cats" },
    { id: "t12", type: "receita", status: "pago", date: "2026-12-12", amount: 200, paymentMethod: "Cartão de Crédito", installments: 1, appointmentId: "f12", categoryId: "cats" },
    { id: "t15", type: "receita", status: "pago", date: "2026-12-15", amount: 100, paymentMethod: "Cartão de Débito", appointmentId: "f15", categoryId: "cats" },
    { id: "t15b", type: "receita", status: "pago", date: "2026-12-15", amount: 50, paymentMethod: "Pix", appointmentId: "f15b", categoryId: "cats" },
    { id: "t18", type: "receita", status: "pago", date: "2026-12-18", amount: 300, paymentMethod: "Pix", appointmentId: "f18", categoryId: "cats" },
    { id: "t18b", type: "receita", status: "pago", date: "2026-12-18", amount: 100, paymentMethod: "Cartão de Crédito", installments: 3, cardMachineId: "inf", appointmentId: "f18b", categoryId: "cats" },
    // gorjeta e produto no mesmo atendimento: não entram no desconto
    { id: "tip", type: "receita", status: "pago", date: "2026-12-12", amount: 20, paymentMethod: "Cartão de Débito", appointmentId: "f12", isTip: true, employeeId: "fra", categoryId: "catg" },
    { id: "prd", type: "receita", status: "pago", date: "2026-12-12", amount: 80, paymentMethod: "Cartão de Crédito", installments: 1, appointmentId: "f12", productId: "p1", categoryId: "catp" },
    { id: "ta12", type: "receita", status: "pago", date: "2026-12-12", amount: 100, paymentMethod: "Cartão de Débito", appointmentId: "a12", categoryId: "cats" },
    // cliente pagou a taxa: zero
    // despesas
    { id: "alug", type: "despesa", status: "pago", date: "2026-12-14", amount: 500, categoryId: "catx" },
    { id: "pend", type: "despesa", status: "pendente", date: "2026-12-17", amount: 70, categoryId: "catx" },
    // pagamento do fechamento anterior (11/12) ao Francisco
    { id: "pay1", type: "despesa", status: "pago", categoryId: "catc", employeeId: "fra", amount: 55, date: "2026-12-12", paymentMethod: "Pix", relatedRangeStart: "2026-12-05", relatedRangeEnd: "2026-12-11", commissionItems: [{ key: "am:f11", amount: 55 }], createdAt: "2026-12-12T17:00:00Z" }
  ]
};
let seq = 1;
window.DB = {
  all: t => (tables[t] || []).slice(), get: (t, id) => (tables[t] || []).find(r => r.id === id) || null,
  findOne: (t, p) => (tables[t] || []).find(p) || null,
  insert: (t, o) => { const r = Object.assign({ id: "n" + (seq++) }, o); (tables[t] || (tables[t] = [])).push(r); return r; },
  update: (t, id, p) => Object.assign((tables[t] || []).find(r => r.id === id) || {}, p),
  remove: () => {}, removeWhere: () => {}, batch: fn => fn(), log: () => {}, ready: Promise.resolve(),
  getPaymentMethods: () => [{ name: "Pix" }, { name: "Cartão de Crédito" }, { name: "Cartão de Débito" }],
  getSettings: () => settings, mergeSettingsField: (f, fn) => { settings[f] = fn(settings[f]); }
};
window.Charts = { palette: ["#1", "#2", "#3", "#4", "#5", "#6", "#7", "#8"], bar() {}, line() {}, rankingList() {} };
window.Toast = { show() {} };
load("assets/js/consumo.js");
load("assets/js/comissoes.js");

let pass = 0, fail = 0;
function ok(c, m, det) { if (c) pass++; else { fail++; console.log("  FALHOU: " + m + (det !== undefined ? " — " + JSON.stringify(det) : "")); } }
function eq(a, b, m) { ok(a === b, m + " (esperado " + JSON.stringify(b) + ", veio " + JSON.stringify(a) + ")"); }

(async function () {
  console.log("=== Taxas de maquininha na comissão + Caixa do Salão ===");

  // ---- maquininha e taxa por venda ----
  const tx = id => tables.transactions.find(t => t.id === id);
  eq(Utils.machineForTxn(tx("t11")), null, "antes de 12/12 não há maquininha por dia da semana");
  eq(Utils.machineForTxn(tx("t12")).id, "pag", "sábado → PagBank");
  eq(Utils.machineForTxn(tx("t15")).id, "inf", "terça → InfinitePay");
  eq(Utils.machineForTxn(tx("t18b")).id, "inf", "maquininha informada no lançamento vale mais que o dia");
  eq(Utils.machineFeeOf(tx("t12")).fee, 8.92, "crédito 1x PagBank: 4,46% de 200 = 8,92");
  eq(Utils.machineFeeOf(tx("t15")).fee, 1.98, "débito InfinitePay (média 1,975%) de 100 = 1,98");
  eq(Utils.machineFeeOf(tx("t15b")).fee, 0, "Pix na terça (InfinitePay) sem taxa");
  eq(Utils.machineFeeOf(tx("t18")).fee, 2.97, "Pix na sexta (PagBank) 0,99% de 300 = 2,97");
  eq(Utils.machineFeeOf(tx("t18b")).fee, 6.66, "crédito 3x InfinitePay 6,66% de 100");
  eq(Utils.machineFeeOf(Object.assign({}, tx("t12"), { feePaidBy: "cliente" })).fee, 0, "cliente pagou a taxa: zero para o salão");

  // ---- itens do desconto ----
  const items = Utils.machineFeeShareItems();
  eq(items.length, 4, "4 pagamentos do Francisco com taxa a partir de 12/12 (sem Pix da terça, gorjeta, produto, Ana, nem 11/12)");
  const sh = id => (items.find(f => f.txn.id === id) || {}).amount;
  eq(sh("t12"), 5.35, "60% de 8,92 = 5,35");
  eq(sh("t15"), 1.19, "60% de 1,98 = 1,19");
  eq(sh("t18"), 1.78, "60% de 2,97 = 1,78");
  eq(sh("t18b"), 4, "60% de 6,66 = 4,00");
  const fr = Utils.machineFeeShareForRange("fra", { start: "2026-12-12", end: "2026-12-18" });
  eq(fr.total, 12.32, "desconto total da semana");
  const L = Utils.commissionLedger();
  ok(L.byKey["tax:t12"] && L.byKey["tax:t12"].amount === -5.35 && L.byKey["tax:t12"].date === "2026-12-12", "desconto entra no livro-razão como item negativo");
  ok(!L.byKey["tax:t11"], "nada de taxa no fechamento já pago (11/12)");

  // ---- Comissionamento ----
  const rows = window.ComissoesCalc.rowsForRange("2026-12-12", "2026-12-18");
  const f = rows.find(r => r.employee.id === "fra");
  // comissão 60% de 200+100+50+300+100 = 450; + gorjeta 20; − taxas 12,32
  eq(f.baseComissao, 450, "comissão 60% sobre 750");
  eq(f.machineFeeTotal, 12.32, "linha com o desconto de taxas");
  eq(f.devido, 457.68, "devido = 450 + 20 gorjeta − 12,32 taxas");
  eq(f.saldo, 457.68, "tudo em aberto (fechamento a pagar)");
  const a = rows.find(r => r.employee.id === "ana");
  eq(a.machineFeeTotal, 0, "quem não divide taxa não tem desconto");

  // ---- tela: tabela e detalhes ----
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await new Promise(r => setTimeout(r, 30));
  document.getElementById("cm-date-start").value = "2026-12-05"; document.getElementById("cm-date-end").value = "2026-12-18";
  document.getElementById("cm-date-end").dispatchEvent(new window.Event("change", { bubbles: true }));
  await new Promise(r => setTimeout(r, 20));
  const tr = Array.from(document.querySelectorAll("#tbl-commission tbody tr")).find(r => /Francisco/.test(r.textContent));
  ok(tr && /taxas de maquininha/.test(tr.textContent), "tabela avisa o desconto de taxas na coluna de descontos", tr && tr.textContent);
  tr.querySelector("[data-details]").click();
  await new Promise(r => setTimeout(r, 20));
  const modal = document.body.textContent;
  ok(/Desconto de Taxas de Maquininha \(60% do profissional\)/.test(modal), "detalhes mostram a seção de taxas");
  ok(/PagBank/.test(modal) && /InfinitePay/.test(modal) && /Cartão de Crédito 3x/.test(modal), "cada pagamento com maquininha e parcelas");
  ok(/\(−\) Taxas de maquininha \(60% por conta do profissional\)/.test(modal), "resumo do cálculo traz a linha das taxas");
  ok(/Fechamentos já pagos/.test(modal) && /12\/12\/2026/.test(modal) && /05\/12\/2026 a 11\/12\/2026/.test(modal) && modal.indexOf(Utils.fmtMoney(55)) !== -1, "detalhes mostram o fechamento pago: dia, referência e valor");

  // ---- Caixa do Salão ----
  load("assets/js/caixa-salao.js");
  const cx = window.CaixaSalao.compute({ start: "2026-12-12", end: "2026-12-18" });
  // receitas: 200+100+50+300+100 + gorjeta 20 + produto 80 + Ana 100 = 950
  eq(cx.res.receita, 950, "receita do período");
  // taxas: 8,92 + 1,98 + 0 + 2,97 + 6,66 + gorjeta débito PagBank 2,39%*20=0,48 + produto 4,46%*80=3,57 + Ana débito PagBank 2,39 = 27,36 (+0? Ana é sábado)
  eq(cx.res.taxas, 26.97, "taxas totais do período");
  eq(cx.res.taxasProf, 12.32, "parte do Francisco nas taxas");
  eq(cx.res.taxasSalao, 14.65, "parte do salão nas taxas");
  ok(cx.res.comissoes > 500, "comissões devidas entram (Francisco + Ana)", cx.res.comissoes);
  eq(cx.res.despesas, 570, "despesas do salão (aluguel pago + pendente), sem comissões");
  eq(cx.res.lucro, Math.round((cx.res.receita - cx.res.taxas - cx.res.comissoes - 570) * 100) / 100, "lucro = receita − taxas − comissões − despesas");
  eq(cx.cash.saidas, 555, "fluxo: saídas pagas incluem a comissão paga (500 + 55)");
  eq(cx.pend.noPeriodo, 70, "a pagar no período");

  console.log("\n" + pass + " passaram, " + fail + " falharam");
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
