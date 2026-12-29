(function () {
  "use strict";

  var selectedDate = Utils.todayISO();
  var filt = { employee: "", service: "", status: "" };
  var viewMode = "dia"; // "dia" | "geral" — geral shows every appointment across all dates, not scoped to a single day
  var periodStart = Utils.todayISO();
  var periodEnd = "";
  // Paginação da Visão Geral (item 5 do plano de otimização) — sem isso,
  // um histórico de meses/anos de agendamentos seria renderizado inteiro
  // de uma vez. Mesmo padrão (PAGE_SIZE + página atual) já usado em
  // financeiro.js/clientes.js.
  var GENERAL_PAGE_SIZE = 30;
  var generalPage = 1;
  var DOW_NAMES = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  // Lote de migração de histórico (Histórico do Cliente / Base Clientes):
  // esses agendamentos ficam disponíveis na ficha do cliente (Clientes →
  // Histórico), mas não devem aparecer na Agenda — a Agenda mostra apenas
  // agendamentos ativos/futuros de verdade, não o histórico importado.
  var HISTORICAL_IMPORT_BATCH = "migracao-2026-08-31";
  function visibleAppointments() {
    return DB.all("appointments").filter(function (a) { return a._importBatch !== HISTORICAL_IMPORT_BATCH; });
  }
  // Formas de pagamento configuráveis em Configurações → Formas de
  // Pagamento (ver DB.getPaymentMethods em db.js) — busca sempre na hora
  // (não guarda em cache aqui) para refletir qualquer alteração feita lá
  // sem precisar recarregar a página, mesmo padrão de DB.getRoles().
  function paymentMethods() { return DB.getPaymentMethods(); }

  // ---------------- Sinal no Agendamento (04/11/2026) ----------------
  // Valor recebido ANTECIPADAMENTE do cliente para reservar o horário.
  // 04/11/2026 (2ª etapa, decisão do João): o sinal agora É lançado no
  // financeiro, vinculado ao agendamento, e abatido na conclusão:
  //   • Ao salvar o sinal cria-se UM lançamento de RECEITA (isDeposit:true,
  //     appointmentId do agendamento, data = data do recebimento, forma de
  //     pagamento do sinal). É a fonte da verdade do valor do sinal.
  //   • Ao CONCLUIR, o valor cobrado do atendimento continua o valor cheio
  //     (price, base da comissão e da receita de serviço — NÃO muda), mas o
  //     lançamento da conclusão leva só o RESTANTE (cheio − sinal) e o "A
  //     Receber" da tela também. Assim receita total = valor cheio, sem
  //     cobrar nem contar duas vezes.
  //   • Campos no agendamento (espelho para exibição): depositPaid,
  //     depositAmount, depositMethod, depositDate, depositTxnId e, depois da
  //     conclusão, depositApplied/depositAppliedAmount (trava a edição).
  // Aviso sobre o sinal ao excluir/cancelar/marcar falta: o dinheiro já foi
  // recebido e está lançado como receita — essas ações NÃO mexem nesse lançamento.
  // 06/11/2026 — "Agendado por": campo discreto e BLOQUEADO no agendamento. O nome de
  // quem criou é gravado pelo DB.insert (createdById/createdByName) e nenhuma tela
  // consegue alterá-lo (DB.update ignora esses campos); só o desenvolvedor, direto no
  // banco de dados. Agendamentos antigos não têm o registro: os que vieram da planilha
  // de importação são identificados como tal; os demais ficam como "não registrado".
  function apptCreatorHtml(a) {
    var txt;
    if (a && a.createdByName) {
      txt = 'Agendado por <strong>' + Utils.escapeHtml(a.createdByName) + '</strong>' + (a.createdAt ? ' · ' + Utils.escapeHtml(Utils.fmtDateTime(a.createdAt)) : "");
    } else if (a && a._importBatch) {
      txt = 'Agendamento importado da planilha' + (a.createdAt ? ' em ' + Utils.escapeHtml(Utils.fmtDateTime(a.createdAt)) : "") + ' (autor original não registrado)';
    } else if (a) {
      txt = 'Autor do agendamento não registrado (anterior a este controle)';
    } else {
      var me = null;
      try { me = CurrentUser.get(); } catch (e) { me = null; }
      var nm = me ? ((me.firstName || "") + " " + (me.lastName || "")).trim() : "";
      txt = 'Será registrado como agendado por <strong>' + Utils.escapeHtml(nm || "Administrador") + '</strong> ao salvar';
    }
    return '<div id="am-created-by" class="small text-muted" style="margin-top:14px;display:flex;align-items:center;gap:6px;opacity:.85;" title="Campo bloqueado: registrado automaticamente na criação do agendamento e não pode ser alterado pelo sistema.">' +
      '<i class="fa-solid fa-lock" style="font-size:10px;"></i><span>' + txt + '</span></div>';
  }
  // Complemento das linhas do Log de Atividade: cliente, serviço e profissional (antes só
  // aparecia data e hora, o que tornava impossível achar um agendamento pelo nome do cliente).
  function apptLogTag(a) {
    if (!a) return "";
    var cli = a.clientId ? DB.get("clients", a.clientId) : null;
    var svc = a.serviceId ? DB.get("services", a.serviceId) : null;
    var emp = a.employeeId ? DB.get("employees", a.employeeId) : null;
    var t = [svc && svc.name, cli && cli.name].filter(Boolean).join(", ");
    if (emp) t += (t ? " " : "") + "(prof.: " + emp.name + ")";
    return t ? " — " + t : "";
  }
  function depositKeepNote(a) {
    return apptHasDeposit(a) ? " Este agendamento tem sinal de " + Utils.fmtMoney(a.depositAmount) + " já lançado no financeiro como receita; essa ação NÃO altera nem estorna esse lançamento (se for devolver o sinal ao cliente, faça o estorno em Lançamentos)." : "";
  }
  // ---------------- Atendimento concluído travado (19/11/2026) ----------------
  // Pedido do João: depois de concluído, o atendimento fica bloqueado para
  // QUALQUER alteração (editar, mudar status, excluir, lançar insumo) — só
  // usuário master (Administrador/Desenvolvedor) altera; ver
  // Utils.apptConcludedLocked. Quando o master altera um atendimento que já
  // entrou num pagamento de comissão registrado, o sistema pergunta antes se
  // deseja continuar (Utils.apptCommissionPayments) e a alteração fica
  // marcada no Log de Atividade.
  function paidCommissionNote(payments) {
    if (!payments || !payments.length) return "";
    return " ATENÇÃO: a comissão deste atendimento já foi fechada e paga (" + Utils.commissionPaymentsText(payments) +
      "). O valor pago não muda. Deseja continuar mesmo assim?";
  }
  function concludedChangeLogTag(a, payments) {
    if (!a || a.status !== "concluido") return "";
    return " [atendimento já concluído" + (payments && payments.length ? "; já incluído em pagamento de comissão — alteração confirmada" : "") + "]";
  }
  // Para o master: se houver pagamento de comissão envolvido, pergunta POR
  // CIMA do formulário (sem fechá-lo) antes de seguir; senão segue direto.
  function confirmPaidCommissionChange(payments, actionText, onContinue) {
    if (!payments || !payments.length) { onContinue(); return; }
    Modal.confirmOver({
      title: "Atendimento com comissão já paga",
      message: "A comissão deste atendimento já foi fechada e paga ao profissional. " + actionText +
        " não muda a comissão já paga (o fechamento continua valendo como foi pago). Deseja continuar com a alteração?",
      detail: Utils.commissionPaymentsText(payments),
      confirmLabel: "Sim, continuar com a alteração", danger: true,
      onConfirm: onContinue
    });
  }

  // Ao excluir uma sessão de pacote, libera a vaga (tira o id de
  // client.packages[].appointmentIds) para poder ser reagendada. Antes só o
  // "Excluir" do formulário fazia isso — o da lista (Visão Geral) deixava a
  // sessão presa para sempre (corrigido 19/11/2026). Usa mergeFieldUpdate para
  // não apagar uma alteração concorrente de client.packages (ver 18/09/2026).
  function releasePackageSlot(a) {
    if (!a || !a.packagePurchaseId || !a.clientId || !DB.get("clients", a.clientId)) return;
    DB.mergeFieldUpdate("clients", a.clientId, "packages", function (packages) {
      return (packages || []).map(function (pp) {
        if (pp.id !== a.packagePurchaseId) return pp;
        return Object.assign({}, pp, { appointmentIds: (pp.appointmentIds || []).filter(function (aid) { return aid !== a.id; }) });
      });
    });
  }

  // ---------------- Excluir atendimento (19/11/2026) ----------------
  // Um único fluxo para o "Excluir" da lista e do formulário.
  //  - Atendimento CONCLUÍDO (só master — ver trava): decisão do João, "apagar
  //    tudo junto" — saem também os lançamentos ligados a ele (receita, sinal,
  //    gorjetas, produto vendido, despesa de Parceria, complemento), o consumo
  //    de insumos (estoque devolvido), a venda de produto (estoque devolvido) e
  //    o crédito/pendência do cliente gerado na conclusão (estornado). Linha do
  //    extrato que estava conciliada volta a ficar pendente.
  //  - Venda de pacote (sessão 1): a compra do pacote sai junto (antes as
  //    sessões ficavam liberadas sem cobrança). Se outras sessões já foram
  //    agendadas, a exclusão é bloqueada até excluí-las.
  //  - Demais agendamentos: como sempre (sinal recebido continua lançado).
  function linkedRecordsOf(a) {
    var client = a.clientId ? DB.get("clients", a.clientId) : null;
    var concluded = a.status === "concluido";
    var purchase = (a.packagePurchaseId && a.packageSessionIndex === 1 && client)
      ? (client.packages || []).find(function (pp) { return pp.id === a.packagePurchaseId; }) : null;
    return {
      client: client, concluded: concluded, purchase: purchase,
      otherSessions: purchase ? (purchase.appointmentIds || []).filter(function (x) { return x !== a.id; }) : [],
      txns: concluded ? DB.all("transactions").filter(function (t) { return t.appointmentId === a.id; }) : [],
      cons: concluded ? DB.all("productConsumptions").filter(function (c) { return c.appointmentId === a.id; }) : [],
      credits: concluded && client ? (client.creditHistory || []).filter(function (h) { return h.appointmentId === a.id && !h.reversalOf; }) : []
    };
  }
  function txnKindLabel(t) {
    if (t.isDeposit) return "sinal";
    if (t.isTip) return "gorjeta";
    if (t.productId) return "venda de produto";
    if (t.type === "despesa") return "despesa (Parceria)";
    return "receita";
  }
  function deleteSummaryText(L) {
    var parts = [];
    if (L.txns.length) parts.push(L.txns.length + " lançamento(s) financeiro(s): " + L.txns.map(function (t) { return txnKindLabel(t) + " " + Utils.fmtMoney(t.amount) + (t.reconciled ? " (conciliado)" : ""); }).join(", "));
    if (L.cons.length) parts.push(L.cons.length + " consumo(s) de insumo (o estoque volta)");
    if (L.credits.length) parts.push("crédito/pendência do cliente gerado na conclusão (estornado)");
    if (L.purchase) parts.push("a venda do pacote \"" + L.purchase.packageName + "\"");
    return parts.length ? " Será apagado junto: " + parts.join("; ") + "." : "";
  }
  function confirmDeleteAppointment(id) {
    var a = DB.get("appointments", id);
    if (!a) return;
    if (Utils.apptConcludedLocked(a)) { Toast.show(Utils.CONCLUDED_LOCK_MSG, "danger", 5000); return; }
    var L = linkedRecordsOf(a);
    if (L.otherSessions.length) {
      Toast.show("Este é o agendamento da VENDA do pacote \"" + L.purchase.packageName + "\" e já existem " + L.otherSessions.length + " outra(s) sessão(ões) agendada(s) dele. Exclua primeiro as outras sessões.", "danger", 8000);
      return;
    }
    var paid = L.concluded ? Utils.apptCommissionPayments(a) : [];
    var msg = "Deseja excluir este " + (L.concluded ? "atendimento concluído" : "agendamento") + "?";
    if (a.packagePurchaseId && !L.purchase) msg += " A sessão do pacote voltará a ficar disponível para ser reagendada.";
    if (!L.concluded) msg += depositKeepNote(a);
    msg += deleteSummaryText(L);
    msg += paidCommissionNote(paid);
    Modal.confirm({
      title: paid.length ? "Excluir atendimento com comissão já paga" : (L.concluded ? "Excluir atendimento concluído" : "Excluir agendamento"),
      message: msg, danger: true,
      confirmLabel: paid.length ? "Sim, continuar e excluir" : (L.concluded ? "Excluir tudo" : undefined),
      onConfirm: function () { deleteAppointmentCascade(a, L, paid); }
    });
  }
  function deleteAppointmentCascade(a, L, paid) {
    var stockNotes = [];
    DB.batch(function () {
      L.txns.forEach(function (t) {
        if (t.bankLineId) {
          var bl = DB.get("bankLines", t.bankLineId);
          if (bl && bl.matchedTransactionId === t.id) DB.update("bankLines", bl.id, { matched: false, matchedTransactionId: null });
        }
        if (t.productId) {
          var prod = DB.get("products", t.productId);
          var qty = Number(t.saleQty) || 0;
          if (prod && qty > 0) {
            DB.mergeFieldUpdate("products", prod.id, "currentStock", function (current) { return round2((Number(current) || 0) + qty); });
            DB.insert("stockMovements", { productId: prod.id, type: "entrada", reason: "estorno", quantity: qty, date: Utils.todayISO(), notes: "Estorno — atendimento excluído (" + a.date + " " + a.time + ")" });
          } else if (prod) {
            stockNotes.push(prod.name);
          }
        }
        DB.remove("transactions", t.id);
      });
      L.cons.forEach(function (c) { if (window.Consumo) Consumo.remove(c.id); else DB.remove("productConsumptions", c.id); });
      if (L.credits.length && L.client) {
        DB.mergeRecordUpdate("clients", L.client.id, function (fresh) {
          var hist = (fresh.creditHistory || []).slice();
          var delta = 0;
          L.credits.forEach(function (h) {
            delta += -Number(h.delta || 0);
            hist.push({ date: Utils.todayISO(), delta: round2(-Number(h.delta || 0)), note: "Estorno — atendimento excluído (" + (h.note || "") + ")", appointmentId: a.id, reversalOf: true });
          });
          return { creditHistory: hist, creditBalance: round2((fresh.creditBalance || 0) + delta) };
        });
      }
      if (L.purchase) {
        DB.mergeFieldUpdate("clients", a.clientId, "packages", function (packages) {
          return (packages || []).filter(function (pp) { return pp.id !== L.purchase.id; });
        });
      } else {
        releasePackageSlot(a);
      }
      DB.remove("appointments", a.id);
    });
    DB.log("Agenda", "Excluiu o " + (L.concluded ? "atendimento concluído" : "agendamento") + " de " + a.date + " " + a.time + apptLogTag(a) +
      (L.txns.length ? " — apagou junto " + L.txns.length + " lançamento(s) (" + Utils.fmtMoney(L.txns.reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0)) + ")" : "") +
      (L.cons.length ? ", " + L.cons.length + " consumo(s)" : "") + (L.credits.length ? ", estornou crédito do cliente" : "") +
      (L.purchase ? ", removeu a venda do pacote \"" + L.purchase.packageName + "\"" : "") + concludedChangeLogTag(a, paid), { refId: a.id });
    Toast.show(L.concluded ? "Atendimento e lançamentos ligados a ele excluídos" : "Agendamento excluído", "success");
    if (stockNotes.length) Toast.show("Estoque de " + stockNotes.join(", ") + " não foi devolvido automaticamente (venda antiga, sem quantidade registrada) — ajuste em Estoque.", "info", 9000);
    Modal.close();
    render();
  }

  function apptHasDeposit(a) { return !!(a && a.depositPaid && Number(a.depositAmount) > 0); }
  function apptDepositText(a) {
    if (!apptHasDeposit(a)) return "";
    return "Sinal recebido: " + Utils.fmtMoney(a.depositAmount) + (a.depositMethod ? " (" + a.depositMethod + ")" : "");
  }
  // Lançamento financeiro do sinal deste agendamento (pelo vínculo gravado;
  // se o vínculo se perdeu, procura por isDeposit+appointmentId para nunca
  // criar um segundo lançamento).
  function depositTxnOf(a) {
    if (!a) return null;
    var t = a.depositTxnId ? DB.get("transactions", a.depositTxnId) : null;
    if (t && t.isDeposit && t.appointmentId === a.id) return t;
    var found = DB.all("transactions").filter(function (x) { return x.isDeposit && x.appointmentId === a.id; });
    return found.length ? found[0] : null;
  }
  // O que a CONCLUSÃO deve abater: valor do lançamento do sinal (fonte da
  // verdade) — nada se já foi abatido antes (não abate duas vezes) ou se o
  // lançamento não existe mais (aí o aviso `missing` é mostrado).
  function depositForConclusion(appt) {
    var out = { amount: 0, txn: null, missing: false, method: "", date: "" };
    if (!appt || !appt.depositPaid || appt.depositApplied) return out;
    if (Utils.isRenterAppt(appt)) return out; // sala alugada: sinal foi pago direto ao locatário
    var t = depositTxnOf(appt);
    if (!t || t.type !== "receita") { out.missing = true; return out; }
    out.txn = t; out.amount = round2(Number(t.amount) || 0); out.method = t.paymentMethod || ""; out.date = t.date || "";
    return out;
  }
  function depositConclusionBoxHtml(id, dep) {
    if (dep.amount > 0) {
      return '<div class="form-field full" id="' + id + '"><div style="border:1px solid #bfe3c8;background:#eef7f0;border-radius:var(--radius-md);padding:10px 12px;font-size:13px;">' +
        '<i class="fa-solid fa-hand-holding-dollar"></i> <strong>Sinal já recebido: ' + Utils.fmtMoney(dep.amount) + '</strong>' + (dep.method ? ' (' + Utils.escapeHtml(dep.method) + ')' : '') + (dep.date ? ' em ' + Utils.fmtDate(dep.date) : '') + ' — já lançado no financeiro. ' +
        '<span data-dep-rest>O restante a receber agora é calculado abaixo; o sinal não será cobrado nem lançado de novo.</span></div></div>';
    }
    if (dep.missing) {
      return '<div class="form-field full" id="' + id + '"><div style="border:1px solid #f0d4b0;background:#fdf3ea;border-radius:var(--radius-md);padding:10px 12px;font-size:13px;">' +
        '<i class="fa-solid fa-triangle-exclamation"></i> Este agendamento tem sinal registrado, mas o lançamento do sinal não foi encontrado em Lançamentos. Nada será abatido: confira antes de cobrar.</div></div>';
    }
    return "";
  }
  // Monta o lançamento financeiro do sinal.
  function buildDepositTxn(appt, spec) {
    var service = DB.get("services", appt.serviceId);
    var client = DB.get("clients", appt.clientId);
    var category = service ? DB.findOne("categories", function (c) { return c.id === service.categoryId; }) : null;
    var costCenter = DB.findOne("costCenters", function (c) { return c.key === "operacional"; });
    var isCredit = spec.method === "Cartão de Crédito";
    var isCard = isCredit || spec.method === "Cartão de Débito";
    return {
      type: "receita", description: "Sinal - " + (service ? service.name : "Atendimento") + " - " + (client ? client.name : "Cliente"),
      amount: spec.amount, date: spec.date, categoryId: category ? category.id : null, costCenterId: costCenter ? costCenter.id : null,
      paymentMethod: spec.method, status: "pago", installments: isCredit ? (spec.installments || 1) : null,
      cardMachineId: isCard ? (spec.machineId || null) : null, feePaidBy: null,
      employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, isDeposit: true, reconciled: false
    };
  }
  // Formas de pagamento oferecidas para o sinal: as cadastradas em Configurações,
  // menos "Pacote" e "Parceria" (não são dinheiro recebido do cliente).
  function depositMethodNames(current) {
    var names = paymentMethods().filter(function (p) { return !p.isPackage && !p.isParceria; }).map(function (p) { return p.name; });
    // forma já gravada que depois foi renomeada/removida em Configurações: mantém
    // visível para o registro não "sumir" ao abrir o agendamento
    if (current && names.indexOf(current) === -1) names.push(current);
    return names;
  }
  var OCC_TYPES = ["Ausência Médica", "Falta Justificada", "Compromisso Pessoal", "Bloqueio / Manutenção", "Outro"];

  // Grade da Visão do Dia: das 08:00 às 21:00, 0.8px por minuto — compacto o
  // bastante para as 13 horas (780min × 0.8 = 624px) caberem sem precisar da
  // barra de rolagem vertical própria que a caixa (.cal-scroll) tinha antes
  // (removida do CSS): agora, se a grade não couber inteira na tela, é a
  // própria página que rola, em vez de um scroll "preso" dentro da caixa do
  // calendário escondendo parte do dia.
  var GRID_START_MIN = 8 * 60;
  var GRID_END_MIN = 21 * 60;
  var PX_PER_MIN = 0.8;

  // Ocultar/mostrar o mini calendário lateral (a pedido do cliente,
  // 10/09/2026) — para dar o máximo de espaço possível à grade principal de
  // agendamentos. Lembrado por navegador via localStorage, mesmo padrão já
  // usado pelo menu lateral recolhível (ver COLLAPSE_KEY em layout.js). Na
  // Visão Geral o rail some de qualquer forma (não há mini calendário para
  // mostrar ali, já que a lista não é presa a um único dia selecionado).
  // 19/11/2026: o botão de recolher foi REMOVIDO a pedido do João (a equipe
  // recolhia sem querer e não sabia voltar) — o mini calendário fica sempre
  // visível na Visão do Dia. A preferência antiga guardada no navegador é
  // apagada para ninguém ficar preso no estado "recolhido".
  var RAIL_COLLAPSE_KEY = "salao_erp_agenda_rail_collapsed";
  try { localStorage.removeItem(RAIL_COLLAPSE_KEY); } catch (e) {}

  function updateRailVisibility() {
    var layout = document.querySelector(".ag-layout");
    if (!layout) return;
    layout.classList.toggle("ag-rail-hidden", viewMode !== "dia");
  }

  document.addEventListener("DOMContentLoaded", function () { DB.ready.then(function () { setTimeout(init, 0); }); });

  // Funcionário vinculado ao acesso logado (via users.employeeId — ver
  // Configurações → Acessos → "Criar acesso de Funcionário automaticamente").
  // Usado para a Visão do Dia abrir de cara só na coluna desse profissional,
  // em vez de todas as colunas lado a lado (que é o que causava a rolagem
  // horizontal quando tinha muita gente cadastrada).
  function currentEmployeeId() {
    var session = CurrentUser.get();
    if (!session) return null;
    var u = DB.get("users", session.id);
    return (u && u.employeeId) ? u.employeeId : null;
  }

  function init() {
    var empSel = Utils.qs("#ag-employee");
    DB.all("employees").filter(function (e) { return e.status === "ativo"; }).sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (e) {
      var o = document.createElement("option"); o.value = e.id; o.textContent = e.name; empSel.appendChild(o);
    });
    // Abre a Visão do Dia já filtrada no profissional logado, quando o
    // acesso está vinculado a um Funcionário ativo que atende clientes —
    // continua opcional (o strip de fotos e o próprio seletor "Profissional"
    // deixam ver os demais a qualquer momento).
    var myEmpId = currentEmployeeId();
    var myEmp = myEmpId ? DB.get("employees", myEmpId) : null;
    if (myEmp && myEmp.status === "ativo" && employeePerformsServices(myEmp)) {
      filt.employee = myEmpId;
      empSel.value = myEmpId;
    }
    empSel.addEventListener("change", function (e) { filt.employee = e.target.value; generalPage = 1; render(); });
    var srvSel = Utils.qs("#ag-service");
    DB.all("services").sort(function (a, b) { return a.name.localeCompare(b.name); }).forEach(function (s) {
      var o = document.createElement("option"); o.value = s.id; o.textContent = s.name; srvSel.appendChild(o);
    });
    srvSel.addEventListener("change", function (e) { filt.service = e.target.value; generalPage = 1; render(); });
    Utils.qs("#ag-status").addEventListener("change", function (e) { filt.status = e.target.value; generalPage = 1; render(); });
    var clearBtn = Utils.qs("#btn-ag-clear-filters");
    if (clearBtn) clearBtn.addEventListener("click", clearFilters);

    // Visão do Dia x Visão Geral — a lista geral existe para responder
    // "quero ver todos os atendimentos futuros de um profissional, sem
    // precisar clicar dia a dia" (uso comum: conferir a agenda completa
    // de alguém antes de remarcar ou planejar a semana/mês).
    Utils.qsa(".tab-btn", Utils.qs("#ag-view-tabs")).forEach(function (btn) {
      btn.addEventListener("click", function () {
        Utils.qsa(".tab-btn", Utils.qs("#ag-view-tabs")).forEach(function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
        viewMode = btn.getAttribute("data-view");
        generalPage = 1;
        Utils.qs("#ag-day-nav").style.display = viewMode === "dia" ? "" : "none";
        Utils.qs("#ag-day-nav-main").style.display = viewMode === "dia" ? "" : "none";
        Utils.qs("#ag-period-filters").style.display = viewMode === "geral" ? "" : "none";
        updateRailVisibility();
        render();
      });
    });
    var periodStartInput = Utils.qs("#ag-period-start");
    var periodEndInput = Utils.qs("#ag-period-end");
    periodStartInput.value = periodStart;
    periodStartInput.addEventListener("change", function (e) { periodStart = e.target.value; generalPage = 1; render(); });
    periodEndInput.addEventListener("change", function (e) { periodEnd = e.target.value; generalPage = 1; render(); });
    Utils.qs("#btn-today").addEventListener("click", function () {
      selectedDate = Utils.todayISO();
      if (viewMode !== "dia") {
        viewMode = "dia";
        Utils.qsa(".tab-btn", Utils.qs("#ag-view-tabs")).forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-view") === "dia"); });
        Utils.qs("#ag-day-nav").style.display = "";
        Utils.qs("#ag-day-nav-main").style.display = "";
        Utils.qs("#ag-period-filters").style.display = "none";
        updateRailVisibility();
      }
      render();
    });
    // Navegação principal da Visão do Dia é dia a dia (setas simples); as
    // setas duplas pulam uma semana inteira, mantendo um atalho rápido sem
    // voltar a ser a navegação padrão (a pedido do cliente: "passando dia
    // após dia, não por semana").
    Utils.qs("#btn-prev-week").addEventListener("click", function () { selectedDate = Utils.addDays(selectedDate, -1); render(); });
    Utils.qs("#btn-next-week").addEventListener("click", function () { selectedDate = Utils.addDays(selectedDate, 1); render(); });
    Utils.qs("#btn-prev-month").addEventListener("click", function () { selectedDate = Utils.addDays(selectedDate, -7); render(); });
    Utils.qs("#btn-next-month").addEventListener("click", function () { selectedDate = Utils.addDays(selectedDate, 7); render(); });
    Utils.qs("#btn-new-appt").addEventListener("click", function () { openApptModal(null); });
    var occBtn = Utils.qs("#btn-new-occurrence");
    if (occBtn) occBtn.addEventListener("click", function () { openOccurrenceModal({ date: selectedDate }); });

    updateRailVisibility();

    // Atalhos vindos de "Atendimentos em Aberto": ?concluir=ID e ?abrir=ID
    var deep = /[?&](concluir|abrir)=([^&#]+)/.exec(window.location.search || "");
    var deepAppt = deep ? DB.get("appointments", decodeURIComponent(deep[2])) : null;
    if (deepAppt) { selectedDate = deepAppt.date; miniCalMonth = selectedDate; }

    render();
    if (deep) {
      try { window.history.replaceState(null, "", window.location.pathname); } catch (e) {}
      if (!deepAppt) Toast.show("Agendamento não encontrado (pode ter sido excluído)", "danger");
      else if (deep[1] === "concluir") concludeAppointment(deepAppt.id);
      else openApptModal(deepAppt.id);
    }
    // Atualização ao vivo (ver LiveRefresh em layout.js): o que outras pessoas
    // lançam aparece aqui sem recarregar, mantendo filtros/dia/rolagem.
    if (window.LiveRefresh) window.LiveRefresh.register(render, { hot: ["appointments", "occurrences"], cold: ["clients", "employees", "services"] });
  }

  // ---- Mini calendário (substitui o antigo bloco "Ir para data" +1/3/6
  // meses/Fim do ano) — grade de mês com navegação por seta, no mesmo
  // espírito do calendário compacto usado por outros sistemas de agenda,
  // porém no estilo visual próprio do Guitart & Co. `miniCalMonth` guarda
  // apenas o mês sendo EXIBIDO no mini calendário — é independente de
  // `selectedDate` para que navegar entre meses no mini calendário não
  // troque o dia selecionado (e a lista de agendamentos) até o usuário
  // realmente clicar em um dia.
  var miniCalMonth = selectedDate;

  function monthStartISO(iso) {
    var d = Utils.parseDate(iso);
    return Utils.toISODate(new Date(d.getFullYear(), d.getMonth(), 1));
  }

  function renderMiniCal() {
    var el = document.getElementById("mini-cal");
    if (!el) return;
    var ref = Utils.parseDate(monthStartISO(miniCalMonth));
    var year = ref.getFullYear(), month = ref.getMonth();
    var firstDow = new Date(year, month, 1).getDay();
    var daysInMonth = new Date(year, month + 1, 0).getDate();
    var prevMonthDays = new Date(year, month, 0).getDate();
    var today = Utils.todayISO();
    var monthLabel = ref.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });

    var cellsHtml = "";
    for (var i = 0; i < firstDow; i++) {
      var leadNum = prevMonthDays - firstDow + 1 + i;
      cellsHtml += '<div class="mini-cal-day mc-outside" data-nav="-1">' + leadNum + '</div>';
    }
    for (var day = 1; day <= daysInMonth; day++) {
      var iso = Utils.toISODate(new Date(year, month, day));
      var cls = "mini-cal-day";
      if (iso === today) cls += " mc-today";
      if (iso === selectedDate) cls += " mc-selected";
      cellsHtml += '<div class="' + cls + '" data-date="' + iso + '">' + day + '</div>';
    }
    var totalCells = firstDow + daysInMonth;
    var trailing = (Math.ceil(totalCells / 7) * 7) - totalCells;
    for (var t = 0; t < trailing; t++) {
      cellsHtml += '<div class="mini-cal-day mc-outside" data-nav="1">' + (t + 1) + '</div>';
    }

    el.innerHTML =
      '<div class="mini-cal-head">' +
        '<button type="button" id="mc-prev" title="Mês anterior"><i class="fa-solid fa-chevron-left"></i></button>' +
        '<div class="mc-label">' + monthLabel + '</div>' +
        '<button type="button" id="mc-next" title="Próximo mês"><i class="fa-solid fa-chevron-right"></i></button>' +
      '</div>' +
      '<div class="mini-cal-grid">' +
        DOW_NAMES.map(function (n) { return '<div class="mini-cal-dow">' + n.slice(0, 1) + '</div>'; }).join("") +
        cellsHtml +
      '</div>';

    el.querySelector("#mc-prev").addEventListener("click", function () {
      miniCalMonth = Utils.addMonths(monthStartISO(miniCalMonth), -1);
      renderMiniCal();
    });
    el.querySelector("#mc-next").addEventListener("click", function () {
      miniCalMonth = Utils.addMonths(monthStartISO(miniCalMonth), 1);
      renderMiniCal();
    });
    Utils.qsa(".mini-cal-day", el).forEach(function (cell) {
      cell.addEventListener("click", function () {
        var iso = cell.getAttribute("data-date");
        if (iso) {
          selectedDate = iso;
          render();
        } else {
          var navDir = Number(cell.getAttribute("data-nav"));
          miniCalMonth = Utils.addMonths(monthStartISO(miniCalMonth), navDir);
          renderMiniCal();
        }
      });
    });
  }

  function clearFilters() {
    filt = { employee: "", service: "", status: "" };
    generalPage = 1;
    var empSel = document.getElementById("ag-employee");
    var srvSel = document.getElementById("ag-service");
    var statusSel = document.getElementById("ag-status");
    if (empSel) empSel.value = "";
    if (srvSel) srvSel.value = "";
    if (statusSel) statusSel.value = "";
    render();
  }

  function weekStartOf(dateISO) {
    var d = Utils.parseDate(dateISO);
    var dow = d.getDay();
    return Utils.addDays(dateISO, -dow);
  }

  function render() {
    var appointments = visibleAppointments();
    var today = Utils.todayISO();
    var hasFilter = !!(filt.employee || filt.service || filt.status);
    var filterNote = document.getElementById("ag-filter-note");

    if (viewMode === "geral") {
      if (filterNote) {
        filterNote.textContent = hasFilter ? "Filtro ativo — a lista abaixo já reflete o filtro selecionado." : "";
      }
      var titleParts = ["Agenda Completa"];
      if (filt.employee) {
        var empObj = DB.get("employees", filt.employee);
        if (empObj) titleParts.push("— " + empObj.name);
      }
      document.getElementById("day-title").textContent = titleParts.join(" ");
      renderGeneralList();
      return;
    }

    // week strip — counts respect the active Profissional/Status filters so
    // the effect of the filter is visible even before opening a specific day
    // (otherwise picking a day with zero matches for the filter looks like
    // the filter is broken, since the list below just goes empty)
    var ws = weekStartOf(selectedDate);
    var strip = document.getElementById("week-strip");
    strip.innerHTML = "";
    for (var i = 0; i < 7; i++) {
      var day = Utils.addDays(ws, i);
      var dayAppts = appointments.filter(function (a) { return a.date === day; });
      var count = dayAppts.filter(function (a) {
        if (a.status === "cancelado" && !filt.status) return false;
        if (filt.employee && a.employeeId !== filt.employee) return false;
        if (filt.service && a.serviceId !== filt.service) return false;
        if (filt.status && a.status !== filt.status) return false;
        return true;
      }).length;
      var el = document.createElement("div");
      el.className = "week-day" + (day === selectedDate ? " active" : "");
      var dnum = Utils.parseDate(day).getDate();
      el.innerHTML = '<div class="wd-name">' + DOW_NAMES[Utils.parseDate(day).getDay()] + '</div>' +
        '<div class="wd-num">' + dnum + '</div>' +
        '<div class="wd-count">' + (count ? count + " ag." : "-") + (day === today ? " · hoje" : "") + '</div>';
      el.addEventListener("click", function (d) { return function () { selectedDate = d; render(); }; }(day));
      strip.appendChild(el);
    }
    if (filterNote) {
      filterNote.textContent = hasFilter ? "Filtro ativo — os números acima também refletem o filtro selecionado." : "";
    }
    // O rótulo central mostra o dia selecionado (navegação é dia a dia); a
    // faixa de dias abaixo continua mostrando a semana como referência
    // rápida para pular para outro dia sem sair da visão do dia.
    var dayLabel = Utils.parseDate(selectedDate).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
    document.getElementById("week-label").textContent = dayLabel;

    document.getElementById("day-title").textContent = "Agendamentos — " + Utils.parseDate(selectedDate).toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });

    miniCalMonth = selectedDate;
    renderMiniCal();

    renderDayCalendar();
  }

  // Visão Geral: lista todos os agendamentos (sem restringir a um único
  // dia), agrupados por data, respeitando os filtros de Profissional/Status
  // e o período (De/Até) selecionado. É a forma de ver "a agenda completa"
  // de um profissional de uma vez, sem clicar dia a dia.
  function renderGeneralList() {
    var services = DB.all("services"), employees = DB.all("employees"), clients = DB.all("clients");
    // Índices id→registro montados uma vez (em vez de um .find() por
    // agendamento dentro de apptItemHtml, repetido para cada linha da
    // lista) — mesmo resultado, custo O(agendamentos) em vez de
    // O(agendamentos × catálogo).
    var servicesById = {}; services.forEach(function (s) { servicesById[s.id] = s; });
    var employeesById = {}; employees.forEach(function (e) { employeesById[e.id] = e; });
    var clientsById = {}; clients.forEach(function (c) { clientsById[c.id] = c; });
    var list = visibleAppointments().filter(function (a) {
      if (periodStart && a.date < periodStart) return false;
      if (periodEnd && a.date > periodEnd) return false;
      if (filt.employee && a.employeeId !== filt.employee) return false;
      if (filt.service && a.serviceId !== filt.service) return false;
      if (filt.status && a.status !== filt.status) return false;
      return true;
    }).sort(function (a, b) { return a.date.localeCompare(b.date) || a.time.localeCompare(b.time); });

    var listEl = document.getElementById("day-list");
    if (!list.length) {
      listEl.innerHTML = '<div class="empty-state"><div class="es-icon"><i class="fa-solid fa-filter-circle-xmark"></i></div>' +
        '<h4>Nenhum agendamento encontrado</h4>' +
        '<p>Ajuste o período ou os filtros de Profissional/Status para ver os agendamentos.</p></div>';
      return;
    }

    // Pagina ANTES de agrupar por data — sem isso, a Visão Geral renderiza
    // de uma vez todos os agendamentos que passam pelo filtro, o que cresce
    // sem limite conforme o histórico aumenta (mesmo padrão de paginação já
    // usado em financeiro.js/clientes.js).
    var totalPages = Math.max(1, Math.ceil(list.length / GENERAL_PAGE_SIZE));
    generalPage = Math.min(generalPage, totalPages);
    var pageList = list.slice((generalPage - 1) * GENERAL_PAGE_SIZE, generalPage * GENERAL_PAGE_SIZE);

    var groups = [];
    var groupByDate = {};
    pageList.forEach(function (a) {
      if (!groupByDate[a.date]) { groupByDate[a.date] = []; groups.push(a.date); }
      groupByDate[a.date].push(a);
    });

    var countLabel = list.length + " agendamento" + (list.length === 1 ? "" : "s") + " encontrado" + (list.length === 1 ? "" : "s");
    var html = '<div class="small text-muted mb-16">' + countLabel + '</div>';

    html += groups.map(function (date) {
      var dayAppts = groupByDate[date];
      var dLabel = Utils.parseDate(date).toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long", year: "numeric" });
      return '<div class="ag-general-group">' +
        '<div class="ag-general-date">' + dLabel + '</div>' +
        dayAppts.map(function (a) { return apptItemHtml(a, servicesById, employeesById, clientsById); }).join("") +
        '</div>';
    }).join("");

    html += '<div class="flex justify-between items-center mt-16" id="ag-general-pagination">' +
      '<div class="small text-muted">Mostrando ' + pageList.length + ' de ' + list.length + '</div>' +
      '<div class="pg-btns">' +
        '<button class="btn btn-sm btn-secondary" id="ag-gen-prev" ' + (generalPage <= 1 ? "disabled" : "") + '>Anterior</button>' +
        '<span style="padding:6px 10px;">Página ' + generalPage + ' de ' + totalPages + '</span>' +
        '<button class="btn btn-sm btn-secondary" id="ag-gen-next" ' + (generalPage >= totalPages ? "disabled" : "") + '>Próxima</button>' +
      '</div></div>';

    listEl.innerHTML = html;
    wireDayListActions(listEl);
    var prevBtn = document.getElementById("ag-gen-prev"), nextBtn = document.getElementById("ag-gen-next");
    if (prevBtn) prevBtn.addEventListener("click", function () { generalPage--; renderGeneralList(); });
    if (nextBtn) nextBtn.addEventListener("click", function () { generalPage++; renderGeneralList(); });
  }

  function statusBadgeHtml(status) {
    if (status === "concluido") return '<span class="badge badge-success">Concluído</span>';
    if (status === "cancelado") return '<span class="badge badge-danger">Cancelado</span>';
    if (status === "faltou") return '<span class="badge badge-warning">Faltou</span>';
    return '<span class="badge badge-info">Agendado</span>';
  }

  function apptStatusLabel(status) {
    if (status === "concluido") return "Concluído";
    if (status === "cancelado") return "Cancelado";
    if (status === "faltou") return "Faltou";
    return "Agendado";
  }

  // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em tempo
  // real"): as transições de status de agendamento (cancelar, marcar
  // falta, concluir, fechar conta, editar) gravavam direto por cima do
  // que a TELA achava que era o status atual — sem checar se, nesse meio
  // tempo, outra pessoa (em outro aparelho) já tinha mudado esse mesmo
  // agendamento (ex.: uma recepção cancela enquanto outra está no meio de
  // "Concluir Atendimento" do mesmo horário — o clique que salvar por
  // último sobrescrevia silenciosamente a decisão da outra pessoa, com
  // lançamento financeiro/comissão/estoque incluídos). Esta função
  // confirma no SERVIDOR, bem antes de gravar, que o agendamento ainda
  // está num dos status esperados; se não estiver mais, avisa quem está
  // usando em vez de aplicar a ação por cima de uma decisão que a outra
  // pessoa já tomou. Sem Supabase configurado (ou se a busca falhar),
  // segue direto, otimista — mesmo padrão tolerante do resto do sistema
  // (ver comentário de DB.fetchFresh em db.js).
  function guardApptTransition(id, expectedStatuses, onOk, onConflict) {
    var release = lockTransition([id], expectedStatuses);
    if (!release) return;
    if (!DB.hasRemote()) { runLocked(release, onOk); return; }
    DB.fetchFresh("appointments", id).then(function (fresh) {
      if (!fresh) { runLocked(release, onOk); return; }
      if (expectedStatuses.indexOf(fresh.status) === -1) { release(true); onConflict(fresh); return; }
      runLocked(release, onOk);
    }).catch(function (e) { release(true); throw e; });
  }

  // TRAVA CONTRA CLIQUE REPETIDO (28/12/2026): a conferência no servidor leva
  // uma fração de segundo e, nesse meio tempo, cada novo clique em "Confirmar
  // Conclusão"/"Fechar Conta" passava pela mesma conferência (o atendimento
  // ainda estava "agendado") e gravava a RECEITA DE NOVO — caso real de 19/12:
  // 11 receitas de R$ 210,00 no mesmo meio segundo. Agora o primeiro clique
  // reserva o atendimento e trava o botão; os seguintes são ignorados. Depois
  // de MUDAR o status, a reserva dura mais alguns segundos para pedidos que
  // ainda esperam o status antigo, porque o servidor pode responder "agendado"
  // até a gravação chegar lá (editar de novo o que acabou de salvar é livre).
  var _transitionLock = {}; // id → "busy" (gravando) | "held" (acabou de mudar de status)
  var TRANSITION_HOLD_MS = 6000;
  function lockTransition(ids, expected) {
    var blocked = ids.some(function (id) {
      if (_transitionLock[id] === "busy") return true;
      if (_transitionLock[id] !== "held") return false;
      var cur = DB.get("appointments", id);
      return !cur || expected.indexOf(cur.status) === -1;
    });
    if (blocked) return null;
    ids.forEach(function (id) { _transitionLock[id] = "busy"; });
    var btns = Utils.qsa("#active-modal-overlay .modal-foot .btn-primary").filter(function (b) { return !b.disabled; });
    var labels = btns.map(function (b) { return b.innerHTML; });
    btns.forEach(function (b) { b.disabled = true; b.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Gravando…'; });
    // now=true: nada foi gravado (conflito/erro) — libera na hora
    return function (now) {
      btns.forEach(function (b, i) { b.disabled = false; b.innerHTML = labels[i]; });
      ids.forEach(function (id) {
        var cur = now ? null : DB.get("appointments", id);
        if (now || (cur && expected.indexOf(cur.status) !== -1)) { delete _transitionLock[id]; return; }
        _transitionLock[id] = "held";
        setTimeout(function () { if (_transitionLock[id] === "held") delete _transitionLock[id]; }, TRANSITION_HOLD_MS);
      });
    };
  }
  function runLocked(release, onOk) {
    try { onOk(); } catch (e) { release(true); throw e; }
    release(false);
  }

  // Mesma ideia de guardApptTransition, para "Fechar Conta" (vários
  // agendamentos de uma vez): só prossegue se TODOS ainda estiverem no
  // status esperado — `onConflict` recebe a lista dos que mudaram.
  function guardApptTransitionAll(ids, expectedStatuses, onOk, onConflict) {
    var release = lockTransition(ids, expectedStatuses);
    if (!release) return;
    if (!DB.hasRemote() || !ids.length) { runLocked(release, onOk); return; }
    Promise.all(ids.map(function (id) { return DB.fetchFresh("appointments", id); })).then(function (list) {
      var changed = [];
      list.forEach(function (fresh, i) {
        if (fresh && expectedStatuses.indexOf(fresh.status) === -1) changed.push(fresh);
      });
      if (changed.length) { release(true); onConflict(changed); return; }
      runLocked(release, onOk);
    }).catch(function (e) { release(true); throw e; });
  }

  // `servicesById`/`employeesById`/`clientsById`: Maps/objetos id→registro
  // (ver renderGeneralList, único chamador desta função).
  function apptItemHtml(a, servicesById, employeesById, clientsById) {
    var s = servicesById[a.serviceId];
    var e = employeesById[a.employeeId];
    var c = clientsById[a.clientId];
    var asst = a.assistantId ? employeesById[a.assistantId] : null;
    var actions = "";
    if (a.status === "agendado") {
      actions = '<button class="btn btn-sm btn-outline" data-conclude="' + a.id + '">Concluir</button>' +
        '<button class="btn btn-sm btn-ghost" data-cancel="' + a.id + '">Cancelar</button>';
    }
    return '<div class="agenda-item">' +
      '<div class="ai-time">' + a.time + '</div>' +
      '<div class="avatar">' + Utils.initials(c ? c.name : "?") + '</div>' +
      '<div class="ai-main">' +
        '<div class="ai-service">' + Utils.escapeHtml(s ? s.name : "-") + ' — ' + Utils.escapeHtml(c ? c.name : "-") + '</div>' +
        '<div class="ai-meta">Profissional: ' + Utils.escapeHtml(e ? e.name : "-") + (asst ? ' · Assistente: ' + Utils.escapeHtml(asst.name) : '') + ' · ' + Utils.fmtMoney(a.price) +
          (apptHasDeposit(a) ? ' · <span class="badge badge-info" title="' + Utils.escapeHtml(apptDepositText(a)) + '"><i class="fa-solid fa-hand-holding-dollar"></i> Sinal ' + Utils.fmtMoney(a.depositAmount) + '</span>' : '') + '</div>' +
      '</div>' +
      statusBadgeHtml(a.status) +
      '<div class="flex gap-6">' + actions +
        // Atendimento concluído travado (19/11/2026, ver Utils.apptConcludedLocked):
        // quem não é master só consegue ABRIR para ver — sem lápis e sem lixeira.
        (Utils.apptConcludedLocked(a)
          ? '<button class="btn btn-icon btn-ghost" data-edit="' + a.id + '" title="Ver (concluído — bloqueado para alterações)"><i class="fa-solid fa-lock"></i></button>'
          : '<button class="btn btn-icon btn-ghost" data-edit="' + a.id + '" title="Editar"><i class="fa-solid fa-pen"></i></button>' +
            '<button class="btn btn-icon btn-ghost" data-del="' + a.id + '" title="Excluir"><i class="fa-solid fa-trash"></i></button>') +
      '</div>' +
      '</div>';
  }

  function wireDayListActions(listEl) {
    Utils.qsa("[data-conclude]", listEl).forEach(function (b) { b.addEventListener("click", function () { concludeAppointment(b.getAttribute("data-conclude")); }); });
    Utils.qsa("[data-cancel]", listEl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-cancel");
        var appt = DB.get("appointments", id);
        guardApptTransition(id, ["agendado"], function () {
          DB.update("appointments", id, { status: "cancelado" });
          if (appt) DB.log("Agenda", "Cancelou o agendamento de " + appt.date + " " + appt.time + apptLogTag(appt), { refId: appt.id });
          Toast.show("Agendamento cancelado" + (apptHasDeposit(appt) ? " — o sinal de " + Utils.fmtMoney(appt.depositAmount) + " continua lançado no financeiro" : ""), "info", apptHasDeposit(appt) ? 7000 : undefined); render();
        }, function (fresh) {
          Toast.show("Este agendamento já foi alterado por outra pessoa (status atual: " + apptStatusLabel(fresh.status) + "). A tela foi atualizada.", "danger", 6500);
          render();
        });
      });
    });
    Utils.qsa("[data-edit]", listEl).forEach(function (b) { b.addEventListener("click", function () { openApptModal(b.getAttribute("data-edit")); }); });
    Utils.qsa("[data-del]", listEl).forEach(function (b) {
      b.addEventListener("click", function () { confirmDeleteAppointment(b.getAttribute("data-del")); });
    });
  }

  // ---------------- Visão do Dia: calendário em grade ----------------
  // Uma coluna por profissional ativo (ou só o filtrado), linhas de horário
  // das 08:00 às 21:00, blocos posicionados/dimensionados conforme o
  // horário e a duração do serviço (services.durationMin). Ocorrências
  // (ausências, bloqueios) aparecem como blocos hachurados na mesma grade.
  function timeToMin(t) {
    var p = (t || "00:00").split(":");
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }
  function minToTime(m) {
    m = Math.max(0, Math.min(m, 23 * 60 + 59));
    return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  }

  // Duração "de verdade" de um atendimento: usa o valor salvo no próprio
  // agendamento (appt.durationMin) quando existir — é como fica registrado
  // que aquele atendimento específico durou mais (ou menos) do que o padrão
  // do serviço — e cai para a duração cadastrada no serviço (ou 30min) nos
  // demais casos. `serviceObj`, quando informado pelo chamador, evita um
  // DB.get repetido (ver apptBlockHtml).
  function apptDurationMin(appt, serviceObj) {
    if (appt.durationMin != null) return appt.durationMin;
    var s = serviceObj !== undefined ? serviceObj : DB.get("services", appt.serviceId);
    return (s && s.durationMin) ? s.durationMin : 30;
  }

  function renderDayCalendar() {
    var services = DB.all("services"), employees = DB.all("employees"), clients = DB.all("clients");
    var activeEmployees = employees.filter(function (e) { return e.status === "ativo" && employeePerformsServices(e); })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
    var cols = filt.employee ? activeEmployees.filter(function (e) { return e.id === filt.employee; }) : activeEmployees;

    var listEl = document.getElementById("day-list");
    if (!cols.length) {
      listEl.innerHTML = '<div class="empty-state"><div class="es-icon"><i class="fa-solid fa-user-slash"></i></div>' +
        '<h4>Nenhum profissional para exibir</h4><p>Cadastre profissionais ativos ou ajuste o filtro selecionado.</p></div>';
      return;
    }

    var dayAppts = visibleAppointments().filter(function (a) {
      if (a.date !== selectedDate) return false;
      if (filt.service && a.serviceId !== filt.service) return false;
      if (filt.status && a.status !== filt.status) return false;
      return true;
    });
    var dayOcc = DB.all("occurrences").filter(function (o) { return o.date === selectedDate; });

    var totalMin = GRID_END_MIN - GRID_START_MIN;
    var totalHeight = Math.round(totalMin * PX_PER_MIN);
    var hourPx = Math.round(60 * PX_PER_MIN);

    var hourLabels = "";
    for (var h = 8; h <= 21; h++) {
      var top = Math.round((h * 60 - GRID_START_MIN) * PX_PER_MIN);
      hourLabels += '<div class="cal-hour-label" style="top:' + top + 'px;">' + String(h).padStart(2, "0") + ':00</div>';
    }

    var headerHtml = '<div class="cal-corner"></div>' + cols.map(function (e) {
      return '<div class="cal-col-header">' + Utils.avatarHtml(e.name, e.photoDataUrl) +
        '<div class="cch-name">' + Utils.escapeHtml(e.name) + '</div>' +
        '<div class="cch-role">' + Utils.escapeHtml(e.role || "") + '</div></div>';
    }).join("");

    var colsHtml = cols.map(function (e) {
      var empAppts = dayAppts.filter(function (a) { return a.employeeId === e.id; });
      var empOcc = dayOcc.filter(function (o) { return o.employeeId === e.id; });
      var overlapLayout = computeOverlapLayout(empAppts, services, empOcc);
      var blocksHtml = empAppts.map(function (a) { return apptBlockHtml(a, services, clients, employees, overlapLayout[a.id]); }).join("") +
        empOcc.map(function (o) { return occBlockHtml(o, overlapLayout["occ:" + o.id]); }).join("");
      return '<div class="cal-col" data-employee="' + e.id + '" style="height:' + totalHeight + 'px;background-size:100% ' + hourPx + 'px;">' + blocksHtml + '</div>';
    }).join("");

    listEl.innerHTML =
      renderProfStripHtml(activeEmployees) +
      '<div class="cal-scroll"><div class="cal-grid-inner" style="grid-template-columns:56px repeat(' + cols.length + ', minmax(128px,1fr));">' +
        headerHtml +
        '<div class="cal-time-axis" style="height:' + totalHeight + 'px;">' + hourLabels + '</div>' +
        colsHtml +
      '</div></div>';

    wireCalendarActions(listEl);
  }

  // Faixa de fotos acima da grade (ver comentário da .ag-prof-strip em
  // agenda.html): com 0 ou 1 profissional ativo não faz sentido mostrar —
  // não tem entre quem trocar. O profissional já selecionado aparece em
  // destaque; os demais ficam esmaecidos ("de uma certa forma, oculta")
  // até serem clicados. Quando algum filtro de Profissional está ativo,
  // aparece também um chip "Todos" para voltar a ver todo mundo em colunas.
  function renderProfStripHtml(activeEmployees) {
    if (!activeEmployees || activeEmployees.length <= 1) return "";
    var myId = currentEmployeeId();
    var chips = activeEmployees.map(function (e) {
      var isActive = filt.employee === e.id;
      var isSelf = !!(myId && e.id === myId);
      return '<button type="button" class="ag-prof-chip' + (isActive ? " active" : "") + (isSelf ? " is-self" : "") + '" data-employee="' + e.id + '" title="' + Utils.escapeHtml(e.name) + (isSelf ? " (você)" : "") + '">' +
        Utils.avatarHtml(e.name, e.photoDataUrl) +
        '<span class="apc-name">' + Utils.escapeHtml((e.name || "").split(" ")[0]) + '</span>' +
      '</button>';
    }).join("");
    var allChip = filt.employee ?
      '<button type="button" class="ag-prof-chip" data-employee="" title="Ver todos os profissionais">' +
        '<span class="apc-all-icon"><i class="fa-solid fa-users"></i></span><span class="apc-name">Todos</span>' +
      '</button>' : "";
    return '<div class="ag-prof-strip">' + chips + allChip + '</div>';
  }

  // A agenda permite salvar agendamentos sobrepostos (ver comentário mais
  // abaixo, na função de salvar) — mas antes disso, dois agendamentos no
  // mesmo horário do mesmo profissional simplesmente desenhavam um bloco
  // por cima do outro na grade (largura sempre ~100% da coluna), tampando
  // um o outro e deixando só uma tira colorida da borda aparecendo. Isto
  // calcula, para os agendamentos de UM profissional no dia, um "lane"
  // (faixa) e o total de faixas de cada grupo de horários que se cruzam —
  // clássico algoritmo de layout de agenda (tipo Google Agenda): ordena por
  // início, varre marcando o primeiro lane livre entre os que ainda estão
  // "abertos" (não terminaram), e fecha o grupo (fixando quantos lanes ele
  // usou) sempre que não sobra nenhum agendamento aberto — cada novo grupo
  // reinicia a contagem de lanes do zero. O resultado {lane, lanes} de cada
  // agendamento é usado por apptBlockHtml para desenhá-los lado a lado.
  // 05/12/2026 (relato do João): ocorrências (Ausência Médica, bloqueio etc.)
  // também entram no cálculo. Antes o bloco da ocorrência era desenhado com a
  // largura toda, POR CIMA de qualquer agendamento marcado no mesmo horário
  // — o agendamento sumia da agenda. Agora ocorrência e agendamentos que se
  // cruzam ficam lado a lado (a ocorrência na 1ª faixa).
  function computeOverlapLayout(empAppts, services, empOcc) {
    var items = empAppts.map(function (a) {
      var s = services.find(function (x) { return x.id === a.serviceId; });
      var start = timeToMin(a.time);
      var dur = Math.max(apptDurationMin(a, s), 1);
      return { appt: a, key: a.id, occ: false, start: start, end: start + dur };
    }).concat((empOcc || []).map(function (o) {
      var start = timeToMin(o.startTime), end = timeToMin(o.endTime);
      return { appt: o, key: "occ:" + o.id, occ: true, start: start, end: Math.max(end, start + 1) };
    })).sort(function (x, y) { return x.start - y.start || (y.occ - x.occ) || x.end - y.end; });

    var layout = {};
    var active = []; // { end, lane } dos agendamentos ainda "abertos" no grupo atual
    var group = [];
    var groupMaxLane = 0;

    function closeGroup() {
      if (!group.length) return;
      var lanes = groupMaxLane + 1;
      group.forEach(function (it) { layout[it.key].lanes = lanes; });
      group = [];
      groupMaxLane = 0;
    }

    items.forEach(function (it) {
      active = active.filter(function (x) { return x.end > it.start; });
      if (!active.length) closeGroup(); // ninguém mais aberto: fecha o grupo anterior e recomeça
      var usedLanes = {};
      active.forEach(function (x) { usedLanes[x.lane] = true; });
      var lane = 0;
      while (usedLanes[lane]) lane++;
      layout[it.key] = { lane: lane, lanes: 1 };
      groupMaxLane = Math.max(groupMaxLane, lane);
      active.push({ end: it.end, lane: lane });
      group.push(it);
    });
    closeGroup();
    return layout;
  }

  function apptBlockHtml(a, services, clients, employees, layoutInfo) {
    var s = services.find(function (x) { return x.id === a.serviceId; });
    var c = clients.find(function (x) { return x.id === a.clientId; });
    var startMin = timeToMin(a.time);
    var dur = apptDurationMin(a, s);
    var top = Math.round((startMin - GRID_START_MIN) * PX_PER_MIN);
    var height = Math.max(Math.round(dur * PX_PER_MIN), 24);
    var hasAsst = a.assistantId && employees.find(function (x) { return x.id === a.assistantId; });
    // Quando a duração deste atendimento foi ajustada manualmente (diferente
    // do padrão do serviço), mostra um ícone de relógio no bloco — sinaliza
    // visualmente, sem abrir o agendamento, que esse horário foi remarcado
    // por causa de um atendimento que durou mais (ou menos) que o esperado.
    var durAdjusted = a.durationMin != null;
    // Lado a lado quando sobrepõe outro(s) agendamento(s) do mesmo
    // profissional (ver computeOverlapLayout) — sem sobreposição, mantém a
    // largura cheia de sempre (left/right definidos pela classe .cal-block).
    var lanes = (layoutInfo && layoutInfo.lanes) || 1;
    var posStyle = "";
    if (lanes > 1) {
      var lane = layoutInfo.lane;
      posStyle = "left:calc(3px + (100% - 6px) * " + lane + " / " + lanes + ");" +
        "width:calc((100% - 6px) / " + lanes + " - 3px);";
    }
    return '<div class="cal-block status-' + (a.status || "agendado") + '" style="top:' + top + 'px;height:' + height + 'px;' + posStyle + '" data-appt-id="' + a.id + '" title="' +
      Utils.escapeHtml((s ? s.name : "") + " - " + (c ? c.name : "") + (durAdjusted ? " (" + dur + "min)" : "") + (apptHasDeposit(a) ? " — " + apptDepositText(a) : "")) + '">' +
      '<div class="cb-time">' + a.time + (hasAsst ? ' <i class="fa-solid fa-user-plus" title="Com assistente"></i>' : '') + (apptHasDeposit(a) ? ' <i class="fa-solid fa-hand-holding-dollar" title="' + Utils.escapeHtml(apptDepositText(a)) + '"></i>' : '') + (durAdjusted ? ' <i class="fa-solid fa-clock" title="Duração ajustada: ' + dur + ' min"></i>' : '') + '</div>' +
      '<div class="cb-title">' + Utils.escapeHtml(s ? s.name : "-") + '</div>' +
      '<div class="cb-meta">' + Utils.escapeHtml(c ? c.name : "-") + '</div>' +
    '</div>';
  }

  function occBlockHtml(o, layoutInfo) {
    var startMin = timeToMin(o.startTime), endMin = timeToMin(o.endTime);
    var top = Math.round((startMin - GRID_START_MIN) * PX_PER_MIN);
    var height = Math.max(Math.round((endMin - startMin) * PX_PER_MIN), 24);
    var lanes = (layoutInfo && layoutInfo.lanes) || 1;
    var posStyle = "";
    if (lanes > 1) {
      posStyle = "left:calc(3px + (100% - 6px) * " + layoutInfo.lane + " / " + lanes + ");" +
        "width:calc((100% - 6px) / " + lanes + " - 3px);right:auto;";
    }
    return '<div class="cal-occ-block" style="top:' + top + 'px;height:' + height + 'px;' + posStyle + '" data-occ-id="' + o.id + '" title="' + Utils.escapeHtml((o.type || "Ausência") + " " + o.startTime + "–" + o.endTime + (o.note ? " — " + o.note : "")) + '">' +
      '<div class="cb-time">' + o.startTime + '–' + o.endTime + (o.attachment ? ' <i class="fa-solid fa-paperclip" title="Com anexo"></i>' : '') + '</div>' +
      '<div class="cb-title"><i class="fa-solid fa-ban"></i> ' + Utils.escapeHtml(o.type || "Ausência") + '</div>' +
      (o.note ? '<div class="cb-meta">' + Utils.escapeHtml(o.note) + '</div>' : '') +
    '</div>';
  }

  function wireCalendarActions(listEl) {
    Utils.qsa(".ag-prof-chip", listEl).forEach(function (chip) {
      chip.addEventListener("click", function () {
        var empId = chip.getAttribute("data-employee") || "";
        filt.employee = empId;
        var empSel = document.getElementById("ag-employee");
        if (empSel) empSel.value = empId;
        generalPage = 1;
        render();
      });
    });
    Utils.qsa(".cal-block", listEl).forEach(function (b) {
      b.addEventListener("click", function (e) { e.stopPropagation(); openApptModal(b.getAttribute("data-appt-id")); });
    });
    Utils.qsa(".cal-occ-block", listEl).forEach(function (b) {
      b.addEventListener("click", function (e) { e.stopPropagation(); openOccurrenceModal({ id: b.getAttribute("data-occ-id") }); });
    });
    Utils.qsa(".cal-col", listEl).forEach(function (col) {
      col.addEventListener("click", function (e) {
        if (e.target.closest(".cal-block") || e.target.closest(".cal-occ-block")) return;
        var rect = col.getBoundingClientRect();
        var offsetY = e.clientY - rect.top;
        var minutes = GRID_START_MIN + offsetY / PX_PER_MIN;
        minutes = Math.round(minutes / 15) * 15;
        minutes = Math.max(GRID_START_MIN, Math.min(minutes, GRID_END_MIN - 15));
        openSlotMenu(col.getAttribute("data-employee"), selectedDate, minToTime(minutes));
      });
    });
  }

  // Ao clicar em um horário vazio da grade, oferece as duas ações que fazem
  // sentido ali: marcar um novo atendimento ou sinalizar uma ocorrência
  // (ausência médica, bloqueio etc.) que impede atendimentos naquele trecho.
  function openSlotMenu(employeeId, date, time) {
    var emp = DB.get("employees", employeeId);
    var body = '<p class="small text-muted" style="margin-bottom:14px;">' +
      (emp ? Utils.escapeHtml(emp.name) : "") + ' · ' + Utils.parseDate(date).toLocaleDateString("pt-BR") + ' às ' + time + '</p>' +
      '<div class="flex" style="gap:10px;flex-direction:column;">' +
      '<button class="btn btn-primary" id="sm-new-appt" style="width:100%;justify-content:center;"><i class="fa-solid fa-calendar-plus"></i> Novo Agendamento</button>' +
      '<button class="btn btn-secondary" id="sm-new-occ" style="width:100%;justify-content:center;"><i class="fa-solid fa-triangle-exclamation"></i> Registrar Ocorrência</button>' +
      '</div>';
    var box = Modal.open({ title: "Novo horário", bodyHtml: body });
    box.querySelector("#sm-new-appt").addEventListener("click", function () {
      Modal.close();
      openApptModal(null, { employeeId: employeeId, date: date, time: time });
    });
    box.querySelector("#sm-new-occ").addEventListener("click", function () {
      Modal.close();
      openOccurrenceModal({ employeeId: employeeId, date: date, startTime: time });
    });
  }

  // ---------------- Ocorrências ----------------
  function openOccurrenceModal(opts) {
    opts = opts || {};
    var o = opts.id ? DB.get("occurrences", opts.id) : null;
    var employees = DB.all("employees").filter(function (e) { return e.status === "ativo"; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    var presetEmployeeId = o ? o.employeeId : opts.employeeId;
    var defaultStart = o ? o.startTime : (opts.startTime || "09:00");
    var defaultEnd = o ? o.endTime : (opts.endTime || minToTime(timeToMin(defaultStart) + 60));

    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Profissional</label>' + NameCombo.html({ id: "om-employee", items: employees.map(function (e) { return { id: e.id, label: e.name }; }), value: presetEmployeeId || "", placeholder: "Nome e sobrenome do profissional" }) + '</div>' +
      '<div class="form-field"><label>Data</label><input type="date" id="om-date" value="' + (o ? o.date : (opts.date || selectedDate)) + '"></div>' +
      '<div class="form-field"><label>Tipo</label><select id="om-type">' +
        OCC_TYPES.map(function (t) { return '<option' + (o && o.type === t ? " selected" : "") + '>' + t + '</option>'; }).join("") +
      '</select></div>' +
      '<div class="form-field"><label>Início</label><input type="time" id="om-start" value="' + defaultStart + '"></div>' +
      '<div class="form-field"><label>Fim</label><input type="time" id="om-end" value="' + defaultEnd + '"></div>' +
      '<div class="form-field full"><label>Observações</label><textarea id="om-note" rows="3" placeholder="Ex.: Dentista, consulta médica...">' + (o && o.note ? Utils.escapeHtml(o.note) : "") + '</textarea></div>' +
      '</div>' +
      '<div class="divider" style="margin:14px 0;"></div>' +
      '<div class="form-field full">' +
        '<label>Anexo (atestado médico, comprovante etc.)</label>' +
        '<div id="om-attach-preview" style="margin-bottom:8px;"></div>' +
        '<label class="btn btn-sm btn-outline" style="cursor:pointer;">Anexar arquivo<input type="file" id="om-attach-input" accept="image/*,application/pdf" style="display:none;"></label>' +
        ' <button type="button" class="btn btn-sm btn-ghost" id="om-attach-remove" style="display:none;">Remover anexo</button>' +
        '<div class="small text-muted mt-8">Foto ou PDF do atestado médico, comprovante de conta ou outro documento que justifique a ocorrência. Tamanho máximo: 4MB.</div>' +
      '</div>';
    var delBtn = o ? '<button class="btn btn-ghost" id="om-delete" style="color:var(--color-danger);">Excluir</button>' : "";
    var foot = delBtn + '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="om-save">Salvar Ocorrência</button>';
    var box = Modal.open({ title: o ? "Editar Ocorrência" : "Registrar Ocorrência", bodyHtml: body, footHtml: foot });
    NameCombo.wire(box, { id: "om-employee", items: employees.map(function (e) { return { id: e.id, label: e.name }; }) });

    var attachment = o && o.attachment ? o.attachment : null;
    var initialAttachmentRef = attachment;
    // O anexo do cache é "leve" (sem o dataUrl — ver BOOT_VIEW em db.js);
    // busca a versão completa em segundo plano só para corrigir o preview
    // (a gravação em si já está protegida mesmo que o usuário salve antes
    // disso terminar — ver remoteUpsert em db.js). Só substitui se o
    // usuário não mexeu no anexo enquanto a busca corria (removeu, ou
    // trocou por outro arquivo) — senão estaríamos desfazendo a ação dele.
    if (o && o.attachment) {
      DB.getAttachmentFull("occurrences", o.id).then(function (full) {
        if (full && attachment === initialAttachmentRef) { attachment = full; renderAttachPreview(); }
      });
    }
    function renderAttachPreview() {
      var el = box.querySelector("#om-attach-preview");
      var removeBtn = box.querySelector("#om-attach-remove");
      if (!attachment) { el.innerHTML = ""; removeBtn.style.display = "none"; return; }
      var isImg = (attachment.type || "").indexOf("image/") === 0;
      // <a href> usa blob: URL, não a data: URL direto — o Chrome bloqueia
      // navegação de aba para data: URL (ver Utils.dataUrlToBlobUrl em
      // utils.js). O <img src> pode continuar com a data: URL normalmente.
      var openUrl = Utils.dataUrlToBlobUrl(attachment.dataUrl) || attachment.dataUrl || "#";
      el.innerHTML = isImg
        ? '<a href="' + openUrl + '" target="_blank" rel="noopener"><img src="' + attachment.dataUrl + '" alt="Anexo" style="max-width:160px;max-height:120px;border-radius:8px;border:1px solid var(--border-color);"></a>'
        : '<a href="' + openUrl + '" target="_blank" rel="noopener"><i class="fa-solid fa-file-pdf"></i> ' + Utils.escapeHtml(attachment.name) + '</a>';
      removeBtn.style.display = "";
    }
    renderAttachPreview();
    box.querySelector("#om-attach-input").addEventListener("change", function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (!file) return;
      Utils.fileToAttachmentDataUrl(file, 4 * 1024 * 1024, function (result) {
        if (!result) { Toast.show("Não foi possível carregar esse arquivo", "danger"); return; }
        if (result.error === "toolarge") { Toast.show("Arquivo muito grande (máximo 4MB)", "danger"); return; }
        attachment = result;
        renderAttachPreview();
      });
    });
    box.querySelector("#om-attach-remove").addEventListener("click", function () {
      attachment = null;
      renderAttachPreview();
    });

    if (o) {
      box.querySelector("#om-delete").addEventListener("click", function () {
        Modal.confirm({
          title: "Excluir ocorrência", message: "Deseja excluir esta ocorrência?", danger: true,
          onConfirm: function () {
            DB.remove("occurrences", o.id);
            DB.log("Agenda", "Excluiu ocorrência (" + o.type + ") de " + o.date);
            Toast.show("Ocorrência excluída", "success");
            render();
          }
        });
      });
    }

    box.querySelector("#om-save").addEventListener("click", function () {
      var patch = {
        employeeId: box.querySelector("#om-employee").value,
        date: box.querySelector("#om-date").value,
        type: box.querySelector("#om-type").value,
        startTime: box.querySelector("#om-start").value,
        endTime: box.querySelector("#om-end").value,
        note: box.querySelector("#om-note").value.trim(),
        attachment: attachment
      };
      if (!patch.date || !patch.startTime || !patch.endTime) { Toast.show("Informe data, início e fim", "danger"); return; }
      if (patch.endTime <= patch.startTime) { Toast.show("O horário de fim deve ser depois do início", "danger"); return; }
      if (o) {
        DB.update("occurrences", o.id, patch);
        DB.log("Agenda", "Atualizou ocorrência (" + patch.type + ") de " + patch.date);
        Toast.show("Ocorrência atualizada", "success");
      } else {
        DB.insert("occurrences", patch);
        DB.log("Agenda", "Registrou ocorrência (" + patch.type + ") para " + patch.date);
        Toast.show("Ocorrência registrada", "success");
      }
      Modal.close();
      selectedDate = patch.date;
      render();
    });
  }

  // Linha de "Insumo/Produto" opcional ao concluir um atendimento: ou é
  // consumo interno durante o serviço (custo dividido com o profissional —
  // ver assets/js/consumo.js) ou é um produto que o cliente leva para casa
  // (vira uma venda normal, gera receita). O percentual da divisão
  // profissional/salão é editável aqui mesmo, item a item (16/09/2026 — a
  // pedido do usuário, mesmo campo já usado em Estoque → "Lançar Consumo de
  // Insumos", agora também nas telas da Agenda que geram consumo: concluir
  // atendimento avulso, Fechar Conta, sessão de pacote e lançamento
  // retroativo num atendimento já concluído).
  var _insumoRowSeq = 0;
  // 16/12/2026: % padrão do custo do insumo para o profissional — o do
  // cadastro dele (Funcionários → "Paga dos insumos/produtos (%)"), senão 50%.
  function insumoDefaultPct(emp) {
    var v = emp ? Number(emp.consumoSharePercent) : NaN;
    return v > 0 && v <= 100 ? v : 50;
  }
  function insumoRowHtml(emp) {
    var id = "ir" + (++_insumoRowSeq);
    var consumoProducts = window.Consumo ? Consumo.produtosElegiveis() : [];
    return '<div class="sale-item-row insumo-item-row" data-row-id="' + id + '">' +
      '<button type="button" class="btn btn-icon btn-ghost si-remove ir-remove" title="Remover item"><i class="fa-solid fa-xmark"></i></button>' +
      '<div class="form-grid">' +
        '<div class="form-field full"><label>Tipo</label><select class="ir-tipo">' +
          '<option value="consumo">Consumo interno (custo dividido com o profissional)</option>' +
          '<option value="levado">Produto levado pelo cliente (venda)</option>' +
        '</select></div>' +
        '<div class="form-field"><label>Produto</label><select class="ir-produto">' +
          consumoProducts.map(function (p) { return '<option value="' + p.id + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("") +
        '</select></div>' +
        '<div class="form-field"><label>Quantidade</label><div class="flex items-center gap-6">' +
          '<input type="number" class="ir-qtd" step="0.1" min="0" placeholder="Qtd.">' +
          '<span class="small text-muted ir-unit" style="min-width:24px;"></span>' +
        '</div></div>' +
        '<div class="form-field full ir-pct-wrap"><label>% do custo para o Profissional (o restante fica com o salão)</label>' +
          '<input type="number" class="ir-pct" step="1" min="0" max="100" value="' + insumoDefaultPct(emp) + '"></div>' +
      '</div>' +
      '<div class="small ir-split-preview"></div>' +
      '</div>';
  }

  function wireInsumoRow(row) {
    var tipoSel = row.querySelector(".ir-tipo");
    var prodSel = row.querySelector(".ir-produto");
    var unitEl = row.querySelector(".ir-unit");
    var qtdEl = row.querySelector(".ir-qtd");
    var pctWrapEl = row.querySelector(".ir-pct-wrap");
    var pctEl = row.querySelector(".ir-pct");
    var previewEl = row.querySelector(".ir-split-preview");
    function refillProducts() {
      var list = tipoSel.value === "consumo"
        ? (window.Consumo ? Consumo.produtosElegiveis() : [])
        : DB.all("products").filter(function (p) { return p.type === "revenda"; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
      prodSel.innerHTML = list.map(function (p) { return '<option value="' + p.id + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("");
      updateUnit();
      updateVisibilityAndPreview();
    }
    function updateUnit() {
      var p = DB.get("products", prodSel.value);
      if (!p) { unitEl.textContent = ""; return; }
      unitEl.textContent = tipoSel.value === "consumo" && window.Consumo ? Consumo.unitLabelOf(p) : (p.unit || "un");
    }
    // O percentual só faz sentido para "Consumo interno" — "Produto levado
    // pelo cliente" é uma venda normal, sem divisão de custo com ninguém.
    function updateVisibilityAndPreview() {
      var isConsumo = tipoSel.value === "consumo";
      pctWrapEl.style.display = isConsumo ? "" : "none";
      previewEl.style.display = isConsumo ? "" : "none";
      if (!isConsumo) { previewEl.innerHTML = ""; return; }
      var p = DB.get("products", prodSel.value);
      var qty = parseFloat(qtdEl.value) || 0;
      if (!p || qty <= 0 || !window.Consumo) { previewEl.innerHTML = ""; return; }
      var total = round2(Consumo.unitCostOf(p) * qty);
      var pct = parseFloat(pctEl.value);
      if (isNaN(pct)) pct = 50;
      pct = Math.max(0, Math.min(100, pct));
      var empShare = round2(total * (pct / 100));
      var compShare = round2(total - empShare);
      previewEl.innerHTML = 'Custo total: <b>' + Utils.fmtMoney(total) + '</b> — Profissional: <b class="text-danger">' + Utils.fmtMoney(empShare) + '</b> (' + pct + '%) · Salão: <b>' + Utils.fmtMoney(compShare) + '</b> (' + round2(100 - pct) + '%)';
    }
    tipoSel.addEventListener("change", refillProducts);
    prodSel.addEventListener("change", function () { updateUnit(); updateVisibilityAndPreview(); });
    qtdEl.addEventListener("input", updateVisibilityAndPreview);
    pctEl.addEventListener("input", updateVisibilityAndPreview);
    row.querySelector(".ir-remove").addEventListener("click", function () { row.remove(); });
    updateUnit();
    updateVisibilityAndPreview();
  }

  // Ponto de entrada de "Concluir": quando o cliente tem só um atendimento
  // agendado naquele DIA, segue o fluxo simples de sempre. Quando tem mais
  // de um agendado no mesmo dia — mesmo em horários diferentes (ex.: corte
  // às 10h e escova às 15h, ou dois serviços simultâneos com profissionais
  // diferentes) — pergunta se o usuário quer concluir só este atendimento
  // ou fechar a conta completa do dia de uma vez (consolidado "Fechar
  // Conta", mencionando cada profissional envolvido). Antes o consolidado
  // só considerava o mesmo horário exato e era sempre forçado; agora
  // considera o dia inteiro e vira uma escolha, a pedido do usuário.
  // Receitas do SERVIÇO já lançadas para este atendimento (fora sinal, gorjeta e
  // produto). Acontece quando alguém concluiu e o atendimento voltou para
  // "agendado": concluir de novo lançava a receita outra vez.
  var _replaceReceitas = {}; // apptId → ids a anular quando a nova conclusão for gravada
  function existingServiceReceitas(apptId) {
    return DB.all("transactions").filter(function (t) { return t.type === "receita" && t.appointmentId === apptId && !t.isTip && !t.isDeposit && !t.productId; });
  }
  function openAlreadyBilledModal(appt, txns) {
    var total = round2(txns.reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0));
    var client = DB.get("clients", appt.clientId);
    var canRedo = !txns.some(function (t) { return t.reconciled || t.bankLineId; }) && !appt.packagePurchaseId;
    var box = Modal.open({
      title: "Este atendimento já tem receita lançada",
      bodyHtml: '<p>O atendimento de <strong>' + Utils.escapeHtml(client ? client.name : "cliente") + '</strong> (' + Utils.fmtDate(appt.date) + ' ' + appt.time + ') já tem <strong>' + Utils.fmtMoney(total) + '</strong> de receita no sistema:</p>' +
        '<ul class="small" style="margin:8px 0 0 18px;">' + txns.map(function (t) { return '<li>' + Utils.escapeHtml(t.description) + ' — ' + Utils.fmtMoney(t.amount) + ' (' + Utils.escapeHtml(t.paymentMethod || "-") + ', ' + Utils.fmtDate(t.date) + ')</li>'; }).join("") + '</ul>' +
        '<p class="small text-muted" style="margin-top:10px;">Para a receita não ficar em dobro, escolha:</p>',
      footHtml: (canRedo ? '<button class="btn btn-secondary" id="ab-redo">Refazer (anula a receita anterior)</button>' : '') + '<button class="btn btn-primary" id="ab-only">Só finalizar, sem lançar de novo</button>'
    });
    box.querySelector("#ab-only").addEventListener("click", function () {
      guardApptTransition(appt.id, ["agendado"], function () {
        DB.update("appointments", appt.id, freezeCommissionFields(appt, { status: "concluido" }));
        DB.log("Agenda", "Finalizou o atendimento de " + appt.date + " " + appt.time + apptLogTag(appt) + " — a receita de " + Utils.fmtMoney(total) + " já estava lançada (nada novo no financeiro)", { refId: appt.id });
        Modal.close(); Toast.show("Atendimento finalizado — a receita que já existia foi mantida", "success"); render();
      }, function (fresh) {
        Modal.close(); Toast.show("Este agendamento já foi alterado por outra pessoa (status atual: " + apptStatusLabel(fresh.status) + "). A tela foi atualizada.", "danger", 6500); render();
      });
    });
    var redo = box.querySelector("#ab-redo");
    if (redo) redo.addEventListener("click", function () {
      _replaceReceitas[appt.id] = txns.map(function (t) { return t.id; });
      openConcludeSingleModal(appt);
    });
  }

  function concludeAppointment(apptId) {
    var appt = DB.get("appointments", apptId);
    if (!appt) return;
    if (appt.status !== "agendado") { Toast.show("Este atendimento já está como " + apptStatusLabel(appt.status), "info"); return; }
    _replaceReceitas = {};
    if (!Utils.isRenterAppt(appt) && !(appt.packagePurchaseId && appt.packageSessionIndex > 1)) {
      var billed = existingServiceReceitas(appt.id);
      if (billed.length) { openAlreadyBilledModal(appt, billed); return; }
    }
    // Sessão de pacote (2ª em diante — a 1ª é a venda, com cobrança normal
    // e pelo fluxo de conclusão comum) vai sempre pelo fluxo simplificado
    // dedicado, independente de haver outros atendimentos do mesmo cliente
    // no mesmo dia — o dinheiro já foi todo cobrado na venda, então não há
    // escolha "só este × fechar conta" nem reconciliação a fazer aqui.
    if (appt.packagePurchaseId && appt.packageSessionIndex > 1) { openConcludePackageSessionModal(appt); return; }
    // BUG CORRIGIDO (19/11/2026): o "Fechar Conta" (vários atendimentos de uma
    // vez) não sabe tratar pacote — cobrava a sessão de novo (sessão 2+, já paga
    // na venda) ou só o valor de uma sessão na venda do pacote (sessão 1). Venda
    // de pacote vai sempre pelo fluxo individual (que cobra o pacote inteiro) e
    // atendimentos de pacote nunca entram no grupo.
    if (appt.packagePurchaseId) { openConcludeSingleModal(appt); return; }
    // Sala alugada (Utils.isRenter): o cliente paga direto ao locatário, então
    // nunca entra na conta conjunta do salão.
    if (Utils.isRenterAppt(appt)) { openConcludeSingleModal(appt); return; }
    var group = DB.all("appointments").filter(function (x) {
      return x.status === "agendado" && x.clientId === appt.clientId && x.date === appt.date && !x.packagePurchaseId && !Utils.isRenterAppt(x) && (x.id === appt.id || !existingServiceReceitas(x.id).length);
    }).sort(function (a, b) { return a.time.localeCompare(b.time); });
    if (group.length > 1) openConcludeChoiceModal(appt, group);
    else openConcludeSingleModal(appt);
  }

  // Pergunta se o usuário quer concluir só o atendimento clicado ou fechar a
  // conta completa do cliente naquele dia (todos os atendimentos "agendado"
  // do dia, não só os do mesmo horário) — ver comentário de
  // concludeAppointment acima.
  function openConcludeChoiceModal(appt, group) {
    var client = DB.get("clients", appt.clientId);
    var employeesById = {}; DB.all("employees").forEach(function (e) { employeesById[e.id] = e; });
    var servicesById = {}; DB.all("services").forEach(function (s) { servicesById[s.id] = s; });
    var listHtml = group.map(function (g) {
      var s = servicesById[g.serviceId], e = employeesById[g.employeeId];
      var isThis = g.id === appt.id;
      return '<div class="small' + (isThis ? '' : ' text-muted') + '" style="padding:3px 0;">' + g.time + ' — ' + Utils.escapeHtml(s ? s.name : "Serviço") + ' (' + Utils.escapeHtml(e ? e.name : "-") + ')' + (isThis ? ' <strong>(este)</strong>' : '') + '</div>';
    }).join("");
    var body = '<p class="small text-muted" style="margin-bottom:10px;">' + Utils.escapeHtml(client ? client.name : "Cliente") + ' tem ' + group.length + ' atendimentos agendados para ' + Utils.fmtDate(appt.date) + ':</p>' +
      listHtml +
      '<div class="flex" style="gap:10px;flex-direction:column;margin-top:16px;">' +
      '<button class="btn btn-primary" id="cc-choice-single" style="width:100%;justify-content:center;">Concluir só este atendimento</button>' +
      '<button class="btn btn-secondary" id="cc-choice-group" style="width:100%;justify-content:center;">Fechar conta completa (' + group.length + ' atendimentos)</button>' +
      '</div>';
    var box = Modal.open({ title: "Concluir atendimento", bodyHtml: body });
    box.querySelector("#cc-choice-single").addEventListener("click", function () { Modal.close(); openConcludeSingleModal(appt); });
    box.querySelector("#cc-choice-group").addEventListener("click", function () { Modal.close(); openConcludeGroupModal(group); });
  }

  // ---------------- Parceria (forma de pagamento sem cobrança do cliente) ----------------
  // Quando a forma de pagamento escolhida ao concluir/fechar conta tem
  // isParceria=true (ver Configurações → Formas de Pagamento), o cliente
  // não paga nada pelo atendimento — o valor do atendimento vira só a base
  // para dividir o custo entre o profissional e o salão, numa porcentagem
  // que parte da comissão cadastrada no funcionário, mas pode ser negociada
  // por atendimento. Mesmo espírito (e mesmo componente visual) do campo
  // de comissão do profissional em openApptModal/commissionFieldHtml: quem
  // não é Administrador só pode solicitar a alteração, que precisa ser
  // aprovada em Configurações → Aprovações antes de valer.
  var canEditParceriaSplit = !window.Approvals || Approvals.isAdmin();

  // CORTESIA (19/11/2026, decisão do João): "Valor cobrado" R$ 0,00 digitado
  // vale como ZERO — sem receita e sem comissão (comissão = % do valor), mas o
  // consumo de insumos lançado continua descontando do profissional. Antes o
  // zero caía no valor padrão do serviço (a cortesia virava receita e
  // comissão). Só o campo totalmente vazio usa o valor padrão.
  function chargedAmountFrom(input, fallback) {
    if (input && /\d/.test(input.value || "")) return Utils.moneyMaskToFloat(input);
    return fallback;
  }
  // COMISSÃO CONGELADA NA CONCLUSÃO (19/11/2026, decisão do João: "cada
  // atendimento tem sua cobrança"): grava no atendimento a % de comissão do
  // profissional e se foi Parceria NAQUELE momento — mudar depois a taxa do
  // funcionário ou o cadastro da forma de pagamento não muda mais o passado.
  function freezeCommissionFields(appt, patch, methods) {
    var hasOwn = patch.commissionPercent != null || (appt.commissionPercent != null && appt.commissionPercent !== "");
    if (!hasOwn) {
      var emp = DB.get("employees", appt.employeeId);
      patch.commissionPercent = emp ? (Number(emp.commissionRate) || 0) : 0;
    }
    patch.parceriaAtClose = isParceriaMethod(patch.paymentMethod || appt.paymentMethod, methods);
    // Concluído com atraso, em período já pago: a comissão entra no fechamento
    // em aberto (ver Utils.lateCommissionDate).
    var late = Utils.lateCommissionDate(appt);
    if (late) {
      patch.commissionDate = late;
      DB.log("Comissões", "Atendimento de " + Utils.fmtDate(appt.date) + " " + appt.time + apptLogTag(appt) + " concluído com atraso: o período já estava pago, a comissão entra no fechamento em aberto (" + Utils.fmtDate(late) + ")", { refId: appt.id });
      setTimeout(function () { Toast.show("O período de " + Utils.fmtDate(appt.date) + " já foi pago: a comissão deste atendimento entra no fechamento em aberto.", "info", 7000); }, 400);
    }
    return patch;
  }

  function isParceriaMethod(methodName, methods) {
    var pm = (methods || paymentMethods()).find(function (p) { return p.name === methodName; });
    return !!(pm && pm.isParceria);
  }

  function parceriaSplitFieldHtml(opts) {
    // opts: { id, appt, employee }
    // Reaproveita o mesmo campo `commissionPercent` já usado pela comissão
    // normal do agendamento (ver openApptModal/commissionFieldHtml) — em
    // vez de um campo paralelo, para que a % negociada da Parceria entre
    // automaticamente no cálculo de comissão/pagamento (Comissionamento),
    // sem duplicar/perder sincronismo com Utils.apptCommissionSplit.
    var currentValue = opts.appt.commissionPercent;
    var defaultRate = opts.employee ? opts.employee.commissionRate : null;
    if (canEditParceriaSplit) {
      var val = currentValue != null ? currentValue : (defaultRate != null ? defaultRate : "");
      return '<div class="form-field"><label>% do Profissional (Parceria)</label><input type="number" step="0.1" min="0" max="100" id="' + opts.id + '" placeholder="Padrão do funcionário" value="' + val + '"></div>' +
        '<div class="form-field"><div class="small text-muted" style="margin-top:26px;">O restante do valor fica com o salão.</div></div>';
    }
    var displayVal = currentValue != null ? currentValue + "%" : (defaultRate != null ? "Padrão do funcionário (" + defaultRate + "%)" : "Padrão do funcionário");
    return '<div class="form-field"><label>% do Profissional (Parceria)</label>' +
      '<input type="text" id="' + opts.id + '-display" value="' + displayVal + '" disabled>' +
      '<div class="commission-request-row" id="' + opts.id + '-req-row">' +
        '<a href="#" class="small" id="' + opts.id + '-req-link">Solicitar alteração</a>' +
        '<div class="commission-request-form" id="' + opts.id + '-req-form" style="display:none;">' +
          '<input type="number" step="0.1" min="0" max="100" id="' + opts.id + '-req-value" placeholder="Novo % (profissional)" style="max-width:140px;">' +
          '<button type="button" class="btn btn-sm btn-primary" id="' + opts.id + '-req-send">Enviar solicitação</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" id="' + opts.id + '-req-cancel">Cancelar</button>' +
        '</div>' +
      '</div></div>';
  }

  function wireParceriaSplitRequest(box, opts) {
    // opts: { id, appt, employee }
    if (canEditParceriaSplit) return;
    var link = box.querySelector("#" + opts.id + "-req-link");
    if (!link) return;
    var reqRow = box.querySelector("#" + opts.id + "-req-row");
    var form = box.querySelector("#" + opts.id + "-req-form");
    link.addEventListener("click", function (e) {
      e.preventDefault();
      link.style.display = "none";
      form.style.display = "flex";
    });
    box.querySelector("#" + opts.id + "-req-cancel").addEventListener("click", function () {
      form.style.display = "none";
      link.style.display = "";
    });
    box.querySelector("#" + opts.id + "-req-send").addEventListener("click", function () {
      var val = parseFloat(box.querySelector("#" + opts.id + "-req-value").value);
      if (isNaN(val) || val < 0 || val > 100) { Toast.show("Informe uma porcentagem válida (0 a 100)", "danger"); return; }
      var client = DB.get("clients", opts.appt.clientId);
      var current = opts.appt.commissionPercent;
      var summary = "Divisão Parceria do profissional (" + (opts.employee ? opts.employee.name : "-") + ") no atendimento de " + Utils.fmtDate(opts.appt.date) + " (" + (client ? client.name : "cliente") + "): " +
        (current != null ? current + "%" : "padrão") + " → " + val + "%";
      Approvals.request("parceria_split", summary, { appointmentId: opts.appt.id, field: "commissionPercent", requestedValue: val });
      Toast.show("Solicitação enviada para aprovação de um Administrador", "success");
      reqRow.innerHTML = '<span class="small text-muted">Solicitação enviada — aguardando aprovação.</span>';
    });
  }

  // Porcentagem do profissional a usar de fato ao concluir: o que o
  // Administrador digitou agora (se ele pode editar direto), senão o que já
  // estava salvo no agendamento, senão a comissão padrão do funcionário —
  // mesma cascata usada para a comissão normal (commissionPercent).
  function resolvedParceriaSplitPercent(box, id, appt, employee) {
    if (canEditParceriaSplit) {
      var input = box.querySelector("#" + id);
      var v = input ? parseFloat(input.value) : NaN;
      if (!isNaN(v)) return Math.max(0, Math.min(100, v));
    }
    if (appt.commissionPercent != null) return appt.commissionPercent;
    return (employee && employee.commissionRate != null) ? employee.commissionRate : 0;
  }

  var _parceriaCatId;
  function parceriaCatId() {
    if (_parceriaCatId !== undefined) return _parceriaCatId;
    var c = DB.findOne("categories", function (x) { return x.name === "Parceria" && x.type === "despesa"; });
    _parceriaCatId = c ? c.id : null;
    return _parceriaCatId;
  }

  // ---------------- Pacotes de Tratamento ----------------
  // Cadastro em Configurações → Pacotes (DB.getTreatmentPackages, guardado
  // em settings.treatmentPackages). Ao vender um pacote (1ª sessão), o
  // cliente paga o valor cheio de uma vez; nas sessões seguintes (criadas
  // uma a uma, conforme o cliente retorna), o profissional que atender
  // ganha comissão sobre o valor diluído (valor total ÷ nº de sessões) —
  // ver a seção "Concluir Atendimento" mais abaixo. Cada definição de
  // pacote (settings.treatmentPackages) tem um serviço sintético vinculado
  // (isPackageService:true) para que Comissionamento/Extrato/Relatório de
  // Vendas, que assumem appt.serviceId resolvendo para um "services" real,
  // continuem funcionando sem nenhuma alteração.
  var PACKAGE_SIZES = [
    { key: "curto", label: "Curto" },
    { key: "medio", label: "Médio" },
    { key: "longo", label: "Longo" },
    { key: "megalongo", label: "Mega Longo" }
  ];
  var _packageCatId;
  function packageCategoryId() {
    if (_packageCatId !== undefined) return _packageCatId;
    var c = DB.findOne("categories", function (x) { return x.name === "Serviços - Pacotes de Tratamento" && x.type === "receita"; });
    if (!c) {
      var cc = DB.findOne("costCenters", function (x) { return x.key === "operacional"; });
      c = DB.insert("categories", { name: "Serviços - Pacotes de Tratamento", type: "receita", costCenterId: cc ? cc.id : null, color: "#7a4fb5" });
    }
    _packageCatId = c.id;
    return _packageCatId;
  }
  // Cria (na primeira venda) ou mantém sincronizado (se o nome do pacote
  // mudar em Configurações) o serviço sintético vinculado a uma definição
  // de pacote. Esse serviço é filtrado da lista normal do combo Serviço em
  // Novo Agendamento (ver openApptModal) — reception nunca o seleciona
  // manualmente, só através do fluxo dedicado de pacotes.
  function packageServiceFor(pkgDef) {
    var name = pkgDef.name + " (Pacote)";
    var svc = DB.findOne("services", function (s) { return s.packageDefId === pkgDef.id; });
    if (!svc) {
      svc = DB.insert("services", { name: name, group: "Pacotes", categoryId: packageCategoryId(), durationMin: 60, price: 0, isPackageService: true, packageDefId: pkgDef.id });
    } else if (svc.name !== name) {
      svc = DB.update("services", svc.id, { name: name });
    }
    return svc;
  }

  // 09/09/2026: além do fluxo dedicado acima (criar o agendamento já como
  // "Sessão de um pacote já comprado"), o usuário pediu que um atendimento
  // NORMAL (avulso), já criado ou não pelo fluxo de pacotes, também consiga
  // consumir uma sessão do pacote do cliente — bastando escolher "Forma de
  // Pagamento: Pacote" na hora de concluir (ver isPackagePayMethod e o bloco
  // de pacote dentro de openConcludeSingleModal, mais abaixo). Para isso, um
  // pacote (Configurações → Pacotes) pode ter um `linkedServiceId` — o
  // serviço REAL do catálogo que ele representa (ex.: "Botox Capilar"),
  // deliberadamente separado do serviço sintético (isPackageService) usado
  // pelo fluxo dedicado, que continua existindo e funcionando sem nenhuma
  // alteração. Esta função devolve as compras de pacote do cliente que: (1)
  // são de uma definição vinculada a exatamente este serviço, e (2) ainda
  // têm sessão disponível (sessionsTotal > nº de agendamentos já
  // consumidos).
  function activePackagePurchasesForService(client, serviceId) {
    if (!client || !serviceId) return [];
    var defsById = {}; DB.getTreatmentPackages().forEach(function (d) { defsById[d.id] = d; });
    return (client.packages || []).filter(function (pp) {
      var def = defsById[pp.packageId];
      if (!def || def.linkedServiceId !== serviceId) return false;
      var remaining = (pp.sessionsTotal || 0) - (pp.appointmentIds || []).length;
      return remaining > 0;
    });
  }

  // Mesmo espírito de isParceriaMethod (ver seção Parceria abaixo): olha a
  // forma de pagamento escolhida e diz se ela está marcada como `isPackage`
  // (a forma "Pacote", seed/migrada em DB.getPaymentMethods — ver db.js).
  function isPackagePayMethod(methodName, methods) {
    var pm = (methods || paymentMethods()).find(function (p) { return p.name === methodName; });
    return !!(pm && pm.isPackage);
  }

  // ---------------- Gorjeta (profissional/assistente) ----------------
  // A pedido do usuário (09/09/2026): campo para registrar gorjeta no
  // Fechar Conta, separado da comissão (não entra no valor do serviço nem
  // na % de comissão — Utils.apptCommissionSplit nunca é tocado aqui) e
  // dividido em dois campos manuais (profissional/assistente), a critério
  // de quem está fechando a conta. Ao contrário de "Parceria"/"Comissões"
  // (categorias que já precisavam existir de antemão), a categoria
  // "Gorjetas" é criada automaticamente aqui no primeiro uso, para não
  // depender de um passo manual em Configurações antes de a funcionalidade
  // funcionar de ponta a ponta.
  var _gorjetaCatId;
  // 23/10/2026: a gorjeta é DINHEIRO QUE ENTRA no caixa do salão (o cliente
  // paga tudo ao salão) — por isso a categoria e o lançamento são de RECEITA.
  // O repasse ao profissional acontece dentro da comissão devida (ver
  // Utils.tipsForRange em comissoes.js/extrato-comissao.js), 100% e sem % do salão.
  function gorjetaCatId() {
    if (_gorjetaCatId !== undefined) return _gorjetaCatId;
    var c = DB.findOne("categories", function (x) { return x.name === "Gorjetas" && x.type === "receita"; });
    if (!c) {
      var cc = DB.findOne("costCenters", function (x) { return x.key === "operacional"; });
      c = DB.insert("categories", { name: "Gorjetas", type: "receita", costCenterId: cc ? cc.id : null, color: "#6d5efc" });
    }
    _gorjetaCatId = c.id;
    return _gorjetaCatId;
  }

  // Lança a gorjeta (se houver valor > 0) como RECEITA do salão, marcada com
  // isTip e com o funcionário que vai recebê-la: ela entra 100% na comissão
  // devida a ele (não passa por Utils.apptCommissionSplit nem por % do salão).
  function registerTip(opts) {
    // opts: { amount, employeeId, employeeLabel, appt, service, client, payMethod, costCenter }
    if (!opts.amount || opts.amount <= 0 || !opts.employeeId) return;
    if (Utils.isRenter(opts.employeeId)) return; // sala alugada: a gorjeta é direto dele
    DB.insert("transactions", {
      type: "receita",
      description: "Gorjeta - " + opts.employeeLabel + " - " + (opts.service ? opts.service.name : "Atendimento") + " - " + opts.client.name,
      amount: round2(opts.amount), date: opts.appt.date, categoryId: gorjetaCatId(),
      costCenterId: opts.costCenter ? opts.costCenter.id : null, paymentMethod: opts.payMethod, status: "pago",
      employeeId: opts.employeeId, clientId: opts.client.id, appointmentId: opts.appt.id, reconciled: false, isTip: true
    });
  }

  function tipFieldsHtml(prefix, hasAssistant) {
    return '<div class="form-grid" style="margin-top:8px;">' +
      '<div class="form-field"><label>Gorjeta do Profissional (R$)</label><input type="text" id="' + prefix + '-tip-emp" placeholder="0,00"></div>' +
      (hasAssistant ? '<div class="form-field"><label>Gorjeta do Assistente (R$)</label><input type="text" id="' + prefix + '-tip-asst" placeholder="0,00"></div>' : '') +
      '</div>';
  }

  // Parcelas do Cartão de Crédito (20/09/2026, a pedido do usuário): até
  // aqui, "Concluir Atendimento"/"Fechar Conta" perguntavam a Forma de
  // Pagamento mas nunca quantas vezes o cliente parcelou no crédito — sem
  // isso, Maquininhas não tinha como saber qual taxa da Tabela de
  // Parcelamento (cadastrada por maquininha, 2x a 18x) usar no fechamento, e
  // caía sempre na taxa "à vista", subestimando o quanto é descontado de
  // verdade. Mesmo rótulo/opções 1x–12x já usados em Financeiro → Novo
  // Lançamento (ver #tm-installments em financeiro.js) — mantém o app
  // consistente em como parcelamento é perguntado e mostrado.
  function installmentsFieldHtml(prefix) {
    return '<div class="form-field" id="' + prefix + '-installments-field" style="display:none;"><label>Parcelas</label><select id="' + prefix + '-installments">' +
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (n) { return '<option value="' + n + '">' + n + 'x' + (n === 1 ? " (à vista)" : "") + '</option>'; }).join("") +
      '</select></div>';
  }

  // Liga o campo acima a um <select> de Forma de Pagamento: só aparece
  // (e só entra no lançamento) quando o valor selecionado é exatamente
  // "Cartão de Crédito" — mesma checagem por nome já usada em financeiro.js,
  // já que parcelamento não se aplica às demais formas (Pix, Débito,
  // Dinheiro, Parceria, Pacote). `getInstallments()` devolve null fora do
  // crédito, para o lançamento não gravar um número de parcelas que não
  // significa nada.
  function wireInstallmentsField(box, prefix, paySelect) {
    var field = box.querySelector("#" + prefix + "-installments-field");
    var select = box.querySelector("#" + prefix + "-installments");
    function isCredit() { return paySelect.value === "Cartão de Crédito"; }
    function sync() {
      field.style.display = isCredit() ? "" : "none";
      if (!isCredit()) select.value = "1";
    }
    paySelect.addEventListener("change", sync);
    sync();
    return { getInstallments: function () { return isCredit() ? (parseInt(select.value, 10) || 1) : null; } };
  }

  // Detalhamento da taxa da maquininha (20/09/2026, a pedido do usuário; taxa
  // do Pix removida em 23/09/2026 — ver comentário do feeRateFor abaixo): ao
  // lado da Forma de Pagamento/Parcelas, mostra ao vivo quanto está sendo
  // cobrado do cliente, a taxa da maquininha aplicada, quanto ela desconta em
  // R$ e o valor líquido que o salão de fato recebe — só aparece quando a
  // Forma de Pagamento é uma das que realmente passam por maquininha (Cartão
  // de Crédito, Cartão de Débito; Dinheiro/Pix/Parceria/Pacote não têm taxa —
  // Pix cai direto na conta do salão, sem passar por maquininha nenhuma).
  // A taxa usada é a mesma lógica já usada em Maquininhas → estimativa do
  // período (ver creditRateForInstallments em maquininhas.js): taxa exata da
  // parcela cadastrada na Tabela de Parcelamento quando existe, senão a taxa
  // "à vista", sempre pela MÉDIA das maquininhas ativas (não há, aqui, um
  // seletor de qual maquininha foi usada nesta venda específica — mesmo
  // critério "média" que Maquininhas usa por padrão). Duplicada aqui (em vez
  // de reaproveitada de maquininhas.js) porque aquele arquivo é uma IIFE que
  // não expõe nada globalmente.
  function activeCardMachines() {
    return DB.all("cardMachines").filter(function (m) { return m.active !== false; });
  }
  // machineId (20/09/2026, continuação, a pedido do usuário — "deve
  // aparecer a opção para escolher qual maquininha está sendo usada, uma
  // vez que cada maquininha tem sua taxa"): opcional; quando informado
  // (uma maquininha específica escolhida no seletor abaixo), usa a taxa
  // EXATA daquela maquininha em vez da média das ativas.
  //
  // Pix removido do cálculo de taxa (23/09/2026, a pedido do usuário —
  // "Pagamento de pix é direto para conta sempre, não tem cobrança de taxa.
  // Deixe cobrança de taxa somente no crédito e débito conforme tabela de
  // cada maquina"): Pix cai direto na conta do salão, sem passar por
  // maquininha — não tem taxa nenhuma, sempre. Esta função agora só se
  // aplica a Cartão de Crédito/Débito; para qualquer outra forma de
  // pagamento (incluindo Pix) devolve null, e quem chama esconde o
  // detalhamento/seletor de maquininha por completo (mesmo tratamento que
  // Dinheiro/Parceria/Pacote já tinham).
  // 16/12/2026: Pix volta a ter taxa QUANDO a maquininha escolhida cobra Pix
  // (ex.: PagBank 0,99% — sexta e sábado). Sem maquininha escolhida, Pix
  // continua sem taxa.
  function feeRateFor(payMethod, installments, machineId, dateIso) {
    var day = dateIso || Utils.todayISO(); // taxa vigente no dia do atendimento
    if (payMethod === "Pix") {
      var pm = machineId ? Utils.machineRatesAt(DB.get("cardMachines", machineId), day) : null;
      return pm && Number(pm.feePixPercent) > 0 ? Number(pm.feePixPercent) : null;
    }
    if (payMethod !== "Cartão de Crédito" && payMethod !== "Cartão de Débito") return null;
    function rateOf(m) {
      m = Utils.machineRatesAt(m, day);
      if (payMethod === "Cartão de Crédito") {
        var table = m.installmentFeesCredit || {};
        var v = (installments && installments > 1) ? table[String(installments)] : undefined;
        var base = (v !== undefined && v !== null && v !== "") ? v : (m.feeCreditPercent || 0);
        return base + (m.otherTaxesPercent || 0);
      }
      return (m.feeDebitPercent || 0) + (m.otherTaxesPercent || 0); // Cartão de Débito
    }
    if (machineId) {
      var picked = DB.get("cardMachines", machineId);
      if (picked) return rateOf(picked);
    }
    var active = activeCardMachines();
    if (!active.length) return null;
    var total = active.reduce(function (s, m) { return s + rateOf(m); }, 0);
    return total / active.length;
  }
  // Seletor "Maquininha" (20/09/2026, continuação, a pedido do usuário):
  // por padrão o detalhamento abaixo usa a MÉDIA das maquininhas ativas
  // (não há como saber qual foi usada de fato) — este campo deixa escolher
  // qual maquininha específica processou esta venda, tanto para a taxa
  // exata aparecer no detalhamento quanto para o lançamento gravar
  // `cardMachineId` (ver uso mais abaixo), permitindo que o fechamento de
  // Maquininhas também use o valor exato em vez de estimar pela média
  // sempre que a maquininha da venda for conhecida (ver maquininhas.js).
  // Deixar em "Média das maquininhas ativas" (valor vazio) mantém o
  // comportamento de antes.
  // 16/12/2026: com `dateIso`, já vem marcada a maquininha do dia da semana
  // (Maquininhas → Maquininha por Dia da Semana), se houver.
  function weekdayMachineId(dateIso) {
    var sc = Utils.cardMachineSchedule ? Utils.cardMachineSchedule() : null;
    if (!sc || !dateIso || (sc.from && dateIso < sc.from)) return "";
    var id = sc.days[String(new Date(dateIso + "T12:00:00").getDay())] || "";
    return id && activeCardMachines().some(function (m) { return m.id === id; }) ? id : "";
  }
  function machineSelectFieldHtml(prefix, dateIso) {
    var active = activeCardMachines();
    var pre = weekdayMachineId(dateIso);
    var options = '<option value="">Média das maquininhas ativas</option>' +
      active.map(function (m) { return '<option value="' + m.id + '"' + (m.id === pre ? " selected" : "") + '>' + Utils.escapeHtml(m.name) + '</option>'; }).join("");
    return '<div class="form-field" id="' + prefix + '-machine-field" style="display:none;"><label>Maquininha</label><select id="' + prefix + '-machine">' + options + '</select></div>';
  }
  // "Quem paga a taxa" (23/09/2026, a pedido do usuário): "O parcelamento
  // até 3x, a cobrança de taxa é descontada do salão, a partir de 3x pra
  // cima, deixe opcional a cobrança de taxa para o cliente". Ou seja: em
  // Cartão de Crédito 1x/2x a taxa sempre desconta do salão, sem opção (como
  // já era); a partir de 3x (inclusive) até 12x, aparece este seletor,
  // deixando escolher se quem paga a taxa é o Salão (padrão, mesmo
  // comportamento de sempre) ou o Cliente (a taxa é repassada a ele — ver
  // wireFeeBreakdown abaixo para como isso muda o detalhamento). Não se
  // aplica a Débito (não tem parcelamento) nem a Pix (nunca tem taxa).
  var FEE_PAYER_OPTIONAL_FROM_INSTALLMENTS = 3;
  // 16/12/2026 (pedido do João): virou uma caixa de marcar, disponível em
  // qualquer pagamento com taxa (débito, crédito de qualquer parcela, Pix na
  // maquininha que cobra). Marcada = a taxa é cobrada do CLIENTE; desmarcada
  // = o salão paga (padrão).
  function feePayerFieldHtml(prefix) {
    return '<div class="form-field" id="' + prefix + '-payer-field" style="display:none;align-self:end;">' +
      '<label class="flex items-center gap-8" style="cursor:pointer;font-weight:600;"><input type="checkbox" id="' + prefix + '-payer" style="width:auto;"> <span>Taxa da maquininha cobrada do cliente</span></label></div>';
  }
  function feeBreakdownHtml(prefix) {
    return '<div class="form-field full" id="' + prefix + '-fee-breakdown" style="display:none;">' +
      '<div style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:10px 12px;background:var(--gray-50);font-size:13px;">' +
        '<div class="flex items-center justify-between"><span id="' + prefix + '-fee-amount-label">Valor cobrado do cliente</span><strong id="' + prefix + '-fee-amount">R$ 0,00</strong></div>' +
        '<div class="flex items-center justify-between" style="margin-top:4px;"><span>Taxa da maquininha (<span id="' + prefix + '-fee-rate">0%</span>)</span><strong id="' + prefix + '-fee-discount" style="color:#dc2626;">- R$ 0,00</strong></div>' +
        '<div class="flex items-center justify-between" id="' + prefix + '-fee-total-row" style="display:none;border-top:1px dashed var(--border-color);margin-top:6px;padding-top:6px;"><span>Total cobrado do cliente (com taxa)</span><strong id="' + prefix + '-fee-total">R$ 0,00</strong></div>' +
        '<div class="flex items-center justify-between" style="border-top:1px dashed var(--border-color);margin-top:6px;padding-top:6px;"><span>Valor líquido que o salão recebe</span><strong id="' + prefix + '-fee-net">R$ 0,00</strong></div>' +
      '</div>' +
    '</div>';
  }
  // getAmount: função que devolve o valor cobrado atual (lida no momento do
  // sync, não travada num valor fixo) — no "Concluir Atendimento" é o campo
  // Valor Cobrado; no "Fechar Conta" é o Total somado de todos os itens.
  function wireFeeBreakdown(box, prefix, paySelect, installmentsCtrl, getAmount, dateIso) {
    var wrap = box.querySelector("#" + prefix + "-fee-breakdown");
    var machineField = box.querySelector("#" + prefix + "-machine-field");
    var machineSelect = box.querySelector("#" + prefix + "-machine");
    var payerField = box.querySelector("#" + prefix + "-payer-field");
    var payerSelect = box.querySelector("#" + prefix + "-payer");
    var elAmountLabel = box.querySelector("#" + prefix + "-fee-amount-label");
    var elAmount = box.querySelector("#" + prefix + "-fee-amount");
    var elRate = box.querySelector("#" + prefix + "-fee-rate");
    var elDiscount = box.querySelector("#" + prefix + "-fee-discount");
    var elTotalRow = box.querySelector("#" + prefix + "-fee-total-row");
    var elTotal = box.querySelector("#" + prefix + "-fee-total");
    var elNet = box.querySelector("#" + prefix + "-fee-net");
    // Só é elegível para a opção "Cliente" quando o campo está visível
    // (Cartão de Crédito, 3x ou mais) — fora disso, mesmo que o <select>
    // ainda guarde "cliente" de uma seleção anterior, o padrão "salao" vale.
    function payerIsClient() {
      return !!(payerField && payerField.style.display !== "none" && payerSelect && payerSelect.checked);
    }
    function sync() {
      var machineId = machineSelect ? machineSelect.value : "";
      var installments = installmentsCtrl.getInstallments();
      var rate = feeRateFor(paySelect.value, installments, machineId, dateIso);
      if (rate === null) {
        wrap.style.display = "none";
        if (machineField) machineField.style.display = "none";
        if (payerField) payerField.style.display = "none";
        return;
      }
      if (machineField) machineField.style.display = "";
      if (payerField) payerField.style.display = "";
      var amount = getAmount() || 0;
      var fee = round2(amount * rate / 100);
      var clientPays = payerIsClient();
      elAmountLabel.textContent = clientPays ? "Valor do serviço" : "Valor cobrado do cliente";
      elAmount.textContent = Utils.fmtMoney(amount);
      elRate.textContent = rate.toFixed(2) + "%";
      if (clientPays) {
        // Cliente absorve a taxa: ela é somada ao que ele paga no cartão
        // (mostrado em "Total cobrado do cliente"), e o salão recebe o
        // valor cheio do serviço, sem nenhum desconto.
        elDiscount.textContent = "+ " + Utils.fmtMoney(fee);
        elDiscount.style.color = "#16a34a";
        elTotalRow.style.display = "";
        elTotal.textContent = Utils.fmtMoney(round2(amount + fee));
        elNet.textContent = Utils.fmtMoney(amount);
      } else {
        elDiscount.textContent = "- " + Utils.fmtMoney(fee);
        elDiscount.style.color = "#dc2626";
        elTotalRow.style.display = "none";
        elNet.textContent = Utils.fmtMoney(round2(amount - fee));
      }
      wrap.style.display = "";
    }
    return {
      sync: sync,
      getMachineId: function () {
        var pm = paySelect.value;
        if (pm !== "Cartão de Crédito" && pm !== "Cartão de Débito" && pm !== "Pix") return null;
        return (machineSelect && machineSelect.value) ? machineSelect.value : null;
      },
      // feePaidBy (23/09/2026): só grava "cliente" quando o campo estava
      // elegível/visível E o usuário escolheu essa opção; senão devolve
      // null (não grava nada), mesma convenção de getMachineId — ausência
      // do campo no lançamento significa "salão paga", o padrão de sempre.
      getFeePaidBy: function () { return payerIsClient() ? "cliente" : null; }
    };
  }

  // ---------------- Pagamento em mais de uma forma (16/12/2026) ----------------
  // Pedido do João: "criar a opção de pagar com 2 ou mais formas de
  // pagamento, se a pessoa quiser usar 2 cartões ou pagar de outra forma".
  // A forma escolhida no campo "Forma de Pagamento" é a PRIMEIRA; aqui se
  // acrescentam as outras (forma, valor, parcelas, maquininha e se a taxa é
  // do cliente). A primeira fica com o restante (total − outras). Cada forma
  // vira um lançamento de receita próprio, ligado ao mesmo atendimento — por
  // isso a taxa de cada cartão/Pix é calculada certa (e entra no desconto de
  // taxas do profissional, quando houver).
  function splitPaymentHtml(prefix) {
    return '<div class="form-field full" id="' + prefix + '-split-wrap">' +
      '<label class="flex items-center gap-8" style="cursor:pointer;font-weight:600;"><input type="checkbox" id="' + prefix + '-split-on" style="width:auto;"> <span>Pagar com mais de uma forma (ex.: 2 cartões, cartão + Pix)</span></label>' +
      '<div id="' + prefix + '-split-box" style="display:none;margin-top:8px;">' +
        '<div class="small mb-8" id="' + prefix + '-split-main"></div>' +
        '<div id="' + prefix + '-split-rows"></div>' +
        '<button type="button" class="btn btn-sm btn-outline" id="' + prefix + '-split-add"><i class="fa-solid fa-plus"></i> Adicionar outra forma</button>' +
      '</div></div>';
  }
  function wireSplitPayments(box, prefix, methods, dateIso, getTotal, onChange) {
    var on = box.querySelector("#" + prefix + "-split-on");
    var wrap = box.querySelector("#" + prefix + "-split-wrap");
    var panel = box.querySelector("#" + prefix + "-split-box");
    var rowsEl = box.querySelector("#" + prefix + "-split-rows");
    var mainEl = box.querySelector("#" + prefix + "-split-main");
    var payable = methods.filter(function (p) { return !p.isParceria && !p.isPackage; });
    var pre = weekdayMachineId(dateIso);
    var machines = activeCardMachines();
    function rowHtml() {
      return '<div class="split-row" style="border:1px dashed var(--border-color);border-radius:8px;padding:8px 10px;margin-bottom:8px;"><div class="form-grid">' +
        '<div class="form-field"><label>Forma</label><select class="sp-method">' + payable.map(function (p) { return '<option value="' + Utils.escapeHtml(p.name) + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("") + '</select></div>' +
        '<div class="form-field"><label>Valor (R$)</label><input type="text" class="sp-amount" inputmode="decimal"></div>' +
        '<div class="form-field sp-inst-f" style="display:none;"><label>Parcelas</label><select class="sp-inst">' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (n) { return '<option value="' + n + '">' + n + 'x' + (n === 1 ? " (à vista)" : "") + '</option>'; }).join("") + '</select></div>' +
        '<div class="form-field sp-mach-f" style="display:none;"><label>Maquininha</label><select class="sp-mach"><option value="">Média das maquininhas ativas</option>' + machines.map(function (m) { return '<option value="' + m.id + '"' + (m.id === pre ? " selected" : "") + '>' + Utils.escapeHtml(m.name) + '</option>'; }).join("") + '</select></div>' +
        '<div class="form-field sp-payer-f" style="display:none;align-self:end;"><label class="flex items-center gap-8" style="cursor:pointer;"><input type="checkbox" class="sp-payer" style="width:auto;"> <span>Taxa cobrada do cliente</span></label></div>' +
        '<div class="form-field" style="align-self:end;"><button type="button" class="btn btn-sm btn-ghost sp-del"><i class="fa-solid fa-trash"></i> Remover</button></div>' +
        '</div><div class="small text-muted sp-fee"></div></div>';
    }
    function rowData(row) {
      var method = row.querySelector(".sp-method").value;
      var isCredit = method === "Cartão de Crédito";
      var usesMachine = isCredit || method === "Cartão de Débito" || method === "Pix";
      var inst = isCredit ? (parseInt(row.querySelector(".sp-inst").value, 10) || 1) : null;
      var machineId = usesMachine ? (row.querySelector(".sp-mach").value || null) : null;
      var rate = feeRateFor(method, inst, machineId, dateIso);
      var payerVisible = rate !== null;
      return {
        method: method, amount: round2(Utils.moneyMaskToFloat(row.querySelector(".sp-amount")) || 0),
        installments: inst, machineId: machineId, rate: rate,
        feePaidBy: payerVisible && row.querySelector(".sp-payer").checked ? "cliente" : null,
        isCredit: isCredit, usesMachine: usesMachine, payerVisible: payerVisible
      };
    }
    function syncRow(row) {
      var d = rowData(row);
      row.querySelector(".sp-inst-f").style.display = d.isCredit ? "" : "none";
      row.querySelector(".sp-mach-f").style.display = d.usesMachine ? "" : "none";
      row.querySelector(".sp-payer-f").style.display = d.payerVisible ? "" : "none";
      var feeEl = row.querySelector(".sp-fee");
      if (d.rate === null || !(d.amount > 0)) { feeEl.textContent = ""; return; }
      var fee = round2(d.amount * d.rate / 100);
      feeEl.textContent = "Taxa da maquininha " + d.rate.toFixed(2) + "% = " + Utils.fmtMoney(fee) + (d.feePaidBy ? " (cobrada do cliente: total no cartão " + Utils.fmtMoney(round2(d.amount + fee)) + ")" : " (paga pelo salão)");
    }
    function rows() { return Utils.qsa(".split-row", rowsEl); }
    function sum() { return on.checked ? round2(rows().reduce(function (s, r) { return s + rowData(r).amount; }, 0)) : 0; }
    function refresh() {
      var total = getTotal() || 0, extra = sum(), first = round2(total - extra);
      if (!on.checked) { mainEl.innerHTML = ""; }
      else if (first < -0.004) mainEl.innerHTML = '<span class="text-danger"><i class="fa-solid fa-triangle-exclamation"></i> As outras formas somam ' + Utils.fmtMoney(extra) + ', mais que o total a receber (' + Utils.fmtMoney(total) + ').</span>';
      else mainEl.innerHTML = '<i class="fa-solid fa-circle-info"></i> Na forma de pagamento escolhida acima: <b>' + Utils.fmtMoney(Math.max(0, first)) + '</b> · nas outras formas abaixo: <b>' + Utils.fmtMoney(extra) + '</b> · total ' + Utils.fmtMoney(total);
      if (onChange) onChange();
    }
    function addRow() {
      rowsEl.insertAdjacentHTML("beforeend", rowHtml());
      var row = rowsEl.lastElementChild;
      var remaining = Math.max(0, round2((getTotal() || 0) - sum()));
      Utils.wireMoneyMask(row.querySelector(".sp-amount"), rows().length === 1 ? round2(remaining / 2) : 0);
      ["change", "input"].forEach(function (ev) { row.addEventListener(ev, function () { syncRow(row); refresh(); }); });
      row.querySelector(".sp-del").addEventListener("click", function () { row.remove(); if (!rows().length) on.checked = false; panel.style.display = on.checked ? "" : "none"; refresh(); });
      syncRow(row);
    }
    on.addEventListener("change", function () {
      panel.style.display = on.checked ? "" : "none";
      if (on.checked && !rows().length) addRow();
      refresh();
    });
    box.querySelector("#" + prefix + "-split-add").addEventListener("click", function () { addRow(); refresh(); });
    return {
      sum: sum,
      refresh: refresh,
      isOn: function () { return on.checked && rows().length > 0; },
      getExtras: function () {
        if (!on.checked) return [];
        return rows().map(rowData).map(function (d) {
          return { method: d.method, amount: d.amount, installments: d.installments, machineId: d.machineId, feePaidBy: d.feePaidBy };
        });
      },
      setVisible: function (v) { wrap.style.display = v ? "" : "none"; if (!v && on.checked) { on.checked = false; panel.style.display = "none"; refresh(); } }
    };
  }
  // Divide o valor de cada forma extra entre os atendimentos de um Fechar
  // Conta, na proporção do que cada um tem a receber (a última linha fica
  // com o arredondamento).
  function allocateSplitExtras(extras, lineCharges) {
    var total = lineCharges.reduce(function (s, v) { return s + Math.max(0, v); }, 0);
    var shares = lineCharges.map(function () { return []; });
    var idxs = lineCharges.map(function (v, i) { return i; }).filter(function (i) { return lineCharges[i] > 0.004; });
    if (!idxs.length || total <= 0) return shares;
    extras.forEach(function (e) {
      var remaining = e.amount;
      idxs.forEach(function (i, k) {
        var part = k === idxs.length - 1 ? round2(remaining) : round2(e.amount * lineCharges[i] / total);
        remaining = round2(remaining - part);
        if (part > 0.004) shares[i].push(Object.assign({}, e, { amount: part }));
      });
    });
    return shares;
  }
  function splitTxnFrom(base, e, idx, count) {
    return Object.assign({}, base, {
      description: base.description + " (pagamento " + (idx + 2) + " de " + count + ")",
      amount: e.amount, paymentMethod: e.method, installments: e.installments || null,
      cardMachineId: e.machineId || null, feePaidBy: e.feePaidBy || null
    });
  }

  // ---------------- Crédito do cliente ----------------
  // A pedido do usuário (09/09/2026): quando o cliente paga a mais que o
  // devido no Fechar Conta, a diferença vira crédito (client.creditBalance)
  // para usar num próximo atendimento; quando o valor recebido é menor que
  // o devido, quem está fechando a conta escolhe entre completar com outra
  // forma de pagamento ou gerar uma pendência (o cliente fica com saldo
  // negativo). client.creditBalance positivo = crédito a favor do cliente;
  // negativo = pendência (cliente deve para o salão). client.creditHistory
  // guarda um log simples de cada movimentação, para dar transparência
  // (ver Clientes → Histórico).
  function clientCredit(client) { return (client && client.creditBalance) || 0; }

  // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em tempo
  // real"): esta função já tinha o cuidado de reler `DB.get` antes de
  // gravar (comentário original), mas DB.get só lê o CACHE LOCAL desta
  // aba — nunca o servidor — então isso não protegia contra outra
  // recepção concluindo/lançando crédito para o MESMO cliente quase ao
  // mesmo tempo (ex.: cliente com dois atendimentos no mesmo dia,
  // atendidos por pessoas diferentes). Trocado por DB.mergeRecordUpdate:
  // busca o registro mais recente direto do SERVIDOR e recalcula
  // creditHistory/creditBalance juntos, numa única gravação — então nunca
  // apaga um crédito/pendência que outra recepção acabou de lançar para
  // esse cliente. (Usar os DOIS campos numa única chamada, em vez de dois
  // DB.mergeFieldUpdate separados, evita também um segundo tipo de
  // corrida: se este mesmo Fechar Conta chamar applyCreditChange duas
  // vezes seguidas — ex.: usa crédito existente E ainda assim paga a mais
  // — duas gravações remotas separadas por campo poderiam se atropelar
  // entre si; combinadas numa só, cada chamada sempre parte do registro
  // mais fresco disponível pra ela.)
  function applyCreditChange(client, delta, note, appt) {
    if (!delta) return;
    var entry = { date: appt ? appt.date : Utils.todayISO(), delta: round2(delta), note: note, appointmentId: appt ? appt.id : null };
    DB.mergeRecordUpdate("clients", client.id, function (fresh) {
      return {
        creditHistory: (fresh.creditHistory || []).concat([entry]),
        creditBalance: round2((fresh.creditBalance || 0) + delta)
      };
    });
  }

  // Bloco de "Valor Recebido"/crédito, reaproveitado pelos dois modais de
  // Fechar Conta (único e consolidado). `prefix` distingue os ids de cada
  // instância (ex.: "cc" no modal único, "ccg" no consolidado).
  function reconciliationHtml(prefix, client) {
    var credit = clientCredit(client);
    var banner = "";
    if (credit > 0) {
      banner = '<div id="' + prefix + '-credit-box" style="background:#eef7f0;border:1px solid #bfe3c8;border-radius:8px;padding:10px 12px;margin:12px 0;">' +
        '<label class="flex items-center gap-8" style="cursor:pointer;font-weight:600;"><input type="checkbox" id="' + prefix + '-use-credit"> <span>Cliente tem ' + Utils.fmtMoney(credit) + ' em crédito. Usar neste atendimento?</span></label>' +
        '<div id="' + prefix + '-credit-amt-wrap" style="display:none;margin-top:8px;max-width:200px;"><label class="small">Valor de crédito a usar (R$)</label><input type="text" id="' + prefix + '-credit-amt"></div>' +
        '</div>';
    } else if (credit < 0) {
      banner = '<div class="small text-muted" style="margin:10px 0;"><i class="fa-solid fa-circle-info"></i> Cliente está com pendência de ' + Utils.fmtMoney(Math.abs(credit)) + ' de atendimento(s) anterior(es).</div>';
    }
    return '<div id="' + prefix + '-recon-wrap">' + banner +
      '<div class="form-grid">' +
        '<div class="form-field"><label>A Receber (R$)</label><input type="text" id="' + prefix + '-toreceive" disabled></div>' +
        '<div class="form-field"><label>Valor Recebido (R$)</label><input type="text" id="' + prefix + '-received"></div>' +
      '</div>' +
      '<div id="' + prefix + '-recon-note" class="small" style="margin:2px 0 8px;min-height:18px;"></div>' +
      '<div id="' + prefix + '-shortfall-block" style="display:none;background:#fdf3ea;border:1px solid #f0d4b0;border-radius:8px;padding:10px 12px;margin-bottom:10px;">' +
        '<div class="small" style="margin-bottom:8px;font-weight:600;">Faltaram <span id="' + prefix + '-shortfall-amt"></span> — como resolver?</div>' +
        '<label class="flex items-center gap-8" style="cursor:pointer;margin-bottom:6px;"><input type="radio" name="' + prefix + '-shortfall-choice" value="outra_forma" checked> <span>Cliente paga a diferença agora, em outra forma de pagamento</span></label>' +
        '<div style="margin:4px 0 10px 26px;max-width:240px;"><select id="' + prefix + '-shortfall-pay"></select></div>' +
        '<label class="flex items-center gap-8" style="cursor:pointer;"><input type="radio" name="' + prefix + '-shortfall-choice" value="pendencia"> <span>Gerar pendência (cliente fica devendo a diferença)</span></label>' +
        (credit > 0 ? '<div class="small text-muted" style="margin-top:8px;">Dica: para descontar do crédito do cliente, marque "Usar crédito" acima em vez de escolher aqui.</div>' : '') +
      '</div>' +
    '</div>';
  }

  // Liga os eventos do bloco acima. `methods` = paymentMethods() (para
  // popular o select da forma de pagamento alternativa). `getTotal` = função
  // que devolve o total (R$) devido agora, já considerando Parceria (nesse
  // caso deve devolver 0). `isActive` = função que diz se a reconciliação
  // vale para o modo de pagamento atual (false quando Parceria, que não
  // cobra do cliente e portanto não gera nem consome crédito).
  function wireReconciliation(box, prefix, client, methods, getTotal, isActive) {
    var creditAvail = clientCredit(client);
    var wrap = box.querySelector("#" + prefix + "-recon-wrap");
    var useCreditChk = box.querySelector("#" + prefix + "-use-credit");
    var creditAmtWrap = box.querySelector("#" + prefix + "-credit-amt-wrap");
    var creditAmtInput = box.querySelector("#" + prefix + "-credit-amt");
    var toReceiveInput = box.querySelector("#" + prefix + "-toreceive");
    var receivedInput = box.querySelector("#" + prefix + "-received");
    var noteEl = box.querySelector("#" + prefix + "-recon-note");
    var shortfallBlock = box.querySelector("#" + prefix + "-shortfall-block");
    var shortfallAmtEl = box.querySelector("#" + prefix + "-shortfall-amt");
    var shortfallPaySelect = box.querySelector("#" + prefix + "-shortfall-pay");
    var receivedTouched = false;

    if (shortfallPaySelect) {
      shortfallPaySelect.innerHTML = methods.map(function (p) { return '<option value="' + Utils.escapeHtml(p.name) + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("");
    }
    if (creditAmtInput) Utils.wireMoneyMask(creditAmtInput, 0);
    Utils.wireMoneyMask(receivedInput, 0);

    function creditToUse() {
      if (!useCreditChk || !useCreditChk.checked) return 0;
      var v = Utils.moneyMaskToFloat(creditAmtInput) || 0;
      return round2(Math.max(0, Math.min(v, creditAvail, getTotal())));
    }

    function toReceive() { return round2(Math.max(0, getTotal() - creditToUse())); }

    function evalDiff() {
      var a = toReceive();
      // Sem fallback "|| a" aqui de propósito: o campo já foi preenchido com
      // o valor padrão por recompute() antes de o usuário digitar qualquer
      // coisa, então ler direto reflete tanto o padrão quanto um "0,00"
      // digitado de propósito (cliente que não pagou nada na hora).
      var r = Utils.moneyMaskToFloat(receivedInput);
      var diff = round2(r - a);
      if (diff > 0.004) {
        noteEl.innerHTML = '<span style="color:#1baf7a;"><i class="fa-solid fa-circle-info"></i> Cliente está pagando ' + Utils.fmtMoney(diff) + ' a mais — vai virar crédito para o próximo atendimento.</span>';
        shortfallBlock.style.display = "none";
      } else if (diff < -0.004) {
        noteEl.innerHTML = "";
        shortfallBlock.style.display = "";
        shortfallAmtEl.textContent = Utils.fmtMoney(Math.abs(diff));
      } else {
        noteEl.innerHTML = "";
        shortfallBlock.style.display = "none";
      }
    }

    function recompute() {
      var a = toReceive();
      Utils.setMoneyMaskValue(toReceiveInput, a);
      if (!receivedTouched) Utils.setMoneyMaskValue(receivedInput, a);
      evalDiff();
    }

    if (useCreditChk) {
      useCreditChk.addEventListener("change", function () {
        creditAmtWrap.style.display = useCreditChk.checked ? "" : "none";
        if (useCreditChk.checked) Utils.setMoneyMaskValue(creditAmtInput, round2(Math.min(creditAvail, getTotal())));
        recompute();
      });
    }
    if (creditAmtInput) creditAmtInput.addEventListener("input", recompute);
    receivedInput.addEventListener("input", function () { receivedTouched = true; evalDiff(); });

    recompute();

    return {
      refresh: recompute,
      resolve: function () {
        if (!isActive()) return { creditToUse: 0, received: 0, toReceive: 0, diff: 0 };
        var a = toReceive();
        var r = Utils.moneyMaskToFloat(receivedInput);
        var diff = round2(r - a);
        var result = { creditToUse: creditToUse(), received: r, toReceive: a, diff: diff };
        if (diff < -0.004) {
          var checked = box.querySelector('input[name="' + prefix + '-shortfall-choice"]:checked');
          result.shortfallChoice = checked ? checked.value : "outra_forma";
          if (result.shortfallChoice === "outra_forma") result.shortfallPayMethod = shortfallPaySelect.value;
        }
        return result;
      },
      setVisible: function (visible) { if (wrap) wrap.style.display = visible ? "" : "none"; }
    };
  }

  // ---------------- Conclusão de sessão de pacote (2ª sessão em diante) ----------------
  // O dinheiro do pacote inteiro já foi cobrado do cliente na venda (1ª
  // sessão — ver isPackageSale dentro de openConcludeSingleModal). Aqui não
  // há nada para cobrar nem reconciliar: só gorjeta (opcional) e
  // insumos/produtos (opcional, mesmo padrão de openAddInsumoModal).
  // appt.price já é o valor diluído certo, gravado desde a criação da
  // sessão (ver openApptModal) — a comissão desta sessão é calculada
  // automaticamente pelo motor padrão (Utils.apptCommissionSplit /
  // comissoes.js), sem nenhum cálculo de comissão extra aqui.
  function openConcludePackageSessionModal(appt) {
    var service = DB.get("services", appt.serviceId);
    var client = DB.get("clients", appt.clientId);
    var employee = DB.get("employees", appt.employeeId);
    var costCenter = DB.findOne("costCenters", function (c) { return c.key === "operacional"; });
    var comercialCc = DB.findOne("costCenters", function (c) { return c.key === "comercial"; });
    var revendaCat = DB.findOne("categories", function (c) { return c.name === "Venda de Produtos"; });
    var methods = paymentMethods();
    var hasAssistant = !!appt.assistantId;
    var assistant = hasAssistant ? DB.get("employees", appt.assistantId) : null;
    var packagePurchase = (client && client.packages || []).find(function (pp) { return pp.id === appt.packagePurchaseId; });

    var body = '<div class="form-grid">' +
      '<div class="form-field full"><div style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px;background:var(--gray-50);font-size:13px;">' +
        'Sessão ' + appt.packageSessionIndex + ' de ' + (packagePurchase ? packagePurchase.sessionsTotal : "?") + ' do pacote "' + (packagePurchase ? Utils.escapeHtml(packagePurchase.packageName) + " (" + Utils.escapeHtml(packagePurchase.sizeLabel) + ")" : "") + '". ' +
        'O valor já foi cobrado do cliente na venda do pacote — nada a cobrar nesta sessão. ' + Utils.escapeHtml(employee ? employee.name : "O profissional") + ' recebe comissão sobre o valor diluído desta sessão (' + Utils.fmtMoney(appt.price) + ').' +
      '</div></div>' +
      '</div>' +
      tipFieldsHtml("ps", hasAssistant) +
      '<div class="divider" style="margin:14px 0;"></div>' +
      '<div class="flex items-center justify-between mb-8">' +
        '<label style="font-weight:600;">Insumos / Produtos (opcional)</label>' +
        '<button type="button" class="btn btn-sm btn-outline" id="ps-add-insumo"><i class="fa-solid fa-plus"></i> Adicionar item</button>' +
      '</div>' +
      '<div id="ps-insumo-rows"></div>' +
      '<div class="small text-muted mb-16">Consumo interno divide o custo com ' + Utils.escapeHtml(employee ? employee.name : "o profissional") + ' (percentual ajustável em cada item). "Levado pelo cliente" gera uma venda normal (usa a forma de pagamento abaixo).</div>' +
      '<div class="form-grid"><div class="form-field"><label>Forma de Pagamento (só para produto levado pelo cliente)</label><select id="ps-pay">' + methods.filter(function (p) { return !p.isPackage; }).map(function (p) { return '<option value="' + Utils.escapeHtml(p.name) + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("") + '</select></div></div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="ps-save">Confirmar Conclusão</button>';
    var box = Modal.open({ title: "Concluir Sessão de Pacote", wide: true, bodyHtml: body, footHtml: foot });
    Utils.wireMoneyMask(box.querySelector("#ps-tip-emp"), 0);
    if (hasAssistant) Utils.wireMoneyMask(box.querySelector("#ps-tip-asst"), 0);

    var rowsEl = box.querySelector("#ps-insumo-rows");
    box.querySelector("#ps-add-insumo").addEventListener("click", function () {
      rowsEl.insertAdjacentHTML("beforeend", insumoRowHtml(employee));
      wireInsumoRow(rowsEl.lastElementChild);
    });

    box.querySelector("#ps-save").addEventListener("click", function () {
      var rows = Utils.qsa(".insumo-item-row", rowsEl);
      var payMethod = box.querySelector("#ps-pay").value;
      var tipEmp = Utils.moneyMaskToFloat(box.querySelector("#ps-tip-emp")) || 0;
      var tipAsst = hasAssistant ? (Utils.moneyMaskToFloat(box.querySelector("#ps-tip-asst")) || 0) : 0;

      // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em
      // tempo real"): este modal fica aberto enquanto a pessoa preenche
      // insumos/gorjeta — confirma no SERVIDOR que o agendamento ainda
      // está "agendado" antes de concluir, para não reverter/sobrescrever
      // silenciosamente um cancelamento (ou outra alteração) que outra
      // pessoa tenha feito nesse meio tempo (ver guardApptTransition).
      guardApptTransition(appt.id, ["agendado"], function () {
        DB.batch(function () {
          // Forma de pagamento exibida no agendamento: "Pacote" fixo, já que o
          // valor desta sessão foi cobrado inteiro na venda do pacote (1ª
          // sessão) — não no #ps-pay acima, que é só para produto levado pelo
          // cliente (venda avulsa à parte, sem relação com esta sessão).
          DB.update("appointments", appt.id, freezeCommissionFields(appt, { status: "concluido", paymentMethod: "Pacote" }));
          registerTip({ amount: tipEmp, employeeId: appt.employeeId, employeeLabel: employee ? employee.name : "Profissional", appt: appt, service: service, client: client, payMethod: payMethod, costCenter: costCenter });
          registerTip({ amount: tipAsst, employeeId: appt.assistantId, employeeLabel: assistant ? assistant.name : "Assistente", appt: appt, service: service, client: client, payMethod: payMethod, costCenter: costCenter });

          rows.forEach(function (row) {
            var tipo = row.querySelector(".ir-tipo").value;
            var productId = row.querySelector(".ir-produto").value;
            var qtd = parseFloat(row.querySelector(".ir-qtd").value) || 0;
            if (!productId || qtd <= 0) return;
            if (tipo === "consumo") {
              if (window.Consumo) {
                var pctRaw = parseFloat(row.querySelector(".ir-pct").value);
                var employeeSharePercent = isNaN(pctRaw) ? 50 : Math.max(0, Math.min(100, pctRaw));
                try {
                  Consumo.register({ productId: productId, employeeId: appt.employeeId, appointmentId: appt.id, clientId: appt.clientId, date: appt.date, quantity: qtd, notes: service ? service.name : "", employeeSharePercent: employeeSharePercent });
                } catch (err) { Toast.show(String(err), "danger"); }
              }
            } else {
              var product = DB.get("products", productId);
              if (!product) return;
              var saleAmount = round2((product.salePrice || product.costPrice || 0) * qtd);
              // BUG CORRIGIDO (18/09/2026): mesmo padrão do "Movimentar
              // Estoque" (ver comentário em db.js/remoteMergeField) — usa
              // DB.mergeFieldUpdate para o desconto de estoque nunca apagar
              // uma movimentação concorrente do mesmo produto.
              DB.mergeFieldUpdate("products", productId, "currentStock", function (current) {
                return Math.max(0, round2((current || 0) - qtd));
              });
              DB.insert("stockMovements", { productId: productId, type: "saida", reason: "venda", quantity: qtd, date: appt.date, notes: "Levado por " + client.name + " (atendimento)" });
              DB.insert("transactions", {
                type: "receita", description: "Produto - " + product.name + " (" + client.name + ")", amount: saleAmount, date: appt.date,
                categoryId: revendaCat ? revendaCat.id : null, costCenterId: comercialCc ? comercialCc.id : null,
                paymentMethod: payMethod, status: "pago", employeeId: appt.employeeId, clientId: appt.clientId,
                productId: productId, saleQty: qtd, appointmentId: appt.id, reconciled: false
              });
            }
          });
        });

        DB.log("Agenda", "Concluiu a sessão " + appt.packageSessionIndex + " do pacote \"" + (packagePurchase ? packagePurchase.packageName : "") + "\" - " + client.name + " (comissão sobre " + Utils.fmtMoney(appt.price) + ")" +
          (rows.length ? " com " + rows.length + " item(ns) de insumo/produto" : ""));
        if (window.Notificacoes) Notificacoes.queueReviewRequest(DB.get("appointments", appt.id));
        Modal.close();
        Toast.show("Sessão de pacote concluída", "success");
        render();
      }, function (fresh) {
        Modal.close();
        Toast.show("Este agendamento foi alterado por outra pessoa enquanto você preenchia esta conclusão (status atual: " + apptStatusLabel(fresh.status) + "). Nada foi lançado — confira a agenda.", "danger", 7000);
        render();
      });
    });
  }

  function openConcludeSingleModal(appt) {
    var service = DB.get("services", appt.serviceId);
    var client = DB.get("clients", appt.clientId);
    var employee = DB.get("employees", appt.employeeId);
    var category = DB.findOne("categories", function (c) { return c.id === service.categoryId; });
    var costCenter = DB.findOne("costCenters", function (c) { return c.key === "operacional"; });
    var methods = paymentMethods();

    var hasAssistant = !!appt.assistantId;
    var assistant = hasAssistant ? DB.get("employees", appt.assistantId) : null;

    // Venda de pacote de tratamento (1ª sessão — ver openApptModal, modo
    // "Vender novo pacote"): o cliente paga o valor CHEIO do pacote aqui,
    // de uma vez só, mas appt.price já foi gravado DILUÍDO (valor total ÷
    // nº de sessões) desde a criação — é sobre esse valor diluído que a
    // comissão desta e de cada sessão seguinte é calculada. Por isso "Valor
    // Cobrado" é pré-preenchido com o valor cheio do pacote (não com
    // appt.price), e o save handler abaixo tem o cuidado de NUNCA
    // sobrescrever appt.price com o valor cobrado nesta tela.
    var isPackageSale = !!(appt.packagePurchaseId && appt.packageSessionIndex === 1);
    var packagePurchase = isPackageSale ? (client.packages || []).find(function (pp) { return pp.id === appt.packagePurchaseId; }) : null;
    // Sinal já recebido e lançado no financeiro (ver depositForConclusion): é
    // abatido do que será cobrado AGORA. Valor cheio (appt.price = base da
    // comissão) não muda.
    var dep = depositForConclusion(appt);

    // 09/09/2026: consumo de pacote via Forma de Pagamento (ver
    // isPackagePayMethod/activePackagePurchasesForService acima) — só
    // avaliado quando este atendimento ainda NÃO está vinculado a nenhum
    // pacote de nenhuma outra forma (nem venda, nem sessão criada pelo
    // fluxo dedicado). `pkgConsumeMatches` são as compras do cliente, do
    // MESMO serviço deste atendimento, com sessão disponível.
    var pkgConsumeMatches = (!appt.packagePurchaseId) ? activePackagePurchasesForService(client, appt.serviceId) : [];
    // "Pacote" só aparece no seletor de Forma de Pagamento quando há pelo
    // menos uma compra compatível — evita mostrar uma opção que não faria
    // nada neste atendimento específico.
    var visiblePayMethods = methods.filter(function (p) { return !p.isPackage || pkgConsumeMatches.length > 0; });

    var isRenterAppt = Utils.isRenter(employee);
    var body = '<div class="form-grid">' +
      (isRenterAppt ? '<div class="form-field full" id="cc-renter-box"><div style="border:1px solid var(--color-info);background:var(--color-info-bg);color:var(--color-info);border-radius:var(--radius-md);padding:10px 12px;font-size:13px;"><i class="fa-solid fa-key"></i> <strong>' + Utils.escapeHtml(employee.name) + ' aluga a sala.</strong> O valor fica registrado só na agenda: não entra na receita do salão e não gera comissão. Produto do salão levado pelo cliente continua sendo venda do salão.</div></div>' : "") +
      depositConclusionBoxHtml("cc-deposit-box", dep) +
      (isPackageSale && packagePurchase ? '<div class="form-field full"><div style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px;background:var(--gray-50);font-size:13px;">' +
        'Venda do pacote "' + Utils.escapeHtml(packagePurchase.packageName) + '" (' + Utils.escapeHtml(packagePurchase.sizeLabel) + ', ' + packagePurchase.sessionsTotal + ' sessões). ' +
        'O valor abaixo é o valor CHEIO do pacote, cobrado uma única vez, agora. Em cada uma das próximas sessões, o profissional que atender recebe comissão sobre o valor diluído (' + Utils.fmtMoney(appt.price) + ' por sessão), conforme os atendimentos forem acontecendo.' +
      '</div></div>' : "") +
      '<div class="form-field" id="cc-amount-wrap"><label>Valor Cobrado (R$)</label><input type="text" id="cc-amount"></div>' +
      '<div class="form-field"><label>Forma de Pagamento</label><select id="cc-pay">' + visiblePayMethods.map(function (p) { return '<option value="' + Utils.escapeHtml(p.name) + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("") + '</select></div>' +
      installmentsFieldHtml("cc") +
      machineSelectFieldHtml("cc", appt.date) +
      feePayerFieldHtml("cc") +
      feeBreakdownHtml("cc") +
      splitPaymentHtml("cc") +
      '</div>' +
      '<div id="cc-parceria-block" class="form-grid" style="display:none;">' +
        '<div class="form-field full"><div class="small text-muted"><i class="fa-solid fa-circle-info"></i> Parceria: o cliente não paga por este atendimento. O valor acima serve só de base para dividir o custo entre o profissional e o salão.</div></div>' +
        parceriaSplitFieldHtml({ id: "cc-parceria-pct", appt: appt, employee: employee }) +
      '</div>' +
      '<div id="cc-package-block" class="form-grid" style="display:none;">' +
        '<div class="form-field full"><div class="small text-muted" id="cc-package-info"><i class="fa-solid fa-circle-info"></i></div></div>' +
        (pkgConsumeMatches.length > 1 ? '<div class="form-field full"><label>Qual pacote?</label><select id="cc-package-choice">' +
          pkgConsumeMatches.map(function (pp) {
            var used = (pp.appointmentIds || []).length;
            return '<option value="' + pp.id + '">' + Utils.escapeHtml(pp.packageName) + ' - ' + Utils.escapeHtml(pp.sizeLabel) + ' (sessão ' + (used + 1) + ' de ' + pp.sessionsTotal + ', restam ' + (pp.sessionsTotal - used) + ')</option>';
          }).join("") +
        '</select></div>' : "") +
      '</div>' +
      tipFieldsHtml("cc", hasAssistant) +
      reconciliationHtml("cc", client) +
      '<div class="divider" style="margin:14px 0;"></div>' +
      '<div class="flex items-center justify-between mb-8">' +
        '<label style="font-weight:600;">Insumos / Produtos (opcional)</label>' +
        '<button type="button" class="btn btn-sm btn-outline" id="cc-add-insumo"><i class="fa-solid fa-plus"></i> Adicionar item</button>' +
      '</div>' +
      '<div id="cc-insumo-rows"></div>' +
      '<div class="small text-muted">Consumo interno divide o custo com ' + Utils.escapeHtml(employee ? employee.name : "o profissional") + ' (percentual ajustável em cada item). "Levado pelo cliente" gera uma venda normal.</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="cc-save">Confirmar Conclusão</button>';
    var box = Modal.open({ title: "Concluir Atendimento", wide: true, bodyHtml: body, footHtml: foot });
    Utils.wireMoneyMask(box.querySelector("#cc-amount"), isPackageSale && packagePurchase ? packagePurchase.totalPrice : appt.price);
    Utils.wireMoneyMask(box.querySelector("#cc-tip-emp"), 0);
    if (hasAssistant) Utils.wireMoneyMask(box.querySelector("#cc-tip-asst"), 0);
    wireParceriaSplitRequest(box, { id: "cc-parceria-pct", appt: appt, employee: employee });

    var paySelect = box.querySelector("#cc-pay");
    var parceriaBlock = box.querySelector("#cc-parceria-block");
    var packageBlock = box.querySelector("#cc-package-block");
    var packageInfoEl = box.querySelector("#cc-package-info");
    var packageChoiceEl = box.querySelector("#cc-package-choice");
    var amountWrap = box.querySelector("#cc-amount-wrap");
    var amountInput = box.querySelector("#cc-amount");
    var installmentsCtrl = wireInstallmentsField(box, "cc", paySelect);
    // Com sinal já recebido, só o RESTANTE passa pela maquininha/recebimento agora.
    function ccChargeNow() { return Math.max(0, round2((Utils.moneyMaskToFloat(amountInput) || 0) - dep.amount)); }
    var split = null; // pagamento em mais de uma forma (ver wireSplitPayments)
    var feeCtrl = wireFeeBreakdown(box, "cc", paySelect, installmentsCtrl, function () { return Math.max(0, round2(ccChargeNow() - (split ? split.sum() : 0))); }, appt.date);
    split = wireSplitPayments(box, "cc", methods, appt.date, function () { return ccChargeNow(); }, function () { feeCtrl.sync(); });
    (function wireFeeSync() {
      var installmentsSelectEl = box.querySelector("#cc-installments");
      var machineSelectEl = box.querySelector("#cc-machine");
      var payerSelectEl = box.querySelector("#cc-payer");
      function syncFee() { feeCtrl.sync(); }
      paySelect.addEventListener("change", syncFee);
      if (installmentsSelectEl) installmentsSelectEl.addEventListener("change", syncFee);
      if (machineSelectEl) machineSelectEl.addEventListener("change", syncFee);
      if (payerSelectEl) payerSelectEl.addEventListener("change", syncFee);
      amountInput.addEventListener("input", syncFee);
      syncFee();
    })();

    // Compra de pacote selecionada agora (se houver mais de uma compatível,
    // respeita o que está marcado em "Qual pacote?"; senão, a única opção).
    function selectedPackagePurchase() {
      if (!pkgConsumeMatches.length) return null;
      if (packageChoiceEl) return pkgConsumeMatches.find(function (pp) { return pp.id === packageChoiceEl.value; }) || pkgConsumeMatches[0];
      return pkgConsumeMatches[0];
    }
    function updatePackageInfo() {
      var pp = selectedPackagePurchase();
      if (!pp || !packageInfoEl) return;
      var used = (pp.appointmentIds || []).length;
      var diluted = round2((pp.totalPrice || 0) / (pp.sessionsTotal || 1));
      packageInfoEl.innerHTML = '<i class="fa-solid fa-circle-info"></i> Esta sessão será descontada do pacote "' + Utils.escapeHtml(pp.packageName) + '" (' + Utils.escapeHtml(pp.sizeLabel) + ') — sessão ' + (used + 1) + ' de ' + pp.sessionsTotal + '. Nenhum valor será cobrado do cliente agora (já foi pago na compra do pacote); a comissão desta sessão é calculada sobre o valor diluído (' + Utils.fmtMoney(diluted) + ').';
    }
    if (packageChoiceEl) packageChoiceEl.addEventListener("change", updatePackageInfo);

    var recon = wireReconciliation(box, "cc", client, methods.filter(function (p) { return !p.isPackage; }),
      function () { return (isParceriaMethod(paySelect.value, methods) || isPackagePayMethod(paySelect.value, methods)) ? 0 : ccChargeNow(); },
      function () { return !isParceriaMethod(paySelect.value, methods) && !isPackagePayMethod(paySelect.value, methods); });
    function syncPayVisibility() {
      var isParc = isParceriaMethod(paySelect.value, methods);
      var isPkgPay = isPackagePayMethod(paySelect.value, methods);
      parceriaBlock.style.display = isParc ? "" : "none";
      packageBlock.style.display = isPkgPay ? "" : "none";
      if (amountWrap) amountWrap.style.display = isPkgPay ? "none" : "";
      if (isPkgPay) updatePackageInfo();
      recon.setVisible(!isParc && !isPkgPay);
      recon.refresh();
      split.setVisible(!isParc && !isPkgPay);
    }
    paySelect.addEventListener("change", syncPayVisibility);
    function updateDepositBox() {
      var restEl = box.querySelector("#cc-deposit-box [data-dep-rest]");
      if (!restEl || !(dep.amount > 0)) return;
      var gross = Utils.moneyMaskToFloat(amountInput) || 0;
      restEl.textContent = gross + 0.004 < dep.amount
        ? "ATENÇÃO: o valor cobrado (" + Utils.fmtMoney(gross) + ") é menor que o sinal já recebido. Ajuste o valor cobrado ou corrija o sinal antes de concluir."
        : "Valor cobrado " + Utils.fmtMoney(gross) + " − sinal " + Utils.fmtMoney(dep.amount) + " = restante a receber agora: " + Utils.fmtMoney(round2(gross - dep.amount)) + ". O sinal não será cobrado nem lançado de novo.";
    }
    amountInput.addEventListener("input", function () { recon.refresh(); updateDepositBox(); split.refresh(); });
    syncPayVisibility();
    updateDepositBox();

    var rowsEl = box.querySelector("#cc-insumo-rows");
    box.querySelector("#cc-add-insumo").addEventListener("click", function () {
      rowsEl.insertAdjacentHTML("beforeend", insumoRowHtml(employee));
      wireInsumoRow(rowsEl.lastElementChild);
    });

    box.querySelector("#cc-save").addEventListener("click", function () {
      var payMethod = box.querySelector("#cc-pay").value;
      var installments = installmentsCtrl.getInstallments();
      var cardMachineId = feeCtrl.getMachineId();
      var feePaidBy = feeCtrl.getFeePaidBy();
      var isParceria = isParceriaMethod(payMethod, methods);
      var isPkgPay = isPackagePayMethod(payMethod, methods);
      var chosenPurchase = isPkgPay ? selectedPackagePurchase() : null;
      if (isPkgPay && !chosenPurchase) { Toast.show("Selecione qual pacote esta sessão vai consumir", "danger"); return; }
      var packageDilutedValue = chosenPurchase ? round2((chosenPurchase.totalPrice || 0) / (chosenPurchase.sessionsTotal || 1)) : null;
      var packageSessionIndexForLog = chosenPurchase ? (chosenPurchase.appointmentIds || []).length + 1 : null;
      var amount = isPkgPay ? packageDilutedValue : chargedAmountFrom(box.querySelector("#cc-amount"), (isPackageSale && packagePurchase ? packagePurchase.totalPrice : appt.price));
      // Sinal já recebido: não combina com Parceria/Pacote (nada a cobrar do
      // cliente) — o dinheiro do sinal ficaria sem destino — e não pode ser maior
      // que o valor cobrado (sobraria dinheiro recebido sem atendimento).
      if (dep.amount > 0 && (isParceria || isPkgPay)) { Toast.show("Este atendimento tem sinal de " + Utils.fmtMoney(dep.amount) + " já recebido: não pode ser concluído como Parceria ou Pacote. Escolha uma forma de pagamento normal ou corrija o sinal.", "danger", 7000); return; }
      if (dep.amount > 0 && amount + 0.004 < dep.amount) { Toast.show("O valor cobrado (" + Utils.fmtMoney(amount) + ") é menor que o sinal já recebido (" + Utils.fmtMoney(dep.amount) + "). Ajuste o valor cobrado ou corrija o sinal.", "danger", 7000); return; }
      var depApplied = dep.amount > 0 ? dep.amount : 0;
      var chargeNow = round2(amount - depApplied);       // o que entra como receita AGORA (restante)
      var extras = (!isParceria && !isPkgPay) ? split.getExtras() : [];
      var extrasSum = round2(extras.reduce(function (sm, e) { return sm + e.amount; }, 0));
      if (extras.some(function (e) { return !(e.amount > 0); })) { Toast.show("Informe o valor de cada forma de pagamento extra (ou remova a que não vai usar)", "danger"); return; }
      if (extrasSum > chargeNow + 0.004) { Toast.show("As outras formas de pagamento somam " + Utils.fmtMoney(extrasSum) + ", mais que o valor a receber agora (" + Utils.fmtMoney(chargeNow) + ")", "danger", 7000); return; }
      var rows = Utils.qsa(".insumo-item-row", rowsEl);
      var revendaCat = DB.findOne("categories", function (c) { return c.name === "Venda de Produtos"; });
      var comercialCc = DB.findOne("costCenters", function (c) { return c.key === "comercial"; });
      var splitPct = isParceria ? resolvedParceriaSplitPercent(box, "cc-parceria-pct", appt, employee) : null;
      var recRes = recon.resolve();
      var tipEmp = Utils.moneyMaskToFloat(box.querySelector("#cc-tip-emp")) || 0;
      var tipAsst = hasAssistant ? (Utils.moneyMaskToFloat(box.querySelector("#cc-tip-asst")) || 0) : 0;

      // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em
      // tempo real"): este é o modal de conclusão mais demorado de
      // preencher (forma de pagamento, insumos, gorjeta, reconciliação de
      // crédito) — confirma no SERVIDOR que o agendamento ainda está
      // "agendado" antes de lançar qualquer coisa financeira/comissão/
      // estoque em cima dele (ver guardApptTransition, evita reverter/
      // sobrescrever silenciosamente uma ação concorrente de outra pessoa
      // sobre o mesmo agendamento, ex.: um cancelamento).
      guardApptTransition(appt.id, ["agendado"], function () {
      DB.batch(function () {
        (_replaceReceitas[appt.id] || []).forEach(function (tid) { DB.voidTransaction(tid, "Conclusão refeita na Agenda: substituída pela nova receita"); });
        delete _replaceReceitas[appt.id];
        // CRÍTICO: numa venda de pacote (1ª sessão) OU num consumo de
        // pacote via Forma de Pagamento, appt.price precisa ser o valor
        // DILUÍDO (é a base da comissão desta sessão) — nunca o valor
        // cobrado/exibido nesta tela. Por isso price só assume `amount`
        // (o valor realmente cobrado do cliente) no caso normal, sem
        // pacote nenhum envolvido.
        // Forma de pagamento (e parcelas, quando crédito) gravadas no
        // próprio agendamento (além de nos lançamentos financeiros) só para
        // exibição em "Editar Agendamento" — payMethod já é "Pacote" no
        // caso de consumo de pacote (isPkgPay), então nenhum caso especial
        // é necessário aqui.
        var apptPatch = { status: "concluido", paymentMethod: (depApplied > 0 && chargeNow <= 0.004) ? (dep.method || payMethod) : payMethod, installments: installments };
        if (depApplied > 0) { apptPatch.depositApplied = true; apptPatch.depositAppliedAmount = depApplied; apptPatch.depositAmount = depApplied; apptPatch.depositTxnId = dep.txn.id; }
        if (extras.length) apptPatch.paymentSplit = [{ method: payMethod, amount: round2(chargeNow - extrasSum), installments: installments }].concat(extras.map(function (e) { return { method: e.method, amount: e.amount, installments: e.installments }; }));
        if (isPkgPay) {
          apptPatch.price = packageDilutedValue;
          apptPatch.packagePurchaseId = chosenPurchase.id;
          apptPatch.packageSessionIndex = packageSessionIndexForLog;
        } else if (!isPackageSale) {
          apptPatch.price = amount;
        }
        if (isParceria && canEditParceriaSplit) apptPatch.commissionPercent = splitPct;
        freezeCommissionFields(appt, apptPatch, methods);
        DB.update("appointments", appt.id, apptPatch);

        if (isPkgPay) {
          // Vincula esta sessão ao pacote — mesma mecânica de "Sessão de um
          // pacote já comprado" em openApptModal (client.packages[].
          // appointmentIds), só que acontecendo agora, na conclusão de um
          // atendimento normal, em vez de na criação de um agendamento
          // dedicado. Nenhum lançamento de receita novo: o valor já foi
          // cobrado do cliente na venda original do pacote.
          // BUG CORRIGIDO (18/09/2026): usava DB.get (só cache local desta
          // aba, apesar do comentário antigo dizer "relê fresco do banco")
          // para montar o novo array de packages e gravava por cima —
          // podia apagar uma compra/sessão registrada por outra aba
          // enquanto esta ficava aberta (mesma família do bug de
          // "settings"). Agora usa DB.mergeFieldUpdate, que aplica esta
          // mesma transformação em cima do valor mais recente do servidor.
          DB.mergeFieldUpdate("clients", client.id, "packages", function (packages) {
            return (packages || []).map(function (pp) {
              if (pp.id !== chosenPurchase.id) return pp;
              return Object.assign({}, pp, { appointmentIds: (pp.appointmentIds || []).concat([appt.id]) });
            });
          });
        } else if (isRenterAppt) {
          // Sala alugada: nenhum lançamento financeiro do atendimento.
        } else if (isParceria) {
          // Usa o mesmo cálculo de Utils.apptCommissionSplit já usado pelo
          // Comissionamento (considera assistente, se houver) — a parte do
          // profissional (mainCommission/assistantCommission) segue pelo
          // fluxo normal de pagamento de comissão; só a parte que sobra
          // (o que o salão está absorvendo, já que o cliente não pagou)
          // vira este lançamento de despesa.
          var split = Utils.apptCommissionSplit(Object.assign({}, appt, { price: amount, commissionPercent: splitPct }), employee);
          var salonAmount = round2(amount - split.mainCommission - split.assistantCommission);
          DB.insert("transactions", {
            type: "despesa", description: "Parceria - " + service.name + " - " + client.name + " (" + splitPct + "% profissional / " + round2(100 - splitPct) + "% salão)",
            amount: salonAmount, date: appt.date, categoryId: parceriaCatId(), costCenterId: costCenter ? costCenter.id : null,
            paymentMethod: payMethod, status: "pago",
            employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, reconciled: false
          });
        } else {
          // Se faltou pagamento e a resolução escolhida foi "outra forma de
          // pagamento", o valor deste lançamento (na forma principal) é
          // reduzido pela diferença, e um segundo lançamento cobre o
          // restante na forma alternativa — o total registrado continua
          // batendo exatamente com o Valor Cobrado, só a forma de
          // pagamento de uma fração dele é que fica dividida em duas.
          var mainRevenue = round2(chargeNow);
          if (recRes.diff < -0.004 && recRes.shortfallChoice === "outra_forma") {
            var shortfall = round2(Math.abs(recRes.diff));
            mainRevenue = round2(Math.max(0, mainRevenue - shortfall));
            DB.insert("transactions", {
              type: "receita", description: "Complemento de pagamento - " + service.name + " - " + client.name,
              amount: shortfall, date: appt.date, categoryId: category ? category.id : null, costCenterId: costCenter ? costCenter.id : null,
              paymentMethod: recRes.shortfallPayMethod, status: "pago",
              employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, reconciled: false
            });
          }
          mainRevenue = round2(Math.max(0, mainRevenue - extrasSum));
          // Sinal cobrindo o valor inteiro, ou cortesia (R$ 0,00): não há nada a
          // lançar agora — nunca cria lançamento de R$ 0,00.
          var splitBase = {
            type: "receita", description: service.name + " - " + client.name, date: appt.date, categoryId: category ? category.id : null, costCenterId: costCenter ? costCenter.id : null,
            status: "pago", employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, reconciled: false
          };
          extras.forEach(function (e, ei) { DB.insert("transactions", splitTxnFrom(splitBase, e, ei, extras.length + 1)); });
          if (mainRevenue > 0.004) {
            var mainTxn = {
              type: "receita", description: service.name + " - " + client.name + (depApplied > 0 ? " (restante — sinal de " + Utils.fmtMoney(depApplied) + " já recebido)" : ""), amount: mainRevenue,
              date: appt.date, categoryId: category ? category.id : null, costCenterId: costCenter ? costCenter.id : null,
              paymentMethod: payMethod, status: "pago", installments: installments, cardMachineId: cardMachineId, feePaidBy: feePaidBy,
              employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, reconciled: false
            };
            if (depApplied > 0) { mainTxn.depositAppliedAmount = depApplied; mainTxn.depositTxnId = dep.txn.id; }
            DB.insert("transactions", mainTxn);
          }
          // Crédito do cliente: usado agora (desconta), gerado agora
          // (pagou a mais) e/ou pendência (se optou por deixar em aberto).
          if (recRes.creditToUse > 0) applyCreditChange(client, -recRes.creditToUse, "Crédito utilizado no atendimento (" + service.name + ")", appt);
          if (recRes.diff > 0.004) applyCreditChange(client, recRes.diff, "Pagamento a maior — crédito gerado (" + service.name + ")", appt);
          else if (recRes.diff < -0.004 && recRes.shortfallChoice === "pendencia") applyCreditChange(client, recRes.diff, "Pagamento a menor — pendência gerada (" + service.name + ")", appt);
        }

        registerTip({ amount: tipEmp, employeeId: appt.employeeId, employeeLabel: employee ? employee.name : "Profissional", appt: appt, service: service, client: client, payMethod: payMethod, costCenter: costCenter });
        registerTip({ amount: tipAsst, employeeId: appt.assistantId, employeeLabel: assistant ? assistant.name : "Assistente", appt: appt, service: service, client: client, payMethod: payMethod, costCenter: costCenter });

        rows.forEach(function (row) {
          var tipo = row.querySelector(".ir-tipo").value;
          var productId = row.querySelector(".ir-produto").value;
          var qtd = parseFloat(row.querySelector(".ir-qtd").value) || 0;
          if (!productId || qtd <= 0) return;
          if (tipo === "consumo") {
            if (window.Consumo) {
              var pctRaw = parseFloat(row.querySelector(".ir-pct").value);
              var employeeSharePercent = isNaN(pctRaw) ? 50 : Math.max(0, Math.min(100, pctRaw));
              try {
                Consumo.register({ productId: productId, employeeId: appt.employeeId, appointmentId: appt.id, clientId: appt.clientId, date: appt.date, quantity: qtd, notes: service.name, employeeSharePercent: employeeSharePercent });
              } catch (err) { Toast.show(String(err), "danger"); }
            }
          } else {
            var product = DB.get("products", productId);
            if (!product) return;
            var saleAmount = round2((product.salePrice || product.costPrice || 0) * qtd);
            // BUG CORRIGIDO (18/09/2026): mesmo padrão do "Movimentar
            // Estoque" (ver comentário em db.js/remoteMergeField) — usa
            // DB.mergeFieldUpdate para o desconto de estoque nunca apagar
            // uma movimentação concorrente do mesmo produto.
            DB.mergeFieldUpdate("products", productId, "currentStock", function (current) {
              return Math.max(0, round2((current || 0) - qtd));
            });
            DB.insert("stockMovements", { productId: productId, type: "saida", reason: "venda", quantity: qtd, date: appt.date, notes: "Levado por " + client.name + " (atendimento)" });
            DB.insert("transactions", {
              type: "receita", description: "Produto - " + product.name + " (" + client.name + ")", amount: saleAmount, date: appt.date,
              categoryId: revendaCat ? revendaCat.id : null, costCenterId: comercialCc ? comercialCc.id : null,
              paymentMethod: payMethod, status: "pago", installments: installments, cardMachineId: cardMachineId, feePaidBy: feePaidBy, employeeId: appt.employeeId, clientId: appt.clientId,
              productId: productId, saleQty: qtd, appointmentId: appt.id, reconciled: false
            });
          }
        });
      });

      DB.log("Agenda", "Concluiu o atendimento " + service.name + " - " + client.name +
        (isPkgPay ? " consumindo a sessão " + packageSessionIndexForLog + " de " + chosenPurchase.sessionsTotal + " do pacote \"" + chosenPurchase.packageName + "\" (comissão sobre " + Utils.fmtMoney(packageDilutedValue) + ", sem cobrança nova)" :
         isParceria ? " como Parceria (divisão " + splitPct + "% profissional / " + round2(100 - splitPct) + "% salão, base " + Utils.fmtMoney(amount) + ")" : " (" + Utils.fmtMoney(amount) + (isRenterAppt ? ", sala alugada: fora do caixa do salão" : "") + (depApplied > 0 ? ", sendo " + Utils.fmtMoney(depApplied) + " já recebido de sinal e " + Utils.fmtMoney(chargeNow) + " recebido agora" : "") + ")") +
        (installments > 1 ? " em " + installments + "x no crédito" : "") +
        (extras.length ? " — pago em " + (extras.length + 1) + " formas: " + payMethod + " " + Utils.fmtMoney(round2(chargeNow - extrasSum)) + ", " + extras.map(function (e) { return e.method + (e.installments > 1 ? " " + e.installments + "x" : "") + " " + Utils.fmtMoney(e.amount); }).join(", ") : "") +
        (isPackageSale && packagePurchase ? " — venda do pacote \"" + packagePurchase.packageName + "\" (comissão desta sessão sobre " + Utils.fmtMoney(appt.price) + ")" : "") +
        (rows.length ? " com " + rows.length + " item(ns) de insumo/produto" : ""));
      // Enfileira o pedido de avaliação por WhatsApp (envio manual, mesmo
      // fluxo da confirmação de agendamento) — a pedido do cliente, toda
      // conclusão de atendimento deve gerar esse pedido para o cliente.
      if (window.Notificacoes) Notificacoes.queueReviewRequest(DB.get("appointments", appt.id));
      Modal.close();
      Toast.show(isPkgPay ? "Atendimento concluído — sessão do pacote consumida, nenhuma cobrança gerada" : (isParceria ? "Atendimento concluído como Parceria — divisão de custo registrada" : (isRenterAppt ? "Atendimento concluído — sala alugada, sem lançamento no caixa do salão" : "Atendimento concluído e lançamento financeiro gerado")), "success");
      render();
      }, function (fresh) {
        Modal.close();
        Toast.show("Este agendamento foi alterado por outra pessoa enquanto você preenchia esta conclusão (status atual: " + apptStatusLabel(fresh.status) + "). Nada foi lançado — confira a agenda.", "danger", 7000);
        render();
      });
    });
  }

  // "Fechar Conta": consolidado de todos os atendimentos agendados de um
  // cliente no mesmo dia/horário (ex.: dois serviços simultâneos, cada um
  // com um profissional diferente). Mostra cada serviço + profissional
  // envolvido e permite ajustar o valor cobrado e os insumos/produtos de
  // cada um, com uma única forma de pagamento e um total geral — mas
  // conclui e lança financeiramente cada atendimento separadamente por
  // baixo dos panos (mesmo comportamento de sempre, só que revisado e
  // confirmado de uma vez só).
  function openConcludeGroupModal(group) {
    var client = DB.get("clients", group[0].clientId);
    var revendaCat = DB.findOne("categories", function (c) { return c.name === "Venda de Produtos"; });
    var comercialCc = DB.findOne("costCenters", function (c) { return c.key === "comercial"; });
    // "Pacote" (ver isPackagePayMethod) só é suportado hoje na conclusão de
    // UM atendimento por vez (openConcludeSingleModal) — cada linha do
    // Fechar Conta pode ser de um serviço diferente, e o vínculo de pacote é
    // por serviço, então uma única forma de pagamento para o grupo inteiro
    // não daria pra decidir corretamente qual linha consumiria qual pacote.
    // Filtrada aqui de propósito para não aparecer como opção nesta tela.
    var methods = paymentMethods().filter(function (p) { return !p.isPackage; });

    var lines = group.map(function (appt, idx) {
      return {
        appt: appt,
        service: DB.get("services", appt.serviceId),
        employee: DB.get("employees", appt.employeeId),
        assistant: appt.assistantId ? DB.get("employees", appt.assistantId) : null,
        rowPrefix: "ccg" + idx,
        dep: depositForConclusion(appt)   // sinal já recebido deste atendimento (ver depositForConclusion)
      };
    });
    var groupDepTotal = round2(lines.reduce(function (sm, l) { return sm + l.dep.amount; }, 0));

    var body = '<div class="small text-muted mb-16"><i class="fa-solid fa-circle-info"></i> ' + Utils.escapeHtml(client.name) + ' tem ' + group.length + ' atendimentos agendados para ' + Utils.fmtDate(group[0].date) + '. Confira e conclua tudo de uma vez.</div>' +
      lines.map(function (l) {
        return '<div class="ccg-line" style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px;margin-bottom:12px;">' +
          '<div class="mb-8"><strong>' + l.appt.time + ' — ' + Utils.escapeHtml(l.service ? l.service.name : "Serviço") + '</strong>' +
            '<div class="small text-muted">Profissional: ' + Utils.escapeHtml(l.employee ? l.employee.name : "-") + (l.assistant ? " · Assistente: " + Utils.escapeHtml(l.assistant.name) : "") + '</div>' +
          '</div>' +
          '<div class="form-grid">' +
            depositConclusionBoxHtml(l.rowPrefix + "-deposit-box", l.dep) +
            '<div class="form-field"><label>Valor Cobrado (R$)</label><input type="text" id="' + l.rowPrefix + '-amount"></div>' +
          '</div>' +
          '<div id="' + l.rowPrefix + '-parceria-block" class="form-grid" style="display:none;margin-top:8px;">' +
            '<div class="form-field full"><div class="small text-muted"><i class="fa-solid fa-circle-info"></i> Parceria: o cliente não paga por este item. O valor acima serve só de base para dividir o custo entre o profissional e o salão.</div></div>' +
            parceriaSplitFieldHtml({ id: l.rowPrefix + "-parceria-pct", appt: l.appt, employee: l.employee }) +
          '</div>' +
          tipFieldsHtml(l.rowPrefix, !!l.assistant) +
          '<div class="flex items-center justify-between mb-8" style="margin-top:8px;">' +
            '<label class="small" style="font-weight:600;">Insumos / Produtos (opcional)</label>' +
            '<button type="button" class="btn btn-sm btn-outline ccg-add-insumo" data-target="' + l.rowPrefix + '-rows"><i class="fa-solid fa-plus"></i> Adicionar item</button>' +
          '</div>' +
          '<div id="' + l.rowPrefix + '-rows"></div>' +
        '</div>';
      }).join("") +
      '<div class="divider" style="margin:14px 0;"></div>' +
      '<div class="form-grid">' +
        '<div class="form-field"><label>Forma de Pagamento</label><select id="ccg-pay">' + methods.map(function (p) { return '<option value="' + Utils.escapeHtml(p.name) + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("") + '</select></div>' +
        installmentsFieldHtml("ccg") +
        '<div class="form-field"><label>Total</label><input type="text" id="ccg-total" disabled></div>' +
        (groupDepTotal > 0 ? '<div class="form-field"><label>Restante a receber agora (total − sinais já recebidos)</label><input type="text" id="ccg-net" disabled></div>' : '') +
        machineSelectFieldHtml("ccg", group[0].date) +
        feePayerFieldHtml("ccg") +
        feeBreakdownHtml("ccg") +
        splitPaymentHtml("ccg") +
      '</div>' +
      reconciliationHtml("ccg", client);

    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="ccg-save">Fechar Conta</button>';
    var box = Modal.open({ title: "Fechar Conta — " + client.name, wide: true, bodyHtml: body, footHtml: foot });

    var paySelectG = box.querySelector("#ccg-pay");
    var installmentsCtrlG = wireInstallmentsField(box, "ccg", paySelectG);
    // Com sinais já recebidos, só o RESTANTE (total − sinais) passa pela maquininha/recebimento agora.
    function ccgChargeNow() { return Math.max(0, round2((Utils.moneyMaskToFloat(box.querySelector("#ccg-total")) || 0) - groupDepTotal)); }
    var splitG = null;
    var feeCtrlG = wireFeeBreakdown(box, "ccg", paySelectG, installmentsCtrlG, function () { return Math.max(0, round2(ccgChargeNow() - (splitG ? splitG.sum() : 0))); }, group[0].date);
    splitG = wireSplitPayments(box, "ccg", methods, group[0].date, function () { return ccgChargeNow(); }, function () { feeCtrlG.sync(); });

    function isGroupParceria() { return isParceriaMethod(paySelectG.value, methods); }

    function updateTotal() {
      if (isGroupParceria()) { Utils.setMoneyMaskValue(box.querySelector("#ccg-total"), 0); feeCtrlG.sync(); return; }
      var total = 0;
      lines.forEach(function (l) {
        total += Utils.moneyMaskToFloat(box.querySelector("#" + l.rowPrefix + "-amount")) || 0;
      });
      Utils.setMoneyMaskValue(box.querySelector("#ccg-total"), total);
      var netEl = box.querySelector("#ccg-net");
      if (netEl) {
        if (!netEl.getAttribute("data-wired")) { Utils.wireMoneyMask(netEl, 0); netEl.setAttribute("data-wired", "1"); }
        Utils.setMoneyMaskValue(netEl, Math.max(0, round2(total - groupDepTotal)));
      }
      feeCtrlG.sync();
    }

    var recon = wireReconciliation(box, "ccg", client, methods,
      function () {
        if (isGroupParceria()) return 0;
        var total = 0;
        lines.forEach(function (l) { total += Utils.moneyMaskToFloat(box.querySelector("#" + l.rowPrefix + "-amount")) || 0; });
        return Math.max(0, round2(total - groupDepTotal));
      },
      function () { return !isGroupParceria(); });

    function syncGroupParceriaVisibility() {
      var isParc = isGroupParceria();
      lines.forEach(function (l) {
        var blk = box.querySelector("#" + l.rowPrefix + "-parceria-block");
        if (blk) blk.style.display = isParc ? "" : "none";
      });
      updateTotal();
      recon.setVisible(!isParc);
      recon.refresh();
      splitG.setVisible(!isParc);
    }
    paySelectG.addEventListener("change", syncGroupParceriaVisibility);
    (function () {
      var installmentsSelectG = box.querySelector("#ccg-installments");
      var machineSelectG = box.querySelector("#ccg-machine");
      var payerSelectG = box.querySelector("#ccg-payer");
      if (installmentsSelectG) installmentsSelectG.addEventListener("change", updateTotal);
      if (machineSelectG) machineSelectG.addEventListener("change", updateTotal);
      if (payerSelectG) payerSelectG.addEventListener("change", updateTotal);
    })();

    lines.forEach(function (l) {
      var amountInput = box.querySelector("#" + l.rowPrefix + "-amount");
      Utils.wireMoneyMask(amountInput, l.appt.price);
      amountInput.addEventListener("input", function () { updateTotal(); recon.refresh(); splitG.refresh(); });
      wireParceriaSplitRequest(box, { id: l.rowPrefix + "-parceria-pct", appt: l.appt, employee: l.employee });
      Utils.wireMoneyMask(box.querySelector("#" + l.rowPrefix + "-tip-emp"), 0);
      if (l.assistant) Utils.wireMoneyMask(box.querySelector("#" + l.rowPrefix + "-tip-asst"), 0);
      var rowsEl = box.querySelector("#" + l.rowPrefix + "-rows");
      box.querySelector('.ccg-add-insumo[data-target="' + l.rowPrefix + '-rows"]').addEventListener("click", function () {
        rowsEl.insertAdjacentHTML("beforeend", insumoRowHtml(l.employee));
        wireInsumoRow(rowsEl.lastElementChild);
      });
    });
    syncGroupParceriaVisibility();

    box.querySelector("#ccg-save").addEventListener("click", function () {
      var payMethod = paySelectG.value;
      var installments = installmentsCtrlG.getInstallments();
      var cardMachineId = feeCtrlG.getMachineId();
      var feePaidBy = feeCtrlG.getFeePaidBy();
      var isParceria = isGroupParceria();
      var totalAmount = 0;
      var summaryParts = [];
      var insumoCount = 0;
      var recRes = recon.resolve();
      // Se faltou pagamento e a resolução escolhida foi "outra forma de
      // pagamento", a diferença é descontada dos lançamentos de receita das
      // linhas (na ordem em que aparecem) e um único lançamento à parte
      // cobre o restante na forma alternativa — o total registrado continua
      // batendo exatamente com a soma dos "Valor Cobrado", só que uma
      // fração dele fica dividida em duas formas de pagamento. O Valor
      // Cobrado de cada linha (usado na comissão) não é alterado por isso.
      var pendingShortfall = (!isParceria && recRes.diff < -0.004 && recRes.shortfallChoice === "outra_forma") ? round2(Math.abs(recRes.diff)) : 0;

      // Sinal já recebido (ver depositForConclusion): não combina com Parceria
      // (cliente não paga) e não pode ser maior que o valor cobrado da linha.
      if (groupDepTotal > 0 && isParceria) { Toast.show("Há atendimentos com sinal já recebido neste Fechar Conta: não pode ser fechado como Parceria. Escolha uma forma de pagamento normal ou corrija o sinal.", "danger", 7000); return; }
      // Pagamento em mais de uma forma: cada forma extra é dividida entre os
      // atendimentos na proporção do que cada um tem a receber agora.
      var extrasG = !isParceria ? splitG.getExtras() : [];
      var extrasGSum = round2(extrasG.reduce(function (sm, e) { return sm + e.amount; }, 0));
      var lineChargesG = lines.map(function (l) { return round2(chargedAmountFrom(box.querySelector("#" + l.rowPrefix + "-amount"), l.appt.price) - (l.dep.amount > 0 ? l.dep.amount : 0)); });
      var totalChargeG = round2(lineChargesG.reduce(function (sm, v) { return sm + Math.max(0, v); }, 0));
      if (extrasG.some(function (e) { return !(e.amount > 0); })) { Toast.show("Informe o valor de cada forma de pagamento extra (ou remova a que não vai usar)", "danger"); return; }
      if (extrasGSum > totalChargeG + 0.004) { Toast.show("As outras formas de pagamento somam " + Utils.fmtMoney(extrasGSum) + ", mais que o valor a receber agora (" + Utils.fmtMoney(totalChargeG) + ")", "danger", 7000); return; }
      var sharesG = allocateSplitExtras(extrasG, lineChargesG);
      for (var gi = 0; gi < lines.length; gi++) {
        var gl = lines[gi];
        var glAmount = chargedAmountFrom(box.querySelector("#" + gl.rowPrefix + "-amount"), gl.appt.price);
        if (gl.dep.amount > 0 && glAmount + 0.004 < gl.dep.amount) {
          Toast.show("O valor cobrado de " + (gl.service ? gl.service.name : "um atendimento") + " (" + Utils.fmtMoney(glAmount) + ") é menor que o sinal já recebido (" + Utils.fmtMoney(gl.dep.amount) + "). Ajuste o valor cobrado ou corrija o sinal.", "danger", 7000);
          return;
        }
      }

      // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em
      // tempo real"): este modal reúne VÁRIOS agendamentos capturados uma
      // única vez (`group`, antes mesmo do modal abrir) e pode ficar
      // aberto um bom tempo (preenchendo valor/insumos/gorjeta de cada
      // linha) — confirma no SERVIDOR que TODOS ainda estão "agendado"
      // antes de concluir qualquer um, para não reabrir/reconcluir (com
      // lançamento financeiro/comissão indevidos) um atendimento que outra
      // pessoa já cancelou nesse meio tempo (ver guardApptTransitionAll).
      guardApptTransitionAll(lines.map(function (l) { return l.appt.id; }), ["agendado"], function () {
      DB.batch(function () {
        lines.forEach(function (l, li) {
          var appt = l.appt, service = l.service;
          var amount = chargedAmountFrom(box.querySelector("#" + l.rowPrefix + "-amount"), appt.price);
          totalAmount += isParceria ? 0 : amount;
          var category = service ? DB.findOne("categories", function (c) { return c.id === service.categoryId; }) : null;
          var costCenter = DB.findOne("costCenters", function (c) { return c.key === "operacional"; });

          // Mesma forma de pagamento (e parcelas) do "Fechar Conta" (payMethod,
          // escolhida uma única vez para o grupo inteiro) gravada em cada
          // agendamento do grupo — só para exibição em "Editar Agendamento".
          var lineDep = l.dep.amount > 0 ? l.dep.amount : 0;
          var lineCharge = round2(amount - lineDep);   // restante a lançar agora (sinal já está lançado)
          var apptPatch = { status: "concluido", price: amount, paymentMethod: (lineDep > 0 && lineCharge <= 0.004) ? (l.dep.method || payMethod) : payMethod, installments: installments };
          if (lineDep > 0) { apptPatch.depositApplied = true; apptPatch.depositAppliedAmount = lineDep; apptPatch.depositAmount = lineDep; apptPatch.depositTxnId = l.dep.txn.id; }
          var myShares = !isParceria ? sharesG[li] : [];
          var mySharesSum = round2(myShares.reduce(function (sm, e) { return sm + e.amount; }, 0));
          if (myShares.length) apptPatch.paymentSplit = [{ method: payMethod, amount: round2(lineCharge - mySharesSum), installments: installments }].concat(myShares.map(function (e) { return { method: e.method, amount: e.amount, installments: e.installments }; }));
          var splitPct = null;
          if (isParceria) {
            splitPct = resolvedParceriaSplitPercent(box, l.rowPrefix + "-parceria-pct", appt, l.employee);
            if (canEditParceriaSplit) apptPatch.commissionPercent = splitPct;
          }
          freezeCommissionFields(appt, apptPatch, methods);
          DB.update("appointments", appt.id, apptPatch);

          if (isParceria) {
            // Mesmo raciocínio do modal de conclusão única — ver comentário
            // em openConcludeSingleModal.
            var lineSplit = Utils.apptCommissionSplit(Object.assign({}, appt, { price: amount, commissionPercent: splitPct }), l.employee);
            var salonAmount = round2(amount - lineSplit.mainCommission - lineSplit.assistantCommission);
            DB.insert("transactions", {
              type: "despesa", description: "Parceria - " + (service ? service.name : "Atendimento") + " - " + client.name + " (" + splitPct + "% profissional / " + round2(100 - splitPct) + "% salão)",
              amount: salonAmount, date: appt.date, categoryId: parceriaCatId(), costCenterId: costCenter ? costCenter.id : null,
              paymentMethod: payMethod, status: "pago",
              employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, reconciled: false
            });
          } else {
            var lineRevenue = round2(lineCharge);
            if (pendingShortfall > 0) {
              var take = Math.min(pendingShortfall, lineRevenue);
              lineRevenue = round2(lineRevenue - take);
              pendingShortfall = round2(pendingShortfall - take);
            }
            lineRevenue = round2(Math.max(0, lineRevenue - mySharesSum));
            var lineSplitBase = {
              type: "receita", description: (service ? service.name : "Atendimento") + " - " + client.name, date: appt.date, categoryId: category ? category.id : null, costCenterId: costCenter ? costCenter.id : null,
              status: "pago", employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, reconciled: false
            };
            myShares.forEach(function (e, ei) { DB.insert("transactions", splitTxnFrom(lineSplitBase, e, ei, myShares.length + 1)); });
            // Sinal cobrindo a linha inteira, ou cortesia (R$ 0,00): nada a lançar agora.
            if (lineRevenue > 0.004) {
              var lineTxn = {
                type: "receita", description: (service ? service.name : "Atendimento") + " - " + client.name + (lineDep > 0 ? " (restante — sinal de " + Utils.fmtMoney(lineDep) + " já recebido)" : ""), amount: lineRevenue,
                date: appt.date, categoryId: category ? category.id : null, costCenterId: costCenter ? costCenter.id : null,
                paymentMethod: payMethod, status: "pago", installments: installments, cardMachineId: cardMachineId, feePaidBy: feePaidBy,
                employeeId: appt.employeeId, clientId: appt.clientId, appointmentId: appt.id, reconciled: false
              };
              if (lineDep > 0) { lineTxn.depositAppliedAmount = lineDep; lineTxn.depositTxnId = l.dep.txn.id; }
              DB.insert("transactions", lineTxn);
            }
          }

          var tipEmp = Utils.moneyMaskToFloat(box.querySelector("#" + l.rowPrefix + "-tip-emp")) || 0;
          var tipAsst = l.assistant ? (Utils.moneyMaskToFloat(box.querySelector("#" + l.rowPrefix + "-tip-asst")) || 0) : 0;
          registerTip({ amount: tipEmp, employeeId: appt.employeeId, employeeLabel: l.employee ? l.employee.name : "Profissional", appt: appt, service: service, client: client, payMethod: payMethod, costCenter: costCenter });
          registerTip({ amount: tipAsst, employeeId: appt.assistantId, employeeLabel: l.assistant ? l.assistant.name : "Assistente", appt: appt, service: service, client: client, payMethod: payMethod, costCenter: costCenter });

          summaryParts.push(l.appt.time + " " + (service ? service.name : "Atendimento") + " (" + (l.employee ? l.employee.name : "-") + ")" + (isParceria ? " [Parceria " + splitPct + "%]" : ""));

          var rows = Utils.qsa(".insumo-item-row", box.querySelector("#" + l.rowPrefix + "-rows"));
          rows.forEach(function (row) {
            var tipo = row.querySelector(".ir-tipo").value;
            var productId = row.querySelector(".ir-produto").value;
            var qtd = parseFloat(row.querySelector(".ir-qtd").value) || 0;
            if (!productId || qtd <= 0) return;
            insumoCount++;
            if (tipo === "consumo") {
              if (window.Consumo) {
                var pctRaw = parseFloat(row.querySelector(".ir-pct").value);
                var employeeSharePercent = isNaN(pctRaw) ? 50 : Math.max(0, Math.min(100, pctRaw));
                try {
                  Consumo.register({ productId: productId, employeeId: appt.employeeId, appointmentId: appt.id, clientId: appt.clientId, date: appt.date, quantity: qtd, notes: service ? service.name : "", employeeSharePercent: employeeSharePercent });
                } catch (err) { Toast.show(String(err), "danger"); }
              }
            } else {
              var product = DB.get("products", productId);
              if (!product) return;
              var saleAmount = round2((product.salePrice || product.costPrice || 0) * qtd);
              // BUG CORRIGIDO (18/09/2026): mesmo padrão do "Movimentar
            // Estoque" (ver comentário em db.js/remoteMergeField) — usa
            // DB.mergeFieldUpdate para o desconto de estoque nunca apagar
            // uma movimentação concorrente do mesmo produto.
            DB.mergeFieldUpdate("products", productId, "currentStock", function (current) {
              return Math.max(0, round2((current || 0) - qtd));
            });
              DB.insert("stockMovements", { productId: productId, type: "saida", reason: "venda", quantity: qtd, date: appt.date, notes: "Levado por " + client.name + " (atendimento)" });
              DB.insert("transactions", {
                type: "receita", description: "Produto - " + product.name + " (" + client.name + ")", amount: saleAmount, date: appt.date,
                categoryId: revendaCat ? revendaCat.id : null, costCenterId: comercialCc ? comercialCc.id : null,
                paymentMethod: payMethod, status: "pago", installments: installments, cardMachineId: cardMachineId, feePaidBy: feePaidBy, employeeId: appt.employeeId, clientId: appt.clientId,
                productId: productId, saleQty: qtd, appointmentId: appt.id, reconciled: false
              });
            }
          });
        });

        if (!isParceria) {
          var mainCostCenter = DB.findOne("costCenters", function (c) { return c.key === "operacional"; });
          var mainCategory = lines[0] && lines[0].service ? DB.findOne("categories", function (c) { return c.id === lines[0].service.categoryId; }) : null;
          if (recRes.diff < -0.004 && recRes.shortfallChoice === "outra_forma") {
            var shortfallTotal = round2(Math.abs(recRes.diff));
            DB.insert("transactions", {
              type: "receita", description: "Complemento de pagamento - " + client.name,
              amount: shortfallTotal, date: lines[0].appt.date, categoryId: mainCategory ? mainCategory.id : null, costCenterId: mainCostCenter ? mainCostCenter.id : null,
              paymentMethod: recRes.shortfallPayMethod, status: "pago",
              clientId: client.id, appointmentId: lines[0].appt.id, reconciled: false
            });
          }
          // Crédito do cliente: usado agora (desconta), gerado agora (pagou
          // a mais) e/ou pendência (se optou por deixar em aberto).
          if (recRes.creditToUse > 0) applyCreditChange(client, -recRes.creditToUse, "Crédito utilizado no Fechar Conta (" + summaryParts.join(" + ") + ")", lines[0].appt);
          if (recRes.diff > 0.004) applyCreditChange(client, recRes.diff, "Pagamento a maior — crédito gerado (" + summaryParts.join(" + ") + ")", lines[0].appt);
          else if (recRes.diff < -0.004 && recRes.shortfallChoice === "pendencia") applyCreditChange(client, recRes.diff, "Pagamento a menor — pendência gerada (" + summaryParts.join(" + ") + ")", lines[0].appt);
        }
      });

      DB.log("Agenda", "Fechou conta consolidada de " + client.name + " (" + summaryParts.join(" + ") + ")" + (isParceria ? " como Parceria" : " — total " + Utils.fmtMoney(totalAmount) + (groupDepTotal > 0 ? " (sinais já recebidos: " + Utils.fmtMoney(groupDepTotal) + "; recebido agora: " + Utils.fmtMoney(round2(totalAmount - groupDepTotal)) + ")" : "")) + (insumoCount ? " com " + insumoCount + " item(ns) de insumo/produto" : "") +
        (extrasG.length ? " — pago em " + (extrasG.length + 1) + " formas: " + payMethod + " " + Utils.fmtMoney(round2(totalChargeG - extrasGSum)) + ", " + extrasG.map(function (e) { return e.method + (e.installments > 1 ? " " + e.installments + "x" : "") + " " + Utils.fmtMoney(e.amount); }).join(", ") : ""));
      // Um único pedido de avaliação por visita (não um por serviço), para
      // não mandar vários pedidos de avaliação seguidos para o mesmo
      // cliente por causa de um mesmo atendimento com vários serviços.
      if (window.Notificacoes) Notificacoes.queueReviewRequest(DB.get("appointments", lines[0].appt.id));
      Modal.close();
      Toast.show(isParceria ? "Conta fechada como Parceria: " + group.length + " atendimentos concluídos" : "Conta fechada: " + group.length + " atendimentos concluídos", "success");
      render();
      }, function (changed) {
        Modal.close();
        Toast.show((changed.length > 1 ? changed.length + " destes atendimentos foram alterados" : "Um destes atendimentos foi alterado") + " por outra pessoa enquanto você preenchia esta conclusão. Nada foi lançado — confira a agenda.", "danger", 7000);
        render();
      });
    });
  }

  function round2(n) { return Math.round(n * 100) / 100; }

  // Lança insumo/produto retroativamente num atendimento JÁ CONCLUÍDO — a
  // pedido do usuário (ele reportou "não aparece nada" ao tentar lançar
  // consumo num agendamento já concluído: até aqui, a seção de
  // Insumos/Produtos só existia dentro do fluxo de "Concluir Atendimento",
  // que só roda enquanto o status ainda é "agendado" — ver openApptModal/
  // extraActions). Reaproveita a mesma UI/lógica de linhas de insumo
  // (insumoRowHtml/wireInsumoRow) e o mesmo registro usado em
  // openConcludeSingleModal/openConcludeGroupModal, mas sem reabrir o
  // valor cobrado do serviço nem gerar de novo o lançamento financeiro do
  // atendimento (que já existe desde a conclusão original) — só soma
  // consumo/produto extra a partir de agora.
  // AJUSTAR TAXA / MAQUININHA DE ATENDIMENTO JÁ CONCLUÍDO (16/12/2026, pedido
  // do João): "pode ser que algum profissional esqueça de flegar ao fechar" —
  // depois de concluído, o master corrige, em cada pagamento (lançamento de
  // receita) do atendimento: forma, parcelas, maquininha e se a taxa foi
  // cobrada do cliente. Não muda valores nem o atendimento; só esses campos
  // dos lançamentos (o que muda a taxa do salão e o desconto de taxa do
  // profissional). Desconto de taxa já pago num fechamento não muda.
  function openAdjustFeeModal(appt) {
    if (Utils.apptConcludedLocked(appt)) { Toast.show(Utils.CONCLUDED_LOCK_MSG, "danger", 5000); return; }
    var service = DB.get("services", appt.serviceId);
    var client = DB.get("clients", appt.clientId);
    var txns = DB.all("transactions").filter(function (t) { return t.type === "receita" && t.appointmentId === appt.id; })
      .sort(function (x, y) { return (x.date || "").localeCompare(y.date || "") || String(x.createdAt || "").localeCompare(String(y.createdAt || "")); });
    var head = '<div class="small text-muted mb-12">' + Utils.escapeHtml(service ? service.name : "Serviço") + ' — ' + Utils.escapeHtml(client ? client.name : "Cliente") + ' (' + Utils.fmtDate(appt.date) + ' ' + appt.time + ')</div>';
    if (!txns.length) {
      Modal.open({ title: "Ajustar Taxa / Maquininha", bodyHtml: head + '<div class="small text-muted">Este atendimento não tem pagamento lançado (parceria, pacote, cortesia ou sinal de outro atendimento).</div>', footHtml: '<button class="btn btn-secondary" data-close-modal>Fechar</button>' });
      return;
    }
    var L = Utils.commissionLedger ? Utils.commissionLedger() : null;
    var methods = paymentMethods().filter(function (p) { return !p.isParceria && !p.isPackage; });
    var allMachines = DB.all("cardMachines");
    function machineOpts(sel) {
      return '<option value="">Maquininha do dia / média</option>' + allMachines.filter(function (m) { return m.active !== false || m.id === sel; })
        .map(function (m) { return '<option value="' + m.id + '"' + (m.id === sel ? " selected" : "") + '>' + Utils.escapeHtml(m.name) + (m.active === false ? " (inativa)" : "") + '</option>'; }).join("");
    }
    var rowsHtml = txns.map(function (t, i) {
      var paid = L && L.byKey["tax:" + t.id] && L.byKey["tax:" + t.id].closed;
      var kind = t.isTip ? "Gorjeta" : (t.productId ? "Produto" : (t.isDeposit ? "Sinal" : "Serviço"));
      return '<div class="af-row" data-i="' + i + '" style="border:1px solid var(--border-color);border-radius:8px;padding:10px 12px;margin-bottom:10px;">' +
        '<div class="flex items-center justify-between mb-8"><b>' + kind + ' · ' + Utils.fmtMoney(t.amount) + '</b><span class="small text-muted">' + Utils.fmtDate(t.date) + '</span></div>' +
        '<div class="form-grid">' +
          '<div class="form-field"><label>Forma</label><select class="af-method">' + Utils.withCurrentOption(methods.map(function (p) { return p.name; }), t.paymentMethod).map(function (n) { return '<option value="' + Utils.escapeHtml(n) + '"' + (n === t.paymentMethod ? " selected" : "") + '>' + Utils.escapeHtml(n) + '</option>'; }).join("") + '</select></div>' +
          '<div class="form-field af-inst-f"><label>Parcelas</label><select class="af-inst">' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(function (n) { return '<option value="' + n + '"' + ((Number(t.installments) || 1) === n ? " selected" : "") + '>' + n + 'x' + (n === 1 ? " (à vista)" : "") + '</option>'; }).join("") + '</select></div>' +
          '<div class="form-field af-mach-f"><label>Maquininha</label><select class="af-mach">' + machineOpts(t.cardMachineId || "") + '</select></div>' +
          '<div class="form-field af-payer-f" style="align-self:end;"><label class="flex items-center gap-8" style="cursor:pointer;font-weight:600;"><input type="checkbox" class="af-payer" style="width:auto;"' + (t.feePaidBy === "cliente" ? " checked" : "") + '> <span>Taxa cobrada do cliente</span></label></div>' +
        '</div>' +
        '<div class="small af-fee" style="margin-top:6px;"></div>' +
        (paid ? '<div class="small text-warning" style="margin-top:4px;"><i class="fa-solid fa-lock"></i> O desconto de taxa deste pagamento já entrou num fechamento de comissão pago — o valor pago não muda.</div>' : '') +
      '</div>';
    }).join("");
    var body = head + '<div class="small text-muted mb-12">Corrija a maquininha, as parcelas ou se a taxa foi cobrada do cliente. Os valores não mudam; a taxa do salão e o desconto de taxa do profissional são recalculados.</div>' + rowsHtml;
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="af-save">Salvar ajustes</button>';
    var box = Modal.open({ title: "Ajustar Taxa / Maquininha", wide: true, bodyHtml: body, footHtml: foot });
    function readRow(row, t) {
      var method = row.querySelector(".af-method").value;
      var isCredit = method === "Cartão de Crédito";
      var usesMachine = isCredit || method === "Cartão de Débito" || method === "Pix";
      return {
        paymentMethod: method,
        installments: isCredit ? (parseInt(row.querySelector(".af-inst").value, 10) || 1) : null,
        cardMachineId: usesMachine ? (row.querySelector(".af-mach").value || null) : null,
        feePaidBy: usesMachine && row.querySelector(".af-payer").checked ? "cliente" : null,
        _isCredit: isCredit, _usesMachine: usesMachine
      };
    }
    function syncRow(row) {
      var t = txns[Number(row.getAttribute("data-i"))];
      var d = readRow(row, t);
      row.querySelector(".af-inst-f").style.display = d._isCredit ? "" : "none";
      row.querySelector(".af-mach-f").style.display = d._usesMachine ? "" : "none";
      row.querySelector(".af-payer-f").style.display = d._usesMachine ? "" : "none";
      var f = Utils.machineFeeOf(Object.assign({}, t, { paymentMethod: d.paymentMethod, installments: d.installments, cardMachineId: d.cardMachineId, feePaidBy: d.feePaidBy }));
      var el = row.querySelector(".af-fee");
      if (d.feePaidBy) el.innerHTML = '<span class="text-success">Taxa cobrada do cliente — sem custo para o salão.</span>';
      else if (f.fee > 0) el.innerHTML = 'Taxa: ' + Utils.escapeHtml(f.machine ? f.machine.name : "") + ' ' + String(Math.round(f.rate * 1000) / 1000).replace(".", ",") + '% = <b>' + Utils.fmtMoney(f.fee) + '</b> (paga pelo salão' + (f.machine ? "" : "; sem maquininha definida") + ')';
      else el.innerHTML = '<span class="text-muted">Sem taxa.</span>';
    }
    Utils.qsa(".af-row", box).forEach(function (row) {
      row.addEventListener("change", function () { syncRow(row); });
      syncRow(row);
    });
    box.querySelector("#af-save").addEventListener("click", function () {
      var changes = [];
      Utils.qsa(".af-row", box).forEach(function (row) {
        var t = txns[Number(row.getAttribute("data-i"))];
        var d = readRow(row, t);
        var patch = { paymentMethod: d.paymentMethod, installments: d.installments, cardMachineId: d.cardMachineId, feePaidBy: d.feePaidBy };
        var before = { paymentMethod: t.paymentMethod, installments: t.installments || null, cardMachineId: t.cardMachineId || null, feePaidBy: t.feePaidBy || null };
        if (JSON.stringify(before) === JSON.stringify(patch)) return;
        changes.push({ t: t, patch: patch, before: before });
      });
      if (!changes.length) { Toast.show("Nada foi alterado", "info"); return; }
      var mName = function (id) { var m = id ? DB.get("cardMachines", id) : null; return m ? m.name : "do dia"; };
      DB.batch(function () { changes.forEach(function (c) { DB.update("transactions", c.t.id, c.patch); }); });
      DB.log("Agenda", "Ajustou a taxa/maquininha do atendimento concluído " + (service ? service.name : "") + " - " + (client ? client.name : "") + " (" + Utils.fmtDate(appt.date) + "): " +
        changes.map(function (c) {
          return Utils.fmtMoney(c.t.amount) + " " + c.before.paymentMethod + (c.before.installments > 1 ? " " + c.before.installments + "x" : "") + " / " + mName(c.before.cardMachineId) + (c.before.feePaidBy ? " / taxa do cliente" : "") +
            " → " + c.patch.paymentMethod + (c.patch.installments > 1 ? " " + c.patch.installments + "x" : "") + " / " + mName(c.patch.cardMachineId) + (c.patch.feePaidBy ? " / taxa do cliente" : " / taxa do salão");
        }).join("; "));
      if (Utils.invalidateCommissionLedger) Utils.invalidateCommissionLedger();
      Modal.close();
      Toast.show("Taxa/maquininha ajustada (" + changes.length + " pagamento" + (changes.length === 1 ? "" : "s") + ")", "success");
      render();
    });
  }

  function openAddInsumoModal(appt) {
    if (Utils.apptConcludedLocked(appt)) { Toast.show(Utils.CONCLUDED_LOCK_MSG, "danger", 5000); return; }
    var service = DB.get("services", appt.serviceId);
    var client = DB.get("clients", appt.clientId);
    var employee = DB.get("employees", appt.employeeId);
    var methods = paymentMethods();

    var body = '<div class="small text-muted mb-16">Atendimento já concluído: ' + Utils.escapeHtml(service ? service.name : "Serviço") + ' — ' + Utils.escapeHtml(client ? client.name : "Cliente") + ' (' + Utils.fmtDate(appt.date) + ' ' + appt.time + ').</div>' +
      '<div class="flex items-center justify-between mb-8">' +
        '<label style="font-weight:600;">Insumos / Produtos</label>' +
        '<button type="button" class="btn btn-sm btn-outline" id="ai-add-insumo"><i class="fa-solid fa-plus"></i> Adicionar item</button>' +
      '</div>' +
      '<div id="ai-insumo-rows"></div>' +
      '<div class="small text-muted mb-16">Consumo interno divide o custo com ' + Utils.escapeHtml(employee ? employee.name : "o profissional") + ' (percentual ajustável em cada item). "Levado pelo cliente" gera uma venda normal (usa a forma de pagamento abaixo).</div>' +
      '<div class="form-grid"><div class="form-field"><label>Forma de Pagamento (só para produto levado pelo cliente)</label><select id="ai-pay">' + methods.filter(function (p) { return !p.isPackage; }).map(function (p) { return '<option value="' + Utils.escapeHtml(p.name) + '">' + Utils.escapeHtml(p.name) + '</option>'; }).join("") + '</select></div></div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="ai-save">Salvar</button>';
    var box = Modal.open({ title: "Lançar Insumo/Produto", wide: true, bodyHtml: body, footHtml: foot });

    var rowsEl = box.querySelector("#ai-insumo-rows");
    function addRow() {
      rowsEl.insertAdjacentHTML("beforeend", insumoRowHtml(employee));
      wireInsumoRow(rowsEl.lastElementChild);
    }
    addRow();
    box.querySelector("#ai-add-insumo").addEventListener("click", addRow);

    box.querySelector("#ai-save").addEventListener("click", function () {
      var rows = Utils.qsa(".insumo-item-row", rowsEl);
      var revendaCat = DB.findOne("categories", function (c) { return c.name === "Venda de Produtos"; });
      var comercialCc = DB.findOne("costCenters", function (c) { return c.key === "comercial"; });
      var payMethod = box.querySelector("#ai-pay").value;
      var registeredCount = 0;

      DB.batch(function () {
        rows.forEach(function (row) {
          var tipo = row.querySelector(".ir-tipo").value;
          var productId = row.querySelector(".ir-produto").value;
          var qtd = parseFloat(row.querySelector(".ir-qtd").value) || 0;
          if (!productId || qtd <= 0) return;
          registeredCount++;
          if (tipo === "consumo") {
            if (window.Consumo) {
              var pctRaw = parseFloat(row.querySelector(".ir-pct").value);
              var employeeSharePercent = isNaN(pctRaw) ? 50 : Math.max(0, Math.min(100, pctRaw));
              try {
                Consumo.register({ productId: productId, employeeId: appt.employeeId, appointmentId: appt.id, clientId: appt.clientId, date: appt.date, quantity: qtd, notes: service ? service.name : "", employeeSharePercent: employeeSharePercent });
              } catch (err) { Toast.show(String(err), "danger"); }
            }
          } else {
            var product = DB.get("products", productId);
            if (!product) return;
            var saleAmount = round2((product.salePrice || product.costPrice || 0) * qtd);
            // BUG CORRIGIDO (18/09/2026): mesmo padrão do "Movimentar
            // Estoque" (ver comentário em db.js/remoteMergeField) — usa
            // DB.mergeFieldUpdate para o desconto de estoque nunca apagar
            // uma movimentação concorrente do mesmo produto.
            DB.mergeFieldUpdate("products", productId, "currentStock", function (current) {
              return Math.max(0, round2((current || 0) - qtd));
            });
            DB.insert("stockMovements", { productId: productId, type: "saida", reason: "venda", quantity: qtd, date: appt.date, notes: "Levado por " + (client ? client.name : "cliente") + " (atendimento)" });
            DB.insert("transactions", {
              type: "receita", description: "Produto - " + product.name + " (" + (client ? client.name : "cliente") + ")", amount: saleAmount, date: appt.date,
              categoryId: revendaCat ? revendaCat.id : null, costCenterId: comercialCc ? comercialCc.id : null,
              paymentMethod: payMethod, status: "pago", employeeId: appt.employeeId, clientId: appt.clientId,
              productId: productId, saleQty: qtd, appointmentId: appt.id, reconciled: false
            });
          }
        });
      });

      if (registeredCount === 0) { Toast.show("Selecione um produto e informe a quantidade", "danger"); return; }

      DB.log("Agenda", "Lançou insumo/produto retroativo no atendimento já concluído de " + appt.date + " " + appt.time + " (" + registeredCount + " item(ns))");
      Modal.close();
      Toast.show(registeredCount > 1 ? registeredCount + " itens lançados com sucesso" : "Item lançado com sucesso", "success");
      render();
    });
  }

  // Cargos que sempre contaram como "realiza serviços" antes desse campo
  // existir no funcionário (ver employeePerformsServices) — usado só como
  // valor padrão para quem já estava cadastrado antes desse recurso, para
  // não mudar o comportamento de ninguém que já existia.
  var LEGACY_SERVICE_ROLES = ["Cabeleireiro(a)", "Manicure e Pedicure", "Esteticista", "Maquiador(a)"];
  // Funcionário sem o campo performsServices salvo (cadastros de antes
  // desse recurso existir): mantém o comportamento de sempre — aparecia
  // na Agenda quando o cargo era um dos que já atendiam cliente.
  function employeePerformsServices(e) {
    return e.performsServices !== undefined ? !!e.performsServices : LEGACY_SERVICE_ROLES.indexOf(e.role) !== -1;
  }

  function openApptModal(id, presets) {
    presets = presets || {};
    var a = id ? DB.get("appointments", id) : null;
    // Atendimento concluído (19/11/2026): somente leitura para quem não é
    // master; o master edita, mas com aviso/confirmação (ver topo do arquivo).
    var isConcludedAppt = !!(a && a.status === "concluido");
    var concludedLocked = Utils.apptConcludedLocked(a);
    // Serviços sintéticos de pacote (isPackageService:true — ver
    // packageServiceFor) ficam fora do combo normal de Serviço: reception
    // nunca os seleciona à mão, só através do fluxo dedicado de pacotes
    // abaixo (modo "Sessão de um pacote já comprado"/"Vender novo pacote").
    var services = DB.all("services").filter(function (s) { return !s.isPackageService; }).sort(function (x, y) { return String(x.group || "").localeCompare(String(y.group || "")) || String(x.name || "").localeCompare(String(y.name || "")); });
    var employees = DB.all("employees").filter(function (e) { return e.status === "ativo" && employeePerformsServices(e); }).sort(function (x, y) { return x.name.localeCompare(y.name); });
    var allActiveEmployees = DB.all("employees").filter(function (e) { return e.status === "ativo"; }).sort(function (x, y) { return x.name.localeCompare(y.name); });
    var clients = DB.all("clients").sort(function (x, y) { return x.name.localeCompare(y.name); });
    var treatmentPackages = DB.getTreatmentPackages();
    var isPackageLinked = !!(a && a.packagePurchaseId);
    var linkedPackagePurchase = null;
    if (isPackageLinked) {
      var linkedClient = DB.get("clients", a.clientId);
      linkedPackagePurchase = linkedClient ? (linkedClient.packages || []).find(function (pp) { return pp.id === a.packagePurchaseId; }) : null;
    }

    var hasAssistant = !!(a && a.assistantId);
    var canEditCommission = !window.Approvals || Approvals.isAdmin();
    var currentEmployee = a ? DB.all("employees").find(function (e) { return e.id === a.employeeId; }) : null;
    var currentAssistant = a && a.assistantId ? DB.all("employees").find(function (e) { return e.id === a.assistantId; }) : null;

    // Sinal no Agendamento — estado do bloco (ver apptHasDeposit/depositTxnOf):
    // o lançamento financeiro, quando existe, é a fonte da verdade dos valores.
    var depTxn = a ? depositTxnOf(a) : null;
    var depHas = apptHasDeposit(a);
    var depView = depHas ? {
      amount: depTxn ? Number(depTxn.amount) : Number(a.depositAmount),
      method: depTxn ? depTxn.paymentMethod : a.depositMethod,
      date: depTxn ? depTxn.date : (a.depositDate || ""),
      installments: depTxn ? depTxn.installments : (a.depositInstallments || null),
      machineId: depTxn ? depTxn.cardMachineId : (a.depositMachineId || null)
    } : null;
    var depApplied = !!(a && a.depositApplied);
    var depReconciled = !!(depTxn && depTxn.reconciled);
    var depSessionBlocked = !!(a && a.packagePurchaseId && a.packageSessionIndex > 1);
    // Depois de concluído o atendimento (valor cheio já cobrado): nem registrar nem
    // alterar sinal — senão o dinheiro seria contado em dobro.
    var depConcludedBlocked = !!(a && a.status === "concluido");
    var depReadOnly = depApplied || depReconciled || depSessionBlocked || depConcludedBlocked;
    var depNote = "";
    if (depApplied) depNote = "Este sinal já foi abatido na conclusão do atendimento e não pode mais ser alterado aqui. Para corrigir, ajuste o lançamento em Lançamentos.";
    else if (depReconciled) depNote = "O lançamento deste sinal já foi conciliado com o extrato bancário e não pode ser alterado aqui. Para corrigir, desfaça a conciliação em Conciliação Bancária.";
    else if (depSessionBlocked) depNote = "Sessão de pacote já pago: não há valor a cobrar, então não se registra sinal nela.";
    else if (depConcludedBlocked) depNote = "Atendimento já concluído: não é possível registrar sinal depois da conclusão (o valor já foi cobrado por inteiro).";
    else if (depHas && !depTxn && a.depositTxnId) depNote = "O lançamento financeiro deste sinal não foi encontrado em Lançamentos (foi excluído?). Para lançar de novo, altere o valor ou a forma e salve.";
    else if (depHas && !depTxn) depNote = "Este sinal foi registrado antes da integração com o financeiro: ao salvar o agendamento ele será lançado em Lançamentos.";
    var depMethodNames_ = depositMethodNames(depView ? depView.method : "");

    // Um pedido de alteração de comissão feito ANTES do agendamento existir
    // (tela de Novo Agendamento) não tem um appointmentId para anexar ainda
    // — fica guardado aqui e só vira uma solicitação de verdade (Approvals.request)
    // no momento do "Salvar Agendamento", usando o id recém-criado.
    var pendingCommissionRequest = null;

    function commissionFieldHtml(opts) {
      // opts: { id, label, currentValue, defaultRate, forceEditable }
      if (canEditCommission || opts.forceEditable) {
        return '<div class="form-field"><label>' + opts.label + '</label><input type="number" step="0.1" min="0" max="100" id="' + opts.id + '" placeholder="Padrão do funcionário" value="' + (opts.currentValue != null ? opts.currentValue : "") + '"></div>';
      }
      var displayVal = opts.currentValue != null ? opts.currentValue + "%" : (opts.defaultRate != null ? "Padrão do funcionário (" + opts.defaultRate + "%)" : "Padrão do funcionário");
      return '<div class="form-field"><label>' + opts.label + '</label>' +
        '<input type="text" id="' + opts.id + '-display" value="' + displayVal + '" disabled>' +
        '<div class="commission-request-row" id="' + opts.id + '-req-row">' +
          '<a href="#" class="small" id="' + opts.id + '-req-link">Solicitar alteração</a>' +
          '<div class="commission-request-form" id="' + opts.id + '-req-form" style="display:none;">' +
            '<input type="number" step="0.1" min="0" max="100" id="' + opts.id + '-req-value" placeholder="Nova comissão (%)" style="max-width:140px;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="' + opts.id + '-req-send">Enviar solicitação</button>' +
            '<button type="button" class="btn btn-sm btn-ghost" id="' + opts.id + '-req-cancel">Cancelar</button>' +
          '</div>' +
        '</div>' +
        '</div>';
    }

    // Duração inicial mostrada no campo "Duração (min)": o valor já ajustado
    // do agendamento (a.durationMin), quando existir; senão a duração
    // cadastrada no serviço já selecionado (o serviço do agendamento em
    // edição, ou o primeiro da lista — mesmo serviço que o <select> abaixo
    // seleciona por padrão quando não há nenhum "selected" explícito).
    var apptModalInitialDuration = (function () {
      if (a && a.durationMin != null) return a.durationMin;
      // Em edição, o serviço do agendamento pode ser um serviço sintético de
      // pacote (isPackageService:true) — esses ficam de propósito fora da
      // lista `services` (filtrada, ver acima), então busca-se direto no
      // banco em vez de procurar na lista filtrada, senão a duração cairia
      // no fallback de 30min em vez dos 60min fixos do pacote.
      // Novo agendamento (28/12/2026, pedido da equipe): o campo Serviço
      // abre VAZIO — antes vinha com o primeiro serviço da lista e era
      // preciso apagar para digitar. Duração/valor entram quando o serviço
      // é escolhido (fillFromService).
      var svcId = a ? a.serviceId : null;
      var svc = svcId ? DB.get("services", svcId) : null;
      return (svc && svc.durationMin) ? svc.durationMin : 30;
    })();

    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Cliente</label>' +
        '<div class="flex gap-8" style="align-items:center;">' +
          '<div style="flex:1;">' + NameCombo.html({ id: "am-client", items: clients.map(function (c) { return { id: c.id, label: c.name }; }), value: a ? a.clientId : "", placeholder: "Nome e sobrenome do cliente" }) + '</div>' +
          (window.ClientesQuick ? '<button type="button" class="btn btn-sm btn-outline" id="am-new-client" style="white-space:nowrap;"><i class="fa-solid fa-user-plus"></i> Criar novo cliente</button>' : "") +
        '</div>' +
      '</div>' +
      (!a ?
        '<div class="form-field full"><label>Tipo de Atendimento</label><select id="am-appt-mode">' +
          '<option value="avulso">Atendimento avulso</option>' +
          '<option value="session">Sessão de um pacote já comprado</option>' +
          '<option value="sell">Vender novo pacote de tratamento</option>' +
        '</select></div>' +
        '<div class="form-field full" id="am-package-session-block" style="display:none;">' +
          '<label>Pacote do Cliente</label><select id="am-package-purchase"></select>' +
          '<div class="hint" id="am-package-session-info" style="margin-top:6px;"></div>' +
        '</div>' +
        '<div class="form-field full" id="am-package-sell-block" style="display:none;">' +
          '<div class="form-grid">' +
            '<div class="form-field"><label>Pacote</label><select id="am-package-def">' + treatmentPackages.map(function (pk) { return '<option value="' + pk.id + '">' + Utils.escapeHtml(pk.name) + '</option>'; }).join("") + '</select></div>' +
            '<div class="form-field"><label>Tamanho do Cabelo</label><select id="am-package-size">' + PACKAGE_SIZES.map(function (sz) { return '<option value="' + sz.key + '">' + sz.label + '</option>'; }).join("") + '</select></div>' +
          '</div>' +
          '<div class="hint" id="am-package-sell-info" style="margin-top:6px;"></div>' +
        '</div>'
      : (isPackageLinked ?
        '<div class="form-field full"><div style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px;background:var(--gray-50);font-size:13px;">' +
          'Sessão ' + a.packageSessionIndex + ' de ' + (linkedPackagePurchase ? linkedPackagePurchase.sessionsTotal : "?") + ' do pacote "' + (linkedPackagePurchase ? Utils.escapeHtml(linkedPackagePurchase.packageName) + " (" + Utils.escapeHtml(linkedPackagePurchase.sizeLabel) + ")" : "") + '". ' +
          'O profissional que concluir esta sessão recebe comissão sobre o valor diluído (' + Utils.fmtMoney(a.price) + ').' +
        '</div></div>'
      : "")) +
      '<div class="form-field full" id="am-service-wrap"' + (isPackageLinked ? ' style="display:none;"' : "") + '><label>Serviço</label>' + NameCombo.html({ id: "am-service", items: services.map(function (s) { return { id: s.id, label: s.name + " (" + s.group + ")" }; }), value: a ? a.serviceId : "", placeholder: "Nome do serviço" }) + '</div>' +
      '<div class="form-field"><label>Profissional</label>' + NameCombo.html({ id: "am-employee", items: [], value: "", placeholder: "Nome e sobrenome do profissional" }) + '</div>' +
      '<div class="form-field" id="am-price-wrap"' + (isPackageLinked ? ' style="display:none;"' : "") + '><label>Valor (R$)</label><input type="text" id="am-price"></div>' +
      '<div class="form-field"><label>Data</label><input type="date" id="am-date" value="' + (a ? a.date : (presets.date || selectedDate)) + '"></div>' +
      '<div class="form-field"><label>Hora</label><input type="time" id="am-time" value="' + (a ? a.time : (presets.time || "09:00")) + '"></div>' +
      '<div class="form-field"><label>Duração (min)</label><input type="number" id="am-duration" min="5" step="5" value="' + apptModalInitialDuration + '"></div>' +
      '<div class="form-field full"><div class="small text-muted">Ajuste aqui se o atendimento durar mais (ou menos) do que o padrão do serviço. Isso não move outros agendamentos automaticamente — ajuste a agenda manualmente se precisar.</div></div>' +
      // Status de um atendimento CONCLUÍDO fica travado até para o master
      // (19/11/2026): voltar para "Agendado"/"Cancelado" aqui não estorna a
      // receita, a gorjeta nem o consumo já lançados na conclusão — reconcluir
      // depois lançaria a receita em dobro. Para desfazer, ajuste em Lançamentos.
      '<div class="form-field"><label>Status</label><select id="am-status"' + (isConcludedAppt ? ' disabled title="Atendimento concluído: o status não pode ser alterado aqui (a receita já foi lançada). Para desfazer, ajuste em Lançamentos."' : '') + '>' +
        '<option value="agendado"' + (a && a.status === "agendado" ? " selected" : "") + '>Agendado</option>' +
        '<option value="concluido"' + (a && a.status === "concluido" ? " selected" : "") + '>Concluído</option>' +
        '<option value="faltou"' + (a && a.status === "faltou" ? " selected" : "") + '>Faltou</option>' +
        '<option value="cancelado"' + (a && a.status === "cancelado" ? " selected" : "") + '>Cancelado</option>' +
        '</select></div>' +
      commissionFieldHtml({ id: "am-comm-pct", label: "Comissão do Profissional (%)", currentValue: a ? a.commissionPercent : null, defaultRate: currentEmployee ? currentEmployee.commissionRate : null }) +
      // Forma de pagamento usada ao concluir o atendimento — só exibição
      // (somente leitura), só aparece quando o atendimento está concluído e
      // tem a forma de pagamento gravada (ver openConcludeSingleModal /
      // openConcludeGroupModal / openConcludePackageSessionModal). Atendimentos
      // concluídos antes desta gravação existir não têm a.paymentMethod e por
      // isso ficam sem o campo, em vez de mostrar algo incorreto.
      (a && a.status === "concluido" && a.paymentMethod ?
        '<div class="form-field full"><label>Forma de Pagamento</label><input type="text" value="' + Utils.escapeHtml(a.paymentMethod) + (a.installments > 1 ? " (" + a.installments + "x)" : "") + '" disabled></div>'
      : "") +
      // Sinal no Agendamento (ver apptHasDeposit no topo do arquivo): vira receita
      // vinculada ao agendamento e é abatido na conclusão.
      '<div class="form-field full" id="am-dep-wrap" style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px;">' +
        '<div class="form-grid">' +
          '<div class="form-field"><label>Sinal no Agendamento</label><select id="am-dep-paid"' + (depReadOnly ? " disabled" : "") + '>' +
            '<option value="nao">Não houve sinal</option>' +
            '<option value="sim"' + (depHas ? " selected" : "") + '>Sim, recebeu sinal</option>' +
          '</select></div>' +
          '<div id="am-dep-fields" class="form-grid" style="grid-column:1/-1;display:' + (depHas ? "grid" : "none") + ';">' +
            '<div class="form-field"><label>Valor do sinal (R$)</label><input type="text" id="am-dep-amount" inputmode="decimal"' + (depReadOnly ? " disabled" : "") + '></div>' +
            '<div class="form-field"><label>Forma de pagamento do sinal</label><select id="am-dep-method"' + (depReadOnly ? " disabled" : "") + '>' +
              '<option value="">Selecione...</option>' +
              depMethodNames_.map(function (n) { return '<option value="' + Utils.escapeHtml(n) + '"' + (depView && depView.method === n ? " selected" : "") + '>' + Utils.escapeHtml(n) + '</option>'; }).join("") +
            '</select></div>' +
            '<div class="form-field"><label>Data do recebimento</label><input type="date" id="am-dep-date" max="' + Utils.todayISO() + '" value="' + (depView && depView.date ? depView.date : Utils.todayISO()) + '"' + (depReadOnly ? " disabled" : "") + '></div>' +
            installmentsFieldHtml("am-dep") +
            machineSelectFieldHtml("am-dep") +
          '</div>' +
          '<div class="form-field full"><div class="small text-muted">' + (depNote ? '<i class="fa-solid fa-circle-info"></i> ' + depNote : 'O sinal é lançado no financeiro como receita, na data do recebimento, e abatido automaticamente do valor a receber ao concluir o atendimento — assim o cliente não paga duas vezes e a receita não é contada em dobro. Comissão e valor do atendimento não mudam.') + '</div></div>' +
        '</div>' +
      '</div>' +
      '</div>' +
      '<div class="divider" style="margin:14px 0;"></div>' +
      '<div class="form-grid">' +
        '<div class="form-field full"><label class="flex items-center gap-6" style="font-weight:600;"><input type="checkbox" id="am-has-assistant" style="width:auto;"' + (hasAssistant ? " checked" : "") + '> Incluir assistente neste atendimento</label></div>' +
        '<div id="am-assistant-fields" class="form-grid" style="grid-column:1/-1;display:' + (hasAssistant ? "grid" : "none") + ';">' +
          '<div class="form-field"><label>Assistente</label>' + NameCombo.html({ id: "am-assistant", items: allActiveEmployees.map(function (e) { return { id: e.id, label: e.name }; }), value: a ? a.assistantId : "", placeholder: "Nome e sobrenome do assistente" }) + '</div>' +
          commissionFieldHtml({ id: "am-assistant-pct", label: "Comissão do Assistente (%)", currentValue: a && a.assistantCommissionPercent != null ? a.assistantCommissionPercent : 10, defaultRate: currentAssistant ? currentAssistant.commissionRate : null, forceEditable: true }) +
        '</div>' +
      '</div>' +
      '<div class="divider" style="margin:14px 0;"></div>' +
      // Outros serviços da mesma visita (16/09/2026, continuação) — a
      // pedido do usuário: cliente que faz mais de um serviço na mesma
      // visita (ex.: alisamento e depois corte), cada um podendo ter um
      // profissional diferente. Cada serviço adicionado aqui vira um
      // atendimento (linha) próprio, do mesmo cliente/data — o MESMO
      // modelo que o sistema já usa para "Fechar Conta" (múltiplos
      // atendimentos "agendado" do mesmo cliente no mesmo dia, ver
      // concludeAppointment/openConcludeChoiceModal acima). Nenhuma
      // mudança na estrutura de dados de appointments: isso só oferece uma
      // forma mais rápida de criar vários de uma vez. Fica sempre visível
      // (não depende de Tipo de Atendimento nem de sessão de pacote) — o
      // serviço extra é sempre um atendimento avulso independente.
      '<div class="form-field full" id="am-extra-wrap">' +
        '<label class="flex items-center justify-between" style="width:100%;">' +
          '<span>Outros serviços desta visita</span>' +
          '<button type="button" class="btn btn-sm btn-outline" id="am-add-service"><i class="fa-solid fa-plus"></i> Adicionar outro serviço</button>' +
        '</label>' +
        '<div class="small text-muted" style="margin:4px 0 10px;">Use quando o cliente fizer mais de um serviço na mesma visita (ex.: alisamento e depois corte) — cada serviço vira um atendimento próprio, com profissional, comissão e assistente próprios, se precisar. Outros detalhes desse serviço extra ficam para editar depois, abrindo aquele atendimento.</div>' +
        '<div id="am-extra-existing"></div>' +
        '<div id="am-extra-services"></div>' +
      '</div>' +
      apptCreatorHtml(a);

    var extraActions = "";
    if (a && a.status === "agendado") {
      extraActions = '<button class="btn btn-outline" id="am-conclude" type="button">Concluir</button>' +
        '<button class="btn btn-ghost" id="am-noshow" type="button">Marcar Falta</button>';
    } else if (a && a.status === "concluido") {
      // A pedido do usuário: antes não havia nenhuma forma de lançar
      // insumo/produto num atendimento já concluído por aqui (só existia
      // dentro do fluxo de "Concluir" em si) — ver openAddInsumoModal acima.
      extraActions = '<button class="btn btn-outline" id="am-add-insumo" type="button"><i class="fa-solid fa-box"></i> Lançar Insumo/Produto</button>' +
        '<button class="btn btn-outline" id="am-adjust-fee" type="button"><i class="fa-solid fa-credit-card"></i> Ajustar Taxa / Maquininha</button>';
    }
    var delBtn = a ? '<button class="btn btn-ghost" id="am-delete" type="button" style="color:var(--color-danger);">Excluir</button>' : "";
    var foot = delBtn + extraActions + '<button class="btn btn-secondary" data-close-modal>Fechar</button><button class="btn btn-primary" id="am-save">Salvar Agendamento</button>';
    var box = Modal.open({ title: concludedLocked ? "Atendimento Concluído (somente leitura)" : (a ? "Editar Agendamento" : "Novo Agendamento"), wide: true, bodyHtml: body, footHtml: foot });
    Utils.wireMoneyMask(box.querySelector("#am-price"), a ? a.price : 0);
    Utils.wireMoneyMask(box.querySelector("#am-dep-amount"), depView ? depView.amount : 0);
    var depInstCtrl = wireInstallmentsField(box, "am-dep", box.querySelector("#am-dep-method"));
    (function wireDeposit() {
      var sel = box.querySelector("#am-dep-paid"), fields = box.querySelector("#am-dep-fields");
      var methSel = box.querySelector("#am-dep-method"), machField = box.querySelector("#am-dep-machine-field");
      function syncMachine() {
        var isCard = methSel.value === "Cartão de Crédito" || methSel.value === "Cartão de Débito";
        if (machField) machField.style.display = isCard ? "" : "none";
        if (!isCard) { var ms = box.querySelector("#am-dep-machine"); if (ms) ms.value = ""; }
      }
      sel.addEventListener("change", function () { fields.style.display = sel.value === "sim" ? "grid" : "none"; });
      methSel.addEventListener("change", syncMachine);
      if (depView && depView.installments && methSel.value === "Cartão de Crédito") box.querySelector("#am-dep-installments").value = String(depView.installments);
      if (depView && depView.machineId) { var ms0 = box.querySelector("#am-dep-machine"); if (ms0) ms0.value = depView.machineId; }
      syncMachine();
    })();

    var amClientCombo = NameCombo.wire(box, { id: "am-client", items: clients.map(function (c) { return { id: c.id, label: c.name }; }) });
    var amEmployeeCombo = NameCombo.wire(box, { id: "am-employee", items: [] });
    var amAssistantCombo = NameCombo.wire(box, { id: "am-assistant", items: allActiveEmployees.map(function (e) { return { id: e.id, label: e.name }; }) });

    // Preenche o campo de comissão do profissional automaticamente com a
    // taxa padrão cadastrada no funcionário (Funcionários → Comissão), sem
    // travar a edição manual: só atualiza o campo se ele ainda não tiver
    // sido alterado à mão pelo usuário (compara com o último valor que a
    // própria função preencheu, guardado em data-auto-value).
    function updateDefaultCommission() {
      var commInput = box.querySelector("#am-comm-pct");
      if (!commInput || a) return; // em edição de um agendamento existente não sobrescreve o valor já salvo
      var empSel = box.querySelector("#am-employee");
      var emp = empSel && empSel.value ? DB.get("employees", empSel.value) : null;
      var autoVal = emp && emp.commissionRate != null ? String(emp.commissionRate) : "";
      var lastAuto = commInput.getAttribute("data-auto-value") || "";
      if (commInput.value === "" || commInput.value === lastAuto) {
        commInput.value = autoVal;
        commInput.setAttribute("data-auto-value", autoVal);
      }
    }

    // Lista todos os funcionários que realizam serviços (ver
    // employeePerformsServices) como opção de Profissional — não filtra
    // mais por um grupo de serviço específico do cargo.
    function fillEmployeesFor() {
      var presetEmployeeId = a ? a.employeeId : presets.employeeId;
      amEmployeeCombo.setItems(employees.map(function (e) { return { id: e.id, label: e.name }; }));
      if (presetEmployeeId) amEmployeeCombo.setValue(presetEmployeeId);
      updateDefaultCommission();
    }
    var servicesById = {};
    services.forEach(function (s) { servicesById[s.id] = s; });

    // Preenche Valor (R$)/Duração a partir do serviço escolhido — a pedido
    // do usuário (16/09/2026), agora sempre que o campo Serviço MUDA
    // (onChange abaixo), inclusive editando um agendamento já existente
    // (antes só acontecia em "Novo Agendamento"; trocar o serviço numa
    // edição deixava o Valor antigo, do serviço anterior, parado ali). O
    // preenchimento inicial ao ABRIR o modal (mais abaixo) continua só em
    // "Novo Agendamento" — abrir para editar não deve mexer em nada antes
    // de qualquer ação do usuário.
    function fillFromService(svc) {
      Utils.setMoneyMaskValue(box.querySelector("#am-price"), svc ? svc.price : 0);
      var durInput = box.querySelector("#am-duration");
      if (durInput) durInput.value = svc ? (svc.durationMin || 30) : 30;
    }
    var amServiceCombo = NameCombo.wire(box, {
      id: "am-service",
      items: services.map(function (s) { return { id: s.id, label: s.name + " (" + s.group + ")" }; }),
      onChange: function (item) { fillFromService(item ? servicesById[item.id] : null); }
    });
    fillEmployeesFor();
    // Sem nenhum serviço cadastrado (Configurações → Serviços) o campo de
    // Serviço fica vazio — nada para preencher.
    if (!a && amServiceCombo.getValue()) fillFromService(servicesById[amServiceCombo.getValue()]);
    if (!a && !services.length) {
      Toast.show("Nenhum serviço cadastrado ainda. Cadastre serviços em Configurações antes de criar agendamentos.", "danger");
    }

    // ---------------- Pacote de Tratamento (só em Novo Agendamento) ----------------
    // "am-appt-mode" só existe no HTML quando !a — ver body acima. Alterna a
    // visibilidade de Serviço/Valor (normal) × os blocos de pacote, e ajusta
    // a Duração automaticamente para 60min nos modos de pacote (fixo, ver
    // packageServiceFor). A validação/gravação de verdade acontece só no
    // clique de "Salvar Agendamento" (#am-save).
    var apptModeSelEl = box.querySelector("#am-appt-mode");
    if (apptModeSelEl) {
      var serviceWrapEl = box.querySelector("#am-service-wrap");
      var priceWrapEl = box.querySelector("#am-price-wrap");
      var sessionBlockEl = box.querySelector("#am-package-session-block");
      var sellBlockEl = box.querySelector("#am-package-sell-block");
      var pkgPurchaseSelEl = box.querySelector("#am-package-purchase");
      var pkgSessionInfoEl = box.querySelector("#am-package-session-info");
      var pkgDefSelEl = box.querySelector("#am-package-def");
      var pkgSizeSelEl = box.querySelector("#am-package-size");
      var pkgSellInfoEl = box.querySelector("#am-package-sell-info");

      function refreshPackageSessionOptions() {
        var clientId = box.querySelector("#am-client").value;
        var client = clientId ? DB.get("clients", clientId) : null;
        var opts = (client && client.packages || []).filter(function (pp) { return (pp.sessionsTotal - (pp.appointmentIds || []).length) > 0; });
        if (!opts.length) {
          pkgPurchaseSelEl.innerHTML = '<option value="">' + (clientId ? "Nenhum pacote com sessão disponível para este cliente" : "Selecione o cliente primeiro") + '</option>';
          pkgSessionInfoEl.textContent = "";
          return;
        }
        pkgPurchaseSelEl.innerHTML = opts.map(function (pp) {
          var used = (pp.appointmentIds || []).length;
          return '<option value="' + pp.id + '">' + Utils.escapeHtml(pp.packageName) + " - " + Utils.escapeHtml(pp.sizeLabel) + " (sessão " + (used + 1) + " de " + pp.sessionsTotal + ")</option>";
        }).join("");
        updateSessionInfo();
      }
      function updateSessionInfo() {
        var clientId = box.querySelector("#am-client").value;
        var client = clientId ? DB.get("clients", clientId) : null;
        var pp = client && pkgPurchaseSelEl.value ? (client.packages || []).find(function (x) { return x.id === pkgPurchaseSelEl.value; }) : null;
        pkgSessionInfoEl.textContent = pp ? ("Valor diluído desta sessão: " + Utils.fmtMoney(pp.totalPrice / pp.sessionsTotal) + " — é sobre esse valor que a comissão do profissional é calculada.") : "";
      }
      function refreshPackageSellInfo() {
        if (!treatmentPackages.length) { pkgSellInfoEl.textContent = "Nenhum pacote cadastrado ainda. Cadastre em Configurações → Pacotes."; return; }
        var pkDef = treatmentPackages.find(function (pk) { return pk.id === pkgDefSelEl.value; });
        if (!pkDef) { pkgSellInfoEl.textContent = ""; return; }
        var sessionsTotal = pkDef.sessionsTotal || 4;
        var total = (pkDef.prices || {})[pkgSizeSelEl.value] || 0;
        pkgSellInfoEl.textContent = "Valor total (cobrado do cliente nesta 1ª sessão): " + Utils.fmtMoney(total) + " em " + sessionsTotal + " sessões — valor diluído por sessão: " + Utils.fmtMoney(total / sessionsTotal) + " (base da comissão do profissional em cada sessão).";
      }
      function applyModeVisibility() {
        var mode = apptModeSelEl.value;
        serviceWrapEl.style.display = mode === "avulso" ? "" : "none";
        priceWrapEl.style.display = mode === "avulso" ? "" : "none";
        sessionBlockEl.style.display = mode === "session" ? "" : "none";
        sellBlockEl.style.display = mode === "sell" ? "" : "none";
        // sessão de pacote já pago não tem valor a cobrar: sem sinal
        var depWrapEl = box.querySelector("#am-dep-wrap");
        if (depWrapEl) depWrapEl.style.display = mode === "session" ? "none" : "";
        if (mode === "avulso") {
          if (amServiceCombo.getValue()) fillFromService(servicesById[amServiceCombo.getValue()]);
        } else {
          var durInput = box.querySelector("#am-duration");
          if (durInput) durInput.value = 60;
          if (mode === "session") refreshPackageSessionOptions(); else refreshPackageSellInfo();
        }
      }
      apptModeSelEl.addEventListener("change", applyModeVisibility);
      pkgPurchaseSelEl.addEventListener("change", updateSessionInfo);
      pkgDefSelEl.addEventListener("change", refreshPackageSellInfo);
      pkgSizeSelEl.addEventListener("change", refreshPackageSellInfo);
      box.querySelector("#am-client").addEventListener("change", function () { if (apptModeSelEl.value === "session") refreshPackageSessionOptions(); });
      refreshPackageSellInfo();
    }

    // ---------------- Outros serviços da mesma visita (16/09/2026, continuação) ----------------
    // Ver comentário no HTML acima (#am-extra-wrap). Cada linha adicionada
    // aqui vira um NameCombo de Serviço + um de Profissional + Horário/
    // Duração/Valor, com ids únicos por linha (am-extra-1, am-extra-2...).
    // A leitura/gravação de verdade acontece no clique de "Salvar
    // Agendamento" (#am-save), mais abaixo.
    var extraRows = []; // ids das linhas ainda ativas (não removidas)
    var extraRowSeq = 0;
    var extraContainerEl = box.querySelector("#am-extra-services");
    // Solicitações de alteração de comissão (usuários não-Administrador)
    // feitas numa linha de serviço adicional ANTES de esse atendimento
    // existir de verdade — mesma lógica de `pendingCommissionRequest`
    // acima, mas uma por linha (rowId), já que cada serviço adicional vira
    // seu próprio atendimento só no clique de "Salvar Agendamento".
    var extraPendingCommissionRequests = {};

    // Mesmo auto-preenchimento de `updateDefaultCommission`/
    // `updateDefaultAssistantCommission` acima, só que parametrizado por
    // rowId para funcionar em qualquer linha de "Serviço adicional".
    function updateExtraDefaultCommission(rowId) {
      var commInput = box.querySelector("#" + rowId + "-comm-pct");
      if (!commInput) return; // não-Administrador: campo é só leitura (ver commissionFieldHtml)
      var empSel = box.querySelector("#" + rowId + "-employee");
      var emp = empSel && empSel.value ? DB.get("employees", empSel.value) : null;
      var autoVal = emp && emp.commissionRate != null ? String(emp.commissionRate) : "";
      var lastAuto = commInput.getAttribute("data-auto-value") || "";
      if (commInput.value === "" || commInput.value === lastAuto) {
        commInput.value = autoVal;
        commInput.setAttribute("data-auto-value", autoVal);
      }
    }
    function updateExtraDefaultAssistantCommission(rowId) {
      var pctInput = box.querySelector("#" + rowId + "-assistant-pct");
      if (!pctInput) return;
      var asstSel = box.querySelector("#" + rowId + "-assistant");
      var asst = asstSel && asstSel.value ? DB.get("employees", asstSel.value) : null;
      var autoVal = asst && asst.commissionRate != null ? String(asst.commissionRate) : "10";
      var lastAuto = pctInput.getAttribute("data-auto-value") || "10";
      if (pctInput.value === "" || pctInput.value === lastAuto) {
        pctInput.value = autoVal;
        pctInput.setAttribute("data-auto-value", autoVal);
      }
    }
    // Mesmo fluxo de "Solicitar alteração" (não-Administrador) usado no
    // profissional principal (ver bloco `if (!canEditCommission)` mais
    // abaixo), só que por linha — a solicitação fica pendente em
    // `extraPendingCommissionRequests[rowId]` e só é enviada de fato no
    // clique de "Salvar Agendamento", já com o id do atendimento adicional
    // recém-criado (ver forEach de extraServiceRowsData mais abaixo).
    function wireExtraCommissionRequestFlow(rowId) {
      if (canEditCommission) return;
      var fieldId = rowId + "-comm-pct";
      var link = box.querySelector("#" + fieldId + "-req-link");
      if (!link) return;
      var reqRow = box.querySelector("#" + fieldId + "-req-row");
      var form = box.querySelector("#" + fieldId + "-req-form");
      link.addEventListener("click", function (e) {
        e.preventDefault();
        link.style.display = "none";
        form.style.display = "flex";
      });
      box.querySelector("#" + fieldId + "-req-cancel").addEventListener("click", function () {
        form.style.display = "none";
        link.style.display = "";
      });
      box.querySelector("#" + fieldId + "-req-send").addEventListener("click", function () {
        var val = parseFloat(box.querySelector("#" + fieldId + "-req-value").value);
        if (isNaN(val) || val < 0 || val > 100) { Toast.show("Informe uma comissão válida (0 a 100)", "danger"); return; }
        var empSel = box.querySelector("#" + rowId + "-employee");
        var emp = empSel && empSel.value ? DB.get("employees", empSel.value) : null;
        var who = "profissional (" + (emp ? emp.name : "-") + ") no serviço adicional";
        extraPendingCommissionRequests[rowId] = { field: "commissionPercent", requestedValue: val, who: who };
        reqRow.innerHTML = '<span class="small text-muted">Solicitação de ' + val + '% será enviada para aprovação ao salvar o agendamento.</span>';
        Toast.show("Solicitação registrada — será enviada ao salvar o agendamento", "info");
      });
    }

    function computeExtraDefaultTime() {
      var lastTime, lastDurationMin;
      if (extraRows.length) {
        var lastRowId = extraRows[extraRows.length - 1];
        lastTime = box.querySelector("#" + lastRowId + "-time").value;
        lastDurationMin = parseInt(box.querySelector("#" + lastRowId + "-duration").value, 10) || 30;
      } else {
        lastTime = box.querySelector("#am-time").value;
        lastDurationMin = parseInt(box.querySelector("#am-duration").value, 10) || 30;
      }
      return minToTime(timeToMin(lastTime) + lastDurationMin);
    }

    function addExtraServiceRow() {
      extraRowSeq++;
      var rowId = "am-extra-" + extraRowSeq;
      var idx = extraRows.length;
      var defaultTime = computeExtraDefaultTime();
      var rowHtml = '<div class="am-extra-row" data-row-id="' + rowId + '" style="border:1px solid var(--border-color);border-radius:var(--radius-md);padding:12px;margin-bottom:10px;position:relative;">' +
        '<button type="button" class="btn btn-sm btn-icon btn-ghost am-extra-remove" data-remove-row="' + rowId + '" style="position:absolute;top:8px;right:8px;color:var(--color-danger);" title="Remover"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="small font-bold" style="margin-bottom:8px;">Serviço adicional ' + (idx + 1) + '</div>' +
        '<div class="form-grid">' +
          '<div class="form-field full"><label>Serviço</label>' + NameCombo.html({ id: rowId + "-service", items: services.map(function (s) { return { id: s.id, label: s.name + " (" + s.group + ")" }; }), value: "", placeholder: "Nome do serviço" }) + '</div>' +
          '<div class="form-field"><label>Profissional</label>' + NameCombo.html({ id: rowId + "-employee", items: employees.map(function (e) { return { id: e.id, label: e.name }; }), value: "", placeholder: "Nome e sobrenome do profissional" }) + '</div>' +
          '<div class="form-field"><label>Valor (R$)</label><input type="text" id="' + rowId + '-price"></div>' +
          '<div class="form-field"><label>Horário</label><input type="time" id="' + rowId + '-time" value="' + defaultTime + '"></div>' +
          '<div class="form-field"><label>Duração (min)</label><input type="number" id="' + rowId + '-duration" min="5" step="5" value="30"></div>' +
          commissionFieldHtml({ id: rowId + "-comm-pct", label: "Comissão do Profissional (%)", currentValue: null, defaultRate: null }) +
        '</div>' +
        '<div class="form-field full" style="margin-top:6px;"><label class="flex items-center gap-6" style="font-weight:600;"><input type="checkbox" id="' + rowId + '-has-assistant" style="width:auto;"> Incluir assistente neste atendimento</label></div>' +
        '<div id="' + rowId + '-assistant-fields" class="form-grid" style="display:none;">' +
          '<div class="form-field"><label>Assistente</label>' + NameCombo.html({ id: rowId + "-assistant", items: allActiveEmployees.map(function (e) { return { id: e.id, label: e.name }; }), value: "", placeholder: "Nome e sobrenome do assistente" }) + '</div>' +
          commissionFieldHtml({ id: rowId + "-assistant-pct", label: "Comissão do Assistente (%)", currentValue: 10, defaultRate: null, forceEditable: true }) +
        '</div>' +
      '</div>';
      extraContainerEl.insertAdjacentHTML("beforeend", rowHtml);
      extraRows.push(rowId);

      function fillExtraFromService(svc) {
        Utils.setMoneyMaskValue(box.querySelector("#" + rowId + "-price"), svc ? svc.price : 0);
        var durEl = box.querySelector("#" + rowId + "-duration");
        if (durEl) durEl.value = svc ? (svc.durationMin || 30) : 30;
      }
      NameCombo.wire(box, {
        id: rowId + "-service",
        items: services.map(function (s) { return { id: s.id, label: s.name + " (" + s.group + ")" }; }),
        onChange: function (item) { fillExtraFromService(item ? servicesById[item.id] : null); }
      });
      NameCombo.wire(box, {
        id: rowId + "-employee",
        items: employees.map(function (e) { return { id: e.id, label: e.name }; }),
        onChange: function () { updateExtraDefaultCommission(rowId); }
      });
      NameCombo.wire(box, {
        id: rowId + "-assistant",
        items: allActiveEmployees.map(function (e) { return { id: e.id, label: e.name }; }),
        onChange: function () { updateExtraDefaultAssistantCommission(rowId); }
      });
      Utils.wireMoneyMask(box.querySelector("#" + rowId + "-price"), 0);
      wireExtraCommissionRequestFlow(rowId);

      box.querySelector("#" + rowId + "-has-assistant").addEventListener("change", function (e) {
        box.querySelector("#" + rowId + "-assistant-fields").style.display = e.target.checked ? "grid" : "none";
        if (e.target.checked) updateExtraDefaultAssistantCommission(rowId);
      });

      box.querySelector('[data-remove-row="' + rowId + '"]').addEventListener("click", function () {
        var rowEl = box.querySelector('.am-extra-row[data-row-id="' + rowId + '"]');
        if (rowEl) rowEl.remove();
        extraRows = extraRows.filter(function (id) { return id !== rowId; });
        delete extraPendingCommissionRequests[rowId];
      });
    }
    box.querySelector("#am-add-service").addEventListener("click", addExtraServiceRow);

    // Em edição, mostra (só leitura) os outros atendimentos JÁ existentes
    // do mesmo cliente no mesmo dia — mesmo agrupamento que "Fechar Conta"
    // usa (ver concludeAppointment acima). Para editar um deles é preciso
    // fechar este modal e abrir aquele atendimento na agenda.
    if (a) {
      var siblingAppts = DB.all("appointments").filter(function (x) { return x.id !== a.id && x.clientId === a.clientId && x.date === a.date; }).sort(function (x, y) { return x.time.localeCompare(y.time); });
      if (siblingAppts.length) {
        var employeesByIdForSiblings = {};
        DB.all("employees").forEach(function (e) { employeesByIdForSiblings[e.id] = e; });
        box.querySelector("#am-extra-existing").innerHTML = '<div class="small text-muted" style="margin-bottom:8px;">Já existem outros atendimentos deste cliente neste dia:</div>' +
          siblingAppts.map(function (g) {
            var s = DB.get("services", g.serviceId), e = employeesByIdForSiblings[g.employeeId];
            return '<div class="small" style="padding:3px 0;">' + g.time + ' — ' + Utils.escapeHtml(s ? s.name : "Serviço") + ' (' + Utils.escapeHtml(e ? e.name : "-") + ')</div>';
          }).join("");
      }
    }

    box.querySelector("#am-employee").addEventListener("change", updateDefaultCommission);

    box.querySelector("#am-has-assistant").addEventListener("change", function (e) {
      box.querySelector("#am-assistant-fields").style.display = e.target.checked ? "grid" : "none";
      if (e.target.checked) updateDefaultAssistantCommission();
    });

    // Mesma lógica de auto-preenchimento do campo do profissional, aplicada
    // à comissão do assistente: usa a taxa cadastrada no funcionário
    // escolhido como assistente, com 10% como valor de referência quando o
    // funcionário não tem taxa própria definida.
    function updateDefaultAssistantCommission() {
      var pctInput = box.querySelector("#am-assistant-pct");
      if (!pctInput || a) return;
      var asstSel = box.querySelector("#am-assistant");
      var asst = asstSel && asstSel.value ? DB.get("employees", asstSel.value) : null;
      var autoVal = asst && asst.commissionRate != null ? String(asst.commissionRate) : "10";
      var lastAuto = pctInput.getAttribute("data-auto-value") || "10";
      if (pctInput.value === "" || pctInput.value === lastAuto) {
        pctInput.value = autoVal;
        pctInput.setAttribute("data-auto-value", autoVal);
      }
    }
    var asstSelEl = box.querySelector("#am-assistant");
    if (asstSelEl) asstSelEl.addEventListener("change", updateDefaultAssistantCommission);

    // Popup "Novo Cliente" (16/09/2026): só o campo Nome, fecha sozinho ao
    // salvar — ver ClientesQuick.openQuickNamePopup (clientes-quick.js) para
    // o motivo de não usar Modal.open aqui (destruiria este modal de
    // Agendamento, que só suporta um modal ativo por vez).
    var newClientBtn = box.querySelector("#am-new-client");
    if (newClientBtn) {
      newClientBtn.addEventListener("click", function () {
        ClientesQuick.openQuickNamePopup(function (client) {
          // insere o cliente recém-criado na lista de sugestões e já o deixa selecionado
          clients.push(client);
          amClientCombo.setItems(clients.map(function (c) { return { id: c.id, label: c.name }; }));
          amClientCombo.setValue(client.id);
        });
      });
    }

    // Solicitação de alteração de comissão do profissional principal
    // (usuários não-Administrador) — ver commissionFieldHtml acima. Abre um
    // mini-formulário inline em vez de um modal aninhado. Num agendamento já
    // salvo, a solicitação é criada na hora (Approvals.request); numa tela de
    // Novo Agendamento ainda não há appointmentId — a solicitação fica
    // pendente em `pendingCommissionRequest` e só é enviada de fato no clique
    // de "Salvar Agendamento", já com o id recém-criado (ver mais abaixo).
    if (!canEditCommission) {
      var commReqCfg = { id: "am-comm-pct", field: "commissionPercent", who: "profissional (" + (currentEmployee ? currentEmployee.name : "-") + ")" };
      var link = box.querySelector("#" + commReqCfg.id + "-req-link");
      if (link) {
        var reqRow = box.querySelector("#" + commReqCfg.id + "-req-row");
        var form = box.querySelector("#" + commReqCfg.id + "-req-form");
        link.addEventListener("click", function (e) {
          e.preventDefault();
          link.style.display = "none";
          form.style.display = "flex";
        });
        box.querySelector("#" + commReqCfg.id + "-req-cancel").addEventListener("click", function () {
          form.style.display = "none";
          link.style.display = "";
        });
        box.querySelector("#" + commReqCfg.id + "-req-send").addEventListener("click", function () {
          var val = parseFloat(box.querySelector("#" + commReqCfg.id + "-req-value").value);
          if (isNaN(val) || val < 0 || val > 100) { Toast.show("Informe uma comissão válida (0 a 100)", "danger"); return; }
          // Sempre lê o profissional selecionado NO MOMENTO do pedido — numa
          // tela de Novo Agendamento o funcionário pode ter sido trocado
          // depois do modal abrir, então `currentEmployee` (fixado na
          // abertura) não é confiável aqui.
          var selectedEmpId = box.querySelector("#am-employee") ? box.querySelector("#am-employee").value : null;
          var selectedEmp = selectedEmpId ? DB.get("employees", selectedEmpId) : null;
          var who = "profissional (" + (selectedEmp ? selectedEmp.name : (currentEmployee ? currentEmployee.name : "-")) + ")";
          if (a) {
            var current = a[commReqCfg.field];
            var client = DB.get("clients", a.clientId);
            var summary = "Comissão do " + who + " no atendimento de " + Utils.fmtDate(a.date) + " (" + (client ? client.name : "cliente") + "): " +
              (current != null ? current + "%" : "padrão") + " → " + val + "%";
            Approvals.request("comissao_agendamento", summary, { appointmentId: a.id, field: commReqCfg.field, requestedValue: val });
            Toast.show("Solicitação enviada para aprovação de um Administrador", "success");
            reqRow.innerHTML = '<span class="small text-muted">Solicitação enviada — aguardando aprovação.</span>';
          } else {
            pendingCommissionRequest = { field: commReqCfg.field, requestedValue: val, who: who };
            reqRow.innerHTML = '<span class="small text-muted">Solicitação de ' + val + '% será enviada para aprovação ao salvar o agendamento.</span>';
            Toast.show("Solicitação registrada — será enviada ao salvar o agendamento", "info");
          }
        });
      }
    }

    if (a && a.status === "agendado") {
      box.querySelector("#am-conclude").addEventListener("click", function () {
        Modal.close();
        concludeAppointment(a.id);
      });
      box.querySelector("#am-noshow").addEventListener("click", function () {
        guardApptTransition(a.id, ["agendado"], function () {
          DB.update("appointments", a.id, { status: "faltou" });
          DB.log("Agenda", "Marcou falta no agendamento de " + a.date + " " + a.time + apptLogTag(a), { refId: a.id });
          Modal.close();
          Toast.show("Falta registrada" + (apptHasDeposit(a) ? " — o sinal de " + Utils.fmtMoney(a.depositAmount) + " continua lançado no financeiro" : ""), "info", apptHasDeposit(a) ? 7000 : undefined);
          render();
        }, function (fresh) {
          Modal.close();
          Toast.show("Este agendamento já foi alterado por outra pessoa (status atual: " + apptStatusLabel(fresh.status) + "). A tela foi atualizada.", "danger", 6500);
          render();
        });
      });
    } else if (a && a.status === "concluido") {
      box.querySelector("#am-adjust-fee").addEventListener("click", function () {
        if (Utils.apptConcludedLocked(a)) { Toast.show(Utils.CONCLUDED_LOCK_MSG, "danger", 5000); return; }
        Modal.close();
        openAdjustFeeModal(a);
      });
      box.querySelector("#am-add-insumo").addEventListener("click", function () {
        if (Utils.apptConcludedLocked(a)) { Toast.show(Utils.CONCLUDED_LOCK_MSG, "danger", 5000); return; }
        // Lançar insumo/produto muda o desconto de consumo do profissional —
        // também é alteração de um atendimento fechado.
        confirmPaidCommissionChange(Utils.apptCommissionPayments(a), "Lançar insumo/produto neste atendimento", function () {
          Modal.close();
          openAddInsumoModal(a);
        });
      });
    }
    if (a) {
      box.querySelector("#am-delete").addEventListener("click", function () { confirmDeleteAppointment(a.id); });
    }

    box.querySelector("#am-save").addEventListener("click", function () {
      // Trava de atendimento concluído (19/11/2026): defesa extra — o botão nem
      // aparece para quem não é master, mas nada é gravado mesmo se for clicado.
      if (a && Utils.apptConcludedLocked(DB.get("appointments", a.id) || a)) { Toast.show(Utils.CONCLUDED_LOCK_MSG, "danger", 5000); return; }
      // Valida as linhas de "Outros serviços desta visita" ANTES de
      // gravar qualquer coisa — uma linha com só Serviço ou só
      // Profissional preenchido barra o salvamento (evita criar um
      // atendimento extra incompleto); uma linha totalmente vazia
      // (deixada em branco depois de clicar "+ Adicionar" e não usada) é
      // simplesmente ignorada.
      var extraServiceRowsData = [];
      for (var exi = 0; exi < extraRows.length; exi++) {
        var exRowId = extraRows[exi];
        var exServiceId = box.querySelector("#" + exRowId + "-service").value;
        var exEmployeeId = box.querySelector("#" + exRowId + "-employee").value;
        var exHasAsst = box.querySelector("#" + exRowId + "-has-assistant").checked;
        if (!exServiceId && !exEmployeeId && !exHasAsst) continue;
        if (!exServiceId || !exEmployeeId) {
          Toast.show("Preencha Serviço e Profissional do \"Serviço adicional " + (exi + 1) + "\", ou remova essa linha", "danger");
          return;
        }
        var exAssistantId = exHasAsst ? box.querySelector("#" + exRowId + "-assistant").value : null;
        if (exHasAsst && !exAssistantId) {
          Toast.show("Selecione o assistente do \"Serviço adicional " + (exi + 1) + "\" ou desmarque a opção", "danger");
          return;
        }
        // Mesma regra do profissional principal: o campo só é gravado
        // diretamente para Administrador (ver commissionFieldHtml); para os
        // demais, fica null aqui e a mudança segue pelo fluxo de
        // solicitação (extraPendingCommissionRequests, disparado após criar
        // o atendimento, mais abaixo).
        var exCommPct;
        if (canEditCommission) {
          var exCommPctInput = box.querySelector("#" + exRowId + "-comm-pct");
          var exCommRaw = exCommPctInput ? exCommPctInput.value : "";
          exCommPct = exCommRaw !== "" ? parseFloat(exCommRaw) : null;
        } else {
          exCommPct = null;
        }
        // Comissão do assistente sempre editável na hora (mesma regra do
        // atendimento principal — não passa pelo fluxo de aprovação).
        var exAssistantPct = exHasAsst ? (parseFloat(box.querySelector("#" + exRowId + "-assistant-pct").value) || 0) : null;
        extraServiceRowsData.push({ rowId: exRowId, serviceId: exServiceId, employeeId: exEmployeeId, commissionPercent: exCommPct, assistantId: exAssistantId, assistantCommissionPercent: exAssistantPct });
      }

      var hasAsst = box.querySelector("#am-has-assistant").checked;
      // Os campos de comissão só ficam editáveis de verdade para
      // Administrador (ver commissionFieldHtml acima) — para os demais
      // usuários o valor permanece o que já estava salvo (mudanças passam
      // pelo fluxo de solicitação/aprovação, não por este salvamento).
      var commPct;
      if (canEditCommission) {
        var commPctRaw = box.querySelector("#am-comm-pct").value;
        commPct = commPctRaw !== "" ? parseFloat(commPctRaw) : null;
      } else {
        commPct = a ? a.commissionPercent : null;
      }
      // A comissão do assistente fica sempre editável no ato do agendamento
      // (não passa pelo fluxo de aprovação — ver commissionFieldHtml acima).
      var assistantPct = hasAsst ? (parseFloat(box.querySelector("#am-assistant-pct").value) || 0) : null;
      // Duração real deste atendimento: só grava um valor explícito
      // (durationMin) quando o usuário deixou diferente do padrão do
      // serviço selecionado — assim um agendamento nunca ajustado continua
      // "seguindo" a duração cadastrada no serviço (Configurações →
      // Serviços), mesmo que ela mude no futuro. Ver apptDurationMin.
      // Modo do atendimento (só existe o seletor em Novo Agendamento — ver
      // "am-appt-mode" acima; em edição, ou quando é um atendimento avulso,
      // segue tudo pelo caminho normal abaixo, lendo Serviço/Valor do DOM).
      var apptModeSel = box.querySelector("#am-appt-mode");
      var apptMode = apptModeSel ? apptModeSel.value : "avulso";
      var packageServiceIdToUse = null, packagePriceToUse = null, packageDurationToUse = null;
      var pendingPackageSell = null, pendingPackageSession = null;
      if (!a && apptMode === "session") {
        var sessClientId = box.querySelector("#am-client").value;
        var sessClient = sessClientId ? DB.get("clients", sessClientId) : null;
        var sessPurchaseId = box.querySelector("#am-package-purchase") ? box.querySelector("#am-package-purchase").value : "";
        var sessPurchase = sessClient ? (sessClient.packages || []).find(function (pp) { return pp.id === sessPurchaseId; }) : null;
        if (!sessClient || !sessPurchase) { Toast.show("Selecione o cliente e o pacote com sessão disponível", "danger"); return; }
        packageServiceIdToUse = sessPurchase.linkedServiceId;
        packagePriceToUse = round2(sessPurchase.totalPrice / sessPurchase.sessionsTotal);
        packageDurationToUse = 60;
        pendingPackageSession = { client: sessClient, purchase: sessPurchase };
      } else if (!a && apptMode === "sell") {
        var pkDefId = box.querySelector("#am-package-def") ? box.querySelector("#am-package-def").value : "";
        var pkDef = treatmentPackages.find(function (pk) { return pk.id === pkDefId; });
        var pkSizeKey = box.querySelector("#am-package-size") ? box.querySelector("#am-package-size").value : "";
        var pkSize = PACKAGE_SIZES.filter(function (sz) { return sz.key === pkSizeKey; })[0];
        var sellClientId = box.querySelector("#am-client").value;
        if (!pkDef || !pkSize) { Toast.show("Selecione o pacote e o tamanho de cabelo", "danger"); return; }
        if (!sellClientId) { Toast.show("Selecione o cliente", "danger"); return; }
        var pkTotal = (pkDef.prices || {})[pkSizeKey] || 0;
        if (pkTotal <= 0) { Toast.show("Este pacote não tem um valor cadastrado para o tamanho \"" + pkSize.label + "\"", "danger"); return; }
        var pkSessions = pkDef.sessionsTotal || 4;
        var pkSvc = packageServiceFor(pkDef);
        packageServiceIdToUse = pkSvc.id;
        packagePriceToUse = round2(pkTotal / pkSessions);
        packageDurationToUse = 60;
        pendingPackageSell = { clientId: sellClientId, pkDef: pkDef, sizeKey: pkSizeKey, sizeLabel: pkSize.label, totalPrice: pkTotal, sessionsTotal: pkSessions };
      }
      var serviceIdForDuration = packageServiceIdToUse || box.querySelector("#am-service").value;
      var selectedServiceObj = DB.get("services", serviceIdForDuration);
      var defaultDurationMin = packageDurationToUse || ((selectedServiceObj && selectedServiceObj.durationMin) ? selectedServiceObj.durationMin : 30);
      var durRaw = parseInt(box.querySelector("#am-duration").value, 10);
      if (isNaN(durRaw) || durRaw <= 0) durRaw = defaultDurationMin;
      // Marcar "Concluído" direto pelo Status deste formulário (em vez de
      // usar o botão dedicado "Concluir") precisa passar pelas mesmas
      // perguntas obrigatórias daquele fluxo (forma de pagamento, consumo
      // de insumos, gorjeta, comissão etc.) — então uma transição de
      // verdade para "Concluído" aqui NÃO grava esse status ainda: grava
      // como "agendado" (mesmo status que o botão "Concluir" espera dos
      // agendamentos irmãos, para a detecção de "Fechar Conta" em grupo
      // funcionar igual) e, mais abaixo, depois de salvar o restante do
      // formulário normalmente, abre o mesmo popup de conclusão do botão.
      // Reabrir o mesmo formulário com o status já "Concluído" (edição de
      // um atendimento que já está concluído) não é uma transição nova e
      // segue o caminho normal, sem reabrir o popup.
      var statusValue = box.querySelector("#am-status").value;
      var enteringConcluido = statusValue === "concluido" && (!a || a.status !== "concluido");
      var patch = {
        clientId: box.querySelector("#am-client").value, serviceId: packageServiceIdToUse || box.querySelector("#am-service").value,
        employeeId: box.querySelector("#am-employee").value, price: packagePriceToUse != null ? packagePriceToUse : round2(Utils.moneyMaskToFloat(box.querySelector("#am-price"))),
        date: box.querySelector("#am-date").value, time: box.querySelector("#am-time").value,
        durationMin: (durRaw !== defaultDurationMin) ? durRaw : null,
        status: enteringConcluido ? "agendado" : statusValue,
        commissionPercent: commPct,
        assistantId: hasAsst ? box.querySelector("#am-assistant").value : null,
        assistantCommissionPercent: assistantPct
      };
      // BUG CORRIGIDO (19/11/2026): dava para salvar sem cliente ou sem serviço e
      // o "Concluir" depois travava no meio (podia marcar concluído sem lançar a
      // receita). Os dois agora são obrigatórios.
      if (!patch.clientId) { Toast.show("Selecione o cliente", "danger"); return; }
      if (!patch.serviceId) { Toast.show("Selecione o serviço", "danger"); return; }
      if (!patch.date || !patch.time) { Toast.show("Informe data e hora", "danger"); return; }
      if (!patch.employeeId) { Toast.show("Selecione um profissional", "danger"); return; }
      if (hasAsst && !patch.assistantId) { Toast.show("Selecione o assistente ou desmarque a opção", "danger"); return; }
      // Sinal no Agendamento (lançamento financeiro vinculado — ver helpers no
      // topo). Decide AQUI (antes de gravar qualquer coisa) o que fazer com o
      // lançamento do sinal; só executa depois de o agendamento ser salvo.
      //   create  → cria a receita do sinal       update → altera a receita existente
      //   delete  → remove a receita (só se ainda não conciliada nem abatida)
      // Agendamento sem sinal que continua sem sinal NÃO recebe nenhum campo.
      var depositOp = null;       // { kind, spec, txn }
      var depositNote = "";
      var depLockedNow = !!(a && a.depositApplied);   // já abatido na conclusão: não mexe
      var depSaysYes = box.querySelector("#am-dep-paid").value === "sim";
      if (!depLockedNow && !depReadOnly) {
        var curTxn = a ? depositTxnOf(a) : null;
        var hadDep = apptHasDeposit(a);
        if (depSaysYes) {
          if (apptMode === "session") { Toast.show("Sessão de pacote já pago não tem sinal", "danger"); return; }
          var depAmount = round2(Utils.moneyMaskToFloat(box.querySelector("#am-dep-amount")));
          var depMethod = box.querySelector("#am-dep-method").value;
          var depDate = box.querySelector("#am-dep-date").value;
          if (!(depAmount > 0)) { Toast.show("Informe o valor do sinal recebido", "danger"); return; }
          if (!depMethod) { Toast.show("Selecione a forma de pagamento do sinal", "danger"); return; }
          if (!depDate) { Toast.show("Informe a data em que o sinal foi recebido", "danger"); return; }
          if (depDate > Utils.todayISO()) { Toast.show("A data do recebimento do sinal não pode ser futura", "danger"); return; }
          var depIsCard = depMethod === "Cartão de Crédito" || depMethod === "Cartão de Débito";
          var depSpec = { amount: depAmount, method: depMethod, date: depDate,
            installments: depMethod === "Cartão de Crédito" ? depInstCtrl.getInstallments() : null,
            machineId: depIsCard ? (box.querySelector("#am-dep-machine").value || null) : null };
          var sameAsTxn = curTxn && Number(curTxn.amount) === depAmount && curTxn.paymentMethod === depMethod && curTxn.date === depDate &&
            (curTxn.installments || null) === (depSpec.installments || null) && (curTxn.cardMachineId || null) === (depSpec.machineId || null);
          if (curTxn) {
            if (!sameAsTxn) {
              if (curTxn.reconciled) { Toast.show("O lançamento deste sinal já foi conciliado com o extrato e não pode ser alterado aqui", "danger"); return; }
              depositOp = { kind: "update", spec: depSpec, txn: curTxn };
              depositNote = "Alterou o sinal para " + Utils.fmtMoney(depAmount) + " (" + depMethod + ") — antes: " + Utils.fmtMoney(curTxn.amount) + " (" + (curTxn.paymentMethod || "-") + ")";
            }
          } else if (!hadDep || !a.depositTxnId) {
            // sem sinal antes, ou sinal antigo sem lançamento (registrado antes da integração)
            depositOp = { kind: "create", spec: depSpec, txn: null };
            depositNote = "Registrou sinal de " + Utils.fmtMoney(depAmount) + " (" + depMethod + ") e lançou no financeiro";
          } else if (Number(a.depositAmount) !== depAmount || a.depositMethod !== depMethod) {
            // lançamento foi excluído em Lançamentos e a pessoa alterou o sinal: lança de novo
            depositOp = { kind: "create", spec: depSpec, txn: null };
            depositNote = "Relançou o sinal de " + Utils.fmtMoney(depAmount) + " (" + depMethod + ") no financeiro";
          }
          patch.depositPaid = true; patch.depositAmount = depAmount; patch.depositMethod = depMethod; patch.depositDate = depDate;
          patch.depositInstallments = depSpec.installments; patch.depositMachineId = depSpec.machineId;
        } else if (hadDep) {
          if (curTxn) {
            if (curTxn.reconciled) { Toast.show("O lançamento deste sinal já foi conciliado com o extrato e não pode ser removido aqui", "danger"); return; }
            depositOp = { kind: "delete", spec: null, txn: curTxn };
          }
          patch.depositPaid = false; patch.depositAmount = null; patch.depositMethod = null; patch.depositDate = null;
          patch.depositInstallments = null; patch.depositMachineId = null; patch.depositTxnId = null;
          depositNote = "Removeu o sinal registrado (" + Utils.fmtMoney(a.depositAmount) + (a.depositMethod ? ", " + a.depositMethod : "") + ")" + (curTxn ? " e o lançamento financeiro correspondente" : "");
        }
      }
      // Lançamento em data/hora retroativa é permitido para qualquer status
      // (inclusive "agendado") — a pedido do usuário, para registrar
      // atendimentos feitos no passado sem precisar passar por "Concluído"
      // primeiro. Removido o bloqueio que antes impedia salvar um horário
      // já passado.
      // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em
      // tempo real"): ao editar um agendamento já existente, este
      // formulário pode ficar aberto um tempo — se o STATUS não foi
      // mexido pela pessoa (o valor no formulário continua sendo o que
      // já estava quando o modal abriu), gravar por cima do registro
      // inteiro podia reverter silenciosamente uma conclusão/cancelamento
      // que outra pessoa tenha feito nesse mesmo agendamento enquanto
      // este formulário ficava aberto. A gravação de verdade só acontece
      // depois de confirmar no SERVIDOR que o status ainda é o mesmo de
      // quando este modal abriu (ver o guardApptTransition mais abaixo,
      // só chamado quando `a` existe — um agendamento novo não tem esse
      // risco).
      // Master alterando um atendimento já concluído: pagamentos de comissão
      // que já incluem este atendimento — antes OU depois da edição (troca de
      // data/profissional/assistente também mexe no fechamento já pago).
      var editPaid = isConcludedAppt ? Utils.apptCommissionPayments([a, Object.assign({}, a, patch)]) : [];
      function finishApptSave() {
      var savedAppt;
      if (a) { DB.update("appointments", a.id, patch); savedAppt = DB.get("appointments", a.id); DB.log("Agenda", "Atualizou o agendamento de " + patch.date + " " + patch.time + apptLogTag(savedAppt) + concludedChangeLogTag(a, editPaid), { refId: a.id }); Toast.show("Agendamento atualizado", "success"); }
      else if (pendingPackageSession) {
        // Sessão de um pacote já vendido: cria o agendamento e vincula ao
        // registro de compra existente do cliente (client.packages),
        // ocupando mais uma "vaga" de sessão (appointmentIds).
        // BUG CORRIGIDO (18/09/2026): mesmo padrão dos outros pontos acima —
        // DB.mergeFieldUpdate em vez de calcular newPackages em cima do
        // client já carregado (que pode estar velho) e sobrescrever com
        // DB.update. O número da sessão (packageSessionIndex) continua
        // calculado a partir do que esta aba já sabia — é só um rótulo
        // exibido, não afeta quantas vagas do pacote ficam ocupadas (isso é
        // o array appointmentIds, que agora é mesclado com segurança).
        DB.batch(function () {
          savedAppt = DB.insert("appointments", patch);
          var usedBefore = (pendingPackageSession.purchase.appointmentIds || []).length;
          DB.mergeFieldUpdate("clients", pendingPackageSession.client.id, "packages", function (packages) {
            return (packages || []).map(function (pp) {
              if (pp.id !== pendingPackageSession.purchase.id) return pp;
              return Object.assign({}, pp, { appointmentIds: (pp.appointmentIds || []).concat([savedAppt.id]) });
            });
          });
          DB.update("appointments", savedAppt.id, { packagePurchaseId: pendingPackageSession.purchase.id, packageSessionIndex: usedBefore + 1 });
        });
        savedAppt = DB.get("appointments", savedAppt.id);
        DB.log("Agenda", "Criou a sessão " + savedAppt.packageSessionIndex + " do pacote \"" + pendingPackageSession.purchase.packageName + "\" para " + patch.date + " " + patch.time);
        Toast.show("Sessão de pacote criada", "success");
      } else if (pendingPackageSell) {
        // Venda de um novo pacote (1ª sessão): cria o agendamento e um novo
        // registro de compra em client.packages, já com esta sessão ocupada.
        DB.batch(function () {
          savedAppt = DB.insert("appointments", patch);
          var newPurchase = {
            id: DB.uid("cpkg"), packageId: pendingPackageSell.pkDef.id, packageName: pendingPackageSell.pkDef.name,
            sizeKey: pendingPackageSell.sizeKey, sizeLabel: pendingPackageSell.sizeLabel,
            totalPrice: pendingPackageSell.totalPrice, sessionsTotal: pendingPackageSell.sessionsTotal,
            purchaseDate: patch.date, soldByEmployeeId: patch.employeeId,
            linkedServiceId: patch.serviceId, appointmentIds: [savedAppt.id]
          };
          // BUG CORRIGIDO (18/09/2026): idem — venda de um pacote NOVO é
          // justamente o tipo de gravação que o incidente original perdeu
          // (pacotes cadastrados que sumiram); agora o pacote novo é
          // adicionado em cima do array mais recente do servidor, em vez de
          // substituir o array inteiro a partir do cache local desta aba.
          DB.mergeFieldUpdate("clients", pendingPackageSell.clientId, "packages", function (packages) {
            return (packages || []).concat([newPurchase]);
          });
          DB.update("appointments", savedAppt.id, { packagePurchaseId: newPurchase.id, packageSessionIndex: 1 });
        });
        savedAppt = DB.get("appointments", savedAppt.id);
        DB.log("Agenda", "Vendeu o pacote \"" + pendingPackageSell.pkDef.name + "\" (" + pendingPackageSell.sizeLabel + ") para " + patch.date + " " + patch.time);
        Toast.show("Pacote vendido — lembre-se de cobrar o valor cheio ao concluir esta sessão", "success");
      }
      else { savedAppt = DB.insert("appointments", patch); DB.log("Agenda", "Criou um agendamento para " + patch.date + " " + patch.time + apptLogTag(savedAppt), { refId: savedAppt.id }); Toast.show("Agendamento criado", "success"); }
      // Sinal: executa agora (agendamento já salvo e com id) a decisão tomada na
      // validação — cria/altera/remove o lançamento financeiro do sinal.
      if (savedAppt && (depositOp || (a && !depLockedNow && !depReadOnly && apptHasDeposit(a) && depSaysYes))) {
        DB.batch(function () {
          if (Utils.isRenterAppt(savedAppt)) {
            // Sala alugada: o sinal fica anotado na agenda, sem lançamento no caixa
            // do salão (e um lançamento antigo, de antes da troca de profissional, sai).
            var renterDep = depositTxnOf(savedAppt);
            if (renterDep && !renterDep.reconciled) { DB.remove("transactions", renterDep.id); DB.update("appointments", savedAppt.id, { depositTxnId: null }); }
            return;
          }
          if (depositOp && depositOp.kind === "create") {
            var depCreated = DB.insert("transactions", buildDepositTxn(savedAppt, depositOp.spec));
            DB.update("appointments", savedAppt.id, { depositTxnId: depCreated.id });
          } else if (depositOp && depositOp.kind === "update") {
            DB.update("transactions", depositOp.txn.id, {
              amount: depositOp.spec.amount, date: depositOp.spec.date, paymentMethod: depositOp.spec.method,
              installments: depositOp.spec.method === "Cartão de Crédito" ? (depositOp.spec.installments || 1) : null,
              cardMachineId: depositOp.spec.machineId || null
            });
            DB.update("appointments", savedAppt.id, { depositTxnId: depositOp.txn.id });
          } else if (depositOp && depositOp.kind === "delete") {
            DB.remove("transactions", depositOp.txn.id);
          }
          // cliente/profissional/serviço do agendamento mudaram: o lançamento do sinal acompanha
          var liveTxn = (depositOp && depositOp.kind === "delete") ? null : depositTxnOf(DB.get("appointments", savedAppt.id));
          if (liveTxn && !liveTxn.reconciled && (liveTxn.clientId !== savedAppt.clientId || liveTxn.employeeId !== savedAppt.employeeId)) {
            var attrs = buildDepositTxn(savedAppt, { amount: liveTxn.amount, method: liveTxn.paymentMethod, date: liveTxn.date, installments: liveTxn.installments, machineId: liveTxn.cardMachineId });
            DB.update("transactions", liveTxn.id, { clientId: attrs.clientId, employeeId: attrs.employeeId, description: attrs.description, categoryId: attrs.categoryId });
          }
        });
        savedAppt = DB.get("appointments", savedAppt.id);
      }
      if (depositNote && savedAppt) {
        var depClient = DB.get("clients", savedAppt.clientId);
        DB.log("Agenda", depositNote + " — agendamento de " + (depClient ? depClient.name : "cliente") + " em " + savedAppt.date + " " + savedAppt.time);
      }
      // A agenda permite salvar agendamentos no mesmo horário/sobrepostos
      // sem mexer em mais nada — o sistema não reorganiza automaticamente
      // os agendamentos seguintes do profissional; quem administra a
      // agenda ajusta manualmente quando precisar.
      // Se uma alteração de comissão do profissional foi pedida antes de o
      // agendamento existir (tela de Novo Agendamento), a solicitação só
      // pôde ser preparada até agora — dispara ela de verdade aqui, já com
      // o id recém-criado.
      if (!a && pendingCommissionRequest) {
        var pcClient = DB.get("clients", savedAppt.clientId);
        var pcSummary = "Comissão do " + pendingCommissionRequest.who + " no atendimento de " + Utils.fmtDate(savedAppt.date) + " (" + (pcClient ? pcClient.name : "cliente") + "): padrão → " + pendingCommissionRequest.requestedValue + "%";
        Approvals.request("comissao_agendamento", pcSummary, { appointmentId: savedAppt.id, field: pendingCommissionRequest.field, requestedValue: pendingCommissionRequest.requestedValue });
        Toast.show("Solicitação de alteração de comissão enviada para aprovação", "info");
      }
      // Enfileira a notificação de confirmação por WhatsApp (envio manual,
      // ver assets/js/notificacoes.js) — idempotente por agendamento, então
      // não duplica se o usuário só editar um agendamento já confirmado.
      if (window.Notificacoes) {
        Notificacoes.queueBookingConfirmation(savedAppt);
        // Cobre também o caso de marcar "Concluído" direto pelo status deste
        // formulário (fora do fluxo dedicado de concludeAppointment acima).
        Notificacoes.queueReviewRequest(savedAppt);
      }
      // Cria um atendimento próprio para cada "Serviço adicional" desta
      // visita (ver #am-extra-wrap/extraServiceRowsData acima) — mesmo
      // cliente e data do atendimento principal, cada um com seu próprio
      // profissional, já como "agendado". Detalhes que esse serviço extra
      // possa precisar (comissão diferente do padrão, assistente, etc.)
      // ficam para editar depois, abrindo aquele atendimento.
      extraServiceRowsData.forEach(function (row) {
        var exDurRaw = parseInt(box.querySelector("#" + row.rowId + "-duration").value, 10);
        var exSvc = servicesById[row.serviceId];
        var exDefaultDuration = (exSvc && exSvc.durationMin) ? exSvc.durationMin : 30;
        var exPatch = {
          clientId: patch.clientId, serviceId: row.serviceId, employeeId: row.employeeId,
          price: round2(Utils.moneyMaskToFloat(box.querySelector("#" + row.rowId + "-price"))),
          date: patch.date, time: box.querySelector("#" + row.rowId + "-time").value || patch.time,
          durationMin: (!isNaN(exDurRaw) && exDurRaw > 0 && exDurRaw !== exDefaultDuration) ? exDurRaw : null,
          status: "agendado", commissionPercent: row.commissionPercent,
          assistantId: row.assistantId, assistantCommissionPercent: row.assistantCommissionPercent
        };
        var exSaved = DB.insert("appointments", exPatch);
        DB.log("Agenda", "Criou um atendimento adicional (" + (exSvc ? exSvc.name : "serviço") + ") para " + exPatch.date + " " + exPatch.time + ", na mesma visita de " + exPatch.date + " " + patch.time);
        if (window.Notificacoes) Notificacoes.queueBookingConfirmation(exSaved);
        // Se uma alteração de comissão foi pedida para esta linha (usuário
        // não-Administrador — ver wireExtraCommissionRequestFlow acima), só
        // agora existe um appointmentId de verdade para anexar ao pedido.
        var exPending = extraPendingCommissionRequests[row.rowId];
        if (exPending) {
          var exClient = DB.get("clients", exPatch.clientId);
          var exSummary = "Comissão do " + exPending.who + " no atendimento de " + Utils.fmtDate(exSaved.date) + " (" + (exClient ? exClient.name : "cliente") + "): padrão → " + exPending.requestedValue + "%";
          Approvals.request("comissao_agendamento", exSummary, { appointmentId: exSaved.id, field: exPending.field, requestedValue: exPending.requestedValue });
          Toast.show("Solicitação de alteração de comissão (serviço adicional) enviada para aprovação", "info");
        }
      });
      if (extraServiceRowsData.length) Toast.show(extraServiceRowsData.length + " serviço(s) adicional(is) criado(s) para esta visita", "success");
      selectedDate = patch.date;
      if (enteringConcluido && savedAppt) {
        // Atualiza a agenda ao fundo com o que já foi salvo (data/hora/
        // preço/profissional etc.) antes de abrir o popup de conclusão —
        // assim, mesmo que o usuário cancele o popup em seguida, o restante
        // da edição já fica refletido na tela (o status permanece
        // "agendado" até o popup ser concluído de verdade).
        render();
        Modal.close();
        concludeAppointment(savedAppt.id);
      } else {
        Modal.close();
        render();
      }
      }
      if (a) {
        confirmPaidCommissionChange(editPaid, "Alterar este atendimento", function () {
          // Se outra pessoa concluir este atendimento enquanto o formulário está
          // aberto, o status muda e o guard abaixo já recusa a gravação.
          guardApptTransition(a.id, [a.status], finishApptSave, function (fresh) {
            Toast.show("Este agendamento foi alterado por outra pessoa (status atual: " + apptStatusLabel(fresh.status) + ") enquanto você editava. Feche e abra novamente para ver os dados mais recentes antes de salvar.", "danger", 7500);
            render();
          });
        });
      } else {
        finishApptSave();
      }
    });

    // ---------------- Atendimento concluído: aparência travada (19/11/2026) ----------------
    // Aplicado por último, depois de todo o preenchimento/ligação acima (os
    // campos precisam receber os valores do atendimento antes de serem
    // travados). Quem não é master só VÊ: todos os campos ficam desabilitados
    // e somem Salvar, Excluir, Lançar Insumo, Adicionar serviço, Criar cliente
    // e o "Solicitar alteração" de comissão. O master vê o aviso de que o
    // atendimento já está fechado (e se já entrou em pagamento de comissão).
    if (isConcludedAppt) {
      var lockBody = box.querySelector(".modal-body");
      var lockPaid = Utils.apptCommissionPayments(a);
      var lockBanner = document.createElement("div");
      lockBanner.id = "am-concluded-lock";
      lockBanner.className = "small";
      lockBanner.style.cssText = "margin-bottom:14px;padding:10px 12px;border-radius:var(--radius-md);display:flex;gap:8px;align-items:flex-start;" +
        (concludedLocked ? "background:var(--gray-50);border:1px solid var(--border-color);" : "background:var(--color-warning-bg);color:var(--color-warning);");
      var lockText = concludedLocked
        ? "Atendimento concluído — bloqueado para alterações. Somente usuário master (Administrador) pode alterar. Se algo precisar ser corrigido, peça a um Administrador."
        : "Atendimento já concluído: os demais usuários não conseguem alterá-lo. Você pode alterar por ser usuário master — qualquer alteração fica registrada no Log de Atividade." +
          (lockPaid.length ? " A comissão deste atendimento já foi fechada e paga (" + Utils.commissionPaymentsText(lockPaid) + ") — alterações aqui não mudam o valor pago; ao salvar, o sistema vai pedir confirmação." : "");
      lockBanner.innerHTML = '<i class="fa-solid fa-lock" style="margin-top:2px;"></i><span>' + Utils.escapeHtml(lockText) + '</span>';
      lockBody.insertBefore(lockBanner, lockBody.firstChild);
      if (concludedLocked) {
        Array.prototype.forEach.call(lockBody.querySelectorAll("input, select, textarea, button"), function (el) { el.disabled = true; });
        Array.prototype.forEach.call(lockBody.querySelectorAll(".commission-request-row, #am-add-service, #am-new-client"), function (el) { el.style.display = "none"; });
        ["#am-save", "#am-delete", "#am-add-insumo", "#am-adjust-fee"].forEach(function (sel) { var el = box.querySelector(sel); if (el) el.remove(); });
      }
    }
  }
})();
