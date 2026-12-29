(function () {
  "use strict";

  // A pedido do usuário (09/09/2026), a tela deixou de ter um seletor de
  // "Mês de Referência" com uma lista fixa de meses (histórico) — agora só
  // existe um período personalizado (De/Até, ambas ISO YYYY-MM-DD), que o
  // usuário ajusta livremente para apurar o mês inteiro, uma semana, ou
  // qualquer corte que precisar. Ver currentRange().
  var customRange = null;
  var selectedIds = {};
  var commissionSortState = { field: null, dir: "asc" };
  var COMMISSION_SORT_GETTERS = {
    employee: function (r) { return r.employee.name; },
    cargo: function (r) { return r.employee.role; },
    saldo: function (r) { return Math.max(0, r.saldo); },
    status: function (r) { return r.saldo <= 0.01 ? 0 : (r.pago > 0 ? 1 : 2); }
  };

  // Selo de status (Pago / Parcial / A Pagar) — mesmo critério usado na
  // coluna "Saldo" da tabela e, a partir de 19/09/2026, também no rodapé do
  // modal "Ver detalhes" (ver resumoCalculoHtml/openDetailsModal), para que
  // os dois lugares nunca divirjam sobre o que já foi pago.
  function commStatusBadgeHtml(r) {
    return r.saldo <= 0.01 ? '<span class="badge badge-success">Pago</span>' : (r.pago > 0.005 ? '<span class="badge badge-warning">Parcial</span>' : '<span class="badge badge-danger">A Pagar</span>');
  }

  document.addEventListener("DOMContentLoaded", function () {
    // 08/10/2026: este arquivo também é carregado pela Folha de Pagamento
    // (só para reaproveitar computeRows via ComissoesCalc, abaixo) — nessa
    // tela não existe a interface de Comissionamento, então não inicializa.
    if (!document.getElementById("com-summary")) return;
    DB.ready.then(function () { setTimeout(init, 0); });
  });

  // Comissão apurada (Devido/Pago por profissional) de um intervalo
  // qualquer, pelo MESMO cálculo da tela de Comissionamento — usado pela
  // Folha de Pagamento para o holerite nunca divergir daqui. Não mexe no
  // intervalo exibido na tela (restaura o anterior ao terminar).
  window.ComissoesCalc = {
    rowsForRange: function (start, end) {
      var prev = customRange;
      customRange = { start: start, end: end };
      try { return computeRows(); } finally { customRange = prev; }
    }
  };

  function init() {
    var today = Utils.todayISO();
    var startInput = Utils.qs("#cm-date-start");
    var endInput = Utils.qs("#cm-date-end");

    // Ponto de partida padrão (03/12/2026, pedido do João): o ÚLTIMO CORTE
    // EM ABERTO — do primeiro item ainda não pago depois do último fechamento
    // de cada profissional até hoje (ver openCut). Assim a tela já abre no
    // que falta pagar, sem somar semanas fechadas. Pendências antigas (itens
    // em aberto ANTES do último fechamento, ou de quem nunca recebeu) não
    // somem: aparecem num aviso logo abaixo das datas. Sem nenhum pagamento
    // registrado ainda, volta ao padrão antigo (dia 1 do mês até hoje).
    var oc = openCut(today);
    customRange = { start: oc.start, end: today };
    startInput.value = customRange.start;
    endInput.value = customRange.end;

    function setRange(s0, e0) {
      startInput.value = s0; endInput.value = e0;
      applyCustomRangeInputs();
    }
    var btnCut = Utils.qs("#cm-btn-open-cut");
    if (btnCut) btnCut.addEventListener("click", function () { setRange(openCut(Utils.todayISO()).start, Utils.todayISO()); });
    var btnMonth = Utils.qs("#cm-btn-month");
    if (btnMonth) btnMonth.addEventListener("click", function () { var t = Utils.todayISO(); setRange(t.slice(0, 8) + "01", t); });
    var gapsBox = Utils.qs("#cm-open-gaps");
    if (gapsBox) gapsBox.addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-gap-from]");
      if (b) setRange(b.getAttribute("data-gap-from"), Utils.todayISO());
    });

    function applyCustomRangeInputs() {
      if (!startInput.value || !endInput.value) return;
      var s = startInput.value, en = endInput.value;
      if (s > en) { var tmp = s; s = en; en = tmp; } // sempre mantém De <= Até, independente de qual campo foi editado
      customRange = { start: s, end: en };
      startInput.value = s; endInput.value = en;
      selectedIds = {};
      render();
    }
    startInput.addEventListener("change", applyCustomRangeInputs);
    endInput.addEventListener("change", applyCustomRangeInputs);

    Utils.qs("#btn-new-bonus").addEventListener("click", function () { openBonusModal(null); });
    var bulkBtn = Utils.qs("#btn-com-bulk-pay");
    if (bulkBtn) bulkBtn.addEventListener("click", bulkRegisterPayment);
    var pdfBtn = Utils.qs("#btn-com-pdf");
    if (pdfBtn) pdfBtn.addEventListener("click", generateCommissionPdf);
    var xlsxBtn = Utils.qs("#btn-com-xlsx");
    if (xlsxBtn) xlsxBtn.addEventListener("click", generateCommissionExcel);
    var sendBtn = Utils.qs("#btn-com-send-admins");
    if (sendBtn) sendBtn.addEventListener("click", openSendToAdminsModal);
    render();
    // Atualização ao vivo (ver LiveRefresh em layout.js).
    if (window.LiveRefresh) window.LiveRefresh.register(function () { render(); }, { hot: ["appointments", "transactions", "commissionBonuses"], cold: ["employees", "clients", "services", "products", "costCenters", "categories", "users"] });
  }

  // ---------------- Último corte em aberto (03/12/2026) ----------------
  // Para cada profissional ativo: "pago até" = fim do período do pagamento
  // mais recente (ou a data do último item quitado, se for maior). O corte em aberto começa no primeiro item NÃO pago depois dessa
  // data (o mais cedo entre todos). Itens em aberto anteriores ao "pago até"
  // (semanas que ficaram sem pagamento no meio) e os de quem nunca teve
  // pagamento entram como PENDÊNCIAS ANTIGAS (gaps), mostradas num aviso —
  // assim nada some do controle e nada é pago duas vezes. Itens com data
  // futura (lançamento errado) são ignorados aqui, assim como o histórico
  // importado de antes do controle de pagamentos no sistema (anterior ao
  // início do período do primeiro pagamento registrado — 29/08/2026 na base
  // real): esses meses foram acertados fora do sistema.
  function openCut(today) {
    var L = Utils.commissionLedger();
    var empsById = {};
    DB.all("employees").forEach(function (e) { empsById[e.id] = e; });
    var start = null, paidThrough = {}, gaps = [];
    var payEnd = {};
    var controlStart = "";
    L.payments.forEach(function (t) {
      var c0 = Utils.commissionPaymentCoverage(t);
      var s1 = c0 ? c0.start : "";
      (L.paymentItems[t.id] || []).forEach(function (pi) { var it = L.byKey[pi.key]; if (it && (!s1 || it.date < s1)) s1 = it.date; });
      if (!s1) s1 = t.date || "";
      if (s1 && (!controlStart || s1 < controlStart)) controlStart = s1;
    });
    L.payments.forEach(function (t) {
      var cov = Utils.commissionPaymentCoverage(t);
      var end = cov ? cov.end : "";
      (L.paymentItems[t.id] || []).forEach(function (pi) { var it = L.byKey[pi.key]; if (it && it.date > end) end = it.date; });
      if (end > today) end = today;
      if (end && (!payEnd[t.employeeId] || end > payEnd[t.employeeId])) payEnd[t.employeeId] = end;
    });
    Object.keys(L.byEmp).forEach(function (eid) {
      var emp = empsById[eid];
      var its = L.byEmp[eid].filter(function (it) { return it.date <= today && (!controlStart || it.date >= controlStart); });
      var last = payEnd[eid] || "";
      its.forEach(function (it) { if (it.closed && it.date > last) last = it.date; });
      if (last) paidThrough[eid] = last;
      var open = its.filter(function (it) { return !it.closed && Math.abs(it.open) >= 0.005; });
      var after = open.filter(function (it) { return last && it.date > last; });
      var before = open.filter(function (it) { return !last || it.date <= last; });
      if (emp && emp.status === "ativo" && after.length) {
        var first = after[0].date; // byEmp vem ordenado por data
        if (!start || first < start) start = first;
      }
      if (before.length) {
        var tot = round2(before.reduce(function (s0, it) { return s0 + it.open; }, 0));
        if (Math.abs(tot) >= 0.01) gaps.push({ employee: emp || { id: eid, name: "Profissional removido" }, total: tot, count: before.length, from: before[0].date, neverPaid: !last });
      }
    });
    if (!start) {
      var anyPaid = Object.keys(paidThrough).length > 0;
      start = anyPaid ? today : today.slice(0, 8) + "01";
    }
    gaps.sort(function (a, b) { return b.total - a.total; });
    return { start: start, paidThrough: paidThrough, gaps: gaps, controlStart: controlStart };
  }

  function renderOpenCutInfo() {
    var box = document.getElementById("cm-open-gaps");
    if (!box) return;
    var today = Utils.todayISO();
    var oc = openCut(today);
    var isCut = customRange && customRange.start === oc.start && customRange.end === today;
    var btnCut = document.getElementById("cm-btn-open-cut");
    if (btnCut) btnCut.classList.toggle("is-active", !!isCut);
    var outside = oc.gaps.filter(function (g) { return !customRange || g.from < customRange.start; });
    if (!outside.length) { box.innerHTML = ""; box.style.display = "none"; return; }
    var total = round2(outside.reduce(function (s0, g) { return s0 + g.total; }, 0));
    var earliest = outside.map(function (g) { return g.from; }).sort()[0];
    box.style.display = "";
    box.innerHTML = '<div class="cm-gaps-head"><i class="fa-solid fa-triangle-exclamation"></i> <b>Pendências fora deste período: ' + Utils.fmtMoney(total) + '</b>' +
      '<span class="small text-muted"> itens em aberto de datas anteriores (semanas sem pagamento registrado). Confira antes de pagar, para não esquecer nem pagar duas vezes.</span>' +
      ' <button type="button" class="btn btn-sm btn-outline" data-gap-from="' + earliest + '">Ver desde ' + Utils.fmtDate(earliest) + '</button></div>' +
      '<ul class="cm-gaps-list">' + outside.map(function (g) {
        return '<li><b>' + Utils.escapeHtml(g.employee.name) + '</b>: ' + Utils.fmtMoney(g.total) + ' em ' + g.count + (g.count === 1 ? " item" : " itens") +
          ', desde ' + Utils.fmtDate(g.from) + (g.neverPaid ? ' <span class="small text-muted">(nenhum pagamento registrado)</span>' : (oc.paidThrough[g.employee.id] ? ' <span class="small text-muted">(último pago até ' + Utils.fmtDate(oc.paidThrough[g.employee.id]) + ')</span>' : '')) +
          ' <button type="button" class="btn btn-sm btn-ghost" data-gap-from="' + g.from + '">Ver</button></li>';
      }).join("") + '</ul>';
  }

  function monthLastDay(monthKey) {
    var parts = monthKey.split("-").map(Number);
    var lastDay = new Date(parts[0], parts[1], 0).getDate();
    return monthKey + "-" + String(lastDay).padStart(2, "0");
  }

  // Verdadeiro quando o período em exibição começa no dia 1 de um mês e
  // termina dentro desse mesmo mês (seja no fim do mês, seja hoje, no caso
  // do mês corrente ainda em andamento) — ou seja, quando o usuário está
  // vendo "o mês", mesmo sem existir mais um seletor de mês dedicado.
  // BUG CORRIGIDO (18/09/2026): a checagem só confirmava que `range.end`
  // caía no MESMO MÊS de `range.start` — não que fosse de fato o fim do
  // mês (ou hoje, se em andamento), como o comentário acima sempre disse
  // que deveria ser. Um filtro De=01/mês Até=10/mês (só os 10 primeiros
  // dias, para auditoria parcial) era tratado como "o mês inteiro":
  // "Pago" passava a somar QUALQUER pagamento de comissão com aquele mês
  // de competência (mesmo um pago no dia 25), enquanto "Devido" só
  // contava os atendimentos dos 10 dias filtrados — inflando "Pago" e
  // distorcendo o "Saldo" exibido sem nenhum aviso. Agora só é
  // considerado "mês inteiro" quando o fim do período é de fato o último
  // dia do mês, ou hoje (mês em andamento).
  function isWholeMonthPrefix(range) {
    var mk = range.start.slice(0, 7);
    if (range.start !== (mk + "-01") || range.end.slice(0, 7) !== mk) return false;
    var today = Utils.todayISO();
    return range.end === monthLastDay(mk) || (mk === today.slice(0, 7) && range.end === today);
  }

  // Intervalo de datas (início/fim, ambos inclusive) que efetivamente
  // delimita o que entra no cálculo — o período (De/Até) escolhido pelo
  // usuário no filtro.
  function currentRange() {
    return customRange;
  }

  // Conjunto de meses "tocados" pelo intervalo — fallback usado só para
  // lançamentos de comissionamento esporádico antigos, gravados antes da
  // apuração passar a usar a data exata do lançamento (ver bonusesFor() e
  // sporadicDiscountTotal()), que por isso só têm mês de competência, sem
  // uma data específica dentro do mês.
  function touchedMonths(range) {
    var months = {};
    var cur = range.start.slice(0, 7);
    var endMonth = range.end.slice(0, 7);
    var guard = 0;
    while (cur <= endMonth && guard < 240) {
      months[cur] = true;
      cur = Utils.monthKey(Utils.addMonths(cur + "-01", 1));
      guard++;
    }
    return months;
  }

  // Texto do período exibido para o usuário (PDF, WhatsApp, modais).
  function periodLabel() {
    return Utils.fmtDate(customRange.start) + " a " + Utils.fmtDate(customRange.end);
  }

  // Mês de competência a gravar em lançamentos que continuam sendo
  // month-based (relatedMonth de pagamentos, mês padrão sugerido no modal de
  // esporádico) — usa o mês em que o intervalo termina, já que é o mês em
  // que o corte efetivamente fecha.
  function referenceMonthKey() {
    return Utils.monthKey(customRange.end);
  }

  // Data de corte considerada para PDF/WhatsApp: fim do período, exceto
  // quando esse fim ainda está no futuro (mês corrente em andamento, ou um
  // intervalo personalizado que vai além de hoje) — nesse caso o corte é
  // hoje, já que o valor devido pode continuar mudando até lá.
  function cutoffDate() {
    var today = Utils.todayISO();
    var range = currentRange();
    return range.end > today ? today : range.end;
  }

  function summaryLines() {
    var rows = computeRows().filter(function (r) { return r.devido > 0.009; });
    var cutoff = cutoffDate();
    return { rows: rows, cutoff: cutoff, monthLabel: periodLabel() };
  }

  function generateCommissionPdf() {
    var jsPDFCtor = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDFCtor) { Toast.show("Não foi possível carregar a biblioteca de PDF — verifique sua conexão e tente novamente", "danger"); return; }
    var data = summaryLines();
    if (!data.rows.length) { Toast.show("Nenhum comissionamento devido neste mês para gerar o resumo", "info"); return; }

    var doc = new jsPDFCtor({ unit: "pt", format: "a4" });
    var pageWidth = doc.internal.pageSize.getWidth();
    var y = 50;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.text("Guitart & Co. — Resumo de Comissões", 40, y);
    y += 22;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.text("Período de referência: " + data.monthLabel, 40, y);
    y += 16;
    doc.text("Data de corte considerada: " + Utils.fmtDate(data.cutoff), 40, y);
    y += 16;
    doc.text("Gerado em: " + Utils.fmtDate(Utils.todayISO()), 40, y);
    y += 26;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text("Profissional", 40, y);
    doc.text("Devido", pageWidth - 160, y, { align: "left" });
    doc.text("Pago", pageWidth - 100, y, { align: "left" });
    y += 6;
    doc.setLineWidth(0.5);
    doc.line(40, y, pageWidth - 40, y);
    y += 16;

    doc.setFont("helvetica", "normal");
    var total = 0;
    data.rows.forEach(function (r) {
      if (y > 780) { doc.addPage(); y = 50; }
      doc.text(r.employee.name + " (" + r.employee.role + ")", 40, y, { maxWidth: pageWidth - 260 });
      doc.text(Utils.fmtMoney(r.devido), pageWidth - 160, y);
      doc.text(Utils.fmtMoney(r.pago), pageWidth - 100, y);
      total += r.devido;
      y += 18;
    });

    y += 10;
    doc.setLineWidth(0.5);
    doc.line(40, y, pageWidth - 40, y);
    y += 20;
    doc.setFont("helvetica", "bold");
    doc.text("Total devido no período: " + Utils.fmtMoney(total), 40, y);

    doc.save("comissoes_" + customRange.start + "_a_" + customRange.end + ".pdf");
    DB.log("Comissão", "Gerou PDF resumo de comissões (ref. " + data.monthLabel + ")");
    Toast.show("PDF de comissões gerado", "success");
  }

  // Botão "Extrair Relatório" (23/09/2026, a pedido do usuário): exporta um
  // .xlsx com o detalhe completo do comissionamento de todos os
  // profissionais e seus lançamentos no período selecionado — para
  // conferência manual dos lançamentos, sem depender só do que aparece na
  // tela/modal "Ver detalhes". Reaproveita exatamente os mesmos dados e o
  // mesmo critério de cálculo já usados em computeRows()/openDetailsModal(),
  // só reorganizados em planilhas (uma por tipo de lançamento) em vez de
  // HTML — valores monetários e quantidades ficam como número (não texto
  // formatado), para permitir somas/fórmulas direto no Excel.
  function generateCommissionExcel() {
    if (!window.XLSX) { Toast.show("Não foi possível carregar a biblioteca de Excel — verifique sua conexão e tente novamente", "danger"); return; }
    var rows = computeRows();
    if (!rows.length) { Toast.show("Nenhum profissional comissionado neste período para gerar o relatório", "info"); return; }

    var range = currentRange();
    var services = DB.all("services"), clients = DB.all("clients"), employeesAll = DB.all("employees"), products = DB.all("products");
    var servicesById = {}; services.forEach(function (s) { servicesById[s.id] = s; });
    var clientsById = {}; clients.forEach(function (c) { clientsById[c.id] = c; });
    var employeesById = {}; employeesAll.forEach(function (e) { employeesById[e.id] = e; });
    var productsById = {}; products.forEach(function (p) { productsById[p.id] = p; });
    var apptsAll = DB.all("appointments").filter(function (a) { return a.status === "concluido" && Utils.commDate(a) >= range.start && Utils.commDate(a) <= range.end; });

    var resumoRows = [];
    var apptPrincipalRows = [];
    var apptAssistenteRows = [];
    var esporadicoRows = [];
    var consumoRows = [];
    var parceriaRows = [];
    var pagamentoRows = [];
    var taxaRows = [];

    rows.forEach(function (r) {
      var e = r.employee;
      resumoRows.push([
        e.name, e.role, r.atendimentos, r.serviceRevenue,
        round2(r.mainCommissionTotal + r.assistantDeductionTotal), r.assistantDeductionTotal, r.assistantCommissionTotal,
        r.baseComissao, r.bonusTotal, r.tipTotal || 0, r.consumoTotal, r.parceriaCostTotal, r.machineFeeTotal || 0,
        r.devido, r.pago, round2(Math.max(0, r.saldo)), commStatusLabel(r)
      ]);

      var apptsMain = apptsAll.filter(function (a) { return a.employeeId === e.id; }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });
      var apptsAsst = apptsAll.filter(function (a) { return a.assistantId === e.id; }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });
      var consumoByAppt = {};
      (r.consumoItems || []).forEach(function (c) {
        if (!c.appointmentId) return;
        consumoByAppt[c.appointmentId] = round2((consumoByAppt[c.appointmentId] || 0) + c.employeeShare);
      });

      apptsMain.forEach(function (a) {
        var s = servicesById[a.serviceId], c = clientsById[a.clientId];
        var isParc = Utils.isParceriaAppt(a);
        var split = Utils.apptCommissionSplit(a, e);
        var apptConsumo = consumoByAppt[a.id] || 0;
        var apptAsstDeduct = 0, assistantName = "";
        if (a.assistantId && !isParc) {
          apptAsstDeduct = round2(split.pool - split.mainCommission);
          var asstEmp = employeesById[a.assistantId];
          assistantName = asstEmp ? asstEmp.name : "";
        }
        apptPrincipalRows.push([
          Utils.fmtDate(a.date), a.time + (Utils.lateNoteText(a) ? " (" + Utils.lateNoteText(a) + ")" : ""), e.name, e.role,
          c ? c.name : "", s ? s.name : "", isParc ? "Sim" : "Não",
          isParc ? 0 : a.price,
          round2(a.commissionPercent != null ? a.commissionPercent : (e.commissionRate || 0)),
          // "Comissão Bruta" = pote antes do repasse ao assistente (19/11/2026 —
          // antes saía o valor líquido, igual à coluna "Comissão Líquida").
          isParc ? 0 : split.pool,
          assistantName, apptAsstDeduct, apptConsumo,
          isParc ? 0 : round2(split.mainCommission)
        ]);
      });

      apptsAsst.forEach(function (a) {
        if (Utils.isParceriaAppt(a)) return;
        var s = servicesById[a.serviceId], c = clientsById[a.clientId];
        var mainEmp = employeesById[a.employeeId];
        var split = Utils.apptCommissionSplit(a, mainEmp);
        apptAssistenteRows.push([
          Utils.fmtDate(a.date), a.time + (Utils.lateNoteText(a) ? " (" + Utils.lateNoteText(a) + ")" : ""), e.name, mainEmp ? mainEmp.name : "",
          c ? c.name : "", s ? s.name : "", a.price, split.assistantCommission
        ]);
      });

      bonusesFor(e.id).forEach(function (b) {
        var tipoLabel = b.kind === "percentual" ? "Percentual sobre venda (" + b.refPercent + "% de " + Utils.fmtMoney(b.refValue) + ")" :
          b.kind === "desconto" ? "Desconto / dedução" : "Valor fixo";
        esporadicoRows.push([
          b.date ? Utils.fmtDate(b.date) : Utils.monthLabel(b.month + "-01"), e.name, b.description, tipoLabel, b.amount
        ]);
      });

      (r.consumoItems || []).forEach(function (c) {
        var p = productsById[c.productId];
        var pct = c.employeeSharePercent != null ? c.employeeSharePercent : 50;
        consumoRows.push([
          Utils.fmtDate(c.date), e.name, p ? p.name : "",
          window.Consumo ? Consumo.fmtQty(c.quantity, c.unit) : (c.quantity + c.unit),
          c.totalCost, pct, c.employeeShare, c.appointmentId ? "Sim" : "Não"
        ]);
      });

      (r.parceriaCostItems || []).forEach(function (it) {
        var s = servicesById[it.serviceId], c = clientsById[it.clientId];
        parceriaRows.push([
          Utils.fmtDate(it.date) + " " + it.time, e.name, c ? c.name : "", s ? s.name : "",
          it.baseValue, it.splitPct, it.amount
        ]);
      });

      (r.machineFeeItems || []).forEach(function (f) {
        var c = clientsById[f.appt.clientId];
        taxaRows.push([Utils.fmtDate(f.appt.date), e.name, c ? c.name : "", f.txn.paymentMethod, Number(f.txn.installments) || 1, f.machine ? f.machine.name : "", f.txn.amount, round2(f.rate), f.fee, f.percent, f.amount]);
      });

      paymentsFor(e.id).forEach(function (t) {
        pagamentoRows.push([
          Utils.fmtDate(t.date), e.name, t.amount, t.paymentMethod || "", t.description || "", t.attachment ? "Sim" : "Não"
        ]);
      });
    });

    var totalDevido = round2(rows.reduce(function (s, r) { return s + r.devido; }, 0));
    var totalPago = round2(rows.reduce(function (s, r) { return s + r.pago; }, 0));
    var totalAberto = round2(rows.reduce(function (s, r) { return s + Math.max(0, r.saldo); }, 0));

    function aoaSheet(headers, dataRows) {
      return XLSX.utils.aoa_to_sheet([headers].concat(dataRows));
    }

    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, aoaSheet(["Campo", "Valor"], [
      ["Relatório", "Comissionamento Detalhado"],
      ["Período de referência", periodLabel()],
      ["Data de corte considerada", Utils.fmtDate(cutoffDate())],
      ["Gerado em", Utils.fmtDate(Utils.todayISO())],
      ["Profissionais comissionados no período", rows.length],
      ["Total devido no período", totalDevido],
      ["Total pago no período", totalPago],
      ["Saldo em aberto no período", totalAberto]
    ]), "Informações");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Profissional", "Cargo", "Atendimentos", "Receita de Serviços",
      "Comissão como Principal (bruta)", "Repasse a Assistente(s)", "Comissão como Assistente",
      "Comissão do Período", "Comissionamento Esporádico (líquido)", "Gorjetas (100% repassadas)", "Consumo de Insumos",
      "Atendimentos em Parceria (desconto)", "Taxas de Maquininha (desconto)", "Total Devido", "Total Pago", "Saldo em Aberto", "Status"
    ], resumoRows), "Resumo");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Data", "Hora", "Profissional", "Cargo", "Cliente", "Serviço", "Parceria",
      "Valor Cobrado", "% Comissão", "Comissão Bruta", "Assistente", "Repasse ao Assistente",
      "Produtos (Consumo)", "Comissão Líquida"
    ], apptPrincipalRows), "Atendimentos - Principal");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Data", "Hora", "Assistente", "Profissional Principal", "Cliente", "Serviço", "Valor Cobrado", "Comissão do Assistente"
    ], apptAssistenteRows), "Atendimentos - Assistente");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Data", "Profissional", "Descrição", "Tipo", "Valor"
    ], esporadicoRows), "Comissionamento Esporádico");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Data", "Profissional", "Produto", "Quantidade", "Custo Total", "% Profissional", "Parte do Profissional", "Atendimento Vinculado"
    ], consumoRows), "Consumo de Insumos");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Data/Hora", "Profissional", "Cliente", "Serviço", "Valor Base", "% Profissional", "Desconto"
    ], parceriaRows), "Parceria");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Data", "Profissional", "Cliente", "Forma", "Parcelas", "Maquininha", "Valor Pago", "Taxa %", "Taxa (R$)", "% Profissional", "Desconto do Profissional"
    ], taxaRows), "Taxas de Maquininha");
    XLSX.utils.book_append_sheet(wb, aoaSheet([
      "Data", "Profissional", "Valor", "Forma de Pagamento", "Descrição", "Comprovante Anexado"
    ], pagamentoRows), "Pagamentos");

    var filename = "comissionamento_detalhado_" + customRange.start + "_a_" + customRange.end + ".xlsx";
    XLSX.writeFile(wb, filename);
    DB.log("Comissão", "Extraiu relatório detalhado de comissionamento em Excel (ref. " + periodLabel() + ")");
    Toast.show("Relatório de comissionamento extraído", "success");
  }

  function buildAdminWhatsAppMessage(data) {
    var lines = [];
    lines.push("*Resumo de Comissões — " + data.monthLabel + "*");
    lines.push("Data de corte: " + Utils.fmtDate(data.cutoff));
    lines.push("");
    var total = 0, totalReceita = 0;
    data.rows.forEach(function (r) {
      // A pedido do cliente: além do valor da comissão, mostra a receita de
      // serviços gerada pelo profissional e o percentual proporcional que a
      // comissão representa sobre essa receita (mesma informação que já
      // aparece na tabela da tela, só que resumida para o texto do WhatsApp).
      var pct = r.serviceRevenue > 0 ? round2((r.devido / r.serviceRevenue) * 100) : 0;
      lines.push("• " + r.employee.name + ": Receita gerada " + Utils.fmtMoney(r.serviceRevenue) + " · Comissão " + Utils.fmtMoney(r.devido) + " (" + pct + "% da receita)");
      total += r.devido;
      totalReceita += r.serviceRevenue;
    });
    lines.push("");
    lines.push("Receita total de serviços: " + Utils.fmtMoney(totalReceita));
    lines.push("Total de comissões: " + Utils.fmtMoney(total));
    return lines.join("\n");
  }

  function openSendToAdminsModal() {
    var data = summaryLines();
    if (!data.rows.length) { Toast.show("Nenhum comissionamento devido neste mês para enviar", "info"); return; }
    var message = buildAdminWhatsAppMessage(data);
    var admins = DB.all("users").filter(function (u) { return u.role === "Administrador" && u.active !== false; });

    var rowsHtml = admins.map(function (u) {
      var name = ((u.firstName || "") + " " + (u.lastName || "")).trim() || "Administrador";
      var link = window.Notificacoes ? Notificacoes.waLink(u.phone, message) : null;
      return '<div class="flex items-center justify-between" style="padding:10px 0;border-bottom:1px solid var(--border-color);">' +
        '<div><div class="font-bold">' + Utils.escapeHtml(name) + '</div>' +
        '<div class="small text-muted">' + (u.phone ? Utils.escapeHtml(u.phone) : "Sem telefone cadastrado") + '</div></div>' +
        (link ? '<a class="btn btn-sm btn-primary" target="_blank" rel="noopener" href="' + link + '"><i class="fa-brands fa-whatsapp"></i> Abrir WhatsApp</a>'
              : '<span class="small text-muted">Cadastre o telefone em Configurações → Acessos</span>') +
        '</div>';
    }).join("");

    var body = '<div class="small text-muted mb-12">Mensagem que será enviada (profissional, valor da comissão e data de corte):</div>' +
      '<pre style="white-space:pre-wrap;padding:12px;border-radius:8px;background:var(--gray-50);border:1px solid var(--border-color);font-family:inherit;font-size:13px;">' + Utils.escapeHtml(message) + '</pre>' +
      '<div class="small text-muted mb-8 mt-16">Administradores:</div>' +
      (admins.length ? rowsHtml : '<div class="small text-muted">Nenhum usuário Administrador cadastrado em Configurações → Acessos.</div>');
    var foot = '<button class="btn btn-secondary" data-close-modal>Fechar</button>';
    Modal.open({ title: "Enviar resumo aos administradores", wide: true, bodyHtml: body, footHtml: foot });
    DB.log("Comissão", "Abriu envio de resumo de comissões para administradores (ref. " + data.monthLabel + ")");
  }

  // Comissionamento esporádico agora tem data própria (ver openBonusModal) e
  // entra na apuração pelo mesmo corte exato usado para atendimentos e
  // consumo — dia a dia, não por mês de competência. Lançamentos antigos,
  // gravados antes dessa mudança, não têm `date` (só `month`); para esses,
  // mantém a aproximação anterior por mês tocado (ver touchedMonths) como
  // fallback, sem precisar migrar o histórico.
  // 19/11/2026: lançamento antigo sem data própria passa a valer no dia 1º do
  // mês de competência (antes entrava em QUALQUER intervalo que tocasse o mês —
  // aparecia de novo em cada semana daquele mês). Mesmo critério do
  // livro-razão de comissão (Utils.commissionItems).
  function bonusDate(b) { return b.date || (b.month ? b.month + "-01" : ""); }
  function bonusesFor(employeeId) {
    var range = currentRange();
    return DB.all("commissionBonuses").filter(function (b) {
      if (b.employeeId !== employeeId) return false;
      var d = bonusDate(b);
      return d >= range.start && d <= range.end;
    });
  }

  // Fonte da verdade: os agendamentos concluídos do mês (e não os
  // lançamentos financeiros), pois é ali que moram o profissional
  // principal, o eventual assistente e as taxas de comissão específicas do
  // atendimento — Utils.apptCommissionSplit() faz a divisão entre os dois.
  function computeRows() {
    var range = currentRange();
    var appointments = DB.all("appointments").filter(function (a) { return a.status === "concluido" && Utils.commDate(a) >= range.start && Utils.commDate(a) <= range.end; });
    var employeesAll = DB.all("employees");
    // Índices montados uma única vez por chamada (em vez de um .find()/
    // .filter() varrendo o array inteiro para cada funcionário/agendamento
    // dentro dos loops abaixo) — mesmo resultado, custo O(n) em vez de
    // O(n²) para o período selecionado.
    var employeesById = {};
    employeesAll.forEach(function (e) { employeesById[e.id] = e; });
    var apptsByMainId = {}, apptsByAssistantId = {};
    appointments.forEach(function (a) {
      if (a.employeeId) (apptsByMainId[a.employeeId] || (apptsByMainId[a.employeeId] = [])).push(a);
      if (a.assistantId) (apptsByAssistantId[a.assistantId] || (apptsByAssistantId[a.assistantId] = [])).push(a);
    });
    var allTransactions = DB.all("transactions");
    // FECHAMENTO DEFINITIVO (19/11/2026): "Pago" agora vem do livro-razão de
    // comissão (Utils.commissionLedger) — item a item, não mais por período.
    // Um atendimento/gorjeta/consumo/esporádico que já entrou num pagamento
    // aparece pago em QUALQUER filtro e nunca volta a ser cobrado (ver o
    // comentário completo em utils.js). O critério antigo (o intervalo do
    // pagamento caber no filtro) fazia semanas que cruzam o mês e filtros
    // parciais mostrarem como "A Pagar" o que já tinha sido pago.
    var ledger = Utils.commissionLedger();
    var assistantIds = apptsByAssistantId;
    // Gorjetas do período (23/10/2026): repassadas 100% ao profissional,
    // dentro do "devido". Quem recebeu gorjeta aparece mesmo sem comissão.
    var tipsByEmployee = {};
    allTransactions.forEach(function (t) {
      if (!t.isTip || !t.employeeId) return;
      var td = Utils.linkedCommDate(t);
      if (td < Utils.TIP_COMMISSION_START || td < range.start || td > range.end) return;
      tipsByEmployee[t.employeeId] = true;
    });
    // BUG CORRIGIDO (19/11/2026): quem tem taxa padrão 0% sumia da lista mesmo
    // com atendimento concluído com comissão específica (ex.: 20% combinado no
    // próprio agendamento) — o valor nunca aparecia para pagar.
    var employees = employeesAll.filter(function (e) {
      if (Utils.isRenter(e)) return false; // sala alugada: não há comissão a pagar
      if (e.commissionRate > 0 || assistantIds[e.id] || tipsByEmployee[e.id]) return true;
      if ((apptsByMainId[e.id] || []).some(function (a) { return Number(a.commissionPercent) > 0; })) return true;
      // qualquer item ou pagamento no período (ex.: esporádico, consumo, pagamento sem item)
      var sm = Utils.commissionSummary(e.id, range, ledger);
      return sm.items.length > 0 || sm.excess.length > 0;
    });

    return employees.map(function (e) {
      var asMain = apptsByMainId[e.id] || [];
      var asAssistant = apptsByAssistantId[e.id] || [];
      // BUG CORRIGIDO (19/09/2026, incidente relatado pelo usuário): um
      // atendimento com forma de pagamento "Parceria" (cliente não paga
      // nada) estava entrando aqui exatamente como um atendimento normal —
      // Utils.apptCommissionSplit() não distingue Parceria, então o
      // "pote" calculado a partir de appt.commissionPercent (reaproveitado
      // por agenda.js para a % negociada de Parceria, ver
      // parceriaSplitFieldHtml) virava comissão de verdade, somada em
      // mainCommissionTotal e efetivamente paga ao profissional — caso
      // real: o atendimento de Parceria da Dra. Natasha foi contabilizado
      // como comissão comum para o Francisco. Parceria não pode gerar
      // comissão nem receita — a parte negociada do profissional agora vira
      // um DESCONTO (parceriaCostTotal), a mesma lógica já usada para
      // Consumo de Insumos, nunca uma soma em "Comissão".
      var payingMain = asMain.filter(function (a) { return !Utils.isParceriaAppt(a); });
      var serviceRevenue = round2(sumBy(payingMain, "price"));
      var mainCommissionTotal = 0;
      // Repasse a Assistente: quando o atendimento tem assistente, metade do
      // valor da comissão da assistente sai do bolso do profissional
      // principal (a outra metade é despesa do salão — ver
      // Utils.apptCommissionSplit e salonShare). Esse desconto já vem
      // embutido em mainCommission (split.pool − deductedFromMain), então
      // rastreamos aqui, à parte, só o valor descontado (pool − mainCommission)
      // para conseguir mostrá-lo de forma explícita nos detalhes e no
      // Extrato do Profissional — a pedido do usuário (16/09/2026), que
      // precisa conseguir justificar para o profissional de onde vem o
      // desconto na hora do pagamento. Não altera "Comissão" nem "Devido":
      // é só a mesma dedução, já aplicada, tornada visível.
      var assistantDeductionTotal = 0;
      var parceriaCostTotal = 0;
      var parceriaCostItems = [];
      asMain.forEach(function (a) {
        var split = Utils.apptCommissionSplit(a, e);
        if (Utils.isParceriaAppt(a)) {
          parceriaCostTotal += split.mainCommission;
          parceriaCostItems.push({
            appointmentId: a.id, date: a.date, time: a.time, clientId: a.clientId, serviceId: a.serviceId,
            baseValue: a.price, splitPct: round2(a.commissionPercent != null ? a.commissionPercent : (e.commissionRate || 0)),
            amount: split.mainCommission
          });
          return;
        }
        mainCommissionTotal += split.mainCommission;
        if (a.assistantId) assistantDeductionTotal += round2(split.pool - split.mainCommission);
      });
      var assistantCommissionTotal = 0;
      asAssistant.forEach(function (a) {
        if (Utils.isParceriaAppt(a)) return; // Parceria também não gera comissão para quem assistiu
        var mainEmp = employeesById[a.employeeId];
        assistantCommissionTotal += Utils.apptCommissionSplit(a, mainEmp).assistantCommission;
      });
      mainCommissionTotal = round2(mainCommissionTotal);
      assistantDeductionTotal = round2(assistantDeductionTotal);
      assistantCommissionTotal = round2(assistantCommissionTotal);
      parceriaCostTotal = round2(parceriaCostTotal);
      var baseComissao = round2(mainCommissionTotal + assistantCommissionTotal);
      var bonuses = bonusesFor(e.id);
      var bonusTotal = round2(sumBy(bonuses, "amount"));
      var consumo = window.Consumo ? Consumo.deductionForRange(e.id, range) : { total: 0, items: [] };
      var tips = Utils.tipsForRange(e.id, range);
      var tipTotal = tips.total;
      var sm = Utils.commissionSummary(e.id, range, ledger);
      // 16/12/2026: parte do profissional nas taxas de maquininha (desconto).
      var mfee = Utils.machineFeeShareForRange ? Utils.machineFeeShareForRange(e.id, range) : { total: 0, items: [] };
      // Devido = soma dos itens do período, com o valor do fechamento para o
      // que já foi pago (closedAdjustment ≠ 0 só quando um item já pago foi
      // alterado depois — o valor pago continua valendo, não é recalculado).
      var devido = round2(baseComissao + bonusTotal + tipTotal - consumo.total - parceriaCostTotal - mfee.total + sm.closedAdjustment);
      var pago = sm.pago;
      return {
        employee: e, serviceRevenue: serviceRevenue, atendimentos: asMain.length,
        mainCommissionTotal: mainCommissionTotal, assistantCommissionTotal: assistantCommissionTotal,
        assistantDeductionTotal: assistantDeductionTotal,
        parceriaCostTotal: parceriaCostTotal, parceriaCostItems: parceriaCostItems,
        baseComissao: baseComissao, bonusTotal: bonusTotal, tipTotal: tipTotal, tipItems: tips.items, consumoTotal: consumo.total, consumoItems: consumo.items,
        machineFeeTotal: mfee.total, machineFeeItems: mfee.items,
        // Saldo = o que AINDA falta pagar (itens em aberto). Valor "pago sem
        // item" (pagamento a mais / em duplicidade) entra em "Pago" e aparece
        // na auditoria, mas não vira crédito automático.
        devido: devido, pago: pago, saldo: sm.aPagar,
        closedAdjustment: sm.closedAdjustment, pagoSemItem: sm.pagoSemItem, excess: sm.excess,
        openItems: sm.openItems, aPagar: sm.aPagar, ledgerDevido: sm.devido
      };
    }).sort(function (a, b) { return b.devido - a.devido; });
  }

  var _commCatId = null;
  function commissionCatId() {
    if (_commCatId) return _commCatId;
    var c = DB.findOne("categories", function (x) { return x.name === "Comissões"; });
    _commCatId = c ? c.id : null;
    return _commCatId;
  }

  // Pagamentos de comissão do profissional ligados ao período em exibição:
  // os que quitaram algum item com data no período, mais os que ficaram com
  // valor "sem item" ancorado no período (ver Utils.commissionSummary). Usado
  // pelo relatório em Excel, uma linha por pagamento, para conferência.
  function paymentsFor(employeeId) {
    var range = currentRange();
    var L = Utils.commissionLedger();
    var sm = Utils.commissionSummary(employeeId, range, L);
    var ids = {};
    sm.items.forEach(function (it) { (it.txnIds || []).forEach(function (id) { ids[id] = true; }); });
    sm.excess.forEach(function (x) { ids[x.txn.id] = true; });
    return L.payments.filter(function (t) { return ids[t.id]; })
      .sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); });
  }

  function commStatusLabel(r) {
    return r.saldo <= 0.01 ? "Pago" : (r.pago > 0.005 ? "Parcial" : "A Pagar");
  }

  // `precomputedRows` (opcional): evita chamar computeRows() de novo quando
  // quem chamou render() já tinha acabado de calcular as linhas por outro
  // motivo (ver refreshGrandTotal abaixo) — computeRows() é O(funcionários ×
  // agendamentos/lançamentos do mês), então recalcular duas vezes na mesma
  // interação do usuário é desperdício sem necessidade.
  function render(precomputedRows) {
    var rows = precomputedRows || computeRows();
    var totalDevido = rows.reduce(function (s, r) { return s + r.devido; }, 0);
    // KPI "Comissão Paga" = o que foi pago DOS ITENS do período (Devido − Paga =
    // Saldo). Valor pago a mais/em duplicidade fica na Auditoria e na linha do
    // profissional ("sem item"), não infla o cartão.
    var totalPago = rows.reduce(function (s, r) { return s + r.pago - (r.pagoSemItem || 0); }, 0);
    var totalAberto = rows.reduce(function (s, r) { return s + Math.max(0, r.saldo); }, 0);

    renderAudit();
    renderOpenCutInfo();
    var chartSub = document.getElementById("com-chart-sub");
    if (chartSub) chartSub.textContent = "Período: " + periodLabel();
    var rankingSub = document.getElementById("com-ranking-sub");
    if (rankingSub) rankingSub.textContent = "Top profissionais por valor devido — " + periodLabel();

    document.getElementById("com-summary").innerHTML = [
      kpi("Comissão Devida", Utils.fmtMoney(totalDevido), "fa-calculator", "#0eb8d9", "#dbf7fc",
        "Soma do que todos os profissionais ganharam de comissão pelos atendimentos concluídos dentro do período selecionado — não importa se já foi pago ou não."),
      kpi("Comissão Paga", Utils.fmtMoney(totalPago), "fa-circle-check", "#1baf7a", "#e2f5ec",
        "Quanto da comissão deste período já foi fechada e paga. Cada atendimento, gorjeta, consumo ou esporádico que entrou num pagamento aparece como pago em qualquer filtro — não depende mais do período usado ao pagar."),
      kpi("Saldo em Aberto", Utils.fmtMoney(totalAberto), "fa-hourglass-half", "#b7791f", "#fdf2df",
        "O que ainda falta pagar: só os itens deste período que ainda não entraram em nenhum fechamento."),
      kpi("Profissionais Comissionados", String(rows.length), "fa-users", "#4a3aa7", "#ece8f8"),
      kpi("Descontos de Comissionamento Esporádico", Utils.fmtMoney(sporadicDiscountTotal()), "fa-scissors", "#c23b3b", "#fbe6e6")
    ].join("");

    Charts.bar({
      container: document.getElementById("chart-commission"),
      categories: rows.map(function (r) { return r.employee.name; }),
      series: [
        { name: "Devido", color: Charts.palette[0], data: rows.map(function (r) { return r.devido; }) },
        { name: "Pago", color: Charts.palette[2], data: rows.map(function (r) { return r.pago; }) }
      ],
      height: 260,
      valueFormatter: function (v) { return Utils.fmtMoney(v); },
      emptyMessage: "Sem profissionais comissionados"
    });

    // Ranking — profissional que mais recebe no mês (ordenado por "Devido")
    var rankingEl = document.getElementById("chart-commission-ranking");
    if (rankingEl) {
      Charts.rankingList({
        container: rankingEl,
        items: rows.map(function (r) { return { label: r.employee.name, value: round2(r.devido) }; }),
        maxItems: 10,
        valueFormatter: function (v) { return Utils.fmtMoney(v); },
        emptyMessage: "Sem dados de comissionamento neste mês"
      });
    }

    var tbl = document.getElementById("tbl-commission");
    // limpa seleções de profissionais que não estão mais elegíveis (saldo quitado, mudou de mês etc.)
    var payableIds = {};
    rows.forEach(function (r) { if (r.saldo > 0.01) payableIds[r.employee.id] = true; });
    Object.keys(selectedIds).forEach(function (id) { if (!payableIds[id]) delete selectedIds[id]; });

    if (!rows.length) {
      Utils.emptyTable(tbl, "fa-face-frown", "Nenhum profissional comissionado");
      updateBulkBar();
      return;
    }
    rows = Utils.sortBy(rows, commissionSortState, COMMISSION_SORT_GETTERS);
    // A pedido do usuário (11/09/2026, correção): a coluna "Ajustes" (com os
    // lançamentos empilhados linha a linha) dava a impressão de que esses
    // valores eram só informativos, ainda não descontados do "Devido" — e a
    // ordem das colunas (Devido antes de Ajustes) reforçava essa impressão
    // errada, mesmo o desconto já estando aplicado em computeRows() (devido
    // = baseComissao + bonusTotal - consumoTotal). Corrigido em duas
    // frentes: (1) renomeada para "Descontos/Acréscimos" e reduzida a um
    // único valor somado (esporádico líquido − consumo de insumos), sem
    // itemizar linha a linha — quem quiser o detalhe abre "Ver detalhes";
    // (2) reordenada para ficar ENTRE "Comissão" (base, antes de qualquer
    // desconto/acréscimo) e "Devido" (final, depois de aplicado), para a
    // tabela se ler como uma conta da esquerda para a direita: Comissão →
    // Descontos/Acréscimos → Devido. A comissão como assistente de outro
    // profissional não entra nessa coluna — ela já é comissão de verdade
    // (não um ajuste), por isso soma dentro de "Comissão" (baseComissao).
    var paidThroughMap = openCut(Utils.todayISO()).paidThrough;
    tbl.innerHTML = '<thead><tr><th class="com-col-check"><input type="checkbox" id="com-select-all"></th>' +
      Utils.thSort("Profissional", "employee", commissionSortState) +
      Utils.thSort("Atend.", "atendimentos", commissionSortState, { className: "text-right" }) +
      Utils.thSort("Receita", "serviceRevenue", commissionSortState, { className: "text-right" }) +
      Utils.thSort("Comissão", "baseComissao", commissionSortState, { className: "text-right" }) +
      '<th class="text-right">Descontos/Acréscimos</th>' +
      Utils.thSort("Devido", "devido", commissionSortState, { className: "text-right", title: "O que esse profissional ganhou de comissão pelos atendimentos concluídos dentro do período selecionado — não importa se já foi pago ou não." }) +
      Utils.thSort("Pago", "pago", commissionSortState, { className: "text-right", title: "O que já foi de fato pago a esse profissional, dentro do período selecionado. Pode não bater com \"Devido\" por causa do pagamento semanal atravessando a virada do mês — ver \"Ver detalhes\"." }) +
      Utils.thSort("Saldo", "saldo", commissionSortState, { className: "text-right", title: "\"Devido\" menos \"Pago\". Pode variar um pouco pelo mesmo motivo — isso não é um erro." }) +
      '<th class="com-col-actions"></th></tr></thead><tbody>' +
      rows.map(function (r) {
        var status = commStatusBadgeHtml(r);
        // Aviso discreto sob "Comissão" quando parte dela já saiu para pagar
        // assistente(s) — o valor completo (o que foi de fato descontado)
        // só aparece em "Ver detalhes", mas esse aviso já sinaliza que existe
        // algo a explicar, sem precisar abrir o modal para descobrir.
        var asstHintHtml = r.assistantDeductionTotal > 0.005
          ? '<div class="small text-danger">-' + Utils.fmtMoney(r.assistantDeductionTotal) + ' repasse assistente</div>'
          : '';
        var netAdjust = round2(r.bonusTotal + (r.tipTotal || 0) - r.consumoTotal - r.parceriaCostTotal - (r.machineFeeTotal || 0));
        var adjustHtml;
        if (Math.abs(netAdjust) < 0.005) {
          adjustHtml = '<span class="small text-muted">—</span>';
        } else if (netAdjust > 0) {
          adjustHtml = '<span class="text-num font-bold text-success">+' + Utils.fmtMoney(netAdjust) + '</span>';
        } else {
          adjustHtml = '<span class="text-num font-bold text-danger">-' + Utils.fmtMoney(Math.abs(netAdjust)) + '</span>';
        }
        // a nota de gorjeta vale para qualquer sinal do ajuste líquido (ex.: bônus negativo + gorjeta)
        if (r.tipTotal > 0.005) adjustHtml += '<div class="small text-muted">inclui ' + Utils.fmtMoney(r.tipTotal) + ' de gorjeta</div>';
        if (r.machineFeeTotal > 0.005) adjustHtml += '<div class="small text-muted">inclui -' + Utils.fmtMoney(r.machineFeeTotal) + ' de taxas de maquininha</div>';
        return '<tr>' +
          '<td class="com-col-check">' + (r.saldo > 0.01 ? '<input type="checkbox" class="com-row-check" data-id="' + r.employee.id + '"' + (selectedIds[r.employee.id] ? " checked" : "") + '>' : "") + '</td>' +
          '<td><div class="flex items-center gap-8">' + Utils.avatarHtml(r.employee.name, r.employee.photoDataUrl) +
            '<div><div>' + Utils.escapeHtml(r.employee.name) + '</div><div class="small text-muted">' + Utils.escapeHtml(r.employee.role) + '</div>' +
            (paidThroughMap[r.employee.id] ? '<div class="small text-muted" title="Data do item mais recente já pago a este profissional">Pago até ' + Utils.fmtDate(paidThroughMap[r.employee.id]) + '</div>' : '<div class="small text-muted">Nenhum pagamento registrado</div>') +
            '</div></div></td>' +
          '<td class="text-right text-num">' + r.atendimentos + '</td>' +
          '<td class="text-right text-num">' + Utils.fmtMoney(r.serviceRevenue) + '</td>' +
          '<td class="text-right"><div class="text-num">' + Utils.fmtMoney(r.baseComissao) + '</div><div class="small text-muted">' + r.employee.commissionRate + '%</div>' + asstHintHtml + '</td>' +
          '<td class="text-right com-col-ajustes">' + adjustHtml + '</td>' +
          '<td class="text-right text-num font-bold">' + Utils.fmtMoney(r.devido) + '</td>' +
          '<td class="text-right"><div class="text-num text-success">' + Utils.fmtMoney(r.pago) + '</div>' +
            '</td>' +
          '<td class="text-right"><div class="text-num font-bold ' + (r.saldo > 0.01 ? "text-danger" : "") + '">' + Utils.fmtMoney(Math.max(0, r.saldo)) + '</div>' + status + '</td>' +
          '<td class="com-col-actions"><div class="flex gap-6 justify-end">' +
            '<button class="btn btn-icon btn-ghost" data-details="' + r.employee.id + '" title="Ver detalhes"><i class="fa-solid fa-circle-info"></i></button>' +
            (r.saldo > 0.01 ? '<button class="btn btn-icon btn-primary" data-pay="' + r.employee.id + '" title="Registrar pagamento"><i class="fa-solid fa-hand-holding-dollar"></i></button>' : "") +
          '</div></td>' +
          '</tr>';
      }).join("") + '</tbody>';

    Utils.wireSortHeaders(tbl, commissionSortState, function () { render(); });
    Utils.qsa("[data-pay]", tbl).forEach(function (b) {
      b.addEventListener("click", function () { registerPayment(b.getAttribute("data-pay")); });
    });
    Utils.qsa("[data-details]", tbl).forEach(function (b) {
      b.addEventListener("click", function () { openDetailsModal(b.getAttribute("data-details")); });
    });
    Utils.qsa(".com-row-check", tbl).forEach(function (cb) {
      cb.addEventListener("change", function () {
        var id = cb.getAttribute("data-id");
        if (cb.checked) selectedIds[id] = true; else delete selectedIds[id];
        updateSelectAllState(rows);
        updateBulkBar();
      });
    });
    var selectAll = document.getElementById("com-select-all");
    if (selectAll) {
      selectAll.addEventListener("change", function () {
        rows.forEach(function (r) { if (r.saldo > 0.01) { if (selectAll.checked) selectedIds[r.employee.id] = true; else delete selectedIds[r.employee.id]; } });
        Utils.qsa(".com-row-check", tbl).forEach(function (cb) { cb.checked = selectAll.checked; });
        updateBulkBar();
      });
      updateSelectAllState(rows);
    }
    updateBulkBar();
  }

  // AUDITORIA (19/11/2026) — OCULTA a pedido do João (19/11/2026): as caixas
  // "possível pagamento em duplicidade" e "fechamentos antigos pagos abaixo do valor
  // calculado hoje" confundiam a equipe (a conferência paralela da Luiza bate com o
  // sistema e esses pagamentos já eram considerados pagos). Nada foi apagado e o cálculo
  // continua o mesmo: Utils.commissionLedger() ainda produz `excess` e `shortfalls`;
  // só deixou de ser exibido. Para reexibir, é só voltar a montar o HTML a partir deles.
  function renderAudit() {
    var el = document.getElementById("com-audit");
    if (el) el.innerHTML = "";
  }

  function updateSelectAllState(rows) {
    var selectAll = document.getElementById("com-select-all");
    if (!selectAll) return;
    var payable = rows.filter(function (r) { return r.saldo > 0.01; });
    var selectedCount = payable.filter(function (r) { return selectedIds[r.employee.id]; }).length;
    selectAll.checked = payable.length > 0 && selectedCount === payable.length;
    selectAll.indeterminate = selectedCount > 0 && selectedCount < payable.length;
  }

  function updateBulkBar() {
    var count = Object.keys(selectedIds).length;
    var bar = document.getElementById("com-bulk-bar");
    if (!bar) return;
    bar.classList.toggle("show", count > 0);
    document.getElementById("com-bulk-count").textContent = count + (count === 1 ? " profissional selecionado" : " profissionais selecionados");
  }

  function bulkRegisterPayment() {
    var ids = Object.keys(selectedIds);
    if (!ids.length) return;
    var rows = computeRows();
    var today = Utils.todayISO();
    var range = currentRange();
    var refMonth = referenceMonthKey();
    var count = 0, total = 0;
    var ccRh = DB.findOne("costCenters", function (c) { return c.key === "rh"; });
    DB.batch(function () {
      ids.forEach(function (id) {
        var row = rows.find(function (r) { return r.employee.id === id; });
        if (!row || row.saldo <= 0.01) return;
        var txn = {
          type: "despesa", description: "Comissão - " + row.employee.name + " (ref. " + periodLabel() + ")",
          amount: round2(row.saldo), date: today, categoryId: commissionCatId(),
          costCenterId: ccRh ? ccRh.id : null,
          paymentMethod: "Transferência", status: "pago", employeeId: row.employee.id,
          relatedMonth: refMonth, relatedRangeStart: range.start, relatedRangeEnd: range.end, reconciled: false,
          // Fechamento definitivo: os itens quitados por este pagamento.
          commissionItems: closingItemsOf(row)
        };
        DB.insert("transactions", txn);
        total += row.saldo;
        count++;
      });
    });
    Utils.invalidateCommissionLedger();
    DB.log("Comissão", "Registrou pagamento em lote de comissão para " + count + " profissional(is) — " + Utils.fmtMoney(total) + " (ref. " + periodLabel() + ") — fechamento definitivo dos itens do período");
    Toast.show(count + " pagamento(s) de comissão registrado(s)", "success");
    selectedIds = {};
    render();
  }

  // Shows every completed appointment that contributed to a professional's
  // commission total for the selected month, with the value composition —
  // separando o que veio como profissional principal do que veio como
  // assistente de outro profissional, quando aplicável.
  function openDetailsModal(employeeId) {
    var rows = computeRows();
    var row = rows.find(function (r) { return r.employee.id === employeeId; });
    if (!row) return;
    var e = row.employee;
    var services = DB.all("services"), clients = DB.all("clients"), employeesAll = DB.all("employees");
    var servicesById = {}; services.forEach(function (s) { servicesById[s.id] = s; });
    var clientsById = {}; clients.forEach(function (c) { clientsById[c.id] = c; });
    var employeesById = {}; employeesAll.forEach(function (x) { employeesById[x.id] = x; });
    var range = currentRange();
    var apptsAll = DB.all("appointments").filter(function (a) { return a.status === "concluido" && Utils.commDate(a) >= range.start && Utils.commDate(a) <= range.end; });
    var apptsMain = apptsAll.filter(function (a) { return a.employeeId === employeeId; }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });
    var apptsAsst = apptsAll.filter(function (a) { return a.assistantId === employeeId; }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });

    function lineHtml(a, commissionValue, roleLabel) {
      var s = servicesById[a.serviceId];
      var c = clientsById[a.clientId];
      return '<tr>' +
        '<td>' + Utils.fmtDate(a.date) + ' · ' + a.time + Utils.lateNoteHtml(a) + '</td>' +
        '<td>' + Utils.escapeHtml(c ? c.name : "-") + '</td>' +
        '<td>' + Utils.escapeHtml(s ? s.name : "-") + (roleLabel ? ' <span class="small text-muted">(' + roleLabel + ')</span>' : '') + '</td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(a.price) + '</td>' +
        '<td class="text-right text-num font-bold">' + Utils.fmtMoney(commissionValue) + '</td>' +
        '</tr>';
    }

    // "Produtos" mostra, por atendimento, a parte do profissional no
    // consumo de insumos lançado naquele atendimento específico (Agenda →
    // Concluir Atendimento, sempre 50/50) — mesmo padrão já usado no
    // Extrato do Profissional (ver extrato-comissao.js). Consumo lançado
    // manualmente no Estoque (percentual ajustável, ver estoque.js), sem
    // vínculo com um atendimento, não aparece aqui linha a linha, só no
    // total do subtítulo abaixo (consumoSectionHtml) e no KPI.
    var consumoByAppt = {};
    (row.consumoItems || []).forEach(function (c) {
      if (!c.appointmentId) return;
      consumoByAppt[c.appointmentId] = round2((consumoByAppt[c.appointmentId] || 0) + c.employeeShare);
    });
    var linkedConsumoTotal = 0;
    var linkedAsstDeductTotal = 0;
    var mainLinesHtml = apptsMain.map(function (a) {
      var s = servicesById[a.serviceId];
      var c = clientsById[a.clientId];
      var isParc = Utils.isParceriaAppt(a);
      var split = Utils.apptCommissionSplit(a, e);
      var apptConsumo = consumoByAppt[a.id] || 0;
      linkedConsumoTotal += apptConsumo;
      // Repasse Assistente, linha a linha: quanto do valor QUE SERIA da
      // comissão principal saiu para custear a assistente naquele
      // atendimento específico (a outra metade, salonShare, é despesa do
      // salão — mostrada por extenso no rótulo do serviço, com o nome da
      // assistente, para o profissional entender exatamente de onde vem o
      // desconto — a pedido do usuário, 16/09/2026). Não se aplica a
      // Parceria (19/09/2026): sem comissão de verdade, não há repasse.
      var apptAsstDeduct = 0;
      var label = null;
      if (a.assistantId && !isParc) {
        apptAsstDeduct = round2(split.pool - split.mainCommission);
        linkedAsstDeductTotal += apptAsstDeduct;
        var asstEmp = employeesById[a.assistantId];
        label = "assistida por " + Utils.escapeHtml(asstEmp ? asstEmp.name : "assistente") + " — repasse total " +
          Utils.fmtMoney(split.assistantCommission) + " (" + Utils.fmtMoney(apptAsstDeduct) + " seu + " + Utils.fmtMoney(split.salonShare) + " do salão)";
      }
      // Parceria (19/09/2026): nem cobrança do cliente, nem comissão — as
      // colunas "Valor Cobrado" e "Comissão" mostram R$0,00 aqui (o valor
      // negociado e o desconto correspondente aparecem à parte, na seção
      // "Desconto por Atendimentos em Parceria" logo abaixo).
      var parceriaBadge = isParc ? ' <span class="badge badge-info">Parceria</span>' : '';
      return '<tr' + (isParc ? ' class="text-muted"' : '') + '>' +
        '<td>' + Utils.fmtDate(a.date) + ' · ' + a.time + Utils.lateNoteHtml(a) + '</td>' +
        '<td>' + Utils.escapeHtml(c ? c.name : "-") + '</td>' +
        '<td>' + Utils.escapeHtml(s ? s.name : "-") + (label ? ' <span class="small text-muted">(' + label + ')</span>' : '') + parceriaBadge + '</td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(isParc ? 0 : a.price) + '</td>' +
        '<td class="text-right text-num' + (apptConsumo > 0 ? ' text-danger' : ' text-muted') + '">' + (apptConsumo > 0 ? "- " + Utils.fmtMoney(apptConsumo) : "-") + '</td>' +
        '<td class="text-right text-num' + (apptAsstDeduct > 0 ? ' text-danger' : ' text-muted') + '">' + (apptAsstDeduct > 0 ? "- " + Utils.fmtMoney(apptAsstDeduct) : "-") + '</td>' +
        '<td class="text-right text-num font-bold">' + Utils.fmtMoney(isParc ? 0 : split.mainCommission) + '</td>' +
        '</tr>';
    }).join("");

    var asstSectionHtml = "";
    if (apptsAsst.length) {
      var asstLinesHtml = apptsAsst.map(function (a) {
        var mainEmp = employeesById[a.employeeId];
        var split = Utils.apptCommissionSplit(a, mainEmp);
        // Parceria não gera comissão nem para o assistente (ver computeRows) —
        // a linha aparece com R$ 0,00 para bater com o subtotal (19/11/2026).
        return lineHtml(a, Utils.isParceriaAppt(a) ? 0 : split.assistantCommission, mainEmp ? "assistindo " + mainEmp.name : "assistente");
      }).join("");
      asstSectionHtml = '<h4 style="font-size:14px;margin-top:18px;margin-bottom:8px;">Atendimentos como Assistente</h4>' +
        '<table class="data-table"><thead><tr><th>Data/Hora</th><th>Cliente</th><th>Serviço</th><th class="text-right">Valor Cobrado</th><th class="text-right">Comissão</th></tr></thead>' +
        '<tbody>' + asstLinesHtml + '</tbody>' +
        '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="4">Subtotal como assistente</td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(row.assistantCommissionTotal) + '</td></tr></tfoot></table>';
    }

    var body =
      '<div class="mb-16">' +
        '<div class="flex justify-between small"><span>Profissional</span><span class="font-bold">' + Utils.escapeHtml(e.name) + ' — ' + Utils.escapeHtml(e.role) + '</span></div>' +
        '<div class="flex justify-between small mt-8"><span>Período de referência</span><span class="font-bold">' + Utils.escapeHtml(periodLabel()) + '</span></div>' +
        '<div class="flex justify-between small mt-8"><span>Taxa de comissão padrão</span><span class="font-bold">' + e.commissionRate + '%</span></div>' +
      '</div>' +
      '<h4 style="font-size:14px;margin-bottom:8px;">Atendimentos como Profissional Principal</h4>' +
      '<table class="data-table">' +
      '<thead><tr><th>Data/Hora</th><th>Cliente</th><th>Serviço</th><th class="text-right">Valor Cobrado</th><th class="text-right">Produtos</th><th class="text-right">Repasse Assistente</th><th class="text-right">Comissão</th></tr></thead>' +
      '<tbody>' + (mainLinesHtml || '<tr><td colspan="7" class="text-center text-muted">Nenhum atendimento concluído neste período</td></tr>') + '</tbody>' +
      '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="3">Total (' + apptsMain.length + ' atendimento' + (apptsMain.length === 1 ? "" : "s") + ')</td>' +
      '<td class="text-right text-num">' + Utils.fmtMoney(row.serviceRevenue) + '</td>' +
      '<td class="text-right text-num' + (linkedConsumoTotal > 0 ? ' text-danger' : '') + '">' + (linkedConsumoTotal > 0 ? "- " + Utils.fmtMoney(round2(linkedConsumoTotal)) : "-") + '</td>' +
      '<td class="text-right text-num' + (linkedAsstDeductTotal > 0 ? ' text-danger' : '') + '">' + (linkedAsstDeductTotal > 0 ? "- " + Utils.fmtMoney(round2(linkedAsstDeductTotal)) : "-") + '</td>' +
      '<td class="text-right text-num">' + Utils.fmtMoney(row.mainCommissionTotal) + '</td></tr></tfoot>' +
      '</table>' +
      asstSectionHtml +
      tipsSectionHtml(row) +
      consumoSectionHtml(row) +
      parceriaSectionHtml(row) +
      machineFeeSectionHtml(row) +
      '<div class="flex items-center justify-between mt-16 mb-8">' +
        '<h4 style="font-size:14px;">Comissionamento Esporádico do Período</h4>' +
        '<button type="button" class="btn btn-sm btn-outline" id="dm-add-bonus"><i class="fa-solid fa-plus"></i> Novo Lançamento</button>' +
      '</div>' +
      '<div id="dm-bonus-section"></div>' +
      resumoCalculoHtml(row) +
      '<div class="flex justify-between mt-16" style="font-weight:800;font-size:15px;border-top:2px solid var(--border-color);padding-top:10px;">' +
        '<span>Total Devido</span><span id="dm-grand-total">' + Utils.fmtMoney(row.devido) + '</span>' +
      '</div>' +
      '<div class="flex justify-between mt-8 small text-success"><span>(−) Pago no Período<i class="fa-solid fa-circle-info kpi-info-icon" title="O que já foi de fato pago a este profissional dentro do período selecionado. Pode ser diferente do que ele ganhou nesse mesmo período, porque o pagamento é semanal e uma semana pode atravessar a virada do mês." style="text-transform:none;"></i></span><span class="text-num" id="dm-recap-pago">' + (row.pago > 0.005 ? "- " + Utils.fmtMoney(row.pago) : Utils.fmtMoney(0)) + '</span></div>' +
      '<div class="flex justify-between mt-8" style="font-weight:800;font-size:15px;border-top:1px solid var(--border-color);padding-top:10px;">' +
        '<span>Saldo em Aberto</span><span><span class="' + (row.saldo > 0.01 ? "text-danger" : "text-success") + '" id="dm-grand-saldo">' + Utils.fmtMoney(Math.max(0, row.saldo)) + '</span> <span id="dm-grand-status">' + commStatusBadgeHtml(row) + '</span></span>' +
      '</div>' +
      paymentsSectionHtml(employeeId);

    var box = Modal.open({ title: "Detalhes da Comissão — " + e.name, wide: true, bodyHtml: body });

    function renderBonusSection() {
      var bonuses = bonusesFor(employeeId);
      var sec = box.querySelector("#dm-bonus-section");
      if (!bonuses.length) {
        sec.innerHTML = '<div class="small text-muted">Nenhum comissionamento esporádico lançado para este período.</div>';
      } else {
        sec.innerHTML = '<table class="data-table">' +
          '<thead><tr><th>Data</th><th>Descrição</th><th>Tipo</th><th class="text-right">Valor</th><th></th></tr></thead>' +
          '<tbody>' + bonuses.map(function (b) {
            var tipoLabel = b.kind === "percentual" ? "Percentual sobre venda (" + b.refPercent + "% de " + Utils.fmtMoney(b.refValue) + ")" :
              b.kind === "desconto" ? "Desconto / dedução" : "Valor fixo";
            var valClass = b.amount < 0 ? "text-danger" : "";
            return '<tr>' +
              '<td>' + (b.date ? Utils.fmtDate(b.date) : '<span class="small text-muted">' + Utils.monthLabel(b.month + "-01") + '</span>') + '</td>' +
              '<td>' + Utils.escapeHtml(b.description) + '</td>' +
              '<td>' + tipoLabel + '</td>' +
              '<td class="text-right text-num font-bold ' + valClass + '">' + (b.amount < 0 ? "- " + Utils.fmtMoney(Math.abs(b.amount)) : Utils.fmtMoney(b.amount)) + '</td>' +
              '<td><button class="btn btn-icon btn-ghost" data-del-bonus="' + b.id + '" title="Remover"><i class="fa-solid fa-trash"></i></button></td>' +
              '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="3">Subtotal</td>' +
          '<td class="text-right text-num">' + Utils.fmtMoney(round2(sumBy(bonuses, "amount"))) + '</td><td></td></tr></tfoot>' +
          '</table>';
        Utils.qsa("[data-del-bonus]", sec).forEach(function (btn) {
          btn.addEventListener("click", function () {
            Modal.confirm({
              title: "Remover lançamento", message: "Deseja remover este lançamento de comissionamento esporádico?", danger: true,
              onConfirm: function () {
                var bonus = DB.get("commissionBonuses", btn.getAttribute("data-del-bonus"));
                DB.remove("commissionBonuses", btn.getAttribute("data-del-bonus"));
                if (bonus) DB.log("Comissão", "Removeu o lançamento \"" + bonus.description + "\" de " + e.name);
                Toast.show("Lançamento removido", "success");
                refreshGrandTotal();
              }
            });
          });
        });
      }
    }

    function refreshGrandTotal() {
      var rows = computeRows(); // uma única chamada — reaproveitada abaixo
      var newRow = rows.find(function (r) { return r.employee.id === employeeId; });
      if (newRow) {
        box.querySelector("#dm-grand-total").textContent = Utils.fmtMoney(newRow.devido);
        // Só a linha de Esporádico do resumo muda com o lançamento/remoção
        // feito no próprio modal — as demais (comissão bruta, repasse
        // assistente, consumo) dependem do período/atendimentos, que não
        // mudam enquanto o modal está aberto.
        var bonusEl = box.querySelector("#dm-recap-bonus");
        if (bonusEl) {
          bonusEl.textContent = (newRow.bonusTotal < 0 ? "- " + Utils.fmtMoney(Math.abs(newRow.bonusTotal)) : Utils.fmtMoney(newRow.bonusTotal));
        }
        // "Pago" não muda (é o que já foi de fato pago antes de abrir o
        // modal), mas o "Saldo em Aberto" e o selo de status dependem do
        // "Total Devido", então precisam recalcular junto — a pedido do
        // usuário (19/09/2026), para o modal nunca mostrar um total que
        // pareça conflitar com o Pago/Saldo já exibidos na tabela.
        var saldoEl = box.querySelector("#dm-grand-saldo");
        if (saldoEl) {
          saldoEl.textContent = Utils.fmtMoney(Math.max(0, newRow.saldo));
          saldoEl.className = newRow.saldo > 0.01 ? "text-danger" : "text-success";
        }
        var statusEl = box.querySelector("#dm-grand-status");
        if (statusEl) { statusEl.innerHTML = commStatusBadgeHtml(newRow); }
      }
      renderBonusSection();
      render(rows); // keep the page-level table/summary in sync while the modal is open
    }

    renderBonusSection();
    box.querySelector("#dm-add-bonus").addEventListener("click", function () {
      openBonusModal(employeeId, refreshGrandTotal);
    });
  }

  // Resumo do Cálculo — recapitula, do começo ao fim, como se chega no
  // "Total Devido" a partir da comissão bruta, para o profissional conseguir
  // conferir sozinho (ou o administrador justificar na hora) de onde vem
  // cada desconto/acréscimo, incluindo o repasse a assistente(s), que antes
  // ficava só embutido dentro de "Comissão" sem nenhuma linha própria — a
  // pedido do usuário (16/09/2026). Não recalcula nada: só reapresenta, em
  // formato de extrato, os mesmos valores que já compõem row.devido.
  function resumoCalculoHtml(row) {
    var mainGross = round2(row.mainCommissionTotal + row.assistantDeductionTotal);
    var lines = [];
    lines.push({ label: "Comissão como Profissional Principal (bruta, antes do repasse a assistente)", value: mainGross });
    if (row.assistantDeductionTotal > 0.005) {
      lines.push({ label: "(−) Repasse a Assistente(s)", value: -row.assistantDeductionTotal, danger: true });
    }
    if (row.assistantCommissionTotal > 0.005) {
      lines.push({ label: "(+) Comissão como Assistente de Outro Profissional", value: row.assistantCommissionTotal, success: true });
    }
    lines.push({ label: "= Comissão do Período", value: row.baseComissao, strong: true });
    var rowsHtml = lines.map(function (l) {
      var cls = l.danger ? " text-danger" : (l.success ? " text-success" : "");
      var weight = l.strong ? "font-weight:700;" : "";
      var valText = l.value < 0 ? "- " + Utils.fmtMoney(Math.abs(l.value)) : Utils.fmtMoney(l.value);
      return '<div class="flex justify-between small mt-8' + cls + '" style="' + weight + '"><span>' + l.label + '</span><span class="text-num">' + valText + '</span></div>';
    }).join("");
    var bonusValText = row.bonusTotal < 0 ? "- " + Utils.fmtMoney(Math.abs(row.bonusTotal)) : Utils.fmtMoney(row.bonusTotal);
    rowsHtml += '<div class="flex justify-between small mt-8"><span>(+/−) Comissionamento Esporádico do Período</span><span class="text-num" id="dm-recap-bonus">' + bonusValText + '</span></div>';
    if (row.tipTotal > 0.005) {
      rowsHtml += '<div class="flex justify-between small mt-8 text-success"><span>(+) Gorjetas (repassadas 100% ao profissional)</span><span class="text-num">' + Utils.fmtMoney(row.tipTotal) + '</span></div>';
    }
    if (row.consumoTotal > 0.005) {
      rowsHtml += '<div class="flex justify-between small mt-8 text-danger"><span>(−) Consumo de Insumos</span><span class="text-num">- ' + Utils.fmtMoney(row.consumoTotal) + '</span></div>';
    }
    if (row.parceriaCostTotal > 0.005) {
      rowsHtml += '<div class="flex justify-between small mt-8 text-danger"><span>(−) Atendimentos em Parceria</span><span class="text-num">- ' + Utils.fmtMoney(row.parceriaCostTotal) + '</span></div>';
    }
    if (row.machineFeeTotal > 0.005) {
      var pctTxt = row.machineFeeItems.length ? row.machineFeeItems[0].percent + "% " : "";
      rowsHtml += '<div class="flex justify-between small mt-8 text-danger"><span>(−) Taxas de maquininha (' + pctTxt + 'por conta do profissional)</span><span class="text-num">- ' + Utils.fmtMoney(row.machineFeeTotal) + '</span></div>';
    }
    return '<div class="mt-16" style="border-top:1px solid var(--border-color);padding-top:12px;">' +
      '<h4 style="font-size:14px;margin-bottom:4px;">Resumo do Cálculo</h4>' +
      '<div class="small text-muted mb-8">Da comissão bruta até o total devido — use esta lista para justificar o valor final ao profissional.</div>' +
      rowsHtml +
      '</div>';
  }

  // Mostra o consumo de insumos (ml/g) lançado para o profissional no
  // período — a parte dele (desconta do Devido, 50% por padrão, mas pode
  // ser outro percentual quando ajustado no lançamento em Estoque) já virou
  // despesa da empresa em Lançamentos pela outra parte (ver
  // assets/js/consumo.js).
  // Gorjetas do período — repassadas integralmente ao profissional (o cliente
  // paga tudo ao salão; não há % do salão sobre a gorjeta).
  function tipsSectionHtml(row) {
    if (!row.tipItems || !row.tipItems.length) return "";
    var clients = DB.all("clients");
    var linesHtml = row.tipItems.map(function (t) {
      var c = clients.find(function (x) { return x.id === t.clientId; });
      return '<tr><td>' + Utils.fmtDate(t.date) + '</td><td>' + Utils.escapeHtml(c ? c.name : "-") + '</td>' +
        '<td class="text-right text-num font-bold text-success">+ ' + Utils.fmtMoney(t.amount) + '</td></tr>';
    }).join("");
    return '<h4 style="font-size:14px;margin-top:18px;margin-bottom:8px;">Gorjetas do Período</h4>' +
      '<div class="small text-muted mb-8">Repassadas 100% ao profissional, sem percentual do salão.</div>' +
      '<table class="data-table"><thead><tr><th>Data</th><th>Cliente</th><th class="text-right">Gorjeta</th></tr></thead>' +
      '<tbody>' + linesHtml + '</tbody>' +
      '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="2">Total</td><td class="text-right text-num">' + Utils.fmtMoney(row.tipTotal) + '</td></tr></tfoot></table>';
  }

  function consumoSectionHtml(row) {
    if (!row.consumoItems || !row.consumoItems.length) return "";
    var products = DB.all("products");
    var linesHtml = row.consumoItems.map(function (c) {
      var p = products.find(function (x) { return x.id === c.productId; });
      var pct = c.employeeSharePercent != null ? c.employeeSharePercent : 50;
      return '<tr>' +
        '<td>' + Utils.fmtDate(c.date) + '</td>' +
        '<td>' + Utils.escapeHtml(p ? p.name : "-") + '</td>' +
        '<td class="text-right text-num">' + (window.Consumo ? Consumo.fmtQty(c.quantity, c.unit) : c.quantity + c.unit) + '</td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(c.totalCost) + '</td>' +
        '<td class="text-right text-num">' + pct + '%</td>' +
        '<td class="text-right text-num font-bold text-danger">- ' + Utils.fmtMoney(c.employeeShare) + '</td>' +
        '</tr>';
    }).join("");
    return '<h4 style="font-size:14px;margin-top:18px;margin-bottom:8px;">Desconto por Consumo de Insumos</h4>' +
      '<table class="data-table"><thead><tr><th>Data</th><th>Produto</th><th class="text-right">Qtd.</th><th class="text-right">Custo Total</th><th class="text-right">%</th><th class="text-right">Sua Parte</th></tr></thead>' +
      '<tbody>' + linesHtml + '</tbody>' +
      '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="5">Subtotal do desconto</td>' +
      '<td class="text-right text-num text-danger">- ' + Utils.fmtMoney(row.consumoTotal) + '</td></tr></tfoot></table>';
  }

  // Mostra, atendimento a atendimento, o desconto de "Parceria" — forma de
  // pagamento em que o cliente não paga nada (ver agenda.js/isParceriaMethod
  // e configuracoes.js/isParceria) — aplicado ao profissional em vez de
  // somado como comissão (BUG CORRIGIDO 19/09/2026, ver comentário em
  // computeRows(): um atendimento de Parceria tinha virado comissão normal e
  // chegou a ser pago a um profissional). A % usada é a mesma negociada por
  // atendimento em Agenda → Concluir/Fechar Conta ("% do Profissional
  // (Parceria)") — o restante do valor já virou despesa do salão na hora da
  // conclusão (ver "Parceria - ..." em Lançamentos Financeiros).
  // 16/12/2026 — desconto das taxas de maquininha, venda a venda: valor,
  // forma, parcelas, maquininha, taxa, taxa em R$ e a parte do profissional.
  function machineFeeSectionHtml(row) {
    if (!row.machineFeeItems || !row.machineFeeItems.length) return "";
    var clients = DB.all("clients"), services = DB.all("services");
    var feeTot = 0;
    var linesHtml = row.machineFeeItems.map(function (f) {
      var c = clients.find(function (x) { return x.id === f.appt.clientId; });
      var sv = services.find(function (x) { return x.id === f.appt.serviceId; });
      var t = f.txn;
      feeTot += f.fee;
      var forma = t.paymentMethod + (t.paymentMethod === "Cartão de Crédito" ? " " + (Number(t.installments) || 1) + "x" : "");
      return '<tr>' +
        '<td>' + Utils.fmtDate(f.appt.date) + Utils.lateNoteHtml(f.appt) + '</td>' +
        '<td>' + Utils.escapeHtml(c ? c.name : "-") + '<div class="small text-muted">' + Utils.escapeHtml(sv ? sv.name : "") + '</div></td>' +
        '<td>' + Utils.escapeHtml(forma) + '<div class="small text-muted">' + Utils.escapeHtml(f.machine ? f.machine.name : "-") + (t.isDeposit ? " · sinal" : "") + '</div></td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(t.amount) + '</td>' +
        '<td class="text-right text-num">' + String(round2(f.rate)).replace(".", ",") + '%</td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(f.fee) + '</td>' +
        '<td class="text-right text-num font-bold text-danger">- ' + Utils.fmtMoney(f.amount) + '</td>' +
        '</tr>';
    }).join("");
    var pct = row.machineFeeItems[0].percent;
    return '<h4 style="font-size:14px;margin-top:18px;margin-bottom:8px;">Desconto de Taxas de Maquininha (' + pct + '% do profissional)</h4>' +
      '<div class="small text-muted mb-8">Taxa cobrada pela maquininha em cada pagamento dos seus atendimentos: ' + pct + '% fica por conta do profissional e ' + round2(100 - pct) + '% por conta do salão. Maquininha pelo dia da venda (ou a informada no lançamento); taxas por bandeira usam a média cadastrada.</div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>Data</th><th>Cliente / Serviço</th><th>Forma / Maquininha</th><th class="text-right">Valor Pago</th><th class="text-right">Taxa</th><th class="text-right">Taxa (R$)</th><th class="text-right">Sua Parte</th></tr></thead>' +
      '<tbody>' + linesHtml + '</tbody>' +
      '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="5">Total (' + row.machineFeeItems.length + ' pagamento' + (row.machineFeeItems.length === 1 ? "" : "s") + ')</td>' +
      '<td class="text-right text-num">' + Utils.fmtMoney(round2(feeTot)) + '</td>' +
      '<td class="text-right text-num text-danger">- ' + Utils.fmtMoney(row.machineFeeTotal) + '</td></tr></tfoot></table></div>';
  }

  // 16/12/2026 — pagamentos (fechamentos) que quitaram itens deste período:
  // dia do pagamento, período de referência, forma e valor.
  function paymentsSectionHtml(employeeId) {
    var pays = paymentsFor(employeeId);
    var head = '<h4 style="font-size:14px;margin-top:18px;margin-bottom:8px;">Fechamentos já pagos</h4>';
    if (!pays.length) return head + '<div class="small text-muted">Nenhum pagamento registrado para os itens deste período.</div>';
    var L = Utils.commissionLedger();
    var total = 0;
    var linesHtml = pays.map(function (t) {
      total += Number(t.amount) || 0;
      var ref = t.relatedRangeStart && t.relatedRangeEnd ? Utils.fmtDate(t.relatedRangeStart) + " a " + Utils.fmtDate(t.relatedRangeEnd) : (t.relatedMonth || "-");
      var nItems = (L.paymentItems[t.id] || []).length;
      return '<tr><td>' + Utils.fmtDate(t.date) + '</td><td>' + Utils.escapeHtml(ref) + '</td><td>' + Utils.escapeHtml(t.paymentMethod || "-") + '</td>' +
        '<td class="text-right text-num">' + nItems + '</td>' +
        '<td class="text-right text-num font-bold text-success">' + Utils.fmtMoney(t.amount) + '</td></tr>';
    }).join("");
    return head + '<div class="table-wrap"><table class="data-table"><thead><tr><th>Pago em</th><th>Referência</th><th>Forma</th><th class="text-right">Itens</th><th class="text-right">Valor pago</th></tr></thead>' +
      '<tbody>' + linesHtml + '</tbody>' +
      '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="4">Total pago</td><td class="text-right text-num">' + Utils.fmtMoney(round2(total)) + '</td></tr></tfoot></table></div>';
  }

  function parceriaSectionHtml(row) {
    if (!row.parceriaCostItems || !row.parceriaCostItems.length) return "";
    var services = DB.all("services"), clients = DB.all("clients");
    var linesHtml = row.parceriaCostItems.map(function (it) {
      var s = services.find(function (x) { return x.id === it.serviceId; });
      var c = clients.find(function (x) { return x.id === it.clientId; });
      return '<tr>' +
        '<td>' + Utils.fmtDate(it.date) + ' · ' + it.time + '</td>' +
        '<td>' + Utils.escapeHtml(c ? c.name : "-") + '</td>' +
        '<td>' + Utils.escapeHtml(s ? s.name : "-") + '</td>' +
        '<td class="text-right text-num">' + Utils.fmtMoney(it.baseValue) + '</td>' +
        '<td class="text-right text-num">' + it.splitPct + '%</td>' +
        '<td class="text-right text-num font-bold text-danger">- ' + Utils.fmtMoney(it.amount) + '</td>' +
        '</tr>';
    }).join("");
    return '<h4 style="font-size:14px;margin-top:18px;margin-bottom:8px;">Desconto por Atendimentos em Parceria</h4>' +
      '<div class="small text-muted mb-8">Atendimentos com a forma de pagamento "Parceria" não cobram o cliente nem geram comissão — a parte negociada do profissional é descontada aqui, em vez de somada à comissão.</div>' +
      '<table class="data-table"><thead><tr><th>Data/Hora</th><th>Cliente</th><th>Serviço</th><th class="text-right">Valor Base</th><th class="text-right">% Profissional</th><th class="text-right">Desconto</th></tr></thead>' +
      '<tbody>' + linesHtml + '</tbody>' +
      '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="5">Subtotal do desconto</td>' +
      '<td class="text-right text-num text-danger">- ' + Utils.fmtMoney(row.parceriaCostTotal) + '</td></tr></tfoot></table>';
  }

  // Data padrão sugerida no lançamento de comissionamento esporádico — hoje,
  // se hoje já cai dentro do período em exibição na tela; senão, o fim do
  // período (ex.: revisando um mês fechado ou um corte personalizado que já
  // passou), para o lançamento já nascer dentro da apuração em foco.
  function defaultBonusDate() {
    var range = currentRange();
    var today = Utils.todayISO();
    if (today >= range.start && today <= range.end) return today;
    return range.end;
  }

  // Lançamento livre de "Comissionamento Esporádico" — para premiar um
  // profissional fora da regra padrão de comissão (valor fixo, percentual
  // extra sobre uma venda específica) ou para descontar/deduzir algum
  // valor do comissionamento do mês (ex.: material quebrado, adiantamento).
  // Tem uma data própria (não só mês de competência) para poder entrar na
  // apuração pelo mesmo corte exato de atendimentos/consumo — ver bonusesFor().
  function openBonusModal(presetEmployeeId, onSaved) {
    var employees = DB.all("employees").filter(function (e) { return e.commissionRate > 0; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (!employees.length) { Toast.show("Nenhum profissional comissionado cadastrado", "danger"); return; }

    var body =
      '<div class="form-grid">' +
        '<div class="form-field full"><label>Profissional</label>' + NameCombo.html({ id: "bm-employee", items: employees.map(function (e) { return { id: e.id, label: e.name }; }), value: presetEmployeeId || "", disabled: !!presetEmployeeId, placeholder: "Nome e sobrenome do profissional" }) + '</div>' +
        '<div class="form-field"><label>Data do Lançamento</label><input type="date" id="bm-date" value="' + defaultBonusDate() + '"></div>' +
        '<div class="form-field"><label>Tipo</label><select id="bm-kind">' +
          '<option value="fixo">Valor fixo (bônus/prêmio)</option>' +
          '<option value="percentual">Percentual extra sobre uma venda/produto</option>' +
          '<option value="desconto">Desconto / dedução de despesa</option>' +
          '</select></div>' +
        '<div class="form-field full"><label>Descrição</label><input type="text" id="bm-desc" placeholder="Ex: Bônus por meta batida em agosto, desconto por material quebrado..."></div>' +
        '<div class="form-field" id="bm-fixed-wrap"><label>Valor (R$)</label><input type="text" id="bm-amount-fixed"></div>' +
        '<div class="form-field" id="bm-pct-value-wrap" style="display:none;"><label>Valor da Venda/Produto (R$)</label><input type="text" id="bm-pct-value"></div>' +
        '<div class="form-field" id="bm-pct-percent-wrap" style="display:none;"><label>Percentual Extra (%)</label><input type="number" step="0.1" min="0" id="bm-pct-percent"></div>' +
        '<div class="form-field" id="bm-desconto-wrap" style="display:none;"><label>Valor a Descontar (R$)</label><input type="text" id="bm-amount-desconto"></div>' +
      '</div>' +
      '<div class="sale-total-bar" style="margin-top:12px;"><span id="bm-preview-label">Valor que será somado ao Devido</span><span id="bm-preview">R$ 0,00</span></div>';

    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="bm-save">Salvar Lançamento</button>';
    var box = Modal.open({ title: "Novo Comissionamento Esporádico", bodyHtml: body, footHtml: foot });
    NameCombo.wire(box, { id: "bm-employee", items: employees.map(function (e) { return { id: e.id, label: e.name }; }) });
    Utils.wireMoneyMask(box.querySelector("#bm-amount-fixed"), 0);
    Utils.wireMoneyMask(box.querySelector("#bm-pct-value"), 0);
    Utils.wireMoneyMask(box.querySelector("#bm-amount-desconto"), 0);

    var kindSel = box.querySelector("#bm-kind");
    var fixedWrap = box.querySelector("#bm-fixed-wrap");
    var pctValueWrap = box.querySelector("#bm-pct-value-wrap");
    var pctPercentWrap = box.querySelector("#bm-pct-percent-wrap");
    var descontoWrap = box.querySelector("#bm-desconto-wrap");
    var preview = box.querySelector("#bm-preview");
    var previewLabel = box.querySelector("#bm-preview-label");

    function updatePreview() {
      var amount = 0;
      if (kindSel.value === "fixo") {
        amount = Utils.moneyMaskToFloat(box.querySelector("#bm-amount-fixed"));
      } else if (kindSel.value === "percentual") {
        var val = Utils.moneyMaskToFloat(box.querySelector("#bm-pct-value"));
        var pct = parseFloat(box.querySelector("#bm-pct-percent").value) || 0;
        amount = round2(val * (pct / 100));
      } else {
        amount = -Utils.moneyMaskToFloat(box.querySelector("#bm-amount-desconto"));
      }
      previewLabel.textContent = amount < 0 ? "Valor que será descontado do Devido" : "Valor que será somado ao Devido";
      preview.textContent = amount < 0 ? "- " + Utils.fmtMoney(Math.abs(round2(amount))) : Utils.fmtMoney(round2(amount));
    }

    kindSel.addEventListener("change", function () {
      var isPct = kindSel.value === "percentual";
      var isDesc = kindSel.value === "desconto";
      fixedWrap.style.display = (!isPct && !isDesc) ? "" : "none";
      pctValueWrap.style.display = isPct ? "" : "none";
      pctPercentWrap.style.display = isPct ? "" : "none";
      descontoWrap.style.display = isDesc ? "" : "none";
      updatePreview();
    });
    box.querySelector("#bm-amount-fixed").addEventListener("input", updatePreview);
    box.querySelector("#bm-pct-value").addEventListener("input", updatePreview);
    box.querySelector("#bm-pct-percent").addEventListener("input", updatePreview);
    box.querySelector("#bm-amount-desconto").addEventListener("input", updatePreview);

    box.querySelector("#bm-save").addEventListener("click", function () {
      var employeeId = presetEmployeeId || box.querySelector("#bm-employee").value;
      var date = box.querySelector("#bm-date").value;
      if (!date) { Toast.show("Informe a data do lançamento", "danger"); return; }
      var kind = kindSel.value;
      var desc = box.querySelector("#bm-desc").value.trim();
      if (!desc) { Toast.show("Informe uma descrição", "danger"); return; }

      // `month` continua sendo gravado (derivado da data) para compatibilidade
      // com o Extrato de Comissão do profissional (extrato-comissao.js), que
      // é sempre por mês e ainda filtra só por esse campo.
      var record = { employeeId: employeeId, date: date, month: Utils.monthKey(date), kind: kind, description: desc };
      if (kind === "fixo") {
        var amount = Utils.moneyMaskToFloat(box.querySelector("#bm-amount-fixed"));
        if (!amount || amount <= 0) { Toast.show("Informe um valor válido", "danger"); return; }
        record.amount = round2(amount);
        record.refValue = null; record.refPercent = null;
      } else if (kind === "percentual") {
        var val = Utils.moneyMaskToFloat(box.querySelector("#bm-pct-value"));
        var pct = parseFloat(box.querySelector("#bm-pct-percent").value);
        if (!val || val <= 0) { Toast.show("Informe o valor da venda/produto", "danger"); return; }
        if (!pct || pct <= 0) { Toast.show("Informe o percentual extra", "danger"); return; }
        record.amount = round2(val * (pct / 100));
        record.refValue = round2(val); record.refPercent = pct;
      } else {
        var descAmount = Utils.moneyMaskToFloat(box.querySelector("#bm-amount-desconto"));
        if (!descAmount || descAmount <= 0) { Toast.show("Informe o valor a descontar", "danger"); return; }
        record.amount = -round2(descAmount);
        record.refValue = null; record.refPercent = null;
      }

      DB.insert("commissionBonuses", record);
      var emp = DB.get("employees", employeeId);
      var verb = record.amount < 0 ? "Lançou desconto" : "Lançou comissionamento esporádico";
      DB.log("Comissão", verb + " \"" + desc + "\" para " + (emp ? emp.name : "profissional") + " — " + Utils.fmtMoney(Math.abs(record.amount)) + " (em " + Utils.fmtDate(date) + ")");
      Modal.close();
      Toast.show(record.amount < 0 ? "Desconto registrado" : "Comissionamento esporádico registrado", "success");
      if (onSaved) onSaved(); else render();
    });
  }

  // Itens em aberto do profissional no período, no formato gravado no
  // pagamento (commissionItems) — o valor de cada um vira definitivo.
  function closingItemsOf(row) {
    return (row.openItems || []).map(function (it) { return { key: it.key, amount: round2(it.open) }; });
  }

  // FECHAMENTO DEFINITIVO (19/11/2026, pedido do João: "fechou a comissão,
  // pagou os profissionais, pronto"): o pagamento quita exatamente os itens em
  // aberto do período (atendimentos, gorjetas, consumo, esporádicos) — o valor
  // não é mais digitado (era o que permitia pagamentos parciais/repetidos) e
  // esses itens nunca mais entram em outro cálculo, em nenhum filtro.
  function registerPayment(employeeId) {
    var rows = computeRows();
    var row = rows.find(function (r) { return r.employee.id === employeeId; });
    if (!row) return;
    if (row.saldo <= 0.01) { Toast.show("Nada em aberto para este profissional no período — tudo já foi pago.", "info"); return; }
    var itemsCount = (row.openItems || []).length;
    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Profissional</label><input type="text" value="' + Utils.escapeHtml(row.employee.name) + '" disabled></div>' +
      '<div class="form-field"><label>Período de Referência</label><input type="text" value="' + Utils.escapeHtml(periodLabel()) + '" disabled></div>' +
      '<div class="form-field"><label>Valor a Pagar (R$)</label><input type="text" id="pay-amount" disabled></div>' +
      '<div class="form-field"><label>Data do Pagamento</label><input type="date" id="pay-date" value="' + Utils.todayISO() + '"></div>' +
      '<div class="form-field"><label>Forma de Pagamento</label><select id="pay-method"><option>Transferência</option><option>Pix</option><option>Dinheiro</option></select></div>' +
      '<div class="form-field full"><div class="small" style="padding:10px 12px;border-radius:var(--radius-md);background:var(--gray-50);border:1px solid var(--border-color);">' +
        '<i class="fa-solid fa-lock"></i> Fechamento definitivo: este pagamento quita ' + itemsCount + (itemsCount === 1 ? ' item em aberto' : ' itens em aberto') + ' do período (atendimentos, gorjetas, consumo e esporádicos). ' +
        'Depois de confirmado, eles aparecem como pagos em qualquer filtro e não entram em nenhum cálculo novo. Ajustes posteriores (bônus/desconto) entram pelo Comissionamento Esporádico.' +
      '</div></div>' +
      '</div>' +
      Utils.attachmentFieldHtml("pay", "Comprovante de Pagamento (opcional)");
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="pay-save">Confirmar Pagamento</button>';
    var box = Modal.open({ title: "Fechar e Pagar Comissão", bodyHtml: body, footHtml: foot });
    Utils.wireMoneyMask(box.querySelector("#pay-amount"), row.saldo);
    var payAttachment = Utils.wireAttachmentField(box, "pay");
    box.querySelector("#pay-save").addEventListener("click", function () {
      // Recalcula na hora de gravar: se outra pessoa pagou este profissional
      // enquanto o modal estava aberto, não paga de novo.
      Utils.invalidateCommissionLedger();
      var fresh = computeRows().find(function (r) { return r.employee.id === employeeId; });
      if (!fresh || fresh.saldo <= 0.01) { Modal.close(); Toast.show("Este período já foi pago (por outra pessoa?) — nada foi lançado.", "danger", 6000); render(); return; }
      if (Math.abs(fresh.saldo - row.saldo) > 0.01) { Modal.close(); Toast.show("O valor em aberto mudou enquanto a tela estava aberta (" + Utils.fmtMoney(fresh.saldo) + "). Confira e registre de novo.", "danger", 7000); render(); return; }
      var range = currentRange();
      var txn = {
        type: "despesa", description: "Comissão - " + row.employee.name + " (ref. " + periodLabel() + ")",
        amount: round2(fresh.saldo), date: box.querySelector("#pay-date").value, categoryId: commissionCatId(),
        costCenterId: DB.findOne("costCenters", function (c) { return c.key === "rh"; }) ? DB.findOne("costCenters", function (c) { return c.key === "rh"; }).id : null,
        paymentMethod: box.querySelector("#pay-method").value, status: "pago", employeeId: row.employee.id,
        relatedMonth: referenceMonthKey(), relatedRangeStart: range.start, relatedRangeEnd: range.end, reconciled: false,
        attachment: payAttachment.get(),
        commissionItems: closingItemsOf(fresh)
      };
      DB.insert("transactions", txn);
      Utils.invalidateCommissionLedger();
      DB.log("Comissão", "Fechou e pagou a comissão de " + row.employee.name + " — " + Utils.fmtMoney(txn.amount) + " (ref. " + periodLabel() + ", " + txn.commissionItems.length + " item(ns) quitados)");
      Modal.close();
      Toast.show("Comissão fechada e paga", "success");
      render();
    });
  }

  // Soma, em módulo, todos os lançamentos de "Desconto / dedução" (valor
  // negativo em commissionBonuses) do período selecionado, de todos os
  // profissionais — separado do desconto automático de consumo interno
  // (esse é recorrente/operacional, não "esporádico"). Ver openBonusModal.
  function sporadicDiscountTotal() {
    var range = currentRange();
    var total = DB.all("commissionBonuses")
      .filter(function (b) {
        if (b.amount >= 0) return false;
        var d = bonusDate(b);
        return d >= range.start && d <= range.end;
      })
      .reduce(function (s, b) { return s + b.amount; }, 0);
    return round2(Math.abs(total));
  }

  // tooltip (opcional, 23/09/2026 — mesmo motivo/pedido de extrato-comissao.js):
  // mostra um ⓘ ao lado do rótulo, com esse texto num "title" nativo do
  // navegador, explicando em linguagem simples o que aquele número conta.
  function kpi(label, value, icon, color, bg, tooltip) {
    var info = tooltip ? '<i class="fa-solid fa-circle-info kpi-info-icon" title="' + Utils.escapeHtml(tooltip) + '"></i>' : "";
    return '<div class="kpi-card"><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + info + '</div><div class="kpi-value">' + value + '</div></div>';
  }
  function sumBy(arr, field) { return arr.reduce(function (s, t) { return s + (Number(t[field]) || 0); }, 0); }
  function round2(n) { return Math.round(n * 100) / 100; }
})();
