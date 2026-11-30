(function () {
  "use strict";

  // Filtro de data (De/Até): sobre createdDate (quando a notificação foi
  // gerada) — a pedido do usuário (16/09/2026, continuação), para
  // conseguir restringir a lista só ao que é relevante enviar, num salão
  // com muita notificação pendente acumulada. Fica vazio por padrão (sem
  // filtrar por data, igual ao comportamento de antes desta mudança) —
  // preencher De/Até é uma escolha explícita de quem estiver usando a
  // tela, não algo que já vem escondendo notificações pendentes sozinho.
  var filters = { type: "", status: "pronta", dateStart: "", dateEnd: "" };
  var selected = {}; // id -> true, only tracks pending items currently checked

  document.addEventListener("DOMContentLoaded", function () { DB.ready.then(function () { setTimeout(init, 0); }); });

  function init() {
    // A geração automática (lembrete de véspera a partir das 17h + alerta
    // de cliente ausente por recorrência) já roda em toda página do
    // sistema — ver assets/js/layout.js. Esta tela só acompanha o que os
    // robôs já colocaram na fila (e, para confirmação/lembrete, dispara o
    // envio manual via wa.me).

    Utils.qs("#nt-date-start").addEventListener("change", function (e) { filters.dateStart = e.target.value; render(); });
    Utils.qs("#nt-date-end").addEventListener("change", function (e) { filters.dateEnd = e.target.value; render(); });
    Utils.qs("#btn-clear-nt-filters").addEventListener("click", function () {
      filters.dateStart = ""; filters.dateEnd = "";
      Utils.qs("#nt-date-start").value = ""; Utils.qs("#nt-date-end").value = "";
      render();
    });

    // Abas por categoria de mensagem (16/09/2026, continuação) — substitui
    // o antigo <select> de "Tipo" por abas visuais (mesmo padrão já usado
    // em Conciliação Bancária/Gestão de Ponto), no lugar em que a tela
    // ficava com um espaço vazio entre o cabeçalho do card e a barra de
    // seleção em lote.
    Utils.qsa(".tab-btn", Utils.qs("#nt-tabs")).forEach(function (btn) {
      btn.addEventListener("click", function () {
        Utils.qsa(".tab-btn", Utils.qs("#nt-tabs")).forEach(function (b) { b.classList.remove("active"); });
        btn.classList.add("active");
        filters.type = btn.getAttribute("data-type");
        render();
      });
    });

    Utils.qs("#nt-status").addEventListener("change", function (e) { filters.status = e.target.value; selected = {}; render(); });

    Utils.qs("#nt-select-all").addEventListener("change", function (e) {
      var pending = getItems().filter(function (n) { return n.status === "pendente"; });
      if (e.target.checked) pending.forEach(function (n) { selected[n.id] = true; });
      else selected = {};
      render();
    });

    // 30/11/2026: o antigo "abrir várias abas de uma vez" foi trocado pelo
    // envio guiado — o navegador bloqueava as abas extras e, mesmo assim, as
    // notificações eram marcadas como enviadas (mensagem perdida). Agora só é
    // marcada como enviada depois de a pessoa confirmar "Enviei".
    Utils.qs("#nt-bulk-open").addEventListener("click", function () {
      var ids = Object.keys(selected);
      if (!ids.length) return;
      var notifs = ids.map(function (id) { return DB.get("notifications", id); }).filter(Boolean);
      var ready = notifs.filter(function (n) { return Notificacoes.readiness(n).state === "pronta"; });
      var left = notifs.length - ready.length;
      if (left) Toast.show(left + " selecionada(s) ficaram de fora (vencidas ou sem telefone válido). Use \"Enviar mesmo assim\" na linha, se quiser.", "info");
      selected = {};
      startGuided(ready, "Envio guiado — selecionados");
    });

    Utils.qs("#nt-bulk-dismiss").addEventListener("click", function () {
      var ids = Object.keys(selected);
      if (!ids.length) return;
      Modal.confirm({
        title: "Dispensar notificações selecionadas",
        message: "Dispensar " + ids.length + " notificação(ões) selecionada(s) sem enviar?",
        danger: true,
        onConfirm: function () {
          ids.forEach(function (id) { Notificacoes.dismiss(id); });
          selected = {};
          Toast.show("Notificações dispensadas", "info");
          render();
        }
      });
    });

    Utils.qs("#nt-status").value = filters.status;
    Utils.qs("#nt-ready-body").addEventListener("click", onPanelClick);

    render();
    // Atualização ao vivo (ver LiveRefresh em layout.js).
    if (window.LiveRefresh) window.LiveRefresh.register(render, { hot: ["notifications"], cold: [] });
  }

  function getItems() {
    return DB.all("notifications").filter(function (n) {
      if (filters.type && n.type !== filters.type) return false;
      if (filters.status === "pronta" || filters.status === "vencida" || filters.status === "sem_telefone") {
        if (n.status !== "pendente" || Notificacoes.readiness(n).state !== filters.status) return false;
      } else if (filters.status && n.status !== filters.status) return false;
      if (filters.dateStart && (n.createdDate || "") < filters.dateStart) return false;
      if (filters.dateEnd && (n.createdDate || "") > filters.dateEnd) return false;
      return true;
    }).sort(function (a, b) {
      return (b.createdDate || "").localeCompare(a.createdDate || "") || (b.createdAt || "").localeCompare(a.createdAt || "");
    });
  }

  function render() {
    var all = DB.all("notifications");
    var pendentes = all.filter(function (n) { return n.status === "pendente"; });
    document.getElementById("nt-kpis").innerHTML = [
      kpi("Pendentes", String(pendentes.length), "fa-clock", "#b7791f", "#fdf2df"),
      kpi("Confirmações", String(pendentes.filter(function (n) { return n.type === "confirmacao"; }).length), "fa-calendar-check", "#0eb8d9", "#dbf7fc"),
      kpi("Lembretes de Véspera", String(pendentes.filter(function (n) { return n.type === "lembrete"; }).length), "fa-bell", "#b7791f", "#fdf2df"),
      kpi("Clientes Ausentes", String(pendentes.filter(function (n) { return n.type === "inatividade"; }).length), "fa-user-clock", "#c23b3b", "#fbe6e6"),
      kpi("Pedidos de Avaliação", String(pendentes.filter(function (n) { return n.type === "avaliacao"; }).length), "fa-star", "#6d5efc", "#ece9ff"),
      kpi("Pagamentos do Dia", String(pendentes.filter(function (n) { return n.type === "pagamento_admin"; }).length), "fa-sack-dollar", "#1baf7a", "#e2f5ec"),
      kpi("Já Enviadas", String(all.filter(function (n) { return n.status === "enviada"; }).length), "fa-circle-check", "#1baf7a", "#e2f5ec")
    ].join("");

    renderReadyPanel(all);

    var items = getItems();
    var listEl = document.getElementById("nt-list");
    if (!items.length) {
      listEl.innerHTML = '<div class="empty-state"><div class="es-icon"><i class="fa-regular fa-comment-dots"></i></div>' +
        '<h4>Nenhuma notificação encontrada</h4><p>Ajuste os filtros ou aguarde novos agendamentos/alertas serem gerados.</p></div>';
      return;
    }

    // Só faz sentido selecionar itens pendentes (enviadas/dispensadas não
    // têm ação em lote) — descarta seleção de qualquer id que não esteja
    // mais na lista de pendentes visível (ex.: filtro mudou).
    var pendingIds = {};
    items.forEach(function (n) { if (n.status === "pendente") pendingIds[n.id] = true; });
    Object.keys(selected).forEach(function (id) { if (!pendingIds[id]) delete selected[id]; });

    listEl.innerHTML = items.map(function (n) {
      var recipient = Notificacoes.recipientFor(n);
      var message = Notificacoes.messageFor(n);
      var link = Notificacoes.linkFor(n);
      var statusBadge = n.status === "pendente" ? '<span class="badge badge-warning">Pendente</span>' :
        n.status === "enviada" ? '<span class="badge badge-success">Enviada</span>' : '<span class="badge badge-gray">Dispensada</span>';
      var actions = '<button class="btn btn-sm btn-icon btn-ghost" data-details="' + n.id + '" title="Ver mensagem completa"><i class="fa-solid fa-eye"></i></button>';
      var rd = n.status === "pendente" ? Notificacoes.readiness(n) : { state: "outra" };
      if (n.status === "pendente") {
        if (rd.state === "pronta") {
          actions += '<a class="btn btn-sm btn-primary" target="_blank" rel="noopener" href="' + link + '" data-mark-sent="' + n.id + '"><i class="fa-solid fa-paper-plane"></i> Abrir WhatsApp</a>';
        } else if (rd.state === "vencida" && link) {
          actions += '<a class="btn btn-sm btn-ghost" target="_blank" rel="noopener" href="' + link + '" data-mark-sent="' + n.id + '" title="Já não vale a pena (' + Utils.escapeHtml(rd.reason || "") + '), mas você pode enviar mesmo assim">Enviar mesmo assim</a>';
        } else if (rd.state === "sem_telefone") {
          actions += '<span class="small text-danger">' + (recipient && recipient.phone ? "Telefone inválido" : "Sem telefone cadastrado") + '</span>';
        } else {
          actions += '<span class="small text-danger">Sem telefone cadastrado</span>';
        }
        actions += '<button class="btn btn-sm btn-ghost" data-dismiss="' + n.id + '" title="Dispensar sem enviar">Dispensar</button>';
      }
      var checkboxHtml = n.status === "pendente"
        ? '<div class="nt-select-cell"><input type="checkbox" class="nt-select" data-select="' + n.id + '"' + (selected[n.id] ? " checked" : "") + '></div>'
        : '<div class="nt-select-cell"></div>';
      return '<div class="nt-row' + (rd.state === "vencida" ? " nt-row-stale" : "") + '">' +
        '<div class="nt-row-main">' +
          checkboxHtml +
          Utils.avatarHtml(recipient ? recipient.name : "?", recipient ? recipient.photoDataUrl : null) +
          '<div style="min-width:0;">' +
            '<div class="flex items-center gap-8"><span class="font-bold">' + Utils.escapeHtml(recipient ? recipient.name : "Destinatário removido") + '</span>' +
              '<span class="nt-type-badge nt-type-' + n.type + '">' + (Notificacoes.TYPE_LABELS[n.type] || n.type) + '</span></div>' +
            '<div class="nt-msg-preview" title="' + Utils.escapeHtml(message) + '">' + Utils.escapeHtml(message) + '</div>' +
            (rd.state === "vencida" ? '<div class="nt-stale-reason"><i class="fa-solid fa-hourglass-end"></i> Vencida: ' + Utils.escapeHtml(rd.reason || "") + '</div>' : '') +
          '</div>' +
        '</div>' +
        '<div class="flex items-center gap-12">' +
          '<div class="small text-muted">' + statusBadge + '<div style="margin-top:2px;">' + Utils.fmtDate(n.createdDate) + '</div></div>' +
          '<div class="nt-actions">' + actions + '</div>' +
        '</div>' +
        '</div>';
    }).join("");

    Utils.qsa("[data-mark-sent]", listEl).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var id = btn.getAttribute("data-mark-sent");
        // Marca como enviada assim que o link é aberto — o clique já
        // dispara a navegação para o WhatsApp em outra aba.
        Notificacoes.markSent(id);
        Toast.show("WhatsApp aberto e notificação marcada como enviada", "success");
        setTimeout(render, 150);
      });
    });
    Utils.qsa("[data-dismiss]", listEl).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var id = btn.getAttribute("data-dismiss");
        Notificacoes.dismiss(id);
        Toast.show("Notificação dispensada", "info");
        render();
      });
    });
    Utils.qsa("[data-details]", listEl).forEach(function (btn) {
      btn.addEventListener("click", function () { openDetailsModal(btn.getAttribute("data-details")); });
    });
    Utils.qsa("[data-select]", listEl).forEach(function (cb) {
      cb.addEventListener("change", function () {
        var id = cb.getAttribute("data-select");
        if (cb.checked) selected[id] = true; else delete selected[id];
        renderBulkBar();
      });
    });

    renderBulkBar(items);
  }

  // Abre um modal com a mensagem completa (a prévia na lista corta com
  // reticências) — o usuário pode ler tudo antes de decidir enviar, e
  // repetir as mesmas ações (abrir WhatsApp / dispensar) direto daqui.
  function openDetailsModal(id) {
    var n = DB.get("notifications", id);
    if (!n) return;
    var recipient = Notificacoes.recipientFor(n);
    var message = Notificacoes.messageFor(n);
    var link = Notificacoes.linkFor(n);
    var statusLabel = n.status === "pendente" ? "Pendente" : n.status === "enviada" ? "Enviada" : "Dispensada";
    var body =
      '<div class="flex items-center gap-8 mb-16">' +
        Utils.avatarHtml(recipient ? recipient.name : "?", recipient ? recipient.photoDataUrl : null) +
        '<div>' +
          '<div class="font-bold">' + Utils.escapeHtml(recipient ? recipient.name : "Destinatário removido") + '</div>' +
          '<div class="small text-muted">' + (Notificacoes.TYPE_LABELS[n.type] || n.type) + ' · ' + statusLabel + ' · ' + Utils.fmtDate(n.createdDate) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="nt-detail-msg">' + Utils.escapeHtml(message) + '</div>' +
      (recipient && recipient.phone ? '<div class="small text-muted mt-8">Telefone: ' + Utils.escapeHtml(recipient.phone) + '</div>' : '<div class="small text-danger mt-8">Sem telefone cadastrado — não é possível montar o link do WhatsApp.</div>');
    var foot = '<button class="btn btn-secondary" data-close-modal>Fechar</button>';
    if (n.status === "pendente") {
      if (link) foot += '<a class="btn btn-primary" target="_blank" rel="noopener" href="' + link + '" id="ntd-open">Abrir WhatsApp</a>';
      foot += '<button class="btn btn-ghost" id="ntd-dismiss">Dispensar</button>';
    }
    var box = Modal.open({ title: "Notificação", bodyHtml: body, footHtml: foot });
    var openBtn = box.querySelector("#ntd-open");
    if (openBtn) openBtn.addEventListener("click", function () {
      Notificacoes.markSent(id);
      Toast.show("WhatsApp aberto e notificação marcada como enviada", "success");
      Modal.close();
      render();
    });
    var dismissBtn = box.querySelector("#ntd-dismiss");
    if (dismissBtn) dismissBtn.addEventListener("click", function () {
      Notificacoes.dismiss(id);
      Toast.show("Notificação dispensada", "info");
      Modal.close();
      render();
    });
  }

  // `items` (opcional): lista já calculada por render() — evita chamar
  // getItems() de novo (mesmo filtro/ordenação) quando quem chamou já tinha
  // acabado de calculá-la; se não vier (ex.: clique num checkbox), calcula
  // aqui mesmo.
  function renderBulkBar(items) {
    var bar = document.getElementById("nt-bulkbar");
    var count = Object.keys(selected).length;
    var pendingCount = (items || getItems()).filter(function (n) { return n.status === "pendente"; }).length;
    bar.style.display = pendingCount ? "flex" : "none";
    document.getElementById("nt-select-count").textContent = count + " selecionado(s)";
    var openBtn = document.getElementById("nt-bulk-open");
    var dismissBtn = document.getElementById("nt-bulk-dismiss");
    openBtn.disabled = count === 0;
    dismissBtn.disabled = count === 0;
    var selectAll = document.getElementById("nt-select-all");
    selectAll.checked = pendingCount > 0 && count === pendingCount;
    selectAll.indeterminate = count > 0 && count < pendingCount;
  }


  // ---------------- Painel "Pronto para enviar agora" ----------------
  var START_ALL_TYPES = { lembrete: true, confirmacao: true, avaliacao: true, pagamento_admin: true }; // "ausentes" ficam de fora do "iniciar tudo" (envio em massa pesa e incomoda)
  var TYPE_BTN = [
    ["lembrete", "fa-bell", "Lembretes de véspera"],
    ["confirmacao", "fa-calendar-check", "Confirmações"],
    ["avaliacao", "fa-star", "Pedidos de avaliação"],
    ["inatividade", "fa-user-clock", "Clientes ausentes"],
    ["pagamento_admin", "fa-sack-dollar", "Pagamentos do dia"]
  ];

  function renderReadyPanel(all) {
    var box = document.getElementById("nt-ready-body");
    if (!box) return;
    var sm = Notificacoes.summary(all);
    var startAll = 0;
    Object.keys(sm.readyByType).forEach(function (t) { if (START_ALL_TYPES[t]) startAll += sm.readyByType[t]; });
    var typeBtns = TYPE_BTN.filter(function (t) { return sm.readyByType[t[0]]; }).map(function (t) {
      return '<button type="button" class="btn btn-sm btn-outline" data-start-type="' + t[0] + '"><i class="fa-solid ' + t[1] + '"></i> ' + t[2] + ' (' + sm.readyByType[t[0]] + ')</button>';
    }).join("");
    var notes = "";
    if (sm.stale) {
      notes += '<div class="nt-note"><i class="fa-solid fa-hourglass-end" style="color:#b7791f;"></i> <span><b>' + sm.stale + '</b> notificação(ões) vencida(s): o horário já passou, o cliente já voltou etc. Não vale mais enviar.</span> ' +
        '<button type="button" class="btn btn-sm btn-ghost" data-ready-act="show-stale">Ver vencidas</button>' +
        '<button type="button" class="btn btn-sm btn-ghost" data-ready-act="dismiss-stale">Dispensar vencidas</button></div>';
    }
    if (sm.noPhone) {
      notes += '<div class="nt-note"><i class="fa-solid fa-phone-slash" style="color:#c23b3b;"></i> <span><b>' + sm.noPhone + '</b> sem telefone válido cadastrado (corrija no cadastro do cliente).</span> ' +
        '<button type="button" class="btn btn-sm btn-ghost" data-ready-act="show-nophone">Ver quem é</button></div>';
    }
    var head;
    if (sm.ready) {
      head = '<div><h3 style="margin:0;">Pronto para enviar agora</h3><div class="small text-muted">' + sm.ready + ' mensagem(ns) na fila. O sistema junta, numa só, o que for do mesmo cliente no mesmo dia, e você confirma cada envio com um toque.</div></div>' +
        (startAll ? '<button type="button" class="btn btn-primary" data-ready-act="start-all"><i class="fa-solid fa-paper-plane"></i> Iniciar envio guiado (' + startAll + ')</button>' : '');
    } else {
      head = '<div><h3 style="margin:0;">Nada pendente para enviar agora</h3><div class="small text-muted">Quando houver confirmações, lembretes (gerados a partir das 17h) ou avaliações, elas aparecem aqui.</div></div>';
    }
    box.innerHTML = '<div class="nt-ready-head">' + head + '</div>' +
      (typeBtns ? '<div class="nt-ready-types">' + typeBtns + '</div>' : '') +
      (notes ? '<div class="nt-ready-notes">' + notes + '</div>' : '');
  }

  function pendingNotifs() {
    return DB.all("notifications").filter(function (n) { return n.status === "pendente"; });
  }

  function onPanelClick(e) {
    var typeBtn = e.target.closest("[data-start-type]");
    if (typeBtn) {
      var t = typeBtn.getAttribute("data-start-type");
      startGuided(pendingNotifs().filter(function (n) { return n.type === t; }), "Envio guiado — " + (Notificacoes.TYPE_LABELS[t] || t));
      return;
    }
    var act = e.target.closest("[data-ready-act]");
    if (!act) return;
    var a = act.getAttribute("data-ready-act");
    if (a === "start-all") {
      startGuided(pendingNotifs().filter(function (n) { return START_ALL_TYPES[n.type]; }), "Envio guiado");
    } else if (a === "show-stale" || a === "show-nophone") {
      filters.status = a === "show-stale" ? "vencida" : "sem_telefone";
      Utils.qs("#nt-status").value = filters.status;
      selected = {};
      render();
    } else if (a === "dismiss-stale") {
      var stale = pendingNotifs().filter(function (n) { return Notificacoes.readiness(n).state === "vencida"; });
      if (!stale.length) return;
      Modal.confirm({
        title: "Dispensar notificações vencidas",
        message: "Dispensar " + stale.length + " notificação(ões) vencida(s)? Elas saem da fila e ficam em \"Dispensadas\" (nada é apagado, nenhuma mensagem é enviada). Para não sobrecarregar o servidor, isso é feito aos poucos e pode levar um ou dois minutos.",
        confirmLabel: "Dispensar vencidas",
        danger: true,
        onConfirm: function () { dismissInChunks(stale.map(function (n) { return n.id; })); }
      });
    }
  }

  // Dispensa em lotes pequenos, com pausa entre eles: cada dispensa é uma
  // gravação no banco, e milhares de uma vez só sobrecarregariam o servidor
  // (plano Free) — ver incidente de 26/11/2026.
  var CHUNK = 20, CHUNK_PAUSE_MS = 1200;
  function dismissInChunks(ids) {
    var total = ids.length, done = 0;
    Toast.show("Dispensando " + total + " notificação(ões) vencida(s)…", "info");
    (function next() {
      var part = ids.splice(0, CHUNK);
      if (!part.length) { Toast.show("Pronto: " + done + " notificação(ões) vencida(s) dispensada(s)", "success"); render(); return; }
      DB.batch(function () { part.forEach(function (id) { var n = DB.get("notifications", id); if (n && n.status === "pendente") { Notificacoes.dismiss(id); done++; } }); });
      render();
      setTimeout(next, CHUNK_PAUSE_MS);
    })();
  }

  // ---------------- Envio guiado ----------------
  var guided = null; // { groups, i, sent, skipped, dismissed, opened, title, el }
  var AUTO_NEXT_KEY = "salaoErpNtAutoNext";

  function getAutoNext() { try { return localStorage.getItem(AUTO_NEXT_KEY) !== "0"; } catch (e) { return true; } }
  function setAutoNext(v) { try { localStorage.setItem(AUTO_NEXT_KEY, v ? "1" : "0"); } catch (e) { /* sem armazenamento local: vale só nesta sessão */ } }

  function startGuided(notifs, title) {
    var groups = Notificacoes.buildQueue(notifs);
    if (!groups.length) { Toast.show("Nada pronto para enviar nesta seleção.", "info"); return; }
    closeGuided(true);
    guided = { groups: groups, i: 0, sent: 0, skipped: 0, dismissed: 0, opened: false, title: title || "Envio guiado", el: null, cur: null };
    var overlay = document.createElement("div");
    overlay.className = "nt-guided-overlay";
    overlay.id = "nt-guided-overlay";
    overlay.innerHTML = '<div class="nt-guided-box" role="dialog" aria-modal="true"></div>';
    document.body.appendChild(overlay);
    document.body.classList.add("modal-open-lock");
    guided.el = overlay.firstChild;
    overlay.addEventListener("click", onGuidedClick);
    document.addEventListener("keydown", onGuidedKey, true);
    document.addEventListener("visibilitychange", onGuidedVisible);
    window.addEventListener("focus", onGuidedVisible);
    advanceToReady();
    renderGuided();
  }

  function closeGuided(silent) {
    var ov = document.getElementById("nt-guided-overlay");
    if (ov) ov.remove();
    document.body.classList.remove("modal-open-lock");
    document.removeEventListener("keydown", onGuidedKey, true);
    document.removeEventListener("visibilitychange", onGuidedVisible);
    window.removeEventListener("focus", onGuidedVisible);
    var had = guided;
    guided = null;
    if (!silent && had) render();
  }

  // Relê do banco (outra pessoa/aparelho pode ter enviado no meio) e devolve
  // o grupo vivo: só as notificações que continuam pendentes e prontas.
  function liveGroup(g) {
    var live = g.ids.map(function (id) { return DB.get("notifications", id); })
      .filter(function (n) { return n && Notificacoes.readiness(n).state === "pronta"; });
    if (!live.length) return null;
    var recipient = Notificacoes.recipientFor(live[0]);
    var message = Notificacoes.groupMessage(live);
    return { ids: live.map(function (n) { return n.id; }), notifs: live, type: g.type, recipient: recipient, message: message, link: recipient ? Notificacoes.waLink(recipient.phone, message) : null };
  }

  function advanceToReady() {
    guided.cur = null;
    while (guided.i < guided.groups.length) {
      var cur = liveGroup(guided.groups[guided.i]);
      if (cur && cur.link) { guided.cur = cur; guided.opened = false; return; }
      guided.i++;
    }
  }

  function renderGuided() {
    if (!guided) return;
    var g = guided, total = g.groups.length, cur = g.cur;
    var pct = Math.min(100, Math.round((Math.min(g.i, total) / total) * 100));
    var head = '<div class="nt-guided-head"><div style="min-width:0;"><div class="font-bold">' + Utils.escapeHtml(g.title) + '</div>' +
      '<div class="small text-muted">' + (cur ? "Mensagem " + (g.i + 1) + " de " + total : "Concluído") + ' · ' + g.sent + ' enviada(s)</div>' +
      '<div class="nt-progress"><div style="width:' + pct + '%;"></div></div></div>' +
      '<button type="button" class="btn btn-ghost btn-icon" data-g="stop" title="Parar (o que falta continua na fila)"><i class="fa-solid fa-xmark"></i></button></div>';
    var body, foot;
    if (!cur) {
      body = '<div class="empty-state"><div class="es-icon" style="color:var(--color-success);"><i class="fa-solid fa-circle-check"></i></div>' +
        '<h4>Envio concluído</h4><p class="small text-muted">' + g.sent + ' mensagem(ns) enviada(s)' + (g.skipped ? ', ' + g.skipped + ' pulada(s) (continuam na fila)' : '') + (g.dismissed ? ', ' + g.dismissed + ' dispensada(s)' : '') + '.</p></div>';
      foot = '<button type="button" class="btn btn-primary btn-lg" data-g="stop">Fechar</button>';
    } else {
      var r = cur.recipient;
      body = '<div class="flex items-center gap-8 mb-16">' + Utils.avatarHtml(r ? r.name : "?", r ? r.photoDataUrl : null) +
        '<div style="min-width:0;"><div class="font-bold">' + Utils.escapeHtml(r ? r.name : "") + '</div>' +
        '<div class="small text-muted"><span class="nt-type-badge nt-type-' + cur.type + '">' + (Notificacoes.TYPE_LABELS[cur.type] || cur.type) + '</span> ' + Utils.escapeHtml(r ? r.phone || "" : "") + '</div></div></div>' +
        '<div class="nt-detail-msg" id="nt-g-msg">' + Utils.escapeHtml(cur.message) + '</div>' +
        (cur.notifs.length > 1 ? '<div class="small text-muted mt-8"><i class="fa-solid fa-layer-group"></i> Junta ' + cur.notifs.length + ' atendimentos do mesmo dia numa mensagem só.</div>' : '') +
        '<label class="flex items-center gap-8 small mt-12" style="cursor:pointer;"><input type="checkbox" data-g="autonext"' + (getAutoNext() ? " checked" : "") + '> Abrir o próximo WhatsApp automaticamente quando eu confirmar "Enviei"</label>';
      var last = g.i >= total - 1;
      if (!g.opened) {
        foot = '<button type="button" class="btn btn-primary btn-lg" data-g="open" id="nt-g-primary"><i class="fa-solid fa-paper-plane"></i> Abrir WhatsApp</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-g="copy"><i class="fa-regular fa-copy"></i> Copiar mensagem</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-g="skip">Pular</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-g="dismiss">Dispensar</button>';
      } else {
        foot = '<button type="button" class="btn btn-primary btn-lg" data-g="sent" id="nt-g-primary"><i class="fa-solid fa-check"></i> Enviei' + (last ? ", concluir" : ", próximo") + '</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-g="open"><i class="fa-solid fa-arrow-up-right-from-square"></i> Abrir de novo</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-g="copy"><i class="fa-regular fa-copy"></i> Copiar mensagem</button>' +
          '<button type="button" class="btn btn-sm btn-ghost" data-g="skip">Não enviei, pular</button>';
      }
    }
    g.el.innerHTML = head + '<div class="nt-guided-body">' + body + '</div><div class="nt-guided-foot">' + foot + '</div>';
    var primary = g.el.querySelector("#nt-g-primary");
    if (primary) primary.focus();
  }

  function guidedOpenWhatsApp() {
    var cur = guided && guided.cur;
    if (!cur || !cur.link) return;
    // Mesma janela nomeada: reaproveita 1 aba só em vez de abrir uma por mensagem.
    var win = window.open(cur.link, "guitart_whatsapp");
    if (!win) { Toast.show("O navegador bloqueou a abertura do WhatsApp. Permita pop-ups para este site e toque de novo.", "danger"); return; }
    guided.opened = true;
  }

  function guidedAfterStep(openNext) {
    guided.i++;
    advanceToReady();
    if (openNext && guided.cur && getAutoNext()) guidedOpenWhatsApp(); // ainda dentro do clique da pessoa: sem bloqueio de pop-up
    renderGuided();
  }

  function onGuidedClick(e) {
    var el = e.target.closest("[data-g]");
    if (!el || !guided) return;
    var act = el.getAttribute("data-g");
    if (act === "autonext") { setAutoNext(el.checked); return; }
    if (act === "stop") { closeGuided(); return; }
    var cur = guided.cur;
    if (act === "open") { guidedOpenWhatsApp(); renderGuided(); }
    else if (act === "copy") {
      if (!cur) return;
      var done = function () { Toast.show("Mensagem copiada", "success"); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(cur.message).then(done, function () { Toast.show("Não foi possível copiar", "danger"); });
      else Toast.show("Seu navegador não permite copiar automaticamente", "danger");
    } else if (act === "sent") {
      if (!cur) return;
      Notificacoes.markSentGroup(cur.ids);
      guided.sent++;
      guidedAfterStep(true);
    } else if (act === "skip") {
      guided.skipped++;
      guidedAfterStep(false);
    } else if (act === "dismiss") {
      if (!cur) return;
      cur.ids.forEach(function (id) { Notificacoes.dismiss(id); });
      guided.dismissed++;
      guidedAfterStep(false);
    }
  }

  function onGuidedKey(e) {
    if (!guided) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeGuided(); return; }
    if (e.key === "Enter" && !(e.target && (e.target.tagName === "BUTTON" || e.target.tagName === "INPUT"))) {
      var p = guided.el.querySelector("#nt-g-primary");
      if (p) { e.preventDefault(); p.click(); }
    }
  }

  // Voltou do WhatsApp para o sistema: destaca o botão "Enviei".
  function onGuidedVisible() {
    if (!guided || !guided.opened || document.hidden) return;
    var p = guided.el && guided.el.querySelector('#nt-g-primary[data-g="sent"]');
    if (p) { p.classList.add("nt-pulse"); p.focus(); }
  }

  function kpi(label, value, icon, color, bg) {
    return '<div class="kpi-card"><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }
})();
