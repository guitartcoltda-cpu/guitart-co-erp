/* ============================================================
   Salão ERP — Notificações via WhatsApp (outbox)
   O sistema não integra com a API oficial do WhatsApp, então não é
   possível disparar mensagens sozinho. O que este módulo faz:
   1) Identifica automaticamente 3 situações (confirmação de
      agendamento, lembrete de véspera, cliente inativo há tempo) e
      registra cada uma como um item "pendente" na tabela
      `notifications`.
   2) A tela de Notificações (notificacoes.html) lista esses itens e
      monta o link wa.me com a mensagem pronta — quem estiver no
      salão clica em "Abrir WhatsApp" e confirma o envio manualmente.
   Se um dia integrar a API do WhatsApp Business, o disparo automático
   pode plugar exatamente nesse mesmo fluxo — trocando o clique manual
   por uma chamada de API sobre os mesmos registros de `notifications`.

   30/11/2026 — "Envio guiado" (a pedido do João, enquanto a contratação da
   API oficial é decidida): regras de "vale enviar agora" (staleReason /
   readiness — descartam confirmação de horário que já passou, lembrete
   vencido, avaliação antiga, cliente que já voltou...), agrupamento de
   várias notificações do mesmo cliente/dia numa mensagem só (buildQueue)
   e markSentGroup. Essas mesmas regras servem de filtro de elegibilidade
   quando o disparo virar automático. Nada aqui apaga ou altera registros:
   só leitura, exceto markSent/markSentGroup/dismiss, que já existiam.
   ============================================================ */
