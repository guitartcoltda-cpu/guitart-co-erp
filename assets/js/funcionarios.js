(function () {
  "use strict";

  var filt = { role: "", status: "", search: "" };
  var empSortState = { field: null, dir: "asc" }; // clique no rótulo da coluna para ordenar
  var empSortGetters = {
    access: function (e) {
      var acc = linkedUserFor(e.id, e.cpf);
      return (acc && acc.active) ? "Sim" : (acc ? "Desativado" : "Não");
    }
  };

  // Cargos que sempre contaram como "realiza serviços" antes desse campo
  // existir no funcionário — usado só para sugerir o valor padrão do campo
  // "Realiza serviços" ao editar alguém já cadastrado antes desse recurso
  // (ver openEmpModal). Mesma lista usada em agenda.js (LEGACY_SERVICE_ROLES).
  var LEGACY_SERVICE_ROLES = ["Cabeleireiro(a)", "Manicure e Pedicure", "Esteticista", "Maquiador(a)"];

  // Mesma lista de perfis de acesso usada em Configurações → Acessos
  // (assets/js/configuracoes.js) — repetida aqui porque cada tela deste
  // sistema é um arquivo independente (sem módulos/import). "Perfil de
  // acesso" é um conceito diferente de "Cargo" (Cabeleireiro(a), Recepção
  // etc.): decide o rótulo mostrado no topo do sistema e é só informativo,
  // quem manda mesmo em quais telas a pessoa abre é o checklist de telas.
  var ACCESS_ROLE_OPTIONS = ["Administrador", "Gerente", "Financeiro", "Recepcionista", "Profissional", "Desenvolvedor"];

  document.addEventListener("DOMContentLoaded", function () { DB.ready.then(function () { setTimeout(init, 0); }); });

  // Telas do sistema (para o checklist de "quais telas essa pessoa pode
  // abrir") — vem do mesmo NAV usado no menu lateral (assets/js/layout.js),
  // então fica sincronizado sozinho conforme telas são criadas/removidas.
  function permPageItems() {
    return (window.AppLayout ? window.AppLayout.NAV : []).filter(function (item) { return !item.section; });
  }

  // Grupos de Acesso (Configurações → Grupos de Acesso, guardado em
  // settings.accessGroups) — lidos aqui também porque este modal permite
  // vincular o acesso do funcionário a um grupo, igual à aba Permissões de
  // Configurações (mesma duplicação de código das outras funções deste
  // arquivo, já que cada tela é independente, sem módulos/import).
  function getAccessGroups() {
    return (DB.getSettings() || {}).accessGroups || [];
  }
  function hasConfigAccess(allowedPages) {
    return !allowedPages || !Array.isArray(allowedPages) || allowedPages.indexOf("configuracoes.html") !== -1;
  }
  function effectiveAllowedPages(u, groups) {
    if (!u.groupId) return u.allowedPages;
    var g = groups.find(function (x) { return x.id === u.groupId; });
    return g ? g.allowedPages : u.allowedPages;
  }
  // Mesma rede de segurança de Configurações → Permissões: nunca deixa
  // salvar um estado que tiraria de todo mundo ativo o acesso à tela de
  // Configurações (a única que desfaz esse tipo de erro).
  function wouldLeaveNoConfigAccess(userId, futureAllowedPages) {
    if (hasConfigAccess(futureAllowedPages)) return false;
    var groups = getAccessGroups();
    return !DB.all("users").some(function (other) {
      if (other.id === userId || !other.active) return false;
      return hasConfigAccess(effectiveAllowedPages(other, groups));
    });
  }

  // Separa "Nome Completo" em primeiro nome + sobrenome, pro cadastro de
  // Acesso (que guarda os dois campos separados, ver Configurações →
  // Acessos). Sem sobrenome digitado, usa o próprio nome como sobrenome
  // também, só para nunca deixar o campo vazio (exigido lá).
  function splitName(fullName) {
    var parts = fullName.trim().split(/\s+/);
    return { first: parts[0], last: parts.length > 1 ? parts.slice(1).join(" ") : parts[0] };
  }

  // Acesso (tabela "users") já vinculado a este funcionário — por
  // employeeId (vínculo formal, criado a partir daqui) ou, se ainda não
  // tiver esse vínculo, por CPF igual (adota automaticamente um acesso
  // criado antes desse recurso existir, direto em Configurações → Acessos).
  function linkedUserFor(employeeId, cpf) {
    if (!employeeId) return null;
    var byId = DB.findOne("users", function (u) { return u.employeeId === employeeId; });
    if (byId) return byId;
    if (!cpf) return null;
    return DB.findOne("users", function (u) { return !u.employeeId && u.cpf === cpf; });
  }

  function init() {
    var roleSel = Utils.qs("#e-role");
    DB.getRoles().forEach(function (r) { var o = document.createElement("option"); o.value = r.name; o.textContent = r.name; roleSel.appendChild(o); });
    roleSel.addEventListener("change", function (e) { filt.role = e.target.value; render(); });
    Utils.qs("#e-status").addEventListener("change", function (e) { filt.status = e.target.value; render(); });
    Utils.qs("#e-search").addEventListener("input", Utils.debounce(function (e) { filt.search = e.target.value.toLowerCase(); render(); }, 200));
    Utils.qs("#btn-new-emp").addEventListener("click", function () { openEmpModal(null); });
    render();
    // Atualização ao vivo (ver LiveRefresh em layout.js).
    if (window.LiveRefresh) window.LiveRefresh.register(render, { hot: ["employees"], cold: ["users"] });
  }

  function getEmployees() {
    return DB.all("employees").filter(function (e) {
      if (filt.role && e.role !== filt.role) return false;
      if (filt.status && e.status !== filt.status) return false;
      if (filt.search) {
        var hay = (e.name + " " + e.email + " " + e.phone).toLowerCase();
        if (hay.indexOf(filt.search) === -1) return false;
      }
      return true;
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  function render() {
    var employees = getEmployees();
    var all = DB.all("employees");
    var ativos = all.filter(function (e) { return e.status === "ativo"; });
    var folhaFixa = ativos.reduce(function (s, e) { return s + (e.baseSalary || 0); }, 0);
    var comComissao = ativos.filter(function (e) { return e.commissionRate > 0; });
    var comissaoMedia = comComissao.length ? comComissao.reduce(function (s, e) { return s + e.commissionRate; }, 0) / comComissao.length : 0;
    var curMonthNum = Utils.parseDate(Utils.todayISO()).getMonth() + 1;
    var aniversariantes = all.filter(function (e) { return e.birthday && parseInt(e.birthday.split("-")[1], 10) === curMonthNum; }).length;

    document.getElementById("emp-summary").innerHTML = [
      kpi("Funcionários Ativos", String(ativos.length), "fa-users", "#0eb8d9", "#dbf7fc"),
      kpi("Folha Fixa Mensal", Utils.fmtMoney(folhaFixa), "fa-money-check-dollar", "#6d5efc", "#ece9ff"),
      kpi("Comissão Média", comissaoMedia.toFixed(1) + "%", "fa-percent", "#1baf7a", "#e2f5ec"),
      kpi("Total Cadastrado", String(all.length), "fa-id-badge", "#4a3aa7", "#ece8f8"),
      kpi("Aniversariantes do Mês", String(aniversariantes), "fa-cake-candles", "#e87ba4", "#fbe9f0", "kpi-bday")
    ].join("");
    var bdayCard = document.getElementById("kpi-bday");
    if (bdayCard && window.Aniversarios) {
      bdayCard.classList.add("kpi-card-clickable");
      bdayCard.title = "Ver calendário de aniversariantes";
      bdayCard.addEventListener("click", function () { Aniversarios.openModal(); });
    }

    var tbl = document.getElementById("tbl-emp");
    if (!employees.length) {
      Utils.emptyTable(tbl, "fa-id-badge", "Nenhum funcionário encontrado");
      return;
    }
    employees = Utils.sortBy(employees, empSortState, empSortGetters);
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Funcionário", "name", empSortState) +
      Utils.thSort("Cargo", "role", empSortState) +
      '<th>Contato</th>' +
      Utils.thSort("Admissão", "hireDate", empSortState) +
      Utils.thSort("Salário Base", "baseSalary", empSortState, { className: "text-right" }) +
      Utils.thSort("Comissão", "commissionRate", empSortState, { className: "text-right" }) +
      Utils.thSort("Status", "status", empSortState) +
      Utils.thSort("Acesso", "access", empSortState) +
      '<th></th></tr></thead><tbody>' +
      employees.map(function (e) {
        var acc = linkedUserFor(e.id, e.cpf);
        var accHtml = (acc && acc.active) ? '<span class="badge badge-success">Sim</span>' : (acc ? '<span class="badge badge-gray">Desativado</span>' : '<span class="badge badge-gray">Não</span>');
        return '<tr>' +
          '<td><div class="flex items-center gap-8">' + Utils.avatarHtml(e.name, e.photoDataUrl) + '<span class="font-bold">' + Utils.escapeHtml(e.name) + '</span></div></td>' +
          '<td>' + Utils.escapeHtml(e.role) + '</td>' +
          '<td class="small">' + Utils.escapeHtml(e.phone) + '<br><span class="text-muted">' + Utils.escapeHtml(e.email) + '</span></td>' +
          '<td class="text-num">' + Utils.fmtDate(e.hireDate) + '</td>' +
          '<td class="text-right text-num">' + (e.baseSalary ? Utils.fmtMoney(e.baseSalary) : '<span class="text-muted">-</span>') + '</td>' +
          '<td class="text-right text-num">' + (e.commissionRate ? e.commissionRate + "%" : '<span class="text-muted">-</span>') + '</td>' +
          '<td>' + (e.status === "ativo" ? '<span class="badge badge-success">Ativo</span>' : '<span class="badge badge-gray">Inativo</span>') + '</td>' +
          '<td>' + accHtml + '</td>' +
          '<td><div class="flex gap-6">' +
            '<button class="btn btn-icon btn-ghost" data-edit="' + e.id + '" title="Editar"><i class="fa-solid fa-pen"></i></button>' +
            '<button class="btn btn-icon btn-ghost" data-del="' + e.id + '" title="Excluir"><i class="fa-solid fa-trash"></i></button>' +
          '</div></td></tr>';
      }).join("") + '</tbody>';

    Utils.wireSortHeaders(tbl, empSortState, render);
    Utils.qsa("[data-edit]", tbl).forEach(function (b) { b.addEventListener("click", function () { openEmpModal(b.getAttribute("data-edit")); }); });
    Utils.qsa("[data-del]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del");
        Modal.confirm({
          title: "Excluir funcionário", message: "Tem certeza que deseja excluir este funcionário? O histórico financeiro associado será mantido.", danger: true,
          onConfirm: function () {
            var emp = DB.get("employees", id);
            DB.remove("employees", id);
            if (emp) DB.log("Funcionário", "Excluiu o funcionário " + emp.name);
            Toast.show("Funcionário excluído", "success"); render();
          }
        });
      });
    });
  }

  function kpi(label, value, icon, color, bg, id) {
    return '<div class="kpi-card"' + (id ? ' id="' + id + '"' : '') + '><div class="kpi-icon" style="background:' + bg + ';color:' + color + ';"><i class="fa-solid ' + icon + '"></i></div>' +
      '<div class="kpi-label">' + label + '</div><div class="kpi-value">' + value + '</div></div>';
  }

  // ---------------- Jornada de trabalho (controle de ponto) ----------------
  // 08/10/2026 — horário fixo por dia da semana (employee.workSchedule, ver
  // assets/js/ponto-calc.js): dias de trabalho, entrada/saída de cada dia
  // e duração do intervalo (almoço flexível — só a duração conta). Os
  // horários usam a máscara HH:MM (Utils.wireTimeMask): digitar números já
  // vira hora e qualquer hora/minuto válido é aceito.
  var SCHED_DEFAULT_DAYS = { 1: false, 2: true, 3: true, 4: true, 5: true, 6: true, 0: false }; // seg..dom: salão fecha dom e seg
  var SCHED_DEFAULT_START = "09:00", SCHED_DEFAULT_END = "18:00";

  function scheduleBlockHtml(e) {
    var hasSched = !!(e && window.PontoCalc && PontoCalc.hasSchedule(e));
    var ws = hasSched ? e.workSchedule : null;
    var fixedMode = hasSched || !e; // cadastro novo já começa pelo horário fixo; legado sem horário continua como estava
    var lunchMin = ws && Number(ws.lunchMin) >= 0 ? Number(ws.lunchMin) : 60;
    var legacyMin = Math.round(((e && e.dailyWorkHours) ? Number(e.dailyWorkHours) : 8) * 60);
    var rows = PontoCalc.WEEK_ORDER.map(function (wd) {
      var d = ws ? ws.days[String(wd)] : null;
      var checked = ws ? !!d : SCHED_DEFAULT_DAYS[wd];
      var start = d ? d.start : SCHED_DEFAULT_START, end = d ? d.end : SCHED_DEFAULT_END;
      return '<div class="em-sched-row" data-wd="' + wd + '">' +
        '<label class="em-sched-day"><input type="checkbox" class="em-sched-on"' + (checked ? " checked" : "") + '> <span>' + PontoCalc.WEEKDAY_NAMES[wd] + '</span></label>' +
        '<input type="text" class="em-sched-start" value="' + start + '" aria-label="Entrada ' + PontoCalc.WEEKDAY_NAMES[wd] + '">' +
        '<span class="em-sched-sep">às</span>' +
        '<input type="text" class="em-sched-end" value="' + end + '" aria-label="Saída ' + PontoCalc.WEEKDAY_NAMES[wd] + '">' +
        '<span class="em-sched-off small text-muted">Folga — salão fechado</span>' +
      '</div>';
    }).join("");
    return '<div class="form-field full">' +
      '<label>Jornada de trabalho (controle de ponto)</label>' +
      '<select id="em-sched-mode"><option value="fixed"' + (fixedMode ? " selected" : "") + '>Horário fixo por dia da semana</option>' +
        '<option value="simple"' + (!fixedMode ? " selected" : "") + '>Só carga horária diária (sem horário fixo)</option></select>' +
      '<div id="em-sched-simple" style="margin-top:8px;display:' + (fixedMode ? "none" : "") + ';">' +
        '<div style="display:flex;align-items:center;gap:8px;"><input type="text" id="em-workhours-hm" value="' + PontoCalc.fmtClock(legacyMin) + '" style="max-width:110px;"> <span class="small text-muted">horas por dia (HH:MM)</span></div>' +
        '<div class="hint">Usada para calcular horas extras/faltantes e o saldo no espelho de ponto. Sem horário fixo, só aparecem os dias que têm algum registro.</div>' +
      '</div>' +
      '<div id="em-sched-fixed" style="margin-top:8px;display:' + (fixedMode ? "" : "none") + ';">' +
        '<div class="em-sched-grid">' + rows + '</div>' +
        '<div style="margin-top:8px;"><button type="button" class="btn btn-sm btn-outline" id="em-sched-copy"><i class="fa-solid fa-copy"></i> Copiar o 1º dia marcado para os demais dias marcados</button></div>' +
        '<div class="em-sched-lunch">' +
          '<div><label class="small">Duração do intervalo</label><input type="text" id="em-sched-lunchdur" value="' + PontoCalc.fmtClock(lunchMin) + '"></div>' +
          '<div><label class="small">Janela sugerida: de</label><input type="text" id="em-sched-lunchfrom" value="' + (ws && ws.lunchFrom ? ws.lunchFrom : "12:00") + '"></div>' +
          '<div><label class="small">até</label><input type="text" id="em-sched-lunchto" value="' + (ws && ws.lunchTo ? ws.lunchTo : "13:00") + '"></div>' +
        '</div>' +
        '<div class="hint">O almoço é flexível: pode ser tirado a qualquer hora, só a <b>duração</b> conta (tirar mais que o previsto desconta, menos soma). A janela é só uma referência. Entrada e saída fora do horário previsto entram no banco de horas, minuto a minuto. Dia desmarcado é folga semanal (salão fechado, sem desconto).</div>' +
        '<div id="em-sched-summary" class="small" style="margin-top:8px;font-weight:600;"></div>' +
      '</div>' +
      (e ? '<div class="em-sched-from" style="margin-top:10px;">' +
        '<label class="small">Se a jornada for alterada, a nova vale a partir de</label>' +
        '<input type="date" id="em-sched-from" value="' + Utils.todayISO() + '" style="max-width:180px;">' +
        (window.PontoCalc && PontoCalc.currentScheduleFrom && PontoCalc.currentScheduleFrom(e) ? '<div class="hint">Jornada atual em vigor desde ' + Utils.fmtDate(PontoCalc.currentScheduleFrom(e)) + '.</div>' : '') +
        '<div class="hint">Os dias anteriores continuam calculados com a jornada antiga (banco de horas e folhas já fechadas não mudam).</div>' +
      '</div>' : '') +
    '</div>';
  }

  // HISTÓRICO DE JORNADA (14/12/2026): ao mudar a jornada de quem já existe,
  // a anterior fica guardada como "valeu até a véspera da nova" (ver
  // PontoCalc.scheduleSourceFor). Devolve { changed, history, from } ou { error }.
  function scheduleChangeFor(e, sched, fromIso) {
    if (!e) return { changed: false };
    var oldKey = JSON.stringify({ s: e.workSchedule || null, h: e.workSchedule ? null : Number(e.dailyWorkHours) || null });
    var newKey = JSON.stringify({ s: sched.schedule || null, h: sched.schedule ? null : Number(sched.dailyWorkHours) || null });
    if (oldKey === newKey) return { changed: false };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromIso || "")) return { error: "Informe a partir de quando vale a nova jornada" };
    var sheetsAll = [];
    try { sheetsAll = DB.all("timeSheets") || []; } catch (ex) { sheetsAll = []; }
    if (sheetsAll.length) {
      var fromMonth = fromIso.slice(0, 7);
      var locked = sheetsAll.filter(function (sh) { return sh.employeeId === e.id && sh.status !== "cancelada" && sh.monthKey >= fromMonth; });
      if (locked.length) return { error: "A folha de ponto de " + (locked[0].monthLabel || locked[0].monthKey) + " já foi fechada/enviada. Escolha uma data depois desse mês ou reabra a folha antes de mudar a jornada." };
    }
    var d = new Date(fromIso + "T00:00:00"); d.setDate(d.getDate() - 1);
    var until = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    var hist = (Array.isArray(e.workScheduleHistory) ? e.workScheduleHistory : []).slice().sort(function (a, b) { return String(a.until).localeCompare(String(b.until)); });
    var lastUntil = hist.length ? hist[hist.length - 1].until : null;
    // versões que iam além da nova data terminam na véspera dela (a primeira delas cobre os dias antigos)
    var out = [], seen = {};
    hist.forEach(function (h) {
      var u = h.until > until ? until : h.until;
      if (seen[u]) return;
      seen[u] = true;
      out.push(Object.assign({}, h, { until: u }));
    });
    if (!lastUntil || lastUntil < until) {
      out.push({ until: until, workSchedule: e.workSchedule || null, dailyWorkHours: e.dailyWorkHours != null ? e.dailyWorkHours : null, savedAt: new Date().toISOString() });
    }
    return { changed: true, history: out, from: fromIso };
  }

  // Lê o bloco de jornada do formulário. Devolve { ok:true, schedule, dailyWorkHours }
  // ou { ok:false, error }.
  function readScheduleBlock(box) {
    var mode = box.querySelector("#em-sched-mode").value;
    if (mode === "simple") {
      var m = Utils.timeToMin(box.querySelector("#em-workhours-hm").value);
      if (!m || m < 60) return { ok: false, error: "Informe a carga horária diária no formato HH:MM (ex.: 08:00)" };
      return { ok: true, schedule: null, dailyWorkHours: Math.round(m / 60 * 100) / 100 };
    }
    var days = {}, anyDay = false, firstExpected = null;
    var lunchMin = Utils.timeToMin(box.querySelector("#em-sched-lunchdur").value);
    if (lunchMin == null) return { ok: false, error: "Informe a duração do intervalo no formato HH:MM (ex.: 01:00)" };
    var lunchFrom = box.querySelector("#em-sched-lunchfrom").value, lunchTo = box.querySelector("#em-sched-lunchto").value;
    var lf = Utils.timeToMin(lunchFrom), lt = Utils.timeToMin(lunchTo);
    if ((lunchFrom && lf == null) || (lunchTo && lt == null)) return { ok: false, error: "A janela sugerida do almoço precisa estar no formato HH:MM" };
    var error = null;
    PontoCalc.WEEK_ORDER.forEach(function (wd) {
      var row = box.querySelector('.em-sched-row[data-wd="' + wd + '"]');
      if (!row.querySelector(".em-sched-on").checked) { days[String(wd)] = null; return; }
      var st = Utils.timeToMin(row.querySelector(".em-sched-start").value), en = Utils.timeToMin(row.querySelector(".em-sched-end").value);
      if (st == null || en == null) { error = error || ("Preencha entrada e saída de " + PontoCalc.WEEKDAY_NAMES[wd] + " no formato HH:MM"); return; }
      if (en <= st) { error = error || ("Em " + PontoCalc.WEEKDAY_NAMES[wd] + " a saída precisa ser depois da entrada"); return; }
      if (lunchMin >= en - st) { error = error || ("Em " + PontoCalc.WEEKDAY_NAMES[wd] + " o intervalo é maior que a jornada"); return; }
      days[String(wd)] = { start: PontoCalc.fmtClock(st), end: PontoCalc.fmtClock(en) };
      anyDay = true;
      if (firstExpected == null) firstExpected = en - st - lunchMin;
    });
    if (error) return { ok: false, error: error };
    if (!anyDay) return { ok: false, error: "Marque pelo menos um dia de trabalho na jornada" };
    return {
      ok: true,
      schedule: { days: days, lunchMin: lunchMin, lunchFrom: lf != null ? PontoCalc.fmtClock(lf) : null, lunchTo: lt != null ? PontoCalc.fmtClock(lt) : null },
      dailyWorkHours: Math.round(firstExpected / 60 * 100) / 100
    };
  }

  function wireScheduleBlock(box) {
    var modeSel = box.querySelector("#em-sched-mode");
    var fixedBox = box.querySelector("#em-sched-fixed"), simpleBox = box.querySelector("#em-sched-simple");
    var summary = box.querySelector("#em-sched-summary");
    Utils.qsa(".em-sched-start, .em-sched-end, #em-sched-lunchdur, #em-sched-lunchfrom, #em-sched-lunchto, #em-workhours-hm", box).forEach(function (inp) { Utils.wireTimeMask(inp); });

    function refresh() {
      var fixed = modeSel.value === "fixed";
      fixedBox.style.display = fixed ? "" : "none";
      simpleBox.style.display = fixed ? "none" : "";
      Utils.qsa(".em-sched-row", box).forEach(function (row) {
        var on = row.querySelector(".em-sched-on").checked;
        row.classList.toggle("is-off", !on);
        row.querySelector(".em-sched-start").disabled = !on;
        row.querySelector(".em-sched-end").disabled = !on;
      });
      if (fixed && summary) {
        var r = readScheduleBlock(box);
        summary.className = "small " + (r.ok ? "text-success" : "text-danger");
        summary.textContent = r.ok ? ("Jornada prevista: " + PontoCalc.scheduleSummary({ workSchedule: r.schedule })) : r.error;
      }
    }
    modeSel.addEventListener("change", refresh);
    fixedBox.addEventListener("input", refresh);
    fixedBox.addEventListener("change", refresh);
    fixedBox.addEventListener("focusout", refresh);
    box.querySelector("#em-sched-copy").addEventListener("click", function () {
      var rows = Utils.qsa(".em-sched-row", box).filter(function (r) { return r.querySelector(".em-sched-on").checked; });
      if (rows.length < 2) { Toast.show("Marque pelo menos 2 dias para copiar o horário", "info"); return; }
      var st = rows[0].querySelector(".em-sched-start").value, en = rows[0].querySelector(".em-sched-end").value;
      rows.slice(1).forEach(function (r) { r.querySelector(".em-sched-start").value = st; r.querySelector(".em-sched-end").value = en; });
      refresh();
    });
    refresh();
  }

  function openEmpModal(id) {
    var e = id ? DB.get("employees", id) : null;
    var roles = DB.getRoles();
    var photoDataUrl = e ? (e.photoDataUrl || null) : null;
    // "Realiza serviços": controla se a pessoa aparece com uma coluna
    // própria na Visão do Dia da Agenda (ver activeEmployees em agenda.js).
    // Funcionário já existente sem esse campo salvo (cadastros de antes
    // desse recurso existir): mantém o comportamento de sempre — aparecia
    // na Agenda quando o cargo já era um dos que atendiam cliente.
    // Cadastro novo: começa em "Não" (o cargo por si só não decide mais isso).
    var performsServices = e ? (e.performsServices !== undefined ? !!e.performsServices : LEGACY_SERVICE_ROLES.indexOf(e.role) !== -1) : false;
    // Controla se essa pessoa aparece na lista de quem bate ponto (tela
    // Ponto) — quem não estiver marcado aqui simplesmente não vê o próprio
    // nome na lista de bater ponto. Todo cadastro (novo ou já existente)
    // começa em "Não"; é uma opção que precisa ser ligada manualmente.
    var requiresTimeClock = e ? !!e.requiresTimeClock : false;
    // Acesso ao sistema (login) vinculado a este funcionário, se já existir
    // — ver linkedUserFor() acima. photoDataUrl/performsServices/etc. são
    // campos do próprio funcionário; os campos abaixo (em-acc-*) são do
    // registro de Acesso (tabela "users"), sincronizado ao salvar.
    var linkedUser = e ? linkedUserFor(e.id, e.cpf) : null;
    var hasAccess = !!(linkedUser && linkedUser.active);
    var groups = getAccessGroups();
    var linkedGroup = (linkedUser && linkedUser.groupId) ? groups.find(function (g) { return g.id === linkedUser.groupId; }) : null;
    var accFullAccess = linkedGroup ? (!linkedGroup.allowedPages || !Array.isArray(linkedGroup.allowedPages)) : (!linkedUser || !linkedUser.allowedPages || !Array.isArray(linkedUser.allowedPages));
    var body =
      '<div class="flex items-center gap-16 mb-16">' +
        '<div id="em-photo-preview">' + Utils.avatarHtml(e ? e.name : "Novo", photoDataUrl, "avatar-lg") + '</div>' +
        '<div>' +
          '<label class="btn btn-sm btn-outline" style="cursor:pointer;">Escolher Foto<input type="file" id="em-photo-input" accept="image/*" style="display:none;"></label>' +
          ' <button type="button" class="btn btn-sm btn-ghost" id="em-photo-remove"' + (photoDataUrl ? "" : ' style="display:none;"') + '>Remover</button>' +
          '<div class="small text-muted mt-8">Aparece no ícone da Agenda. Opcional.</div>' +
        '</div>' +
      '</div>' +
      '<div class="form-grid">' +
      '<div class="form-field full"><label>Nome Completo</label><input type="text" id="em-name" value="' + (e ? Utils.escapeHtml(e.name) : "") + '"></div>' +
      '<div class="form-field"><label>Cargo</label><select id="em-role">' + roles.map(function (r) { return '<option value="' + Utils.escapeHtml(r.name) + '"' + (e && e.role === r.name ? " selected" : "") + '>' + Utils.escapeHtml(r.name) + '</option>'; }).join("") + '</select></div>' +
      '<div class="form-field"><label>Status</label><select id="em-status"><option value="ativo"' + (e && e.status === "ativo" ? " selected" : "") + '>Ativo</option><option value="inativo"' + (e && e.status === "inativo" ? " selected" : "") + '>Inativo</option></select></div>' +
      '<div class="form-field"><label>Este profissional realiza serviços?</label><select id="em-performs"><option value="1"' + (performsServices ? " selected" : "") + '>Sim</option><option value="0"' + (!performsServices ? " selected" : "") + '>Não</option></select>' +
        '<div class="hint">Só quem tem essa opção em "Sim" ganha uma coluna própria na Visão do Dia da Agenda. Útil para marcar um assistente que também atende sozinho.</div></div>' +
      '<div class="form-field"><label>Bate ponto pelo sistema?</label><select id="em-timeclock"><option value="1"' + (requiresTimeClock ? " selected" : "") + '>Sim</option><option value="0"' + (!requiresTimeClock ? " selected" : "") + '>Não</option></select>' +
        '<div class="hint">Só quem tem essa opção em "Sim" aparece na lista de nomes da tela Ponto.</div></div>' +
      scheduleBlockHtml(e) +
      '<div class="form-field"><label>Telefone (com DDD)</label><input type="tel" id="em-phone" placeholder="(11) 98765-4321" value="' + (e ? Utils.escapeHtml(e.phone) : "") + '"></div>' +
      '<div class="form-field"><label>E-mail</label><input type="email" id="em-email" value="' + (e ? Utils.escapeHtml(e.email) : "") + '"></div>' +
      '<div class="form-field"><label>CPF</label><input type="text" id="em-cpf" placeholder="000.000.000-00" value="' + (e && e.cpf ? Utils.fmtCPF(e.cpf) : "") + '"></div>' +
      '<div class="form-field"><label>Data de Admissão</label><input type="date" id="em-hire" value="' + (e ? e.hireDate : Utils.todayISO()) + '"></div>' +
      '<div class="form-field"><label>Aniversário</label><input type="date" id="em-birthday" value="' + (e && e.birthday ? e.birthday : "") + '"></div>' +
      '<div class="form-field"><label>Salário Base (R$)</label><input type="text" id="em-salary"></div>' +
      '<div class="form-field"><label>Comissão (%)</label><input type="number" step="0.1" id="em-comm" value="' + (e ? e.commissionRate : 0) + '"></div>' +
      // 16/12/2026: parte do profissional nas taxas de maquininha dos atendimentos dele
      '<div class="form-field"><label>Paga das taxas de maquininha (%)</label><input type="number" step="1" min="0" max="100" id="em-feeshare" value="' + (e && e.machineFeeShare ? e.machineFeeShare.percent : "") + '" placeholder="0 = salão paga tudo"></div>' +
      '<div class="form-field"><label>Paga dos insumos/produtos (%)</label><input type="number" step="1" min="0" max="100" id="em-consumo-share" value="' + (e && e.consumoSharePercent ? e.consumoSharePercent : "") + '" placeholder="padrão 50"></div>' +
      '<div class="form-field"><label>Desconto de taxas a partir de</label><input type="date" id="em-feeshare-from" value="' + (e && e.machineFeeShare && e.machineFeeShare.from ? e.machineFeeShare.from : Utils.todayISO()) + '"></div>' +
      // 28/12/2026: profissional que ALUGA a sala (ver Utils.isRenter)
      '<div class="form-field"><label>Aluga sala do salão?</label><select id="em-renter"><option value="0"' + (e && e.renter ? "" : " selected") + '>Não</option><option value="1"' + (e && e.renter ? " selected" : "") + '>Sim, paga aluguel mensal</option></select>' +
        '<div class="hint">Em "Sim", os atendimentos dele ficam só na agenda: não entram na receita do salão nem geram comissão.</div></div>' +
      '<div class="form-field"><label>Aluguel mensal da sala (R$)</label><input type="text" id="em-renter-rent"></div>' +
      '</div>' +
      '<div class="small text-muted mt-8">O CPF é usado, entre outras coisas, para restringir automaticamente o Extrato do Profissional — a pessoa que fizer login com esse CPF só enxerga a própria comissão lá.</div>' +
      '<div class="divider"></div>' +
      '<h4 style="margin:0 0 4px;">Acesso ao Sistema</h4>' +
      '<div class="form-field"><label>Este funcionário tem acesso ao sistema (login)?</label>' +
        '<select id="em-has-access"><option value="1"' + (hasAccess ? " selected" : "") + '>Sim</option><option value="0"' + (!hasAccess ? " selected" : "") + '>Não</option></select>' +
        '<div class="hint">O login é feito com o CPF informado acima' + (linkedUser && !hasAccess ? " — este funcionário já teve um acesso, que está desativado; ligar aqui reativa o mesmo acesso, sem perder o histórico dele" : "") + '.</div></div>' +
      '<div id="em-access-fields" style="display:' + (hasAccess ? "" : "none") + ';">' +
        '<div class="form-grid">' +
        '<div class="form-field"><label>Perfil de acesso</label><select id="em-acc-role">' + ACCESS_ROLE_OPTIONS.map(function (r) { return '<option value="' + r + '"' + (linkedUser && linkedUser.role === r ? " selected" : "") + '>' + r + '</option>'; }).join("") + '</select></div>' +
        '<div class="form-field"><label>Senha' + (linkedUser ? " (deixe em branco para manter)" : "") + '</label><input type="password" id="em-acc-pass" inputmode="numeric" placeholder="mín. 6 dígitos, só números" autocomplete="new-password"></div>' +
        '</div>' +
        '<div class="form-field mb-8"><label>Grupo de acesso</label><select id="em-acc-group"><option value="">Personalizado (sem grupo)</option>' +
          groups.map(function (g) { return '<option value="' + g.id + '"' + (linkedGroup && linkedGroup.id === g.id ? " selected" : "") + '>' + Utils.escapeHtml(g.name) + '</option>'; }).join("") +
        '</select><div class="hint" id="em-acc-group-hint"></div></div>' +
        '<label class="flex items-center gap-8 mb-8 mt-8"><input type="checkbox" id="em-acc-full"' + (accFullAccess ? " checked" : "") + '> <span><strong>Acesso total</strong> — pode abrir todas as telas do sistema, inclusive as que forem criadas mais adiante</span></label>' +
        '<label class="flex items-center gap-8 mb-8"><input type="checkbox" id="em-acc-approve"' + ((linkedGroup ? linkedGroup.canApprove : (linkedUser && linkedUser.canApprove)) ? " checked" : "") + '> <span><strong>Pode aprovar solicitações</strong> — aparece com os botões de aprovar/recusar na aba Aprovações de Configurações</span></label>' +
        '<div id="em-acc-checklist" class="form-grid"></div>' +
      '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="em-save">Salvar Funcionário</button>';
    var box = Modal.open({ title: e ? "Editar Funcionário" : "Novo Funcionário", wide: true, bodyHtml: body, footHtml: foot });
    Utils.wirePhoneMask(box.querySelector("#em-phone"));
    Utils.wireMoneyMask(box.querySelector("#em-salary"), e ? e.baseSalary : 0);
    Utils.wireMoneyMask(box.querySelector("#em-renter-rent"), e && e.renterMonthlyRent ? e.renterMonthlyRent : 0);
    wireScheduleBlock(box);
    box.querySelector("#em-acc-pass").addEventListener("input", function (ev) {
      ev.target.value = Utils.onlyDigits(ev.target.value).slice(0, 20);
    });

    // Checklist de telas liberadas para o acesso deste funcionário — mesmo
    // padrão de Configurações → Permissões (ver renderPermsForUser em
    // configuracoes.js): "Acesso total" marcado desabilita e marca tudo;
    // desmarcado, o administrador escolhe manualmente. Quando o acesso está
    // vinculado a um Grupo de Acesso, os três controles (Acesso total, Pode
    // aprovar, checklist) ficam travados mostrando o que vem do grupo —
    // trocar para "Personalizado" no seletor acima libera a edição manual.
    var accChecklist = box.querySelector("#em-acc-checklist");
    var accFullCb = box.querySelector("#em-acc-full");
    var accApproveCb = box.querySelector("#em-acc-approve");
    var accGroupSelect = box.querySelector("#em-acc-group");
    var accGroupHint = box.querySelector("#em-acc-group-hint");
    var items = permPageItems();

    function applyAccessState(fullAccess, allowedPages, canApproveVal, fromGroup) {
      accFullCb.checked = fullAccess;
      accFullCb.disabled = fromGroup;
      accApproveCb.checked = !!canApproveVal;
      accApproveCb.disabled = fromGroup;
      accChecklist.innerHTML = items.map(function (it) {
        var checked = fullAccess || (allowedPages && allowedPages.indexOf(it.href) !== -1);
        return '<label class="flex items-center gap-8">' +
          '<input type="checkbox" class="em-acc-item-cb" value="' + it.href + '"' + (checked ? " checked" : "") + (fromGroup || fullAccess ? " disabled" : "") + '>' +
          '<span><i class="fa-solid ' + it.icon + '"></i> ' + Utils.escapeHtml(it.label) + '</span>' +
          '</label>';
      }).join("");
      accGroupHint.textContent = fromGroup ? 'Permissões definidas pelo grupo selecionado — para personalizar só este acesso, mude para "Personalizado (sem grupo)" acima.' : "";
    }
    applyAccessState(accFullAccess, (linkedGroup ? linkedGroup.allowedPages : (linkedUser ? linkedUser.allowedPages : null)), (linkedGroup ? linkedGroup.canApprove : (linkedUser && linkedUser.canApprove)), !!linkedGroup);

    accGroupSelect.addEventListener("change", function () {
      var gsel = accGroupSelect.value ? groups.find(function (g) { return g.id === accGroupSelect.value; }) : null;
      if (gsel) {
        applyAccessState(!gsel.allowedPages || !Array.isArray(gsel.allowedPages), gsel.allowedPages, gsel.canApprove, true);
      } else {
        var currentFull = accFullCb.checked;
        var currentAllowed = Utils.qsa(".em-acc-item-cb", accChecklist).filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
        var currentApprove = accApproveCb.checked;
        applyAccessState(currentFull, currentAllowed, currentApprove, false);
      }
    });
    accFullCb.addEventListener("change", function (ev) {
      if (accFullCb.disabled) return;
      Utils.qsa(".em-acc-item-cb", accChecklist).forEach(function (cb) { cb.disabled = ev.target.checked; cb.checked = ev.target.checked; });
    });
    box.querySelector("#em-has-access").addEventListener("change", function (ev) {
      box.querySelector("#em-access-fields").style.display = ev.target.value === "1" ? "" : "none";
    });

    box.querySelector("#em-photo-input").addEventListener("change", function (ev) {
      var file = ev.target.files && ev.target.files[0];
      if (!file) return;
      Utils.fileToAvatarDataUrl(file, 160, function (dataUrl) {
        if (!dataUrl) { Toast.show("Não foi possível carregar essa imagem", "danger"); return; }
        photoDataUrl = dataUrl;
        box.querySelector("#em-photo-preview").innerHTML = Utils.avatarHtml(box.querySelector("#em-name").value || "?", photoDataUrl, "avatar-lg");
        box.querySelector("#em-photo-remove").style.display = "";
      });
    });
    box.querySelector("#em-photo-remove").addEventListener("click", function () {
      photoDataUrl = null;
      box.querySelector("#em-photo-preview").innerHTML = Utils.avatarHtml(box.querySelector("#em-name").value || "?", null, "avatar-lg");
      box.querySelector("#em-photo-remove").style.display = "none";
    });

    box.querySelector("#em-save").addEventListener("click", function () {
      var name = box.querySelector("#em-name").value.trim();
      if (!name) { Toast.show("Informe o nome do funcionário", "danger"); return; }
      var cpfRaw = box.querySelector("#em-cpf").value.trim();
      var cpfDigits = cpfRaw ? Utils.onlyDigits(cpfRaw) : "";
      if (cpfDigits && !Utils.isValidCPF(cpfDigits)) { Toast.show("CPF inválido — confira os números digitados", "danger"); return; }
      var empPhone = box.querySelector("#em-phone").value.trim();
      if (!empPhone) { Toast.show("Informe o telefone do funcionário, com DDD", "danger"); return; }
      if (!Utils.isValidPhoneBR(empPhone)) { Toast.show("Telefone inválido — informe com DDD (ex.: (11) 98765-4321)", "danger"); return; }

      var sched = readScheduleBlock(box);
      if (!sched.ok) { Toast.show(sched.error, "danger"); return; }
      var schedFromEl = box.querySelector("#em-sched-from");
      var schedChange = scheduleChangeFor(e, sched, schedFromEl ? schedFromEl.value : Utils.todayISO());
      if (schedChange.error) { Toast.show(schedChange.error, "danger"); return; }

      // Acesso ao sistema (login) — validado antes de gravar qualquer coisa,
      // pra não deixar o funcionário salvo com um acesso pela metade.
      var hasAccessVal = box.querySelector("#em-has-access").value === "1";
      var accPass = box.querySelector("#em-acc-pass").value;
      var accRole = box.querySelector("#em-acc-role").value;
      var accSelectedGroupId = box.querySelector("#em-acc-group").value || null;
      var accSelectedGroup = accSelectedGroupId ? groups.find(function (g) { return g.id === accSelectedGroupId; }) : null;
      // Vinculado a um grupo: as permissões salvas são sempre as do grupo
      // (mesmo padrão de Configurações → Permissões) — os controles manuais
      // ficam só de referência visual, travados. Sem grupo ("Personalizado"):
      // usa o que foi marcado manualmente no checklist.
      var accCanApprove = accSelectedGroup ? !!accSelectedGroup.canApprove : accApproveCb.checked;
      var accAllowedPages = accSelectedGroup ? accSelectedGroup.allowedPages :
        (accFullCb.checked ? null : Utils.qsa(".em-acc-item-cb", box).filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; }));
      if (hasAccessVal) {
        if (!cpfDigits) { Toast.show("Para dar acesso ao sistema, informe o CPF do funcionário (login é feito com ele)", "danger"); return; }
        if (!linkedUser && !accPass) { Toast.show("Informe uma senha para o acesso deste funcionário", "danger"); return; }
        if (accPass && !Utils.isValidPassword(accPass)) { Toast.show("A senha do acesso deve ter no mínimo 6 dígitos, apenas números", "danger"); return; }
        var dupCpf = DB.findOne("users", function (x) { return x.cpf === cpfDigits && (!linkedUser || x.id !== linkedUser.id); });
        if (dupCpf) { Toast.show("Já existe um outro acesso cadastrado com este CPF", "danger"); return; }
        if (wouldLeaveNoConfigAccess(linkedUser ? linkedUser.id : null, accAllowedPages)) {
          Toast.show("Não é possível salvar: nenhum outro acesso ativo ficaria com acesso a Configurações.", "danger"); return;
        }
      }

      var patch = {
        name: name, role: box.querySelector("#em-role").value, status: box.querySelector("#em-status").value,
        phone: empPhone, email: box.querySelector("#em-email").value.trim(),
        cpf: cpfDigits || null,
        hireDate: box.querySelector("#em-hire").value, birthday: box.querySelector("#em-birthday").value || null,
        baseSalary: Utils.moneyMaskToFloat(box.querySelector("#em-salary")),
        commissionRate: parseFloat(box.querySelector("#em-comm").value) || 0,
        renter: box.querySelector("#em-renter").value === "1",
        renterMonthlyRent: box.querySelector("#em-renter").value === "1" ? (Utils.moneyMaskToFloat(box.querySelector("#em-renter-rent")) || null) : null,
        consumoSharePercent: (function () { var v = parseFloat(box.querySelector("#em-consumo-share").value); return v > 0 && v <= 100 ? v : null; })(),
        machineFeeShare: (function () {
          var pct = Math.max(0, Math.min(100, parseFloat(box.querySelector("#em-feeshare").value) || 0));
          return pct > 0 ? { percent: pct, from: box.querySelector("#em-feeshare-from").value || Utils.todayISO() } : null;
        })(),
        performsServices: box.querySelector("#em-performs").value === "1",
        requiresTimeClock: box.querySelector("#em-timeclock").value === "1",
        dailyWorkHours: sched.dailyWorkHours,
        workSchedule: sched.schedule,
        photoDataUrl: photoDataUrl
      };
      if (schedChange.changed) patch.workScheduleHistory = schedChange.history;
      // COMISSÃO CONGELADA (19/11/2026, decisão do João): mudar a taxa de
      // comissão vale só daqui para frente. Os atendimentos JÁ CONCLUÍDOS deste
      // profissional que ainda seguiam a taxa do cadastro (sem % própria)
      // recebem a taxa antiga gravada neles antes da troca — assim meses já
      // fechados/pagos não são recalculados. (Atendimentos concluídos a partir
      // de hoje já gravam a taxa na própria conclusão — ver agenda.js.)
      if (e && Number(e.commissionRate || 0) !== Number(patch.commissionRate || 0)) {
        var oldRate = Number(e.commissionRate) || 0;
        var toFreeze = DB.all("appointments").filter(function (a) {
          return a.employeeId === e.id && a.status === "concluido" && (a.commissionPercent == null || a.commissionPercent === "");
        });
        if (toFreeze.length) {
          DB.batch(function () { toFreeze.forEach(function (a) { DB.update("appointments", a.id, { commissionPercent: oldRate }); }); });
          DB.log("Funcionário", "Taxa de comissão de " + name + " alterada de " + oldRate + "% para " + patch.commissionRate + "% — " + toFreeze.length + " atendimento(s) já concluído(s) mantiveram a taxa antiga (" + oldRate + "%)");
        }
      }
      var savedEmp;
      if (e && schedChange.changed) DB.log("Funcionário", "Jornada de " + name + " alterada a partir de " + Utils.fmtDate(schedChange.from) + ": " + PontoCalc.scheduleSummary({ workSchedule: sched.schedule, dailyWorkHours: sched.dailyWorkHours }) + " (dias anteriores seguem a jornada antiga)");
      if (e) { DB.update("employees", e.id, patch); savedEmp = DB.get("employees", e.id); DB.log("Funcionário", "Atualizou o funcionário " + name); Toast.show("Funcionário atualizado", "success"); }
      else { savedEmp = DB.insert("employees", patch); DB.log("Funcionário", "Cadastrou o funcionário " + name); Toast.show("Funcionário cadastrado", "success"); }

      // Sincroniza o acesso ao sistema (tabela "users") a partir do que foi
      // decidido acima em "Acesso ao Sistema": cria na primeira vez, atualiza
      // se já existir, ou só desativa (nunca apaga) se foi desligado aqui —
      // assim o histórico/log desse acesso não se perde.
      var nameParts = splitName(name);
      (accPass ? Utils.hashPassword(accPass) : Promise.resolve(null)).then(function (hashedAccPass) {
        if (hasAccessVal) {
          var accessPatch = {
            cpf: cpfDigits, firstName: nameParts.first, lastName: nameParts.last, role: accRole,
            active: true, phone: empPhone, allowedPages: accAllowedPages, canApprove: accCanApprove,
            employeeId: savedEmp.id, groupId: accSelectedGroupId
          };
          if (hashedAccPass) accessPatch.password = hashedAccPass;
          if (linkedUser) {
            DB.update("users", linkedUser.id, accessPatch);
            DB.log("Acesso", "Atualizou o acesso de " + name + (accSelectedGroup ? (" (vinculado ao grupo " + accSelectedGroup.name + ")") : "") + " (pelo cadastro de Funcionário)");
          } else {
            accessPatch.password = hashedAccPass;
            DB.insert("users", accessPatch);
            DB.log("Acesso", "Criou o acesso de " + name + " (" + accRole + ", pelo cadastro de Funcionário)");
          }
          var currentUsr = window.CurrentUser ? window.CurrentUser.get() : null;
          if (linkedUser && currentUsr && currentUsr.id === linkedUser.id && accAllowedPages && accAllowedPages.indexOf("configuracoes.html") === -1) {
            Toast.show("Você removeu seu próprio acesso a esta tela — passará a valer na próxima vez que você abrir o sistema.", "info", 5000);
          }
        } else if (linkedUser && linkedUser.active) {
          DB.update("users", linkedUser.id, { active: false });
          DB.log("Acesso", "Desativou o acesso de " + name + " (pelo cadastro de Funcionário)");
        }

        Modal.close();
        render();
      }).catch(function () {
        Toast.show("Não foi possível salvar a senha de acesso. Tente novamente.", "danger");
      });
    });
  }
  // exposto só para os testes automatizados (test/jornada-5x2-contabilidade.test.js)
  window.__FuncionariosJornada = { scheduleChangeFor: scheduleChangeFor };
})();
