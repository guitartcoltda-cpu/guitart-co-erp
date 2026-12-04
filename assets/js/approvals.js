/* ============================================================
   Salão ERP — Aprovações
   Fluxo simples de solicitação/aprovação para ações que exigem
   autorização de um Administrador: alterar a comissão combinada
   de um agendamento, e dar desconto num lançamento de Consumo de
   Insumos. Qualquer usuário pode solicitar; só quem estiver logado
   com o perfil "Administrador" (Configurações → Acessos) pode
   aprovar ou recusar. Tabela `approvals`, ver db.js.
   ============================================================ */
(function (global) {
  "use strict";

  var TYPE_LABELS = {
    comissao_agendamento: "Alteração de comissão",
    desconto_consumo: "Desconto em consumo de insumo",
    parcelamento_venda: "Parcelamento acima de 3x",
    ajuste_ponto: "Ajuste de ponto",
    parceria_split: "Alteração de divisão (Parceria)",
    ver_valores: "Investidor: ver valores"
  };

  function isAdmin() {
    var u = global.CurrentUser && global.CurrentUser.get ? global.CurrentUser.get() : null;
    return !!(u && u.role === "Administrador");
  }

  // Quem pode aprovar/recusar solicitações pendentes: todo Administrador,
  // mais qualquer usuário com a permissão "Pode aprovar solicitações"
  // (Configurações → Permissões — campo `canApprove` no cadastro do
  // usuário), sem precisar ser Administrador. Sempre lê o registro atual
  // no banco (não a sessão em cache), para uma permissão concedida por um
  // admin valer já na próxima navegação da pessoa, sem precisar deslogar.
  function canApprove() {
    var u = global.CurrentUser && global.CurrentUser.get ? global.CurrentUser.get() : null;
    if (!u) return false;
    if (u.role === "Administrador") return true;
    var dbUser = global.DB ? DB.get("users", u.id) : null;
    return !!(dbUser && dbUser.canApprove);
  }

  function currentUserLabel() {
    var u = global.CurrentUser && global.CurrentUser.get ? global.CurrentUser.get() : null;
    return u ? (u.firstName + " " + u.lastName) : "Usuário";
  }

  // Cria uma solicitação pendente. `summary` é o texto amigável mostrado no
  // painel de aprovações; `payload` guarda o que precisa para aplicar a
  // mudança quando aprovada (formato livre, específico de cada `type`).
  function request(type, summary, payload) {
    var u = global.CurrentUser && global.CurrentUser.get ? global.CurrentUser.get() : null;
    var rec = DB.insert("approvals", {
      type: type,
      status: "pendente",
      summary: summary,
      payload: payload || {},
      requestedBy: u ? u.id : null,
      requestedByName: currentUserLabel()
    });
    DB.log("Aprovação", "Solicitou: " + summary);
    return rec;
  }

  // Tipos de solicitação que gravam direto num atendimento (payload.appointmentId).
  var APPT_CHANGE_TYPES = { comissao_agendamento: true, parceria_split: true };
  function apptOf(approval) {
    return approval && APPT_CHANGE_TYPES[approval.type] && approval.payload && approval.payload.appointmentId
      ? DB.get("appointments", approval.payload.appointmentId) : null;
  }
  function concludedApptLockedFor(approval) {
    var appt = apptOf(approval);
    return !!(appt && global.Utils && global.Utils.apptConcludedLocked && global.Utils.apptConcludedLocked(appt));
  }
  // Pagamentos de comissão que já incluem o atendimento alterado por esta
  // solicitação (vazio quando não altera atendimento, ou ele não está concluído).
  function paidCommissionFor(approval) {
    var appt = apptOf(approval);
    if (!appt || appt.status !== "concluido" || !global.Utils || !global.Utils.apptCommissionPayments) return [];
    return global.Utils.apptCommissionPayments(appt);
  }

  function listPending() {
    return DB.find("approvals", function (a) { return a.status === "pendente"; })
      .sort(function (a, b) { return (a.createdAt || "").localeCompare(b.createdAt || ""); });
  }

  function countPending() {
    return listPending().length;
  }

  // `onApply(payload)` roda só quando aprovada, contendo a lógica específica
  // de cada tipo (ex.: atualizar o agendamento, aplicar o desconto). Se
  // `onApply` lançar um erro, a aprovação não é marcada como decidida.
  //
  // BUG CORRIGIDO (18/09/2026): antes, a checagem "ainda está pendente?"
  // olhava só o cache local desta aba (`DB.get`) — se dois Administradores
  // (ou alguém com "Pode aprovar") estivessem vendo a mesma solicitação
  // pendente em abas/dispositivos diferentes e clicassem "Aprovar" quase
  // ao mesmo tempo, os dois passavam nessa checagem e `onApply` rodava
  // DUAS vezes (ex.: lançamento financeiro duplicado, estoque baixado duas
  // vezes, ajuste de ponto duplicado). Agora, antes de aplicar, confirma
  // no SERVIDOR que a solicitação ainda está "pendente" de verdade — só a
  // primeira aprovação a chegar aplica; a segunda é rejeitada com aviso
  // claro em vez de aplicar de novo. Retorna uma Promise (antes retornava
  // o registro direto) — ver os pontos que chamam Approvals.approve para
  // como tratar o resultado.
  function approve(id, onApply, note) {
    var a = DB.get("approvals", id);
    if (!a || a.status !== "pendente") return Promise.resolve({ ok: false, reason: "not_pending_local" });
    // FOLHA DE PONTO ASSINADA (10/10/2026): não aplica ajuste em mês fechado
    // por folha publicada (o aviso já é mostrado por PontoAjustes.isLocked).
    if (a.type === "ajuste_ponto" && global.PontoAjustes && global.PontoAjustes.isLocked && global.PontoAjustes.isLocked(a.payload)) {
      return Promise.resolve({ ok: false, reason: "period_locked" });
    }
    // ATENDIMENTO CONCLUÍDO TRAVADO (19/11/2026): uma solicitação que altera
    // um atendimento já concluído (comissão ou divisão de Parceria) só pode
    // ser aprovada por usuário master — "Pode aprovar solicitações" não basta.
    // PERFIL INVESTIDOR (04/12/2026): liberar a visão dos valores só pode ser
    // aprovado por Administrador ("Pode aprovar solicitações" não basta).
    if (a.type === "ver_valores" && !isAdmin()) {
      if (global.Toast) global.Toast.show("Liberar os valores para o investidor só pode ser aprovado por um Administrador.", "danger", 6000);
      return Promise.resolve({ ok: false, reason: "admin_only" });
    }
    if (concludedApptLockedFor(a)) {
      if (global.Toast) global.Toast.show("Esta solicitação altera um atendimento já concluído: somente usuário master (Administrador) pode aprovar.", "danger", 6000);
      return Promise.resolve({ ok: false, reason: "concluded_locked" });
    }
    return DB.fetchFresh("approvals", id).then(function (fresh) {
      if (fresh && fresh.status !== "pendente") {
        return { ok: false, reason: "already_decided", status: fresh.status };
      }
      if (typeof onApply === "function") onApply(a.payload, a);
      var updated = DB.update("approvals", id, {
        status: "aprovada",
        decidedBy: (global.CurrentUser && global.CurrentUser.get()) ? global.CurrentUser.get().id : null,
        decidedByName: currentUserLabel(),
        decidedAt: DB.nowISO(),
        reviewerNote: note || null
      });
      DB.log("Aprovação", "Aprovou: " + a.summary + (note ? " — Nota: " + note : ""));
      return { ok: true, record: updated };
    });
  }

  // SAÍDA ANTECIPADA (10/10/2026): alguns tipos precisam reagir também à
  // RECUSA (ex.: marcar a saída antecipada como "recusada"). `onReject` é
  // opcional; se não vier e a solicitação for um ajuste de ponto, usa o
  // PontoAjustes.onReject — assim todos os pontos que recusam (Gestão de
  // Ponto e Configurações) passam a tratar isso sem precisar mudar.
  function reject(id, reason, onReject) {
    var a = DB.get("approvals", id);
    if (!a || a.status !== "pendente") return Promise.resolve({ ok: false, reason: "not_pending_local" });
    if (a.type === "ajuste_ponto" && a.payload && a.payload.kind === "saida_antecipada" && global.PontoAjustes && global.PontoAjustes.isLocked && global.PontoAjustes.isLocked(a.payload)) {
      return Promise.resolve({ ok: false, reason: "period_locked" });
    }
    return DB.fetchFresh("approvals", id).then(function (fresh) {
      if (fresh && fresh.status !== "pendente") {
        return { ok: false, reason: "already_decided", status: fresh.status };
      }
      if (typeof onReject !== "function" && a.type === "ajuste_ponto" && global.PontoAjustes) onReject = global.PontoAjustes.onReject;
      if (typeof onReject === "function") onReject(a.payload, a);
      var updated = DB.update("approvals", id, {
        status: "recusada",
        decidedBy: (global.CurrentUser && global.CurrentUser.get()) ? global.CurrentUser.get().id : null,
        decidedByName: currentUserLabel(),
        decidedAt: DB.nowISO(),
        rejectReason: reason || ""
      });
      DB.log("Aprovação", "Recusou: " + a.summary + (reason ? " — Motivo: " + reason : ""));
      return { ok: true, record: updated };
    });
  }

  // Renderiza (e mantém atualizado) um sininho/badge de aprovações
  // pendentes num container qualquer — usado no topbar e no Dashboard.
  // Só aparece para Administrador; para os demais o container fica vazio.
  function renderBadge(containerEl) {
    if (!containerEl) return;
    if (!canApprove()) { containerEl.innerHTML = ""; return; }
    var n = countPending();
    if (!n) { containerEl.innerHTML = ""; return; }
    containerEl.innerHTML = '<a href="configuracoes.html?tab=aprovacoes" class="approvals-badge" title="Solicitações pendentes de aprovação">' +
      '<i class="fa-solid fa-user-check"></i> ' + n + '<span class="ab-text"> pendente' + (n > 1 ? "s" : "") + '</span></a>';
  }

  global.Approvals = {
    TYPE_LABELS: TYPE_LABELS,
    isAdmin: isAdmin,
    canApprove: canApprove,
    request: request,
    listPending: listPending,
    countPending: countPending,
    approve: approve,
    reject: reject,
    renderBadge: renderBadge,
    concludedApptLockedFor: concludedApptLockedFor,
    paidCommissionFor: paidCommissionFor
  };
})(window);
