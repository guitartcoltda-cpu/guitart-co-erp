/* ============================================================
   Salão ERP — Atendimentos em Aberto (28/12/2026, pedido do João)
   ------------------------------------------------------------
   Controle de tudo que ainda está "agendado", sem finalização:
     ATRASADO  dia já passou, ou é hoje e o horário de término já passou
     HOJE      é hoje e ainda não terminou
     PRÓXIMO   dia futuro
   Enquanto não é finalizado, o atendimento não vira receita nem comissão —
   por isso a tela mostra valor parado, tempo de atraso, quem precisa
   finalizar e indícios (já tem receita, duplicado, cliente atendido no dia,
   remarcado) para decidir entre Concluir, Faltou e Cancelar.

   Concluir abre o fluxo normal da Agenda (agenda.html?concluir=ID): forma de
   pagamento, sinal, gorjeta etc. continuam num lugar só. Faltou/Cancelar
   conferem o status no servidor antes de gravar, como a Agenda.

   Sala alugada (Utils.isRenter): aparece numa aba própria e fica fora dos
   valores do salão.
   ============================================================ */
(function () {
  "use strict";

  var BUCKETS = [
    { key: "d0", label: "Hoje (já passou do horário)", min: 0, max: 0, color: "#eda100" },
    { key: "d2", label: "1 a 2 dias", min: 1, max: 2, color: "#eb6834" },
    { key: "d7", label: "3 a 7 dias", min: 3, max: 7, color: "#e34948" },
    { key: "d30", label: "8 a 30 dias", min: 8, max: 30, color: "#c23b3b" },
    { key: "d99", label: "Mais de 30 dias", min: 31, max: 99999, color: "#8f1f1f" }
  ];
  var FLAG_LABEL = {
    billed: ["badge-success", "Já tem receita", "A receita deste atendimento já está no financeiro: falta só finalizar (o sistema não lança de novo)."],
    dup: ["badge-danger", "Possível duplicado", "O mesmo cliente já tem o mesmo serviço concluído neste dia. Provavelmente deve ser cancelado."],
    attended: ["badge-info", "Atendido no dia", "O cliente tem outro atendimento concluído neste dia: provavelmente este também foi feito."],
    moved: ["badge-warning", "Remarcado?", "O cliente tem o mesmo serviço em data posterior: pode ter sido remarcado."]
  };
  var state = { tab: "atrasado", search: "", emp: "", flag: "", start: "", end: "" };
  var sortState = { field: null, dir: "asc" };
  var selected = {};

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function money(v) { return Utils.fmtMoney(v); }
  function toMin(t) { var p = String(t || "00:00").split(":"); return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0); }
  function byId(t) { var m = {}; DB.all(t).forEach(function (r) { m[r.id] = r; }); return m; }

  // Cálculo puro (exposto para o Caixa do Salão e para teste).
  function compute(opts) {
    opts = opts || {};
    var now = new Date();
    var today = opts.today || Utils.todayISO();
    var nowMin = opts.nowMin != null ? opts.nowMin : now.getHours() * 60 + now.getMinutes();
    var clients = byId("clients"), employees = byId("employees"), services = byId("services");
    var appts = DB.all("appointments");
    var billedBy = {};
    DB.all("transactions").forEach(function (t) {
      if (t.type === "receita" && t.appointmentId && !t.isTip && !t.isDeposit && !t.productId) billedBy[t.appointmentId] = round2((billedBy[t.appointmentId] || 0) + (Number(t.amount) || 0));
    });
    var byClient = {};
    appts.forEach(function (a) { if (a.clientId) (byClient[a.clientId] = byClient[a.clientId] || []).push(a); });

    var rows = appts.filter(function (a) { return a.status === "agendado" && a.date; }).map(function (a) {
      var c = clients[a.clientId] || null, e = employees[a.employeeId] || null, s = services[a.serviceId] || null;
      var end = toMin(a.time) + (a.durationMin != null ? Number(a.durationMin) : ((s && s.durationMin) || 30));
      var st = a.date < today ? "atrasado" : (a.date > today ? "proximo" : (end <= nowMin ? "atrasado" : "hoje"));
      var late = st === "atrasado" ? Utils.daysBetween(a.date, today) : 0;
      var renter = !!(e && e.renter);
      // valor que ainda vai entrar: sessão 2+ de pacote já foi paga na venda;
      // a sessão 1 é a venda e cobra o pacote inteiro
      var value = Number(a.price) || 0, pkg = null;
      if (a.packagePurchaseId) {
        pkg = ((c && c.packages) || []).find(function (p) { return p.id === a.packagePurchaseId; }) || { packageName: "Pacote" };
        value = a.packageSessionIndex > 1 ? 0 : (Number(pkg.totalPrice) || value);
      }
      var deposit = a.depositPaid && !a.depositApplied ? Number(a.depositAmount) || 0 : 0;
      var flags = [];
      var billed = billedBy[a.id] || 0;
      if (billed > 0) flags.push("billed");
      if (st === "atrasado" && a.clientId) {
        var others = byClient[a.clientId].filter(function (x) { return x.id !== a.id; });
        if (others.some(function (x) { return x.date === a.date && x.status === "concluido" && x.serviceId === a.serviceId; })) flags.push("dup");
        else if (others.some(function (x) { return x.date === a.date && x.status === "concluido"; })) flags.push("attended");
        else if (others.some(function (x) { return x.date > a.date && x.serviceId === a.serviceId && (x.status === "agendado" || x.status === "concluido"); })) flags.push("moved");
      }
      var split = e && !renter ? Utils.apptCommissionSplit(a, e) : { mainCommission: 0, assistantCommission: 0 };
      return {
        id: a.id, a: a, client: c, employee: e, service: s, state: st, daysLate: late, renter: renter, pkg: pkg,
        value: round2(value), deposit: round2(deposit), billed: billed,
        toReceive: round2(billed > 0 ? 0 : Math.max(0, value - deposit)),
        commission: round2((split.mainCommission || 0) + (split.assistantCommission || 0)), flags: flags,
        bucket: st === "atrasado" ? BUCKETS.filter(function (b) { return late >= b.min && late <= b.max; })[0].key : null
      };
    }).sort(function (x, y) { return (x.a.date + x.a.time).localeCompare(y.a.date + y.a.time); });

    var salon = rows.filter(function (r) { return !r.renter; });
    function pick(st) { return salon.filter(function (r) { return r.state === st; }); }
    function tot(list, k) { return round2(list.reduce(function (s, r) { return s + r[k]; }, 0)); }
    var late = pick("atrasado"), hoje = pick("hoje"), prox = pick("proximo");

    // taxa de finalização: dos últimos 30 dias (até ontem), quantos saíram de "agendado"
    var from30 = Utils.addDays(today, -30), fin = { total: 0, closed: 0, byEmp: {} };
    appts.forEach(function (a) {
      if (!a.date || a.date < from30 || a.date >= today) return;
      var e = employees[a.employeeId]; if (e && e.renter) return;
      var x = fin.byEmp[a.employeeId] || (fin.byEmp[a.employeeId] = { total: 0, closed: 0 });
      x.total++; fin.total++;
      if (a.status !== "agendado") { x.closed++; fin.closed++; }
    });
    fin.rate = fin.total ? fin.closed / fin.total * 100 : null;

    var empMap = {};
    salon.forEach(function (r) {
      var id = r.a.employeeId || "";
      var x = empMap[id] || (empMap[id] = { id: id, name: r.employee ? r.employee.name : "Sem profissional", late: 0, lateValue: 0, commission: 0, oldest: null, hoje: 0, prox: 0 });
      if (r.state === "atrasado") {
        x.late++; x.lateValue = round2(x.lateValue + r.toReceive); x.commission = round2(x.commission + r.commission);
        if (!x.oldest || r.a.date < x.oldest) x.oldest = r.a.date;
      } else if (r.state === "hoje") x.hoje++; else x.prox++;
    });
    var byEmp = Object.keys(empMap).map(function (k) {
      var x = empMap[k], f = fin.byEmp[k];
      x.rate = f && f.total ? f.closed / f.total * 100 : null;
      return x;
    }).sort(function (a, b) { return b.late - a.late || b.lateValue - a.lateValue || a.name.localeCompare(b.name); });

    var aging = BUCKETS.map(function (b) {
      var l = late.filter(function (r) { return r.bucket === b.key; });
      return { key: b.key, label: b.label, color: b.color, count: l.length, value: tot(l, "toReceive") };
    });
    function flagged(f) { return late.filter(function (r) { return r.flags.indexOf(f) !== -1; }); }
    var renterRows = rows.filter(function (r) { return r.renter; });
    return {
      today: today, rows: rows, late: late, hoje: hoje, prox: prox, renter: renterRows,
      lateValue: tot(late, "toReceive"), hojeValue: tot(hoje, "toReceive"), proxValue: tot(prox, "toReceive"),
      lateCommission: tot(late, "commission"), oldest: late[0] || null, finalization: fin, byEmp: byEmp, aging: aging,
      billed: flagged("billed"), dup: flagged("dup"), attended: flagged("attended"), moved: flagged("moved"),
      old: late.filter(function (r) { return r.daysLate > 7; }), deposits: late.filter(function (r) { return r.deposit > 0; }),
      renterLate: renterRows.filter(function (r) { return r.state === "atrasado"; })
    };
  }

  // ---------------------------------------------------------------- tela
  document.addEventListener("DOMContentLoaded", function () {
    if (!document.getElementById("aa-app")) return;
    DB.ready.then(function () { setTimeout(init, 0); });
  });

  var data = null;
  function qs(s) { return document.getElementById(s); }

  function init() {
    DB.all("employees").slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (e) {
      if (e.performsServices === false) return;
      var o = document.createElement("option"); o.value = e.id; o.textContent = e.name; qs("aa-f-emp").appendChild(o);
    });
    qs("aa-search").addEventListener("input", Utils.debounce(function (e) { state.search = e.target.value.trim().toLowerCase(); renderTable(); }, 200));
    qs("aa-f-emp").addEventListener("change", function (e) { state.emp = e.target.value; renderTable(); });
    qs("aa-f-flag").addEventListener("change", function (e) { state.flag = e.target.value; renderTable(); });
    qs("aa-f-start").addEventListener("change", function (e) { state.start = e.target.value; renderTable(); });
    qs("aa-f-end").addEventListener("change", function (e) { state.end = e.target.value; renderTable(); });
    qs("aa-clear").addEventListener("click", clearFilters);
    qs("aa-csv").addEventListener("click", exportCSV);
    render();
    if (window.LiveRefresh) window.LiveRefresh.register(render, { hot: ["appointments", "transactions"], cold: ["clients", "employees", "services"] });
  }
  function clearFilters() {
    state.search = state.emp = state.flag = state.start = state.end = "";
    ["aa-search", "aa-f-emp", "aa-f-flag", "aa-f-start", "aa-f-end"].forEach(function (id) { qs(id).value = ""; });
    renderTable();
  }

  function kpi(label, value, icon, color, bg, sub, cls) {
    return '<div class="kpi-card ' + (cls || "") + '"><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + '</div><div class="kpi-value">' + value + '</div><div class="kpi-delta" style="color:var(--gray-500);">' + (sub || "&nbsp;") + '</div></div>';
  }
  function pct(v) { return v == null ? "-" : v.toFixed(v >= 99.95 || v === 0 ? 0 : 1).replace(".", ",") + "%"; }
  function days(n) { return n === 1 ? "1 dia" : n + " dias"; }

  function render() {
    data = compute();
    var d = data;
    qs("aa-sub").textContent = d.late.length ? d.late.length + " atendimento(s) já deveriam estar finalizados" : "Nenhum atendimento atrasado. Tudo em dia.";
    qs("aa-kpis").innerHTML = [
      kpi("Atrasados", String(d.late.length), "fa-triangle-exclamation", "#c23b3b", "#fbe6e6", "sem finalização", d.late.length ? "aa-late" : ""),
      kpi("Valor parado", money(d.lateValue), "fa-sack-dollar", "#b7791f", "#fdf2df", "ainda não virou receita"),
      kpi("Comissão parada", money(d.lateCommission), "fa-percent", "#4a3aa7", "#ece8f8", "entra no fechamento em aberto ao concluir"),
      kpi("Mais antigo", d.oldest ? days(d.oldest.daysLate) : "-", "fa-clock-rotate-left", "#c23b3b", "#fbe6e6", d.oldest ? Utils.fmtDate(d.oldest.a.date) + " · " + Utils.escapeHtml(d.oldest.client ? d.oldest.client.name : "-") : "nada atrasado"),
      kpi("Mais de 7 dias", String(d.old.length), "fa-calendar-xmark", "#c23b3b", "#fbe6e6", "atrasos antigos para resolver"),
      kpi("Ainda hoje", String(d.hoje.length), "fa-calendar-day", "#0eb8d9", "#dbf7fc", money(d.hojeValue)),
      kpi("Próximos dias", String(d.prox.length), "fa-calendar-plus", "#1baf7a", "#e2f5ec", money(d.proxValue) + " previstos"),
      kpi("Taxa de finalização", pct(d.finalization.rate), "fa-circle-check", "#1baf7a", "#e2f5ec", d.finalization.closed + " de " + d.finalization.total + " nos últimos 30 dias")
    ].join("");
    renderAlerts(d);
    renderEmp(d);
    renderAging(d);
    renderTabs(d);
    renderTable();
  }

  function renderAlerts(d) {
    var out = [];
    function add(sev, icon, title, text, flag) {
      out.push('<div class="aa-alert ' + sev + '"><i class="fa-solid ' + icon + '"></i><div style="flex:1;"><b>' + title + '</b>' + text + '</div>' +
        (flag ? '<button class="btn btn-sm btn-outline" data-aa-goto="' + flag + '">Ver</button>' : '') + '</div>');
    }
    if (d.old.length) add("danger", "fa-calendar-xmark", d.old.length + " atendimento(s) parado(s) há mais de 7 dias", "Somam " + money(round2(d.old.reduce(function (s, r) { return s + r.toReceive; }, 0))) + ". Quanto mais tempo passa, mais difícil confirmar se foi feito e como foi pago.", "old");
    if (d.billed.length) add("success", "fa-receipt", d.billed.length + " com receita já lançada", "Falta só finalizar: o sistema mantém a receita que existe e não lança outra.", "billed");
    if (d.dup.length) add("danger", "fa-clone", d.dup.length + " possível(is) duplicado(s)", "O cliente já tem o mesmo serviço concluído no mesmo dia. Confira e cancele o que estiver repetido.", "dup");
    if (d.attended.length) add("info", "fa-user-check", d.attended.length + " de clientes que foram atendidos no dia", "Outro serviço do mesmo dia já foi concluído: provavelmente faltou finalizar este.", "attended");
    if (d.moved.length) add("warning", "fa-rotate", d.moved.length + " pode(m) ter sido remarcado(s)", "O cliente tem o mesmo serviço em data posterior.", "moved");
    if (d.deposits.length) add("warning", "fa-hand-holding-dollar", d.deposits.length + " com sinal já recebido", "O sinal de " + money(round2(d.deposits.reduce(function (s, r) { return s + r.deposit; }, 0))) + " está no caixa, mas o restante não foi cobrado nem o atendimento encerrado.");
    if (d.renterLate.length) add("info", "fa-key", d.renterLate.length + " de sala alugada sem finalização", "Só organização da agenda: não mexe no dinheiro do salão.", "renter");
    if (!out.length) add("success", "fa-circle-check", "Tudo em dia", "Não há atendimento atrasado.");
    qs("aa-alerts").innerHTML = out.join("");
    Utils.qsa("[data-aa-goto]", qs("aa-alerts")).forEach(function (b) {
      b.addEventListener("click", function () {
        var g = b.getAttribute("data-aa-goto");
        clearFilters();
        state.tab = g === "renter" ? "renter" : "atrasado";
        if (g === "old") { state.end = Utils.addDays(data.today, -8); qs("aa-f-end").value = state.end; }
        else if (g !== "renter") { state.flag = g; qs("aa-f-flag").value = g; }
        renderTabs(data); renderTable();
        if (qs("aa-tabs").scrollIntoView) qs("aa-tabs").scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function renderEmp(d) {
    var tbl = qs("aa-emp");
    if (!d.byEmp.length) { Utils.emptyTable(tbl, "fa-circle-check", "Nenhum atendimento em aberto"); return; }
    tbl.innerHTML = '<thead><tr><th>Profissional</th><th class="text-right">Atrasados</th><th class="text-right">Valor parado</th><th>Mais antigo</th><th class="text-right">Finaliza</th><th></th></tr></thead><tbody>' +
      d.byEmp.map(function (x) {
        var rc = x.rate == null ? "badge-gray" : (x.rate >= 95 ? "badge-success" : (x.rate >= 85 ? "badge-warning" : "badge-danger"));
        return '<tr><td><a href="#" data-aa-emp="' + x.id + '">' + Utils.escapeHtml(x.name) + '</a><div class="small text-muted">' + (x.hoje ? x.hoje + " hoje · " : "") + x.prox + ' próximo(s)</div></td>' +
          '<td class="text-right text-num font-bold ' + (x.late ? "text-danger" : "") + '">' + x.late + '</td>' +
          '<td class="text-right text-num">' + (x.late ? money(x.lateValue) : "-") + '</td>' +
          '<td class="text-num">' + (x.oldest ? Utils.fmtDate(x.oldest) : "-") + '</td>' +
          '<td class="text-right"><span class="badge ' + rc + '">' + pct(x.rate) + '</span></td>' +
          '<td class="text-right">' + (x.late ? '<button class="btn btn-sm btn-ghost" data-aa-copy="' + x.id + '" title="Copiar a lista para mandar ao profissional"><i class="fa-solid fa-copy"></i> Copiar lista</button>' : "") + '</td></tr>';
      }).join("") + '</tbody>';
    Utils.qsa("[data-aa-emp]", tbl).forEach(function (b) {
      b.addEventListener("click", function (e) { e.preventDefault(); state.emp = b.getAttribute("data-aa-emp"); qs("aa-f-emp").value = state.emp; renderTable(); if (qs("aa-tabs").scrollIntoView) qs("aa-tabs").scrollIntoView({ behavior: "smooth" }); });
    });
    Utils.qsa("[data-aa-copy]", tbl).forEach(function (b) { b.addEventListener("click", function () { copyList(b.getAttribute("data-aa-copy")); }); });
  }

  function listText(empId) {
    var l = data.late.filter(function (r) { return (r.a.employeeId || "") === empId; });
    var first = l[0] && l[0].employee ? l[0].employee.name.split(" ")[0] : "";
    return "Oi" + (first ? ", " + first : "") + "! Estes atendimentos ainda estão sem finalizar no sistema (" + l.length + "):\n\n" +
      l.map(function (r) { return "• " + Utils.fmtDate(r.a.date) + " " + r.a.time + " — " + (r.client ? r.client.name : "Cliente") + " — " + (r.service ? r.service.name : "Serviço") + " (" + money(r.value) + ")"; }).join("\n") +
      "\n\nPode me dizer quais foram feitos, quem faltou e quais foram cancelados? A comissão só entra depois de finalizar.";
  }
  function copyList(empId) {
    var txt = listText(empId);
    var done = function () { Toast.show("Lista copiada: é só colar no WhatsApp", "success"); };
    var fallback = function () { Modal.open({ title: "Copie a lista", bodyHtml: '<textarea style="width:100%;height:260px;">' + Utils.escapeHtml(txt) + '</textarea>' }); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, fallback); else fallback();
  }

  function renderAging(d) {
    var max = d.aging.reduce(function (m, x) { return Math.max(m, x.count); }, 0) || 1;
    qs("aa-aging").innerHTML = d.aging.map(function (x) {
      return '<div style="margin-bottom:12px;"><div class="flex" style="justify-content:space-between;font-size:13px;margin-bottom:4px;"><span>' + x.label + '</span><b class="text-num">' + x.count + (x.count ? ' · ' + money(x.value) : '') + '</b></div>' +
        '<div class="progress-track"><div class="progress-fill" style="width:' + (x.count ? Math.max(3, x.count / max * 100) : 0) + '%;background:' + x.color + ';"></div></div></div>';
    }).join("");
  }

  function renderTabs(d) {
    var tabs = [["atrasado", "Atrasados", d.late.length], ["hoje", "Hoje", d.hoje.length], ["proximo", "Próximos", d.prox.length], ["todos", "Todos do salão", d.late.length + d.hoje.length + d.prox.length]];
    if (d.renter.length) tabs.push(["renter", "Sala alugada", d.renter.length]);
    qs("aa-tabs").innerHTML = tabs.map(function (t) { return '<button class="tab-btn' + (state.tab === t[0] ? " active" : "") + '" data-aa-tab="' + t[0] + '">' + t[1] + ' (' + t[2] + ')</button>'; }).join("");
    Utils.qsa("[data-aa-tab]", qs("aa-tabs")).forEach(function (b) { b.addEventListener("click", function () { state.tab = b.getAttribute("data-aa-tab"); selected = {}; renderTabs(data); renderTable(); }); });
  }

  function filtered() {
    var q = state.search;
    return data.rows.filter(function (r) {
      if (state.tab === "renter") { if (!r.renter) return false; }
      else { if (r.renter) return false; if (state.tab !== "todos" && r.state !== state.tab) return false; }
      if (state.emp && r.a.employeeId !== state.emp) return false;
      if (state.flag === "none" ? r.flags.length : (state.flag && r.flags.indexOf(state.flag) === -1)) return false;
      if (state.start && r.a.date < state.start) return false;
      if (state.end && r.a.date > state.end) return false;
      if (q) {
        var hay = [r.client && r.client.name, r.client && r.client.phone, r.service && r.service.name, r.employee && r.employee.name, r.value.toFixed(2).replace(".", ","), money(r.value)].join(" ").toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
  }

  function renderTable() {
    var rows = filtered();
    var visible = {}; rows.forEach(function (r) { visible[r.id] = true; });
    Object.keys(selected).forEach(function (id) { if (!visible[id]) delete selected[id]; });
    var getters = {
      date: function (r) { return r.a.date + r.a.time; }, late: function (r) { return r.daysLate; }, client: function (r) { return r.client ? r.client.name : ""; },
      service: function (r) { return r.service ? r.service.name : ""; }, employee: function (r) { return r.employee ? r.employee.name : ""; }, value: function (r) { return r.value; }
    };
    rows = Utils.sortBy(rows, sortState, getters);
    var tbl = qs("aa-table");
    if (!rows.length) { Utils.emptyTable(tbl, "fa-circle-check", "Nenhum atendimento aqui", "Ajuste os filtros ou escolha outra aba."); qs("aa-foot").textContent = ""; renderBulk(); return; }
    tbl.innerHTML = '<thead><tr><th class="col-check"><input type="checkbox" id="aa-all" title="Selecionar todos"></th>' +
      Utils.thSort("Data", "date", sortState) + Utils.thSort("Atraso", "late", sortState) + Utils.thSort("Cliente", "client", sortState) + Utils.thSort("Serviço", "service", sortState) +
      Utils.thSort("Profissional", "employee", sortState) + Utils.thSort("Valor", "value", sortState, { className: "text-right" }) + '<th></th></tr></thead><tbody>' +
      rows.map(function (r) {
        var lateBadge = r.state === "atrasado" ? '<span class="badge ' + (r.daysLate > 2 ? "badge-danger" : "badge-warning") + '">' + (r.daysLate ? days(r.daysLate) : "hoje") + '</span>' : '<span class="badge badge-gray">' + (r.state === "hoje" ? "hoje" : "em " + days(Utils.daysBetween(data.today, r.a.date))) + '</span>';
        var flags = r.flags.map(function (f) { var x = FLAG_LABEL[f]; return '<span class="badge ' + x[0] + '" title="' + x[2] + '">' + x[1] + '</span>'; }).join("");
        var note = r.renter ? "do profissional, fora do caixa" : (r.billed ? money(r.billed) + " já lançados" : (r.pkg ? (r.a.packageSessionIndex > 1 ? "pacote já pago" : "venda do pacote") : (r.deposit ? "sinal " + money(r.deposit) + " · falta " + money(r.toReceive) : "")));
        return '<tr><td class="col-check"><input type="checkbox" data-aa-check="' + r.id + '"' + (selected[r.id] ? " checked" : "") + '></td>' +
          '<td class="text-num" style="white-space:nowrap;">' + Utils.fmtDate(r.a.date) + '<div class="small text-muted">' + (r.a.time || "") + '</div></td><td>' + lateBadge + '</td>' +
          '<td>' + Utils.escapeHtml(r.client ? r.client.name : "Cliente removido") + '<div class="small text-muted">' + Utils.escapeHtml((r.client && r.client.phone) || "sem telefone") + '</div>' + (flags ? '<div class="aa-flags">' + flags + '</div>' : '') + '</td>' +
          '<td>' + Utils.escapeHtml(r.service ? r.service.name : (r.pkg ? r.pkg.packageName || "Pacote" : "-")) + '</td><td>' + Utils.escapeHtml(r.employee ? r.employee.name : "-") + '</td>' +
          '<td class="text-right text-num font-bold">' + money(r.value) + (note ? '<div class="small text-muted" style="font-weight:400;">' + note + '</div>' : '') + '</td>' +
          '<td><div class="aa-actions">' +
          (r.state === "proximo" ? "" : '<a class="btn btn-sm btn-primary" href="agenda.html?concluir=' + encodeURIComponent(r.id) + '">Concluir</a><button class="btn btn-sm btn-outline" data-aa-act="faltou" data-id="' + r.id + '">Faltou</button>') +
          '<button class="btn btn-sm btn-ghost" data-aa-act="cancelado" data-id="' + r.id + '">Cancelar</button>' +
          '<a class="btn btn-icon btn-ghost" href="agenda.html?abrir=' + encodeURIComponent(r.id) + '" title="Abrir na Agenda (editar, remarcar)"><i class="fa-solid fa-pen"></i></a></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, sortState, renderTable);
    Utils.qsa("[data-aa-check]", tbl).forEach(function (c) { c.addEventListener("change", function () { if (c.checked) selected[c.getAttribute("data-aa-check")] = true; else delete selected[c.getAttribute("data-aa-check")]; renderBulk(); }); });
    qs("aa-all").addEventListener("change", function (e) { selected = {}; Utils.qsa("[data-aa-check]", tbl).forEach(function (c) { c.checked = e.target.checked; if (c.checked) selected[c.getAttribute("data-aa-check")] = true; }); renderBulk(); });
    Utils.qsa("[data-aa-act]", tbl).forEach(function (b) { b.addEventListener("click", function () { askChange([b.getAttribute("data-id")], b.getAttribute("data-aa-act")); }); });
    qs("aa-foot").textContent = rows.length + " atendimento(s) · " + money(round2(rows.reduce(function (s, r) { return s + r.value; }, 0))) + " em serviços" + (state.tab === "renter" ? " do profissional que aluga a sala (não é receita do salão)" : " · " + money(round2(rows.reduce(function (s, r) { return s + r.toReceive; }, 0))) + " a receber");
    renderBulk();
  }

  function renderBulk() {
    var ids = Object.keys(selected), el = qs("aa-bulk");
    el.className = "aa-bulk" + (ids.length ? " on" : "");
    if (!ids.length) { el.innerHTML = ""; return; }
    el.innerHTML = '<b>' + ids.length + ' selecionado(s)</b><button class="btn btn-sm btn-outline" data-b="faltou">Marcar falta</button><button class="btn btn-sm btn-outline" data-b="cancelado">Cancelar atendimentos</button><button class="btn btn-sm btn-ghost" data-b="">Limpar seleção</button>';
    Utils.qsa("[data-b]", el).forEach(function (b) { b.addEventListener("click", function () { var k = b.getAttribute("data-b"); if (!k) { selected = {}; renderTable(); } else askChange(ids, k); }); });
  }

  function askChange(ids, status) {
    var rows = data.rows.filter(function (r) { return ids.indexOf(r.id) !== -1; });
    // receita já lançada = foi atendido; falta de dia futuro não existe
    var blocked = rows.filter(function (r) { return r.billed > 0 || (status === "faltou" && r.state === "proximo"); });
    var ok = rows.filter(function (r) { return blocked.indexOf(r) === -1; });
    if (!ok.length) { Toast.show(rows.some(function (r) { return r.billed > 0; }) ? "Este atendimento já tem receita lançada: use Concluir para finalizar sem lançar de novo." : "Não dá para marcar falta em dia futuro.", "danger", 6500); return; }
    var one = ok.length === 1 ? ok[0] : null;
    var dep = round2(ok.reduce(function (s, r) { return s + r.deposit; }, 0));
    var verb = status === "faltou" ? "Marcar falta" : "Cancelar";
    Modal.confirm({
      title: status === "faltou" ? "Marcar falta" : "Cancelar atendimento" + (one ? "" : "s"), confirmLabel: verb, danger: status === "cancelado",
      message: (one ? (one.client ? one.client.name : "Cliente") + " — " + (one.service ? one.service.name : "serviço") + ", " + Utils.fmtDate(one.a.date) + " " + one.a.time : ok.length + " atendimentos") +
        (status === "faltou" ? ": o cliente não compareceu. " : ": o atendimento não aconteceu. ") + "Nada entra na receita nem na comissão." +
        (dep > 0 ? " O sinal de " + money(dep) + " continua lançado no financeiro." : "") + (blocked.length ? " " + blocked.length + " ficaram de fora (já têm receita ou são de dia futuro)." : ""),
      onConfirm: function () { applyChange(ok, status); }
    });
  }

  function applyChange(rows, status) {
    var verb = status === "faltou" ? "Marcou falta no agendamento de " : "Cancelou o agendamento de ";
    var fresh = DB.hasRemote() ? Promise.all(rows.map(function (r) { return DB.fetchFresh("appointments", r.id); })) : Promise.resolve(rows.map(function () { return null; }));
    return fresh.then(function (list) {
      var done = 0, changed = 0;
      DB.batch(function () {
        rows.forEach(function (r, i) {
          var cur = list[i] || DB.get("appointments", r.id);
          if (!cur || cur.status !== "agendado") { changed++; return; }
          DB.update("appointments", r.id, { status: status }); done++;
        });
      });
      rows.forEach(function (r) {
        var cur = DB.get("appointments", r.id);
        if (cur && cur.status === status) DB.log("Agenda", verb + r.a.date + " " + r.a.time + " — " + (r.service ? r.service.name : "Serviço") + ", " + (r.client ? r.client.name : "-") + (r.employee ? " (prof.: " + r.employee.name + ")" : "") + " — em Atendimentos em Aberto", { refId: r.id });
      });
      selected = {};
      Toast.show(done + " atendimento(s) " + (status === "faltou" ? "com falta registrada" : "cancelado(s)") + (changed ? " · " + changed + " já tinham sido alterados por outra pessoa" : ""), done ? "success" : "danger", 5000);
      render();
    }).catch(function () { Toast.show("Não foi possível conferir no servidor. Nada foi alterado — tente de novo.", "danger", 6000); });
  }

  function exportCSV() {
    var q = function (v) { v = String(v == null ? "" : v); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
    var lines = [["Data", "Hora", "Situação", "Dias de atraso", "Cliente", "Telefone", "Serviço", "Profissional", "Valor", "Sinal", "A receber", "Indícios"].map(q).join(";")];
    filtered().forEach(function (r) {
      lines.push([Utils.fmtDate(r.a.date), r.a.time, r.state, r.daysLate, r.client ? r.client.name : "", r.client ? r.client.phone : "", r.service ? r.service.name : "", r.employee ? r.employee.name : "",
        r.value.toFixed(2).replace(".", ","), r.deposit.toFixed(2).replace(".", ","), r.toReceive.toFixed(2).replace(".", ","), r.flags.map(function (f) { return FLAG_LABEL[f][1]; }).join(", ")].map(q).join(";"));
    });
    Utils.downloadFile("atendimentos-em-aberto-" + data.today + ".csv", "\ufeff" + lines.join("\n"), "text/csv;charset=utf-8;");
  }

  window.AtendAbertos = { compute: compute };
})();
