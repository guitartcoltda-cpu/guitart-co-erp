/* Teste (29/12/2026): taxa nova da maquininha vale a partir de uma data; venda
   anterior continua com a taxa antiga. Uso: node test/maquininha-taxa-por-data.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path"), { JSDOM } = require("jsdom");
const ROOT = path.join(__dirname, ".."), F = require("./fixture-gestao.js");
let passed = 0, failed = 0;
const eq = (a, b, m) => { if (JSON.stringify(a) === JSON.stringify(b)) passed++; else { failed++; console.log("  FALHOU: " + m + " (esperado " + JSON.stringify(b) + ", veio " + JSON.stringify(a) + ")"); } };
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Taxa da maquininha por data ===");
(async function () {
  const S = F.build(); S.transactions = [];
  S.cardMachines = [{ id: "inf", name: "InfinitePay", active: true, feeDebitPercent: 1.975, feeCreditPercent: 4.03, feePixPercent: 0, otherTaxesPercent: 0, installmentFeesCredit: { "2": 5.93 }, notes: "" }];
  const html = fs.readFileSync(path.join(ROOT, "maquininhas.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/maquininhas.html", pretendToBeVisual: true }), w = dom.window, d = w.document;
  w.DB = F.makeDB(S); w.CurrentUser = { get: () => ({ id: "u", role: "Administrador", firstName: "J", lastName: "P" }) };
  const errors = []; w.addEventListener("error", e => errors.push(e.message));
  ["utils.js", "period-filter.js", "charts.js", "maquininhas.js"].forEach(f => { w.eval(fs.readFileSync(path.join(ROOT, "assets/js", f), "utf8")); if (f === "utils.js") w.Utils.todayISO = () => "2026-12-29"; });
  await wait(40);
  const U = w.Utils, fee = (date, method, n) => U.machineFeeOf({ cardMachineId: "inf", date, amount: 1000, paymentMethod: method, installments: n }).fee;
  const save = v => { d.querySelector('[data-edit="inf"]').click(); Object.keys(v).forEach(k => { d.querySelector(k).value = v[k]; }); d.querySelector("#mq-save").click(); };
  const M = () => w.DB.get("cardMachines", "inf");
  save({ "#mq-notes": "só observação" }); eq(M().ratesHistory, undefined, "editar outro campo não cria histórico");
  save({ "#mq-fee-debit": "1.385", "#mq-fee-credit": "3.675", '.mq-inst-input[data-n="2"]': "5.015" });
  eq(M().ratesHistory.map(h => h.until), ["2026-12-28"], "sem data: vale a partir de hoje, antigas até ontem");
  eq([fee("2026-12-28", "Cartão de Débito"), fee("2026-12-23", "Cartão de Crédito", 1), fee("2026-12-23", "Cartão de Crédito", 2)], [19.75, 40.3, 59.3], "vendas anteriores: taxa antiga");
  eq([fee("2026-12-29", "Cartão de Débito"), fee("2026-12-30", "Cartão de Crédito", 1), fee("2027-01-05", "Cartão de Crédito", 2)], [13.85, 36.75, 50.15], "de hoje em diante: taxa nova");
  save({ "#mq-rates-from": "2026-12-22" });
  eq([fee("2026-12-21", "Cartão de Débito"), fee("2026-12-22", "Cartão de Débito")], [19.75, 13.85], "corrigir só a data move o início"); eq(M().ratesHistory.length, 1, "sem duplicar histórico");
  save({ "#mq-fee-debit": "1", "#mq-rates-from": "2027-02-01" });
  eq([fee("2026-12-21", "Cartão de Débito"), fee("2027-01-31", "Cartão de Débito"), fee("2027-02-01", "Cartão de Débito")], [19.75, 13.85, 10], "segunda mudança mantém as três fases");
  d.querySelector('[data-parcelas="inf"]').click(); eq(/Taxas anteriores/.test(d.querySelector("#active-modal-overlay").textContent), true, "janela mostra as taxas anteriores"); w.Modal.close();
  // a tela soma cada venda com a taxa do dia dela
  w.DB.insert("transactions", { type: "receita", status: "pago", date: "2026-12-15", amount: 1000, paymentMethod: "Cartão de Débito", cardMachineId: "inf" });
  w.DB.insert("transactions", { type: "receita", status: "pago", date: "2026-12-29", amount: 1000, paymentMethod: "Cartão de Débito" });
  d.querySelector('[data-pf-preset="30d"]').click(); await wait(10);
  eq(d.querySelector("#mq-summary").textContent.replace(/\s/g, "").includes("R$33,60"), true, "total de taxas = 19,75 + 13,85");
  eq(errors, [], "sem erros");
  console.log("\n" + passed + " passaram, " + failed + " falharam"); process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
