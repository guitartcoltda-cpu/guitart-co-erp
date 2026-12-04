/* ============================================================
   Dashboard — Ranking de Clientes e indicadores (04/12/2026)
   Pedido do João: ranking dos clientes que mais gastam no salão,
   analisando toda a movimentação de cada cliente, e KPIs.

   O que conta como "gasto" do cliente (no período escolhido no topo do
   Dashboard):
   - Receitas PAGAS vinculadas ao cliente em Lançamentos (serviços,
     produtos e pacotes), exatamente o que entrou no caixa. Gorjeta fica
     de fora (é repassada 100% ao profissional) e aparece à parte.
   - Histórico importado (antes do sistema, 29/08/2026): atendimentos
     concluídos que vieram da planilha antiga não têm lançamento
     financeiro; entram pelo valor do serviço. Atendimentos do sistema sem
     lançamento (sessão de pacote já pago, Parceria) NÃO entram, para não
     contar duas vezes nem contar o que o cliente não pagou.
   Visitas = dias diferentes em que o cliente foi atendido ou pagou algo.
   ============================================================ */
(function (global) {
  "use strict";

  var KIND_LABEL = { servico: "Serviço", produto: "Produto", pacote: "Pacote", historico: "Histórico importado" };
  var showAll = false;
  var lastData = null;

  function round2(n) { return Math.round(n * 100) / 100; }

  // Movimentação de todos os clientes (todas as datas): eventos de gasto e dias de visita.
  function movements() {
    var cats = {};
    DB.all("categories").forEach(function (c) { cats[c.id] = c; });
    var tx = DB.all("transactions").filter(function (t) { return t.type === "receita" && t.clientId; });
    var apptWithTx = {};
    tx.forEach(function (t) { if (t.appointmentId) apptWithTx[t.appointmentId] = true; });
    var events = [], tips = [];
    tx.forEach(function (t) {
      if (t.status !== "pago") return;
      if (t.isTip) { tips.push({ clientId: t.clientId, date: t.date, amount: Number(t.amount) || 0, employeeId: t.employeeId }); return; }
      var cat = cats[t.categoryId];
      var kind = t.productId ? "produto" : (cat && /pacote/i.test(cat.name) ? "pacote" : (cat && /produto/i.test(cat.name) ? "produto" : "servico"));
      events.push({ clientId: t.clientId, date: t.date, amount: Number(t.amount) || 0, kind: kind, txn: t, appointmentId: t.appointmentId || null });
    });
    var visitDays = {}; // clientId -> { date: true }
    var appts = [];      // atendimentos concluídos { clientId, date } (KPI "Clientes Atendidos")
    DB.all("appointments").forEach(function (a) {
      if (a.status !== "concluido" || !a.clientId || !a.date) return;
      appts.push({ clientId: a.clientId, date: a.date });
      (visitDays[a.clientId] || (visitDays[a.clientId] = {}))[a.date] = true;
      if (a._importBatch && !apptWithTx[a.id] && !(Utils.isParceriaAppt && Utils.isParceriaAppt(a))) {
        var price = Number(a.price) || 0;
        if (price > 0) events.push({ clientId: a.clientId, date: a.date, amount: price, kind: "historico", appt: a, appointmentId: a.id });
      }
    });
    events.forEach(function (ev) { (visitDays[ev.clientId] || (visitDays[ev.clientId] = {}))[ev.date] = true; });
    var firstSeen = {};
    Object.keys(visitDays).forEach(function (cid) { firstSeen[cid] = Object.keys(visitDays[cid]).sort()[0]; });
    var everServed = {}, todayIso = Utils.todayISO();
    // ignora atendimento "concluído" com data futura (lançamento errado)
    appts.forEach(function (a) { if (a.date <= todayIso) everServed[a.clientId] = true; });
    return { events: events, tips: tips, visitDays: visitDays, firstSeen: firstSeen, appts: appts, everServed: Object.keys(everServed).length };
  }

  function summarize(range, M) {
    var by = {};
    function row(cid) {
      return by[cid] || (by[cid] = { clientId: cid, total: 0, servico: 0, produto: 0, pacote: 0, historico: 0, tips: 0, visits: 0, lastVisit: "", events: [] });
    }
    M.events.forEach(function (ev) {
      if (ev.date < range.start || ev.date > range.end) return;
      var r = row(ev.clientId);
      r.total += ev.amount; r[ev.kind] += ev.amount; r.events.push(ev);
    });
    M.tips.forEach(function (t) { if (t.date >= range.start && t.date <= range.end) row(t.clientId).tips += t.amount; });
    Object.keys(M.visitDays).forEach(function (cid) {
      var days = Object.keys(M.visitDays[cid]).filter(function (d) { return d >= range.start && d <= range.end; });
      if (!days.length) return;
      var r = row(cid);
      r.visits = days.length;
      r.lastVisit = days.sort()[days.length - 1];
    });
    var rows = Object.keys(by).map(function (k) { return by[k]; }).filter(function (r) { return r.visits > 0 || r.total > 0; });
    // Clientes que realizaram atendimento (04/12/2026): só atendimentos
    // CONCLUÍDOS no período (qualquer forma de pagamento, inclusive pacote e
    // Parceria) — diferente de "Clientes Ativos", que também conta quem só
    // comprou produto ou pagou algo sem atendimento.
    var servedSet = {}, apptCount = 0;
    M.appts.forEach(function (a) { if (a.date >= range.start && a.date <= range.end) { servedSet[a.clientId] = true; apptCount++; } });
    var servedCount = Object.keys(servedSet).length;
    rows.forEach(function (r) {
      ["total", "servico", "produto", "pacote", "historico", "tips"].forEach(function (f) { r[f] = round2(r[f]); });
      r.ticket = r.visits ? round2(r.total / r.visits) : 0;
      r.isNew = M.firstSeen[r.clientId] >= range.start && M.firstSeen[r.clientId] <= range.end;
    });
    rows.sort(function (a, b) { return b.total - a.total || b.visits - a.visits; });
    var total = round2(rows.reduce(function (s, r) { return s + r.total; }, 0));
    var clientsCount = rows.length;
    var visits = rows.reduce(function (s, r) { return s + r.visits; }, 0);
    var top10 = round2(rows.slice(0, 10).reduce(function (s, r) { return s + r.total; }, 0));
    return {
      rows: rows, total: total, clients: clientsCount, visits: visits,
      newClients: rows.filter(function (r) { return r.isNew; }).length,
      avgSpend: clientsCount ? round2(total / clientsCount) : 0,
      avgVisits: clientsCount ? Math.round((visits / clientsCount) * 10) / 10 : 0,
      top10Share: total > 0 ? Math.round((top10 / total) * 1000) / 10 : 0,
      historico: round2(rows.reduce(function (s, r) { return s + r.historico; }, 0)),
      servedClients: servedCount, apptCount: apptCount, everServed: M.everServed
    };
  }

  function compute(range) {
    var M = movements();
    var cur = summarize(range, M);
    var span = Utils.daysBetween(range.start, range.end) + 1;
    var prevEnd = Utils.addDays(range.start, -1);
    var prev = summarize({ start: Utils.addDays(prevEnd, -(span - 1)), end: prevEnd }, M);
    return { range: range, cur: cur, prev: prev };
  }

  function delta(cur, prev) {
    if (Math.abs(prev) < 0.01) return '<div class="kpi-delta text-muted" style="color:var(--gray-500);">Sem dados no período anterior</div>';
    var d = Math.max(-999, Math.min(999, ((cur - prev) / Math.abs(prev)) * 100));
    return '<div class="kpi-delta ' + (d >= 0 ? "up" : "down") + '"><i class="fa-solid fa-caret-' + (d >= 0 ? "up" : "down") + '"></i> ' + Math.abs(d).toFixed(1) + '% vs período anterior</div>';
  }
  function kpi(label, value, sub, icon, color, bg, tip) {
    var info = tip ? '<i class="fa-solid fa-circle-info kpi-info-icon" title="' + Utils.escapeHtml(tip) + '"></i>' : "";
    return '<div class="kpi-card"><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + info + '</div><div class="kpi-value">' + value + '</div>' + sub + '</div>';
  }
  function plain(sub) { return '<div class="kpi-delta text-muted" style="color:var(--gray-500);">' + sub + '</div>'; }

  function clientName(cid) {
    var c = DB.get("clients", cid);
    return c ? c.name : "Cliente removido";
  }

  function render(range) {
    var kpiEl = document.getElementById("cli-kpi-grid");
    var tblEl = document.getElementById("tbl-top-clients");
    if (!kpiEl || !tblEl) return;
    var data = compute(range);
    lastData = data;
    var c = data.cur, p = data.prev;
    var top = c.rows[0];
    kpiEl.innerHTML = [
      kpi("Clientes Atendidos", String(c.servedClients), delta(c.servedClients, p.servedClients) +
          plain(c.apptCount + " atendimento(s) concluído(s) · " + c.everServed + " cliente(s) já atendidos no salão"),
        "fa-user-check", "#1f3a5f", "#e3e9f2", "Clientes diferentes que realizaram pelo menos um atendimento concluído no período (inclui sessões de pacote e Parceria). Abaixo: quantos atendimentos foram concluídos no período e quantos clientes o salão já atendeu desde o início dos registros."),
      kpi("Clientes Ativos", String(c.clients), delta(c.clients, p.clients) + plain(c.newClients + " novo(s) · " + (c.clients - c.newClients) + " recorrente(s)"),
        "fa-users", "#0eb8d9", "#dbf7fc", "Clientes diferentes que foram atendidos OU pagaram algo no período (ex.: compra de produto ou pacote). Novo = primeira visita ao salão dentro do período."),
      kpi("Gasto Médio por Cliente", Utils.fmtMoney(c.avgSpend), delta(c.avgSpend, p.avgSpend),
        "fa-sack-dollar", "#1baf7a", "#e2f5ec", "Total gasto pelos clientes no período ÷ número de clientes atendidos. Inclui serviços, produtos e pacotes pagos; não inclui gorjetas."),
      kpi("Frequência Média", String(c.avgVisits).replace(".", ",") + " visita(s)", plain(c.visits + " visita(s) no período"),
        "fa-repeat", "#6d5efc", "#ece9ff", "Quantas vezes, em média, cada cliente veio ao salão no período (dias diferentes)."),
      kpi("Concentração Top 10", c.top10Share.toFixed(1).replace(".", ",") + "%", plain("da receita de clientes vem dos 10 maiores"),
        "fa-ranking-star", "#b7791f", "#fdf2df", "Quanto do total gasto pelos clientes no período veio dos 10 que mais gastaram. Quanto maior, mais o salão depende desses clientes."),
      kpi("Maior Cliente", top ? Utils.fmtMoney(top.total) : "-", plain(top ? Utils.escapeHtml(clientName(top.clientId)) + " · " + top.visits + " visita(s)" : "sem movimento no período"),
        "fa-crown", "#c23b3b", "#fbe6e6")
    ].join("");

    var sub = document.getElementById("cli-rank-sub");
    if (sub) sub.textContent = Utils.fmtDate(range.start) + " – " + Utils.fmtDate(range.end) + " · " + c.clients + " cliente(s) · total " + Utils.fmtMoney(c.total) +
      (c.historico > 0 ? " (inclui " + Utils.fmtMoney(c.historico) + " de histórico importado)" : "");

    if (!c.rows.length) {
      Utils.emptyTable(tblEl, "fa-users", "Nenhum cliente com movimento no período");
      var mb0 = document.getElementById("cli-rank-more"); if (mb0) mb0.style.display = "none";
      return;
    }
    var limit = showAll ? 50 : 10;
    var shown = c.rows.slice(0, limit);
    var medal = ["#d4a017", "#9aa4b1", "#b87333"];
    tblEl.innerHTML = '<thead><tr><th style="width:44px;">#</th><th>Cliente</th><th class="text-right">Total gasto</th><th class="text-right">% do total</th>' +
      '<th class="text-right">Visitas</th><th class="text-right">Ticket por visita</th><th class="text-right">Serviços</th><th class="text-right">Produtos / Pacotes</th><th>Última visita</th><th></th></tr></thead><tbody>' +
      shown.map(function (r, i) {
        var pos = i < 3 ? '<i class="fa-solid fa-medal" style="color:' + medal[i] + ';" title="' + (i + 1) + 'º lugar"></i>' : (i + 1) + "º";
        var share = c.total > 0 ? (r.total / c.total) * 100 : 0;
        var servicos = round2(r.servico + r.historico);
        var outros = round2(r.produto + r.pacote);
        return '<tr class="cli-rank-row" data-client="' + r.clientId + '" style="cursor:pointer;" title="Ver a movimentação deste cliente no período">' +
          '<td class="text-center font-bold">' + pos + '</td>' +
          '<td><div class="font-bold">' + Utils.escapeHtml(clientName(r.clientId)) + '</div>' +
            (r.isNew ? '<span class="badge badge-info">Novo</span> ' : '') +
            (r.historico > 0 ? '<span class="small text-muted" title="Parte do valor vem do histórico importado (antes do sistema)">inclui histórico</span>' : '') + '</td>' +
          '<td class="text-right text-num font-bold">' + Utils.fmtMoney(r.total) + '</td>' +
          '<td class="text-right text-num">' + share.toFixed(1).replace(".", ",") + '%<div class="progress-track" style="height:4px;margin-top:4px;"><div class="progress-fill" style="width:' + Math.min(100, share * 3) + '%;"></div></div></td>' +
          '<td class="text-right text-num">' + r.visits + '</td>' +
          '<td class="text-right text-num">' + Utils.fmtMoney(r.ticket) + '</td>' +
          '<td class="text-right text-num">' + Utils.fmtMoney(servicos) + '</td>' +
          '<td class="text-right text-num">' + (outros > 0 ? Utils.fmtMoney(outros) : "-") + '</td>' +
          '<td>' + (r.lastVisit ? Utils.fmtDate(r.lastVisit) : "-") + '</td>' +
          '<td><button type="button" class="btn btn-sm btn-ghost" data-client-detail="' + r.clientId + '">Extrato</button></td>' +
          '</tr>';
      }).join("") + '</tbody>';
    var more = document.getElementById("cli-rank-more");
    if (more) {
      more.style.display = c.rows.length > 10 ? "" : "none";
      more.textContent = showAll ? "Ver só o Top 10" : "Ver Top 50";
    }
    Utils.qsa(".cli-rank-row", tblEl).forEach(function (tr) {
      tr.addEventListener("click", function () { openClientDetail(tr.getAttribute("data-client")); });
    });
  }

  // Extrato do cliente no período: cada lançamento pago (com serviço e
  // profissional quando vem de um atendimento) e os atendimentos do
  // histórico importado.
  function openClientDetail(cid) {
    if (!lastData) return;
    var r = lastData.cur.rows.find(function (x) { return x.clientId === cid; });
    if (!r) return;
    var services = {}, emps = {};
    DB.all("services").forEach(function (s) { services[s.id] = s.name; });
    DB.all("employees").forEach(function (e) { emps[e.id] = e.name; });
    var evs = r.events.slice().sort(function (a, b) { return b.date.localeCompare(a.date); });
    var rowsHtml = evs.map(function (ev) {
      var appt = ev.appt || (ev.appointmentId ? DB.get("appointments", ev.appointmentId) : null);
      var desc = ev.txn ? (ev.txn.description || "-") : (appt && services[appt.serviceId] ? services[appt.serviceId] : "Atendimento");
      var prof = appt && emps[appt.employeeId] ? emps[appt.employeeId] : (ev.txn && ev.txn.employeeId && emps[ev.txn.employeeId] ? emps[ev.txn.employeeId] : "-");
      return '<tr><td>' + Utils.fmtDate(ev.date) + '</td><td>' + Utils.escapeHtml(desc) + '</td><td>' + Utils.escapeHtml(prof) + '</td>' +
        '<td>' + KIND_LABEL[ev.kind] + (ev.txn && ev.txn.paymentMethod ? ' <span class="small text-muted">· ' + Utils.escapeHtml(ev.txn.paymentMethod) + '</span>' : '') + '</td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(ev.amount) + '</td></tr>';
    }).join("");
    var body = '<div class="flex gap-12 mb-16" style="flex-wrap:wrap;">' +
      '<div><div class="small text-muted">Total gasto</div><div class="font-bold">' + Utils.fmtMoney(r.total) + '</div></div>' +
      '<div><div class="small text-muted">Visitas</div><div class="font-bold">' + r.visits + '</div></div>' +
      '<div><div class="small text-muted">Ticket por visita</div><div class="font-bold">' + Utils.fmtMoney(r.ticket) + '</div></div>' +
      (r.tips > 0 ? '<div><div class="small text-muted">Gorjetas (fora do total)</div><div class="font-bold">' + Utils.fmtMoney(r.tips) + '</div></div>' : '') +
      '</div>' +
      (evs.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th>Data</th><th>Descrição</th><th>Profissional</th><th>Tipo</th><th class="text-right">Valor</th></tr></thead><tbody>' + rowsHtml + '</tbody></table></div>'
        : '<div class="small text-muted">Atendido(a) no período sem valor pago registrado (ex.: sessão de pacote já pago ou Parceria).</div>');
    Modal.open({ title: clientName(cid) + " — " + Utils.fmtDate(lastData.range.start) + " a " + Utils.fmtDate(lastData.range.end), wide: true, bodyHtml: body, footHtml: '<button class="btn btn-secondary" data-close-modal>Fechar</button>' });
  }

  function exportCsv() {
    if (!lastData) return;
    var head = ["Posição", "Cliente", "Total gasto", "% do total", "Visitas", "Ticket por visita", "Serviços", "Produtos", "Pacotes", "Histórico importado", "Gorjetas", "Última visita", "Novo no período"];
    var tot = lastData.cur.total;
    var lines = lastData.cur.rows.map(function (r, i) {
      var n = function (v) { return String(v).replace(".", ","); };
      return [i + 1, clientName(r.clientId), n(r.total), n(tot > 0 ? round2(r.total / tot * 100) : 0), r.visits, n(r.ticket), n(r.servico), n(r.produto), n(r.pacote), n(r.historico), n(r.tips), r.lastVisit, r.isNew ? "Sim" : "Não"];
    });
    var csv = [head].concat(lines).map(function (l) { return l.map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(";"); }).join("\n");
    Utils.downloadFile("ranking_clientes_" + lastData.range.start + "_a_" + lastData.range.end + ".csv", "﻿" + csv, "text/csv;charset=utf-8");
  }

  function wire(getRange) {
    var more = document.getElementById("cli-rank-more");
    if (more) more.addEventListener("click", function () { showAll = !showAll; render(getRange()); });
    var exp = document.getElementById("cli-rank-export");
    if (exp) exp.addEventListener("click", exportCsv);
  }

  global.DashClientes = { compute: compute, render: render, wire: wire, openClientDetail: openClientDetail };
})(window);
