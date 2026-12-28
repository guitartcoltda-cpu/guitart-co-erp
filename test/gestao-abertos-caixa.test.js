/* Teste (28/12/2026): Atendimentos em Aberto + análise do Caixa do Salão +
   lançamento anulado (db.js) + conclusão de atendimento que já tem receita.
   Uso: node test/gestao-abertos-caixa.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path"), { JSDOM } = require("jsdom");
const ROOT = path.join(__dirname, ".."), F = require("./fixture-gestao.js");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
function eq(a, b, m) { ok(a === b, m + " (esperado " + JSON.stringify(b) + ", veio " + JSON.stringify(a) + ")"); }
const near = (a, b, m) => ok(Math.abs(a - b) < 0.011, m + " (esperado " + b + ", veio " + a + ")");
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Atendimentos em Aberto + Caixa do Salão ===");

function boot(page, files, opt) {
  opt = opt || {};
  const html = fs.readFileSync(path.join(ROOT, page), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/" + page + (opt.search || ""), pretendToBeVisual: true });
  const w = dom.window, S = F.build(); if (opt.mutate) opt.mutate(S);
  w.DB = F.makeDB(S, opt.server);
  w.CurrentUser = { get: () => ({ id: "u", role: opt.role || "Administrador", firstName: "João", lastName: "M" }) };
  w.ResizeObserver = function () { this.observe = this.disconnect = () => {}; };
  const errors = []; w.addEventListener("error", e => errors.push(e.message));
  files.forEach(f => {
    w.eval(fs.readFileSync(path.join(ROOT, "assets/js", f), "utf8"));
    if (f === "utils.js") { w.Utils.todayISO = () => F.today; const D = w.Date; w.eval("(function(){var D=Date;function X(){return arguments.length?new (Function.prototype.bind.apply(D,[null].concat([].slice.call(arguments))))():new D('2026-12-28T12:00:00');}X.prototype=D.prototype;X.now=function(){return +new D('2026-12-28T12:00:00');};X.parse=D.parse;X.UTC=D.UTC;window.Date=X;})()"); }
  });
  return { w, d: w.document, S, errors, DB: w.DB };
}

(async function () {
  // ---------- Atendimentos em Aberto ----------
  {
    const t = boot("atendimentos-abertos.html", ["utils.js", "atendimentos-abertos.js"]);
    await wait(40);
    const r = t.w.AtendAbertos.compute(), ids = l => l.map(x => x.id).sort().join(",");
    eq(ids(r.late), "h1,o1,o2,o3,o4", "atrasados: dias anteriores + hoje já terminado");
    eq(ids(r.hoje), "h2", "hoje ainda por vir"); eq(ids(r.prox), "f1", "próximos"); eq(ids(r.renter), "rOpen", "sala alugada separada");
    near(r.lateValue, 500 + 60 + 0 + 100 + 100, "valor parado: desconta sinal, ignora o que já tem receita e a sala alugada");
    eq(r.oldest.daysLate, 38, "mais antigo: 38 dias");
    eq(ids(r.billed), "o3", "sinaliza o que já tem receita"); eq(ids(r.dup), "o4", "sinaliza possível duplicado");
    eq(r.aging.map(x => x.count).join(","), "1,1,1,1,1", "faixas de atraso (hoje, 1–2, 3–7, 8–30, 30+)");
    eq(r.byEmp[0].name, "Rui Barbeiro", "profissional com mais atrasos primeiro"); eq(r.byEmp[0].late, 4, "4 do Rui");
    const txt = t.d.querySelector("main").textContent;
    ok(/5 atendimento\(s\) já deveriam/.test(txt) && /Possível duplicado/.test(txt) && /com receita já lançada/.test(txt), "tela mostra resumo e alertas");
    eq(t.d.querySelectorAll("#aa-table tbody tr").length, 5, "tabela abre nos atrasados");
    ok(t.d.querySelector('a[href="agenda.html?concluir=o1"]'), "Concluir leva ao fluxo da Agenda");
    // busca por valor, filtro por indício, aba da sala alugada
    const s = t.d.querySelector("#aa-search"); s.value = "500,00"; s.dispatchEvent(new t.w.Event("input")); await wait(260);
    eq(t.d.querySelectorAll("#aa-table tbody tr").length, 1, "busca por valor"); t.d.querySelector("#aa-clear").click();
    t.d.querySelector('[data-aa-goto="dup"]').click(); eq(t.d.querySelectorAll("#aa-table tbody tr").length, 1, "alerta leva à lista filtrada"); t.d.querySelector("#aa-clear").click();
    t.d.querySelector('[data-aa-tab="renter"]').click(); ok(/não é receita do salão/.test(t.d.querySelector("#aa-foot").textContent), "aba da sala alugada explica que não é do salão");
    t.d.querySelector('[data-aa-tab="atrasado"]').click();
    // faltou e cancelar
    t.d.querySelector('[data-aa-act="faltou"][data-id="o2"]').click();
    ok(/sinal de/.test(t.d.querySelector("#active-modal-overlay").textContent), "avisa que o sinal continua lançado");
    t.d.querySelector("#modal-confirm-btn").click(); await wait(30);
    eq(t.DB.get("appointments", "o2").status, "faltou", "marca falta"); eq(t.d.querySelectorAll("#aa-table tbody tr").length, 4, "sai da lista"); ok(/Marcou falta/.test(t.DB.logs[0]), "registra no log");
    // o que já tem receita não pode ser cancelado aqui
    t.d.querySelector('[data-aa-act="cancelado"][data-id="o3"]').click();
    ok(!t.d.querySelector("#active-modal-overlay") && t.DB.get("appointments", "o3").status === "agendado", "não cancela atendimento com receita");
    // em lote
    ["o1", "o4", "o3"].forEach(id => { const c = t.d.querySelector('[data-aa-check="' + id + '"]'); c.checked = true; c.dispatchEvent(new t.w.Event("change")); });
    t.d.querySelector('#aa-bulk [data-b="cancelado"]').click(); t.d.querySelector("#modal-confirm-btn").click(); await wait(30);
    eq(["o1", "o4", "o3"].map(id => t.DB.get("appointments", id).status).join(","), "cancelado,cancelado,agendado", "cancela em lote, menos o que já tem receita");
    ok(!t.errors.length, "sem erros " + t.errors.join("|"));
  }
  { // outra pessoa concluiu antes
    const t = boot("atendimentos-abertos.html", ["utils.js", "atendimentos-abertos.js"], { server: { o1: { id: "o1", status: "concluido" } } });
    await wait(40); t.d.querySelector('[data-aa-act="cancelado"][data-id="o1"]').click(); t.d.querySelector("#modal-confirm-btn").click(); await wait(30);
    eq(t.DB.get("appointments", "o1").status, "agendado", "não sobrescreve o que outra pessoa já alterou no servidor");
  }

  // ---------- Caixa do Salão ----------
  const CX = ["utils.js", "period-filter.js", "charts.js", "consumo.js", "comissoes.js", "atendimentos-abertos.js", "caixa-analise.js", "caixa-salao.js"];
  {
    const t = boot("caixa-salao.html", CX); await wait(60);
    ok(!t.errors.length, "caixa abre sem erros " + t.errors.join("|"));
    const an = t.w.CaixaAnalise.build({ start: "2026-12-01", end: "2026-12-28" }), r = an.cur.res;
    const txs = t.DB.all("transactions").filter(x => x.type === "receita" && x.date >= "2026-12-01");
    near(r.receita, txs.reduce((s, x) => s + x.amount, 0), "receita = soma dos lançamentos");
    near(r.receita - r.taxas - r.comissoes - r.despesas, r.lucro, "conta do lucro fecha");
    eq(an.prevRange.start + " " + an.prevRange.end, "2026-11-01 2026-11-28", "compara com os mesmos dias do mês anterior");
    ok(!an.team.some(x => x.id === "eR") && !an.services.some(x => x.name === "Limpeza de Pele"), "sala alugada fora da equipe e dos serviços");
    near(an.team.reduce((s, x) => s + x.receita, 0), r.receita - 85, "receita por profissional soma o total (menos a de atendimento excluído)");
    near(an.team.reduce((s, x) => s + x.comissao, 0), r.comissoes, "comissão por profissional soma o total");
    const al = an.fixed.find(f => f.cat === "Aluguel"); near(al.typical, 2000, "aluguel típico não cai por causa do mês sem lançamento"); eq(al.missing.join(), "nov/26", "aponta o mês sem aluguel");
    near(an.be.fixed, 3500, "custo fixo típico = aluguel + salários"); ok(an.be.revenue > an.be.fixed && an.be.perDay > 0, "ponto de equilíbrio calculado");
    const ins = an.expenses.find(x => x.cat === "Produtos e Insumos"); near(ins.avg, 600, "média de insumos dos meses fechados"); near(ins.diff, 1200, "excesso de insumos");
    near(an.losses.find(x => x.key === "falta").value, 100, "faltas"); near(an.losses.find(x => x.key === "canc").value, 500, "cancelamentos");
    eq(an.checks.duplicates.length, 1, "acha a receita repetida"); near(an.checks.dupExcess, 420, "excesso das repetidas"); eq(an.checks.duplicates[0].keep.id, "d1", "mantém a mais completa");
    eq(an.checks.orphans.length, 1, "receita de atendimento excluído vai para conferência");
    near(an.renters[0].expected, 800, "aluguel esperado"); near(an.renters[0].received, 0, "aluguel ainda não recebido");
    const titles = an.points.map(p => p.title).join(" | ");
    ["Produtos e Insumos: ", "Aluguel de Nina", "receita\\(s\\) repetida", "sem finalização", "Contas fixas sem lançamento", "extrato bancário"].forEach(x => ok(new RegExp(x).test(titles), "ponto para discutir: " + x + " — " + titles));
    ok(/\*Lucro do salão/.test(t.w.CaixaAnalise.summaryText(an)), "resumo para o sócio");
    ["#cx-kpis", "#cx-points", "#cx-per100", "#cx-be", "#cx-months", "#cx-fixed", "#cx-team", "#cx-services", "#cx-pay", "#cx-clients", "#cx-exp", "#cx-losses", "#cx-topexp", "#cx-cash", "#cx-checks", "#cx-rent"].forEach(id => ok(t.d.querySelector(id).textContent.trim().length > 20, "seção preenchida " + id));
    ok(!/NaN|undefined|Infinity/.test(t.d.querySelector("main").textContent), "sem NaN/undefined na tela");
    // unificar
    const antes = r.receita, com = r.comissoes;
    t.d.querySelector("#cx-unify").click(); t.d.querySelector("#modal-confirm-btn").click();
    const dep = t.w.CaixaAnalise.build({ start: "2026-12-01", end: "2026-12-28" }).cur.res;
    near(dep.receita, antes - 420, "unificar tira só o excesso"); near(dep.comissoes, com, "unificar não mexe na comissão");
    eq(t.DB.voidedTransactions().map(x => x.id).sort().join(), "d2,d3", "as repetidas ficam guardadas como anuladas");
    // aluguel
    t.d.querySelector("[data-rent]").click(); t.d.querySelector("#rn-save").click();
    const rent = t.DB.all("transactions").find(x => x.renterEmployeeId === "eR");
    ok(rent && rent.amount === 800 && !rent.employeeId, "lança o aluguel sem ligar à comissão da profissional");
    const an2 = t.w.CaixaAnalise.build({ start: "2026-12-01", end: "2026-12-28" }); near(an2.renters[0].received, 800, "aluguel recebido"); near(an2.cur.res.comissoes, com, "aluguel não gera comissão"); near(an2.cur.rec.outras, 800, "entra como outra receita");
    t.d.querySelector("[data-rent]").click(); t.d.querySelector("#rn-save").click();
    eq(t.DB.all("transactions").filter(x => x.renterEmployeeId === "eR").length, 1, "não lança o mesmo mês duas vezes");
  }
  for (const preset of ["7d", "30d", "3m", "12m", "ano", "tudo"]) {
    const t = boot("caixa-salao.html", CX); await wait(50);
    t.d.querySelector('[data-pf-preset="' + preset + '"]').click(); await wait(10);
    ok(!t.errors.length && !/NaN|undefined|Infinity/.test(t.d.querySelector("main").textContent), "período " + preset + " sem erro " + t.errors.join("|"));
  }
  { // sem dados nenhum
    const t = boot("caixa-salao.html", CX, { mutate: S => { S.transactions = []; S.appointments = []; } }); await wait(50);
    ok(!t.errors.length && !/NaN|undefined|Infinity/.test(t.d.querySelector("main").textContent), "salão sem movimento não quebra " + t.errors.join("|"));
  }
  { // quem não é master não vê o botão Unificar
    const t = boot("caixa-salao.html", CX, { role: "Recepção" }); await wait(50); ok(!t.d.querySelector("#cx-unify"), "só master unifica");
  }

  // ---------- Agenda: atendimento que já tem receita + atalho ----------
  {
    const t = boot("agenda.html", ["utils.js", "name-combo.js", "approvals.js", "consumo.js", "agenda.js"], { search: "?concluir=o3" }); await wait(80);
    ok(/já tem receita lançada/.test((t.d.querySelector("#active-modal-overlay") || {}).textContent || ""), "avisa que já tem receita");
    const n = t.DB.all("transactions").length; t.d.querySelector("#ab-only").click(); await wait(30);
    ok(t.DB.get("appointments", "o3").status === "concluido" && t.DB.all("transactions").length === n, "finaliza sem lançar de novo");
  }
  {
    const t = boot("agenda.html", ["utils.js", "name-combo.js", "approvals.js", "consumo.js", "agenda.js"], { search: "?concluir=o3" }); await wait(80);
    t.d.querySelector("#ab-redo").click(); ok(!t.DB.voidedTransactions().length, "abrir o refazer ainda não anula nada");
    t.d.querySelector("#cc-save").click(); await wait(40);
    ok(t.DB.get("transactions", "tb").voided && t.DB.all("transactions").filter(x => x.appointmentId === "o3").length === 1, "refazer troca a receita antiga pela nova");
  }
  {
    const t = boot("agenda.html", ["utils.js", "name-combo.js", "approvals.js", "consumo.js", "agenda.js"], { search: "?abrir=o1" }); await wait(80);
    ok(t.d.querySelector("#am-save"), "atalho ?abrir= abre o agendamento"); ok(!t.errors.length, "agenda sem erros " + t.errors.join("|"));
  }

  // ---------- Lançamentos: aba Anulados ----------
  {
    const t = boot("financeiro.html", ["utils.js", "name-combo.js", "approvals.js", "financeiro.js"]); await wait(60);
    t.DB.voidTransaction("d2", "Receita repetida"); t.d.querySelector("#tab-anulados").click();
    const row = t.d.querySelector("#tbl-txn tbody").textContent;
    ok(/Receita repetida/.test(row) && t.d.querySelectorAll("#tbl-txn tbody tr").length === 1 && !t.d.querySelector("#tbl-txn [data-del]"), "aba Anulados lista com o motivo e sem excluir/editar");
    t.d.querySelector("[data-restore]").click(); t.d.querySelector("#modal-confirm-btn").click(); ok(!t.DB.get("transactions", "d2").voided, "restaurar volta a contar");
    ok(!t.errors.length, "financeiro sem erros " + t.errors.join("|"));
  }
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
