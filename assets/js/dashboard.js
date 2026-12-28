(function () {
  "use strict";

  document.addEventListener("DOMContentLoaded", function () {
    DB.ready.then(function () { setTimeout(init, 0); });
  });

  function init() {
    var pfCtrl = PeriodFilter.mount(document.getElementById("dash-period-filter"), {
      defaultPreset: "mes",
      label: "Período",
      onChange: function (range) { renderDashboard(range); }
    });
    // Ranking de Clientes (04/12/2026) — ver assets/js/dashboard-clientes.js.
    if (window.DashClientes) DashClientes.wire(function () { return pfCtrl.getRange(); });
    renderDashboard(pfCtrl.getRange());
    // Atualização ao vivo (ver LiveRefresh em layout.js).
    if (window.LiveRefresh) window.LiveRefresh.register(function () { renderDashboard(pfCtrl.getRange()); }, { hot: ["transactions", "appointments"], cold: ["employees", "clients", "products", "categories", "services"] });
  }

  function renderDashboard(range) {
    var today = Utils.todayISO();

    var transactions = DB.all("transactions");
    var employees = DB.all("employees");
    var clients = DB.all("clients");
    var products = DB.all("products");
    var appointments = DB.all("appointments");
    var categories = DB.all("categories");
    var services = DB.all("services");

    // previous period of equal length, immediately preceding the selected
    // range — used to compute the "vs período anterior" deltas below.
    var spanDays = Utils.daysBetween(range.start, range.end) + 1;
    var prevEnd = Utils.addDays(range.start, -1);
    var prevStart = Utils.addDays(prevEnd, -(spanDays - 1));
    var prevRange = { start: prevStart, end: prevEnd };

    function inRange(t, r) { return t.date >= r.start && t.date <= r.end; }
    function byType(r, type) { return transactions.filter(function (t) { return t.type === type && inRange(t, r); }); }

    var revenueThis = sum(byType(range, "receita"));
    var expenseThis = sum(byType(range, "despesa"));
    var revenuePrev = sum(byType(prevRange, "receita"));
    var expensePrev = sum(byType(prevRange, "despesa"));
    var saldoThis = revenueThis - expenseThis;
    var saldoPrev = revenuePrev - expensePrev;

    // BUG CORRIGIDO (18/09/2026): o card e o texto do modal de detalhe
    // sempre descreveram "Ticket Médio" como "receita de SERVIÇOS
    // concluídos ÷ nº de atendimentos concluídos" (ver bodyHtml abaixo,
    // que inclusive lista o preço de cada atendimento), mas o cálculo
    // usava `revenueThis` — a receita TOTAL do período, que também inclui
    // venda de produto no balcão e outros lançamentos de receita sem
    // relação com atendimento nenhum. Num período com vendas de produto
    // relevantes, isso inflava o Ticket Médio exibido, contrariando a
    // própria definição da tela. Corrigido para somar o preço só dos
    // atendimentos concluídos no período (o mesmo valor já listado na
    // tabela de detalhe), batendo com o que a tela sempre disse calcular.
    // BUG CORRIGIDO (19/09/2026): atendimentos com forma de pagamento
    // "Parceria" (cliente não paga nada) continuavam entrando aqui com o
    // preço base do serviço, inflando o Ticket Médio com receita que nunca
    // existiu de verdade — mesma família do bug de comissionamento
    // corrigido nesta rodada (ver comissoes.js). Excluídos tanto do
    // numerador (soma) quanto do divisor (contagem de atendimentos).
    var concludedInRange = appointments.filter(function (a) { return inRange(a, range) && a.status === "concluido" && !Utils.isParceriaAppt(a) && !Utils.isRenterAppt(a); });
    var serviceRevenueInRange = concludedInRange.reduce(function (s, a) { return s + (a.price || 0); }, 0);
    var ticketMedio = concludedInRange.length ? serviceRevenueInRange / concludedInRange.length : 0;

    var pendentes = transactions.filter(function (t) { return t.type === "despesa" && t.status === "pendente" && inRange(t, range); });
    var pendenteAmount = sum(pendentes);

    var lowStock = products.filter(function (p) { return p.currentStock <= p.minStock; });

    // KPI cards
    var dRevenue = pctDelta(revenueThis, revenuePrev);
    var dExpense = pctDelta(expenseThis, expensePrev, true);
    var dSaldo = pctDelta(saldoThis, saldoPrev);
    var kpis = [
      { key: "receita", label: "Receita do Período", value: Utils.fmtMoney(revenueThis), delta: dRevenue, icon: "fa-arrow-trend-up", color: "#1baf7a", bg: "#e2f5ec" },
      { key: "despesa", label: "Despesas do Período", value: Utils.fmtMoney(expenseThis), delta: dExpense, icon: "fa-arrow-trend-down", color: "#c23b3b", bg: "#fbe6e6" },
      { key: "saldo", label: "Saldo do Período", value: Utils.fmtMoney(saldoThis), delta: dSaldo, icon: "fa-scale-balanced", color: "#0eb8d9", bg: "#dbf7fc" },
      { key: "ticket", label: "Ticket Médio", value: Utils.fmtMoney(ticketMedio), sub: concludedInRange.length + " atendimento(s)", icon: "fa-receipt", color: "#6d5efc", bg: "#ece9ff" },
      { key: "pendentes", label: "Despesas Pendentes", value: Utils.fmtMoney(pendenteAmount), sub: pendentes.length + " lançamento(s)", icon: "fa-hourglass-half", color: "#b7791f", bg: "#fdf2df" },
      { key: "estoque", label: "Estoque Baixo", value: String(lowStock.length), sub: "produto(s) no mínimo ou abaixo", icon: "fa-triangle-exclamation", color: "#c23b3b", bg: "#fbe6e6" }
    ];
    var grid = document.getElementById("kpi-grid");
    grid.innerHTML = kpis.map(function (k) {
      var deltaHtml;
      if (k.delta === undefined) {
        deltaHtml = '<div class="kpi-delta text-muted" style="color:var(--gray-500);">' + (k.sub || "") + '</div>';
      } else if (k.delta.na) {
        deltaHtml = '<div class="kpi-delta text-muted" style="color:var(--gray-500);">Sem dados no período anterior</div>';
      } else {
        var v = k.delta.value;
        deltaHtml = '<div class="kpi-delta ' + (v >= 0 ? "up" : "down") + '"><i class="fa-solid fa-caret-' + (v >= 0 ? "up" : "down") + '"></i> ' + Math.abs(v).toFixed(1) + '% vs período anterior</div>';
      }
      return '<div class="kpi-card">' +
        '<div class="kpi-icon" style="background:' + k.bg + ';color:' + k.color + ';"><i class="fa-solid ' + k.icon + '"></i></div>' +
        '<button type="button" class="kpi-menu-btn" data-kpi-detail="' + k.key + '" title="Ver detalhes"><i class="fa-solid fa-ellipsis-vertical"></i></button>' +
        '<div class="kpi-label">' + k.label + '</div>' +
        '<div class="kpi-value">' + k.value + '</div>' +
        deltaHtml +
        '</div>';
    }).join("");
    Utils.qsa("[data-kpi-detail]", grid).forEach(function (btn) {
      btn.addEventListener("click", function () { openKpiDetail(btn.getAttribute("data-kpi-detail")); });
    });

    // Comparativo com o MÊS ANTERIOR (04/12/2026, pedido do João): além do
    // "vs período anterior" de cada card (mesma quantidade de dias logo
    // antes), compara o período escolhido com o MESMO período um mês antes
    // (ex.: 01–03/12 x 01–03/11; "Últimos 3 meses" x os 3 meses anteriores
    // deslocados em 1 mês). Fim de mês é ajustado (31/03 → 28/02).
    try { renderMonthCompare(range, function metricsFor(r) {
      var concl = appointments.filter(function (a) { return inRange(a, r) && a.status === "concluido"; });
      var paying = concl.filter(function (a) { return !Utils.isParceriaAppt(a) && !Utils.isRenterAppt(a); });
      var svc = paying.reduce(function (s0, a) { return s0 + (a.price || 0); }, 0);
      var rev = sum(byType(r, "receita")), exp = sum(byType(r, "despesa"));
      var cli = window.DashClientes ? DashClientes.compute(r).cur : null;
      return {
        receita: rev, despesa: exp, saldo: rev - exp,
        atendimentos: concl.length, ticket: paying.length ? svc / paying.length : 0,
        clientesAtendidos: cli ? cli.servedClients : null, clientesNovos: cli ? cli.newClients : null,
        gastoMedio: cli ? cli.avgSpend : null
      };
    }); } catch (e) { if (window.console) console.error("Comparativo com o mês anterior", e); }

    // KPIs da Agenda — vieram da tela de Agenda (que agora foca só no
    // calendário) para reunir todos os indicadores do sistema aqui no
    // Dashboard. São sempre "hoje" / "próximos 7 dias" / "mês atual" — não
    // acompanham o filtro de período acima (que é sobre Receita/Despesa).
    var agToday = Utils.todayISO();
    var agTodayCount = appointments.filter(function (a) { return a.date === agToday; }).length;
    var agConcludedToday = appointments.filter(function (a) { return a.date === agToday && a.status === "concluido"; }).length;
    var agMonthKey = Utils.monthKey(agToday);
    var agCanceledMonth = appointments.filter(function (a) { return Utils.monthKey(a.date) === agMonthKey && a.status === "cancelado"; }).length;
    var agUpcoming7 = appointments.filter(function (a) { return a.status === "agendado" && a.date >= agToday && a.date <= Utils.addDays(agToday, 7); }).length;
    var agendaKpis = [
      { label: "Agendamentos Hoje", value: String(agTodayCount), icon: "fa-calendar-day", color: "#0eb8d9", bg: "#dbf7fc" },
      { label: "Concluídos Hoje", value: String(agConcludedToday), icon: "fa-circle-check", color: "#1baf7a", bg: "#e2f5ec" },
      { label: "Próximos 7 dias", value: String(agUpcoming7), icon: "fa-calendar-week", color: "#6d5efc", bg: "#ece9ff" },
      { label: "Cancelados no Mês", value: String(agCanceledMonth), icon: "fa-calendar-xmark", color: "#c23b3b", bg: "#fbe6e6" }
    ];
    var agGrid = document.getElementById("agenda-kpi-grid");
    if (agGrid) {
      agGrid.innerHTML = agendaKpis.map(function (k) {
        return '<div class="kpi-card">' +
          '<div class="kpi-icon" style="background:' + k.bg + ';color:' + k.color + ';"><i class="fa-solid ' + k.icon + '"></i></div>' +
          '<div class="kpi-label">' + k.label + '</div>' +
          '<div class="kpi-value">' + k.value + '</div>' +
          '</div>';
      }).join("");
    }

    // ---- Detalhe por KPI ("..." no card) --------------------------------
    // Cada card mostra um número resumido; este menu abre a composição por
    // trás dele, sem precisar sair do Dashboard ou ir caçar em outra tela.
    function detailTableHtml(rows, columns, emptyMsg) {
      if (!rows.length) return '<div class="empty-state"><div class="es-icon"><i class="fa-regular fa-folder-open"></i></div><h4>' + emptyMsg + '</h4></div>';
      return '<div class="table-wrap"><table class="data-table"><thead><tr>' +
        columns.map(function (c) { return '<th' + (c.right ? ' class="text-right"' : '') + '>' + c.label + '</th>'; }).join("") +
        '</tr></thead><tbody>' +
        rows.map(function (r) {
          return '<tr>' + columns.map(function (c) { return '<td' + (c.right ? ' class="text-right text-num"' : '') + '>' + c.render(r) + '</td>'; }).join("") + '</tr>';
        }).join("") +
        '</tbody></table></div>';
    }

    function openKpiDetail(key) {
      var title, bodyHtml;
      var periodLabel = Utils.fmtDate(range.start) + " – " + Utils.fmtDate(range.end);

      if (key === "receita" || key === "despesa") {
        var isRev = key === "receita";
        var rows = byType(range, isRev ? "receita" : "despesa").slice().sort(function (a, b) { return b.date.localeCompare(a.date); });
        title = isRev ? "Receita do Período" : "Despesas do Período";
        bodyHtml = '<div class="small text-muted mb-12">Lançamentos de ' + (isRev ? "receita" : "despesa") + ' entre ' + periodLabel + ' que somam ' + Utils.fmtMoney(isRev ? revenueThis : expenseThis) + '.</div>' +
          detailTableHtml(rows, [
            { label: "Data", render: function (t) { return Utils.fmtDate(t.date); } },
            { label: "Descrição", render: function (t) { return Utils.escapeHtml(t.description || "-"); } },
            { label: isRev ? "Forma de Pagamento" : "Categoria", render: function (t) {
                if (isRev) return Utils.escapeHtml(t.paymentMethod || "-");
                var cat = categories.find(function (c) { return c.id === t.categoryId; });
                return Utils.escapeHtml(cat ? cat.name : "-");
              } },
            { label: "Valor", right: true, render: function (t) { return Utils.fmtMoney(t.amount); } }
          ], "Nenhum lançamento no período");
      } else if (key === "saldo") {
        title = "Saldo do Período";
        bodyHtml = '<table class="kv-table">' +
          '<tr><td>Receita (' + periodLabel + ')</td><td class="text-right text-num">' + Utils.fmtMoney(revenueThis) + '</td></tr>' +
          '<tr><td>Despesas (' + periodLabel + ')</td><td class="text-right text-num">' + Utils.fmtMoney(expenseThis) + '</td></tr>' +
          '<tr><td class="font-bold">Saldo</td><td class="text-right text-num font-bold">' + Utils.fmtMoney(saldoThis) + '</td></tr>' +
          '</table>' +
          '<div class="small text-muted mt-16">Saldo = receita do período − despesas do período. Use os cards "Receita do Período" e "Despesas do Período" para ver os lançamentos que compõem cada lado.</div>';
      } else if (key === "ticket") {
        title = "Ticket Médio";
        var rows2 = concludedInRange.slice().sort(function (a, b) { return b.date.localeCompare(a.date) || b.time.localeCompare(a.time); });
        bodyHtml = '<div class="small text-muted mb-12">Ticket médio = receita de serviços concluídos ÷ nº de atendimentos concluídos no período (' + concludedInRange.length + ' atendimento(s), ' + Utils.fmtMoney(ticketMedio) + ' de média).</div>' +
          detailTableHtml(rows2, [
            { label: "Data", render: function (a) { return Utils.fmtDate(a.date) + " " + a.time; } },
            { label: "Cliente", render: function (a) { var c = clients.find(function (x) { return x.id === a.clientId; }); return Utils.escapeHtml(c ? c.name : "-"); } },
            { label: "Serviço", render: function (a) { var s = services.find(function (x) { return x.id === a.serviceId; }); return Utils.escapeHtml(s ? s.name : "-"); } },
            { label: "Profissional", render: function (a) { var e = employees.find(function (x) { return x.id === a.employeeId; }); return Utils.escapeHtml(e ? e.name : "-"); } },
            { label: "Valor", right: true, render: function (a) { return Utils.fmtMoney(a.price); } }
          ], "Nenhum atendimento concluído no período");
      } else if (key === "pendentes") {
        title = "Despesas Pendentes";
        var rows3 = pendentes.slice().sort(function (a, b) { return a.date.localeCompare(b.date); });
        bodyHtml = '<div class="small text-muted mb-12">Despesas com vencimento no período selecionado que ainda não foram marcadas como pagas.</div>' +
          detailTableHtml(rows3, [
            { label: "Vencimento", render: function (t) { return Utils.fmtDate(t.date); } },
            { label: "Descrição", render: function (t) { return Utils.escapeHtml(t.description || "-"); } },
            { label: "Categoria", render: function (t) { var cat = categories.find(function (c) { return c.id === t.categoryId; }); return Utils.escapeHtml(cat ? cat.name : "-"); } },
            { label: "Valor", right: true, render: function (t) { return Utils.fmtMoney(t.amount); } }
          ], "Nenhuma despesa pendente no período");
      } else if (key === "estoque") {
        title = "Estoque Baixo";
        bodyHtml = '<div class="small text-muted mb-12">Produtos com o estoque atual no mínimo cadastrado ou abaixo dele (visão atual, não depende do período selecionado).</div>' +
          detailTableHtml(lowStock, [
            { label: "Produto", render: function (p) { return Utils.escapeHtml(p.name); } },
            { label: "Estoque Atual", right: true, render: function (p) { return p.currentStock + " " + p.unit; } },
            { label: "Mínimo", right: true, render: function (p) { return p.minStock + " " + p.unit; } },
            { label: "Situação", render: function (p) { return p.currentStock <= 0 ? '<span class="badge badge-danger">Zerado</span>' : '<span class="badge badge-warning">Baixo</span>'; } }
          ], "Nenhum produto abaixo do mínimo");
      } else {
        return;
      }

      Modal.open({ title: title, wide: true, bodyHtml: bodyHtml, footHtml: '<button class="btn btn-secondary" data-close-modal>Fechar</button>' });
    }

    // Chart: revenue x expense last 6 months (fixed rolling window — gives
    // a stable multi-month trend regardless of the period filter above)
    var months6 = [];
    for (var i = 5; i >= 0; i--) months6.push(Utils.monthKey(Utils.addMonths(today, -i)));
    function sumMonth(mkey, type) {
      return sum(transactions.filter(function (t) { return Utils.monthKey(t.date) === mkey && t.type === type; }));
    }
    var revData = months6.map(function (m) { return round2(sumMonth(m, "receita")); });
    var expData = months6.map(function (m) { return round2(sumMonth(m, "despesa")); });
    Charts.line({
      container: document.getElementById("chart-revenue-expense"),
      categories: months6.map(function (m) { return Utils.monthLabel(m + "-01"); }),
      series: [
        { name: "Receita", color: Charts.palette[2], data: revData },
        { name: "Despesa", color: Charts.palette[7], data: expData }
      ],
      area: true, height: 260,
      valueFormatter: function (v) { return Utils.fmtMoney(v); }
    });

    // Chart: expenses by category (selected period)
    var expInRange = byType(range, "despesa");
    var catTotals = categories.map(function (cat) {
      var total = sum(expInRange.filter(function (t) { return t.categoryId === cat.id; }));
      return { name: cat.name, total: total };
    }).filter(function (c) { return c.total > 0; }).sort(function (a, b) { return b.total - a.total; });
    Charts.rankingList({
      container: document.getElementById("chart-cost-center"),
      items: catTotals.map(function (c) { return { label: c.name, value: round2(c.total) }; }),
      maxItems: 10,
      valueFormatter: function (v) { return Utils.fmtMoney(v); },
      emptyMessage: "Sem despesas lançadas no período"
    });
    var ccSub = document.getElementById("cc-chart-sub");
    if (ccSub) ccSub.textContent = Utils.fmtDate(range.start) + " – " + Utils.fmtDate(range.end);

    // Upcoming appointments (always forward-looking from today, not period-scoped)
    var upcoming = appointments.filter(function (a) { return a.status === "agendado" && a.date >= today; })
      .sort(function (a, b) { return (a.date + a.time).localeCompare(b.date + b.time); }).slice(0, 8);
    var tbl = document.getElementById("tbl-upcoming");
    if (!upcoming.length) {
      Utils.emptyTable(tbl, "fa-calendar", "Nenhum agendamento futuro");
    } else {
      tbl.innerHTML = '<thead><tr><th>Data</th><th>Hora</th><th>Cliente</th><th>Serviço</th><th>Profissional</th></tr></thead><tbody>' +
        upcoming.map(function (a) {
          var c = clients.find(function (x) { return x.id === a.clientId; });
          var e = employees.find(function (x) { return x.id === a.employeeId; });
          var s = services.find(function (x) { return x.id === a.serviceId; });
          return '<tr><td>' + Utils.fmtDate(a.date) + '</td><td>' + a.time + '</td><td>' + Utils.escapeHtml(c ? c.name : "-") +
            '</td><td>' + Utils.escapeHtml(s ? s.name : "-") + '</td><td>' + Utils.escapeHtml(e ? e.name : "-") + '</td></tr>';
        }).join("") + '</tbody>';
    }

    // Stock alerts (current snapshot, not period-dependent)
    var alertsEl = document.getElementById("stock-alerts");
    if (!lowStock.length) {
      alertsEl.innerHTML = '<div class="empty-state"><div class="es-icon"><i class="fa-regular fa-circle-check"></i></div><h4>Tudo certo com o estoque</h4></div>';
    } else {
      alertsEl.innerHTML = lowStock.slice(0, 6).map(function (p) {
        var pct = p.minStock > 0 ? Math.min(1, p.currentStock / p.minStock) : 0;
        var isCritical = p.currentStock <= 0;
        var sevColor = isCritical ? "var(--color-danger)" : "var(--color-warning)";
        var badgeClass = isCritical ? "badge-danger" : "badge-warning";
        var badgeLabel = isCritical ? "Zerado" : "Baixo";
        return '<div class="stock-bar-row mt-8" style="border-left:3px solid ' + sevColor + ';padding-left:10px;">' +
          '<div class="stock-name"><i class="fa-solid fa-triangle-exclamation" style="color:' + sevColor + ';margin-right:6px;"></i>' + Utils.escapeHtml(p.name) +
          ' <span class="badge ' + badgeClass + '" style="margin-left:6px;">' + badgeLabel + '</span></div>' +
          '<div class="progress-track"><div class="progress-fill" style="width:' + (pct * 100) + '%;background:' + sevColor + ';"></div></div>' +
          '<div class="small text-muted" style="width:70px;text-align:right;">' + p.currentStock + '/' + p.minStock + ' ' + p.unit + '</div>' +
          '</div>';
      }).join("");
    }

    // Top services in the selected period
    var servRevenue = {};
    // Gorjeta (isTip) não é receita do serviço — fica fora do ranking (19/11/2026).
    byType(range, "receita").filter(function (t) { return !t.productId && !t.isTip; }).forEach(function (t) {
      var appt = appointments.find(function (a) { return a.id === t.appointmentId; });
      if (!appt) return;
      servRevenue[appt.serviceId] = (servRevenue[appt.serviceId] || 0) + t.amount;
    });
    var topServices = Object.keys(servRevenue).map(function (sid) {
      var s = services.find(function (x) { return x.id === sid; });
      return { name: s ? s.name : "?", total: servRevenue[sid] };
    }).sort(function (a, b) { return b.total - a.total; }).slice(0, 6);
    Charts.bar({
      container: document.getElementById("chart-top-services"),
      categories: topServices.map(function (s) { return s.name; }),
      series: [{ name: "Receita", color: Charts.palette[4], data: topServices.map(function (s) { return round2(s.total); }) }],
      height: 260,
      valueFormatter: function (v) { return Utils.fmtMoney(v); },
      emptyMessage: "Sem atendimentos concluídos no período"
    });

    // Clientes: KPIs + ranking dos que mais gastam (período selecionado)
    if (window.DashClientes) {
      try { DashClientes.render(range); } catch (e) { if (window.console) console.error("Ranking de clientes", e); }
    }

    // Payment methods breakdown (selected period)
    var pmEl = document.getElementById("payment-methods");
    var pmTotals = {};
    byType(range, "receita").forEach(function (t) { pmTotals[t.paymentMethod] = (pmTotals[t.paymentMethod] || 0) + t.amount; });
    var pmList = Object.keys(pmTotals).map(function (k) { return { name: k, total: pmTotals[k] }; }).sort(function (a, b) { return b.total - a.total; });
    var pmTotal = sum2(pmList);
    if (!pmList.length) {
      pmEl.innerHTML = '<div class="empty-state"><div class="es-icon"><i class="fa-regular fa-credit-card"></i></div><h4>Sem receitas no período</h4></div>';
    } else {
      pmEl.innerHTML = pmList.map(function (p, idx) {
        var pct = pmTotal > 0 ? (p.total / pmTotal) * 100 : 0;
        return '<div class="mt-8">' +
          '<div class="flex justify-between small"><span class="font-bold">' + Utils.escapeHtml(p.name) + '</span><span>' + Utils.fmtMoney(p.total) + ' (' + pct.toFixed(0) + '%)</span></div>' +
          '<div class="progress-track mt-8"><div class="progress-fill" style="width:' + pct + '%;background:' + Charts.palette[idx % Charts.palette.length] + ';"></div></div>' +
          '</div>';
      }).join("");
    }
  }

  function renderMonthCompare(range, metricsFor) {
    var el = document.getElementById("dash-month-compare");
    if (!el) return;
    var prevRange = { start: Utils.addMonths(range.start, -1), end: Utils.addMonths(range.end, -1) };
    var cur = metricsFor(range), prev = metricsFor(prevRange);
    var ROWS = [
      { key: "receita", label: "Receita", money: true, icon: "fa-arrow-trend-up" },
      { key: "despesa", label: "Despesas", money: true, invert: true, icon: "fa-arrow-trend-down" },
      { key: "saldo", label: "Saldo", money: true, icon: "fa-scale-balanced" },
      { key: "atendimentos", label: "Atendimentos concluídos", icon: "fa-scissors" },
      { key: "ticket", label: "Ticket médio", money: true, icon: "fa-receipt" },
      { key: "clientesAtendidos", label: "Clientes atendidos", icon: "fa-user-check" },
      { key: "clientesNovos", label: "Clientes novos", icon: "fa-user-plus" },
      { key: "gastoMedio", label: "Gasto médio por cliente", money: true, icon: "fa-sack-dollar" }
    ];
    function fmt(row, v) { return row.money ? Utils.fmtMoney(v) : String(Math.round(v)); }
    var rows = ROWS.filter(function (row) { return cur[row.key] != null && prev[row.key] != null; }).map(function (row) {
      var c = cur[row.key], p = prev[row.key], diff = c - p;
      var good = row.invert ? diff < 0 : diff > 0;
      var cls = Math.abs(diff) < 0.005 ? "text-muted" : (good ? "text-success" : "text-danger");
      var arrow = Math.abs(diff) < 0.005 ? "fa-minus" : (diff > 0 ? "fa-caret-up" : "fa-caret-down");
      var pctV = Math.max(-999, Math.min(999, diff / Math.abs(p || 1) * 100));
      var pct = Math.abs(p) < 0.01 ? "sem base" : (pctV > 0 ? "+" : pctV < 0 ? "−" : "") + Math.abs(pctV).toFixed(1).replace(".", ",") + "%";
      var diffTxt = (diff > 0 ? "+" : diff < 0 ? "−" : "") + (row.money ? Utils.fmtMoney(Math.abs(diff)) : String(Math.abs(Math.round(diff))));
      return '<tr><td><i class="fa-solid ' + row.icon + ' text-muted" style="width:18px;"></i> ' + row.label + '</td>' +
        '<td class="text-right text-num font-bold">' + fmt(row, c) + '</td>' +
        '<td class="text-right text-num">' + fmt(row, p) + '</td>' +
        '<td class="text-right text-num ' + cls + '">' + diffTxt + '</td>' +
        '<td class="text-right text-num ' + cls + '"><i class="fa-solid ' + arrow + '"></i> ' + (Math.abs(diff) < 0.005 ? "0,0%" : pct) + '</td></tr>';
    }).join("");
    var lbl = function (r) { return Utils.fmtDate(r.start) + " a " + Utils.fmtDate(r.end); };
    el.innerHTML = '<div class="card-header"><div><h3><i class="fa-solid fa-calendar-week" style="margin-right:8px;color:var(--color-primary);"></i>Comparativo com o Mês Anterior</h3>' +
      '<div class="card-header-sub">' + lbl(range) + ' x ' + lbl(prevRange) + ' (mesmo período, um mês antes)</div></div></div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>Indicador</th><th class="text-right">Período atual</th><th class="text-right">Mês anterior</th><th class="text-right">Diferença</th><th class="text-right">Variação</th></tr></thead><tbody>' +
      rows + '</tbody></table></div>';
  }

  function sum(arr) { return arr.reduce(function (s, t) { return s + t.amount; }, 0); }
  function sum2(arr) { return arr.reduce(function (s, t) { return s + t.total; }, 0); }
  function round2(n) { return Math.round(n * 100) / 100; }

  // Returns { value, na }. `na` (not available) is set when the previous
  // period had no meaningful baseline (near zero), which used to produce
  // absurd percentages like "2204.8%". In that case the UI shows a plain
  // "sem dados no período anterior" message instead of a number.
  // The computed percentage is also clamped to ±999% so a tiny baseline
  // with a large swing never explodes the layout.
  function pctDelta(cur, prev, invertGood) {
    if (Math.abs(prev) < 0.01) {
      return { na: true };
    }
    var d = ((cur - prev) / Math.abs(prev)) * 100;
    if (invertGood) d = -d;
    d = Math.max(-999, Math.min(999, d));
    return { value: d, na: false };
  }
})();
