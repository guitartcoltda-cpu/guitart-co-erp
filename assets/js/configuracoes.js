(function () {
  "use strict";

  document.addEventListener("DOMContentLoaded", function () { DB.ready.then(function () { setTimeout(init, 0); }); });

  // Separa "Nome Completo" em primeiro nome + sobrenome, pro cadastro de
  // Acesso (que guarda os dois campos separados). Mesma lógica usada em
  // assets/js/funcionarios.js (repetida aqui porque cada tela deste sistema
  // é um arquivo independente, sem módulos/import).
  function splitName(fullName) {
    var parts = fullName.trim().split(/\s+/);
    return { first: parts[0], last: parts.length > 1 ? parts.slice(1).join(" ") : parts[0] };
  }

  // Esconde, dentro desta própria tela, as abas de Configurações que o
  // usuário logado não tem permissão de ver (allowedConfigTabs — ver
  // Permissões/Grupos de Acesso mais abaixo). Só entra em jogo se houver
  // alguma restrição de fato: se auth.js já deixou chegar até aqui, é
  // porque a pessoa tem acesso ao módulo Configurações inteiro — o que
  // pode faltar é só a visibilidade de abas específicas dentro dele, e
  // isso auth.js não sabe checar (só bloqueia página inteira).
  function enforceConfigTabsAccess() {
    var session = window.CurrentUser ? window.CurrentUser.get() : null;
    var dbUser = session ? DB.get("users", session.id) : null;
    if (!dbUser) return;
    var allowedTabs = effectiveAllowedConfigTabs(dbUser, getAccessGroups());
    if (!allowedTabs || !Array.isArray(allowedTabs)) return; // sem restrição = todas as abas

    var tabsWrap = document.getElementById("cfg-tabs");
    var firstVisibleBtn = null;
    Utils.qsa(".tab-btn", tabsWrap).forEach(function (btn) {
      var panel = btn.getAttribute("data-panel");
      var allowed = allowedTabs.indexOf(panel) !== -1;
      btn.style.display = allowed ? "" : "none";
      if (!allowed) {
        var panelEl = document.getElementById(panel);
        if (panelEl) panelEl.classList.remove("active");
      }
      if (allowed && !firstVisibleBtn) firstVisibleBtn = btn;
    });

    // A aba padrão ("Centros de Custo") pode não estar entre as liberadas
    // — nesse caso abre a primeira aba que a pessoa realmente pode ver.
    var activeBtn = tabsWrap.querySelector(".tab-btn.active");
    if ((!activeBtn || activeBtn.style.display === "none") && firstVisibleBtn) {
      Utils.qsa(".tab-btn", tabsWrap).forEach(function (b) { b.classList.remove("active"); });
      Utils.qsa(".tab-panel").forEach(function (p) { p.classList.remove("active"); });
      firstVisibleBtn.classList.add("active");
      document.getElementById(firstVisibleBtn.getAttribute("data-panel")).classList.add("active");
    }
  }

  function init() {
    Utils.qsa(".tab-btn", document.getElementById("cfg-tabs")).forEach(function (btn) {
      btn.addEventListener("click", function () {
        Utils.qsa(".tab-btn", document.getElementById("cfg-tabs")).forEach(function (b) { b.classList.remove("active"); });
        Utils.qsa(".tab-panel").forEach(function (p) { p.classList.remove("active"); });
        btn.classList.add("active");
        document.getElementById(btn.getAttribute("data-panel")).classList.add("active");
      });
    });

    enforceConfigTabsAccess();

    Utils.qs("#btn-new-cc").addEventListener("click", function () { openCcModal(null); });
    Utils.qs("#btn-new-cat").addEventListener("click", function () { openCatModal(null); });
    Utils.qs("#btn-new-srv").addEventListener("click", function () { openSrvModal(null); });
    Utils.qs("#btn-new-role").addEventListener("click", function () { openRoleModal(null); });
    Utils.qs("#btn-new-paymethod").addEventListener("click", function () { openPaymentMethodModal(null); });
    Utils.qs("#btn-new-pacote").addEventListener("click", function () { openPacoteModal(null); });
    Utils.qs("#btn-new-group").addEventListener("click", function () { openGroupModal(null); });

    initCompanyPanel();

    Utils.qs("#btn-export-json").addEventListener("click", function () {
      var btn = Utils.qs("#btn-export-json");
      btn.disabled = true;
      Toast.show("Gerando backup...", "info");
      DB.exportJSON().then(function (json) {
        Utils.downloadFile("backup_salao_" + Utils.todayISO() + ".json", json, "application/json");
        DB.log("Backup", "Exportou um backup completo dos dados (JSON)");
        Toast.show("Backup exportado", "success");
      }).catch(function () {
        Toast.show("Falha ao gerar o backup — verifique sua internet e tente de novo", "danger");
      }).finally(function () {
        btn.disabled = false;
      });
    });
    Utils.qs("#btn-import-json").addEventListener("click", function () { Utils.qs("#file-import-json").click(); });
    Utils.qs("#file-import-json").addEventListener("change", function (e) {
      var file = e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function (ev) {
        Modal.confirm({
          title: "Importar backup",
          message: "Isso substituirá todos os dados atuais DE TODO O SISTEMA (de todos os usuários e aparelhos) pelos dados do arquivo importado. Deseja continuar?",
          danger: true,
          onConfirm: function () {
            try {
              DB.importJSON(ev.target.result);
              DB.log("Backup", "Importou um backup e substituiu os dados do sistema (arquivo: " + file.name + ")");
              Toast.show("Backup importado com sucesso. Recarregando...", "success");
              setTimeout(function () { location.reload(); }, 900);
            } catch (err) {
              Toast.show("Arquivo inválido", "danger");
            }
          }
        });
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    Utils.qs("#btn-new-user").addEventListener("click", function () { openUserModal(null); });

    (function () {
      var cfg = (DB.getSettings() || {}).emailConfig || {};
      Utils.qs("#cfg-emailjs-service").value = cfg.serviceId || "";
      Utils.qs("#cfg-emailjs-template").value = cfg.templateId || "";
      Utils.qs("#cfg-emailjs-publickey").value = cfg.publicKey || "";
      renderEmailConfigStatus();
    })();
    Utils.qs("#btn-save-emailjs").addEventListener("click", function () {
      var serviceId = Utils.qs("#cfg-emailjs-service").value.trim();
      var templateId = Utils.qs("#cfg-emailjs-template").value.trim();
      var publicKey = Utils.qs("#cfg-emailjs-publickey").value.trim();
      DB.updateSettings({ emailConfig: { serviceId: serviceId, templateId: templateId, publicKey: publicKey } });
      DB.log("Configurações", "Atualizou a configuração de envio de e-mail (EmailJS)");
      Toast.show("Configuração de e-mail salva", "success");
      renderEmailConfigStatus();
    });

    Utils.qs("#log-search").addEventListener("input", Utils.debounce(function () { renderLog(); }, 250));
    Utils.qs("#log-start").addEventListener("change", function () { renderLog(); });
    Utils.qs("#log-end").addEventListener("change", function () { renderLog(); });
    Utils.qs("#btn-log-clear-filters").addEventListener("click", function () {
      Utils.qs("#log-search").value = ""; Utils.qs("#log-start").value = ""; Utils.qs("#log-end").value = "";
      renderLog();
    });

    Utils.qs("#perm-user-select").addEventListener("change", function (e) {
      if (e.target.value) renderPermsForUser(e.target.value);
      else Utils.qs("#perm-card").style.display = "none";
    });

    renderCC(); renderCat(); renderSrv(); renderRoles(); renderPaymentMethods(); renderPacotes(); renderGroups(); renderUsers(); renderLog(); renderPerms(); renderApprovals();

    // Atualização ao vivo (ver LiveRefresh em layout.js). As listas se
    // atualizam sozinhas; os formulários (nome da empresa, e-mail, permissões
    // ainda não salvas) NÃO são tocados — a tela de Permissões só é atualizada
    // quando nenhum acesso está aberto para edição.
    if (window.LiveRefresh) window.LiveRefresh.register(function () {
      renderCC(); renderCat(); renderSrv(); renderRoles(); renderPaymentMethods(); renderPacotes(); renderGroups(); renderUsers(); renderLog(); renderApprovals();
      var permCard = Utils.qs("#perm-card");
      if (!permCard || permCard.style.display === "none") renderPerms();
    }, { hot: ["users", "approvals", "settings"], cold: ["employees", "services", "costCenters", "categories", "activityLog"] });

    // Deep-link vindo do sininho de aprovações no topbar (?tab=aprovacoes).
    if (/tab=aprovacoes/.test(location.search)) {
      var approvalsTabBtn = Utils.qs('[data-panel="p-approvals"]');
      if (approvalsTabBtn) approvalsTabBtn.click();
    }
  }

  // ---------------- Integrações (envio de e-mail) ----------------
  function renderEmailConfigStatus() {
    var el = Utils.qs("#cfg-emailjs-status");
    if (!el) return;
    if (ResetSenha.isEmailConfigured()) {
      el.innerHTML = '<span style="color: var(--color-success, #16a34a);">✓ Configurado — o envio de código por e-mail está ativo.</span>';
    } else {
      el.innerHTML = '<span class="text-muted">Envio de e-mail ainda não configurado — "Esqueci minha senha" e o botão de redefinir senha em Acessos não vão funcionar até isso ser preenchido.</span>';
    }
  }

  // ---------------- Acessos (users) ----------------
  var ROLE_OPTIONS = ["Administrador", "Gerente", "Financeiro", "Recepcionista", "Profissional", "Investidor", "Desenvolvedor"];
  var usersSortState = { field: null, dir: "asc" };
  var USERS_SORT_GETTERS = {
    name: function (u) { return u.firstName + " " + u.lastName; },
    employee: function (u) { var e = u.employeeId ? DB.get("employees", u.employeeId) : null; return e ? e.name : ""; },
    status: function (u) { return u.active ? 1 : 0; }
  };

  function renderUsers() {
    var list = DB.all("users").slice().sort(function (a, b) { return (a.firstName + a.lastName).localeCompare(b.firstName + b.lastName); });
    var tbl = Utils.qs("#tbl-users");
    if (!list.length) {
      Utils.emptyTable(tbl, "fa-user", "Nenhum acesso cadastrado");
      return;
    }
    list = Utils.sortBy(list, usersSortState, USERS_SORT_GETTERS);
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Nome", "name", usersSortState) +
      Utils.thSort("CPF", "cpf", usersSortState) +
      Utils.thSort("Perfil", "role", usersSortState) +
      Utils.thSort("Funcionário vinculado", "employee", usersSortState) +
      Utils.thSort("Status", "status", usersSortState) +
      Utils.thSort("Criado em", "createdAt", usersSortState) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (u) {
        var emp = u.employeeId ? DB.get("employees", u.employeeId) : null;
        return '<tr>' +
          '<td><div class="flex items-center gap-8"><div class="avatar">' + Utils.initials(u.firstName + " " + u.lastName) + '</div>' + Utils.escapeHtml(u.firstName + " " + u.lastName) + '</div></td>' +
          '<td class="text-num">' + Utils.fmtCPF(u.cpf) + '</td>' +
          '<td>' + Utils.escapeHtml(u.role) + '</td>' +
          '<td>' + (emp ? Utils.escapeHtml(emp.name) : '<span class="text-muted">—</span>') + '</td>' +
          '<td>' + (u.active ? '<span class="badge badge-success">Ativo</span>' : '<span class="badge badge-gray">Inativo</span>') + '</td>' +
          '<td class="small text-muted">' + Utils.fmtDate(u.createdAt) + '</td>' +
          '<td><div class="flex gap-6">' +
            '<button class="btn btn-icon btn-ghost" data-edit-user="' + u.id + '" title="Editar"><i class="fa-solid fa-pen"></i></button>' +
            '<button class="btn btn-icon btn-ghost" data-perm-user="' + u.id + '" title="Gerenciar permissões de telas"><i class="fa-solid fa-shield-halved"></i></button>' +
            '<button class="btn btn-icon btn-ghost" data-reset-user="' + u.id + '" title="Redefinir senha (envia código por e-mail)"><i class="fa-solid fa-key"></i></button>' +
            '<button class="btn btn-icon btn-ghost" data-toggle-user="' + u.id + '" title="' + (u.active ? "Desativar" : "Ativar") + '"><i class="fa-solid ' + (u.active ? "fa-user-slash" : "fa-user-check") + '"></i></button>' +
            '<button class="btn btn-icon btn-ghost" data-del-user="' + u.id + '" title="Excluir"><i class="fa-solid fa-trash"></i></button>' +
          '</div></td>' +
          '</tr>';
      }).join("") + '</tbody>';

    Utils.wireSortHeaders(tbl, usersSortState, renderUsers);
    Utils.qsa("[data-edit-user]", tbl).forEach(function (b) { b.addEventListener("click", function () { openUserModal(b.getAttribute("data-edit-user")); }); });
    Utils.qsa("[data-reset-user]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-reset-user");
        var u = DB.get("users", id);
        if (!u) return;
        var email = ResetSenha.emailForUser(u);
        if (!email) {
          Toast.show("Este acesso não tem e-mail cadastrado. Vincule-o a um funcionário com e-mail em Funcionários, ou cadastre o e-mail do funcionário já vinculado.", "danger", 5000);
          return;
        }
        Modal.confirm({
          title: "Redefinir senha",
          message: 'Vamos enviar um código de 4 dígitos para ' + ResetSenha.maskEmail(email) + '. ' + u.firstName + ' deve usar "Esqueci minha senha" na tela de login para concluir a redefinição com esse código. Deseja continuar?',
          confirmLabel: "Enviar código",
          onConfirm: function () {
            ResetSenha.sendCodeToUser(u, email).then(function () {
              DB.log("Acesso", "Enviou um código de redefinição de senha para " + u.firstName + " " + u.lastName);
              Toast.show("Código enviado para " + ResetSenha.maskEmail(email), "success");
            }).catch(function (err) {
              Toast.show((err && err.message) || "Não foi possível enviar o e-mail.", "danger", 5000);
            });
          }
        });
      });
    });
    Utils.qsa("[data-perm-user]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-perm-user");
        Utils.qs('[data-panel="p-perms"]').click();
        var sel = Utils.qs("#perm-user-select");
        sel.value = id;
        renderPermsForUser(id);
      });
    });
    Utils.qsa("[data-toggle-user]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-toggle-user");
        var u = DB.get("users", id);
        if (!u) return;
        // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em
        // tempo real"): negava `u.active` lido do cache local e gravava
        // via DB.update comum (upsert do registro inteiro) — se outra
        // aba tivesse acabado de salvar permissões diferentes (allowedPages/
        // groupId) nesse mesmo usuário, essa gravação reconstruía o
        // registro inteiro a partir da cópia local desatualizada,
        // revertendo essa mudança de permissão junto com o toggle.
        // DB.mergeFieldUpdate mexe só no campo "active".
        DB.mergeFieldUpdate("users", id, "active", function (current) { return !current; });
        DB.log("Acesso", (u.active ? "Desativou" : "Ativou") + " o acesso de " + u.firstName + " " + u.lastName);
        Toast.show("Status do acesso atualizado", "success");
        renderUsers(); renderLog(); renderPerms();
      });
    });
    Utils.qsa("[data-del-user]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-user");
        var u = DB.get("users", id);
        var emp = u && u.employeeId ? DB.get("employees", u.employeeId) : null;
        Modal.confirm({
          title: "Excluir acesso",
          message: "Confirma a exclusão deste acesso?" + (emp ? " O funcionário " + emp.name + " deixará de conseguir fazer login (o cadastro dele em Funcionários não é afetado)." : "") + " Essa ação não pode ser desfeita.",
          danger: true,
          onConfirm: function () {
            DB.remove("users", id);
            if (u) DB.log("Acesso", "Excluiu o acesso de " + u.firstName + " " + u.lastName);
            Toast.show("Acesso excluído", "success");
            renderUsers(); renderLog(); renderPerms();
          }
        });
      });
    });
  }

  // Funcionários que podem ser escolhidos no campo "Funcionário vinculado"
  // deste modal: qualquer um que ainda não esteja vinculado a OUTRO acesso
  // (o próprio funcionário já vinculado a "u", se for o caso, continua
  // aparecendo — é isso que faz a seleção atual dele mostrar corretamente).
  function employeesAvailableForLink(currentUserId) {
    var linkedElsewhere = {};
    DB.all("users").forEach(function (x) { if (x.employeeId && x.id !== currentUserId) linkedElsewhere[x.employeeId] = true; });
    return DB.all("employees").filter(function (e) { return !linkedElsewhere[e.id]; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  function openUserModal(id) {
    var u = id ? DB.get("users", id) : null;
    var emp = u && u.employeeId ? DB.get("employees", u.employeeId) : null;
    var linkOptions = employeesAvailableForLink(u ? u.id : null);
    var body = (emp ? '<div class="small text-muted mb-16"><i class="fa-solid fa-circle-info"></i> Este acesso está vinculado ao funcionário <strong>' + Utils.escapeHtml(emp.name) + '</strong>. Nome, CPF e telefone normalmente são editados por lá (Funcionários → editar), mas também podem ser ajustados aqui se precisar.</div>' : '') +
      '<div class="form-grid">' +
      '<div class="form-field full"><label>Funcionário vinculado (opcional)</label>' + NameCombo.html({ id: "usr-employee", items: linkOptions.map(function (e) { return { id: e.id, label: e.name }; }), value: u && u.employeeId ? u.employeeId : "", placeholder: "Nome e sobrenome do funcionário" }) +
      '<div class="hint">Vincular preenche automaticamente CPF/nome/telefone (só nos campos que ainda estiverem vazios) e passa a mostrar esta pessoa como "vinculada" na lista de Acessos.</div></div>' +
      '<div class="form-field full" id="usr-create-emp-wrap"><label class="flex items-center gap-8"><input type="checkbox" id="usr-create-emp"' + (emp ? " checked disabled" : "") + '> Criar acesso de Funcionário automaticamente</label>' +
        '<div class="hint" id="usr-create-emp-hint">' + (emp ? "Este acesso já está vinculado ao funcionário " + Utils.escapeHtml(emp.name) + " — nada a fazer aqui." : "Se marcado, ao salvar será cadastrado automaticamente um novo Funcionário (na tela Funcionários) já vinculado a este acesso, usando nome/telefone/CPF preenchidos acima.") + '</div></div>' +
      '<div class="form-field"><label>CPF</label><input type="text" id="usr-cpf" maxlength="14" placeholder="000.000.000-00" value="' + (u ? Utils.fmtCPF(u.cpf) : "") + '"></div>' +
      '<div class="form-field"><label>Perfil</label><select id="usr-role">' + ROLE_OPTIONS.map(function (r) { return '<option value="' + r + '"' + (u && u.role === r ? " selected" : "") + '>' + r + '</option>'; }).join("") + '</select></div>' +
      '<div class="form-field"><label>Nome</label><input type="text" id="usr-first" value="' + (u ? Utils.escapeHtml(u.firstName) : "") + '"></div>' +
      '<div class="form-field"><label>Sobrenome</label><input type="text" id="usr-last" value="' + (u ? Utils.escapeHtml(u.lastName) : "") + '"></div>' +
      '<div class="form-field"><label>Telefone (WhatsApp, opcional)</label><input type="tel" id="usr-phone" placeholder="(11) 99999-0000" value="' + (u ? Utils.escapeHtml(u.phone || "") : "") + '"></div>' +
      '<div class="form-field"><label>Senha ' + (u ? "(deixe em branco para manter)" : "") + '</label><input type="password" id="usr-pass" inputmode="numeric" placeholder="mín. 6 dígitos, só números" autocomplete="new-password"></div>' +
      '<div class="form-field"><label>Status</label><select id="usr-active"><option value="1"' + (!u || u.active ? " selected" : "") + '>Ativo</option><option value="0"' + (u && !u.active ? " selected" : "") + '>Inativo</option></select></div>' +
      '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="usr-save">Salvar</button>';
    var box = Modal.open({ title: u ? "Editar Acesso" : "Novo Acesso", wide: true, bodyHtml: body, footHtml: foot });
    NameCombo.wire(box, { id: "usr-employee", items: linkOptions.map(function (e) { return { id: e.id, label: e.name }; }) });

    box.querySelector("#usr-cpf").addEventListener("input", function (e) {
      var digits = Utils.onlyDigits(e.target.value).slice(0, 11);
      e.target.value = digits.length === 11 ? Utils.fmtCPF(digits) : digits;
    });
    Utils.wirePhoneMask(box.querySelector("#usr-phone"));
    box.querySelector("#usr-pass").addEventListener("input", function (e) {
      e.target.value = Utils.onlyDigits(e.target.value).slice(0, 20);
    });
    var createEmpCb = box.querySelector("#usr-create-emp");
    var createEmpHint = box.querySelector("#usr-create-emp-hint");
    box.querySelector("#usr-employee").addEventListener("change", function (ev) {
      var linkedEmp = ev.target.value ? DB.get("employees", ev.target.value) : null;
      // Escolheu um Funcionário já existente na lista -> já fica vinculado
      // ao salvar, então o "criar automaticamente" não se aplica mais aqui;
      // mostra travado e marcado, só pra deixar claro que já tem funcionário.
      // Voltou pra "Nenhum" -> libera o checkbox de novo pra decidir.
      if (linkedEmp) {
        createEmpCb.checked = true;
        createEmpCb.disabled = true;
        createEmpHint.textContent = "Este acesso já está vinculado ao funcionário " + linkedEmp.name + " — nada a fazer aqui.";
      } else {
        createEmpCb.checked = false;
        createEmpCb.disabled = false;
        createEmpHint.textContent = "Se marcado, ao salvar será cadastrado automaticamente um novo Funcionário (na tela Funcionários) já vinculado a este acesso, usando nome/telefone/CPF preenchidos acima.";
      }
      if (!linkedEmp) return;
      var cpfField = box.querySelector("#usr-cpf");
      if (!Utils.onlyDigits(cpfField.value) && linkedEmp.cpf) cpfField.value = Utils.fmtCPF(linkedEmp.cpf);
      var firstField = box.querySelector("#usr-first"), lastField = box.querySelector("#usr-last");
      if (!firstField.value.trim() && !lastField.value.trim()) {
        var np = splitName(linkedEmp.name);
        firstField.value = np.first; lastField.value = np.last;
      }
      var phoneField = box.querySelector("#usr-phone");
      if (!phoneField.value.trim() && linkedEmp.phone) phoneField.value = linkedEmp.phone;
    });

    box.querySelector("#usr-save").addEventListener("click", function () {
      var cpf = Utils.onlyDigits(box.querySelector("#usr-cpf").value);
      var first = box.querySelector("#usr-first").value.trim();
      var last = box.querySelector("#usr-last").value.trim();
      var pass = box.querySelector("#usr-pass").value;
      var role = box.querySelector("#usr-role").value;
      var active = box.querySelector("#usr-active").value === "1";
      var phone = box.querySelector("#usr-phone").value.trim();
      var employeeId = box.querySelector("#usr-employee").value || null;
      // Só entra em jogo quando não há Funcionário já escolhido no dropdown
      // acima (nesse caso o checkbox fica travado/marcado só como indicação
      // visual de "já vinculado", sem precisar criar nada de novo).
      var autoCreateEmployee = !!(createEmpCb && !createEmpCb.disabled && createEmpCb.checked && !employeeId);
      if (phone && !Utils.isValidPhoneBR(phone)) { Toast.show("Telefone inválido — informe com DDD (ex.: (11) 98765-4321)", "danger"); return; }

      if (!Utils.isValidCPF(cpf)) { Toast.show("Informe um CPF válido", "danger"); return; }
      if (!first) { Toast.show("Informe o nome", "danger"); return; }
      if (!last) { Toast.show("Informe o sobrenome", "danger"); return; }
      if (autoCreateEmployee && !phone) { Toast.show("Para criar o funcionário automaticamente, informe o telefone (com DDD)", "danger"); return; }
      var dupCpf = DB.findOne("users", function (x) { return x.cpf === cpf && (!u || x.id !== u.id); });
      if (dupCpf) { Toast.show("Já existe um acesso cadastrado com este CPF", "danger"); return; }
      if (!u && !pass) { Toast.show("Informe a senha", "danger"); return; }
      if (pass && !Utils.isValidPassword(pass)) { Toast.show("A senha deve ter no mínimo 6 dígitos, apenas números", "danger"); return; }

      // Cria o Funcionário antes de gravar o Acesso, para já poder salvar o
      // employeeId vinculado num único passo (mesmo padrão de cargo/serviço
      // usado em funcionarios.js -> openEmpModal).
      if (autoCreateEmployee) {
        var roles = DB.getRoles();
        var defaultRoleName = roles.length ? roles[0].name : "Cabeleireiro(a)";
        var newEmp = DB.insert("employees", {
          name: (first + " " + last).trim(),
          role: defaultRoleName,
          status: active ? "ativo" : "inativo",
          phone: phone,
          email: "",
          cpf: cpf,
          hireDate: Utils.todayISO(),
          birthday: null,
          baseSalary: 0,
          commissionRate: 0,
          performsServices: role === "Profissional",
          requiresTimeClock: false,
          photoDataUrl: null
        });
        employeeId = newEmp.id;
      }

      var patch = { cpf: cpf, firstName: first, lastName: last, role: role, active: active, phone: phone, employeeId: employeeId };
      var saveBtn = box.querySelector("#usr-save");
      saveBtn.disabled = true;

      (pass ? Utils.hashPassword(pass) : Promise.resolve(null)).then(function (hashedPass) {
        if (hashedPass) patch.password = hashedPass;

        if (u) {
          DB.update("users", u.id, patch);
          DB.log("Acesso", "Atualizou o acesso de " + first + " " + last + (autoCreateEmployee ? " e criou o funcionário vinculado automaticamente" : ""));
          Toast.show(autoCreateEmployee ? "Acesso atualizado e funcionário criado" : "Acesso atualizado", "success");
        } else {
          patch.password = hashedPass;
          DB.insert("users", patch);
          DB.log("Acesso", "Criou o acesso de " + first + " " + last + " (" + role + ")" + (autoCreateEmployee ? " e o funcionário vinculado automaticamente" : ""));
          Toast.show(autoCreateEmployee ? "Acesso e funcionário criados" : "Acesso criado", "success");
        }
        Modal.close();
        renderUsers(); renderLog(); renderPerms();
      }).catch(function () {
        saveBtn.disabled = false;
        Toast.show("Não foi possível salvar a senha. Tente novamente.", "danger");
      });
    });
  }

  // ---------------- Dados da Empresa (03/12/2026) ----------------
  // Registro dos dados cadastrais (Cartão CNPJ + Ficha Cadastral da JUCESP),
  // guardado em settings.companyInfo. Enquanto ninguém salvar, o formulário
  // vem preenchido com os dados desses documentos (emitidos em 18/07/2025)
  // e avisa que ainda falta salvar. CPF, RG e endereço residencial dos sócios
  // ficam de fora de propósito (dado pessoal: consultar os documentos).
  var COMPANY_DOC_DEFAULTS = {
    razaoSocial: "GUITART & CO LTDA",
    nomeFantasia: "GUITART & CO",
    cnpj: "61.794.868/0001-03",
    inscricaoEstadual: "",
    nire: "35267439759",
    situacaoCadastral: "Ativa",
    naturezaJuridica: "206-2 - Sociedade Empresária Limitada",
    porte: "EPP",
    capitalSocial: "R$ 100.000,00",
    dataAbertura: "2025-07-17",
    inicioAtividade: "2025-07-04",
    cep: "11410-010",
    logradouro: "Rua Buenos Aires",
    numero: "470",
    complemento: "",
    bairro: "Pitangueiras",
    municipio: "Guarujá",
    uf: "SP",
    email: "guitartco2025@gmail.com",
    telefone: "(13) 8222-5005",
    cnaePrincipal: "96.02-5-01 - Cabeleireiros, manicure e pedicure",
    cnaeSecundarios: "47.72-5-00 - Comércio varejista de cosméticos, produtos de perfumaria e de higiene pessoal\n96.02-5-02 - Atividades de estética e outros serviços de cuidados com a beleza",
    socios: [
      { nome: "Kaic Guitart Marques da Silva", cargo: "Sócio e administrador", participacao: "R$ 50.000,00 (50%)" },
      { nome: "Nilson da Costa Dias Junior", cargo: "Sócio", participacao: "R$ 50.000,00 (50%)" }
    ]
  };
  var COMPANY_FIELDS = [
    ["razaoSocial", "emp-razao", "Razão social"], ["nomeFantasia", "emp-fantasia", "Nome fantasia"],
    ["cnpj", "emp-cnpj", "CNPJ"], ["inscricaoEstadual", "emp-ie", "Inscrição estadual"],
    ["nire", "emp-nire", "NIRE"], ["situacaoCadastral", "emp-situacao", "Situação cadastral"],
    ["naturezaJuridica", "emp-natureza", "Natureza jurídica"], ["porte", "emp-porte", "Porte"],
    ["capitalSocial", "emp-capital", "Capital social"], ["dataAbertura", "emp-abertura", "Data de abertura"],
    ["inicioAtividade", "emp-inicio", "Início de atividade"],
    ["cep", "emp-cep", "CEP"], ["logradouro", "emp-logradouro", "Logradouro"], ["numero", "emp-numero", "Número"],
    ["complemento", "emp-complemento", "Complemento"], ["bairro", "emp-bairro", "Bairro"],
    ["municipio", "emp-municipio", "Município"], ["uf", "emp-uf", "UF"],
    ["email", "emp-email", "E-mail"], ["telefone", "emp-telefone", "Telefone"],
    ["cnaePrincipal", "emp-cnae-principal", "Atividade principal"], ["cnaeSecundarios", "emp-cnae-sec", "Atividades secundárias"]
  ];

  function cnpjValid(v) {
    var d = String(v || "").replace(/\D/g, "");
    if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
    function dv(len) {
      var w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
      var sum = 0;
      for (var i = 0; i < len; i++) sum += Number(d.charAt(i)) * w[i];
      var r = sum % 11;
      return r < 2 ? 0 : 11 - r;
    }
    return dv(12) === Number(d.charAt(12)) && dv(13) === Number(d.charAt(13));
  }

  function phoneHint(v) {
    var d = String(v || "").replace(/\D/g, "");
    if (d.length === 10 && /^[6-9]/.test(d.charAt(2))) return "Parece celular com 8 dígitos: confira se falta o 9 na frente.";
    return "";
  }

  function socioRowHtml(sc) {
    sc = sc || {};
    var esc = Utils.escapeHtml;
    return '<div class="emp-socio">' +
      '<div class="form-field"><label>Nome</label><input type="text" data-socio="nome" value="' + esc(sc.nome || "") + '"></div>' +
      '<div class="form-field"><label>Cargo</label><input type="text" data-socio="cargo" value="' + esc(sc.cargo || "") + '"></div>' +
      '<div class="form-field"><label>Participação</label><input type="text" data-socio="participacao" value="' + esc(sc.participacao || "") + '"></div>' +
      '<button type="button" class="btn btn-ghost btn-sm btn-icon" data-socio-remove title="Remover sócio"><i class="fa-solid fa-trash"></i></button>' +
      '</div>';
  }

  function readCompanyForm() {
    var info = {};
    COMPANY_FIELDS.forEach(function (f) { var el = Utils.qs("#" + f[1]); info[f[0]] = el ? String(el.value || "").trim() : ""; });
    info.uf = info.uf.toUpperCase();
    info.socios = Utils.qsa("#emp-socios .emp-socio").map(function (row) {
      var o = {};
      ["nome", "cargo", "participacao"].forEach(function (k) { o[k] = String(row.querySelector('[data-socio="' + k + '"]').value || "").trim(); });
      return o;
    }).filter(function (o) { return o.nome || o.cargo || o.participacao; });
    return info;
  }

  function fillCompanyForm(info) {
    COMPANY_FIELDS.forEach(function (f) { var el = Utils.qs("#" + f[1]); if (el) el.value = info[f[0]] || ""; });
    Utils.qs("#emp-socios").innerHTML = (info.socios || []).map(socioRowHtml).join("");
    Utils.qs("#emp-telefone-hint").textContent = phoneHint(info.telefone);
  }

  function companyStatus() {
    var st = DB.getSettings() || {};
    var ci = st.companyInfo;
    var el = Utils.qs("#emp-status");
    if (!el) return;
    if (ci && ci.updatedAt) {
      el.textContent = "Última atualização: " + Utils.fmtDate(String(ci.updatedAt).slice(0, 10)) + (ci.updatedBy ? " por " + ci.updatedBy : "");
    } else {
      el.innerHTML = '<span style="color:#b7791f;"><i class="fa-solid fa-circle-info"></i> Preenchido a partir do Cartão CNPJ e da Ficha da JUCESP (emitidos em 18/07/2025). Confira e clique em Salvar para gravar no sistema.</span>';
    }
  }

  function companySummaryText(info) {
    var lines = [];
    COMPANY_FIELDS.forEach(function (f) {
      var v = info[f[0]];
      if (!v) return;
      if (f[0] === "dataAbertura" || f[0] === "inicioAtividade") v = Utils.fmtDate(v);
      if (f[0] === "cnaeSecundarios") v = "\n  " + v.split("\n").join("\n  ");
      lines.push(f[2] + ": " + v);
    });
    if (info.socios && info.socios.length) {
      lines.push("Sócios:");
      info.socios.forEach(function (sc) { lines.push("  " + [sc.nome, sc.cargo, sc.participacao].filter(Boolean).join(" · ")); });
    }
    return lines.join("\n");
  }

  function initCompanyPanel() {
    var st = DB.getSettings() || {};
    if (!Utils.qs("#emp-razao")) {
      // HTML antigo em cache: mantém só o que existia (nome + link do Google).
      var nameEl = Utils.qs("#cfg-company"), linkEl = Utils.qs("#cfg-google-review"), btnOld = Utils.qs("#btn-save-company");
      if (nameEl) nameEl.value = st.companyName || "";
      if (linkEl) linkEl.value = st.googleReviewUrl || "";
      if (btnOld) btnOld.addEventListener("click", function () {
        var patch = { companyName: nameEl ? nameEl.value.trim() : st.companyName };
        if (linkEl) patch.googleReviewUrl = linkEl.value.trim();
        DB.updateSettings(patch);
        Toast.show("Dados da empresa atualizados", "success");
      });
      return;
    }
    fillCompanyForm(Object.assign({}, COMPANY_DOC_DEFAULTS, st.companyInfo || {}));
    Utils.qs("#cfg-company").value = st.companyName || "";
    Utils.qs("#cfg-google-review").value = st.googleReviewUrl || "";
    companyStatus();

    Utils.qs("#emp-telefone").addEventListener("input", function (e) { Utils.qs("#emp-telefone-hint").textContent = phoneHint(e.target.value); });
    Utils.qs("#emp-add-socio").addEventListener("click", function () {
      Utils.qs("#emp-socios").insertAdjacentHTML("beforeend", socioRowHtml({}));
    });
    Utils.qs("#emp-socios").addEventListener("click", function (e) {
      var rm = e.target.closest("[data-socio-remove]");
      if (rm) rm.closest(".emp-socio").remove();
    });
    Utils.qs("#emp-copy").addEventListener("click", function () {
      var text = companySummaryText(readCompanyForm());
      var done = function () { Toast.show("Dados da empresa copiados", "success"); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { Toast.show("Não foi possível copiar", "danger"); });
      else Toast.show("Não foi possível copiar neste navegador", "danger");
    });

    Utils.qs("#btn-save-company").addEventListener("click", function () {
      var info = readCompanyForm();
      var name = Utils.qs("#cfg-company").value.trim();
      var url = Utils.qs("#cfg-google-review").value.trim();
      if (info.cnpj && !cnpjValid(info.cnpj)) { Toast.show("CNPJ inválido: confira os números", "danger"); return; }
      if (info.cep && info.cep.replace(/\D/g, "").length !== 8) { Toast.show("O CEP precisa ter 8 números", "danger"); return; }
      if (info.uf && !/^[A-Z]{2}$/.test(info.uf)) { Toast.show("UF precisa ter 2 letras (ex.: SP)", "danger"); return; }
      if (info.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(info.email)) { Toast.show("E-mail inválido", "danger"); return; }
      if (url && !/^https:\/\/\S+$/i.test(url)) { Toast.show("O link de avaliação precisa começar com https:// e não pode ter espaços", "danger"); return; }
      var who = "";
      try { var u = window.CurrentUser && window.CurrentUser.get(); if (u) who = ((u.firstName || "") + " " + (u.lastName || "")).trim(); } catch (e) { who = ""; }
      info.updatedAt = new Date().toISOString();
      info.updatedBy = who;
      var prev = DB.getSettings() || {};
      DB.updateSettings({ companyInfo: info, companyName: name, googleReviewUrl: url });
      DB.log("Configurações", "Atualizou os dados cadastrais da empresa (" + (info.razaoSocial || "sem razão social") + (info.cnpj ? ", CNPJ " + info.cnpj : "") + ")");
      if (name !== (prev.companyName || "")) DB.log("Configurações", "Atualizou o nome do salão no sistema para \"" + name + "\"");
      if (url !== (prev.googleReviewUrl || "")) DB.log("Configurações", url ? "Alterou o link de avaliação no Google" : "Removeu o link de avaliação no Google (volta ao padrão)");
      companyStatus();
      Toast.show("Dados da empresa salvos", "success");
    });
  }

  // ---------------- Permissões (per-user page access) ----------------
  // allowedPages on a user record: array of NAV page filenames the user may
  // open, or missing/null = full access (see assets/js/auth.js). The list
  // of screens shown here comes straight from AppLayout.NAV (assets/js/layout.js),
  // so it stays in sync automatically as pages are added/removed there.
  //
  // allowedConfigTabs on a user record (or on an accessGroups item): same
  // convention as allowedPages, one level deeper — only matters when
  // "configuracoes.html" is itself allowed. Array of tab-panel ids (the
  // data-panel values in configuracoes.html, e.g. "p-cc") the person may
  // see INSIDE Configurações; missing/null = every tab, inclusive as que
  // forem criadas no futuro. Diferente de allowedPages, essa lista não vem
  // de AppLayout.NAV (as abas não são páginas separadas) — é declarada só
  // aqui, em configTabItems(), e o bloqueio de fato acontece dentro desta
  // própria tela (ver enforceConfigTabsAccess em init()), porque auth.js só
  // sabe bloquear página inteira, não sub-recurso dentro dela.
  function permPageItems() {
    // alwaysAllowed (Instalar App) fica fora: todo mundo tem, não faz sentido liberar/bloquear aqui.
    return (window.AppLayout ? window.AppLayout.NAV : []).filter(function (item) { return !item.section && !item.alwaysAllowed; });
  }

  function configTabItems() {
    return [
      { panel: "p-empresa", label: "Dados da Empresa" },
      { panel: "p-cc", label: "Centros de Custo" },
      { panel: "p-cat", label: "Categorias" },
      { panel: "p-srv", label: "Serviços" },
      { panel: "p-pacotes", label: "Pacotes" },
      { panel: "p-paymethods", label: "Formas de Pagamento" },
      { panel: "p-roles", label: "Cargos" },
      { panel: "p-acessos", label: "Acessos" },
      { panel: "p-groups", label: "Grupos de Acesso" },
      { panel: "p-approvals", label: "Aprovações" },
      { panel: "p-perms", label: "Permissões" },
      { panel: "p-log", label: "Log de Atividade" },
      { panel: "p-integracoes", label: "Integrações" },
      { panel: "p-data", label: "Backup e Dados" }
    ];
  }

  // Monta o bloco recolhido de sub-permissão (abas de Configurações) que é
  // injetado logo depois do item "Configurações" no checklist de páginas —
  // usado tanto no checklist por usuário (prefixo "perm") quanto no de
  // grupo (prefixo "grp"). disabled=true quando o item pai já está
  // desabilitado (vem de um grupo, ou "Acesso total" está ligado).
  function configTabsBlockHtml(prefix, allowedConfigTabs, disabled) {
    var fullTabs = !allowedConfigTabs || !Array.isArray(allowedConfigTabs);
    return '<div class="' + prefix + '-configtabs-block" style="margin:4px 0 10px 28px;padding:10px 12px;border-left:3px solid var(--border-color);">' +
      '<label class="flex items-center gap-8 mb-8">' +
      '<input type="checkbox" class="' + prefix + '-configtabs-full"' + (fullTabs ? " checked" : "") + (disabled ? " disabled" : "") + '>' +
      '<span><strong>Todas as abas de Configurações</strong> — inclusive as que forem criadas mais adiante</span>' +
      '</label>' +
      '<div class="form-grid">' + configTabItems().map(function (t) {
        var checked = fullTabs || allowedConfigTabs.indexOf(t.panel) !== -1;
        return '<label class="flex items-center gap-8">' +
          '<input type="checkbox" class="' + prefix + '-configtab-cb" value="' + t.panel + '"' + (checked ? " checked" : "") + ((disabled || fullTabs) ? " disabled" : "") + '>' +
          '<span>' + Utils.escapeHtml(t.label) + '</span>' +
          '</label>';
      }).join("") + '</div>' +
      '</div>';
  }

  // Liga o checkbox "Todas as abas" do bloco (marcá-lo desabilita e marca
  // todas as abas individuais, mesmo comportamento do "Acesso total" lá em
  // cima). container é o elemento que contém o checklist inteiro (não só o
  // bloco), porque o bloco é reconstruído via innerHTML a cada render.
  function wireConfigTabsBlock(container, prefix) {
    var fullCb = container.querySelector("." + prefix + "-configtabs-full");
    if (!fullCb) return;
    // Liga o listener sempre, mesmo que o checkbox esteja desabilitado no
    // render atual (ex.: "Acesso total" ligado) — sem isso, quando o
    // administrador desliga "Acesso total" depois, este checkbox ficava
    // travado em disabled para sempre (o listener nunca tinha sido
    // conectado) e não dava pra escolher abas individuais. O atributo
    // disabled em si continua sendo controlado por syncConfigTabsDisabled.
    fullCb.addEventListener("change", function () {
      Utils.qsa("." + prefix + "-configtab-cb", container).forEach(function (cb) {
        cb.disabled = fullCb.checked;
        cb.checked = fullCb.checked;
      });
    });
  }

  // Atualiza o estado disabled do bloco de abas (o "Todas as abas" e cada
  // aba individual) conforme a condição externa (Acesso total ligado, ou
  // fromGroup) muda — sem isso, o disabled ficava congelado no valor do
  // render inicial (ver comentário em wireConfigTabsBlock). Quando
  // outerDisabled vira true, força tudo marcado (Acesso total implica
  // acesso a todas as abas também). Quando vira false, só destrava os
  // checkboxes — os valores marcados continuam sendo os que já estavam.
  function syncConfigTabsDisabled(container, prefix, outerDisabled) {
    var fullCb = container.querySelector("." + prefix + "-configtabs-full");
    if (!fullCb) return;
    fullCb.disabled = outerDisabled;
    if (outerDisabled) fullCb.checked = true;
    Utils.qsa("." + prefix + "-configtab-cb", container).forEach(function (cb) {
      cb.disabled = outerDisabled || fullCb.checked;
      if (outerDisabled) cb.checked = true;
    });
  }

  // Mostra/esconde o bloco de abas conforme o item "Configurações" está
  // marcado (não faz sentido escolher abas de um módulo que a pessoa nem
  // vai poder abrir) — chamado no render inicial e sempre que o checkbox
  // de "Configurações" ou o "Acesso total" mudam de estado. prefix é
  // "perm" ou "grp", igual ao usado em configTabsBlockHtml/wireConfigTabsBlock.
  function refreshConfigTabsVisibility(container, prefix, cfgCb, topFullCb) {
    var block = container.querySelector("." + prefix + "-configtabs-block");
    if (block) block.style.display = (cfgCb && cfgCb.checked && !(topFullCb && topFullCb.checked)) ? "" : "none";
  }

  function hasPermsTabAccess(allowedConfigTabs) {
    return !allowedConfigTabs || !Array.isArray(allowedConfigTabs) || allowedConfigTabs.indexOf("p-perms") !== -1;
  }
  function effectiveAllowedConfigTabs(u, groups) {
    if (!u.groupId) return u.allowedConfigTabs;
    var g = groups.find(function (x) { return x.id === u.groupId; });
    return g ? g.allowedConfigTabs : u.allowedConfigTabs;
  }

  function renderPerms() {
    var select = Utils.qs("#perm-user-select");
    var prevSelected = select.value;
    var users = DB.all("users").slice().sort(function (a, b) { return (a.firstName + a.lastName).localeCompare(b.firstName + b.lastName); });
    if (!users.length) {
      select.innerHTML = '<option value="">Nenhum acesso cadastrado</option>';
      Utils.qs("#perm-card").style.display = "none";
      return;
    }
    select.innerHTML = '<option value="">Selecione...</option>' + users.map(function (u) {
      return '<option value="' + u.id + '">' + Utils.escapeHtml(u.firstName + " " + u.lastName) + (u.active ? "" : " (inativo)") + '</option>';
    }).join("");
    if (prevSelected && users.some(function (u) { return u.id === prevSelected; })) {
      select.value = prevSelected;
      renderPermsForUser(prevSelected);
    } else {
      Utils.qs("#perm-card").style.display = "none";
    }
  }

  function renderPermsForUser(userId) {
    var u = DB.get("users", userId);
    if (!u) { Utils.qs("#perm-card").style.display = "none"; return; }

    Utils.qs("#perm-card").style.display = "";
    Utils.qs("#perm-user-name").textContent = u.firstName + " " + u.lastName + " (" + u.role + ")";

    var items = permPageItems();
    var groups = getAccessGroups();
    var isAdminUser = u.role === "Administrador";
    var fullCb = Utils.qs("#perm-full-access");
    var approveCb = Utils.qs("#perm-can-approve");
    var groupSelect = Utils.qs("#perm-group-select");
    var groupHint = Utils.qs("#perm-group-hint");

    groupSelect.innerHTML = '<option value="">Personalizado (sem grupo)</option>' + groups.map(function (g) {
      return '<option value="' + g.id + '">' + Utils.escapeHtml(g.name) + '</option>';
    }).join("");
    groupSelect.value = (u.groupId && groups.some(function (g) { return g.id === u.groupId; })) ? u.groupId : "";

    // Mostra o estado atual dos controles. fromGroup=true desabilita tudo
    // (as permissões vêm do grupo, não dá pra editar aqui — só trocando
    // pra "Personalizado" ou editando o grupo na aba Grupos de Acesso).
    function applyState(fullAccess, allowedPages, canApproveVal, fromGroup, allowedConfigTabs) {
      fullCb.checked = fullAccess;
      fullCb.disabled = fromGroup;
      if (approveCb) {
        approveCb.checked = isAdminUser || !!canApproveVal;
        approveCb.disabled = isAdminUser || fromGroup;
        approveCb.title = isAdminUser ? "Administradores já podem aprovar solicitações por padrão" : "";
      }
      var checklist = Utils.qs("#perm-checklist");
      checklist.innerHTML = items.map(function (it) {
        var checked = fullAccess || (allowedPages && allowedPages.indexOf(it.href) !== -1);
        var html = '<label class="flex items-center gap-8">' +
          '<input type="checkbox" class="perm-item-cb" value="' + it.href + '"' + (checked ? " checked" : "") + (fromGroup || fullAccess ? " disabled" : "") + '>' +
          '<span><i class="fa-solid ' + it.icon + '"></i> ' + Utils.escapeHtml(it.label) + '</span>' +
          '</label>';
        if (it.href === "configuracoes.html") html += configTabsBlockHtml("perm", allowedConfigTabs, fromGroup || fullAccess);
        return html;
      }).join("");
      groupHint.textContent = fromGroup ? 'Permissões definidas pelo grupo selecionado — para personalizar só esta pessoa, mude para "Personalizado (sem grupo)" acima (isso desvincula do grupo).' : "";

      var cfgCb = checklist.querySelector('.perm-item-cb[value="configuracoes.html"]');
      wireConfigTabsBlock(checklist, "perm");
      if (cfgCb) cfgCb.addEventListener("change", function () { refreshConfigTabsVisibility(checklist, "perm", cfgCb, fullCb); });
      refreshConfigTabsVisibility(checklist, "perm", cfgCb, fullCb);
    }

    var initialGroup = groupSelect.value ? groups.find(function (g) { return g.id === groupSelect.value; }) : null;
    if (initialGroup) {
      applyState(!initialGroup.allowedPages || !Array.isArray(initialGroup.allowedPages), initialGroup.allowedPages, initialGroup.canApprove, true, initialGroup.allowedConfigTabs);
    } else {
      applyState(!u.allowedPages || !Array.isArray(u.allowedPages), u.allowedPages, u.canApprove, false, u.allowedConfigTabs);
    }

    groupSelect.onchange = function () {
      var gsel = groupSelect.value ? groups.find(function (g) { return g.id === groupSelect.value; }) : null;
      if (gsel) {
        applyState(!gsel.allowedPages || !Array.isArray(gsel.allowedPages), gsel.allowedPages, gsel.canApprove, true, gsel.allowedConfigTabs);
      } else {
        // Voltando para "Personalizado": usa o que está exibido agora (do
        // grupo) como ponto de partida editável, em vez de zerar tudo.
        var currentFull = fullCb.checked;
        var currentAllowed = Utils.qsa(".perm-item-cb").filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
        var currentApprove = approveCb ? approveCb.checked : false;
        var currentCfgTabsFullCb = Utils.qs(".perm-configtabs-full");
        var currentConfigTabs = (currentCfgTabsFullCb && !currentCfgTabsFullCb.checked) ?
          Utils.qsa(".perm-configtab-cb").filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; }) : null;
        applyState(currentFull, currentAllowed, currentApprove, false, currentConfigTabs);
      }
    };

    fullCb.onchange = function () {
      // Ligou "Acesso total" -> marca tudo (é só visual, allowedPages vai
      // sair null mesmo). Desligou -> some marcado por padrão, é preciso
      // limpar tudo para o administrador escolher manualmente quais telas
      // liberar (antes ficava tudo marcado, o que passava a impressão
      // errada de que o usuário continuava com acesso total).
      Utils.qsa(".perm-item-cb").forEach(function (cb) {
        cb.disabled = fullCb.checked;
        cb.checked = fullCb.checked;
      });
      var checklist = Utils.qs("#perm-checklist");
      var cfgCb = checklist.querySelector('.perm-item-cb[value="configuracoes.html"]');
      refreshConfigTabsVisibility(checklist, "perm", cfgCb, fullCb);
      syncConfigTabsDisabled(checklist, "perm", fullCb.checked);
    };

    Utils.qs("#btn-save-perms").onclick = function () {
      var selectedGroup = groupSelect.value ? groups.find(function (g) { return g.id === groupSelect.value; }) : null;

      if (selectedGroup) {
        if (wouldLeaveNoConfigAccess(u.id, selectedGroup.allowedPages)) {
          Toast.show("Não é possível vincular: nenhum outro usuário ativo ficaria com acesso a Configurações.", "danger");
          return;
        }
        if (wouldLeaveNoPermsTabAccess(u.id, selectedGroup.allowedPages, selectedGroup.allowedConfigTabs)) {
          Toast.show("Não é possível vincular: nenhum outro usuário ativo ficaria com acesso à aba Permissões dentro de Configurações.", "danger");
          return;
        }
        DB.update("users", u.id, { groupId: selectedGroup.id, allowedPages: selectedGroup.allowedPages, allowedConfigTabs: selectedGroup.allowedConfigTabs, canApprove: selectedGroup.canApprove });
        DB.log("Configurações", "Vinculou " + u.firstName + " " + u.lastName + " ao grupo de acesso " + selectedGroup.name);
        Toast.show('Permissões atualizadas (vinculado ao grupo "' + selectedGroup.name + '")', "success");
      } else {
        var allowedPages = null; // null = full access
        var allowedConfigTabs = null; // null = todas as abas de Configurações
        if (!fullCb.checked) {
          allowedPages = Utils.qsa(".perm-item-cb").filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });

          // Safety net: never save a state that leaves zero active users with
          // access to Configurações itself — that would lock everyone out of
          // the one screen that can undo the mistake.
          if (wouldLeaveNoConfigAccess(u.id, allowedPages)) {
            Toast.show("Não é possível salvar: nenhum outro usuário ativo ficaria com acesso a Configurações.", "danger");
            return;
          }

          // Só olha o sub-checklist de abas quando "Acesso total" (o de
          // cima) está desligado — com ele ligado, allowedConfigTabs tem
          // que ficar null também, senão uma restrição de abas antiga (de
          // antes de marcar "Acesso total") ficaria "escondida" no banco e
          // voltaria a valer se alguém desmarcasse "Acesso total" depois.
          var cfgTabsFullCb = Utils.qs(".perm-configtabs-full");
          if (cfgTabsFullCb && !cfgTabsFullCb.checked) {
            allowedConfigTabs = Utils.qsa(".perm-configtab-cb").filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
          }
        }
        // Mesma rede de segurança acima, um nível abaixo: nunca deixar zero
        // usuários ativos com acesso à própria aba Permissões dentro de
        // Configurações (travaria todo mundo fora de quem consegue desfazer
        // o erro, mesmo que o módulo Configurações continue liberado).
        if (wouldLeaveNoPermsTabAccess(u.id, allowedPages, allowedConfigTabs)) {
          Toast.show("Não é possível salvar: nenhum outro usuário ativo ficaria com acesso à aba Permissões dentro de Configurações.", "danger");
          return;
        }

        var canApproveVal = approveCb ? approveCb.checked : !!u.canApprove;
        DB.update("users", u.id, { groupId: null, allowedPages: allowedPages, allowedConfigTabs: allowedConfigTabs, canApprove: canApproveVal });
        var desc = "Atualizou as permissões de acesso de " + u.firstName + " " + u.lastName +
          " (" + (allowedPages === null ? "acesso total" : allowedPages.length + " tela(s) liberada(s)") + ")" +
          (canApproveVal && u.role !== "Administrador" ? " — pode aprovar solicitações" : "");
        DB.log("Configurações", desc);
        Toast.show("Permissões atualizadas", "success");
      }

      var current = window.CurrentUser ? window.CurrentUser.get() : null;
      var saved = DB.get("users", u.id);
      if (current && current.id === u.id && !hasConfigAccess(saved.allowedPages)) {
        Toast.show("Você removeu seu próprio acesso a esta tela — passará a valer na próxima vez que você abrir o sistema.", "info", 5000);
      }

      renderUsers();
      renderPermsForUser(u.id);
    };
  }

  // ---------------- Aprovações ----------------
  // Aplica de fato a mudança quando uma solicitação é aprovada — cada tipo
  // sabe onde/como gravar (ver assets/js/approvals.js para o fluxo genérico
  // de solicitar/aprovar/recusar).
  var APPROVAL_APPLY = {
    comissao_agendamento: function (payload) {
      var patch = {};
      patch[payload.field] = payload.requestedValue;
      DB.update("appointments", payload.appointmentId, patch);
    },
    desconto_consumo: function (payload) {
      if (window.Consumo) Consumo.applyDiscount(payload.consumptionId, payload.discountAmount);
    },
    // Venda parcelada acima de 3x no crédito (ver openNewTxnModal em
    // financeiro.js): os lançamentos só foram montados, não gravados — são
    // inseridos de fato agora que um administrador (ou aprovador) autorizou.
    // Um registro com productId (item de venda direta de produto, ver
    // mesmo arquivo) também só baixa o estoque agora, nunca no momento da
    // solicitação — mesmo espírito de "nada é gravado até aprovar".
    parcelamento_venda: function (payload) {
      var records = payload.records || [];
      function applyProductStock(r) {
        if (!r.productId) return;
        var product = DB.get("products", r.productId);
        if (!product) return;
        var qty = Number(r.saleQty) || 0;
        if (qty <= 0) return;
        // BUG CORRIGIDO (18/09/2026): mesmo padrão do "Movimentar Estoque"
        // (ver comentário em db.js/remoteMergeField) — usa DB.mergeFieldUpdate
        // para o desconto de estoque nunca apagar uma movimentação
        // concorrente do mesmo produto.
        DB.mergeFieldUpdate("products", product.id, "currentStock", function (current) {
          return Math.max(0, Math.round(((Number(current) || 0) - qty) * 100) / 100);
        });
        var clientName = r.clientId ? ((DB.get("clients", r.clientId) || {}).name || "") : "";
        DB.insert("stockMovements", {
          productId: product.id, type: "saida", reason: "venda", quantity: qty, date: r.date,
          notes: "Venda direta (Lançamentos Financeiros, aprovada)" + (clientName ? " — " + clientName : "")
        });
      }
      if (records.length > 1) {
        DB.batch(function () { records.forEach(function (r) { DB.insert("transactions", r); applyProductStock(r); }); });
      } else if (records.length === 1) {
        DB.batch(function () { DB.insert("transactions", records[0]); applyProductStock(records[0]); });
      }
    },
    ajuste_ponto: function (payload) {
      if (window.PontoAjustes) PontoAjustes.apply(payload);
    },
    // Alteração da % de divisão profissional/salão num atendimento fechado
    // como "Parceria" (ver Agenda → Concluir/Fechar Conta) — mesmo formato
    // genérico de comissao_agendamento (patch[field] = requestedValue),
    // só com um tipo próprio para ficar claro na aba Aprovações.
    parceria_split: function (payload) {
      var patch = {};
      patch[payload.field] = payload.requestedValue;
      DB.update("appointments", payload.appointmentId, patch);
    }
  };

  var approvalsSortState = { field: null, dir: "asc" };
  var APPROVALS_SORT_GETTERS = {
    type: function (a) { return (window.Approvals && Approvals.TYPE_LABELS[a.type]) || a.type; }
  };

  function renderApprovals() {
    var tbl = Utils.qs("#tbl-approvals");
    if (!tbl) return;
    var list = DB.all("approvals").sort(function (a, b) {
      // pendentes primeiro, depois mais recentes
      if ((a.status === "pendente") !== (b.status === "pendente")) return a.status === "pendente" ? -1 : 1;
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
    if (!list.length) {
      Utils.emptyTable(tbl, "fa-user-check", "Nenhuma solicitação de aprovação até agora");
      return;
    }
    list = Utils.sortBy(list, approvalsSortState, APPROVALS_SORT_GETTERS);
    var canApprove = window.Approvals && Approvals.canApprove();
    var statusBadge = { pendente: '<span class="badge badge-warning">Pendente</span>', aprovada: '<span class="badge badge-success">Aprovada</span>', recusada: '<span class="badge badge-gray">Recusada</span>' };
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Solicitação", "summary", approvalsSortState) +
      Utils.thSort("Tipo", "type", approvalsSortState) +
      Utils.thSort("Solicitado por", "requestedByName", approvalsSortState) +
      Utils.thSort("Data", "createdAt", approvalsSortState) +
      Utils.thSort("Status", "status", approvalsSortState) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (a) {
        var actions = "";
        if (a.status === "pendente" && canApprove) {
          actions = '<div class="flex gap-6">' +
            '<button class="btn btn-sm btn-primary" data-approve="' + a.id + '">Aprovar</button>' +
            '<button class="btn btn-sm btn-ghost" data-reject="' + a.id + '">Recusar</button>' +
            '</div>';
        } else if (a.status === "pendente") {
          actions = '<span class="small text-muted">Aguardando aprovação</span>';
        } else {
          actions = '<span class="small text-muted">' + Utils.escapeHtml(a.decidedByName || "-") + ' · ' + Utils.fmtDateTime(a.decidedAt) + '</span>';
        }
        return '<tr>' +
          '<td>' + Utils.escapeHtml(a.summary || "-") + '</td>' +
          '<td><span class="chip">' + Utils.escapeHtml((window.Approvals && Approvals.TYPE_LABELS[a.type]) || a.type) + '</span></td>' +
          '<td>' + Utils.escapeHtml(a.requestedByName || "-") + '</td>' +
          '<td class="small text-muted">' + Utils.fmtDateTime(a.createdAt) + '</td>' +
          '<td>' + (statusBadge[a.status] || a.status) + '</td>' +
          '<td>' + actions + '</td>' +
          '</tr>';
      }).join("") + '</tbody>';

    Utils.wireSortHeaders(tbl, approvalsSortState, renderApprovals);
    Utils.qsa("[data-approve]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-approve");
        var a = DB.get("approvals", id);
        if (!a) return;
        var handler = APPROVAL_APPLY[a.type];
        // BUG CORRIGIDO (18/09/2026): Approvals.approve agora confirma no
        // servidor antes de aplicar (evita aprovar a mesma solicitação duas
        // vezes se outra pessoa aprovar quase ao mesmo tempo) — por isso
        // virou assíncrono; ver comentário em approvals.js.
        function doApprove() {
          Approvals.approve(id, handler).then(function (result) {
            if (!result.ok && (result.reason === "period_locked" || result.reason === "concluded_locked" || result.reason === "admin_only")) { /* aviso já mostrado (mês fechado por folha publicada / atendimento concluído só para master) */ }
            else if (!result.ok) { Toast.show("Esta solicitação já tinha sido decidida por outra pessoa — a lista foi atualizada.", "danger", 4500); }
            else { Toast.show("Solicitação aprovada", "success"); }
            renderApprovals();
            if (window.AppLayout) Approvals.renderBadge(document.getElementById("approvals-badge-slot"));
          });
        }
        // ATENDIMENTO CONCLUÍDO TRAVADO (19/11/2026): se a solicitação altera um
        // atendimento concluído que já entrou em pagamento de comissão, pergunta
        // antes (quem não é master é barrado dentro de Approvals.approve).
        var paid = Approvals.concludedApptLockedFor && !Approvals.concludedApptLockedFor(a) && Approvals.paidCommissionFor ? Approvals.paidCommissionFor(a) : [];
        if (paid.length) {
          Modal.confirmOver({
            title: "Atendimento com comissão já paga",
            message: "Esta solicitação altera um atendimento já concluído e incluído em pagamento de comissão registrado. Aprovar agora deixa o fechamento diferente do que já foi pago ao profissional. Deseja continuar com a alteração?",
            detail: Utils.commissionPaymentsText(paid),
            confirmLabel: "Sim, continuar e aprovar", danger: true,
            onConfirm: doApprove
          });
        } else {
          doApprove();
        }
      });
    });
    Utils.qsa("[data-reject]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-reject");
        Modal.confirm({
          title: "Recusar solicitação", message: "Deseja recusar esta solicitação?", danger: true,
          onConfirm: function () {
            Approvals.reject(id).then(function (result) {
              if (!result.ok && result.reason === "period_locked") { /* aviso já mostrado: mês fechado por folha publicada */ }
          else if (!result.ok) { Toast.show("Esta solicitação já tinha sido decidida por outra pessoa — a lista foi atualizada.", "danger", 4500); }
              else { Toast.show("Solicitação recusada", "info"); }
              renderApprovals();
              Approvals.renderBadge(document.getElementById("approvals-badge-slot"));
            });
          }
        });
      });
    });
  }

  // ---------------- Log de Atividade ----------------
  var LOG_RENDER_CAP = 200;
  var logSortState = { field: null, dir: "asc" };
  function renderLog() {
    var search = (Utils.qs("#log-search").value || "").toLowerCase();
    var start = Utils.qs("#log-start").value;
    var end = Utils.qs("#log-end").value;
    var list = DB.all("activityLog").slice().sort(function (a, b) { return (b.timestamp || "").localeCompare(a.timestamp || ""); });

    list = list.filter(function (l) {
      if (start && String(l.timestamp).slice(0, 10) < start) return false;
      if (end && String(l.timestamp).slice(0, 10) > end) return false;
      if (search) {
        var hay = ((l.action || "") + " " + (l.description || "") + " " + (l.userName || "")).toLowerCase();
        if (hay.indexOf(search) === -1) return false;
      }
      return true;
    });

    var tbl = Utils.qs("#tbl-log");
    var shown = list.slice(0, LOG_RENDER_CAP);
    if (!shown.length) {
      Utils.emptyTable(tbl, "fa-clock", "Nenhum registro de atividade encontrado");
      return;
    }
    shown = Utils.sortBy(shown, logSortState);
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Data/Hora", "timestamp", logSortState) +
      Utils.thSort("Usuário", "userName", logSortState) +
      Utils.thSort("Ação", "action", logSortState) +
      Utils.thSort("Descrição", "description", logSortState) +
      '</tr></thead><tbody>' +
      shown.map(function (l) {
        return '<tr>' +
          '<td class="text-num">' + Utils.fmtDateTime(l.timestamp) + '</td>' +
          '<td>' + Utils.escapeHtml(l.userName || "-") + '</td>' +
          '<td><span class="chip">' + Utils.escapeHtml(l.action || "-") + '</span></td>' +
          '<td>' + Utils.escapeHtml(l.description || "-") + '</td>' +
          '</tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, logSortState, renderLog);

    var note = Utils.qs("#log-note");
    if (note) {
      note.textContent = list.length > LOG_RENDER_CAP
        ? "Mostrando os " + LOG_RENDER_CAP + " registros mais recentes de " + list.length + " encontrados. Refine a busca ou o período para ver outros."
        : "Mostrando " + shown.length + " registro(s).";
    }
  }

  function kpiRowless() {}

  // ---------------- Cost Centers ----------------
  var ccSortState = { field: null, dir: "asc" };
  function renderCC() {
    var list = DB.all("costCenters");
    var categories = DB.all("categories");
    var ccGetters = { count: function (c) { return categories.filter(function (cat) { return cat.costCenterId === c.id; }).length; } };
    list = Utils.sortBy(list, ccSortState, ccGetters);
    var tbl = Utils.qs("#tbl-cc");
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Nome", "name", ccSortState) +
      Utils.thSort("Descrição", "description", ccSortState) +
      Utils.thSort("Categorias Vinculadas", "count", ccSortState, { className: "text-right" }) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (c) {
        var count = categories.filter(function (cat) { return cat.costCenterId === c.id; }).length;
        return '<tr><td class="font-bold">' + Utils.escapeHtml(c.name) + '</td><td class="small text-muted">' + Utils.escapeHtml(c.description) + '</td>' +
          '<td class="text-right">' + count + '</td>' +
          '<td><div class="flex gap-6"><button class="btn btn-icon btn-ghost" data-edit-cc="' + c.id + '"><i class="fa-solid fa-pen"></i></button>' +
          '<button class="btn btn-icon btn-ghost" data-del-cc="' + c.id + '"><i class="fa-solid fa-trash"></i></button></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, ccSortState, renderCC);
    Utils.qsa("[data-edit-cc]", tbl).forEach(function (b) { b.addEventListener("click", function () { openCcModal(b.getAttribute("data-edit-cc")); }); });
    Utils.qsa("[data-del-cc]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-cc");
        if (categories.some(function (c) { return c.costCenterId === id; })) { Toast.show("Existem categorias vinculadas a este centro de custo", "danger"); return; }
        Modal.confirm({ title: "Excluir centro de custo", message: "Confirma a exclusão?", danger: true, onConfirm: function () {
          var cc = DB.get("costCenters", id);
          DB.remove("costCenters", id);
          if (cc) DB.log("Configurações", "Excluiu o centro de custo " + cc.name);
          Toast.show("Excluído", "success"); renderCC();
        } });
      });
    });
  }
  function openCcModal(id) {
    var c = id ? DB.get("costCenters", id) : null;
    var body = '<div class="form-grid"><div class="form-field full"><label>Nome</label><input type="text" id="cc-name" value="' + (c ? Utils.escapeHtml(c.name) : "") + '"></div>' +
      '<div class="form-field full"><label>Descrição</label><input type="text" id="cc-desc" value="' + (c ? Utils.escapeHtml(c.description) : "") + '"></div></div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="cc-save">Salvar</button>';
    var box = Modal.open({ title: c ? "Editar Centro de Custo" : "Novo Centro de Custo", bodyHtml: body, footHtml: foot });
    box.querySelector("#cc-save").addEventListener("click", function () {
      var name = box.querySelector("#cc-name").value.trim();
      if (!name) { Toast.show("Informe o nome", "danger"); return; }
      var patch = { name: name, description: box.querySelector("#cc-desc").value.trim(), key: c ? c.key : Utils.slugify(name) };
      if (c) DB.update("costCenters", c.id, patch); else DB.insert("costCenters", patch);
      DB.log("Configurações", (c ? "Atualizou" : "Criou") + " o centro de custo " + name);
      Modal.close(); Toast.show("Centro de custo salvo", "success"); renderCC();
    });
  }

  // ---------------- Categories ----------------
  var catSortState = { field: null, dir: "asc" };
  function renderCat() {
    var list = DB.all("categories");
    var costCenters = DB.all("costCenters");
    var catGetters = {
      type: function (c) { return c.type === "receita" ? "Receita" : "Despesa"; },
      costCenter: function (c) { var cc = costCenters.find(function (x) { return x.id === c.costCenterId; }); return cc ? cc.name : ""; }
    };
    list = Utils.sortBy(list, catSortState, catGetters);
    var tbl = Utils.qs("#tbl-cat");
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Categoria", "name", catSortState) +
      Utils.thSort("Tipo", "type", catSortState) +
      Utils.thSort("Centro de Custo", "costCenter", catSortState) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (c) {
        var cc = costCenters.find(function (x) { return x.id === c.costCenterId; });
        return '<tr><td><span class="dot" style="background:' + c.color + ';margin-right:6px;"></span>' + Utils.escapeHtml(c.name) + '</td>' +
          '<td>' + (c.type === "receita" ? '<span class="badge badge-success">Receita</span>' : '<span class="badge badge-danger">Despesa</span>') + '</td>' +
          '<td>' + Utils.escapeHtml(cc ? cc.name : "-") + '</td>' +
          '<td><div class="flex gap-6"><button class="btn btn-icon btn-ghost" data-edit-cat="' + c.id + '"><i class="fa-solid fa-pen"></i></button>' +
          '<button class="btn btn-icon btn-ghost" data-del-cat="' + c.id + '"><i class="fa-solid fa-trash"></i></button></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, catSortState, renderCat);
    Utils.qsa("[data-edit-cat]", tbl).forEach(function (b) { b.addEventListener("click", function () { openCatModal(b.getAttribute("data-edit-cat")); }); });
    Utils.qsa("[data-del-cat]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-cat");
        var inUse = DB.all("transactions").some(function (t) { return t.categoryId === id; });
        if (inUse) { Toast.show("Existem lançamentos usando esta categoria", "danger"); return; }
        Modal.confirm({ title: "Excluir categoria", message: "Confirma a exclusão?", danger: true, onConfirm: function () {
          var cat = DB.get("categories", id);
          DB.remove("categories", id);
          if (cat) DB.log("Configurações", "Excluiu a categoria " + cat.name);
          Toast.show("Excluída", "success"); renderCat();
        } });
      });
    });
  }
  function openCatModal(id) {
    var c = id ? DB.get("categories", id) : null;
    var costCenters = DB.all("costCenters");
    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Nome</label><input type="text" id="cat-name" value="' + (c ? Utils.escapeHtml(c.name) : "") + '"></div>' +
      '<div class="form-field"><label>Tipo</label><select id="cat-type"><option value="receita"' + (c && c.type === "receita" ? " selected" : "") + '>Receita</option><option value="despesa"' + (c && c.type === "despesa" ? " selected" : "") + '>Despesa</option></select></div>' +
      '<div class="form-field"><label>Centro de Custo Padrão</label><select id="cat-cc">' + costCenters.map(function (cc) { return '<option value="' + cc.id + '"' + (c && c.costCenterId === cc.id ? " selected" : "") + '>' + Utils.escapeHtml(cc.name) + '</option>'; }).join("") + '</select></div>' +
      '<div class="form-field"><label>Cor</label><input type="color" id="cat-color" value="' + (c ? c.color : "#1f3a63") + '" style="height:38px;"></div>' +
      '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="cat-save">Salvar</button>';
    var box = Modal.open({ title: c ? "Editar Categoria" : "Nova Categoria", bodyHtml: body, footHtml: foot });
    box.querySelector("#cat-save").addEventListener("click", function () {
      var name = box.querySelector("#cat-name").value.trim();
      if (!name) { Toast.show("Informe o nome", "danger"); return; }
      var patch = { name: name, type: box.querySelector("#cat-type").value, costCenterId: box.querySelector("#cat-cc").value, color: box.querySelector("#cat-color").value };
      if (c) DB.update("categories", c.id, patch); else DB.insert("categories", patch);
      DB.log("Configurações", (c ? "Atualizou" : "Criou") + " a categoria " + name);
      Modal.close(); Toast.show("Categoria salva", "success"); renderCat();
    });
  }

  // ---------------- Cargos ----------------
  // Diferente de Centros de Custo/Categorias/Serviços, cargos não são uma
  // tabela própria no Supabase — ficam guardados em settings.roles (ver
  // DB.getRoles/DB.saveRoles em db.js), então o CRUD aqui mexe direto
  // nesse array em vez de usar DB.insert/update/remove. É só uma lista de
  // nomes (sem vínculo com grupo de serviço).
  var rolesSortState = { field: null, dir: "asc" };
  function renderRoles() {
    var list = DB.getRoles();
    var employees = DB.all("employees");
    var rolesGetters = { count: function (r) { return employees.filter(function (e) { return e.role === r.name; }).length; } };
    list = Utils.sortBy(list, rolesSortState, rolesGetters);
    var tbl = Utils.qs("#tbl-roles");
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Cargo", "name", rolesSortState) +
      Utils.thSort("Funcionários", "count", rolesSortState, { className: "text-right" }) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (r) {
        var count = employees.filter(function (e) { return e.role === r.name; }).length;
        return '<tr><td class="font-bold">' + Utils.escapeHtml(r.name) + '</td>' +
          '<td class="text-right">' + count + '</td>' +
          '<td><div class="flex gap-6"><button class="btn btn-icon btn-ghost" data-edit-role="' + r.id + '"><i class="fa-solid fa-pen"></i></button>' +
          '<button class="btn btn-icon btn-ghost" data-del-role="' + r.id + '"><i class="fa-solid fa-trash"></i></button></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, rolesSortState, renderRoles);
    Utils.qsa("[data-edit-role]", tbl).forEach(function (b) { b.addEventListener("click", function () { openRoleModal(b.getAttribute("data-edit-role")); }); });
    Utils.qsa("[data-del-role]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-role");
        var role = list.find(function (r) { return r.id === id; });
        if (role && employees.some(function (e) { return e.role === role.name; })) { Toast.show("Existem funcionários cadastrados com este cargo", "danger"); return; }
        Modal.confirm({ title: "Excluir cargo", message: "Confirma a exclusão?", danger: true, onConfirm: function () {
          DB.mergeSettingsField("roles", function (current) { return (current || []).filter(function (r) { return r.id !== id; }); });
          if (role) DB.log("Configurações", "Excluiu o cargo " + role.name);
          Toast.show("Excluído", "success"); renderRoles();
        } });
      });
    });
  }
  function openRoleModal(id) {
    var list = DB.getRoles();
    var r = id ? list.find(function (x) { return x.id === id; }) : null;
    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Nome do Cargo</label><input type="text" id="role-name" value="' + (r ? Utils.escapeHtml(r.name) : "") + '"></div>' +
      '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="role-save">Salvar</button>';
    var box = Modal.open({ title: r ? "Editar Cargo" : "Novo Cargo", bodyHtml: body, footHtml: foot });
    box.querySelector("#role-save").addEventListener("click", function () {
      var name = box.querySelector("#role-name").value.trim();
      if (!name) { Toast.show("Informe o nome do cargo", "danger"); return; }
      var dup = list.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && (!r || x.id !== r.id); });
      if (dup) { Toast.show("Já existe um cargo com este nome", "danger"); return; }
      // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em
      // tempo real"): `list` é uma foto do cache local de quando o modal
      // abriu (`DB.getRoles()` só lê essa aba). Salvar a lista inteira
      // recalculada a partir dela (DB.saveRoles) apagava silenciosamente
      // qualquer cargo criado/editado por outra pessoa nesse meio tempo —
      // o mesmo tipo de incidente já documentado em db.js ("todos os
      // pacotes sumiram"). DB.mergeSettingsField busca a lista mais
      // recente do SERVIDOR antes de aplicar a mesma transformação.
      if (r) {
        DB.mergeSettingsField("roles", function (current) {
          return (current || []).map(function (x) { return x.id === r.id ? Object.assign({}, x, { name: name }) : x; });
        });
        DB.log("Configurações", "Atualizou o cargo " + name);
      } else {
        DB.mergeSettingsField("roles", function (current) {
          return (current || []).concat([{ id: DB.uid("rol"), name: name }]);
        });
        DB.log("Configurações", "Criou o cargo " + name);
      }
      Modal.close(); Toast.show("Cargo salvo", "success"); renderRoles();
    });
  }

  // ---------------- Formas de Pagamento ----------------
  // Mesmo padrão de Cargos: não é tabela própria no Supabase, fica guardado
  // em settings.paymentMethods (ver DB.getPaymentMethods/savePaymentMethods
  // em db.js). Usado nos seletores "Forma de Pagamento" da Agenda ao
  // concluir um atendimento/fechar conta. `isParceria` marca uma forma como
  // "o cliente não paga nada" (ex.: a "Parceria" já vem cadastrada) — a
  // Agenda mostra, para essas, um campo de % de divisão do custo entre o
  // profissional e o salão em vez de gerar receita.
  var payMethodsSortState = { field: null, dir: "asc" };
  function renderPaymentMethods() {
    var list = DB.getPaymentMethods();
    var txns = DB.all("transactions");
    var pmGetters = {
      count: function (p) { return txns.filter(function (t) { return t.paymentMethod === p.name; }).length; },
      isParceria: function (p) { return p.isParceria ? 1 : 0; }
    };
    list = Utils.sortBy(list, payMethodsSortState, pmGetters);
    var tbl = Utils.qs("#tbl-paymethods");
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Forma de Pagamento", "name", payMethodsSortState) +
      Utils.thSort("Tipo", "isParceria", payMethodsSortState) +
      Utils.thSort("Lançamentos", "count", payMethodsSortState, { className: "text-right" }) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (p) {
        var count = pmGetters.count(p);
        return '<tr><td class="font-bold">' + Utils.escapeHtml(p.name) + '</td>' +
          '<td>' + (p.isParceria ? '<span class="badge badge-info">Parceria — sem cobrança do cliente</span>' : '<span class="badge badge-gray">Normal</span>') + '</td>' +
          '<td class="text-right">' + count + '</td>' +
          '<td><div class="flex gap-6"><button class="btn btn-icon btn-ghost" data-edit-paymethod="' + p.id + '"><i class="fa-solid fa-pen"></i></button>' +
          '<button class="btn btn-icon btn-ghost" data-del-paymethod="' + p.id + '"><i class="fa-solid fa-trash"></i></button></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, payMethodsSortState, renderPaymentMethods);
    Utils.qsa("[data-edit-paymethod]", tbl).forEach(function (b) { b.addEventListener("click", function () { openPaymentMethodModal(b.getAttribute("data-edit-paymethod")); }); });
    Utils.qsa("[data-del-paymethod]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-paymethod");
        var pm = list.find(function (p) { return p.id === id; });
        if (pm && txns.some(function (t) { return t.paymentMethod === pm.name; })) { Toast.show("Existem lançamentos usando esta forma de pagamento", "danger"); return; }
        Modal.confirm({ title: "Excluir forma de pagamento", message: "Confirma a exclusão?", danger: true, onConfirm: function () {
          DB.mergeSettingsField("paymentMethods", function (current) { return (current || []).filter(function (p) { return p.id !== id; }); });
          if (pm) DB.log("Configurações", "Excluiu a forma de pagamento " + pm.name);
          Toast.show("Excluída", "success"); renderPaymentMethods();
        } });
      });
    });
  }
  function openPaymentMethodModal(id) {
    var list = DB.getPaymentMethods();
    var p = id ? list.find(function (x) { return x.id === id; }) : null;
    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Nome</label><input type="text" id="paymethod-name" value="' + (p ? Utils.escapeHtml(p.name) : "") + '"></div>' +
      '<div class="form-field full"><label class="flex items-center gap-6" style="font-weight:600;"><input type="checkbox" id="paymethod-parceria" style="width:auto;"' + (p && p.isParceria ? " checked" : "") + '> Não cobra do cliente (divide o custo com o profissional)</label>' +
        '<div class="small text-muted" style="margin-top:6px;">Ao concluir um atendimento com essa forma de pagamento, não é gerada receita — a Agenda mostra um campo de % de divisão do custo entre o profissional e o salão (parte com aprovação de Administrador em caso de negociação).</div>' +
      '</div>' +
      '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="paymethod-save">Salvar</button>';
    var box = Modal.open({ title: p ? "Editar Forma de Pagamento" : "Nova Forma de Pagamento", bodyHtml: body, footHtml: foot });
    box.querySelector("#paymethod-save").addEventListener("click", function () {
      var name = box.querySelector("#paymethod-name").value.trim();
      if (!name) { Toast.show("Informe o nome", "danger"); return; }
      var dup = list.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && (!p || x.id !== p.id); });
      if (dup) { Toast.show("Já existe uma forma de pagamento com este nome", "danger"); return; }
      var isParceria = box.querySelector("#paymethod-parceria").checked;
      // BUG CORRIGIDO (18/09/2026): mesmo padrão de Cargos acima — troca
      // de DB.savePaymentMethods(listaInteiraRecalculadaDoCache) para
      // DB.mergeSettingsField, que busca a lista mais recente do servidor.
      if (p) {
        // 19/11/2026: renomear ou mudar a marca "Parceria" de uma forma de
        // pagamento não pode mudar atendimentos JÁ CONCLUÍDOS com ela (seriam
        // recalculados como comissão normal ↔ Parceria). Grava neles o que valia
        // até agora (parceriaAtClose — ver Utils.isParceriaAppt).
        if (p.name !== name || !!p.isParceria !== isParceria) {
          var frozen = DB.all("appointments").filter(function (a) {
            return a.status === "concluido" && a.paymentMethod === p.name && typeof a.parceriaAtClose !== "boolean";
          });
          if (frozen.length) DB.batch(function () { frozen.forEach(function (a) { DB.update("appointments", a.id, { parceriaAtClose: !!p.isParceria }); }); });
        }
        DB.mergeSettingsField("paymentMethods", function (current) {
          return (current || []).map(function (x) { return x.id === p.id ? Object.assign({}, x, { name: name, isParceria: isParceria }) : x; });
        });
        DB.log("Configurações", "Atualizou a forma de pagamento " + name);
      } else {
        DB.mergeSettingsField("paymentMethods", function (current) {
          return (current || []).concat([{ id: DB.uid("pmt"), name: name, isParceria: isParceria }]);
        });
        DB.log("Configurações", "Criou a forma de pagamento " + name);
      }
      Modal.close(); Toast.show("Forma de pagamento salva", "success"); renderPaymentMethods();
    });
  }

  // ---------------- Pacotes de Tratamento ----------------
  // Mesmo padrão de Cargos/Formas de Pagamento: não é tabela própria no
  // Supabase, fica guardado em settings.treatmentPackages (ver
  // DB.getTreatmentPackages/saveTreatmentPackages em db.js). Cada pacote
  // tem um nome, um número de sessões (padrão 4) e um preço fixo por
  // tamanho de cabelo. Usado na Agenda (Novo Agendamento → "Vender novo
  // pacote de tratamento"), que gera um serviço sintético vinculado
  // (isPackageService:true) na primeira vez que o pacote é vendido — ver
  // packageServiceFor() em agenda.js.
  var PACKAGE_SIZES = [
    { key: "curto", label: "Curto" },
    { key: "medio", label: "Médio" },
    { key: "longo", label: "Longo" },
    { key: "megalongo", label: "Mega Longo" }
  ];
  var pacotesSortState = { field: null, dir: "asc" };
  function renderPacotes() {
    var list = DB.getTreatmentPackages();
    var clients = DB.all("clients");
    var servicesById = {}; DB.all("services").forEach(function (s) { servicesById[s.id] = s; });
    var pkGetters = {
      count: function (pk) { return clients.filter(function (c) { return (c.packages || []).some(function (pp) { return pp.packageId === pk.id; }); }).length; }
    };
    list = Utils.sortBy(list, pacotesSortState, pkGetters);
    var tbl = Utils.qs("#tbl-pacotes");
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Pacote", "name", pacotesSortState) +
      '<th>Serviço vinculado</th>' +
      '<th>Sessões</th>' +
      PACKAGE_SIZES.map(function (sz) { return '<th class="text-right">' + sz.label + '</th>'; }).join("") +
      Utils.thSort("Clientes", "count", pacotesSortState, { className: "text-right" }) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (pk) {
        var count = pkGetters.count(pk);
        var linkedSvc = pk.linkedServiceId ? servicesById[pk.linkedServiceId] : null;
        return '<tr><td class="font-bold">' + Utils.escapeHtml(pk.name) + '</td>' +
          '<td>' + (linkedSvc ? Utils.escapeHtml(linkedSvc.name) : '<span class="small text-muted">Não vinculado</span>') + '</td>' +
          '<td>' + (pk.sessionsTotal || 4) + '</td>' +
          PACKAGE_SIZES.map(function (sz) { return '<td class="text-right">' + Utils.fmtMoney((pk.prices || {})[sz.key] || 0) + '</td>'; }).join("") +
          '<td class="text-right">' + count + '</td>' +
          '<td><div class="flex gap-6"><button class="btn btn-icon btn-ghost" data-edit-pacote="' + pk.id + '"><i class="fa-solid fa-pen"></i></button>' +
          '<button class="btn btn-icon btn-ghost" data-del-pacote="' + pk.id + '"><i class="fa-solid fa-trash"></i></button></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, pacotesSortState, renderPacotes);
    Utils.qsa("[data-edit-pacote]", tbl).forEach(function (b) { b.addEventListener("click", function () { openPacoteModal(b.getAttribute("data-edit-pacote")); }); });
    Utils.qsa("[data-del-pacote]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-pacote");
        var pk = list.find(function (x) { return x.id === id; });
        if (pk && pkGetters.count(pk) > 0) { Toast.show("Existem clientes com este pacote comprado", "danger"); return; }
        Modal.confirm({ title: "Excluir pacote", message: "Confirma a exclusão?", danger: true, onConfirm: function () {
          DB.mergeSettingsField("treatmentPackages", function (current) { return (current || []).filter(function (x) { return x.id !== id; }); });
          if (pk) DB.log("Configurações", "Excluiu o pacote de tratamento " + pk.name);
          Toast.show("Excluído", "success"); renderPacotes();
        } });
      });
    });
  }
  function openPacoteModal(id) {
    var list = DB.getTreatmentPackages();
    var pk = id ? list.find(function (x) { return x.id === id; }) : null;
    // Serviços "reais" do catálogo (exclui os sintéticos isPackageService,
    // que são só bookkeeping interno — ver packageServiceFor em agenda.js).
    var realServices = DB.all("services").filter(function (s) { return !s.isPackageService; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Nome do Pacote</label><input type="text" id="pacote-name" value="' + (pk ? Utils.escapeHtml(pk.name) : "") + '"></div>' +
      '<div class="form-field"><label>Nº de Sessões</label><input type="number" id="pacote-sessions" min="1" value="' + (pk ? pk.sessionsTotal : 4) + '"></div>' +
      '<div class="form-field full"><label>Serviço vinculado (opcional)</label>' +
        NameCombo.html({ id: "pacote-service", items: realServices.map(function (s) { return { id: s.id, label: s.name + " (" + s.group + ")" }; }), value: pk ? (pk.linkedServiceId || "") : "", placeholder: "Nome do serviço" }) +
        '<div class="hint">Vincule ao serviço real deste tratamento (ex.: "Botox Capilar") para que, ao concluir um atendimento normal desse serviço na Agenda, apareça a opção "Forma de Pagamento: Pacote" — o sistema reconhece sozinho que a sessão está sendo paga consumindo o pacote que o cliente já comprou, sem cobrar de novo. Sem esse vínculo, essa detecção automática não funciona (o pacote continua podendo ser vendido/agendado normalmente pelo fluxo de "Tipo de Atendimento" na Agenda).</div>' +
      '</div>' +
      '<div class="form-field full"><div class="hint">Valor total do pacote por tamanho de cabelo (o profissional recebe comissão sobre o valor diluído — valor total ÷ nº de sessões — a cada sessão concluída).</div></div>' +
      PACKAGE_SIZES.map(function (sz) {
        return '<div class="form-field"><label>' + sz.label + ' (R$)</label><input type="text" id="pacote-price-' + sz.key + '"></div>';
      }).join("") +
      '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="pacote-save">Salvar</button>';
    var box = Modal.open({ title: pk ? "Editar Pacote" : "Novo Pacote", bodyHtml: body, footHtml: foot });
    NameCombo.wire(box, { id: "pacote-service", items: realServices.map(function (s) { return { id: s.id, label: s.name + " (" + s.group + ")" }; }) });
    PACKAGE_SIZES.forEach(function (sz) {
      Utils.wireMoneyMask(box.querySelector("#pacote-price-" + sz.key), pk ? (pk.prices || {})[sz.key] : 0);
    });
    box.querySelector("#pacote-save").addEventListener("click", function () {
      var name = box.querySelector("#pacote-name").value.trim();
      if (!name) { Toast.show("Informe o nome do pacote", "danger"); return; }
      var dup = list.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && (!pk || x.id !== pk.id); });
      if (dup) { Toast.show("Já existe um pacote com este nome", "danger"); return; }
      var sessionsTotal = parseInt(box.querySelector("#pacote-sessions").value, 10) || 4;
      var linkedServiceId = box.querySelector("#pacote-service").value || null;
      var prices = {};
      PACKAGE_SIZES.forEach(function (sz) { prices[sz.key] = Utils.moneyMaskToFloat(box.querySelector("#pacote-price-" + sz.key)); });
      // BUG CORRIGIDO (18/09/2026): este é literalmente o mesmo dado do
      // incidente já documentado em db.js ("todos os cadastros de pacotes
      // de serviço sumiram") — a causa raiz continuava aqui, mesmo depois
      // da correção em remoteMergeSettings. Trocado para
      // DB.mergeSettingsField (busca a lista mais recente do servidor).
      if (pk) {
        DB.mergeSettingsField("treatmentPackages", function (current) {
          return (current || []).map(function (x) { return x.id === pk.id ? Object.assign({}, x, { name: name, sessionsTotal: sessionsTotal, prices: prices, linkedServiceId: linkedServiceId }) : x; });
        });
        DB.log("Configurações", "Atualizou o pacote de tratamento " + name);
      } else {
        DB.mergeSettingsField("treatmentPackages", function (current) {
          return (current || []).concat([{ id: DB.uid("pkg"), name: name, sessionsTotal: sessionsTotal, prices: prices, linkedServiceId: linkedServiceId }]);
        });
        DB.log("Configurações", "Criou o pacote de tratamento " + name);
      }
      Modal.close(); Toast.show("Pacote salvo", "success"); renderPacotes();
    });
  }

  // ---------------- Grupos de Acesso ----------------
  // Mesmo padrão de Cargos: não é tabela própria no Supabase, fica guardado
  // em settings.accessGroups (lido/gravado direto via DB.getSettings()/
  // DB.updateSettings(), sem precisar de wrapper novo em db.js). Cada grupo
  // é um modelo de permissões (allowedPages + canApprove) que pode ser
  // aplicado a vários acessos de uma vez (users.groupId) — editar o grupo
  // atualiza automaticamente (cascata) todo mundo vinculado a ele; quem
  // precisar de algo diferente é ajustado manualmente na aba Permissões, o
  // que desvincula essa pessoa do grupo (groupId volta a null).
  function getAccessGroups() {
    return (DB.getSettings() || {}).accessGroups || [];
  }
  // BUG CRÍTICO CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em
  // tempo real"): recebia a lista de grupos JÁ RECALCULADA (map/filter/
  // concat feito em cima da cópia local capturada quando a tela/modal
  // abriu) e gravava com DB.updateSettings — que protege OUTROS campos de
  // settings (ver remoteMergeSettings), mas não protege essa MESMA lista
  // sendo editada por duas pessoas ao mesmo tempo. Numa aba de
  // Configurações aberta o dia todo (comum: computador da gerência), isso
  // podia apagar silenciosamente um grupo criado por outra pessoa — e como
  // é a lista que define PERMISSÃO DE ACESSO de quem está vinculado, o
  // impacto é sério (grupo excluído sem querer = usuários vinculados
  // perdem o vínculo formal, mesmo mantendo o acesso que já tinham).
  // Agora recebe uma `transformFn` e usa DB.mergeSettingsField, que busca
  // a lista mais recente do SERVIDOR antes de aplicar a transformação —
  // nunca a partir da cópia local capturada na abertura da tela.
  function saveAccessGroups(transformFn) {
    return DB.mergeSettingsField("accessGroups", function (current) { return transformFn(current || []); });
  }

  // Telas liberadas efetivas de um usuário: se ele estiver num grupo, valem
  // as telas do grupo (não o que estiver gravado em users.allowedPages, que
  // só é atualizado quando o grupo é salvo/editado); senão, valem as dele.
  function hasConfigAccess(allowedPages) {
    return !allowedPages || !Array.isArray(allowedPages) || allowedPages.indexOf("configuracoes.html") !== -1;
  }
  function effectiveAllowedPages(u, groups) {
    if (!u.groupId) return u.allowedPages;
    var g = groups.find(function (x) { return x.id === u.groupId; });
    return g ? g.allowedPages : u.allowedPages;
  }
  // Rede de segurança: nunca deixa salvar um estado (de um usuário avulso
  // ou de um grupo inteiro) que tiraria de TODO MUNDO ativo o acesso à
  // própria tela de Configurações — travaria todo mundo fora da única tela
  // que consegue desfazer o erro.
  function wouldLeaveNoConfigAccess(userId, futureAllowedPages) {
    if (hasConfigAccess(futureAllowedPages)) return false;
    var groups = getAccessGroups();
    return !DB.all("users").some(function (other) {
      if (other.id === userId || !other.active) return false;
      return hasConfigAccess(effectiveAllowedPages(other, groups));
    });
  }
  function groupEditWouldLeaveNoConfigAccess(groupId, futureAllowedPages) {
    if (hasConfigAccess(futureAllowedPages)) return false;
    var groups = getAccessGroups();
    return !DB.all("users").some(function (u) {
      if (!u.active) return false;
      var eff = u.groupId === groupId ? futureAllowedPages : effectiveAllowedPages(u, groups);
      return hasConfigAccess(eff);
    });
  }
  // Mesmas duas redes de segurança acima, um nível abaixo (abas dentro de
  // Configurações em vez do módulo inteiro): só importam quando a pessoa/
  // grupo ainda vai continuar com acesso a Configurações depois da
  // mudança — sem o módulo, a questão de qual aba nem existe.
  function wouldLeaveNoPermsTabAccess(userId, futureAllowedPages, futureAllowedConfigTabs) {
    if (!hasConfigAccess(futureAllowedPages)) return false;
    if (hasPermsTabAccess(futureAllowedConfigTabs)) return false;
    var groups = getAccessGroups();
    return !DB.all("users").some(function (other) {
      if (other.id === userId || !other.active) return false;
      var eff = effectiveAllowedPages(other, groups);
      if (!hasConfigAccess(eff)) return false;
      return hasPermsTabAccess(effectiveAllowedConfigTabs(other, groups));
    });
  }
  function groupEditWouldLeaveNoPermsTabAccess(groupId, futureAllowedPages, futureAllowedConfigTabs) {
    if (!hasConfigAccess(futureAllowedPages)) return false;
    if (hasPermsTabAccess(futureAllowedConfigTabs)) return false;
    var groups = getAccessGroups();
    return !DB.all("users").some(function (u) {
      if (!u.active) return false;
      var effPages = u.groupId === groupId ? futureAllowedPages : effectiveAllowedPages(u, groups);
      if (!hasConfigAccess(effPages)) return false;
      var effTabs = u.groupId === groupId ? futureAllowedConfigTabs : effectiveAllowedConfigTabs(u, groups);
      return hasPermsTabAccess(effTabs);
    });
  }

  var groupsSortState = { field: null, dir: "asc" };
  function renderGroups() {
    var list = getAccessGroups();
    var users = DB.all("users");
    var tbl = Utils.qs("#tbl-groups");
    if (!tbl) return;
    if (!list.length) {
      // emptyTable() sempre usa o estilo "fa-regular" (ver Utils.emptyTable em
      // utils.js) — fa-people-group só existe no estilo "solid" no Font
      // Awesome Free, então ficava sem ícone (glifo ausente). fa-object-group
      // tem versão regular e combina bem com "agrupamento de acessos".
      Utils.emptyTable(tbl, "fa-object-group", "Nenhum grupo de acesso cadastrado ainda");
      return;
    }
    var groupsGetters = {
      pages: function (g) { return (!g.allowedPages || !Array.isArray(g.allowedPages)) ? Infinity : g.allowedPages.length; },
      count: function (g) { return users.filter(function (u) { return u.groupId === g.id; }).length; }
    };
    list = Utils.sortBy(list, groupsSortState, groupsGetters);
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Grupo", "name", groupsSortState) +
      Utils.thSort("Telas liberadas", "pages", groupsSortState) +
      Utils.thSort("Acessos vinculados", "count", groupsSortState, { className: "text-right" }) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (g) {
        var count = users.filter(function (u) { return u.groupId === g.id; }).length;
        var pagesLabel = (!g.allowedPages || !Array.isArray(g.allowedPages)) ? "Acesso total" : (g.allowedPages.length + " tela(s)");
        return '<tr><td class="font-bold">' + Utils.escapeHtml(g.name) + '</td>' +
          '<td class="small text-muted">' + pagesLabel + (g.canApprove ? " · pode aprovar solicitações" : "") + '</td>' +
          '<td class="text-right">' + count + '</td>' +
          '<td><div class="flex gap-6"><button class="btn btn-icon btn-ghost" data-edit-group="' + g.id + '"><i class="fa-solid fa-pen"></i></button>' +
          '<button class="btn btn-icon btn-ghost" data-del-group="' + g.id + '"><i class="fa-solid fa-trash"></i></button></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, groupsSortState, renderGroups);
    Utils.qsa("[data-edit-group]", tbl).forEach(function (b) { b.addEventListener("click", function () { openGroupModal(b.getAttribute("data-edit-group")); }); });
    Utils.qsa("[data-del-group]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-group");
        var g = list.find(function (x) { return x.id === id; });
        var members = users.filter(function (u) { return u.groupId === id; });
        Modal.confirm({
          title: "Excluir grupo de acesso",
          message: (members.length ? ("Este grupo tem " + members.length + " acesso(s) vinculado(s). Eles não perdem as permissões que têm hoje — só deixam de estar vinculados ao grupo (o grupo deixa de existir, então não há mais o que cascatear). ") : "") + "Confirma a exclusão do grupo \"" + (g ? g.name : "") + "\"?",
          danger: true,
          onConfirm: function () {
            if (members.length) {
              DB.batch(function () { members.forEach(function (u) { DB.update("users", u.id, { groupId: null }); }); });
            }
            saveAccessGroups(function (current) { return current.filter(function (x) { return x.id !== id; }); });
            DB.log("Configurações", "Excluiu o grupo de acesso " + (g ? g.name : id) + (members.length ? (" (" + members.length + " acesso(s) desvinculado(s), sem alterar permissões)") : ""));
            Toast.show("Grupo excluído", "success");
            renderGroups(); renderUsers(); renderPerms();
          }
        });
      });
    });
  }

  function openGroupModal(id) {
    var list = getAccessGroups();
    var g = id ? list.find(function (x) { return x.id === id; }) : null;
    var items = permPageItems();
    var fullAccess = !g || !g.allowedPages || !Array.isArray(g.allowedPages);
    var body = '<div class="form-grid"><div class="form-field full"><label>Nome do Grupo</label><input type="text" id="grp-name" value="' + (g ? Utils.escapeHtml(g.name) : "") + '"></div></div>' +
      '<label class="flex items-center gap-8 mb-16 mt-16">' +
      '<input type="checkbox" id="grp-full-access"' + (fullAccess ? " checked" : "") + '>' +
      '<span><strong>Acesso total</strong> — quem estiver neste grupo pode abrir todas as telas do sistema, inclusive as que forem criadas mais adiante</span>' +
      '</label>' +
      '<label class="flex items-center gap-8 mb-16">' +
      '<input type="checkbox" id="grp-can-approve"' + (g && g.canApprove ? " checked" : "") + '>' +
      '<span><strong>Pode aprovar solicitações</strong> — quem estiver neste grupo aparece com os botões de aprovar/recusar na aba Aprovações</span>' +
      '</label>' +
      '<div id="grp-checklist" class="form-grid">' + items.map(function (it) {
        var checked = fullAccess || (g && g.allowedPages && g.allowedPages.indexOf(it.href) !== -1);
        var html = '<label class="flex items-center gap-8">' +
          '<input type="checkbox" class="grp-item-cb" value="' + it.href + '"' + (checked ? " checked" : "") + (fullAccess ? " disabled" : "") + '>' +
          '<span><i class="fa-solid ' + it.icon + '"></i> ' + Utils.escapeHtml(it.label) + '</span>' +
          '</label>';
        if (it.href === "configuracoes.html") html += configTabsBlockHtml("grp", g && g.allowedConfigTabs, fullAccess);
        return html;
      }).join("") + '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="grp-save">Salvar</button>';
    var box = Modal.open({ title: g ? "Editar Grupo de Acesso" : "Novo Grupo de Acesso", wide: true, bodyHtml: body, footHtml: foot });

    var fullCb = box.querySelector("#grp-full-access");
    var grpChecklist = box.querySelector("#grp-checklist");
    var grpCfgCb = grpChecklist.querySelector('.grp-item-cb[value="configuracoes.html"]');
    wireConfigTabsBlock(grpChecklist, "grp");
    if (grpCfgCb) grpCfgCb.addEventListener("change", function () { refreshConfigTabsVisibility(grpChecklist, "grp", grpCfgCb, fullCb); });
    refreshConfigTabsVisibility(grpChecklist, "grp", grpCfgCb, fullCb);

    fullCb.addEventListener("change", function () {
      Utils.qsa(".grp-item-cb", box).forEach(function (cb) {
        cb.disabled = fullCb.checked;
        cb.checked = fullCb.checked;
      });
      refreshConfigTabsVisibility(grpChecklist, "grp", grpCfgCb, fullCb);
      syncConfigTabsDisabled(grpChecklist, "grp", fullCb.checked);
    });

    box.querySelector("#grp-save").addEventListener("click", function () {
      var name = box.querySelector("#grp-name").value.trim();
      if (!name) { Toast.show("Informe o nome do grupo", "danger"); return; }
      var dup = list.some(function (x) { return x.name.toLowerCase() === name.toLowerCase() && (!g || x.id !== g.id); });
      if (dup) { Toast.show("Já existe um grupo com este nome", "danger"); return; }

      var allowedPages = null;
      var allowedConfigTabs = null; // null = todas as abas de Configurações
      if (!fullCb.checked) {
        allowedPages = Utils.qsa(".grp-item-cb", box).filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });

        // Só olha o sub-checklist de abas quando "Acesso total" (o de cima)
        // está desligado — ver comentário equivalente em #btn-save-perms.
        var grpCfgTabsFullCb = box.querySelector(".grp-configtabs-full");
        if (grpCfgTabsFullCb && !grpCfgTabsFullCb.checked) {
          allowedConfigTabs = Utils.qsa(".grp-configtab-cb", box).filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
        }
      }
      var canApproveVal = box.querySelector("#grp-can-approve").checked;

      if (g && groupEditWouldLeaveNoConfigAccess(g.id, allowedPages)) {
        Toast.show("Não é possível salvar: nenhum acesso ativo ficaria com acesso a Configurações depois desta alteração (considerando quem está neste grupo).", "danger");
        return;
      }
      if (g && groupEditWouldLeaveNoPermsTabAccess(g.id, allowedPages, allowedConfigTabs)) {
        Toast.show("Não é possível salvar: nenhum acesso ativo ficaria com acesso à aba Permissões depois desta alteração (considerando quem está neste grupo).", "danger");
        return;
      }

      var members = g ? DB.all("users").filter(function (u) { return u.groupId === g.id; }) : [];
      if (g) {
        saveAccessGroups(function (current) { return current.map(function (x) { return x.id === g.id ? Object.assign({}, x, { name: name, allowedPages: allowedPages, allowedConfigTabs: allowedConfigTabs, canApprove: canApproveVal }) : x; }); });
        if (members.length) {
          DB.batch(function () { members.forEach(function (u) { DB.update("users", u.id, { allowedPages: allowedPages, allowedConfigTabs: allowedConfigTabs, canApprove: canApproveVal }); }); });
        }
        DB.log("Configurações", "Atualizou o grupo de acesso " + name + (members.length ? (" (" + members.length + " acesso(s) vinculado(s) atualizado(s) automaticamente)") : ""));
      } else {
        saveAccessGroups(function (current) { return current.concat([{ id: DB.uid("grp"), name: name, allowedPages: allowedPages, allowedConfigTabs: allowedConfigTabs, canApprove: canApproveVal }]); });
        DB.log("Configurações", "Criou o grupo de acesso " + name);
      }
      Modal.close();
      Toast.show("Grupo salvo", "success");
      renderGroups(); renderUsers(); renderPerms();

      var current = window.CurrentUser ? window.CurrentUser.get() : null;
      if (current && g && members.some(function (u) { return u.id === current.id; }) && !hasConfigAccess(allowedPages)) {
        Toast.show("Este grupo perdeu o acesso a esta tela — passará a valer na próxima vez que você abrir o sistema.", "info", 5000);
      }
    });
  }

  // ---------------- Services ----------------
  var srvSortState = { field: null, dir: "asc" };
  function renderSrv() {
    var list = DB.all("services").sort(function (a, b) { return String(a.group || "").localeCompare(String(b.group || "")) || String(a.name || "").localeCompare(String(b.name || "")); });
    list = Utils.sortBy(list, srvSortState);
    var tbl = Utils.qs("#tbl-srv");
    tbl.innerHTML = '<thead><tr>' +
      Utils.thSort("Serviço", "name", srvSortState) +
      Utils.thSort("Grupo", "group", srvSortState) +
      Utils.thSort("Preço", "price", srvSortState, { className: "text-right" }) +
      Utils.thSort("Duração", "durationMin", srvSortState, { className: "text-right" }) +
      '<th></th></tr></thead><tbody>' +
      list.map(function (s) {
        return '<tr><td class="font-bold">' + Utils.escapeHtml(s.name) + '</td><td><span class="chip">' + Utils.escapeHtml(s.group) + '</span></td>' +
          '<td class="text-right text-num">' + Utils.fmtMoney(s.price) + '</td><td class="text-right text-num">' + s.durationMin + ' min</td>' +
          '<td><div class="flex gap-6"><button class="btn btn-icon btn-ghost" data-edit-srv="' + s.id + '"><i class="fa-solid fa-pen"></i></button>' +
          '<button class="btn btn-icon btn-ghost" data-del-srv="' + s.id + '"><i class="fa-solid fa-trash"></i></button></div></td></tr>';
      }).join("") + '</tbody>';
    Utils.wireSortHeaders(tbl, srvSortState, renderSrv);
    Utils.qsa("[data-edit-srv]", tbl).forEach(function (b) { b.addEventListener("click", function () { openSrvModal(b.getAttribute("data-edit-srv")); }); });
    Utils.qsa("[data-del-srv]", tbl).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.getAttribute("data-del-srv");
        Modal.confirm({ title: "Excluir serviço", message: "Confirma a exclusão?", danger: true, onConfirm: function () {
          var srv = DB.get("services", id);
          DB.remove("services", id);
          if (srv) DB.log("Configurações", "Excluiu o serviço " + srv.name);
          Toast.show("Excluído", "success"); renderSrv();
        } });
      });
    });
  }
  function openSrvModal(id) {
    var s = id ? DB.get("services", id) : null;
    var categories = DB.all("categories").filter(function (c) { return c.type === "receita"; });
    // Lista de grupos de serviço do salão (alinhada com o catálogo real
    // importado em 30/08/2026 — antes eram só 4 grupos placeholder). Se um
    // serviço já cadastrado tiver um grupo fora dessa lista (ex.: um nome
    // digitado manualmente antes), ele é incluído também, para não sumir
    // do dropdown ao editar esse serviço.
    var groups = ["Cabelo", "Cílios", "Depilação", "Mãos e Pés", "Maquiagem", "Rosto", "Sobrancelha"];
    if (s && s.group && groups.indexOf(s.group) === -1) groups.push(s.group);
    var body = '<div class="form-grid">' +
      '<div class="form-field full"><label>Nome do Serviço</label><input type="text" id="srv-name" value="' + (s ? Utils.escapeHtml(s.name) : "") + '"></div>' +
      '<div class="form-field"><label>Grupo</label><select id="srv-group">' + groups.map(function (g) { return '<option value="' + g + '"' + (s && s.group === g ? " selected" : "") + '>' + g + '</option>'; }).join("") + '</select></div>' +
      '<div class="form-field"><label>Categoria de Receita</label><select id="srv-cat">' + categories.map(function (c) { return '<option value="' + c.id + '"' + (s && s.categoryId === c.id ? " selected" : "") + '>' + Utils.escapeHtml(c.name) + '</option>'; }).join("") + '</select></div>' +
      '<div class="form-field"><label>Preço (R$)</label><input type="text" id="srv-price"></div>' +
      '<div class="form-field"><label>Duração (min)</label><input type="number" id="srv-duration" value="' + (s ? s.durationMin : 30) + '"></div>' +
      '</div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="srv-save">Salvar</button>';
    var box = Modal.open({ title: s ? "Editar Serviço" : "Novo Serviço", bodyHtml: body, footHtml: foot });
    Utils.wireMoneyMask(box.querySelector("#srv-price"), s ? s.price : 0);
    box.querySelector("#srv-save").addEventListener("click", function () {
      var name = box.querySelector("#srv-name").value.trim();
      if (!name) { Toast.show("Informe o nome do serviço", "danger"); return; }
      var patch = {
        name: name, group: box.querySelector("#srv-group").value, categoryId: box.querySelector("#srv-cat").value,
        price: Utils.moneyMaskToFloat(box.querySelector("#srv-price")), durationMin: parseInt(box.querySelector("#srv-duration").value, 10) || 30
      };
      if (s) DB.update("services", s.id, patch); else DB.insert("services", patch);
      DB.log("Configurações", (s ? "Atualizou" : "Criou") + " o serviço " + name);
      Modal.close(); Toast.show("Serviço salvo", "success"); renderSrv();
    });
  }
})();