(function (global) {
  "use strict";

  var TYPE_LABELS = {
    confirmacao: "Confirmação de Agendamento",
    lembrete: "Lembrete de Véspera",
    inatividade: "Cliente Ausente Há Tempo",
    avaliacao: "Pedido de Avaliação",
    pagamento_admin: "Pagamentos do Dia (Administradores)"
  };

  var INACTIVE_THRESHOLD_DAYS = 45; // regra de reserva p/ cliente sem histórico suficiente p/ estimar recorrência
  var RECURRENCE_MIN_OCCURRENCES = 3; // mesmo mínimo usado na Central de Alertas (assets/js/recorrencia.js)
  var REVIEW_MAX_DAYS = 3; // pedido de avaliação só vale até 3 dias depois do atendimento
  var REMINDER_HOUR = 17; // lembrete de véspera só é gerado a partir das 17h (ver syncDayBeforeRemindersIfDue)

  function firstName(name) { return (name || "").trim().split(" ")[0] || name || ""; }

  function digitsOnly(s) { return String(s || "").replace(/\D/g, ""); }

  // Monta o link wa.me a partir do telefone cadastrado do cliente. Assume
  // DDI 55 (Brasil) quando o número não vier com código de país.
  function waLink(phone, message) {
    var digits = digitsOnly(phone);
    if (!digits) return null;
    if (digits.length <= 11) digits = "55" + digits;
    return "https://wa.me/" + digits + "?text=" + encodeURIComponent(message || "");
  }

  // Avaliação no Google (01/12/2026, pedido do João): é a avaliação que mais
  // importa para o salão, então o pedido de avaliação leva o link direto. O
  // link pode ser trocado em Configurações → Dados da Empresa
  // (settings.googleReviewUrl) — ex.: o link curto "g.page/r/.../review" do
  // Perfil da Empresa no Google, que já abre a caixa de estrelas. Sem link
  // configurado, usa a busca de avaliações do salão (sem os parâmetros de
  // rastreio do navegador, que só deixavam o link enorme).
  var DEFAULT_GOOGLE_REVIEW_URL = "https://www.google.com/search?q=avalia%C3%A7%C3%B5es+sobre+guitart+%26+co.+guaruj%C3%A1#ebo=1";
  function googleReviewUrl() {
    var st = null;
    try { st = DB.getSettings ? DB.getSettings() : null; } catch (e) { st = null; }
    var u = st && String(st.googleReviewUrl || "").trim();
    return u && /^https:\/\/\S+$/i.test(u) ? u : DEFAULT_GOOGLE_REVIEW_URL;
  }
  function reviewMessage(clientFirstName, whenLabel, servicesLabel, employeesLabel) {
    return "Oi, " + clientFirstName + "! ✨\n" +
      "Obrigado por ter vindo à Guitart & Co. " + (whenLabel || "hoje") + " para " + (servicesLabel || "seu atendimento") +
      (employeesLabel ? " com " + employeesLabel : "") + ". Esperamos que tenha amado o resultado!\n\n" +
      "Sua opinião faz toda a diferença pra gente. Pode deixar sua avaliação no *Google*? Leva menos de 1 minuto ⭐⭐⭐⭐⭐\n" +
      "👉 " + googleReviewUrl() + "\n\n" +
      "Muito obrigado pelo carinho! 💛";
  }

  var TEMPLATES = {
    confirmacao: function (ctx) {
      return "Olá, " + ctx.clientFirstName + "! Seu agendamento na Guitart & Co. está confirmado para " +
        ctx.dateLabel + " às " + ctx.time + " — " + ctx.serviceName + (ctx.employeeName ? " com " + ctx.employeeName : "") +
        ". Qualquer imprevisto, é só chamar por aqui. Até lá!";
    },
    lembrete: function (ctx) {
      return "Oi, " + ctx.clientFirstName + "! Passando para lembrar do seu horário amanhã (" + ctx.dateLabel + ") às " +
        ctx.time + " na Guitart & Co. — " + ctx.serviceName + (ctx.employeeName ? " com " + ctx.employeeName : "") +
        ". Você confirma presença?";
    },
    inatividade: function (ctx) {
      if (ctx.serviceName) {
        return "Oi, " + ctx.clientFirstName + "! Já faz um tempinho desde o seu último " + ctx.serviceName + " aqui na Guitart & Co. — você costuma voltar a cada ~" + ctx.avgGap +
          " dias, e já se passaram " + ctx.daysSince + " dias. Que tal marcar um novo horário? Estamos com a agenda aberta esperando por você!";
      }
      return "Oi, " + ctx.clientFirstName + "! Faz tempo que a gente não te vê por aqui na Guitart & Co. (" + ctx.daysSince +
        " dias desde sua última visita). Que tal marcar um novo horário? Estamos com a agenda aberta esperando por você!";
    },
    avaliacao: function (ctx) {
      return reviewMessage(ctx.clientFirstName, ctx.whenLabel, ctx.serviceName, ctx.employeeName);
    },
    pagamento_admin: function (ctx) {
      return "*Pagamentos de hoje (" + ctx.dateLabel + ")*\n" +
        ctx.count + " pagamento(s) recebido(s), totalizando " + ctx.totalLabel + ".";
    }
  };

  function hasNotification(type, refId) {
    return !!DB.findOne("notifications", function (n) { return n.type === type && n.refId === refId; });
  }

  // ---------------- Limpeza (01/12/2026) ----------------
  // Pedido do João: poder EXCLUIR notificações (não só dispensar), para não
  // deixar milhares de linhas sem valor no banco. Só que a geração automática
  // é idempotente pela EXISTÊNCIA da notificação (hasNotification acima):
  // apagar uma faria os robôs a criarem de novo (o "cliente ausente" voltaria
  // em minutos). Por isso a exclusão grava em settings.notifResetAt a
  // data/hora da limpeza, e NADA cujo evento de origem seja anterior a ela é
  // gerado de novo:
  //   confirmação → agendamento criado antes da limpeza;
  //   avaliação   → atendimento de um dia anterior ao da limpeza;
  //   lembrete    → agendamento antigo cujo lembrete já tinha "saído" (17h da
  //                 véspera) antes da limpeza;
  //   ausente     → cliente que já tinha passado da data prevista de retorno.
  // Tudo o que acontecer depois da limpeza segue gerando normalmente.
  function resetAt() {
    var s = DB.getSettings ? DB.getSettings() : null;
    return (s && s.notifResetAt) || "";
  }
  function localISODate(d) {
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
  }
  function resetDate() { var r = resetAt(); return r ? localISODate(new Date(r)) : ""; }
  // Momento em que o lembrete de um agendamento "sai": 17h da véspera (hora local).
  function reminderMomentISO(apptDate) {
    var d = new Date(apptDate + "T00:00:00");
    d.setDate(d.getDate() - 1);
    d.setHours(REMINDER_HOUR, 0, 0, 0);
    return d.toISOString();
  }
  function blockedByReset(type, a, dueDate) {
    var r = resetAt();
    if (!r) return false;
    if (type === "confirmacao") return !!(a && a.createdAt && a.createdAt < r);
    if (type === "avaliacao") return !!(a && a.date && a.date < resetDate());
    if (type === "lembrete") return !!(a && (!a.createdAt || a.createdAt < r) && reminderMomentISO(a.date) <= r);
    if (type === "inatividade") return !!(dueDate && dueDate < resetDate());
    return false;
  }

  // Exclui de vez (do banco) as notificações indicadas — ver "Limpeza" acima.
  // Antes de marcar a limpeza, roda a geração automática uma vez: assim tudo o
  // que já devia existir agora (ex.: lembretes das 17h) é criado ANTES da marca
  // e não se perde; só o que a pessoa escolheu é apagado. Devolve a função
  // que apaga um id (a tela chama aos poucos, para não sobrecarregar o banco).
  function prepareDelete() {
    try { syncAll(); } catch (e) { /* geração falhou: segue com a limpeza mesmo assim */ }
    var now = new Date().toISOString();
    if (DB.mergeSettingsField) DB.mergeSettingsField("notifResetAt", function (cur) { return cur && cur > now ? cur : now; });
  }
  function removeNotification(id) {
    return DB.remove("notifications", id);
  }

  // Chamado pela Agenda logo após criar um agendamento novo (status
  // "agendado") — enfileira a notificação de confirmação para aquele
  // atendimento específico (idempotente: 1 por agendamento).
  // CONFIRMAÇÃO DE AGENDAMENTO DESATIVADA (05/12/2026, pedido do João): as
  // confirmações acumulavam muitas mensagens. Marcar um atendimento não gera
  // mais notificação nem mensagem — para esse cenário fica só o Lembrete de
  // Véspera. A função continua existindo (a Agenda chama), mas não cria nada.
  // As confirmações pendentes que já existiam ficam fora da tela (RETIRED),
  // sem apagar nada do banco; as já enviadas continuam no histórico.
  var RETIRED_TYPES = { confirmacao: true };
  function isRetired(n) { return !!(n && RETIRED_TYPES[n.type] && n.status === "pendente"); }
  function visible(list) { return (list || []).filter(function (n) { return !isRetired(n); }); }

  function queueBookingConfirmation(appt) {
    if (RETIRED_TYPES.confirmacao) return null;
    if (!appt || appt.status !== "agendado") return null;
    if (hasNotification("confirmacao", appt.id)) return null;
    if (blockedByReset("confirmacao", appt)) return null;
    var client = DB.get("clients", appt.clientId);
    if (!client) return null;
    return DB.insert("notifications", {
      type: "confirmacao", refId: appt.id, clientId: client.id, appointmentId: appt.id,
      status: "pendente", createdDate: Utils.todayISO(), meta: null
    });
  }

  // Chamado pela Agenda logo após concluir um atendimento (ver
  // concludeAppointment em assets/js/agenda.js) — enfileira um pedido de
  // avaliação/comentário para o cliente daquele atendimento (idempotente: 1
  // por agendamento, igual à confirmação de agendamento acima).
  function queueReviewRequest(appt) {
    if (!appt || appt.status !== "concluido") return null;
    if (hasNotification("avaliacao", appt.id)) return null;
    if (blockedByReset("avaliacao", appt)) return null;
    var client = DB.get("clients", appt.clientId);
    if (!client) return null;
    return DB.insert("notifications", {
      type: "avaliacao", refId: appt.id, clientId: client.id, appointmentId: appt.id,
      status: "pendente", createdDate: Utils.todayISO(), meta: null
    });
  }

  // Varre os pagamentos (transações com status "pago") registrados HOJE e,
  // se houver ao menos um, garante 1 notificação pendente por administrador
  // ativo (idempotente por dia — refId = adminId + data). Chamado em toda
  // página do sistema via syncAll() (mesmo padrão do lembrete de véspera),
  // então "automático" aqui significa: assim que um Administrador abrir o
  // sistema depois de algum pagamento do dia, a notificação já está lá.
  function syncDailyPaymentAlerts() {
    var today = Utils.todayISO();
    var todaysPayments = DB.all("transactions").filter(function (t) { return t.status === "pago" && t.date === today; });
    if (!todaysPayments.length) return 0;
    var total = todaysPayments.reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0);
    var admins = DB.all("users").filter(function (u) { return u.role === "Administrador" && u.active !== false; });
    var created = 0;
    admins.forEach(function (admin) {
      var refId = admin.id + "_" + today;
      if (hasNotification("pagamento_admin", refId)) return;
      DB.insert("notifications", {
        type: "pagamento_admin", refId: refId, clientId: null, appointmentId: null, adminUserId: admin.id,
        status: "pendente", createdDate: today,
        meta: { date: today, count: todaysPayments.length, total: Math.round(total * 100) / 100 }
      });
      created++;
    });
    return created;
  }

  // Varre os agendamentos de amanhã e garante 1 lembrete de véspera por
  // atendimento "agendado" (idempotente). Uso interno — ver
  // syncDayBeforeRemindersIfDue, que é a versão com o gatilho de horário
  // que o resto do sistema chama.
  function syncDayBeforeReminders() {
    var tomorrow = Utils.addDays(Utils.todayISO(), 1);
    var created = 0;
    DB.all("appointments").filter(function (a) { return a.status === "agendado" && a.date === tomorrow; }).forEach(function (a) {
      if (hasNotification("lembrete", a.id)) return;
      if (blockedByReset("lembrete", a)) return;
      var client = DB.get("clients", a.clientId);
      if (!client) return;
      DB.insert("notifications", {
        type: "lembrete", refId: a.id, clientId: client.id, appointmentId: a.id,
        status: "pendente", createdDate: Utils.todayISO(), meta: null
      });
      created++;
    });
    return created;
  }

  // O pedido é que a confirmação de véspera "saia" todos os dias às 17h,
  // de forma automática. Como este é um app 100% client-side sem servidor
  // (não existe processo rodando com o navegador fechado), o melhor
  // equivalente é: assim que o relógio do dispositivo passar das 17h, a
  // fila é gerada sozinha na primeira tela que a pessoa abrir no sistema —
  // sem precisar entrar em Notificações manualmente (ver layout.js, que
  // chama isso em toda página). Antes das 17h, nada é gerado ainda.
  function syncDayBeforeRemindersIfDue() {
    if (new Date().getHours() < REMINDER_HOUR) return 0;
    return syncDayBeforeReminders();
  }

  // Identifica clientes que provavelmente já deveriam ter voltado, usando
  // o padrão de recorrência real de cada um (intervalo médio entre
  // atendimentos concluídos do mesmo serviço — mesmo cálculo da Central de
  // Alertas, ver assets/js/recorrencia.js) em vez de um número fixo de
  // dias igual pra todo mundo. Cliente com um serviço de recorrência
  // vencida (data prevista do próximo já passou, e ainda não tem retorno
  // marcado) gera o alerta citando aquele serviço. Só cai na regra fixa de
  // INACTIVE_THRESHOLD_DAYS dias quando não há histórico suficiente (menos
  // de 3 atendimentos concluídos do mesmo serviço) para estimar um padrão.
  function syncInactiveAlerts() {
    var today = Utils.todayISO();
    var created = 0;
    var appointments = DB.all("appointments");

    var dueByClient = {};
    if (global.Recorrencia) {
      Recorrencia.compute(appointments, today, RECURRENCE_MIN_OCCURRENCES).forEach(function (r) {
        if (r.hasFutureSame || r.daysUntil > 0) return; // ainda não venceu, ou já tem retorno marcado
        if (!dueByClient[r.clientId] || r.daysUntil < dueByClient[r.clientId].daysUntil) dueByClient[r.clientId] = r;
      });
    }

    // Agrupa os agendamentos por cliente uma única vez (em vez de um
    // .filter()/.some() varrendo TODOS os agendamentos para CADA cliente,
    // dentro do forEach abaixo) — essa função roda em toda tela do sistema
    // (via layout.js), então é o ponto de maior efeito multiplicador de
    // qualquer ineficiência. Mesmo resultado, custo O(clientes +
    // agendamentos) em vez de O(clientes × agendamentos).
    var doneByClient = {}, hasFutureByClient = {};
    appointments.forEach(function (a) {
      if (a.status === "concluido") (doneByClient[a.clientId] || (doneByClient[a.clientId] = [])).push(a);
      else if (a.status === "agendado" && a.date >= today) hasFutureByClient[a.clientId] = true;
    });
    // Índice de notificações "inatividade" já existentes, por refId — evita
    // repetir DB.findOne (que varre todas as notificações) para cada
    // cliente pendente encontrado abaixo.
    var existingInativRefIds = {};
    DB.all("notifications").forEach(function (n) { if (n.type === "inatividade") existingInativRefIds[n.refId] = true; });
    var servicesById = {};
    DB.all("services").forEach(function (s) { servicesById[s.id] = s; });

    DB.all("clients").forEach(function (c) {
      var done = (doneByClient[c.id] || []).slice().sort(function (x, y) { return y.date.localeCompare(x.date); });
      if (!done.length) return;
      if (hasFutureByClient[c.id]) return;

      var due = dueByClient[c.id];
      if (due) {
        var service = servicesById[due.serviceId];
        var refId = c.id + "_" + due.serviceId + "_" + due.lastDate;
        if (existingInativRefIds[refId]) return;
        if (blockedByReset("inatividade", null, due.expectedNext)) return;
        DB.insert("notifications", {
          type: "inatividade", refId: refId, clientId: c.id, appointmentId: null,
          status: "pendente", createdDate: today,
          meta: { daysSince: due.daysSinceLast, lastDate: due.lastDate, serviceName: service ? service.name : null, avgGap: due.avgGap, rule: "recorrencia" }
        });
        created++;
        return;
      }

      // Regra de reserva: sem padrão de recorrência identificável ainda.
      var lastDate = done[0].date;
      var daysSince = Utils.daysBetween(lastDate, today);
      if (daysSince < INACTIVE_THRESHOLD_DAYS) return;
      var refId2 = c.id + "_" + lastDate;
      if (existingInativRefIds[refId2]) return;
      if (blockedByReset("inatividade", null, Utils.addDays(lastDate, INACTIVE_THRESHOLD_DAYS))) return;
      DB.insert("notifications", {
        type: "inatividade", refId: refId2, clientId: c.id, appointmentId: null,
        status: "pendente", createdDate: today, meta: { daysSince: daysSince, lastDate: lastDate, rule: "fixo" }
      });
      created++;
    });
    return created;
  }

  // Roda as checagens automáticas (a de confirmação é disparada na hora,
  // pela Agenda, ao criar o agendamento). Chamado em toda página do
  // sistema, não só em Notificações — ver layout.js.
  function syncAll() {
    return { reminders: syncDayBeforeRemindersIfDue(), inactive: syncInactiveAlerts(), dailyPayments: syncDailyPaymentAlerts() };
  }

  // syncInactiveAlerts() varre TODOS os clientes x agendamentos concluídos
  // toda vez que roda — como layout.js chama syncAll() em toda página do
  // sistema (não só em Notificações), isso significava refazer essa varredura
  // completa a cada troca de tela, deixando a navegação mais lenta à medida
  // que a base cresce. Como as inserções aqui são idempotentes (ver
  // hasNotification acima — nunca duplica), não tem problema nenhum rodar de
  // tempos em tempos em vez de a cada clique: usa uma marca no localStorage
  // (compartilhada entre abas) para só repetir a varredura depois de alguns
  // minutos.
  var SYNC_THROTTLE_MS = 3 * 60 * 1000;
  var SYNC_THROTTLE_KEY = "salaoErpNotifSyncAt_v1";

  function syncThrottled() {
    try {
      var last = Number(localStorage.getItem(SYNC_THROTTLE_KEY) || 0);
      if (Date.now() - last < SYNC_THROTTLE_MS) return null;
      localStorage.setItem(SYNC_THROTTLE_KEY, String(Date.now()));
    } catch (e) {
      // localStorage indisponível — sem como marcar, então segue e roda
      // mesmo assim (mesmo comportamento de antes desse ajuste).
    }
    return syncAll();
  }

  // "hoje" / "ontem" / "no dia 28/11/2026" — o pedido de avaliação nem sempre
  // sai no mesmo dia do atendimento.
  function whenLabelFor(dateISO) {
    var today = Utils.todayISO();
    if (!dateISO || dateISO === today) return "hoje";
    if (dateISO === Utils.addDays(today, -1)) return "ontem";
    return "no dia " + Utils.fmtDate(dateISO);
  }

  function contextFor(n) {
    var client = DB.get("clients", n.clientId);
    var appt = n.appointmentId ? DB.get("appointments", n.appointmentId) : null;
    var service = appt ? DB.get("services", appt.serviceId) : null;
    var employee = appt ? DB.get("employees", appt.employeeId) : null;
    return {
      clientFirstName: firstName(client ? client.name : ""),
      dateLabel: (n.meta && n.meta.date) ? Utils.fmtDate(n.meta.date) : (appt ? Utils.fmtDate(appt.date) : ""),
      time: appt ? appt.time : "",
      serviceName: service ? service.name : (n.meta && n.meta.serviceName) || "",
      employeeName: employee ? employee.name : "",
      daysSince: (n.meta && n.meta.daysSince) || "",
      avgGap: (n.meta && n.meta.avgGap) || "",
      whenLabel: appt ? whenLabelFor(appt.date) : "hoje",
      count: (n.meta && n.meta.count) || 0,
      totalLabel: (n.meta && n.meta.total != null && global.Utils) ? Utils.fmtMoney(n.meta.total) : ""
    };
  }

  function messageFor(n) {
    var fn = TEMPLATES[n.type];
    return fn ? fn(contextFor(n)) : "";
  }

  // Quem deve receber esta notificação: um cliente (a maioria dos tipos) ou
  // um usuário Administrador (tipo pagamento_admin, ver
  // syncDailyPaymentAlerts). Centraliza aqui para a tela de Notificações não
  // precisar saber a diferença entre os dois casos.
  function recipientFor(n) {
    if (n.adminUserId) {
      var admin = DB.get("users", n.adminUserId);
      if (!admin) return null;
      return { name: (admin.firstName + " " + admin.lastName).trim(), phone: admin.phone, photoDataUrl: null };
    }
    var client = DB.get("clients", n.clientId);
    if (!client) return null;
    return { name: client.name, phone: client.phone, photoDataUrl: client.photoDataUrl };
  }

  function linkFor(n) {
    var recipient = recipientFor(n);
    if (!recipient) return null;
    return waLink(recipient.phone, messageFor(n));
  }

  function markSent(id) {
    var n = DB.get("notifications", id);
    if (!n) return;
    DB.update("notifications", id, { status: "enviada", sentAt: new Date().toISOString() });
    var client = DB.get("clients", n.clientId);
    DB.log("Notificações", "Marcou como enviada a notificação de WhatsApp (" + (TYPE_LABELS[n.type] || n.type) + ") para " + (client ? client.name : "cliente removido"));
  }

  function dismiss(id) {
    var n = DB.get("notifications", id);
    if (!n) return;
    DB.update("notifications", id, { status: "cancelada" });
  }


  // ---------------- Envio guiado: o que ainda vale enviar ----------------
  function nowHM() {
    var d = new Date();
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  // Motivo pelo qual uma notificação PENDENTE já não vale mais a pena enviar
  // (texto curto para mostrar na tela), ou null se ainda vale. Só leitura.
  function staleReason(n) {
    var today = Utils.todayISO();
    var appt = n.appointmentId ? DB.get("appointments", n.appointmentId) : null;
    if (n.type === "confirmacao") {
      if (!appt) return "Agendamento removido";
      if (appt.status !== "agendado") return "Agendamento não está mais ativo";
      if (appt.date < today || (appt.date === today && appt.time && appt.time <= nowHM())) return "O horário já passou";
      return null;
    }
    if (n.type === "lembrete") {
      if (!appt) return "Agendamento removido";
      if (appt.status !== "agendado") return "Agendamento não está mais ativo";
      if (appt.date <= today) return "Lembrete de véspera já expirou";
      return null;
    }
    if (n.type === "avaliacao") {
      if (!appt) return "Atendimento removido";
      if (Utils.daysBetween(appt.date, today) > REVIEW_MAX_DAYS) return "Atendimento de mais de " + REVIEW_MAX_DAYS + " dias atrás";
      return null;
    }
    if (n.type === "inatividade") {
      var lastDate = (n.meta && n.meta.lastDate) || "";
      var back = DB.all("appointments").some(function (a) {
        if (a.clientId !== n.clientId) return false;
        if (a.status === "agendado" && a.date >= today) return true;
        return a.status === "concluido" && lastDate && a.date > lastDate;
      });
      return back ? "Cliente já voltou ou tem horário marcado" : null;
    }
    if (n.type === "pagamento_admin") {
      return (n.createdDate || "") < today ? "Resumo de outro dia" : null;
    }
    return null;
  }

  function phoneOk(phone) {
    var d = digitsOnly(phone);
    return d.length >= 10 && d.length <= 13;
  }

  // "pronta" (vale enviar agora) | "vencida" (já não vale) | "sem_telefone".
  function readiness(n) {
    if (!n || n.status !== "pendente") return { state: "outra", reason: null };
    var r = recipientFor(n);
    if (!r) return { state: "vencida", reason: "Destinatário removido" };
    var stale = staleReason(n);
    if (stale) return { state: "vencida", reason: stale };
    if (!phoneOk(r.phone)) return { state: "sem_telefone", reason: "Sem telefone válido cadastrado" };
    return { state: "pronta", reason: null };
  }

  var QUEUE_TYPE_ORDER = { lembrete: 1, confirmacao: 2, avaliacao: 3, inatividade: 4, pagamento_admin: 5 };
  var GROUPABLE = { confirmacao: true, lembrete: true, avaliacao: true };

  function joinList(arr) {
    if (arr.length <= 1) return arr.join("");
    return arr.slice(0, -1).join(", ") + " e " + arr[arr.length - 1];
  }

  // Mensagem única para várias notificações do mesmo cliente/tipo/data.
  function groupMessage(notifs) {
    if (notifs.length === 1) return messageFor(notifs[0]);
    var type = notifs[0].type;
    var ctxs = notifs.map(function (n) {
      var appt = n.appointmentId ? DB.get("appointments", n.appointmentId) : null;
      return { c: contextFor(n), time: appt ? appt.time || "" : "" };
    }).sort(function (a, b) { return a.time.localeCompare(b.time); });
    var first = ctxs[0].c;
    function line(x) {
      return "• " + (x.time ? x.time + " — " : "") + (x.c.serviceName || "atendimento") + (x.c.employeeName ? " com " + x.c.employeeName : "");
    }
    // Linhas idênticas (mesmo horário, serviço e profissional) aparecem uma vez
    // só — acontece quando o mesmo atendimento foi lançado mais de uma vez.
    var seenLines = {}, uniq = [];
    ctxs.forEach(function (x) { var l = line(x); if (!seenLines[l]) { seenLines[l] = true; uniq.push(x); } });
    if (uniq.length === 1 && type !== "avaliacao") return messageFor(notifs[0]);
    ctxs = uniq;
    if (type === "confirmacao") {
      return "Olá, " + first.clientFirstName + "! Seus agendamentos na Guitart & Co. estão confirmados para " + first.dateLabel + ":\n" +
        ctxs.map(line).join("\n") + "\nQualquer imprevisto, é só chamar por aqui. Até lá!";
    }
    if (type === "lembrete") {
      return "Oi, " + first.clientFirstName + "! Passando para lembrar dos seus horários amanhã (" + first.dateLabel + ") na Guitart & Co.:\n" +
        ctxs.map(line).join("\n") + "\nVocê confirma presença?";
    }
    // avaliacao
    var services = [], emps = [];
    ctxs.forEach(function (x) {
      if (x.c.serviceName && services.indexOf(x.c.serviceName) === -1) services.push(x.c.serviceName);
      if (x.c.employeeName && emps.indexOf(x.c.employeeName) === -1) emps.push(x.c.employeeName);
    });
    return reviewMessage(first.clientFirstName, first.whenLabel, joinList(services), joinList(emps));
  }

  // Fila de envio: recebe notificações (pendentes) e devolve grupos prontos
  // para enviar — 1 grupo = 1 mensagem para 1 destinatário. Só entram as
  // "prontas" (readiness). Várias notificações do mesmo cliente + tipo + data
  // do atendimento viram UMA mensagem (o cliente não recebe 3 confirmações
  // seguidas por 3 serviços da mesma visita).
  function buildQueue(notifs) {
    var groups = [], byKey = {};
    notifs.forEach(function (n) {
      if (readiness(n).state !== "pronta") return;
      var appt = n.appointmentId ? DB.get("appointments", n.appointmentId) : null;
      var key = GROUPABLE[n.type] && appt && n.clientId
        ? n.type + "|" + n.clientId + "|" + appt.date
        : "single|" + n.id;
      var g = byKey[key];
      if (!g) {
        g = byKey[key] = { key: key, type: n.type, notifs: [], sortDate: appt ? appt.date : (n.createdDate || ""), sortTime: appt ? appt.time || "" : "" };
        groups.push(g);
      }
      g.notifs.push(n);
    });
    groups.forEach(function (g) {
      g.ids = g.notifs.map(function (n) { return n.id; });
      g.recipient = recipientFor(g.notifs[0]);
      g.message = groupMessage(g.notifs);
      g.link = g.recipient ? waLink(g.recipient.phone, g.message) : null;
    });
    groups.sort(function (a, b) {
      return (QUEUE_TYPE_ORDER[a.type] || 9) - (QUEUE_TYPE_ORDER[b.type] || 9) ||
        a.sortDate.localeCompare(b.sortDate) || a.sortTime.localeCompare(b.sortTime);
    });
    return groups;
  }

  // Resumo para o painel "Pronto para enviar": quantas mensagens (grupos)
  // por tipo, quantas notificações vencidas e sem telefone.
  function summary(notifs) {
    var pend = notifs.filter(function (n) { return n.status === "pendente" && !isRetired(n); });
    var out = { pending: pend.length, ready: 0, readyByType: {}, stale: 0, staleIds: [], noPhone: 0 };
    var ready = [];
    pend.forEach(function (n) {
      var r = readiness(n);
      if (r.state === "vencida") { out.stale++; out.staleIds.push(n.id); }
      else if (r.state === "sem_telefone") out.noPhone++;
      else ready.push(n);
    });
    buildQueue(ready).forEach(function (g) {
      out.ready++;
      out.readyByType[g.type] = (out.readyByType[g.type] || 0) + 1;
    });
    return out;
  }

  // Marca várias notificações como enviadas (mesma mensagem agrupada).
  function markSentGroup(ids) {
    ids.forEach(function (id) { markSent(id); });
  }

  global.Notificacoes = {
    TYPE_LABELS: TYPE_LABELS,
    waLink: waLink,
    queueBookingConfirmation: queueBookingConfirmation,
    isRetired: isRetired, visible: visible, _retired: RETIRED_TYPES, // _retired: só para testes
    queueReviewRequest: queueReviewRequest,
    syncDayBeforeReminders: syncDayBeforeReminders,
    syncDayBeforeRemindersIfDue: syncDayBeforeRemindersIfDue,
    syncInactiveAlerts: syncInactiveAlerts,
    syncDailyPaymentAlerts: syncDailyPaymentAlerts,
    syncAll: syncAll,
    syncThrottled: syncThrottled,
    messageFor: messageFor,
    linkFor: linkFor,
    recipientFor: recipientFor,
    markSent: markSent,
    markSentGroup: markSentGroup,
    dismiss: dismiss,
    prepareDelete: prepareDelete,
    removeNotification: removeNotification,
    blockedByReset: blockedByReset,
    googleReviewUrl: googleReviewUrl,
    DEFAULT_GOOGLE_REVIEW_URL: DEFAULT_GOOGLE_REVIEW_URL,
    staleReason: staleReason,
    readiness: readiness,
    phoneOk: phoneOk,
    buildQueue: buildQueue,
    groupMessage: groupMessage,
    summary: summary
  };
})(window);
