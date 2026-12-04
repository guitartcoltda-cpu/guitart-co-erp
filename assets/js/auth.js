/* ============================================================
   Salão ERP — Autenticação (sessão local)
   Controle de acesso simples baseado nos usuários cadastrados em
   Configurações → Acessos. Isso NÃO é segurança real (é um app
   100% client-side, qualquer um com o DevTools aberto contorna),
   mas garante que toda ação do sistema fique corretamente
   atribuída a uma pessoa no Log de Atividade, e que os cadastros
   de acesso feitos em Configurações tenham efeito prático.
   ============================================================ */
(function (global) {
  "use strict";

  var SESSION_KEY = "salao_erp_session";

  // Bloqueia o "bfcache" do navegador (Back/Forward Cache): sem isso, ao
  // voltar para uma aba que ficou em segundo plano — muito comum no celular,
  // ao trocar de app e voltar, ou ao apertar "voltar" depois de sair — o
  // navegador pode reexibir a página exatamente como ficou congelada na
  // memória, com os dados/sessão de QUEM ESTAVA LOGADO ANTES, sem rodar o
  // JavaScript de novo. É esse o motivo mais provável do relato "depois de
  // entrar com um novo login preciso atualizar a página para funcionar":
  // um recarregamento forçado aqui garante que a página sempre reflete a
  // sessão/dados atuais assim que volta a ficar visível.
  //
  // 03/10/2026 — exceto na própria tela de login: lá não há sessão "de
  // outra pessoa" para esconder, e recarregar a tela de login ao voltar do
  // bfcache só apagava CPF/senha já digitados (no celular, trocar de app
  // para ver um código/mensagem e voltar fazia a tela "piscar" e limpar).
  window.addEventListener("pageshow", function (e) {
    if (e.persisted && !/login\.html/.test(location.pathname)) location.reload();
  });

  // 03/10/2026 — "Manter conectado neste aparelho". A sessão normal vive em
  // sessionStorage (some quando a aba fecha — e, no celular, o navegador
  // descarta abas em segundo plano o tempo todo, ou abre cada link do
  // WhatsApp numa aba nova sem sessão: daí o relato de ter que logar de
  // novo toda hora). Quando a pessoa marca "Manter conectado", uma cópia
  // da sessão (SÓ id/nome/cargo — nunca a senha) é guardada também no
  // localStorage e restaurada automaticamente em qualquer aba nova, até a
  // pessoa tocar em "Sair" (ou o acesso ser desativado/removido — o guard
  // abaixo continua revalidando a conta em toda página). A marcação em si
  // (REMEMBER_KEY) e o CPF digitado ficam lembrados para a próxima vez.
  var PERSIST_KEY = "salao_erp_session_persist";
  var REMEMBER_KEY = "salao_erp_remember";
  var REMEMBER_CPF_KEY = "salao_erp_remember_cpf";
  var PERSIST_MAX_AGE_MS = 15552000000; // 180 dias desde o último uso (igual ao <head> de cada página)

  function readPersisted() {
    try {
      var p = JSON.parse(localStorage.getItem(PERSIST_KEY) || "null");
      if (p && p.user && p.user.id && (Date.now() - (p.savedAt || 0)) < PERSIST_MAX_AGE_MS) return p;
    } catch (e) {}
    return null;
  }

  var ALWAYS_ALLOWED_PAGES = ["instalar.html"];
  var INVESTOR_BLOCKED_PAGES = ["configuracoes.html", "funcionarios.html", "ponto.html"];

  var CurrentUser = {
    get: function () {
      try {
        var raw = sessionStorage.getItem(SESSION_KEY);
        if (raw) return JSON.parse(raw);
      } catch (e) { return null; }
      // aba nova (ou sessionStorage descartado pelo navegador): tenta
      // restaurar a sessão guardada por "Manter conectado"
      var p = readPersisted();
      if (!p) return null;
      try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(p.user)); } catch (e) {}
      return p.user;
    },
    // opts.persist: true → também guarda no localStorage ("Manter
    // conectado"); false → apaga a cópia persistente; omitido → só
    // atualiza a cópia persistente se ela já existir (ex.: nome/cargo
    // editados por um admin).
    set: function (user, opts) {
      try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(user)); } catch (e) {}
      try {
        var persist = opts && typeof opts.persist === "boolean" ? opts.persist : !!readPersisted();
        if (persist) localStorage.setItem(PERSIST_KEY, JSON.stringify({ user: user, savedAt: Date.now() }));
        else localStorage.removeItem(PERSIST_KEY);
      } catch (e) {}
    },
    // renova o "prazo de validade" da sessão persistente a cada uso
    touch: function () {
      var p = readPersisted();
      if (p) { try { localStorage.setItem(PERSIST_KEY, JSON.stringify({ user: p.user, savedAt: Date.now() })); } catch (e) {} }
    },
    logout: function () {
      try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
      try { localStorage.removeItem(PERSIST_KEY); } catch (e) {}
    },
    // preferência "Manter conectado" (a marcação, não a sessão) e CPF lembrado
    getRemember: function () {
      try { return localStorage.getItem(REMEMBER_KEY) === "1"; } catch (e) { return false; }
    },
    setRemember: function (on, cpfDigits) {
      try {
        localStorage.setItem(REMEMBER_KEY, on ? "1" : "0");
        if (on && cpfDigits) localStorage.setItem(REMEMBER_CPF_KEY, cpfDigits);
        else localStorage.removeItem(REMEMBER_CPF_KEY);
      } catch (e) {}
    },
    getRememberedCpf: function () {
      try { return localStorage.getItem(REMEMBER_CPF_KEY) || ""; } catch (e) { return ""; }
    },
    isLoginPage: function () {
      return /login\.html/.test(location.pathname);
    },

    // ---- Per-screen access control (Configurações → Permissões) ----
    // A user record may carry `allowedPages`: an array of page filenames
    // (e.g. ["index.html", "agenda.html"]) it may open. Missing/null/not-an-
    // array means "no restriction set" → full access. This is the
    // backward-compatible default so any account saved before this feature
    // existed (and the seeded admin) is never silently locked out. An
    // explicit empty array means "no screens granted".
    // Always reads the live DB record (not the cached session object) so a
    // permission change made by an admin takes effect on this user's very
    // next navigation, without waiting for them to log out/in.
    canAccess: function (pageFile) {
      var session = this.get();
      if (!session) return false;
      // Telas liberadas para qualquer usuário logado, fora do controle de Permissões
      // (hoje só "Instalar App": é só um guia de instalação, não lê nem grava dados).
      if (ALWAYS_ALLOWED_PAGES.indexOf(pageFile) !== -1) return true;
      // Perfil Investidor (04/12/2026): nunca abre Configurações/Acessos,
      // Funcionários (dados pessoais) nem Bater Ponto, mesmo se marcado.
      if (session.role === "Investidor" && INVESTOR_BLOCKED_PAGES.indexOf(pageFile) !== -1) return false;
      var dbUser = global.DB ? DB.get("users", session.id) : null;
      var allowed = dbUser ? dbUser.allowedPages : session.allowedPages;
      if (!allowed || !Array.isArray(allowed)) return true;
      return allowed.indexOf(pageFile) !== -1;
    },

    // First page (in the order it was saved) this user is allowed to open,
    // or null if the user has no restriction (full access) or has been
    // granted zero screens.
    firstAllowedPage: function (dbUser) {
      var allowed = dbUser && Array.isArray(dbUser.allowedPages) ? dbUser.allowedPages : null;
      var s = this.get();
      if (s && s.role === "Investidor") {
        var ok = (allowed || ["index.html"]).filter(function (p) { return INVESTOR_BLOCKED_PAGES.indexOf(p) === -1; });
        return ok.length ? ok[0] : null;
      }
      return allowed && allowed.length ? allowed[0] : null;
    }
  };

  // Guard: every page except login.html requires an active session. The
  // <head> of each page also has a tiny inline check that fires before the
  // page paints (avoids a flash of protected content); this one runs after
  // db.js loads and re-validates against the current user record, in case
  // the account was deactivated or edited elsewhere mid-session. It also
  // enforces per-screen permissions (allowedPages) — this runs synchronously
  // as soon as auth.js loads, before layout.js or the page's own script run,
  // so a disallowed page redirects away before rendering any content (same
  // "convenience, not real security" spirit documented in LEIA-ME.md — a
  // user with DevTools open can always bypass this).
  //
  // 26/09/2026 — CORREÇÃO (relato: "preencho CPF/senha certos no celular,
  // confirmo, e volta pra tela de login"): login.html valida CPF/senha
  // certinho (DB.findOne encontra o usuário) e redireciona para a página
  // pedida com um location.href — uma navegação de página inteira, não uma
  // troca de tela via JavaScript. Isso descarta o cache em memória do
  // db.js e reinicia bootstrapOnline() do zero NA PÁGINA SEGUINTE, que por
  // sua vez pode aproveitar um espelho local (IndexedDB) "fresco" (< 20s,
  // ver BOOT_CACHE_TTL_MS em db.js) em vez de buscar de novo no servidor —
  // uma otimização para não repetir a mesma busca a cada troca de tela.
  // Numa rede mais lenta/instável (comum em celular fora do wi-fi do
  // salão), esse espelho local pode não ter sido gravado a tempo ainda, ou
  // a nova busca de rede pode falhar — e o guard abaixo, ao não achar o
  // usuário no cache LOCAL desta aba, concluía (errado) que a conta não
  // existe/foi desativada, e derrubava a sessão que tinha acabado de logar
  // certinho — um loop de volta para o login. Corrigido: antes de desistir,
  // quando o usuário não é achado no cache local (não quando ele É achado
  // mas está marcado inativo — aí o dado local já é confiável), confirma
  // direto no servidor via DB.fetchFresh antes de decidir. Só desloga de
  // verdade se nem o servidor confirmar a conta.
  if (!CurrentUser.isLoginPage()) {
    // Aguarda o cache do DB estar pronto (a primeira busca no Supabase)
    // antes de revalidar a sessão — evita reprovar por engano um usuário
    // válido só porque os dados ainda não chegaram do servidor neste
    // carregamento de página.
    // Isso não reintroduz o "flash" de conteúdo protegido que esse guard
    // evita: layout.js e o script de cada tela também só desenham algo na
    // tela depois de DB.ready, então nada aparece antes dessa checagem.
    (global.DB ? DB.ready : Promise.resolve()).then(function () {
      var session = CurrentUser.get();
      if (!session) { goLogin(); return; }

      var dbUser = global.DB ? DB.get("users", session.id) : null;
      if (dbUser) {
        if (!dbUser.active) { goLogin(); return; }
        proceed(dbUser);
        return;
      }

      // Não achado no cache local desta aba — pode ser conta realmente
      // inexistente/apagada, OU (o caso mais comum na prática) o cache
      // local desta página simplesmente não sincronizou a tempo ainda.
      // Confirma direto no servidor antes de derrubar a sessão.
      //
      // 03/10/2026 — só derruba a sessão se o servidor RESPONDER que a
      // conta não existe/está inativa. Se não deu para falar com o servidor
      // (rede instável no celular), mantém a sessão: antes, qualquer falha
      // de rede aqui era tratada como "conta inexistente" e a pessoa era
      // jogada de volta para o login mesmo com tudo certo.
      if (global.DB && DB.hasRemote()) {
        DB.lookupUser(session.id).then(function (r) {
          if (r.status === "ok") proceed(r.user);
          else if (r.status === "unknown") proceed(null);
          else goLogin();
        });
      } else {
        goLogin();
      }

      function proceed(dbUser) {
        CurrentUser.touch();
        // 13/10/2026 — CORREÇÃO (relato: funcionária com acesso só a Bater Ponto/
        // Extrato caía numa tela do Dashboard vazia ao entrar pelo celular):
        // sem confirmação do servidor (rede ruim) o sistema seguia com a sessão
        // e PULAVA a checagem de telas liberadas. Agora a checagem sempre roda;
        // sem o cadastro do usuário, usa a lista de telas guardada na sessão
        // (gravada no login).
        if (!dbUser) { enforceAccess(null); return; }
        if (session.role !== dbUser.role || session.firstName !== dbUser.firstName || session.lastName !== dbUser.lastName) {
          // keep session display fields fresh if an admin edited this user
          session.role = dbUser.role; session.firstName = dbUser.firstName; session.lastName = dbUser.lastName;
          CurrentUser.set(session);
        }
        // mantém as telas liberadas da sessão em dia com o cadastro
        if (Array.isArray(dbUser.allowedPages)) {
          if (JSON.stringify(session.allowedPages) !== JSON.stringify(dbUser.allowedPages)) { session.allowedPages = dbUser.allowedPages; CurrentUser.set(session); }
        } else if (session.allowedPages) { delete session.allowedPages; CurrentUser.set(session); }
        enforceAccess(dbUser);
      }

      function enforceAccess(dbUser) {
        var hereFile = location.pathname.split("/").pop() || "index.html";
        if (!CurrentUser.canAccess(hereFile)) {
          var target = CurrentUser.firstAllowedPage(dbUser || { allowedPages: session.allowedPages });
          if (target && target !== hereFile) {
            location.replace(target);
          } else {
            // No allowed screen at all (admin unchecked everything for this
            // user) — nothing safe to redirect to, so send them back to the
            // login screen rather than risk a redirect loop.
            CurrentUser.logout();
            location.replace("login.html");
          }
        }
      }

      function goLogin() {
        CurrentUser.logout();
        var here = location.pathname.split("/").pop() || "index.html";
        location.replace("login.html?redirect=" + encodeURIComponent(here));
      }
    });
  }

  global.CurrentUser = CurrentUser;
})(window);
