/* Teste — Extrato do Profissional: pagamentos realizados, itens quitados e
   situação (pago x em aberto) de cada linha. Uso: node test/extrato-pagamentos.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Extrato: pagamentos e situação dos itens ===");

const NOW = new Date(2026, 10, 10, 12, 0, 0).getTime(); // 10/11/2026
const store = {
  employees: [
    { id: "r1", name: "Ronaldo Teste", role: "Cabeleireiro(a)", status: "ativo", commissionRate: 50 },
    { id: "t1", name: "Thay Teste", role: "Cabeleireiro(a)", status: "ativo", commissionRate: 50 }
  ],
  clients: [{ id: "c1", name: "Ana" }, { id: "c2", name: "Bia" }],
  services: [{ id: "s1", name: "Corte" }, { id: "s2", name: "Mechas" }],
  categories: [{ id: "cat-com", name: "Comissões" }],
  users: [], products: [{ id: "p1", name: "Máscara X" }],
  appointments: [
    { id: "a1", date: "2026-10-12", time: "10:00", employeeId: "r1", serviceId: "s1", clientId: "c1", price: 100, status: "concluido" },
    { id: "a2", date: "2026-10-20", time: "11:00", employeeId: "r1", serviceId: "s1", clientId: "c2", price: 200, status: "concluido" },
    { id: "a3", date: "2026-10-27", time: "15:00", employeeId: "r1", serviceId: "s1", clientId: "c1", price: 300, status: "concluido" },
    { id: "a4", date: "2026-11-03", time: "09:00", employeeId: "r1", serviceId: "s1", clientId: "c2", price: 100, status: "concluido" },
    // r1 como assistente da Thay: 10% de 750 = 75 (metade sai da Thay)
    { id: "a5", date: "2026-10-28", time: "13:00", employeeId: "t1", assistantId: "r1", assistantCommissionPercent: 10, serviceId: "s2", clientId: "c2", price: 750, status: "concluido" }
  ],
  commissionBonuses: [{ id: "b1", employeeId: "r1", date: "2026-11-04", kind: "fixo", description: "Bônus campanha", amount: 20 }],
  productConsumptions: [{ id: "k1", employeeId: "r1", productId: "p1", appointmentId: "a4", quantity: 10, unit: "ml", totalCost: 8, employeeShare: 4, employeeSharePercent: 50, date: "2026-11-03" }],
  transactions: [
    { id: "tip1", isTip: true, employeeId: "r1", clientId: "c1", date: "2026-10-27", amount: 10, type: "receita" },
    // pagamento grande (3 semanas) — inclui a1, a2, a3, a5(assistente) e a gorjeta
    { id: "pay1", type: "despesa", categoryId: "cat-com", employeeId: "r1", date: "2026-10-31", amount: 385, paymentMethod: "Pix", relatedRangeStart: "2026-10-10", relatedRangeEnd: "2026-10-30", createdAt: "2026-10-31T19:00:00Z" },
    // relançamento da última semana com data anterior: vira "pago a mais"
    { id: "pay2", type: "despesa", categoryId: "cat-com", employeeId: "r1", date: "2026-10-30", amount: 150, paymentMethod: "Pix", relatedRangeStart: "2026-10-24", relatedRangeEnd: "2026-10-30", createdAt: "2026-11-09T20:00:00Z" }
  ]
};
const html = fs.readFileSync(path.join(root, "extrato-comissao.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/extrato-comissao.html", pretendToBeVisual: true });
const w = dom.window;
const RealDate = w.Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
w.Date = FakeDate;
w.DB = {
  ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
  findOne: (t, fn) => (store[t] || []).find(fn) || null, find: (t, fn) => (store[t] || []).filter(fn)
};
let role = "Administrador";
w.CurrentUser = { get: () => ({ id: "u1", role }) };
w.Charts = { palette: ["#1", "#2", "#3"], bar: () => {}, line: () => {} };
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
["utils.js", "consumo.js", "extrato-comissao.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
const d = w.document;
const $ = id => d.getElementById(id);
function setRange(s, e) {
  $("ec-date-start").value = s; $("ec-date-end").value = e;
  $("ec-date-end").dispatchEvent(new w.Event("change"));
}
// texto visível: separa células por espaço e troca o espaço não separável do R$
const txt = el => {
  if (!el) return "";
  const c = el.cloneNode(true);
  c.querySelectorAll("td, th, button, div, span").forEach(n => n.insertAdjacentText("beforeend", " "));
  return c.textContent.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
};

(async function () {
  await wait(120);
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));
  ok($("ec-employee").value === "r1", "profissional selecionado: " + $("ec-employee").value);
  setRange("2026-10-01", "2026-11-10");

  // ---- Pagamentos Realizados ----
  const pay = $("ec-payments");
  ok(/Pagamentos Realizados/.test(txt(pay)), "card de pagamentos aparece");
  const payRows = el => [...el.querySelector("table").tBodies[0].rows].filter(r => !r.classList.contains("ec-pay-detail"));
  const rows = payRows(pay);
  ok(rows.length === 2, "2 pagamentos listados: " + rows.length);
  ok(/31\/10\/2026/.test(txt(rows[0])) && /10\/10\/2026 a 30\/10\/2026/.test(txt(rows[0])) && /Pix/.test(txt(rows[0])) && /385,00/.test(txt(rows[0])), "pagamento mais recente primeiro, com data, referência, forma e valor: " + txt(rows[0]));
  ok(/Total pago \(2 pagamentos\)/.test(txt(pay)) && /535,00/.test(txt(pay.querySelector("tfoot"))), "total pago: " + txt(pay.querySelector("tfoot")));
  // pay2 (data 30/10) quitou a semana 24-30 (a3 150 + a5 75 + gorjeta 10 = 235?) — veja o livro-razão
  const L = w.Utils.commissionLedger();
  const p2items = (L.paymentItems.pay2 || []).map(x => x.key).sort().join();
  const p1items = (L.paymentItems.pay1 || []).map(x => x.key).sort().join();
  ok(p2items === "am:a3,as:a5,tip:tip1", "pay2 (lançado com data anterior) quitou a semana 24-30: " + p2items);
  ok(p1items === "am:a1,am:a2", "pay1 quitou o restante: " + p1items);
  ok(/acima dos itens/.test(txt(rows[0])), "admin vê o aviso de pago a mais no pagamento de 31/10: " + txt(rows[0]));
  // ver itens
  const btn = rows[1].querySelector("[data-pay-toggle]");
  const det = pay.querySelector('[data-pay-detail="pay2"]');
  ok(det.style.display === "none", "itens começam ocultos");
  btn.click();
  ok(det.style.display === "" && btn.textContent === "Ocultar itens", "Ver itens abre a lista");
  const dt = txt(det);
  ok(/27\/10\/2026 · 15:00 Atendimento Ana — Corte R\$ 300,00 R\$ 150,00/.test(dt), "item com data, tipo, cliente — serviço, valor do atendimento e comissão: " + dt);
  ok(/Como assistente Bia — Mechas \(com Thay Teste\) R\$ 750,00 R\$ 75,00/.test(dt), "item de assistente com valor do atendimento: " + dt);
  ok(/Gorjeta Ana - R\$ 10,00/.test(dt), "gorjeta (sem valor de atendimento)");

  // ---- Situação em cada tabela ----
  const main = $("tbl-ec");
  ok(/Situação/.test(txt(main.querySelector("thead"))), "coluna Situação nos atendimentos");
  const mrows = [...main.querySelectorAll("tbody tr")];
  ok(mrows.length === 4, "4 atendimentos");
  ok(/Pago em 31\/10\/2026/.test(txt(mrows[0])) && /Pago em 30\/10\/2026/.test(txt(mrows[2])), "pagos mostram a data do pagamento: " + txt(mrows[0]) + " / " + txt(mrows[2]));
  ok(/Em aberto/.test(txt(mrows[3])), "atendimento de 03/11 em aberto");
  ok(/4 atendimentos · 3 pagos · 1 em aberto/.test(txt(main.querySelector("tfoot"))), "rodapé conta pagos e em aberto: " + txt(main.querySelector("tfoot")));
  const badge = mrows[0].querySelector(".badge-success");
  ok(badge && /Pagamento de R\$ 385,00 em 31\/10\/2026 \(ref\. 10\/10\/2026 a 30\/10\/2026\)/.test(badge.getAttribute("title").replace(/\u00a0/g, " ")), "dica do selo mostra o pagamento: " + (badge && badge.getAttribute("title")));
  const asst = $("ec-assistant");
  ok(/Valor do Atendimento/.test(txt(asst.querySelector("thead"))) && /R\$ 750,00/.test(txt(asst.querySelector("tbody"))), "assistente: coluna valor do atendimento");
  ok(/Pago em 30\/10\/2026/.test(txt(asst.querySelector("tbody"))), "assistente: situação paga");
  ok(/Subtotal como assistente \(1 atendimento\) R\$ 750,00 R\$ 75,00/.test(txt(asst.querySelector("tfoot"))), "assistente: rodapé com valor e comissão: " + txt(asst.querySelector("tfoot")));
  ok(/Em aberto/.test(txt($("ec-consumo").querySelector("tbody"))), "consumo de 03/11 em aberto");
  ok(/Em aberto/.test(txt($("ec-bonus").querySelector("tbody"))), "esporádico em aberto");
  ok(/Pago em 30\/10\/2026/.test(txt($("ec-tips").querySelector("tbody"))), "gorjeta paga");

  // ---- Consolidado x analítico ----
  const cons = txt($("ec-consolidated"));
  ok(/Resumo do Período ?01\/10\/2026 a 10\/11\/2026 · 5 item\(ns\) pago\(s\) · 3 em aberto/.test(cons), "consolidado: período e contagem de itens: " + cons.slice(0, 120));
  ok(/Comissão dos atendimentos \(4\) R\$ 350,00/.test(cons) && /Comissão como assistente \(1\) R\$ 75,00/.test(cons) && /Gorjetas \(1\) ?repassadas 100% R\$ 10,00/.test(cons), "consolidado: comissão, assistente, gorjeta: " + cons);
  ok(/Comissionamento esporádico \(1\) R\$ 20,00/.test(cons) && /Desconto por consumo de insumos \(1\) - R\$ 4,00/.test(cons), "consolidado: esporádico e consumo");
  ok(/Comissão do período R\$ 451,00 \(−\) Já recebido - R\$ 385,00 Saldo em aberto R\$ 66,00/.test(cons), "consolidado: a conta fecha (451 − 385 = 66): " + cons);
  ok(/R\$ 235,00 pagos acima do devido/.test(cons), "admin vê aviso de pago a mais no consolidado");
  ok($("ec-analytic").style.display === "none", "analítico começa fechado");
  ok(/Ver analítico/.test($("ec-btn-analytic").textContent), "botão Ver analítico");
  $("ec-btn-analytic").click();
  ok($("ec-analytic").style.display === "" && /Ocultar analítico/.test($("ec-btn-analytic").textContent), "botão abre o analítico");
  ok(w.localStorage.getItem("salaoErpEcAnalitico") === "1", "escolha lembrada");
  setRange("2026-10-01", "2026-11-10");
  ok($("ec-analytic").style.display === "", "continua aberto ao trocar o período");
  $("ec-btn-analytic").click();
  ok($("ec-analytic").style.display === "none", "botão fecha de novo");

  // ---- Último pagamento ----
  ok(/Último Pagamento 31\/10\/2026 R\$ 385,00 · ref\. 10\/10\/2026 a 30\/10\/2026/.test(txt($("ec-payout"))), "último pagamento no card de repasse: " + txt($("ec-payout")));

  // ---- Profissional não vê o aviso de pago a mais ----
  role = "Cabeleireiro(a)";
  setRange("2026-10-01", "2026-11-10");
  ok(!/acima dos itens/.test(txt($("ec-payments"))), "não-admin não vê o aviso de pago a mais");
  role = "Administrador";

  // ---- Período só da semana 24-30: pagamento grande aparece, com itens fora do período marcados ----
  setRange("2026-10-24", "2026-10-30");
  const rows2 = payRows($("ec-payments"));
  ok(rows2.length === 2, "semana 24-30: os 2 pagamentos que tocam o período: " + rows2.length);
  const big = rows2.find(r => /385,00/.test(txt(r)));
  ok(big && /2 itens \(0 neste período\)/.test(txt(big)), "pagamento grande mostra que nenhum item é deste período: " + (big && txt(big)));

  // ---- Sem pagamentos ----
  setRange("2026-11-01", "2026-11-10");
  ok(/Nenhum pagamento de comissão registrado/.test(txt($("ec-payments"))), "período sem pagamento: mensagem clara");

  ok(errors.length === 0, "sem erros no fim: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
