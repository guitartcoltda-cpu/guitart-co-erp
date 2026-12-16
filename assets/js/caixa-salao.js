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
        comm.rows.push({ name: r.employee.name, devido: r.devido, aberto: Math.max(0, r.saldo) });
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

  function kpi(label, value, icon, color, bg, sub) {
    return '<div class="kpi-card"><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + '</div><div class="kpi-value">' + value + '</div>' + (sub ? '<div class="kpi-delta" style="color:var(--gray-500);">' + sub + '</div>' : '') + '</div>';
  }
  function row(label, value, opts) {
    opts = opts || {};
    var cls = opts.total ? "cx-total" : (opts.sub ? "cx-sub" : "");
    var vcls = value < -0.004 ? "text-danger" : (opts.good && value > 0 ? "text-success" : "");
    return '<tr class="' + cls + '"><td>' + label + (opts.note ? '<div class="small text-muted">' + opts.note + '</div>' : '') + '</td><td class="text-right text-num ' + vcls + '">' + signed(value) + '</td></tr>';
  }

  function render() {
    var range = pf.getRange();
    var d = compute(range);
    var r = d.res;
    document.getElementById("cx-sub").textContent = Utils.fmtDate(range.start) + " a " + Utils.fmtDate(range.end);
    document.getElementById("cx-kpis").innerHTML = [
      kpi("Receita do período", money(r.receita), "fa-arrow-trend-up", "#0eb8d9", "#dbf7fc", d.rec.count + " lançamento(s)"),
      kpi("Lucro do salão", money(r.lucro), "fa-sack-dollar", r.lucro >= 0 ? "#1baf7a" : "#c23b3b", r.lucro >= 0 ? "#e2f5ec" : "#fbe6e6", "depois de profissionais, taxas e despesas"),
      kpi("Saldo de caixa do período", money(d.cash.saldo), "fa-wallet", "#4a3aa7", "#ece8f8", "entrou − saiu (realizado)"),
      kpi("A pagar", money(round2(d.pend.noPeriodo + d.comm.aberto)), "fa-hourglass-half", "#b7791f", "#fdf2df", "despesas pendentes + comissões em aberto")
    ].join("");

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

  window.CaixaSalao = { compute: compute };
})();
