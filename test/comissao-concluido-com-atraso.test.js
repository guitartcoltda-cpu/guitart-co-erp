/* Teste (29/12/2026): atendimento concluído com atraso, em período já pago,
   entra no fechamento EM ABERTO; receita na data original; pagos não mudam.
   Uso: node test/comissao-concluido-com-atraso.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path"), { JSDOM } = require("jsdom");
const ROOT = path.join(__dirname, ".."), F = require("./fixture-gestao.js");
let passed = 0, failed = 0;
function eq(a, b, m) { if (JSON.stringify(a) === JSON.stringify(b)) passed++; else { failed++; console.log("  FALHOU: " + m + " (esperado " + JSON.stringify(b) + ", veio " + JSON.stringify(a) + ")"); } }
const ok = (c, m) => eq(!!c, true, m), wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Comissão de atendimento concluído com atraso ===");
const HOJE = "2026-12-29";
const ap = (id, emp, date, price, x) => Object.assign({ id, employeeId: emp, clientId: "c1", serviceId: "s1", date, time: "10:00", price, status: "concluido", commissionPercent: 60 }, x);
function store() {
  return {
    employees: [
      { id: "fra", name: "Francisco", status: "ativo", performsServices: true, commissionRate: 60, machineFeeShare: { percent: 60, from: "2026-12-12" } },
      { id: "ale", name: "Alexya", status: "ativo", performsServices: true, commissionRate: 20 },
      { id: "nov", name: "Novata", status: "ativo", performsServices: true, commissionRate: 50 }],
    clients: [{ id: "c1", name: "Maria" }], services: [{ id: "s1", name: "Corte", price: 100, durationMin: 30 }],
    categories: [{ id: "cs", name: "Serviços", type: "receita" }, { id: "cc", name: "Comissões", type: "despesa" }], costCenters: [{ id: "o", key: "operacional" }],
    cardMachines: [{ id: "m1", name: "PagBank", active: true, feeDebitPercent: 2, feeCreditPercent: 4, feePixPercent: 0, installmentFeesCredit: {} }],
    products: [{ id: "p1", name: "Creme", costPrice: 20, salePrice: 40, currentStock: 10, unit: "un", type: "uso_interno" }],
    productConsumptions: [], stockMovements: [], commissionBonuses: [], occurrences: [], users: [], approvals: [], activityLog: [], notifications: [], bankLines: [],
    appointments: [
      ap("a1", "fra", "2026-09-03", 100), ap("a2", "fra", "2026-12-18", 100), ap("a3", "fra", "2026-12-27", 100),
      ap("velho", "fra", "2026-09-04", 200, { status: "agendado", assistantId: "ale", assistantCommissionPercent: 10 }),   // período pago no formato antigo
      ap("dez", "fra", "2026-12-19", 300, { status: "agendado" }),                                                         // período pago com lista
      ap("aberto", "fra", "2026-12-26", 50, { status: "agendado" }),                                                       // ainda não pago
      ap("nova", "nov", "2026-09-02", 100, { status: "agendado", commissionPercent: 50 })],                                // nunca teve pagamento
    transactions: [
      { id: "pg1", type: "despesa", status: "pago", categoryId: "cc", employeeId: "fra", amount: 60, date: "2026-09-05", relatedRangeStart: "2026-08-29", relatedRangeEnd: "2026-09-04" },
      { id: "pg2", type: "despesa", status: "pago", categoryId: "cc", employeeId: "fra", amount: 60, date: "2026-12-26", relatedRangeStart: "2026-12-12", relatedRangeEnd: "2026-12-25", commissionItems: [{ key: "am:a2", amount: 60 }] }]
  };
}
async function boot(S) {
  const html = fs.readFileSync(path.join(ROOT, "agenda.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/agenda.html", pretendToBeVisual: true }), w = dom.window;
  w.DB = F.makeDB(S); w.CurrentUser = { get: () => ({ id: "u", role: "Administrador", firstName: "J", lastName: "P" }) };
  const errors = []; w.addEventListener("error", e => errors.push(e.message));
  ["utils.js", "name-combo.js", "approvals.js", "consumo.js", "agenda.js", "comissoes.js"].forEach(f => { w.eval(fs.readFileSync(path.join(ROOT, "assets/js", f), "utf8")); if (f === "utils.js") w.Utils.todayISO = () => HOJE; });
  const toasts = []; w.Toast.show = m => toasts.push(m);
  await wait(80);
  return { w, d: w.document, S, U: w.Utils, DB: w.DB, errors, toasts };
}
const concluir = async (t, id, fn) => {
  t.d.querySelector('[data-view="geral"]').click();
  const p = t.d.querySelector("#ag-period-start"); p.value = "2026-08-01"; p.dispatchEvent(new t.w.Event("change"));
  t.d.querySelector('[data-conclude="' + id + '"]').click(); if (fn) fn(t.d); t.d.querySelector("#cc-save").click(); await wait(60);
};
const row = (t, emp, s, e) => { const r = t.w.ComissoesCalc.rowsForRange(s, e).find(x => x.employee.id === emp) || {}; return { devido: r.devido || 0, saldo: r.saldo || 0, pago: r.pago || 0 }; };

(async function () {
  const t = await boot(store());
  const antes = row(t, "fra", "2026-08-29", "2026-09-04");
  eq(antes, { devido: 60, saldo: 0, pago: 60 }, "fechamento antigo: 60 pagos");
  await concluir(t, "velho", d => { d.querySelector("#cc-tip-emp").value = "30,00"; });
  const a = t.DB.get("appointments", "velho");
  eq([a.status, a.date, a.commissionDate], ["concluido", "2026-09-04", HOJE], "guarda a data original e o dia da conclusão");
  eq(t.S.transactions.filter(x => x.appointmentId === "velho").map(x => x.date), ["2026-09-04", "2026-09-04"], "receita e gorjeta ficam na data original");
  eq(row(t, "fra", "2026-08-29", "2026-09-04"), antes, "fechamento já pago não muda");
  // aberto: a3 (60) + velho: 60% de 200 = 120 − metade do assistente (10) = 110 + gorjeta 30
  eq(row(t, "fra", "2026-12-26", HOJE), { devido: 200, saldo: 200, pago: 0 }, "comissão e gorjeta entram no fechamento em aberto");
  eq(row(t, "ale", "2026-12-26", HOJE).saldo, 20, "assistente também recebe no fechamento em aberto");
  ok(t.DB.logs.some(l => /concluído com atraso/.test(l)), "registra no log");
  await concluir(t, "dez", d => { const s = d.querySelector("#cc-pay"); s.value = "Cartão de Crédito"; s.dispatchEvent(new t.w.Event("change")); });
  eq(t.DB.get("appointments", "dez").commissionDate, HOJE, "período pago com lista também vai para o aberto");
  const tax = t.U.machineFeeShareItems(); eq(tax.length ? tax[0].date : HOJE, HOJE, "desconto da taxa acompanha o atendimento");
  eq(row(t, "fra", "2026-12-12", "2026-12-25"), { devido: 60, saldo: 0, pago: 60 }, "fechamento de dezembro pago não muda");
  await concluir(t, "aberto");
  eq(t.DB.get("appointments", "aberto").commissionDate, undefined, "período ainda não pago: data normal");
  await concluir(t, "nova");
  eq(t.DB.get("appointments", "nova").commissionDate, undefined, "quem nunca teve pagamento: data normal (aparece como pendência)");
  eq(row(t, "nov", "2026-08-29", "2026-09-04").saldo, 50, "…e continua a pagar");
  // produto lançado depois neste atendimento acompanha o fechamento em aberto
  t.DB.insert("productConsumptions", { employeeId: "fra", appointmentId: "velho", date: "2026-09-04", employeeShare: 10, quantity: 1, totalCost: 20 }); t.U.invalidateCommissionLedger();
  eq(row(t, "fra", "2026-08-29", "2026-09-04"), antes, "consumo do atendimento atrasado não mexe no fechamento pago");
  eq(t.w.Consumo.deductionForRange("fra", { start: "2026-12-26", end: HOJE }).total, 10, "consumo desconta no fechamento em aberto");
  // pagar o fechamento em aberto quita e não volta
  const sm = t.U.commissionSummary("fra", { start: "2026-12-26", end: HOJE });
  ok(sm.openItems.some(i => i.key === "am:velho") && sm.openItems.some(i => /^tip:/.test(i.key)), "itens entram na lista a pagar");
  t.DB.insert("transactions", { type: "despesa", status: "pago", categoryId: "cc", employeeId: "fra", amount: sm.aPagar, date: HOJE, relatedRangeStart: "2026-12-26", relatedRangeEnd: HOJE, commissionItems: sm.openItems.map(i => ({ key: i.key, amount: i.open })) }); t.U.invalidateCommissionLedger();
  eq(row(t, "fra", "2026-12-26", HOJE).saldo, 0, "pago: saldo zera"); eq(row(t, "fra", "2026-08-01", HOJE).saldo, 0, "e não reaparece em nenhum período");
  eq(t.U.commissionLedger().excess.length, 0, "auditoria sem pagamento em duplicidade");
  ok(/concluído em 29\/12\/2026/.test(t.U.lateNoteHtml(a)), "detalhe mostra quando foi concluído");
  eq(t.errors, [], "sem erros");
  { // atendimento que já tinha sido concluído antes (receita existente) não muda de fechamento
    const S = store(); S.transactions.push({ id: "r", type: "receita", status: "pago", appointmentId: "velho", amount: 200, date: "2026-09-04", description: "Corte" });
    const x = await boot(S); eq(x.U.lateCommissionDate(x.DB.get("appointments", "velho")), null, "já concluído antes: não vai duas vezes para pagamento");
  }
  console.log("\n" + passed + " passaram, " + failed + " falharam"); process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
