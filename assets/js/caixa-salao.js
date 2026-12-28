/* ============================================================
   Salão ERP — Caixa do Salão (16/12/2026, pedido do João)
   ------------------------------------------------------------
   Duas visões do mesmo período:
   1) RESULTADO DO SALÃO (competência — pela data dos lançamentos):
      receitas − taxas de maquininha − comissões/gorjetas devidas aos
      profissionais (já com os descontos deles: consumo, parceria, parte das
      taxas) = margem do salão − despesas do salão = lucro do salão.
      As despesas de "Comissões"/"Gorjetas" ficam de fora aqui (já entram
      pelo devido do Comissionamento — senão contaria duas vezes).
   2) FLUXO DE CAIXA (realizado): o que entrou (receitas recebidas, menos a
      taxa da maquininha) e o que saiu (despesas pagas, inclusive comissões
      pagas), dia a dia, com o saldo acumulado; mais o que está a pagar.

   Taxas: Utils.machineFeeOf (maquininha gravada ou a do dia da semana —
   ver Maquininhas). Venda em cartão sem maquininha conhecida (antes da
   regra por dia da semana) usa a média das maquininhas ativas: "estimada".
   ============================================================ */
(function () {
  "use strict";

  var pf = null;
  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function money(v) { return Utils.fmtMoney(v); }
  function signed(v) { return (v < -0.004 ? "- " : "") + Utils.fmtMoney(Math.abs(v)); }
  var EXCLUDED_EXPENSE_CATS = /^(comiss|gorjeta)/i;

  document.addEventListener("DOMContentLoaded", function () {
    if (!document.getElementById("cx-app")) return;
    DB.ready.then(function () { setTimeout(init, 0); });
  });

  function init() {
    pf = PeriodFilter.mount(document.getElementById("cx-period"), { defaultPreset: "mes", label: "Período", onChange: function () { render(); } });
    Utils.qsa("[data-cx-tab]").forEach(function (b) {
      b.addEventListener("click", function () {
        var k = b.getAttribute("data-cx-tab");
        Utils.qsa("[data-cx-tab]").forEach(function (x) { x.classList.toggle("active", x === b); });
        Utils.qsa("[data-cx-pane]").forEach(function (x) { x.style.display = x.getAttribute("data-cx-pane") === k ? "" : "none"; });
        render(); // os gráficos medem a largura: precisam da aba visível
      });
    });
    document.getElementById("cx-copy").addEventListener("click", function () {
      var txt = CaixaAnalise.summaryText(lastAn);
      var fb = function () { Modal.open({ title: "Resumo para o sócio", bodyHtml: '<textarea style="width:100%;height:320px;">' + Utils.escapeHtml(txt) + '</textarea>' }); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(function () { Toast.show("Resumo copiado: é só colar no WhatsApp", "success"); }, fb); else fb();
    });
    render();
    if (window.LiveRefresh) window.LiveRefresh.register(render, { hot: ["transactions", "appointments", "commissionBonuses", "productConsumptions"], cold: ["cardMachines", "employees", "categories", "settings"] });
  }

  // Taxa de um lançamento de receita: exata (maquininha conhecida) ou
  // estimada pela média das maquininhas ativas (só cartão).
  function feeInfo(t, activeMachines) {
    var f = Utils.machineFeeOf(t);
    if (f.machine || t.feePaidBy === "cliente") return { fee: f.fee, estimated: false };
    if (t.paymentMethod !== "Cartão de Crédito" && t.paymentMethod !== "Cartão de Débito") return { fee: 0, estimated: false };
    if (!activeMachines.length) return { fee: 0, estimated: true };
    var avg = activeMachines.reduce(function (s, m) { return s + Utils.machineRatePercent(t, m); }, 0) / activeMachines.length;
    return { fee: Math.round((Number(t.amount) || 0) * avg) / 100, estimated: true };
  }

  // Cálculo puro do período (exposto para teste).
  function compute(range) {
    var cats = {};
    DB.all("categories").forEach(function (c) { cats[c.id] = c.name || ""; });
    var active = DB.all("cardMachines").filter(function (m) { return m.active !== false; });
    var all = DB.all("transactions");
    var inRange = function (t) { return t.date && t.date >= range.start && t.date <= range.end; };

    // ---------- receitas ----------
    var rec = { servicos: 0, produtos: 0, gorjetas: 0, outras: 0, total: 0, count: 0 };
    var fees = { total: 0, estimated: 0, byMachine: {} };
    var daily = {};
    function day(d) { return daily[d] || (daily[d] = { inGross: 0, fee: 0, out: 0 }); }
    all.forEach(function (t) {
      if (t.type !== "receita" || !inRange(t)) return;
      var amt = Number(t.amount) || 0;
      var cat = cats[t.categoryId] || "";
      if (t.isTip || /gorjeta/i.test(cat)) rec.gorjetas += amt;
      else if (t.productId || /produto/i.test(cat)) rec.produtos += amt;
      else if (/servi|sinal/i.test(cat) || t.appointmentId || t.isDeposit) rec.servicos += amt;
      else rec.outras += amt;
      rec.total += amt; rec.count++;
      var fi = feeInfo(t, active);
      fees.total += fi.fee;
      if (fi.estimated) fees.estimated += fi.fee;
      var mName = fi.estimated ? "Estimada (sem maquininha)" : ((Utils.machineForTxn(t) || {}).name || "—");
      if (fi.fee > 0) fees.byMachine[mName] = (fees.byMachine[mName] || 0) + fi.fee;
      if (t.status !== "pendente") { var dd = day(t.date); dd.inGross += amt; dd.fee += fi.fee; }
    });

    // parte dos profissionais nas taxas (já descontada do devido deles)
    var feeShare = 0;
    if (Utils.machineFeeShareItems) Utils.machineFeeShareItems().forEach(function (f) { if (f.date >= range.start && f.date <= range.end) feeShare += f.amount; });

    // ---------- comissões (devido do Comissionamento) ----------
    var comm = { devido: 0, pago: 0, aberto: 0, rows: [] };
    try {
      var rows = window.ComissoesCalc ? ComissoesCalc.rowsForRange(range.start, range.end) : [];
      rows.forEach(function (r) {
        comm.devido += r.devido; comm.pago += r.pago; comm.aberto += Math.max(0, r.saldo);
        comm.rows.push({ id: r.employee.id, name: r.employee.name, devido: r.devido, aberto: Math.max(0, r.saldo) });
      });
    } catch (e) { comm.error = true; }

    // ---------- despesas ----------
    var desp = { total: 0, byCat: {}, pagas: 0, pendentes: 0, comissoesPagas: 0 };
    var pend = { vencidas: 0, noPeriodo: 0, proximos30: 0, list: [] };
    var today = Utils.todayISO();
    var in30 = Utils.addDays ? Utils.addDays(today, 30) : today;
    all.forEach(function (t) {
      if (t.type !== "despesa") return;
      var amt = Number(t.amount) || 0;
      var cat = cats[t.categoryId] || "Sem categoria";
      if (t.status === "pendente") {
        if (t.date < today) pend.vencidas += amt;
        else if (t.date <= in30) pend.proximos30 += amt;
        if (inRange(t)) { pend.noPeriodo += amt; pend.list.push(t); }
      }
      if (!inRange(t)) return;
      if (t.status !== "pendente") { day(t.date).out += amt; if (EXCLUDED_EXPENSE_CATS.test(cat)) desp.comissoesPagas += amt; }
      if (EXCLUDED_EXPENSE_CATS.test(cat)) return;
      desp.total += amt;
      desp.byCat[cat] = (desp.byCat[cat] || 0) + amt;
      if (t.status === "pendente") desp.pendentes += amt; else desp.pagas += amt;
    });

    var res = {};
    res.receita = round2(rec.total);
    res.taxas = round2(fees.total);
    res.taxasProf = round2(feeShare);
    res.taxasSalao = round2(fees.total - feeShare);
    res.comissoes = round2(comm.devido);
    res.margem = round2(res.receita - res.taxas - res.comissoes);
    res.despesas = round2(desp.total);
    res.lucro = round2(res.margem - res.despesas);

    // fluxo de caixa
    var days = Object.keys(daily).sort();
    var saldo = 0;
    var flow = days.map(function (d) {
      var x = daily[d];
      var net = round2(x.inGross - x.fee - x.out);
      saldo = round2(saldo + net);
      return { date: d, inGross: round2(x.inGross), fee: round2(x.fee), inNet: round2(x.inGross - x.fee), out: round2(x.out), net: net, saldo: saldo };
    });
    var fl = flow.reduce(function (a, x) { a.inGross += x.inGross; a.fee += x.fee; a.out += x.out; return a; }, { inGross: 0, fee: 0, out: 0 });
    var cash = { entradas: round2(fl.inGross), taxas: round2(fl.fee), entradasLiq: round2(fl.inGross - fl.fee), saidas: round2(fl.out), saldo: round2(fl.inGross - fl.fee - fl.out), flow: flow };

    rec.servicos = round2(rec.servicos); rec.produtos = round2(rec.produtos); rec.gorjetas = round2(rec.gorjetas); rec.outras = round2(rec.outras);
    comm.devido = round2(comm.devido); comm.aberto = round2(comm.aberto); comm.pago = round2(comm.pago);
    fees.estimated = round2(fees.estimated);
    pend.vencidas = round2(pend.vencidas); pend.noPeriodo = round2(pend.noPeriodo); pend.proximos30 = round2(pend.proximos30);
    desp.comissoesPagas = round2(desp.comissoesPagas);
    return { range: range, rec: rec, fees: fees, comm: comm, desp: desp, pend: pend, res: res, cash: cash };
  }

  function kpi(label, value, icon, color, bg, sub, delta) {
    return '<div class="kpi-card"><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + '</div><div class="kpi-value">' + value + '</div>' + (delta || "") + (sub ? '<div class="kpi-delta" style="color:var(--gray-500);display:block;">' + sub + '</div>' : '') + '</div>';
  }
  // variação contra o período de comparação; upIsGood=false inverte a cor
  function delta(cur, prev, upIsGood, points) {
    if (prev == null || (!points && Math.abs(prev) < 0.005)) return "";
    var v = points ? cur - prev : (cur - prev) / Math.abs(prev) * 100;
    var good = upIsGood === false ? v <= 0 : v >= 0;
    return '<div class="kpi-delta ' + (good ? "up" : "down") + '"><i class="fa-solid fa-caret-' + (v >= 0 ? "up" : "down") + '"></i> ' + Math.abs(v).toFixed(1).replace(".", ",") + (points ? " p.p." : "%") + '</div> ';
  }
  function row(label, value, opts) {
    opts = opts || {};
    var cls = opts.total ? "cx-total" : (opts.sub ? "cx-sub" : "");
    var vcls = value < -0.004 ? "text-danger" : (opts.good && value > 0 ? "text-success" : "");
    return '<tr class="' + cls + '"><td>' + label + (opts.note ? '<div class="small text-muted">' + opts.note + '</div>' : '') + '</td><td class="text-right text-num ' + vcls + '">' + signed(value) + '</td></tr>';
  }

  var lastAn = null, allPoints = false;
  function esc(v) { return Utils.escapeHtml(v == null ? "" : String(v)); }
  function pct(v, dd) { return CaixaAnalise.pct(v, dd); }
  function el(id) { return document.getElementById(id); }

  function renderKpis(an) {
    var d = an.cur, r = d.res, p = an.prev && an.prev.res, A = an.appt, Ap = an.apptPrev;
    var mp = r.receita ? r.margem / r.receita * 100 : 0, lp = r.receita ? r.lucro / r.receita * 100 : 0;
    var pmp = p && p.receita ? p.margem / p.receita * 100 : null;
    el("cx-kpis").innerHTML = [
      kpi("Receita", money(r.receita), "fa-arrow-trend-up", "#0eb8d9", "#dbf7fc", d.rec.count + " lançamento(s)", delta(r.receita, p && p.receita)),
      kpi("Margem do salão", money(r.margem), "fa-scissors", "#4a3aa7", "#ece8f8", pct(mp) + " da receita, após equipe e taxas", delta(mp, pmp, true, true)),
      kpi("Despesas do salão", money(r.despesas), "fa-arrow-trend-down", "#c23b3b", "#fbe6e6", pct(r.receita ? r.despesas / r.receita * 100 : 0) + " da receita", delta(r.despesas, p && p.despesas, false)),
      kpi("Lucro do salão", signed(r.lucro), "fa-sack-dollar", r.lucro >= 0 ? "#1baf7a" : "#c23b3b", r.lucro >= 0 ? "#e2f5ec" : "#fbe6e6", pct(lp) + " da receita", delta(r.lucro, p && p.lucro)),
      kpi("Saldo de caixa", signed(d.cash.saldo), "fa-wallet", "#4a3aa7", "#ece8f8", "entrou − saiu (realizado)", delta(d.cash.saldo, an.prev && an.prev.cash.saldo)),
      kpi("A pagar", money(round2(d.pend.noPeriodo + d.comm.aberto)), "fa-hourglass-half", "#b7791f", "#fdf2df", "despesas pendentes + comissões em aberto"),
      kpi("Ticket por visita", money(A.ticketVisit), "fa-receipt", "#6d5efc", "#ece9ff", A.visits + " visitas · " + A.conc.length + " serviços", delta(A.ticketVisit, Ap && Ap.ticketVisit)),
      kpi("Entrada por dia aberto", money(an.be.actualPerDay), "fa-calendar-day", an.be.perDay != null && an.be.actualPerDay < an.be.perDay ? "#c23b3b" : "#1baf7a", an.be.perDay != null && an.be.actualPerDay < an.be.perDay ? "#fbe6e6" : "#e2f5ec", an.be.perDay != null ? "precisa de " + money(an.be.perDay) + " para cobrir os custos" : an.workDays + " dias com movimento")
    ].join("");
  }

  var SEV = { alta: ["danger", "Agir já"], media: ["warning", "Discutir"], boa: ["success", "Funcionando"] };
  function table(head, rows, empty) {
    if (!rows.length) return '<div class="small text-muted" style="padding:14px;">' + (empty || "Sem dados no período.") + '</div>';
    return '<table class="data-table"><thead><tr>' + head.map(function (h) { return '<th' + (h[1] ? ' class="text-right"' : '') + '>' + h[0] + '</th>'; }).join("") + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c, i) { return '<td' + (head[i][1] ? ' class="text-right text-num"' : '') + '>' + c + '</td>'; }).join("") + '</tr>'; }).join("") + '</tbody></table>';
  }
  function sg(v) { return '<span class="' + (v < -0.004 ? "text-danger" : "") + '">' + signed(v) + '</span>'; }

  function renderAnalysis(an) {
    var d = an.cur, r = d.res;
    // pontos para discutir
    var act = an.points.filter(function (x) { return x.sev !== "boa"; }), good = an.points.filter(function (x) { return x.sev === "boa"; });
    el("cx-points").innerHTML = an.points.length ? act.concat(good).map(function (x, i) {
      return '<div class="cx-point ' + SEV[x.sev][0] + '"' + (i >= 8 && !allPoints ? ' style="display:none;"' : '') + '><div class="cx-point-main"><div class="cx-point-tag"><span class="badge badge-' + SEV[x.sev][0] + '">' + SEV[x.sev][1] + '</span> ' + esc(x.area) + '</div><b>' + esc(x.title) + '</b><p>' + esc(x.text) + '</p><p class="cx-do"><i class="fa-solid fa-arrow-right"></i> ' + esc(x.action) + (x.href ? ' <a href="' + x.href + '">Abrir</a>' : '') + '</p></div>' +
        (x.impact ? '<div class="cx-point-val"><span>em jogo</span><b class="text-num">' + money(x.impact) + '</b></div>' : '') + '</div>';
    }).join("") + (an.points.length > 8 ? '<button class="btn btn-ghost btn-sm" id="cx-more" style="margin-top:10px;">' + (allPoints ? "Mostrar só os principais" : "Ver todos os " + an.points.length + " pontos") + '</button>' : '') : '<div class="small text-muted">Sem movimento no período.</div>';
    if (el("cx-more")) el("cx-more").addEventListener("click", function () { allPoints = !allPoints; renderAnalysis(lastAn); });

    // de cada R$ 100
    var outros = 0, groups = [["Profissionais (comissões e gorjetas)", r.comissoes, "#4a3aa7"], ["Taxas de maquininha (salão)", r.taxasSalao, "#eda100"]];
    an.expenses.slice(0, 5).forEach(function (x, i) { groups.push([x.cat, x.value, ["#e34948", "#eb6834", "#2a78d6", "#e87ba4", "#008300"][i]]); });
    outros = an.expenses.slice(5).reduce(function (s, x) { return s + x.value; }, 0);
    if (outros > 0) groups.push(["Outras despesas", outros, "#8a8a92"]);
    groups.push([r.lucro >= 0 ? "Fica para o salão" : "Falta (prejuízo)", r.lucro, r.lucro >= 0 ? "#1baf7a" : "#c23b3b"]);
    // a parte da taxa que é do profissional já saiu do "devido": soma nele
    groups[0][1] = round2(r.comissoes + r.taxasProf);
    el("cx-per100").innerHTML = r.receita ? '<div class="cx-stack">' + groups.filter(function (g) { return g[1] > 0; }).map(function (g) { return '<span style="flex:' + (g[1] / r.receita * 100) + ' 0 0;background:' + g[2] + ';" title="' + esc(g[0]) + '"></span>'; }).join("") + '</div>' +
      '<table class="cx-tbl"><tbody>' + groups.map(function (g) { return '<tr><td><i class="cx-dot" style="background:' + g[2] + ';"></i>' + esc(g[0]) + '</td><td class="text-right text-num font-bold ' + (g[1] < 0 ? "text-danger" : "") + '">' + signed(g[1] / r.receita * 100) + '</td></tr>'; }).join("") + '</tbody></table>' : '<div class="small text-muted">Sem receita no período.</div>';

    // equilíbrio
    var be = an.be;
    el("cx-be").innerHTML = be.revenue != null ? '<div class="cx-pend" style="margin-top:0;">' +
      '<div><span>Custo fixo típico por mês</span><b>' + money(be.fixed) + '</b></div><div><span>Precisa faturar por mês</span><b>' + money(be.revenue) + '</b></div>' +
      '<div><span>Por dia aberto</span><b>' + money(be.perDay) + '</b></div><div><span>Ritmo atual por dia</span><b class="' + (be.actualPerDay < be.perDay ? "text-danger" : "text-success") + '">' + money(be.actualPerDay) + '</b></div></div>' +
      '<div style="margin-top:14px;"><div class="flex small" style="justify-content:space-between;margin-bottom:5px;"><span>Quanto do necessário o ritmo atual cobre</span><b>' + pct(be.coverPct, 0) + '</b></div><div class="progress-track"><div class="progress-fill" style="width:' + Math.min(100, be.coverPct) + '%;background:' + (be.coverPct < 100 ? "var(--color-danger)" : (be.coverPct < 115 ? "var(--color-warning)" : "var(--color-success)")) + ';"></div></div></div>' +
      '<p class="small text-muted" style="margin-top:12px;">De cada R$ 100 que entram, ' + money(be.contribPct) + ' sobram para pagar os custos fixos, já descontados equipe, taxas e produtos (base: ' + be.base.join(", ") + '; ' + be.daysPerMonth + ' dias abertos por mês).' + (an.checks.missing.length ? ' <b>Atenção:</b> há contas fixas sem lançamento em alguns meses.' : '') + '</p>'
      : '<div class="small text-muted">Ainda não há dados suficientes para calcular.</div>';

    // evolução
    var M = an.months;
    Charts.line({ container: el("cx-months-chart"), categories: M.map(function (x) { return x.label; }), height: 250, valueFormatter: money, emptyMessage: "Sem meses para comparar",
      series: [{ name: "Receita", color: Charts.palette[0], data: M.map(function (x) { return x.res.receita; }) }, { name: "Margem do salão", color: "#4a3aa7", data: M.map(function (x) { return x.res.margem; }) }, { name: "Despesas", color: "#e34948", data: M.map(function (x) { return x.res.despesas; }) }, { name: "Lucro", color: "#1baf7a", data: M.map(function (x) { return x.res.lucro; }) }] });
    el("cx-months").innerHTML = table([["Mês"], ["Receita", 1], ["Comissões", 1], ["Taxas (salão)", 1], ["Despesas", 1], ["Lucro", 1], ["Lucro %", 1], ["Serviços", 1], ["Ticket", 1]],
      M.slice().reverse().map(function (x) { return [x.label + (x.partial ? ' <span class="badge badge-gray">parcial</span>' : ''), money(x.res.receita), money(x.res.comissoes), money(x.res.taxasSalao), money(x.res.despesas), sg(x.res.lucro), pct(x.lucroPct), x.atend, money(x.ticket)]; }));
    el("cx-fixed").innerHTML = table([["Conta fixa"], ["Valor típico por mês", 1], ["Meses sem lançamento"]],
      an.fixed.map(function (f) { return [esc(f.cat), money(f.typical), f.missing.length ? '<span class="badge badge-danger">' + f.missing.join(", ") + '</span>' : '<span class="badge badge-success">em dia</span>']; }).concat(an.fixed.length ? [['<b>Total</b>', '<b>' + money(be.fixed) + '</b>', '']] : []));

    // equipe e serviços
    el("cx-team").innerHTML = table([["Profissional"], ["Receita", 1], ["Parte da receita", 1], ["Comissão e gorjeta", 1], ["Fica para o salão", 1], ["Margem", 1], ["Serviços", 1], ["Ticket", 1], ["Faltas / cancel.", 1]],
      an.team.map(function (x) { return [esc(x.name), money(x.receita), pct(r.receita ? x.receita / r.receita * 100 : 0), money(x.comissao), sg(x.margem), x.margemPct == null ? "-" : pct(x.margemPct), x.atend, money(x.ticket), x.faltas + " / " + x.cancel]; }));
    el("cx-services").innerHTML = table([["Serviço"], ["Qtd", 1], ["Receita", 1], ["Ticket", 1], ["Comissão", 1], ["Fica para o salão", 1], ["Margem", 1]],
      an.services.slice(0, 15).map(function (x) { return [esc(x.name), x.qtd, money(x.receita), money(x.ticket), money(x.comissao), sg(x.margem), x.margemPct == null ? "-" : pct(x.margemPct)]; }));
    var wdays = an.weekdays.filter(function (x) { return x.days; }); wdays = wdays.filter(function (x) { return x.i; }).concat(wdays.filter(function (x) { return !x.i; }));
    Charts.bar({ container: el("cx-weekday"), categories: wdays.map(function (x) { return x.name; }), series: [{ name: "Média por dia", color: Charts.palette[0], data: wdays.map(function (x) { return x.avg; }) }], height: 220, valueFormatter: money, emptyMessage: "Sem movimento" });
    Charts.bar({ container: el("cx-hours"), categories: an.hourly.map(function (x) { return x.h + "h"; }), series: [{ name: "Atendimentos", color: "#4a3aa7", data: an.hourly.map(function (x) { return x.n; }) }], height: 220, valueFormatter: function (v) { return v + " atendimento(s)"; }, emptyMessage: "Sem atendimentos" });
    var c = an.clients;
    el("cx-clients").innerHTML = '<div class="cx-pend" style="margin-top:0;"><div><span>Clientes atendidos</span><b>' + c.served + '</b></div><div><span>Novos</span><b>' + c.novos + (c.served ? ' <small>(' + pct(c.novos / c.served * 100, 0) + ')</small>' : '') + '</b></div><div><span>Que voltaram</span><b>' + c.retorno + '</b></div><div><span>Sem próximo horário</span><b class="' + (c.served && c.semRetorno / c.served > .6 ? "text-danger" : "") + '">' + c.semRetorno + '</b></div></div>';
    el("cx-pay").innerHTML = table([["Forma de pagamento"], ["Valor", 1], ["Parte", 1]], an.payments.map(function (x) { return [esc(x.name), money(x.value), pct(x.share)]; })) +
      '<div class="small text-muted" style="padding:10px 14px;">Dinheiro vivo: entraram ' + money(an.cashIn) + ' e saíram ' + money(an.cashOut) + ' em despesas pagas em dinheiro. A diferença (' + signed(an.cashIn - an.cashOut) + ') deve estar no cofre ou ter sido depositada.</div>';

    // despesas e perdas
    el("cx-exp").innerHTML = table([["Categoria"], ["No período", 1], ["% da receita", 1], ["Média anterior", 1], ["Diferença", 1]],
      an.expenses.map(function (x) { var hot = x.diff != null && x.diff > 200 && x.value > x.avg * 1.25; return [esc(x.cat) + (hot ? ' <span class="badge badge-danger">acima</span>' : ''), money(x.value), pct(x.share), x.avg == null ? "-" : money(x.avg), x.diff == null ? "-" : '<span class="' + (x.diff > 0 ? "text-danger" : "text-success") + '">' + (x.diff > 0 ? "+ " : "") + signed(x.diff) + '</span>']; })) +
      (an.comparedMonths.length ? '<div class="small text-muted" style="padding:10px 14px;">Média de ' + an.comparedMonths.join(", ") + (an.nMonths > 1 ? ', multiplicada por ' + an.nMonths + ' meses' : '') + '.</div>' : '');
    el("cx-topexp").innerHTML = table([["Despesa"], ["Data"], ["Valor", 1]], an.topExpenses.map(function (x) { return [esc(x.desc) + '<div class="small text-muted">' + esc(x.cat) + (x.status === "pendente" ? " · a pagar" : "") + '</div>', Utils.fmtDate(x.date), money(x.amount)]; }));
    el("cx-losses").innerHTML = table([["Onde o dinheiro escapa"], ["Qtd", 1], ["Valor", 1]], an.losses.map(function (x) { return [(x.href ? '<a href="' + x.href + '">' + x.label + '</a>' : x.label) + '<div class="small text-muted">' + x.note + '</div>', x.n == null ? "-" : x.n, money(x.value)]; }));

    renderRent(an);
    renderChecks(an);
  }

  // ---- Sala alugada: o que o salão ganha é o aluguel, não os atendimentos ----
  function renderRent(an) {
    var wrap = el("cx-rent-card");
    wrap.style.display = an.renters.length ? "" : "none";
    el("cx-rent").innerHTML = table([["Quem aluga"], ["Aluguel mensal", 1], ["Esperado no período", 1], ["Recebido", 1], ["Movimento próprio", 1], [""]], an.renters.map(function (x) {
      return [esc(x.name), x.monthly ? money(x.monthly) : '<a href="funcionarios.html">informar</a>', x.monthly ? money(x.expected) : "-", '<span class="' + (x.monthly && x.received < x.expected ? "text-danger" : "") + '">' + money(x.received) + '</span>', x.atend + " atend. · " + money(x.volume) + '<div class="small text-muted">fora da receita</div>', '<button class="btn btn-sm btn-primary" data-rent="' + x.id + '">Lançar aluguel</button>'];
    }));
    Utils.qsa("[data-rent]", el("cx-rent")).forEach(function (b) { b.addEventListener("click", function () { openRentModal(b.getAttribute("data-rent")); }); });
  }
  function openRentModal(empId) {
    var e = DB.get("employees", empId); if (!e) return;
    var today = Utils.todayISO();
    var box = Modal.open({
      title: "Lançar aluguel de sala", bodyHtml: '<div class="form-grid"><div class="form-field full"><label>Quem pagou</label><input type="text" value="' + esc(e.name) + '" disabled></div>' +
        '<div class="form-field"><label>Mês de referência *</label><input type="month" id="rn-ref" value="' + today.slice(0, 7) + '"></div><div class="form-field"><label>Data do recebimento *</label><input type="date" id="rn-date" value="' + today + '"></div>' +
        '<div class="form-field"><label>Valor (R$) *</label><input type="text" id="rn-amount"></div><div class="form-field"><label>Forma de pagamento</label><select id="rn-pay"><option>Pix</option><option>Dinheiro</option><option>Transferência</option></select></div></div>',
      footHtml: '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="rn-save">Lançar recebimento</button>'
    });
    Utils.wireMoneyMask(box.querySelector("#rn-amount"), Number(e.renterMonthlyRent) || 0);
    box.querySelector("#rn-save").addEventListener("click", function () {
      var ref = box.querySelector("#rn-ref").value, date = box.querySelector("#rn-date").value, amount = Utils.moneyMaskToFloat(box.querySelector("#rn-amount")) || 0;
      if (!ref || !date || !(amount > 0)) { Toast.show("Informe o mês, a data e o valor", "danger"); return; }
      if (DB.all("transactions").some(function (t) { return t.renterEmployeeId === empId && t.renterRef === ref; })) { Toast.show("O aluguel de " + ref.slice(5) + "/" + ref.slice(0, 4) + " já está lançado", "danger", 6000); return; }
      this.disabled = true;
      var cat = DB.findOne("categories", function (c) { return c.name === CaixaAnalise.RENT_CAT && c.type === "receita"; }) || DB.insert("categories", { name: CaixaAnalise.RENT_CAT, type: "receita", costCenterId: null, color: "#0f9aa8" });
      var cc = DB.findOne("costCenters", function (c) { return c.key === "operacional"; });
      DB.insert("transactions", { type: "receita", status: "pago", description: "Aluguel de sala " + ref.slice(5) + "/" + ref.slice(0, 4) + " - " + e.name, amount: round2(amount), date: date, categoryId: cat.id, costCenterId: cc ? cc.id : null, paymentMethod: box.querySelector("#rn-pay").value, installments: 1, renterEmployeeId: empId, renterRef: ref, reconciled: false });
      DB.log("Lançamento", "Lançou o aluguel de sala de " + e.name + " (" + ref.slice(5) + "/" + ref.slice(0, 4) + ", " + Utils.fmtMoney(amount) + ")");
      Modal.close(); Toast.show("Aluguel lançado como receita do salão", "success"); render();
    });
  }

  // ---- Conferência dos dados ----
  function renderChecks(an) {
    var c = an.checks, master = Utils.isMasterUser(), html = "";
    function block(ok, title, text, body) { html += '<div class="cx-check"><div><i class="fa-solid ' + (ok ? "fa-circle-check text-success" : "fa-circle-exclamation text-danger") + '"></i> <b>' + title + '</b><div class="small text-muted">' + text + '</div></div>' + (body || "") + '</div>'; }
    var cl = {}; DB.all("clients").forEach(function (x) { cl[x.id] = x.name; });
    block(!c.duplicates.length, c.duplicates.length ? c.duplicates.length + " receita(s) repetida(s): " + money(c.dupExcess) + " a mais" : "Nenhuma receita repetida", "Mesmo atendimento, descrição, valor, dia e forma de pagamento lançados mais de uma vez.",
      c.duplicates.length ? '<div class="table-wrap">' + table([["Receita"], ["Data"], ["Valor", 1], ["Vezes", 1], ["A mais", 1]], c.duplicates.map(function (g) { return [esc(g.keep.description), Utils.fmtDate(g.keep.date), money(g.keep.amount), g.extras.length + 1, money(g.excess)]; })) + '</div>' + (master ? '<button class="btn btn-primary btn-sm" id="cx-unify" style="margin-top:8px;">Unificar (manter uma de cada)</button>' : '') : "");
    var conf = c.over.map(function (o) { return [esc(cl[o.appt.clientId] || "-") + '<div class="small text-muted">' + o.txns.map(function (t) { return esc(t.description.split(" - ")[0]) + " " + money(t.amount) + " " + esc(t.paymentMethod || ""); }).join(" + ") + '</div>', Utils.fmtDate(o.appt.date), "Atendimento de " + money(o.appt.price) + " com " + money(o.total) + " de receita", money(o.excess)]; })
      .concat(c.orphans.map(function (t) { return [esc(t.description), Utils.fmtDate(t.date), t.isDeposit ? "Sinal de atendimento excluído" : "O atendimento foi excluído, a receita ficou", money(t.amount)]; }));
    block(!conf.length, conf.length ? conf.length + " receita(s) para conferir" : "Receitas batem com os atendimentos", "Podem estar certas: só quem estava no dia sabe. Se estiver errada, exclua em Lançamentos.", conf.length ? '<div class="table-wrap">' + table([["Cliente / receita"], ["Data"], ["Por quê"], ["Valor", 1]], conf) + '</div>' : "");
    block(!c.missing.length, c.missing.length ? "Contas fixas sem lançamento" : "Contas fixas lançadas em todos os meses", c.missing.length ? c.missing.map(function (f) { return esc(f.cat) + " (" + f.missing.join(", ") + ")"; }).join(" · ") : "Meses fechados desde o início do uso.");
    block(c.bankLines > 0, c.bankLines ? c.bankLines + " linhas de extrato importadas" : "Nenhum extrato bancário no período", 'Sem o extrato não dá para garantir que o saldo do sistema é o do banco. <a href="conciliacao.html">Importar</a>');
    block(!(c.estimatedFee > 0), c.estimatedFee > 0 ? money(c.estimatedFee) + " de taxas estimadas" : "Taxas com maquininha identificada", "Vendas em cartão sem maquininha conhecida usam a taxa média.");
    el("cx-checks").innerHTML = html;
    var u = el("cx-unify");
    if (u) u.addEventListener("click", function () {
      Modal.confirm({ title: "Unificar receitas repetidas", confirmLabel: "Unificar", message: "Fica uma receita de cada e as " + c.duplicates.reduce(function (s, g) { return s + g.extras.length; }, 0) + " repetidas (" + money(c.dupExcess) + ") saem dos cálculos. Elas ficam guardadas em Lançamentos → Anulados e podem ser restauradas.", onConfirm: function () { unify(c.duplicates); render(); } });
    });
  }
  function unify(groups) {
    var n = 0;
    DB.batch(function () {
      groups.forEach(function (g) {
        var done = g.extras.filter(function (t) { return DB.voidTransaction(t.id, "Receita repetida do mesmo atendimento"); }).length;
        n += done;
        if (done) DB.log("Lançamento", "Unificou receita repetida: \"" + g.keep.description + "\" (" + Utils.fmtDate(g.keep.date) + ", " + Utils.fmtMoney(g.keep.amount) + ") — anulou " + done + " repetição(ões)", { refId: g.keep.id });
      });
    });
    Toast.show(n + " receita(s) repetida(s) anulada(s)", "success");
    return n;
  }

  function render() {
    var range = pf.getRange();
    var an = CaixaAnalise.build(range);
    lastAn = an;
    var d = an.cur, r = d.res;
    document.getElementById("cx-sub").textContent = Utils.fmtDate(an.range.start) + " a " + Utils.fmtDate(an.range.end) + (an.prevRange ? " · comparado com " + Utils.fmtDate(an.prevRange.start) + " a " + Utils.fmtDate(an.prevRange.end) + " (" + an.prevRange.label + ")" : "");
    renderKpis(an);
    renderAnalysis(an);

    // ---- Resultado ----
    var catRows = Object.keys(d.desp.byCat).sort(function (a, b) { return d.desp.byCat[b] - d.desp.byCat[a]; }).map(function (c) {
      return row(Utils.escapeHtml(c), -d.desp.byCat[c], { sub: true });
    }).join("");
    document.getElementById("cx-result").innerHTML =
      '<table class="cx-tbl"><tbody>' +
      row("Receitas do período", r.receita, { note: "Serviços " + money(d.rec.servicos) + " · Produtos " + money(d.rec.produtos) + " · Gorjetas " + money(d.rec.gorjetas) + (d.rec.outras > 0.004 ? " · Outras " + money(d.rec.outras) : "") }) +
      row("(−) Taxas de maquininha", -r.taxas, { note: (r.taxasProf > 0.004 ? "dessas, " + money(r.taxasProf) + " são descontadas da comissão dos profissionais (já abatidas na linha de baixo); o salão arca com " + money(r.taxasSalao) : "pagas pelo salão") + (d.fees.estimated > 0.004 ? " · " + money(d.fees.estimated) + " estimadas (vendas sem maquininha conhecida)" : "") }) +
      row("(−) Comissões e gorjetas dos profissionais", -r.comissoes, { note: "devido no Comissionamento, já com os descontos de cada profissional" + (d.comm.error ? " · não foi possível calcular" : "") }) +
      row("= Margem do salão", r.margem, { total: true, good: true }) +
      row("(−) Despesas do salão", -r.despesas, { note: "lançamentos de despesa do período (pagos e a pagar), sem Comissões/Gorjetas" }) +
      catRows +
      row("= Lucro do caixa do salão", r.lucro, { total: true, good: true }) +
      '</tbody></table>';

    // ---- Fluxo de caixa ----
    var c = d.cash;
    document.getElementById("cx-cash").innerHTML =
      '<table class="cx-tbl"><tbody>' +
      row("Entradas recebidas", c.entradas) +
      row("(−) Taxas de maquininha", -c.taxas) +
      row("= Entradas líquidas", c.entradasLiq, { total: true }) +
      row("(−) Saídas pagas", -c.saidas, { note: "todas as despesas pagas, inclusive " + money(d.desp.comissoesPagas) + " de comissões/gorjetas pagas" }) +
      row("= Saldo do período", c.saldo, { total: true, good: true }) +
      '</tbody></table>' +
      '<div class="cx-pend"><div><span>A pagar no período</span><b>' + money(d.pend.noPeriodo) + '</b></div>' +
      '<div><span>Comissões em aberto</span><b>' + money(d.comm.aberto) + '</b></div>' +
      '<div><span>Vencidas (até hoje)</span><b class="' + (d.pend.vencidas > 0.004 ? "text-danger" : "") + '">' + money(d.pend.vencidas) + '</b></div>' +
      '<div><span>Próximos 30 dias</span><b>' + money(d.pend.proximos30) + '</b></div></div>';

    var flow = c.flow;
    Charts.line({
      container: document.getElementById("cx-chart"),
      categories: flow.map(function (x) { return Utils.fmtDate(x.date).slice(0, 5); }),
      series: [
        { name: "Entradas líquidas", color: Charts.palette[2], data: flow.map(function (x) { return x.inNet; }) },
        { name: "Saídas", color: Charts.palette[7], data: flow.map(function (x) { return x.out; }) },
        { name: "Saldo acumulado", color: Charts.palette[0], data: flow.map(function (x) { return x.saldo; }) }
      ],
      height: 260,
      valueFormatter: function (v) { return Utils.fmtMoney(v); },
      emptyMessage: "Sem movimento no período"
    });

    var tbl = document.getElementById("cx-daily");
    if (!flow.length) { Utils.emptyTable(tbl, "fa-wallet", "Sem movimento no período"); }
    else {
      tbl.innerHTML = '<thead><tr><th>Dia</th><th class="text-right">Entradas</th><th class="text-right">Taxas</th><th class="text-right">Saídas</th><th class="text-right">Resultado do dia</th><th class="text-right">Saldo acumulado</th></tr></thead><tbody>' +
        flow.slice().reverse().map(function (x) {
          return '<tr><td>' + Utils.fmtDate(x.date) + '</td><td class="text-right text-num">' + money(x.inGross) + '</td><td class="text-right text-num text-danger">' + (x.fee > 0.004 ? "- " + money(x.fee) : "-") + '</td>' +
            '<td class="text-right text-num text-danger">' + (x.out > 0.004 ? "- " + money(x.out) : "-") + '</td>' +
            '<td class="text-right text-num ' + (x.net < 0 ? "text-danger" : "text-success") + '">' + signed(x.net) + '</td>' +
            '<td class="text-right text-num font-bold">' + signed(x.saldo) + '</td></tr>';
        }).join("") + '</tbody>';
    }

    var mt = document.getElementById("cx-fees");
    var names = Object.keys(d.fees.byMachine).sort(function (a, b) { return d.fees.byMachine[b] - d.fees.byMachine[a]; });
    mt.innerHTML = names.length ? '<table class="cx-tbl"><tbody>' + names.map(function (n) { return row(Utils.escapeHtml(n), -round2(d.fees.byMachine[n])); }).join("") +
      row("Total de taxas", -r.taxas, { total: true }) + row("Parte dos profissionais", r.taxasProf) + row("Parte do salão", -r.taxasSalao, { total: true }) + '</tbody></table>'
      : '<div class="small text-muted">Nenhuma taxa de maquininha no período.</div>';
  }

  window.CaixaSalao = { compute: compute, feeInfo: feeInfo };
})();
