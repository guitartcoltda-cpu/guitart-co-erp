/* ============================================================
   Salão ERP — Extrato do Profissional
   Tela voltada ao próprio profissional acompanhar quanto está
   ganhando em comissão por serviço realizado, quando fecha o
   corte do mês e quando cai o próximo repasse.
   ============================================================ */
(function () {
  "use strict";

  // Regra de negócio do salão: o corte da comissão fecha no último dia do
  // mês de referência, e o repasse (pagamento) é feito no dia 5 do mês
  // seguinte. Ajustável aqui caso a política do salão mude.
  var PAYOUT_DAY = 5;

  var selectedEmployeeId = "";
  // A pedido do usuário (09/09/2026), igual ao Comissionamento (ver
  // comissoes.js), a tela deixou de ter um seletor de "Mês de Referência"
  // com lista fixa de meses — agora só existe um período personalizado
  // (De/Até, ISO YYYY-MM-DD), que o profissional ajusta livremente para
  // conferir o mês inteiro, uma semana, ou qualquer corte. Ver currentRange().
  var customRange = null;
  var ecSortState = { field: null, dir: "asc" }; // clique no rótulo da coluna para ordenar

  document.addEventListener("DOMContentLoaded", function () { DB.ready.then(function () { setTimeout(init, 0); }); });

  // Se o CPF do usuário logado corresponder ao CPF de um funcionário
  // cadastrado, essa é a única tela em que o acesso é travado automaticamente
  // nesse profissional (diferente da permissão manual por tela em
  // Configurações → Permissões) — ninguém deve conseguir ver a comissão de
  // outra pessoa aqui, mesmo que a tela esteja liberada para ele. Quem não
  // corresponde a nenhum funcionário (o Administrador padrão, por exemplo)
  // continua vendo o seletor completo, como antes.
  function findRestrictedEmployee() {
    var session = window.CurrentUser ? CurrentUser.get() : null;
    if (!session) return null;
    var dbUser = DB.get("users", session.id);
    if (!dbUser || !dbUser.cpf) return null;
    return DB.findOne("employees", function (e) { return e.cpf && e.cpf === dbUser.cpf; });
  }

  function init() {
    var restricted = findRestrictedEmployee();
    // Inclui também quem tem taxa padrão 0% mas já ganhou comissão como
    // assistente ou com % específica no atendimento (19/11/2026) — mesma regra
    // da tela Comissionamento.
    var earnedIds = {};
    DB.all("appointments").forEach(function (a) {
      if (a.status !== "concluido") return;
      if (a.assistantId) earnedIds[a.assistantId] = true;
      if (a.employeeId && Number(a.commissionPercent) > 0) earnedIds[a.employeeId] = true;
    });
    var employees = DB.all("employees").filter(function (e) { return (e.commissionRate > 0 || earnedIds[e.id]) && e.status === "ativo"; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
    var empSel = Utils.qs("#ec-employee");
    var empWrap = empSel.closest(".form-field") || empSel.parentElement;

    if (restricted) {
      // trava na própria pessoa: nem mostra as outras opções no <select>
      empSel.innerHTML = '<option value="' + restricted.id + '">' + Utils.escapeHtml(restricted.name) + ' — ' + Utils.escapeHtml(restricted.role) + '</option>';
      empSel.disabled = true;
      selectedEmployeeId = restricted.id;
      if (empWrap) {
        var note = document.createElement("div");
        note.className = "small text-muted mt-8";
        note.textContent = "Acesso restrito ao seu próprio extrato.";
        empWrap.appendChild(note);
      }
    } else {
      employees.forEach(function (e) {
        var o = document.createElement("option"); o.value = e.id; o.textContent = e.name + " — " + e.role; empSel.appendChild(o);
      });
      selectedEmployeeId = employees.length ? employees[0].id : "";
      empSel.value = selectedEmployeeId;
      empSel.addEventListener("change", function (e) { selectedEmployeeId = e.target.value; render(); });
    }

    var today = Utils.todayISO();
    var startInput = Utils.qs("#ec-date-start");
    var endInput = Utils.qs("#ec-date-end");

    // Ponto de partida padrão: do início do mês corrente até hoje — o
    // profissional ajusta De/Até livremente para o período que quiser
    // conferir (mês inteiro, semana, quinzena etc.).
    customRange = { start: today.slice(0, 8) + "01", end: today };
    startInput.value = customRange.start;
    endInput.value = customRange.end;

    function applyCustomRangeInputs() {
      if (!startInput.value || !endInput.value) return;
      var s = startInput.value, en = endInput.value;
      if (s > en) { var tmp = s; s = en; en = tmp; } // sempre mantém De <= Até, independente de qual campo foi editado
      customRange = { start: s, end: en };
      startInput.value = s; endInput.value = en;
      render();
    }
    startInput.addEventListener("change", applyCustomRangeInputs);
    endInput.addEventListener("change", applyCustomRangeInputs);

    if (!restricted && !employees.length) {
      Utils.qs("#ec-summary").innerHTML = '<div class="empty-state"><div class="es-icon"><i class="fa-regular fa-face-frown"></i></div><h4>Nenhum profissional comissionado cadastrado</h4></div>';
      return;
    }
    render();
    // Atualização ao vivo (ver LiveRefresh em layout.js).
    if (window.LiveRefresh) window.LiveRefresh.register(render, { hot: ["appointments", "transactions", "commissionBonuses"], cold: ["employees", "clients", "services", "products", "categories", "users"] });
  }

  var _commCatId = null;
  function commissionCatId() {
    if (_commCatId) return _commCatId;
    var c = DB.findOne("categories", function (x) { return x.name === "Comissões"; });
    _commCatId = c ? c.id : null;
    return _commCatId;
  }

  function lastDayOfMonth(monthKey) {
    var y = parseInt(monthKey.slice(0, 4), 10), m = parseInt(monthKey.slice(5, 7), 10);
    var d = new Date(y, m, 0); // dia 0 do mês seguinte = último dia deste mês
    return Utils.toISODate(d);
  }

  // Verdadeiro quando o período em exibição começa no dia 1 de um mês e
  // termina dentro desse mesmo mês (seja no fim do mês, seja hoje, no caso
  // do mês corrente ainda em andamento) — ou seja, quando o usuário está
  // vendo "o mês", mesmo sem existir mais um seletor de mês dedicado.
  // BUG CORRIGIDO (18/09/2026): mesmo bug de comissoes.js (ver comentário
  // lá) — a checagem só confirmava que `range.end` caía no mesmo mês de
  // `range.start`, não que fosse de fato o fim do mês (ou hoje). Um
  // filtro parcial (ex.: só os 10 primeiros dias do mês) era tratado como
  // "o mês inteiro" e inflava "Pago" no Extrato do Profissional.
  function isWholeMonthPrefix(range) {
    var mk = range.start.slice(0, 7);
    if (range.start !== (mk + "-01") || range.end.slice(0, 7) !== mk) return false;
    var today = Utils.todayISO();
    return range.end === lastDayOfMonth(mk) || (mk === today.slice(0, 7) && range.end === today);
  }

  function payoutDateFor(monthKey) {
    var nextMonthFirst = Utils.addMonths(monthKey + "-01", 1);
    return nextMonthFirst.slice(0, 8) + String(PAYOUT_DAY).padStart(2, "0");
  }

  // Intervalo de datas (início/fim, ambos inclusive) que efetivamente
  // delimita o que entra no cálculo — o período (De/Até) escolhido pelo
  // profissional/administrador no filtro. Mesmo padrão de comissoes.js.
  function currentRange() {
    return customRange;
  }

  // Conjunto de meses "tocados" pelo intervalo — fallback usado só para
  // lançamentos de comissionamento esporádico antigos (sem data própria,
  // só mês de competência). Mesma lógica de comissoes.js.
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

  // Mês usado só para ancorar o gráfico de histórico e o cálculo de
  // "Próximo Repasse" (sempre pensados em ciclo mensal) mesmo quando o
  // período em exibição é personalizado — usa o mês em que o período
  // termina, já que é o mês em que o corte efetivamente fecha.
  function referenceMonthKey() {
    return Utils.monthKey(customRange.end);
  }

  // Mesmo filtro de comissionamento esporádico usado em comissoes.js
  // (bonusesFor): por data exata quando o lançamento tem uma (novos),
  // por mês de competência tocado pelo intervalo quando não tem (antigos).
  // 19/11/2026: lançamento antigo sem data própria vale no dia 1º do mês de
  // competência (mesmo critério de comissoes.js e do livro-razão).
  function bonusesFor(employeeId, range) {
    return DB.all("commissionBonuses").filter(function (b) {
      if (b.employeeId !== employeeId) return false;
      var d = b.date || (b.month ? b.month + "-01" : "");
      return d >= range.start && d <= range.end;
    });
  }

  // Igual a computeForEmployee(), mas sobre o período atualmente selecionado
  // na tela (mês inteiro ou corte personalizado) — usada pelo KPI/tabela
  // principais. computeForEmployee() continua existindo, sem alteração,
  // só para o gráfico de histórico (sempre por mês calendário).
  function computeForEmployeeCurrent(employeeId) {
    var e = DB.get("employees", employeeId);
    if (!e) return null;
    var range = currentRange();
    var employeesAll = DB.all("employees");
    var appointments = DB.all("appointments").filter(function (a) {
      return a.employeeId === employeeId && a.status === "concluido" && Utils.commDate(a) >= range.start && Utils.commDate(a) <= range.end;
    }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });
    var appointmentsAsAssistant = DB.all("appointments").filter(function (a) {
      return a.assistantId === employeeId && a.status === "concluido" && Utils.commDate(a) >= range.start && Utils.commDate(a) <= range.end;
    }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });
    var services = DB.all("services"), clients = DB.all("clients");
    // BUG CORRIGIDO (19/09/2026, incidente relatado pelo usuário): um
    // atendimento com forma de pagamento "Parceria" (cliente não paga nada)
    // entrava aqui como se fosse comissão normal — ver o mesmo comentário
    // em comissoes.js/computeRows(). Parceria não gera receita nem
    // comissão; a parte negociada do profissional vira um desconto
    // (parceriaCostTotal), nunca uma soma em "Comissão".
    var serviceRevenue = sum(appointments.filter(function (a) { return !Utils.isParceriaAppt(a); }).map(function (a) { return a.price; }));
    var mainCommissionTotal = 0;
    // Repasse a Assistente: quando o atendimento teve assistente, metade do
    // valor da comissão dela saiu do bolso deste profissional (a outra
    // metade é despesa do salão) — já embutido em mainCommission, mas
    // rastreado à parte aqui para poder mostrar, linha a linha e em total,
    // de onde vem esse desconto — a pedido do usuário (16/09/2026), para o
    // próprio profissional conseguir conferir o repasse no extrato. Não se
    // aplica a Parceria (19/09/2026): sem comissão de verdade, não há
    // repasse de assistente a calcular.
    var assistantDeductionTotal = 0;
    var assistantDeductionItems = [];
    var parceriaCostTotal = 0;
    var parceriaCostItems = [];
    appointments.forEach(function (a) {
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
      if (a.assistantId) {
        var deduct = round2(split.pool - split.mainCommission);
        if (deduct > 0.005) {
          assistantDeductionTotal += deduct;
          assistantDeductionItems.push({
            appointmentId: a.id, date: a.date, time: a.time, clientId: a.clientId, serviceId: a.serviceId,
            assistantId: a.assistantId, deduct: deduct, assistantTotal: split.assistantCommission, salonShare: split.salonShare
          });
        }
      }
    });
    mainCommissionTotal = round2(mainCommissionTotal);
    assistantDeductionTotal = round2(assistantDeductionTotal);
    parceriaCostTotal = round2(parceriaCostTotal);
    var assistantCommissionTotal = 0;
    appointmentsAsAssistant.forEach(function (a) {
      if (Utils.isParceriaAppt(a)) return; // Parceria também não gera comissão para quem assistiu
      var mainEmp = employeesAll.find(function (x) { return x.id === a.employeeId; });
      assistantCommissionTotal += Utils.apptCommissionSplit(a, mainEmp).assistantCommission;
    });
    assistantCommissionTotal = round2(assistantCommissionTotal);
    var baseComissao = round2(mainCommissionTotal + assistantCommissionTotal);
    var bonuses = bonusesFor(employeeId, range);
    var bonusTotal = round2(sum(bonuses.map(function (b) { return b.amount; })));
    var consumo = window.Consumo ? Consumo.deductionForRange(employeeId, range) : { total: 0, items: [] };
    // Gorjetas (23/10/2026): repassadas 100% ao profissional, dentro do devido.
    var tips = Utils.tipsForRange(employeeId, range);
    var tipTotal = tips.total;
    // 16/12/2026: parte do profissional nas taxas de maquininha.
    var mfee = Utils.machineFeeShareForRange ? Utils.machineFeeShareForRange(employeeId, range) : { total: 0, items: [] };
    var devido = round2(baseComissao + bonusTotal + tipTotal - consumo.total - parceriaCostTotal - mfee.total);
    // "Já Recebido" soma todo pagamento de comissão que pertence ao período
    // em exibição — mesmo critério de comissoes.js (computeRows): quando o
    // período visto é "o mês" (De = dia 1, Até = fim do mês ou hoje, se o
    // mês ainda está em andamento), o critério é o mês de competência
    // gravado no pagamento (relatedMonth) bater com o mês em exibição —
    // isso garante que um corte semanal cujos dias cruzam a virada do mês
    // (ex.: pago 29/08 a 04/09, mas registrado como competência de
    // setembro) continue contando inteiro em setembro. Quando o período
    // visto é um corte personalizado mais estreito, o critério passa a ser
    // o intervalo do próprio pagamento estar CONTIDO no período em
    // exibição, para não vazar o pagamento de outra semana do mesmo mês.
    // Pagamentos antigos (só relatedMonth, sem intervalo próprio) usam o
    // mês inteiro como intervalo implícito nesse segundo caso.
    // FECHAMENTO DEFINITIVO (19/11/2026): "Já Recebido" vem do livro-razão de
    // comissão (Utils.commissionSummary) — item a item, igual ao
    // Comissionamento: o que entrou num pagamento aparece recebido em qualquer
    // filtro; "Saldo em Aberto" = itens que ainda não entraram em pagamento.
    var sm = Utils.commissionSummary(employeeId, range);
    devido = round2(devido + sm.closedAdjustment);
    var pago = sm.pago;
    var byService = {};
    appointments.forEach(function (a) {
      if (Utils.isParceriaAppt(a)) return; // Parceria não entra no gráfico de comissão por serviço
      var s = services.find(function (x) { return x.id === a.serviceId; });
      var key = s ? s.name : "Outro";
      byService[key] = (byService[key] || 0) + Utils.apptCommissionSplit(a, e).mainCommission;
    });
    var tipsReceived = tipTotal;
    return {
      employee: e, appointments: appointments, appointmentsAsAssistant: appointmentsAsAssistant, services: services, clients: clients, employeesAll: employeesAll,
      serviceRevenue: serviceRevenue, baseComissao: baseComissao, mainCommissionTotal: mainCommissionTotal, assistantCommissionTotal: assistantCommissionTotal,
      assistantDeductionTotal: assistantDeductionTotal, assistantDeductionItems: assistantDeductionItems,
      parceriaCostTotal: parceriaCostTotal, parceriaCostItems: parceriaCostItems,
      bonuses: bonuses, bonusTotal: bonusTotal, consumoTotal: consumo.total, consumoItems: consumo.items,
      devido: devido, pago: pago, saldo: sm.aPagar, byService: byService, tipsReceived: tipsReceived, tipItems: tips.items,
      machineFeeTotal: mfee.total, machineFeeItems: mfee.items
    };
  }

  function computeForEmployee(employeeId, monthKey) {
    var e = DB.get("employees", employeeId);
    if (!e) return null;
    var employeesAll = DB.all("employees");
    var appointments = DB.all("appointments").filter(function (a) {
      return a.employeeId === employeeId && a.status === "concluido" && Utils.monthKey(Utils.commDate(a)) === monthKey;
    }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });
    var appointmentsAsAssistant = DB.all("appointments").filter(function (a) {
      return a.assistantId === employeeId && a.status === "concluido" && Utils.monthKey(Utils.commDate(a)) === monthKey;
    }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });
    var services = DB.all("services"), clients = DB.all("clients");
    // Mesma correção de computeForEmployeeCurrent (19/09/2026) aplicada
    // aqui — esta função só alimenta o gráfico "Histórico (últimos 6
    // meses)", mas sem a exclusão de Parceria ele mostraria "Devido"
    // inflado em qualquer mês passado que tivesse tido um atendimento de
    // Parceria.
    var payingAppointments = appointments.filter(function (a) { return !Utils.isParceriaAppt(a); });
    var serviceRevenue = sum(payingAppointments.map(function (a) { return a.price; }));
    var mainCommissionTotal = 0;
    var parceriaCostTotal = 0;
    appointments.forEach(function (a) {
      var split = Utils.apptCommissionSplit(a, e);
      if (Utils.isParceriaAppt(a)) { parceriaCostTotal += split.mainCommission; return; }
      mainCommissionTotal += split.mainCommission;
    });
    mainCommissionTotal = round2(mainCommissionTotal);
    parceriaCostTotal = round2(parceriaCostTotal);
    var assistantCommissionTotal = 0;
    appointmentsAsAssistant.forEach(function (a) {
      if (Utils.isParceriaAppt(a)) return;
      var mainEmp = employeesAll.find(function (x) { return x.id === a.employeeId; });
      assistantCommissionTotal += Utils.apptCommissionSplit(a, mainEmp).assistantCommission;
    });
    assistantCommissionTotal = round2(assistantCommissionTotal);
    var baseComissao = round2(mainCommissionTotal + assistantCommissionTotal);
    var bonuses = DB.all("commissionBonuses").filter(function (b) { return b.employeeId === employeeId && (b.date ? b.date.slice(0, 7) === monthKey : b.month === monthKey); });
    var bonusTotal = round2(sum(bonuses.map(function (b) { return b.amount; })));
    var consumo = (window.Consumo ? Consumo.deductionFor(employeeId, monthKey) : { total: 0, items: [] });
    // Gorjetas do mês (23/10/2026) — mesma regra do cálculo do período.
    var monthTipTotal = Utils.tipsForRange(employeeId, { start: monthKey + "-01", end: lastDayOfMonth(monthKey) }).total;
    var monthFee = Utils.machineFeeShareForRange ? Utils.machineFeeShareForRange(employeeId, { start: monthKey + "-01", end: lastDayOfMonth(monthKey) }).total : 0;
    var devido = round2(baseComissao + bonusTotal + monthTipTotal - consumo.total - parceriaCostTotal - monthFee);
    var smMonth = Utils.commissionSummary(employeeId, { start: monthKey + "-01", end: lastDayOfMonth(monthKey) });
    devido = round2(devido + smMonth.closedAdjustment);
    var pago = smMonth.pago;
    var byService = {};
    appointments.forEach(function (a) {
      if (Utils.isParceriaAppt(a)) return;
      var s = services.find(function (x) { return x.id === a.serviceId; });
      var key = s ? s.name : "Outro";
      byService[key] = (byService[key] || 0) + Utils.apptCommissionSplit(a, e).mainCommission;
    });
    return {
      employee: e, appointments: appointments, appointmentsAsAssistant: appointmentsAsAssistant, services: services, clients: clients, employeesAll: employeesAll,
      serviceRevenue: serviceRevenue, baseComissao: baseComissao, mainCommissionTotal: mainCommissionTotal, assistantCommissionTotal: assistantCommissionTotal,
      parceriaCostTotal: parceriaCostTotal,
      bonuses: bonuses, bonusTotal: bonusTotal, consumoTotal: consumo.total, consumoItems: consumo.items,
      devido: devido, pago: pago, saldo: smMonth.aPagar, byService: byService
    };
  }

  // ---------------- Situação de cada item: pago x em aberto (03/12/2026) ----------------
  // Pedido do João: o extrato precisa mostrar QUANDO cada pagamento foi feito
  // e quais itens ele quitou, e diferenciar, linha a linha, o que já foi pago
  // do que continua em aberto. Tudo vem do livro-razão de comissão
  // (Utils.commissionLedger) — o mesmo do Comissionamento, então os dois
  // nunca divergem. Chaves dos itens: am/par/as + id do atendimento,
  // tip + id da gorjeta, bon + id do esporádico, con + id do consumo.
  var KIND_LABEL = { am: "Atendimento", par: "Parceria", as: "Como assistente", tip: "Gorjeta", bon: "Esporádico", con: "Consumo", tax: "Taxa de maquininha" };
  function isAdminViewer() {
    var u = null;
    try { u = window.CurrentUser && window.CurrentUser.get && window.CurrentUser.get(); } catch (err) { u = null; }
    return !!(u && u.role === "Administrador");
  }
  function paymentRef(t, L) {
    var cov = Utils.commissionPaymentCoverage(t);
    if (cov) return Utils.fmtDate(cov.start) + " a " + Utils.fmtDate(cov.end);
    var dates = (L.paymentItems[t.id] || []).map(function (pi) { var it = L.byKey[pi.key]; return it ? it.date : ""; }).filter(Boolean).sort();
    return dates.length ? Utils.fmtDate(dates[0]) + " a " + Utils.fmtDate(dates[dates.length - 1]) : "-";
  }
  function paymentsOfItem(it, L) {
    if (!it || !it.txnIds || !it.txnIds.length) return [];
    return L.payments.filter(function (t) { return it.txnIds.indexOf(t.id) !== -1; })
      .sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); });
  }
  function itemStatusHtml(key, L) {
    var it = L.byKey[key];
    if (!it) return '<span class="text-muted">-</span>';
    if (it.closed) {
      var pays = paymentsOfItem(it, L);
      var last = pays[pays.length - 1];
      var title = pays.map(function (t) { return "Pagamento de " + Utils.fmtMoney(t.amount) + " em " + Utils.fmtDate(t.date) + " (ref. " + paymentRef(t, L) + ")"; }).join(" · ");
      return '<span class="badge badge-success" title="' + Utils.escapeHtml(title) + '">Pago' + (last ? " em " + Utils.fmtDate(last.date) : "") + '</span>';
    }
    if (it.paid > 0.005) return '<span class="badge badge-warning" title="Parte deste item já entrou num pagamento">Parcial</span>';
    return '<span class="badge badge-warning ec-badge-open">Em aberto</span>';
  }
  function itemIsPaid(key, L) { var it = L.byKey[key]; return !!(it && it.closed); }
  function itemDescription(it, data) {
    var ref = it.ref || {};
    var c, sv;
    if (it.kind === "am" || it.kind === "par" || it.kind === "as") {
      c = data.clients.find(function (x) { return x.id === ref.clientId; });
      sv = data.services.find(function (x) { return x.id === ref.serviceId; });
      var txt = (c ? c.name : "Cliente") + " — " + (sv ? sv.name : "serviço");
      if (it.kind === "as") { var me = data.employeesAll.find(function (x) { return x.id === ref.employeeId; }); if (me) txt += " (com " + me.name + ")"; }
      return txt;
    }
    if (it.kind === "tip") { c = data.clients.find(function (x) { return x.id === ref.clientId; }); return c ? c.name : "Gorjeta"; }
    if (it.kind === "bon") return ref.description || "Comissionamento esporádico";
    if (it.kind === "con") { var p = DB.all("products").find(function (x) { return x.id === ref.productId; }); return p ? p.name : "Consumo de insumo"; }
    if (it.kind === "tax") {
      var ap = ref.appt || {};
      c = data.clients.find(function (x) { return x.id === ap.clientId; });
      return "Taxa de maquininha — " + (c ? c.name : "pagamento") + (ref.machine ? " (" + ref.machine.name + ")" : "");
    }
    return "-";
  }
  function statusCell(key, L) { return '<td class="text-center">' + itemStatusHtml(key, L) + '</td>'; }

  // Card "Pagamentos Realizados": cada pagamento que quitou algum item do
  // período (ou que ficou com valor "sem item" ancorado nele), com data,
  // referência, forma, valor e a lista dos itens que ele quitou.
  function renderPayments(data, range, L) {
    var el = document.getElementById("ec-payments");
    if (!el) return;
    var e = data.employee;
    var sm = Utils.commissionSummary(e.id, range, L);
    var ids = {};
    sm.items.forEach(function (it) { (it.txnIds || []).forEach(function (id) { ids[id] = true; }); });
    sm.excess.forEach(function (x) { ids[x.txn.id] = true; });
    var pays = L.payments.filter(function (t) { return ids[t.id]; })
      .sort(function (a, b) { return (b.date || "").localeCompare(a.date || "") || String(b.createdAt || "").localeCompare(String(a.createdAt || "")); });
    var admin = isAdminViewer();
    var head = '<div class="card-header"><div><h3>Pagamentos Realizados</h3><div class="card-header-sub">Quando cada fechamento foi pago e quais itens ele quitou. Clique em "Ver itens" para conferir.</div></div></div>';
    if (!pays.length) {
      el.innerHTML = head + '<div class="card-body"><div class="small text-muted">Nenhum pagamento de comissão registrado para os itens deste período.</div></div>';
      return;
    }
    var rows = pays.map(function (t) {
      var pis = (L.paymentItems[t.id] || []).map(function (pi) { var it = L.byKey[pi.key]; return it ? { it: it, amount: pi.amount } : null; }).filter(Boolean)
        .sort(function (a, b) { return a.it.date.localeCompare(b.it.date) || String((a.it.ref || {}).time || "").localeCompare(String((b.it.ref || {}).time || "")); });
      var inRange = pis.filter(function (x) { return x.it.date >= range.start && x.it.date <= range.end; }).length;
      var exc = L.excess.filter(function (x) { return x.txn.id === t.id; });
      var excTotal = round2(exc.reduce(function (s, x) { return s + x.amount; }, 0));
      var itemsLabel = pis.length + (pis.length === 1 ? " item" : " itens") + (inRange < pis.length ? ' <span class="small text-muted">(' + inRange + " neste período)</span>" : "");
      var excNote = admin && excTotal > 0.01
        ? '<div class="small text-danger" title="O valor deste pagamento passa do que os itens somam — confira se não houve pagamento em duplicidade (ver Auditoria no Comissionamento).">' +
          Utils.fmtMoney(excTotal) + (pis.length ? " acima dos itens" : " sem itens: período já estava pago") + '</div>'
        : "";
      var detail = pis.length
        ? '<table class="data-table ec-pay-items-tbl"><thead><tr><th>Data</th><th>Tipo</th><th>Descrição</th><th class="text-right">Valor do Atendimento</th><th class="text-right">Comissão</th></tr></thead><tbody>' +
          pis.map(function (x) {
            var out = x.it.date < range.start || x.it.date > range.end;
            return '<tr' + (out ? ' class="text-muted"' : '') + '><td>' + Utils.fmtDate((x.it.kind === "am" || x.it.kind === "as" || x.it.kind === "par") ? x.it.ref.date : x.it.date) + ((x.it.ref || {}).time ? " · " + x.it.ref.time : "") + (out ? ' <span class="small">(fora do período)</span>' : '') + Utils.lateNoteHtml(x.it.kind === "tax" ? x.it.ref.appt : x.it.ref) + '</td>' +
              '<td>' + (KIND_LABEL[x.it.kind] || x.it.kind) + '</td>' +
              '<td>' + Utils.escapeHtml(itemDescription(x.it, data)) + '</td>' +
              '<td class="text-right text-num text-muted">' + ((x.it.kind === "am" || x.it.kind === "as" || x.it.kind === "par") ? Utils.fmtMoney(Number((x.it.ref || {}).price) || 0) : "-") + '</td>' +
              '<td class="text-right text-num' + (x.amount < 0 ? ' text-danger' : '') + '">' + (x.amount < 0 ? "- " + Utils.fmtMoney(Math.abs(x.amount)) : Utils.fmtMoney(x.amount)) + '</td></tr>';
          }).join("") + '</tbody></table>'
        : '<div class="small text-muted" style="padding:8px 0;">Este pagamento não quitou nenhum item: os atendimentos do período dele já estavam pagos por outro lançamento.</div>';
      return '<tr><td>' + Utils.fmtDate(t.date) + '</td><td>' + Utils.escapeHtml(paymentRef(t, L)) + '</td><td>' + Utils.escapeHtml(t.paymentMethod || "-") + '</td>' +
        '<td>' + itemsLabel + ' <button type="button" class="btn btn-ghost btn-sm" data-pay-toggle="' + t.id + '">Ver itens</button></td>' +
        '<td class="text-right text-num font-bold">' + Utils.fmtMoney(t.amount) + excNote + '</td></tr>' +
        '<tr class="ec-pay-detail" data-pay-detail="' + t.id + '" style="display:none;"><td colspan="5">' + detail + '</td></tr>';
    }).join("");
    var total = round2(pays.reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0));
    el.innerHTML = head + '<div class="table-wrap"><table class="data-table">' +
      '<thead><tr><th>Pago em</th><th>Referente a</th><th>Forma</th><th>Itens quitados</th><th class="text-right">Valor</th></tr></thead>' +
      '<tbody>' + rows + '</tbody>' +
      '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="4">Total pago (' + pays.length + ' pagamento' + (pays.length === 1 ? "" : "s") + ')</td><td class="text-right text-num">' + Utils.fmtMoney(total) + '</td></tr></tfoot>' +
      '</table></div>';
    Utils.qsa("[data-pay-toggle]", el).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var row = el.querySelector('[data-pay-detail="' + btn.getAttribute("data-pay-toggle") + '"]');
        var open = row.style.display === "none";
        row.style.display = open ? "" : "none";
        btn.textContent = open ? "Ocultar itens" : "Ver itens";
      });
    });
  }

  // ---------------- Visão consolidada x analítica (04/12/2026) ----------------
  // Pedido do João: o extrato abre no CONSOLIDADO (KPIs, corte/repasse, resumo
  // do período e pagamentos realizados) e um botão abre o ANALÍTICO (gráficos e
  // todas as tabelas item a item). A escolha fica lembrada neste aparelho.
  var ANALYTIC_KEY = "salaoErpEcAnalitico";
  function analyticOpen() { try { return localStorage.getItem(ANALYTIC_KEY) === "1"; } catch (e) { return false; } }
  function setAnalyticOpen(v) { try { localStorage.setItem(ANALYTIC_KEY, v ? "1" : "0"); } catch (e) { /* sem armazenamento: vale só agora */ } }
  function applyAnalyticVisibility() {
    var box = document.getElementById("ec-analytic");
    var btn = document.getElementById("ec-btn-analytic");
    var open = analyticOpen();
    if (box) box.style.display = open ? "" : "none";
    if (btn) btn.innerHTML = open ? '<i class="fa-solid fa-eye-slash"></i> Ocultar analítico' : '<i class="fa-solid fa-list-ul"></i> Ver analítico';
  }

  function renderConsolidated(data, L) {
    var el = document.getElementById("ec-consolidated");
    if (!el) return;
    var range = currentRange();
    var money = function (v) { return (v < 0 ? "- " : "") + Utils.fmtMoney(Math.abs(v)); };
    var lines = [];
    function line(label, value, note, cls) {
      lines.push('<tr' + (cls ? ' class="' + cls + '"' : '') + '><td>' + label + (note ? '<div class="ec-cons-note">' + note + '</div>' : '') + '</td><td' + (value < -0.005 ? ' class="text-danger"' : '') + '>' + money(value) + '</td></tr>');
    }
    var nAt = data.appointments.filter(function (a) { return !Utils.isParceriaAppt(a); }).length;
    line("Comissão dos atendimentos (" + nAt + ")", data.mainCommissionTotal,
      data.assistantDeductionTotal > 0.005 ? "já descontado " + Utils.fmtMoney(data.assistantDeductionTotal) + " de repasse a assistente" : "");
    if (data.appointmentsAsAssistant.length) line("Comissão como assistente (" + data.appointmentsAsAssistant.length + ")", data.assistantCommissionTotal);
    if (data.tipsReceived > 0.005) line("Gorjetas (" + data.tipItems.length + ")", data.tipsReceived, "repassadas 100%");
    if (data.bonuses.length) line("Comissionamento esporádico (" + data.bonuses.length + ")", data.bonusTotal);
    if (data.consumoTotal > 0.005) line("Desconto por consumo de insumos (" + data.consumoItems.length + ")", -data.consumoTotal);
    if (data.parceriaCostTotal > 0.005) line("Desconto por atendimentos em parceria (" + data.parceriaCostItems.length + ")", -data.parceriaCostTotal);
    if (data.machineFeeTotal > 0.005) line("Desconto de taxas de maquininha (" + data.machineFeeItems.length + ")", -data.machineFeeTotal, data.machineFeeItems[0].percent + "% da taxa de cada pagamento; o salão paga o restante");
    var parts = data.mainCommissionTotal + data.assistantCommissionTotal + data.tipsReceived + data.bonusTotal - data.consumoTotal - data.parceriaCostTotal - (data.machineFeeTotal || 0);
    var adj = round2(data.devido - parts);
    if (Math.abs(adj) > 0.005) line("Ajuste de itens já pagos", adj, "itens alterados depois de pagos: vale o valor do pagamento");
    var sm = Utils.commissionSummary(data.employee.id, range, L);
    line("Comissão do período", data.devido, "", "ec-cons-total");
    // Recebido = o que foi pago DESTES itens (assim a conta fecha: período −
    // recebido = saldo). Valor pago acima do devido aparece à parte (admin).
    line("(−) Já recebido", -sm.pagoItens);
    line("Saldo em aberto", Math.max(0, data.saldo), "", "ec-cons-saldo");
    if (sm.pagoSemItem > 0.005 && isAdminViewer()) {
      lines.push('<tr><td colspan="2" class="ec-cons-note text-danger"><i class="fa-solid fa-triangle-exclamation"></i> Há ' + Utils.fmtMoney(sm.pagoSemItem) +
        ' pagos acima do devido neste período (possível duplicidade) — fora desta conta. Veja em "Pagamentos Realizados".</td></tr>');
    }
    var paidItems = sm.items.filter(function (it) { return it.closed; }).length;
    var openItems = sm.openItems.length;
    el.innerHTML = '<div class="card-header"><div><h3>Resumo do Período</h3><div class="card-header-sub">' + Utils.fmtDate(range.start) + ' a ' + Utils.fmtDate(range.end) +
      ' · ' + paidItems + ' item(ns) pago(s) · ' + openItems + ' em aberto</div></div>' +
      '<button type="button" class="btn btn-sm btn-primary" id="ec-btn-analytic"></button></div>' +
      '<div class="card-body"><table class="ec-cons-tbl"><tbody>' + lines.join("") + '</tbody></table></div>';
    var btn = document.getElementById("ec-btn-analytic");
    btn.addEventListener("click", function () {
      var willOpen = !analyticOpen();
      setAnalyticOpen(willOpen);
      applyAnalyticVisibility();
      if (willOpen) {
        render(); // redesenha os gráficos já visíveis (com a largura certa)
        var box = document.getElementById("ec-analytic");
        if (box && box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    applyAnalyticVisibility();
  }

  function render() {
    var data = computeForEmployeeCurrent(selectedEmployeeId);
    if (!data) return;
    var e = data.employee;
    var L = Utils.commissionLedger();

    var kpis = [
      kpi("Comissão do Período", Utils.fmtMoney(data.devido), "fa-sack-dollar", "#0eb8d9", "#dbf7fc",
        "Quanto você ganhou de comissão pelos atendimentos concluídos dentro do período De/Até escolhido acima — não importa se esse valor já caiu no seu pagamento ou não."),
      kpi("Já Recebido", Utils.fmtMoney(data.pago), "fa-circle-check", "#1baf7a", "#e2f5ec",
        "Quanto da comissão deste período já entrou num pagamento fechado. Cada atendimento pago aparece como recebido em qualquer período que você escolher."),
      kpi("Saldo em Aberto", Utils.fmtMoney(Math.max(0, data.saldo)), "fa-hourglass-half", "#b7791f", "#fdf2df",
        "O que ainda falta receber: itens deste período que ainda não entraram em nenhum pagamento."),
      kpi("Atendimentos no Período", String(data.appointments.length), "fa-scissors", "#4a3aa7", "#ece8f8")
    ];
    if (data.consumoTotal > 0) {
      kpis.push(kpi("Desconto por Consumo", "- " + Utils.fmtMoney(data.consumoTotal), "fa-flask", "#c23b3b", "#fbe6e6"));
    }
    // Desconto por Parceria (19/09/2026, correção de bug): atendimentos com
    // forma de pagamento "Parceria" não geram comissão nem cobrança do
    // cliente — a parte negociada do profissional aparece aqui como
    // desconto, igual ao desconto por consumo, só quando há algo a mostrar.
    if (data.parceriaCostTotal > 0) {
      kpis.push(kpi("Desconto por Parceria", "- " + Utils.fmtMoney(data.parceriaCostTotal), "fa-handshake", "#c23b3b", "#fbe6e6"));
    }
    if (data.machineFeeTotal > 0) {
      kpis.push(kpi("Desconto de Taxas de Maquininha", "- " + Utils.fmtMoney(data.machineFeeTotal), "fa-credit-card", "#c23b3b", "#fbe6e6",
        "Sua parte (" + data.machineFeeItems[0].percent + "%) nas taxas cobradas pelas maquininhas nos pagamentos dos seus atendimentos. O detalhe, pagamento a pagamento, está no analítico."));
    }
    // Repasse a Assistente (16/09/2026): igual ao desconto por consumo,
    // informativo e só aparece quando há algo a mostrar — o profissional que
    // nunca usou assistente não vê este KPI.
    if (data.assistantDeductionTotal > 0) {
      kpis.push(kpi("Desconto por Repasse a Assistente", "- " + Utils.fmtMoney(data.assistantDeductionTotal), "fa-user-group", "#c23b3b", "#fbe6e6"));
    }
    // Gorjetas (regra de 23/10/2026): o cliente paga tudo ao salão e a gorjeta
    // é repassada 100% ao profissional — já está SOMADA na "Comissão do
    // Período" acima; este KPI mostra quanto dela veio de gorjetas. Só aparece
    // quando há algo a mostrar.
    if (data.tipsReceived > 0) {
      kpis.push(kpi("Gorjetas (já inclusas na comissão)", Utils.fmtMoney(data.tipsReceived), "fa-hand-holding-dollar", "#6d5efc", "#ece9ff",
        "Gorjetas que clientes deixaram para você no período. Vão 100% para você, sem percentual do salão, e já estão somadas ao valor de \"Comissão do Período\"."));
    }
    document.getElementById("ec-summary").innerHTML = kpis.join("");

    // corte / repasse — em período personalizado o "corte" é o fim do
    // intervalo escolhido, mas o repasse continua ancorado no ciclo mensal
    // (dia 5 do mês seguinte ao mês em que o período termina), já que é
    // assim que o salão paga na prática — ver referenceMonthKey().
    var cutoffDate = customRange.end;
    var payoutDate = payoutDateFor(referenceMonthKey());
    var today = Utils.todayISO();
    var daysToCutoff = Utils.daysBetween(today, cutoffDate);
    var daysToPayout = Utils.daysBetween(today, payoutDate);
    document.getElementById("ec-payout").innerHTML =
      payoutItem("Corte do Período", Utils.fmtDate(cutoffDate), cutoffLabel(daysToCutoff)) +
      payoutItem("Próximo Repasse", Utils.fmtDate(payoutDate), payoutLabel(daysToPayout, data.saldo)) +
      payoutItem("Taxa de Comissão", e.commissionRate + "%", "sobre receita de serviços concluídos") +
      lastPaymentItem(e.id, L);

    renderPayments(data, currentRange(), L);
    renderConsolidated(data, L);

    // chart: commission by service type
    var svcEntries = Object.keys(data.byService).map(function (k) { return { name: k, value: data.byService[k] }; }).sort(function (a, b) { return b.value - a.value; });
    Charts.bar({
      container: document.getElementById("chart-ec-services"),
      categories: svcEntries.map(function (s) { return s.name; }),
      series: [{ name: "Comissão", color: Charts.palette[0], data: svcEntries.map(function (s) { return round2(s.value); }) }],
      height: 240,
      valueFormatter: function (v) { return Utils.fmtMoney(v); },
      emptyMessage: "Sem atendimentos concluídos no período"
    });

    // history chart (last 6 months incl. reference month) — sempre por mês
    // calendário, mesmo em período personalizado: referenceMonthKey() ancora
    // no mês em que o corte personalizado termina (ver comentário acima).
    var histMonths = [];
    for (var i = 5; i >= 0; i--) histMonths.push(Utils.monthKey(Utils.addMonths(referenceMonthKey() + "-01", -i)));
    var histDevido = [], histPago = [];
    histMonths.forEach(function (m) {
      var d = computeForEmployee(selectedEmployeeId, m);
      histDevido.push(d ? round2(d.devido) : 0);
      histPago.push(d ? round2(d.pago) : 0);
    });
    Charts.line({
      container: document.getElementById("chart-ec-history"),
      categories: histMonths.map(function (m) { return Utils.monthLabel(m + "-01"); }),
      series: [
        { name: "Devido", color: Charts.palette[0], data: histDevido },
        { name: "Pago", color: Charts.palette[2], data: histPago }
      ],
      height: 260,
      valueFormatter: function (v) { return Utils.fmtMoney(v); }
    });

    // table — a coluna "Produtos" mostra, por atendimento, a parte do
    // profissional (sempre 50/50 neste caminho) no consumo de insumos
    // lançado naquele atendimento específico (Agenda → Concluir
    // Atendimento); consumo lançado manualmente no Estoque (percentual
    // ajustável) sem vínculo com um atendimento não aparece aqui linha a
    // linha, só no total mensal (seção "Desconto por Consumo de Insumos"
    // abaixo e no KPI). A coluna "Comissão" continua sendo a comissão pura
    // do serviço — o desconto de consumo já é subtraído no total do mês.
    var consumoByAppt = {};
    data.consumoItems.forEach(function (c) {
      if (!c.appointmentId) return;
      consumoByAppt[c.appointmentId] = round2((consumoByAppt[c.appointmentId] || 0) + c.employeeShare);
    });
    var tbl = document.getElementById("tbl-ec");
    if (!data.appointments.length) {
      Utils.emptyTable(tbl, "fa-calendar", "Nenhum atendimento concluído no período");
    } else {
      var asstDeductByAppt = {};
      data.assistantDeductionItems.forEach(function (i) { asstDeductByAppt[i.appointmentId] = i.deduct; });
      var ecSortGetters = {
        dataHora: function (a) { return a.date + " " + a.time; },
        cliente: function (a) { var c = data.clients.find(function (x) { return x.id === a.clientId; }); return c ? c.name : ""; },
        servico: function (a) { var s = data.services.find(function (x) { return x.id === a.serviceId; }); return s ? s.name : ""; },
        produtos: function (a) { return consumoByAppt[a.id] || 0; },
        repasseAssistente: function (a) { return asstDeductByAppt[a.id] || 0; },
        commission: function (a) { return Utils.isParceriaAppt(a) ? 0 : Utils.apptCommissionSplit(a, e).mainCommission; },
        situacao: function (a) { return itemIsPaid((Utils.isParceriaAppt(a) ? "par:" : "am:") + a.id, L) ? 1 : 0; }
      };
      var sortedAppointments = Utils.sortBy(data.appointments, ecSortState, ecSortGetters);
      var linkedConsumoTotal = 0;
      var linkedAsstDeductTotal = 0;
      var paidCount = data.appointments.filter(function (a) { return itemIsPaid((Utils.isParceriaAppt(a) ? "par:" : "am:") + a.id, L); }).length;
      tbl.innerHTML = '<thead><tr>' +
        Utils.thSort("Data/Hora", "dataHora", ecSortState) +
        Utils.thSort("Cliente", "cliente", ecSortState) +
        Utils.thSort("Serviço", "servico", ecSortState) +
        Utils.thSort("Valor Cobrado", "price", ecSortState, { className: "text-right" }) +
        Utils.thSort("Produtos", "produtos", ecSortState, { className: "text-right" }) +
        Utils.thSort("Repasse Assistente", "repasseAssistente", ecSortState, { className: "text-right" }) +
        Utils.thSort("Comissão", "commission", ecSortState, { className: "text-right" }) +
        Utils.thSort("Situação", "situacao", ecSortState, { className: "text-center" }) +
        '</tr></thead><tbody>' +
        sortedAppointments.map(function (a) {
          var s = data.services.find(function (x) { return x.id === a.serviceId; });
          var c = data.clients.find(function (x) { return x.id === a.clientId; });
          var isParc = Utils.isParceriaAppt(a);
          var commission = isParc ? 0 : Utils.apptCommissionSplit(a, e).mainCommission;
          var apptConsumo = consumoByAppt[a.id] || 0;
          linkedConsumoTotal += apptConsumo;
          var apptAsstDeduct = asstDeductByAppt[a.id] || 0;
          linkedAsstDeductTotal += apptAsstDeduct;
          var asstLabel = "";
          if (a.assistantId && !isParc) {
            var asstEmp = data.employeesAll.find(function (x) { return x.id === a.assistantId; });
            asstLabel = ' <span class="small text-muted">(assistida por ' + Utils.escapeHtml(asstEmp ? asstEmp.name : "assistente") + ')</span>';
          }
          // Parceria (19/09/2026): sem cobrança do cliente e sem comissão —
          // ver a seção "Desconto por Atendimentos em Parceria" abaixo para
          // o valor negociado e o desconto correspondente.
          var parceriaBadge = isParc ? ' <span class="badge badge-info">Parceria</span>' : '';
          return '<tr' + (isParc ? ' class="text-muted"' : '') + '>' +
            '<td>' + Utils.fmtDate(a.date) + ' · ' + a.time + Utils.lateNoteHtml(a) + '</td>' +
            '<td>' + Utils.escapeHtml(c ? c.name : "-") + '</td>' +
            '<td>' + Utils.escapeHtml(s ? s.name : "-") + asstLabel + parceriaBadge + '</td>' +
            '<td class="text-right text-num">' + Utils.fmtMoney(isParc ? 0 : a.price) + '</td>' +
            '<td class="text-right text-num' + (apptConsumo > 0 ? ' text-danger' : ' text-muted') + '">' + (apptConsumo > 0 ? "- " + Utils.fmtMoney(apptConsumo) : "-") + '</td>' +
            '<td class="text-right text-num' + (apptAsstDeduct > 0 ? ' text-danger' : ' text-muted') + '">' + (apptAsstDeduct > 0 ? "- " + Utils.fmtMoney(apptAsstDeduct) : "-") + '</td>' +
            '<td class="text-right text-num font-bold">' + Utils.fmtMoney(commission) + '</td>' +
            statusCell((isParc ? "par:" : "am:") + a.id, L) +
            '</tr>';
        }).join("") + '</tbody>' +
        '<tfoot><tr style="border-top:2px solid var(--border-color);font-weight:800;background:var(--gray-50);">' +
          '<td colspan="3">Total (' + data.appointments.length + ' atendimento' + (data.appointments.length === 1 ? "" : "s") + ' · ' + paidCount + ' pago' + (paidCount === 1 ? "" : "s") + ' · ' + (data.appointments.length - paidCount) + ' em aberto)</td>' +
          '<td class="text-right text-num">' + Utils.fmtMoney(data.serviceRevenue) + '</td>' +
          '<td class="text-right text-num' + (linkedConsumoTotal > 0 ? ' text-danger' : '') + '">' + (linkedConsumoTotal > 0 ? "- " + Utils.fmtMoney(round2(linkedConsumoTotal)) : "-") + '</td>' +
          '<td class="text-right text-num' + (linkedAsstDeductTotal > 0 ? ' text-danger' : '') + '">' + (linkedAsstDeductTotal > 0 ? "- " + Utils.fmtMoney(round2(linkedAsstDeductTotal)) : "-") + '</td>' +
          '<td class="text-right text-num">' + Utils.fmtMoney(data.mainCommissionTotal) + '</td>' +
          '<td></td>' +
        '</tr></tfoot>';
      Utils.wireSortHeaders(tbl, ecSortState, render);
    }

    // atendimentos em que o profissional atuou como assistente de outro
    var asstEl = document.getElementById("ec-assistant");
    if (asstEl) {
      if (!data.appointmentsAsAssistant.length) {
        asstEl.innerHTML = '';
        asstEl.style.display = "none";
      } else {
        asstEl.style.display = "";
        asstEl.innerHTML = '<div class="card-header"><div><h3>Atendimentos como Assistente</h3><div class="card-header-sub">Comissão ganha ajudando outro profissional</div></div></div>' +
          '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th>Data/Hora</th><th>Cliente</th><th>Serviço</th><th>Profissional</th><th class="text-right">Valor do Atendimento</th><th class="text-right">Comissão</th><th class="text-center">Situação</th></tr></thead>' +
          '<tbody>' + data.appointmentsAsAssistant.map(function (a) {
            var s = data.services.find(function (x) { return x.id === a.serviceId; });
            var c = data.clients.find(function (x) { return x.id === a.clientId; });
            var mainEmp = data.employeesAll.find(function (x) { return x.id === a.employeeId; });
            // Parceria não gera comissão para o assistente — R$ 0,00, como no subtotal (19/11/2026).
            var commission = Utils.isParceriaAppt(a) ? 0 : Utils.apptCommissionSplit(a, mainEmp).assistantCommission;
            return '<tr><td>' + Utils.fmtDate(a.date) + ' · ' + a.time + Utils.lateNoteHtml(a) + '</td><td>' + Utils.escapeHtml(c ? c.name : "-") + '</td>' +
              '<td>' + Utils.escapeHtml(s ? s.name : "-") + '</td><td>' + Utils.escapeHtml(mainEmp ? mainEmp.name : "-") + '</td>' +
              '<td class="text-right text-num">' + Utils.fmtMoney(Utils.isParceriaAppt(a) ? 0 : (Number(a.price) || 0)) + '</td>' +
              '<td class="text-right text-num font-bold">' + Utils.fmtMoney(commission) + '</td>' + statusCell("as:" + a.id, L) + '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="4">Subtotal como assistente (' + data.appointmentsAsAssistant.length + ' atendimento' + (data.appointmentsAsAssistant.length === 1 ? "" : "s") + ')</td>' +
            '<td class="text-right text-num">' + Utils.fmtMoney(round2(sum(data.appointmentsAsAssistant.map(function (a) { return Utils.isParceriaAppt(a) ? 0 : a.price; })))) + '</td>' +
            '<td class="text-right text-num">' + Utils.fmtMoney(data.assistantCommissionTotal) + '</td><td></td></tr></tfoot>' +
          '</table></div>';
      }
    }

    // desconto por repasse a assistente — atendimentos em que este
    // profissional foi o principal e usou uma assistente; metade do valor
    // que ela ganhou saiu do bolso dele (a outra metade é despesa do
    // salão) — a pedido do usuário (16/09/2026), para justificar de onde
    // vem esse desconto na hora do pagamento.
    var asstDeductEl = document.getElementById("ec-assistant-deduct");
    if (asstDeductEl) {
      if (!data.assistantDeductionItems.length) {
        asstDeductEl.innerHTML = '';
        asstDeductEl.style.display = "none";
      } else {
        asstDeductEl.style.display = "";
        asstDeductEl.innerHTML = '<div class="card-header"><div><h3>Desconto por Repasse a Assistente</h3><div class="card-header-sub">Sua parte no pagamento da assistente nos atendimentos em que você usou ajuda — metade do valor dela (a outra metade é despesa do salão)</div></div></div>' +
          '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th>Data/Hora</th><th>Serviço</th><th>Assistente</th><th class="text-right">Repasse Total</th><th class="text-right">Sua Parte</th><th class="text-center">Situação</th></tr></thead>' +
          '<tbody>' + data.assistantDeductionItems.map(function (i) {
            var s = data.services.find(function (x) { return x.id === i.serviceId; });
            var asstEmp = data.employeesAll.find(function (x) { return x.id === i.assistantId; });
            return '<tr><td>' + Utils.fmtDate(i.date) + ' · ' + i.time + '</td>' +
              '<td>' + Utils.escapeHtml(s ? s.name : "-") + '</td>' +
              '<td>' + Utils.escapeHtml(asstEmp ? asstEmp.name : "-") + '</td>' +
              '<td class="text-right text-num">' + Utils.fmtMoney(i.assistantTotal) + '</td>' +
              '<td class="text-right text-num font-bold text-danger">- ' + Utils.fmtMoney(i.deduct) + '</td>' + statusCell("am:" + i.appointmentId, L) + '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="4">Subtotal do desconto</td><td class="text-right text-num text-danger">- ' + Utils.fmtMoney(data.assistantDeductionTotal) + '</td><td></td></tr></tfoot>' +
          '</table></div>';
      }
    }

    // desconto por consumo de insumos (ml/g) lançado na Agenda ou no Estoque
    var consumoEl = document.getElementById("ec-consumo");
    if (consumoEl) {
      if (!data.consumoItems.length) {
        consumoEl.innerHTML = '';
        consumoEl.style.display = "none";
      } else {
        consumoEl.style.display = "";
        var products = DB.all("products");
        consumoEl.innerHTML = '<div class="card-header"><div><h3>Desconto por Consumo de Insumos</h3><div class="card-header-sub">Sua parte no custo dos produtos usados nos seus atendimentos — 50% por padrão, ou outro percentual quando ajustado no lançamento (o restante é despesa do salão)</div></div></div>' +
          '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th>Data</th><th>Produto</th><th class="text-right">Qtd.</th><th class="text-right">Custo Total</th><th class="text-right">%</th><th class="text-right">Sua Parte</th><th class="text-center">Situação</th></tr></thead>' +
          '<tbody>' + data.consumoItems.map(function (c) {
            var p = products.find(function (x) { return x.id === c.productId; });
            var pct = c.employeeSharePercent != null ? c.employeeSharePercent : 50;
            return '<tr><td>' + Utils.fmtDate(c.date) + '</td><td>' + Utils.escapeHtml(p ? p.name : "-") + '</td>' +
              '<td class="text-right text-num">' + (window.Consumo ? Consumo.fmtQty(c.quantity, c.unit) : c.quantity + c.unit) + '</td>' +
              '<td class="text-right text-num">' + Utils.fmtMoney(c.totalCost) + '</td>' +
              '<td class="text-right text-num">' + pct + '%</td>' +
              '<td class="text-right text-num font-bold text-danger">- ' + Utils.fmtMoney(c.employeeShare) + '</td>' + statusCell("con:" + c.id, L) + '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="5">Subtotal do desconto</td><td class="text-right text-num text-danger">- ' + Utils.fmtMoney(data.consumoTotal) + '</td><td></td></tr></tfoot>' +
          '</table></div>';
      }
    }

    // Desconto por atendimentos em Parceria (19/09/2026, correção de bug):
    // atendimentos com a forma de pagamento "Parceria" não cobram o
    // cliente nem geram comissão — a parte negociada do profissional
    // (mesma % ajustada em Agenda → Concluir/Fechar Conta) aparece aqui
    // como desconto direto, com o motivo de cada um, em vez de ser somada
    // à comissão (o restante já virou despesa do salão em Lançamentos
    // Financeiros na hora da conclusão do atendimento).
    var parceriaEl = document.getElementById("ec-parceria");
    if (parceriaEl) {
      if (!data.parceriaCostItems.length) {
        parceriaEl.innerHTML = '';
        parceriaEl.style.display = "none";
      } else {
        parceriaEl.style.display = "";
        parceriaEl.innerHTML = '<div class="card-header"><div><h3>Desconto por Atendimentos em Parceria</h3><div class="card-header-sub">Atendimentos com a forma de pagamento "Parceria" não cobram o cliente nem geram comissão — sua parte negociada é descontada aqui</div></div></div>' +
          '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th>Data/Hora</th><th>Cliente</th><th>Serviço</th><th class="text-right">Valor Base</th><th class="text-right">% Profissional</th><th class="text-right">Desconto</th><th class="text-center">Situação</th></tr></thead>' +
          '<tbody>' + data.parceriaCostItems.map(function (it) {
            var s = data.services.find(function (x) { return x.id === it.serviceId; });
            var c = data.clients.find(function (x) { return x.id === it.clientId; });
            return '<tr><td>' + Utils.fmtDate(it.date) + ' · ' + it.time + '</td>' +
              '<td>' + Utils.escapeHtml(c ? c.name : "-") + '</td>' +
              '<td>' + Utils.escapeHtml(s ? s.name : "-") + '</td>' +
              '<td class="text-right text-num">' + Utils.fmtMoney(it.baseValue) + '</td>' +
              '<td class="text-right text-num">' + it.splitPct + '%</td>' +
              '<td class="text-right text-num font-bold text-danger">- ' + Utils.fmtMoney(it.amount) + '</td>' + statusCell("par:" + it.appointmentId, L) + '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="5">Subtotal do desconto</td><td class="text-right text-num text-danger">- ' + Utils.fmtMoney(data.parceriaCostTotal) + '</td><td></td></tr></tfoot>' +
          '</table></div>';
      }
    }

    // 16/12/2026 — desconto das taxas de maquininha, pagamento a pagamento
    var feeEl = document.getElementById("ec-taxas");
    if (feeEl) {
      if (!data.machineFeeItems || !data.machineFeeItems.length) {
        feeEl.innerHTML = '';
        feeEl.style.display = "none";
      } else {
        feeEl.style.display = "";
        var pctF = data.machineFeeItems[0].percent;
        var feeSum = 0;
        feeEl.innerHTML = '<div class="card-header"><div><h3>Desconto de Taxas de Maquininha</h3><div class="card-header-sub">Em cada pagamento dos seus atendimentos, a maquininha cobra uma taxa: ' + pctF + '% dela é sua e ' + round2(100 - pctF) + '% é do salão. Maquininha pelo dia da venda; taxas por bandeira usam a média cadastrada.</div></div></div>' +
          '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th>Data</th><th>Cliente / Serviço</th><th>Forma / Maquininha</th><th class="text-right">Valor Pago</th><th class="text-right">Taxa</th><th class="text-right">Taxa (R$)</th><th class="text-right">Sua Parte</th><th class="text-center">Situação</th></tr></thead>' +
          '<tbody>' + data.machineFeeItems.map(function (f) {
            var c = data.clients.find(function (x) { return x.id === f.appt.clientId; });
            var sv = data.services.find(function (x) { return x.id === f.appt.serviceId; });
            var t = f.txn;
            feeSum += f.fee;
            var forma = t.paymentMethod + (t.paymentMethod === "Cartão de Crédito" ? " " + (Number(t.installments) || 1) + "x" : "");
            return '<tr><td>' + Utils.fmtDate(f.appt.date) + Utils.lateNoteHtml(f.appt) + '</td>' +
              '<td>' + Utils.escapeHtml(c ? c.name : "-") + '<div class="small text-muted">' + Utils.escapeHtml(sv ? sv.name : "") + '</div></td>' +
              '<td>' + Utils.escapeHtml(forma) + '<div class="small text-muted">' + Utils.escapeHtml(f.machine ? f.machine.name : "-") + (t.isDeposit ? " · sinal" : "") + '</div></td>' +
              '<td class="text-right text-num">' + Utils.fmtMoney(t.amount) + '</td>' +
              '<td class="text-right text-num">' + String(round2(f.rate)).replace(".", ",") + '%</td>' +
              '<td class="text-right text-num">' + Utils.fmtMoney(f.fee) + '</td>' +
              '<td class="text-right text-num font-bold text-danger">- ' + Utils.fmtMoney(f.amount) + '</td>' + statusCell("tax:" + t.id, L) + '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="5">Total</td><td class="text-right text-num">' + Utils.fmtMoney(round2(feeSum)) + '</td><td class="text-right text-num text-danger">- ' + Utils.fmtMoney(data.machineFeeTotal) + '</td><td></td></tr></tfoot>' +
          '</table></div>';
      }
    }

    // comissionamento esporádico do mês (lançado pelo administrador em Comissionamento)
    var bonusEl = document.getElementById("ec-bonus");
    if (bonusEl) {
      if (!data.bonuses.length) {
        bonusEl.innerHTML = '';
        bonusEl.style.display = "none";
      } else {
        bonusEl.style.display = "";
        bonusEl.innerHTML = '<div class="card-header"><div><h3>Comissionamento Esporádico do Mês</h3><div class="card-header-sub">Lançado pela administração, somado (ou descontado) do total devido</div></div></div>' +
          '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th>Descrição</th><th>Tipo</th><th class="text-right">Valor</th><th class="text-center">Situação</th></tr></thead>' +
          '<tbody>' + data.bonuses.map(function (b) {
            var tipoLabel = b.kind === "percentual" ? "Percentual sobre venda (" + b.refPercent + "% de " + Utils.fmtMoney(b.refValue) + ")" :
              b.kind === "desconto" ? "Desconto / dedução" : "Valor fixo";
            var valClass = b.amount < 0 ? "text-danger" : "";
            var valText = b.amount < 0 ? "- " + Utils.fmtMoney(Math.abs(b.amount)) : Utils.fmtMoney(b.amount);
            return '<tr><td>' + Utils.escapeHtml(b.description) + '</td><td>' + tipoLabel + '</td><td class="text-right text-num font-bold ' + valClass + '">' + valText + '</td>' + statusCell("bon:" + b.id, L) + '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="2">Subtotal</td><td class="text-right text-num">' + Utils.fmtMoney(data.bonusTotal) + '</td><td></td></tr></tfoot>' +
          '</table></div>';
      }
    }

    // gorjetas do período (repassadas 100%, já somadas ao total devido)
    var tipsEl = document.getElementById("ec-tips");
    if (tipsEl) {
      if (!data.tipItems || !data.tipItems.length) {
        tipsEl.innerHTML = '';
        tipsEl.style.display = "none";
      } else {
        tipsEl.style.display = "";
        tipsEl.innerHTML = '<div class="card-header"><div><h3>Gorjetas do Período</h3><div class="card-header-sub">Repassadas 100% a você, sem percentual do salão — já somadas ao total devido</div></div></div>' +
          '<div class="table-wrap"><table class="data-table">' +
          '<thead><tr><th>Data</th><th>Cliente</th><th class="text-right">Gorjeta</th><th class="text-center">Situação</th></tr></thead>' +
          '<tbody>' + data.tipItems.map(function (t) {
            var c = data.clients.find(function (x) { return x.id === t.clientId; });
            return '<tr><td>' + Utils.fmtDate(t.date) + '</td><td>' + Utils.escapeHtml(c ? c.name : "-") + '</td><td class="text-right text-num font-bold text-success">+ ' + Utils.fmtMoney(t.amount) + '</td>' + statusCell("tip:" + t.id, L) + '</tr>';
          }).join("") + '</tbody>' +
          '<tfoot><tr style="font-weight:800;border-top:1px solid var(--border-color);"><td colspan="2">Total</td><td class="text-right text-num">' + Utils.fmtMoney(data.tipsReceived) + '</td><td></td></tr></tfoot>' +
          '</table></div>';
      }
    }
  }

  function cutoffLabel(days) {
    if (days < 0) return "Corte já fechado";
    if (days === 0) return "Fecha hoje";
    return "Fecha em " + days + " dia" + (days === 1 ? "" : "s");
  }
  function payoutLabel(days, saldo) {
    if (saldo <= 0.01) return "Sem saldo em aberto";
    if (days < 0) return "Repasse já realizado";
    if (days === 0) return "Repasse é hoje";
    return "Em " + days + " dia" + (days === 1 ? "" : "s");
  }

  // Último pagamento de comissão registrado para o profissional (qualquer período).
  function lastPaymentItem(employeeId, L) {
    var pays = L.payments.filter(function (t) { return t.employeeId === employeeId; })
      .sort(function (a, b) { return (b.date || "").localeCompare(a.date || "") || String(b.createdAt || "").localeCompare(String(a.createdAt || "")); });
    if (!pays.length) return payoutItem("Último Pagamento", "-", "nenhum pagamento registrado");
    var t = pays[0];
    return payoutItem("Último Pagamento", Utils.fmtDate(t.date), Utils.fmtMoney(t.amount) + " · ref. " + paymentRef(t, L));
  }

  function payoutItem(label, value, sub) {
    return '<div class="ec-payout-item"><div class="ec-p-label">' + Utils.escapeHtml(label) + '</div>' +
      '<div class="ec-p-value">' + Utils.escapeHtml(value) + '</div>' +
      '<div class="ec-p-sub">' + Utils.escapeHtml(sub) + '</div></div>';
  }

  // tooltip (opcional, 23/09/2026 — a pedido do usuário, depois de uma
  // dúvida real sobre "Comissão do Período" x "Já Recebido" não baterem):
  // mostra um ⓘ ao lado do rótulo, com esse texto num "title" nativo do
  // navegador, explicando em linguagem simples o que aquele número conta.
  function kpi(label, value, icon, color, bg, tooltip) {
    var info = tooltip ? '<i class="fa-solid fa-circle-info kpi-info-icon" title="' + Utils.escapeHtml(tooltip) + '"></i>' : "";
    return '<div class="kpi-card"><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + info + '</div><div class="kpi-value">' + value + '</div></div>';
  }
  function sum(arr) { return arr.reduce(function (s, v) { return s + (Number(v) || 0); }, 0); }
  function round2(n) { return Math.round(n * 100) / 100; }
})();
