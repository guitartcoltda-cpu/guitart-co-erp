/* ============================================================
   Salão ERP — Utilitários (formatação, toast, modal, helpers)
   ============================================================ */

(function (global) {
  "use strict";

  // Instâncias de Intl.* reaproveitadas entre chamadas (item 1 do plano de
  // otimização). new Intl.NumberFormat/DateTimeFormat(...) — que é o que
  // toLocaleString(...)/toLocaleDateString(...) fazem por baixo dos panos a
  // CADA chamada — tem um custo de criação não-trivial (parseia as opções,
  // resolve o locale). Essas funções são chamadas centenas de vezes por
  // render de tabela (uma vez por linha, por coluna de dinheiro/data), então
  // cachear as instâncias e só chamar .format() nelas evita recriar o
  // formatter do zero em cada célula. Comportamento de saída idêntico ao
  // toLocaleString equivalente — só a forma de obter o resultado muda.
  var _fmtMoneyBRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
  var _fmtNumberCache = {}; // uma instância por quantidade de casas decimais usada
  var _fmtDateBR = new Intl.DateTimeFormat("pt-BR");
  var _fmtTimeBR = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

  function numberFormatterFor(decimals) {
    var key = decimals || 0;
    var f = _fmtNumberCache[key];
    if (!f) {
      f = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: key, maximumFractionDigits: key });
      _fmtNumberCache[key] = f;
    }
    return f;
  }

  var Utils = {
    fmtMoney: function (value) {
      // Perfil Investidor: valores ocultos até um administrador liberar (ver Investor abaixo).
      if (Investor.isMasked()) return Investor.MASK;
      var n = Number(value) || 0;
      return _fmtMoneyBRL.format(n);
    },

    fmtNumber: function (value, decimals) {
      var n = Number(value) || 0;
      return numberFormatterFor(decimals).format(n);
    },

    fmtDate: function (isoDate) {
      if (!isoDate) return "-";
      var d = this.parseDate(isoDate);
      if (!d) return "-";
      return _fmtDateBR.format(d);
    },

    fmtDateTime: function (isoDate) {
      if (!isoDate) return "-";
      var d = new Date(isoDate);
      if (isNaN(d)) return "-";
      return _fmtDateBR.format(d) + " " + _fmtTimeBR.format(d);
    },

    // parses "YYYY-MM-DD" as local date to avoid TZ shifting issues
    parseDate: function (isoDate) {
      if (!isoDate) return null;
      var parts = String(isoDate).split("T")[0].split("-");
      if (parts.length !== 3) { var d2 = new Date(isoDate); return isNaN(d2) ? null : d2; }
      return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    },

    todayISO: function () {
      return this.toISODate(new Date());
    },

    toISODate: function (date) {
      var y = date.getFullYear();
      var m = String(date.getMonth() + 1).padStart(2, "0");
      var d = String(date.getDate()).padStart(2, "0");
      return y + "-" + m + "-" + d;
    },

    addDays: function (isoDate, days) {
      var d = this.parseDate(isoDate);
      d.setDate(d.getDate() + days);
      return this.toISODate(d);
    },

    // BUG CORRIGIDO (18/09/2026): `Date.setMonth` "estoura" para o mês
    // seguinte quando o dia atual não existe no mês de destino — ex.: 31 de
    // maio menos 3 meses deveria cair em fevereiro (28/29 dias), mas
    // `setMonth` sozinho pulava direto para 3 de março, sem avisar. Isso
    // fazia o DRE e o gráfico "Receita x Despesa" do Dashboard (que montam
    // os últimos N meses com `Utils.addMonths(hoje, -i)`) PULAREM o mês de
    // fevereiro inteiro (nenhuma receita/despesa daquele mês entrava no
    // total) e DUPLICAREM março (aparecia duas vezes na tabela/gráfico) —
    // sempre que "hoje" caísse num dia 29, 30 ou 31 e o mês N atrás fosse
    // mais curto. Mesma causa afetava o comparativo "mês anterior" dos
    // Alertas (podia incluir um dia do mês atual na base de comparação) e
    // os períodos prontos "3/6/12 meses" (PeriodFilter), encolhendo o
    // intervalo sem aviso. Corrigido: muda o mês com o dia travado em 1
    // (para nunca estourar SÓ por causa da troca de mês) e só depois
    // aplica o dia original, limitado ao último dia do mês de destino —
    // mesmo comportamento que outros sistemas de calendário usam para
    // "3 meses atrás" quando o dia não existe no mês de destino.
    addMonths: function (isoDate, months) {
      var d = this.parseDate(isoDate);
      var originalDay = d.getDate();
      d.setDate(1);
      d.setMonth(d.getMonth() + months);
      var lastDayOfTargetMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      d.setDate(Math.min(originalDay, lastDayOfTargetMonth));
      return this.toISODate(d);
    },

    monthLabel: function (isoDate) {
      var d = this.parseDate(isoDate);
      return d.toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(".", "");
    },

    monthKey: function (isoDate) {
      var s = String(isoDate).split("T")[0];
      return s.slice(0, 7); // YYYY-MM
    },

    daysBetween: function (isoA, isoB) {
      var a = this.parseDate(isoA), b = this.parseDate(isoB);
      return Math.round((b - a) / 86400000);
    },

    initials: function (name) {
      if (!name) return "?";
      var parts = name.trim().split(/\s+/);
      var first = parts[0] ? parts[0][0] : "";
      var last = parts.length > 1 ? parts[parts.length - 1][0] : "";
      return (first + last).toUpperCase();
    },

    escapeHtml: function (str) {
      if (str === null || str === undefined) return "";
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
    },

    // Renders an "empty state" message inside a <table> element (as a single
    // colspan row) instead of replacing tbl.parentElement.innerHTML. Doing the
    // latter destroys the <table id="..."> node itself, so any later
    // document.getElementById()/Utils.qs() lookup for that id returns null and
    // crashes the next render() call — this keeps the table node alive.
    emptyTable: function (tbl, iconClass, title, subtitle) {
      tbl.innerHTML = '<tbody><tr><td colspan="99"><div class="empty-state"><div class="es-icon"><i class="fa-regular ' + iconClass + '"></i></div>' +
        '<h4>' + this.escapeHtml(title) + '</h4>' +
        (subtitle ? '<p>' + this.escapeHtml(subtitle) + '</p>' : '') +
        '</div></td></tr></tbody>';
    },

    qs: function (sel, ctx) { return (ctx || document).querySelector(sel); },
    qsa: function (sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); },

    el: function (tag, attrs, children) {
      var e = document.createElement(tag);
      attrs = attrs || {};
      Object.keys(attrs).forEach(function (k) {
        if (k === "class") e.className = attrs[k];
        else if (k === "html") e.innerHTML = attrs[k];
        else if (k.indexOf("on") === 0 && typeof attrs[k] === "function") e.addEventListener(k.slice(2), attrs[k]);
        else e.setAttribute(k, attrs[k]);
      });
      (children || []).forEach(function (c) {
        if (typeof c === "string") e.appendChild(document.createTextNode(c));
        else if (c) e.appendChild(c);
      });
      return e;
    },

    debounce: function (fn, wait) {
      var t;
      return function () {
        var args = arguments, ctx = this;
        clearTimeout(t);
        t = setTimeout(function () { fn.apply(ctx, args); }, wait || 250);
      };
    },

    downloadFile: function (filename, content, mime) {
      if (Investor.isMasked()) {
        Toast.show("Para exportar, os valores precisam estar liberados por um administrador (toque no olho, no topo).", "warning", 5000);
        return;
      }
      var blob = new Blob([content], { type: mime || "text/plain;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    },

    slugify: function (str) {
      return String(str).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    },

    // simple CSV parser handling quoted fields and both , and ; delimiters
    parseCSV: function (text) {
      text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
      var lines = text.split("\n").filter(function (l) { return l.length > 0; });
      if (!lines.length) return { headers: [], rows: [] };
      var delim = lines[0].indexOf(";") > -1 && lines[0].indexOf(",") === -1 ? ";" : (lines[0].split(";").length > lines[0].split(",").length ? ";" : ",");

      function parseLine(line) {
        var out = [], cur = "", inQuotes = false;
        for (var i = 0; i < line.length; i++) {
          var ch = line[i];
          if (inQuotes) {
            if (ch === '"') {
              if (line[i + 1] === '"') { cur += '"'; i++; }
              else inQuotes = false;
            } else cur += ch;
          } else {
            if (ch === '"') inQuotes = true;
            else if (ch === delim) { out.push(cur); cur = ""; }
            else cur += ch;
          }
        }
        out.push(cur);
        return out.map(function (s) { return s.trim(); });
      }

      var headers = parseLine(lines[0]).map(function (h) { return h.toLowerCase(); });
      var rows = lines.slice(1).map(parseLine);
      return { headers: headers, rows: rows };
    },

    // formats a raw CPF string (11 digits) as "000.000.000-00"
    fmtCPF: function (cpf) {
      var digits = String(cpf || "").replace(/\D/g, "");
      if (digits.length !== 11) return cpf || "-";
      return digits.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
    },

    // strips formatting, returns only digits
    onlyDigits: function (str) {
      return String(str || "").replace(/\D/g, "");
    },

    // validates a Brazilian CPF using the standard check-digit algorithm.
    // Rejects obviously fake sequences (all same digit) too.
    isValidCPF: function (cpf) {
      var s = this.onlyDigits(cpf);
      if (s.length !== 11) return false;
      if (/^(\d)\1{10}$/.test(s)) return false;
      var sum = 0, i;
      for (i = 0; i < 9; i++) sum += parseInt(s[i], 10) * (10 - i);
      var d1 = (sum * 10) % 11;
      if (d1 === 10) d1 = 0;
      if (d1 !== parseInt(s[9], 10)) return false;
      sum = 0;
      for (i = 0; i < 10; i++) sum += parseInt(s[i], 10) * (11 - i);
      var d2 = (sum * 10) % 11;
      if (d2 === 10) d2 = 0;
      if (d2 !== parseInt(s[10], 10)) return false;
      return true;
    },

    // password rule for this system: minimum 6 digits, numbers only
    isValidPassword: function (pwd) {
      return /^[0-9]{6,}$/.test(String(pwd || ""));
    },

    // ---- Hash de senha (users.password) ----
    // Histórico: até 31/08/2026 toda senha de Acesso era gravada em texto
    // puro na tabela "users". A partir de agora, toda vez que uma senha é
    // DEFINIDA (login bem-sucedido de uma conta antiga, alteração pessoal,
    // reset por e-mail, cadastro/edição de Acesso pelo admin) ela passa a
    // ser gravada com hash SHA-256 (Web Crypto API, nativa do navegador —
    // sem precisar de biblioteca externa nem de backend). Formato salvo:
    // "sha256:" + 64 caracteres hex. Contas que ainda não passaram por
    // nenhuma dessas ações continuam com a senha em texto puro até lá —
    // verifyPassword() aceita comparar com as duas formas, então login
    // continua funcionando normalmente enquanto a migração acontece sozinha,
    // aos poucos, sem precisar de uma migração em massa nem travar ninguém.
    isHashedPassword: function (stored) {
      return typeof stored === "string" && stored.indexOf("sha256:") === 0;
    },
    hashPassword: function (plain) {
      var data = new TextEncoder().encode(String(plain == null ? "" : plain));
      return crypto.subtle.digest("SHA-256", data).then(function (buf) {
        var bytes = new Uint8Array(buf);
        var hex = "";
        for (var i = 0; i < bytes.length; i++) {
          var h = bytes[i].toString(16);
          hex += h.length === 1 ? "0" + h : h;
        }
        return "sha256:" + hex;
      });
    },
    // Resolve com true/false. Sempre assíncrono (mesmo para senha antiga em
    // texto puro) para que quem chama não precise ramificar entre os dois
    // formatos — só usar .then() de qualquer jeito.
    verifyPassword: function (plain, stored) {
      if (this.isHashedPassword(stored)) {
        return this.hashPassword(plain).then(function (h) { return h === stored; });
      }
      return Promise.resolve(String(plain == null ? "" : plain) === String(stored || ""));
    },

    // Regra do sistema: todo telefone cadastrado precisa incluir o DDD.
    // Um celular brasileiro com DDD tem 11 dígitos (DDD + 9 + 8 dígitos);
    // ainda aceitamos 10 (DDD + fixo/celular antigo de 8 dígitos) para não
    // travar cadastros de linha fixa. Rejeita sequências óbvias (mesmo
    // dígito repetido) e qualquer coisa com menos de 10 dígitos, que é o
    // erro mais comum (número sem DDD).
    isValidPhoneBR: function (phone) {
      var s = this.onlyDigits(phone);
      if (s.length !== 10 && s.length !== 11) return false;
      if (/^(\d)\1+$/.test(s)) return false;
      var ddd = parseInt(s.slice(0, 2), 10);
      if (ddd < 11 || ddd > 99) return false;
      return true;
    },

    // Trava de caracteres do campo de telefone — mesmo espírito da máscara
    // que o campo de CPF já tinha, mas até agora faltava aqui. Formata
    // "(11) 98765-4321" à medida que a pessoa digita e limita a 11 dígitos
    // (DDD + celular), impedindo que sobre lixo/tamanho errado salvo no
    // cadastro — é exatamente esse tipo de número mal formado que fazia o
    // robô de notificações por WhatsApp falhar ao montar o link wa.me.
    wirePhoneMask: function (input) {
      if (!input) return;
      input.setAttribute("maxlength", "15"); // tamanho de "(11) 98765-4321"
      input.addEventListener("input", function (e) {
        var digits = Utils.onlyDigits(e.target.value).slice(0, 11);
        var out = "";
        if (digits.length === 0) out = "";
        else if (digits.length <= 2) out = "(" + digits;
        else if (digits.length <= 6) out = "(" + digits.slice(0, 2) + ") " + digits.slice(2);
        else if (digits.length <= 10) out = "(" + digits.slice(0, 2) + ") " + digits.slice(2, 6) + "-" + digits.slice(6);
        else out = "(" + digits.slice(0, 2) + ") " + digits.slice(2, 7) + "-" + digits.slice(7);
        e.target.value = out;
      });
    },

    // Máscara de hora "HH:MM" (08/10/2026 — jornada de trabalho em
    // Funcionários): ao começar a digitar números o campo já vira hora, a
    // pontuação ":" é inserida sozinha (digitar "0940" forma "09:40") e
    // qualquer hora/minuto válido é aceito (00:00 a 23:59) — inclusive
    // horários quebrados como 09:40 ou 17:25, não só múltiplos de 30.
    // Digitar só "9" vira "09" (hora com 2 dígitos); horas acima de 23 e
    // minutos acima de 59 são ajustados para o máximo válido. Ao sair do
    // campo, "9" vira "09:00", "093" vira "09:30" etc. Usar
    // `Utils.timeToMin(valor)` para ler o valor (null se vazio/incompleto).
    wireTimeMask: function (input) {
      if (!input) return;
      input.setAttribute("maxlength", "5");
      input.setAttribute("inputmode", "numeric");
      input.setAttribute("autocomplete", "off");
      if (!input.getAttribute("placeholder")) input.setAttribute("placeholder", "00:00");
      function build(raw) {
        var d = Utils.onlyDigits(raw).slice(0, 4);
        if (d.length >= 1 && d.charAt(0) > "2") d = "0" + d;           // "9" → "09"
        if (d.length >= 2 && d.charAt(0) === "2" && d.charAt(1) > "3") d = "23" + d.slice(2); // hora máx. 23
        if (d.length >= 3 && d.charAt(2) > "5") d = d.slice(0, 2) + "5" + d.slice(3);         // minuto máx. 59
        d = d.slice(0, 4);
        return d.length >= 3 ? d.slice(0, 2) + ":" + d.slice(2) : d;
      }
      input.addEventListener("input", function (e) { e.target.value = build(e.target.value); });
      input.addEventListener("blur", function (e) {
        var d = Utils.onlyDigits(e.target.value);
        if (!d) { e.target.value = ""; return; }
        var v = build(e.target.value);
        var digits = Utils.onlyDigits(v);
        if (digits.length <= 2) digits = digits.padStart(2, "0") + "00";           // "09" → "09:00"
        else if (digits.length === 3) digits = digits + "0";                        // "09:4" → "09:40"
        e.target.value = digits.slice(0, 2) + ":" + digits.slice(2, 4);
      });
    },

    // "09:40" → 580 (minutos desde 00:00); null se vazio, incompleto ou inválido.
    timeToMin: function (value) {
      var m = String(value == null ? "" : value).trim().match(/^(\d{2}):(\d{2})$/);
      if (!m) return null;
      var h = Number(m[1]), min = Number(m[2]);
      return h > 23 || min > 59 ? null : h * 60 + min;
    },

    // Máscara de valor em reais (campos "... (R$)" do sistema): o campo
    // vira um <input type="text">, e cada dígito digitado entra pela
    // direita como centavo — igual ao padrão usado em apps de banco/
    // pagamento no Brasil (ex.: digitar "180000" forma "1.800,00" aos
    // poucos, dígito a dígito). Evita qualquer ambiguidade de onde fica a
    // vírgula/ponto: como só dígitos digitados pelo usuário contam (a
    // pontuação inserida pela própria máscara é sempre descartada e
    // reconstruída do zero a cada tecla), não há como o valor sair errado
    // por causa da posição do cursor.
    // `initialValue` (opcional): número já salvo (ex.: 1800) para deixar o
    // campo pré-preenchido e formatado ao abrir um cadastro existente.
    wireMoneyMask: function (input, initialValue) {
      if (!input) return;
      Utils.wireMoneyMaskListener(input);
      Utils.setMoneyMaskValue(input, initialValue);
    },

    // Só anexa o comportamento de digitação (attrs + listener), sem mexer
    // no value atual do campo — usar quando o HTML já foi montado com o
    // value já formatado (ex.: linha de item dinâmica recriada a partir de
    // um array em memória cujos valores já estão no formato "1.800,00").
    wireMoneyMaskListener: function (input) {
      if (!input) return;
      function centsFromDigits(raw) {
        var d = String(raw || "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
        return d ? parseInt(d, 10) : 0;
      }
      function fmt(cents) {
        return (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      input.setAttribute("type", "text");
      input.setAttribute("inputmode", "numeric");
      input.setAttribute("autocomplete", "off");
      input.setAttribute("placeholder", "0,00");
      input.addEventListener("input", function () {
        var cents = centsFromDigits(input.value);
        input.value = cents ? fmt(cents) : "";
      });
    },

    // Retorna a string formatada (ex.: "1.800,00", sem "R$") equivalente ao
    // que wireMoneyMask deixaria no campo — usar ao montar HTML de
    // formulário (value="...") para uma lista de linhas dinâmica, já que
    // nesses casos ainda não existe um <input> no DOM para chamar
    // setMoneyMaskValue.
    moneyMaskValueStr: function (value) {
      var n = Number(value);
      return n ? (Math.round(n * 100) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "";
    },

    // Formata e escreve um número (em reais) num campo já convertido por
    // wireMoneyMask, sem reanexar o listener — usar para atualizar o campo
    // programaticamente (ex.: valor calculado automaticamente a partir de
    // outro campo).
    setMoneyMaskValue: function (input, value) {
      if (!input) return;
      input.value = Utils.moneyMaskValueStr(value);
    },

    // Converte a string formatada por wireMoneyMask (ex.: "1.800,00") de
    // volta para número — usar quando o valor já foi lido do DOM antes (ex.:
    // guardado num array de itens em memória), e não há mais o <input> à
    // mão para chamar moneyMaskToFloat.
    parseMoneyMaskStr: function (str) {
      var d = String(str || "").replace(/\D/g, "");
      return d ? parseInt(d, 10) / 100 : 0;
    },

    // Lê de volta o número (em reais, com decimais) de um campo com
    // wireMoneyMask aplicado — usar isso ao salvar, no lugar de
    // parseFloat(input.value).
    moneyMaskToFloat: function (input) {
      if (!input) return 0;
      return Utils.parseMoneyMaskStr(input.value);
    },

    // Formata um telefone já validado (10 ou 11 dígitos) como
    // "(11) 98765-4321" / "(11) 3456-7890", para exibição.
    fmtPhoneBR: function (phone) {
      var s = this.onlyDigits(phone);
      if (s.length === 11) return s.replace(/(\d{2})(\d{5})(\d{4})/, "($1) $2-$3");
      if (s.length === 10) return s.replace(/(\d{2})(\d{4})(\d{4})/, "($1) $2-$3");
      return phone || "";
    },

    // parses numbers like "1.234,56" or "1234.56" or "-45,00"
    parseMoneyStr: function (str) {
      if (typeof str === "number") return str;
      if (!str) return 0;
      str = String(str).trim().replace(/[R$\s]/g, "");
      var neg = false;
      if (/^\(.*\)$/.test(str)) { neg = true; str = str.replace(/[()]/g, ""); }
      if (str.indexOf(",") > -1 && str.indexOf(".") > -1) {
        if (str.lastIndexOf(",") > str.lastIndexOf(".")) str = str.replace(/\./g, "").replace(",", ".");
        else str = str.replace(/,/g, "");
      } else if (str.indexOf(",") > -1) {
        str = str.replace(/\./g, "").replace(",", ".");
      }
      var n = parseFloat(str);
      if (isNaN(n)) return 0;
      return neg ? -Math.abs(n) : n;
    },

    // Verdadeiro quando a forma de pagamento gravada no agendamento
    // (appt.paymentMethod) está cadastrada como "Parceria" em Configurações
    // → Formas de Pagamento (isParceria:true) — usado por comissoes.js e
    // extrato-comissao.js para excluir esses atendimentos do cálculo normal
    // de comissão (ver INCIDENTE 19/09/2026: um atendimento de Parceria
    // tinha sido contabilizado como comissão normal e efetivamente pago a
    // um profissional). Parceria nunca gera comissão nem receita — ver
    // parceriaCostTotal em computeRows()/computeForEmployeeCurrent().
    isParceriaAppt: function (appt) {
      // 19/11/2026: a conclusão passa a gravar se foi Parceria NAQUELE momento
      // (appt.parceriaAtClose) — mudar ou apagar a forma de pagamento depois
      // não muda mais o que já foi fechado. Atendimentos antigos (sem o campo)
      // continuam consultando o cadastro da forma de pagamento.
      if (appt && typeof appt.parceriaAtClose === "boolean") return appt.parceriaAtClose;
      if (!appt || !appt.paymentMethod) return false;
      if (!window.DB || !DB.getPaymentMethods) return false;
      var pm = DB.getPaymentMethods().find(function (p) { return p.name === appt.paymentMethod; });
      return !!(pm && pm.isParceria);
    },

    // Lista de opções de um <select> de edição que SEMPRE inclui o valor atual
    // do registro (19/11/2026) — sem isso, um valor fora da lista fixa fazia o
    // navegador selecionar a 1ª opção e o "Salvar" gravava essa no lugar.
    withCurrentOption: function (options, current) {
      var list = (options || []).slice();
      if (current && list.indexOf(current) === -1) list.unshift(current);
      return list;
    },

    // ATENDIMENTO CONCLUÍDO TRAVADO (19/11/2026, pedido do João): depois de
    // concluído, um atendimento só pode ser alterado por usuário "master" —
    // perfil Administrador ou Desenvolvedor (mesmo critério da Gestão de
    // Ponto, ver canManage em ponto-gestao.js). Motivo: alterações em
    // atendimentos já fechados estavam confundindo o fechamento de comissão.
    MASTER_ROLES: ["Administrador", "Desenvolvedor"],
    isMasterUser: function () {
      var u = global.CurrentUser && global.CurrentUser.get ? global.CurrentUser.get() : null;
      return !!(u && Utils.MASTER_ROLES.indexOf(u.role) !== -1);
    },
    // Verdadeiro quando o atendimento está concluído e quem está logado NÃO é
    // master — nesse caso nada nele pode ser alterado (editar, excluir,
    // lançar insumo, aprovar alteração).
    apptConcludedLocked: function (appt) {
      return !!(appt && appt.status === "concluido" && !Utils.isMasterUser());
    },
    CONCLUDED_LOCK_MSG: "Atendimento concluído: bloqueado para alterações. Somente usuário master (Administrador) pode alterar.",
    // ================= LIVRO-RAZÃO DE COMISSÃO (19/11/2026) =================
    // Pedido do João: "fechou a comissão, pagou os profissionais, pronto" — um
    // item que já entrou num pagamento aparece como PAGO em qualquer filtro e
    // nunca mais entra num cálculo novo. Antes, "Pago" era somado por PERÍODO
    // (o intervalo do pagamento tinha de caber no filtro), então trocar o filtro
    // (semana que cruza o mês, intervalo parcial) fazia atendimentos já pagos
    // voltarem a aparecer "A Pagar" — e podiam ser pagos de novo.
    //
    // Agora cada comissão é um ITEM com chave própria:
    //   am:<atendimento>  comissão do profissional principal (+)
    //   par:<atendimento> desconto de Parceria do profissional principal (−)
    //   as:<atendimento>  comissão do assistente (+)
    //   tip:<lançamento>  gorjeta repassada (+)
    //   bon:<lançamento>  comissionamento esporádico (+ ou −)
    //   con:<consumo>     parte do profissional no consumo de insumos (−)
    // e cada pagamento QUITA itens:
    //   - pagamentos novos gravam a lista exata (t.commissionItems = [{key, amount}]);
    //     o valor quitado vira o valor definitivo do item (não é recalculado);
    //   - pagamentos antigos (sem lista) FECHAM todos os itens do profissional
    //     dentro do período deles (relatedRangeStart..End, ou o mês relatedMonth)
    //     que ainda não estavam fechados. Se o valor pago passou do valor dos
    //     itens, a sobra vira "pago sem item" (sinal de pagamento em
    //     duplicidade); se ficou abaixo, a diferença é listada para conferência
    //     — nos dois casos na Auditoria do Comissionamento.
    commissionCategoryId: function () {
      var c = global.DB && DB.findOne ? DB.findOne("categories", function (x) { return x.name === "Comissões"; }) : null;
      return c ? c.id : null;
    },
    isCommissionPayment: function (t, catId) {
      return !!(t && t.type === "despesa" && t.employeeId && t.categoryId && t.categoryId === (catId || Utils.commissionCategoryId()));
    },
    // Todos os itens de comissão (de todos os profissionais, de todas as datas).
    // ------------------------------------------------------------------
    // SALA ALUGADA (28/12/2026, pedido do João — caso da Catarina): o
    // profissional locatário (employee.renter) paga um aluguel mensal pela
    // sala e fica com 100% dos próprios atendimentos. Ele usa a agenda, mas
    // os atendimentos NÃO são receita do salão e NÃO geram comissão. A única
    // receita do salão com ele é o aluguel (transactions.renterEmployeeId).
    // ------------------------------------------------------------------
    isRenter: function (emp) {
      if (typeof emp === "string") emp = global.DB && DB.get ? DB.get("employees", emp) : null;
      return !!(emp && emp.renter);
    },
    isRenterAppt: function (a) { return !!(a && a.employeeId && Utils.isRenter(a.employeeId)); },

    // ------------------------------------------------------------------
    // ATENDIMENTO CONCLUÍDO COM ATRASO (29/12/2026, decisão do João): se o
    // período do atendimento já foi pago ao profissional, a comissão entra no
    // FECHAMENTO EM ABERTO (dia da conclusão), e não na data antiga — nos
    // pagamentos antigos, gravados só pelo período, ela contaria como paga e o
    // profissional não receberia. Fica gravado em appointment.commissionDate;
    // data do atendimento, receita e fechamentos pagos não mudam. Gorjeta,
    // consumo e taxa do mesmo atendimento acompanham.
    // ------------------------------------------------------------------
    commDate: function (a) {
      return a && a.commissionDate && a.date && a.commissionDate > a.date ? a.commissionDate : (a ? a.date : null);
    },
    // Data de comissão de um registro ligado a um atendimento (gorjeta, consumo).
    linkedCommDate: function (rec) {
      if (!rec || !rec.appointmentId || !rec.date) return rec ? rec.date : null;
      Utils._patchDbForLedger();
      if (!Utils._lateApptCache) {
        var m = {};
        DB.all("appointments").forEach(function (a) { if (a.commissionDate && Utils.commDate(a) !== a.date) m[a.id] = a.commissionDate; });
        Utils._lateApptCache = m;
        setTimeout(function () { Utils._lateApptCache = null; }, 0);
      }
      var d = Utils._lateApptCache[rec.appointmentId];
      return d && d > rec.date ? d : rec.date;
    },
    lateNoteText: function (a) { return Utils.commDate(a) !== (a || {}).date && a ? "concluído em " + Utils.fmtDate(a.commissionDate) : ""; },
    lateNoteHtml: function (a) {
      var t = Utils.lateNoteText(a);
      return t ? '<div class="small text-muted" title="O período deste atendimento já estava pago; a comissão entrou neste fechamento.">' + t + '</div>' : "";
    },
    // Na conclusão: devolve o dia de hoje quando o período do atendimento já
    // foi pago ao profissional ou ao assistente; senão null (vale a data normal).
    lateCommissionDate: function (appt) {
      var today = Utils.todayISO();
      if (!appt || !appt.date || appt.date >= today || appt.commissionDate || Utils.isRenterAppt(appt)) return null;
      // já tinha sido concluído antes (pode já ter sido pago): não muda de lugar
      if (DB.all("transactions").some(function (t) { return t.appointmentId === appt.id && t.type === "receita" && !t.isDeposit; })) return null;
      if (DB.voidedTransactions && DB.voidedTransactions().some(function (t) { return t.appointmentId === appt.id; })) return null;
      var L = Utils.commissionLedger();
      var ids = [appt.employeeId, appt.assistantId].filter(Boolean);
      var paid = L.payments.some(function (t) {
        if (ids.indexOf(t.employeeId) === -1) return false;
        var cov = Utils.commissionPaymentCoverage(t);
        return !!cov && cov.end >= appt.date;
      }) || ids.some(function (id) { return (L.byEmp[id] || []).some(function (it) { return it.closed && it.date >= appt.date; }); });
      return paid ? today : null;
    },

    commissionItems: function () {
      var round2 = function (n) { return Math.round(n * 100) / 100; };
      var items = [];
      if (!global.DB || !DB.all) return items;
      var emps = {};
      DB.all("employees").forEach(function (e) { emps[e.id] = e; });
      function push(key, kind, emp, date, amount, ref) {
        amount = round2(Number(amount) || 0);
        if (!emp || !date || Math.abs(amount) < 0.005) return;
        items.push({ key: key, kind: kind, employeeId: emp, date: date, amount: amount, ref: ref });
      }
      DB.all("appointments").forEach(function (a) {
        if (a.status !== "concluido" || !a.date) return;
        var split = Utils.apptCommissionSplit(a, emps[a.employeeId]);
        var cd = Utils.commDate(a);
        // sala alugada: nada a pagar ao locatário (só ao assistente do salão, se houver)
        if (Utils.isRenter(emps[a.employeeId])) { if (a.assistantId) push("as:" + a.id, "as", a.assistantId, cd, split.assistantCommission, a); return; }
        if (Utils.isParceriaAppt(a)) { push("par:" + a.id, "par", a.employeeId, cd, -split.mainCommission, a); return; }
        push("am:" + a.id, "am", a.employeeId, cd, split.mainCommission, a);
        if (a.assistantId) push("as:" + a.id, "as", a.assistantId, cd, split.assistantCommission, a);
      });
      DB.all("transactions").forEach(function (t) {
        if (t.isTip && t.employeeId && !Utils.isRenter(emps[t.employeeId]) && Utils.linkedCommDate(t) >= Utils.TIP_COMMISSION_START) push("tip:" + t.id, "tip", t.employeeId, Utils.linkedCommDate(t), t.amount, t);
      });
      DB.all("commissionBonuses").forEach(function (b) {
        push("bon:" + b.id, "bon", b.employeeId, b.date || (b.month ? b.month + "-01" : null), b.amount, b);
      });
      DB.all("productConsumptions").forEach(function (c) {
        if (Utils.isRenter(emps[c.employeeId])) return;
        push("con:" + c.id, "con", c.employeeId, Utils.linkedCommDate(c), -(Number(c.employeeShare) || 0), c);
      });
      // 16/12/2026: parte do profissional nas taxas de maquininha (desconto).
      Utils.machineFeeShareItems(emps).forEach(function (f) {
        push("tax:" + f.txn.id, "tax", f.employeeId, f.date, -f.amount, f);
      });
      return items;
    },

    // ------------------------------------------------------------------
    // TAXAS DE MAQUININHA (16/12/2026, pedido do João)
    // - Maquininha de cada venda: a gravada no lançamento (cardMachineId);
    //   sem ela, a do DIA DA SEMANA (settings.cardMachineSchedule =
    //   { from, days: { "2": idMaq, ... } } — ex.: InfinitePay ter–qui,
    //   PagBank sex–sáb), valendo a partir de `from`.
    // - Taxa: Pix (feePixPercent), Débito (feeDebitPercent), Crédito (à vista
    //   ou a parcela da Tabela de Parcelamento) + outras taxas. Sem taxa
    //   quando o cliente pagou a taxa (feePaidBy "cliente") ou em
    //   dinheiro/parceria/pacote.
    // - Desconto na comissão: employee.machineFeeShare = { percent, from }
    //   (ex.: Francisco, 60% a partir de 12/12/2026) — a parte do profissional
    //   nas taxas das vendas dos atendimentos DELE (não entra gorjeta nem
    //   venda de produto). O restante fica com o salão.
    // ------------------------------------------------------------------
    cardMachineSchedule: function () {
      var s = global.DB && DB.getSettings ? (DB.getSettings() || {}).cardMachineSchedule : null;
      return s && s.days ? s : null;
    },
    machineForTxn: function (t) {
      if (!t || !global.DB) return null;
      if (t.cardMachineId) { var m0 = DB.get("cardMachines", t.cardMachineId); if (m0) return m0; }
      var sc = Utils.cardMachineSchedule();
      if (!sc || !t.date || (sc.from && t.date < sc.from)) return null;
      var wd = new Date(t.date + "T12:00:00").getDay();
      var id = sc.days[String(wd)];
      return id ? DB.get("cardMachines", id) : null;
    },
    // TAXA COM DATA (29/12/2026): quando a operadora muda as taxas, as antigas
    // ficam em m.ratesHistory = [{ until, ...taxas }] e continuam valendo para
    // as vendas até `until`; as do cadastro valem dali em diante. Assim uma
    // tabela nova não altera meses já fechados.
    MACHINE_RATE_FIELDS: ["feeDebitPercent", "feeCreditPercent", "feePixPercent", "otherTaxesPercent", "installmentFeesCredit"],
    machineRatesAt: function (m, dateIso) {
      if (!m || !dateIso || !Array.isArray(m.ratesHistory) || !m.ratesHistory.length) return m;
      var h = m.ratesHistory.filter(function (x) { return x && x.until && dateIso <= x.until; }).sort(function (a, b) { return a.until.localeCompare(b.until); })[0];
      return h ? Object.assign({}, m, h) : m;
    },
    // Desde quando valem as taxas atuais do cadastro ("" = desde sempre).
    machineRatesSince: function (m) {
      var last = ((m && m.ratesHistory) || []).reduce(function (x, h) { return h.until > x ? h.until : x; }, "");
      return last ? Utils.addDays(last, 1) : "";
    },
    // Histórico depois de gravar taxas novas valendo a partir de `from`.
    machineHistoryWith: function (m, from) {
      var until = Utils.addDays(from, -1), prev = Utils.machineRatesAt(m, until), h = { until: until };
      Utils.MACHINE_RATE_FIELDS.forEach(function (k) { h[k] = k === "installmentFeesCredit" ? Object.assign({}, prev[k] || {}) : (Number(prev[k]) || 0); });
      return ((m && m.ratesHistory) || []).filter(function (x) { return x.until < until; }).concat([h]);
    },
    machineRatePercent: function (t, m) {
      if (!t || !m || t.feePaidBy === "cliente") return 0;
      m = Utils.machineRatesAt(m, t.date);
      var num = function (v) { var n = Number(v); return isFinite(n) ? n : 0; };
      var other = num(m.otherTaxesPercent);
      if (t.paymentMethod === "Pix") return num(m.feePixPercent);
      if (t.paymentMethod === "Cartão de Débito") return num(m.feeDebitPercent) + other;
      if (t.paymentMethod === "Cartão de Crédito") {
        var n = Number(t.installments) || 1;
        var table = m.installmentFeesCredit || {};
        var v = n > 1 ? table[String(n)] : undefined;
        return ((v !== undefined && v !== null && v !== "") ? num(v) : num(m.feeCreditPercent)) + other;
      }
      return 0;
    },
    // { machine, rate, fee } de um lançamento de receita.
    machineFeeOf: function (t) {
      var m = Utils.machineForTxn(t);
      var rate = Utils.machineRatePercent(t, m);
      return { machine: m, rate: rate, fee: Math.round((Number(t.amount) || 0) * rate) / 100 };
    },
    machineFeeSharePercent: function (emp, dateIso) {
      var cfg = emp && emp.machineFeeShare;
      if (!cfg || !(Number(cfg.percent) > 0)) return 0;
      if (cfg.from && dateIso && dateIso < cfg.from) return 0;
      return Math.min(100, Number(cfg.percent));
    },
    // Itens de desconto (um por lançamento de receita) de quem tem
    // machineFeeShare. Data do item = data do ATENDIMENTO (entra no mesmo
    // fechamento do serviço). `emps` opcional (mapa id → funcionário).
    machineFeeShareItems: function (emps) {
      var out = [];
      if (!global.DB || !DB.all) return out;
      if (!emps) { emps = {}; DB.all("employees").forEach(function (e) { emps[e.id] = e; }); }
      var sharers = Object.keys(emps).filter(function (id) { return emps[id] && emps[id].machineFeeShare && Number(emps[id].machineFeeShare.percent) > 0; });
      if (!sharers.length) return out;
      var appts = {};
      DB.all("appointments").forEach(function (a) { if (a.status === "concluido" && sharers.indexOf(a.employeeId) !== -1) appts[a.id] = a; });
      DB.all("transactions").forEach(function (t) {
        if (t.type !== "receita" || !t.appointmentId || t.isTip || t.productId) return;
        var a = appts[t.appointmentId];
        if (!a || Utils.isParceriaAppt(a)) return;
        var emp = emps[a.employeeId];
        if (Utils.isRenter(emp)) return;
        var pct = Utils.machineFeeSharePercent(emp, a.date);
        if (!pct) return;
        var f = Utils.machineFeeOf(t);
        if (!(f.fee > 0)) return;
        var amount = Math.round(f.fee * pct) / 100;
        out.push({ employeeId: a.employeeId, date: Utils.commDate(a), txn: t, appt: a, machine: f.machine, rate: f.rate, fee: f.fee, percent: pct, amount: amount });
      });
      return out;
    },
    machineFeeShareForRange: function (employeeId, range) {
      var items = Utils.machineFeeShareItems().filter(function (f) { return f.employeeId === employeeId && f.date >= range.start && f.date <= range.end; })
        .sort(function (a, b) { return a.date.localeCompare(b.date) || String(a.appt.time || "").localeCompare(String(b.appt.time || "")); });
      var total = Math.round(items.reduce(function (s, f) { return s + f.amount; }, 0) * 100) / 100;
      return { total: total, items: items };
    },
    // Período coberto por um pagamento antigo (sem lista de itens).
    commissionPaymentCoverage: function (t) {
      if (t.relatedRangeStart && t.relatedRangeEnd) return { start: t.relatedRangeStart, end: t.relatedRangeEnd };
      if (t.relatedMonth) {
        var p = t.relatedMonth.split("-").map(Number);
        var last = new Date(p[0], p[1], 0).getDate();
        return { start: t.relatedMonth + "-01", end: t.relatedMonth + "-" + String(last).padStart(2, "0") };
      }
      return null;
    },
    // Data em que um valor "pago sem item" aparece (fim do período do pagamento).
    commissionPaymentAnchor: function (t) {
      var cov = Utils.commissionPaymentCoverage(t);
      return cov ? cov.end : t.date;
    },
    // O livro-razão é recalculado no máximo uma vez por "rodada" da tela (cache
    // até o próximo ciclo do navegador). Para nunca usar um cálculo velho
    // depois de uma gravação feita na MESMA rodada (ex.: lançar um bônus e
    // redesenhar a tela no mesmo clique), qualquer escrita pelo DB limpa o cache.
    _patchDbForLedger: function () {
      if (!global.DB || DB.__ledgerPatched) return;
      ["insert", "insertMany", "update", "remove", "removeWhere", "setTable", "mergeFieldUpdate", "mergeRecordUpdate", "importJSON"].forEach(function (m) {
        if (typeof DB[m] !== "function") return;
        var orig = DB[m];
        DB[m] = function () { Utils._ledgerCache = null; Utils._lateApptCache = null; return orig.apply(DB, arguments); };
      });
      DB.__ledgerPatched = true;
    },
    commissionLedger: function () {
      Utils._patchDbForLedger();
      if (Utils._ledgerCache) return Utils._ledgerCache;
      var round2 = function (n) { return Math.round(n * 100) / 100; };
      var items = Utils.commissionItems();
      var byKey = {}, byEmp = {};
      items.forEach(function (it) {
        byKey[it.key] = it;
        (byEmp[it.employeeId] || (byEmp[it.employeeId] = [])).push(it);
      });
      Object.keys(byEmp).forEach(function (k) { byEmp[k].sort(function (x, y) { return x.date.localeCompare(y.date) || x.key.localeCompare(y.key); }); });
      var catId = Utils.commissionCategoryId();
      var pays = global.DB && DB.all ? DB.all("transactions").filter(function (t) { return Utils.isCommissionPayment(t, catId); }) : [];
      pays.sort(function (x, y) { return (x.date || "").localeCompare(y.date || "") || (x.createdAt || "").localeCompare(y.createdAt || "") || String(x.id).localeCompare(String(y.id)); });
      var settled = {};   // key -> { paid, full, explicit, txnIds }
      var excess = [];    // { txn, amount, reason }
      var shortfalls = []; // { txn, amount, items } — pagamento antigo abaixo do valor calculado hoje
      var paymentItems = {}; // txnId -> [{ key, amount }]
      function settle(key, amount, full, explicit, txnId) {
        var s0 = settled[key] || (settled[key] = { paid: 0, full: false, explicit: false, txnIds: [] });
        s0.paid = round2(s0.paid + amount);
        if (full) s0.full = true;
        if (explicit) s0.explicit = true;
        if (s0.txnIds.indexOf(txnId) === -1) s0.txnIds.push(txnId);
        (paymentItems[txnId] || (paymentItems[txnId] = [])).push({ key: key, amount: round2(amount) });
      }
      // 1) pagamentos antigos (sem lista de itens), em ordem de data.
      //    Decisão do João: "fechou a comissão, pagou, pronto" — um pagamento
      //    antigo FECHA todos os itens do profissional dentro do período dele
      //    (que ainda não estavam fechados), mesmo que o valor pago não bata
      //    com o valor calculado hoje (ex.: taxa do funcionário mudou depois,
      //    ou foi pagamento parcial). Nada fechado volta a ficar "A Pagar".
      //    A diferença fica registrada para conferência na Auditoria:
      //      pago a mais  → excess    (possível duplicidade)
      //      pago a menos → shortfalls (pagamento parcial ou taxa alterada)
      pays.filter(function (t) { return !Array.isArray(t.commissionItems); }).forEach(function (t) {
        var cov = Utils.commissionPaymentCoverage(t);
        var cands = cov ? (byEmp[t.employeeId] || []).filter(function (it) {
          return it.date >= cov.start && it.date <= cov.end && !(settled[it.key] && settled[it.key].full);
        }) : [];
        var covered = 0;
        cands.forEach(function (it) {
          var rest = round2(it.amount - (settled[it.key] ? settled[it.key].paid : 0));
          covered = round2(covered + rest);
          settle(it.key, rest, true, false, t.id);
        });
        var diff = round2((Number(t.amount) || 0) - covered);
        if (diff > 0.01) excess.push({ txn: t, amount: diff, reason: !cov ? "sem_periodo" : (cands.length ? "acima_do_devido" : "sem_atendimentos") });
        else if (diff < -0.01) shortfalls.push({ txn: t, amount: round2(-diff), items: cands.length });
      });
      // 2) pagamentos novos (lista exata de itens)
      pays.filter(function (t) { return Array.isArray(t.commissionItems); }).forEach(function (t) {
        var orphan = 0;
        t.commissionItems.forEach(function (ci) {
          var it = byKey[ci.key];
          if (!it || it.employeeId !== t.employeeId) { orphan = round2(orphan + (Number(ci.amount) || 0)); return; }
          if (settled[ci.key] && settled[ci.key].full && settled[ci.key].explicit) { orphan = round2(orphan + (Number(ci.amount) || 0)); return; }
          settle(ci.key, Number(ci.amount) || 0, true, true, t.id);
        });
        var listed = round2(t.commissionItems.reduce(function (s, ci) { return s + (Number(ci.amount) || 0); }, 0));
        var extra = round2((Number(t.amount) || 0) - listed);
        if (orphan > 0.01) excess.push({ txn: t, amount: orphan, reason: "item_excluido_ou_repetido" });
        if (extra > 0.01) excess.push({ txn: t, amount: extra, reason: "acima_do_devido" });
      });
      // Valor efetivo de cada item: quitado por pagamento novo = valor do
      // fechamento (definitivo); demais = valor calculado agora.
      items.forEach(function (it) {
        var st = settled[it.key];
        it.paid = st ? st.paid : 0;
        it.closed = !!(st && st.full);
        it.value = st && st.full && st.explicit ? st.paid : it.amount;
        it.open = it.closed ? 0 : round2(it.value - it.paid);
        it.txnIds = st ? st.txnIds.slice() : [];
      });
      var res = { items: items, byKey: byKey, byEmp: byEmp, settled: settled, excess: excess, shortfalls: shortfalls, payments: pays, paymentItems: paymentItems };
      Utils._ledgerCache = res;
      setTimeout(function () { Utils._ledgerCache = null; }, 0);
      return res;
    },
    invalidateCommissionLedger: function () { Utils._ledgerCache = null; Utils._lateApptCache = null; },
    // Resumo de um profissional num período: devido (valor efetivo dos itens
    // com data no período), pago (quitado desses itens + "pago sem item" com
    // fim de período dentro do intervalo), itens em aberto (para pagar).
    commissionSummary: function (employeeId, range, ledger) {
      var round2 = function (n) { return Math.round(n * 100) / 100; };
      var L = ledger || Utils.commissionLedger();
      var its = (L.byEmp[employeeId] || []).filter(function (it) { return it.date >= range.start && it.date <= range.end; });
      var devido = 0, pago = 0, adjust = 0;
      its.forEach(function (it) { devido += it.value; pago += it.closed ? it.value : it.paid; adjust += it.value - it.amount; });
      var extras = L.excess.filter(function (x) {
        var d = Utils.commissionPaymentAnchor(x.txn);
        return x.txn.employeeId === employeeId && d >= range.start && d <= range.end;
      });
      var excessTotal = round2(extras.reduce(function (s, x) { return s + x.amount; }, 0));
      var open = its.filter(function (it) { return !it.closed && Math.abs(it.open) >= 0.005; });
      return {
        items: its, openItems: open, devido: round2(devido), closedAdjustment: round2(adjust),
        pagoItens: round2(pago), pagoSemItem: excessTotal, excess: extras, pago: round2(pago + excessTotal),
        aPagar: round2(open.reduce(function (s, it) { return s + it.open; }, 0))
      };
    },
    // Pagamentos que quitam um atendimento (como principal, Parceria ou
    // assistente) — usado pela trava da Agenda e pelas Aprovações para avisar
    // antes de mexer num atendimento cuja comissão já foi paga.
    apptCommissionPayments: function (appts) {
      var list = (Array.isArray(appts) ? appts : [appts]).filter(function (a) { return a && a.id; });
      if (!list.length || !global.DB || !DB.all) return [];
      var L = Utils.commissionLedger();
      var ids = {};
      list.forEach(function (a) {
        ["am:", "par:", "as:"].forEach(function (p) {
          var st = L.settled[p + a.id];
          if (st) st.txnIds.forEach(function (id) { ids[id] = true; });
        });
      });
      return L.payments.filter(function (t) { return ids[t.id]; });
    },
    // Texto curto para o pop-up de confirmação: "Fulano — R$ 350,00 pago em
    // 10/11/2026 (ref. 01/11 a 07/11)".
    commissionPaymentsText: function (payments) {
      var emps = global.DB && DB.all ? DB.all("employees") : [];
      return (payments || []).map(function (t) {
        var e = emps.find(function (x) { return x.id === t.employeeId; });
        var ref = t.relatedRangeStart && t.relatedRangeEnd
          ? Utils.fmtDate(t.relatedRangeStart) + " a " + Utils.fmtDate(t.relatedRangeEnd)
          : (t.relatedMonth || "");
        return (e ? e.name : "Profissional") + " — " + Utils.fmtMoney(t.amount) + " pago em " + Utils.fmtDate(t.date) + (ref ? " (ref. " + ref + ")" : "");
      }).join("; ");
    },

    // Gorjetas (regra do João, 23/10/2026): o cliente paga TUDO ao salão e a
    // gorjeta é repassada 100% ao profissional (sem % do salão) dentro da
    // comissão devida. Reconhece o lançamento pela marca isTip (gravada pela
    // Agenda) + funcionário, QUALQUER que seja o tipo/categoria — assim edições
    // feitas em Lançamentos Financeiros não fazem a gorjeta "sumir" do cálculo.
    // range = { start, end } em ISO (AAAA-MM-DD, inclusive). Devolve
    // { total, items } com os itens ordenados por data.
    // DATA DE CORTE: a regra vale só para gorjetas lançadas a partir de
    // TIP_COMMISSION_START (23/10/2026). As anteriores (10/09 e 15/10) já foram
    // acertadas à mão e seus períodos estão fechados — não podem mudar valores.
    TIP_COMMISSION_START: "2026-10-23",
    tipsForRange: function (employeeId, range) {
      var cutoff = Utils.TIP_COMMISSION_START;
      var items = (window.DB && DB.all ? DB.all("transactions") : []).filter(function (t) {
        if (!t.isTip || t.employeeId !== employeeId) return false;
        var d = Utils.linkedCommDate(t);
        return d >= cutoff && d >= range.start && d <= range.end;
      }).sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); });
      var total = Math.round(items.reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0) * 100) / 100;
      return { total: total, items: items };
    },

    // Divide a comissão de um atendimento concluído entre o profissional
    // principal e o assistente (quando houver). O "pote" do principal é
    // sempre appt.price * taxaPrincipal/100 — a taxa vem de appt.commissionPercent
    // (se o agendamento tiver uma taxa específica) ou da taxa padrão do
    // funcionário. Quando há assistente, appt.assistantCommissionPercent
    // define a comissão CHEIA dele (também em % do valor do serviço) — o
    // assistente sempre recebe o valor integral. O CUSTO dessa comissão é
    // dividido 50/50: metade é descontada do pote do profissional principal,
    // a outra metade é um custo assumido pelo salão (não é descontada de
    // ninguém — por isso o total pago em comissão nesse atendimento passa a
    // ser maior que o pote sozinho quando há assistente).
    // NOTA (19/09/2026): esta função continua calculando o "pote" normal
    // mesmo para um atendimento de Parceria (não checa isParceriaAppt) —
    // de propósito, porque agenda.js (openConcludeSingleModal/GroupModal)
    // reaproveita exatamente essa mesma matemática para decidir quanto do
    // valor do atendimento vira despesa do salão vs. desconto do
    // profissional. Quem NÃO pode tratar o resultado como comissão ganha
    // são os consumidores de relatório (comissoes.js/extrato-comissao.js) —
    // eles checam isParceriaAppt(a) antes de somar mainCommission/
    // assistantCommission em qualquer total de comissão devida.
    apptCommissionSplit: function (appt, employee) {
      var round2 = function (n) { return Math.round(n * 100) / 100; };
      var price = Number(appt && appt.price) || 0;
      var mainRate = (appt && appt.commissionPercent != null && appt.commissionPercent !== "")
        ? Number(appt.commissionPercent)
        : Number(employee && employee.commissionRate) || 0;
      if (employee && employee.renter) mainRate = 0; // sala alugada: o valor é todo dele, não passa pelo salão
      var pool = round2(price * (mainRate / 100));
      if (appt && appt.assistantId && appt.assistantCommissionPercent != null) {
        var assistantAmount = round2(price * (Number(appt.assistantCommissionPercent) / 100));
        var deductedFromMain = round2(assistantAmount / 2);
        var salonShare = round2(assistantAmount - deductedFromMain);
        var mainCommission = round2(pool - deductedFromMain);
        if (mainCommission < 0) { salonShare = round2(salonShare + Math.abs(mainCommission)); mainCommission = 0; }
        return { mainCommission: mainCommission, assistantCommission: assistantAmount, assistantId: appt.assistantId, pool: pool, salonShare: salonShare };
      }
      return { mainCommission: pool, assistantCommission: 0, assistantId: null, pool: pool, salonShare: 0 };
    },

    // Receitas repetidas (28/12/2026): mesmo atendimento, mesma descrição, mesmo
    // valor e mesmo dia = clique repetido em "Concluir". Produto fica de fora
    // (duas unidades iguais na mesma venda são legítimas). Devolve grupos
    // { keep, extras, excess } — fica a mais completa/recente.
    duplicateReceitas: function (txns) {
      var by = {};
      (txns || DB.all("transactions")).forEach(function (t) {
        if (t.type !== "receita" || !t.appointmentId || t.productId || t.isTip) return;
        // pagamento dividido: partes iguais em formas diferentes são legítimas
        var k = [t.appointmentId, t.description, Number(t.amount) || 0, t.date, t.paymentMethod || ""].join("|");
        (by[k] = by[k] || []).push(t);
      });
      var out = [];
      Object.keys(by).forEach(function (k) {
        var g = by[k];
        if (g.length < 2 || !(Number(g[0].amount) > 0)) return;
        g.sort(function (a, b) {
          return ((b.reconciled ? 1 : 0) - (a.reconciled ? 1 : 0)) || ((b.cardMachineId ? 1 : 0) - (a.cardMachineId ? 1 : 0)) || String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
        });
        var extras = g.slice(1).filter(function (t) { return !t.reconciled; });
        if (extras.length) out.push({ keep: g[0], extras: extras, excess: Math.round(extras.reduce(function (s, t) { return s + (Number(t.amount) || 0); }, 0) * 100) / 100 });
      });
      return out.sort(function (a, b) { return b.excess - a.excess; });
    },

    // Renders an avatar circle: a photo (if photoUrl is set — a data: URL
    // stored inline since this app has no file backend) or a fallback with
    // the person's initials. Used anywhere a person's small round avatar
    // shows up (employee tables, the Agenda calendar header, etc.) so the
    // photo-or-initials logic lives in exactly one place.
    avatarHtml: function (name, photoUrl, extraClass) {
      var cls = "avatar" + (extraClass ? " " + extraClass : "");
      if (photoUrl) {
        return '<div class="' + cls + ' avatar-photo" style="background-image:url(\'' + photoUrl + '\');" title="' + this.escapeHtml(name || "") + '"></div>';
      }
      return '<div class="' + cls + '" title="' + this.escapeHtml(name || "") + '">' + this.initials(name) + '</div>';
    },

    // Reads an image File selected in a <input type="file">, downsizes it
    // client-side (via canvas, cropped to a square) and returns a compact
    // base64 JPEG data URL through callback(dataUrl|null). This app has no
    // dedicated file storage — the image stays embedded as base64 inside
    // the record's own JSON (in the Supabase jsonb column) — so keeping
    // the photo small matters to avoid bloating it.
    fileToAvatarDataUrl: function (file, maxSize, callback) {
      maxSize = maxSize || 160;
      if (!file) { callback(null); return; }
      var reader = new FileReader();
      reader.onload = function (ev) {
        var img = new Image();
        img.onload = function () {
          var size = Math.min(img.width, img.height);
          var sx = (img.width - size) / 2, sy = (img.height - size) / 2;
          var canvas = document.createElement("canvas");
          canvas.width = maxSize; canvas.height = maxSize;
          var ctx = canvas.getContext("2d");
          ctx.drawImage(img, sx, sy, size, size, 0, 0, maxSize, maxSize);
          callback(canvas.toDataURL("image/jpeg", 0.82));
        };
        img.onerror = function () { callback(null); };
        img.src = ev.target.result;
      };
      reader.onerror = function () { callback(null); };
      reader.readAsDataURL(file);
    },

    // Converte uma data: URL (ex.: "data:application/pdf;base64,JVBERi0...")
    // em uma blob: URL (ex.: "blob:https://.../abc-123"). Necessário porque,
    // desde o Chrome 88, o navegador BLOQUEIA a navegação de uma aba/janela
    // inteira para uma data: URL (seja via clique num <a href="data:...">
    // seja via script setando window.location.href) — a aba fica presa em
    // "about:blank#blocked" e o comprovante nunca abre. blob: URLs não têm
    // essa restrição, então usamos esta função em todo lugar que abre o
    // anexo em uma nova aba/janela (o <img src="dataUrl"> de preview inline
    // continua usando a data: URL direto, pois isso é só carregar um
    // recurso, não navegar — não é afetado pelo bloqueio).
    // Retorna null se a conversão falhar (dataUrl inválida/vazia).
    dataUrlToBlobUrl: function (dataUrl) {
      if (!dataUrl || dataUrl.indexOf("data:") !== 0) return null;
      try {
        var comma = dataUrl.indexOf(",");
        var meta = dataUrl.slice(5, comma); // ex.: "application/pdf;base64"
        var isBase64 = meta.indexOf("base64") > -1;
        var mime = (meta.split(";")[0]) || "application/octet-stream";
        var body = dataUrl.slice(comma + 1);
        var raw = isBase64 ? atob(body) : decodeURIComponent(body);
        var bytes = new Uint8Array(raw.length);
        for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes], { type: mime }));
      } catch (e) {
        console.error("Falha ao converter anexo (data URL) em blob URL", e);
        return null;
      }
    },

    // Reads ANY file (PDF, foto de atestado, comprovante etc.) as base64 e
    // devolve um objeto { name, type, size, dataUrl } via callback(obj|null).
    // Usado para anexos que não são a foto de perfil de alguém (ver
    // fileToAvatarDataUrl acima) — ex.: anexo de ocorrência (atestado
    // médico) e comprovante de pagamento. Como este sistema não tem um
    // servidor de arquivos próprio (tudo mora dentro do blob JSON da
    // tabela, no Supabase), limita o tamanho para não pesar demais a
    // sincronização — arquivos maiores devem ser compactados/fotografados
    // com menor resolução antes de anexar.
    fileToAttachmentDataUrl: function (file, maxBytes, callback) {
      maxBytes = maxBytes || 4 * 1024 * 1024; // 4MB
      if (!file) { callback(null); return; }
      if (file.size > maxBytes) {
        callback({ error: "toolarge", maxBytes: maxBytes });
        return;
      }
      var reader = new FileReader();
      reader.onload = function (ev) {
        callback({ name: file.name, type: file.type || "application/octet-stream", size: file.size, dataUrl: ev.target.result });
      };
      reader.onerror = function () { callback(null); };
      reader.readAsDataURL(file);
    },

    // ---- Campo de anexo genérico (comprovante de pagamento etc.) ----
    // Gera o HTML de um campo "Anexar arquivo" com preview, e devolve (via
    // Utils.wireAttachmentField) um objeto { get(), set(val) } para ler/
    // definir o anexo atual — usado em qualquer modal que precise anexar um
    // comprovante (pagamento de comissão, lançamento financeiro etc.), sem
    // duplicar essa lógica em cada tela.
    attachmentFieldHtml: function (idPrefix, label) {
      return '<div class="form-field full">' +
        '<label>' + (label || "Comprovante (opcional)") + '</label>' +
        '<div id="' + idPrefix + '-attach-preview" style="margin-bottom:8px;"></div>' +
        '<label class="btn btn-sm btn-outline" style="cursor:pointer;">Anexar arquivo<input type="file" id="' + idPrefix + '-attach-input" accept="image/*,application/pdf" style="display:none;"></label>' +
        ' <button type="button" class="btn btn-sm btn-ghost" id="' + idPrefix + '-attach-remove" style="display:none;">Remover anexo</button>' +
        '<div class="small text-muted mt-8">Foto ou PDF do comprovante. Tamanho máximo: 4MB.</div>' +
        '</div>';
    },
    wireAttachmentField: function (box, idPrefix, existing) {
      var attachment = existing || null;
      var previewEl = box.querySelector("#" + idPrefix + "-attach-preview");
      var removeBtn = box.querySelector("#" + idPrefix + "-attach-remove");
      var inputEl = box.querySelector("#" + idPrefix + "-attach-input");
      function renderPreview() {
        if (!attachment) { previewEl.innerHTML = ""; removeBtn.style.display = "none"; return; }
        var isImg = (attachment.type || "").indexOf("image/") === 0;
        // O <a href> usa uma blob: URL (não a data: URL direto) porque o
        // Chrome bloqueia navegação de aba para data: URL — ver comentário
        // em Utils.dataUrlToBlobUrl. O <img src> pode usar a data: URL
        // normalmente, pois carregar um recurso não é o mesmo que navegar.
        var openUrl = global.Utils.dataUrlToBlobUrl(attachment.dataUrl) || attachment.dataUrl || "#";
        previewEl.innerHTML = isImg
          ? '<a href="' + openUrl + '" target="_blank" rel="noopener"><img src="' + attachment.dataUrl + '" alt="Anexo" style="max-width:160px;max-height:120px;border-radius:8px;border:1px solid var(--border-color);"></a>'
          : '<a href="' + openUrl + '" target="_blank" rel="noopener"><i class="fa-solid fa-file-pdf"></i> ' + global.Utils.escapeHtml(attachment.name) + '</a>';
        removeBtn.style.display = "";
      }
      renderPreview();
      if (inputEl) {
        inputEl.addEventListener("change", function (ev) {
          var file = ev.target.files && ev.target.files[0];
          if (!file) return;
          global.Utils.fileToAttachmentDataUrl(file, 4 * 1024 * 1024, function (result) {
            if (!result) { global.Toast.show("Não foi possível carregar esse arquivo", "danger"); return; }
            if (result.error === "toolarge") { global.Toast.show("Arquivo muito grande (máximo 4MB)", "danger"); return; }
            attachment = result;
            renderPreview();
          });
        });
      }
      if (removeBtn) {
        removeBtn.addEventListener("click", function () { attachment = null; renderPreview(); });
      }
      return { get: function () { return attachment; }, set: function (val) { attachment = val; renderPreview(); } };
    },

    // ---------------- Ordenação de tabelas (clicar no rótulo da coluna) ----------------
    // Uso típico numa tela de lista: guarde `var sortState = { field: null, dir: "asc" };`
    // no escopo do módulo; monte cada <th> ordenável com Utils.thSort(...); depois de
    // setar tbl.innerHTML, chame Utils.wireSortHeaders(tbl, sortState, render) uma vez;
    // e ordene a lista antes de montar as linhas com Utils.sortBy(list, sortState, getters)
    // — `getters` é opcional, um mapa { campo: function(item){ return valorComparável; } }
    // para colunas cujo valor de ordenação não é `item[field]` direto (dinheiro formatado,
    // nome vindo de uma tabela relacionada, badge calculado etc).
    // opts.title (23/09/2026, a pedido do usuário): quando informado, mostra
    // um ⓘ pequeno ao lado do rótulo com esse texto num "title" nativo do
    // navegador — para colunas cujo número sozinho pode confundir (ex.:
    // "Devido" x "Pago" no Comissionamento, quando um pagamento semanal
    // atravessa a virada do mês). Fica dentro do <th> (então clicar nele
    // também ordena a coluna, igual ao resto do cabeçalho), mas fora do
    // <span> do rótulo/ícone de ordenação, só para não competir visualmente.
    thSort: function (label, field, state, opts) {
      opts = opts || {};
      var active = !!(state && state.field === field);
      var icon = active ? (state.dir === "desc" ? "fa-sort-down" : "fa-sort-up") : "fa-sort";
      var infoIcon = opts.title ? '<i class="fa-solid fa-circle-info th-info-icon" title="' + this.escapeHtml(opts.title) + '"></i>' : "";
      return '<th class="th-sortable' + (active ? " active" : "") + (opts.className ? " " + opts.className : "") + '" data-sort="' + field + '">' +
        '<span class="th-sortable-label">' + label + '<i class="fa-solid ' + icon + ' sort-icon"></i></span>' + infoIcon + '</th>';
    },

    wireSortHeaders: function (tbl, state, onChange) {
      this.qsa("th[data-sort]", tbl).forEach(function (th) {
        th.addEventListener("click", function () {
          var field = th.getAttribute("data-sort");
          if (state.field === field) state.dir = state.dir === "asc" ? "desc" : "asc";
          else { state.field = field; state.dir = "asc"; }
          onChange();
        });
      });
    },

    sortBy: function (list, state, getters) {
      if (!state || !state.field) return list;
      var get = (getters && getters[state.field]) || function (item) { return item[state.field]; };
      var out = list.slice().sort(function (a, b) {
        var va = get(a), vb = get(b);
        if (va == null && vb == null) return 0;
        if (va == null) return -1;
        if (vb == null) return 1;
        if (typeof va === "number" && typeof vb === "number") return va - vb;
        return String(va).localeCompare(String(vb), "pt-BR", { numeric: true, sensitivity: "base" });
      });
      if (state.dir === "desc") out.reverse();
      return out;
    }
  };

  // ================= PERFIL INVESTIDOR (04/12/2026) =================
  // Pedido do João: o investidor (Nilson Junior) vê tudo do salão, mas não
  // altera nada (bloqueio em db.js) e todos os valores em R$ ficam ocultos
  // ("R$ ••••"), como o olho do app de banco. Ao tocar no olho, ele pede
  // autorização: cria uma solicitação "Ver valores" (approvals, tipo
  // ver_valores) que só um Administrador aprova. Aprovada, os valores ficam
  // visíveis até 23h59 do mesmo dia; no dia seguinte, precisa pedir de novo.
  // Ele pode voltar a esconder quando quiser (só neste navegador/aba).
  // Fora do acesso dele: Configurações (inclui Acessos), Funcionários e Bater
  // Ponto (dados pessoais) — ver BLOCKED_PAGES / auth.js — e selfies do ponto.
  var INV_HIDE_KEY = "salaoErpInvestorHide";
  var _invCache = null, _invIs = false, _invIsAt = 0;
  function invLocalDate(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    return isNaN(d.getTime()) ? "" : Utils.toISODate(d);
  }
  var Investor = {
    ROLE: "Investidor",
    MASK: "R$ ••••",
    TYPE: "ver_valores",
    BLOCKED_PAGES: ["configuracoes.html", "funcionarios.html", "ponto.html"],
    user: function () {
      var u = global.CurrentUser && global.CurrentUser.get ? global.CurrentUser.get() : null;
      return u && u.role === Investor.ROLE ? u : null;
    },
    // fmtMoney chama isto milhares de vezes por tela: guarda a resposta por 2s
    is: function () {
      var now = Date.now();
      if (_invIsAt && now - _invIsAt < 2000) return _invIs;
      _invIs = !!Investor.user(); _invIsAt = now;
      return _invIs;
    },
    myRequests: function () {
      var u = Investor.user();
      if (!u || !global.DB || !DB.find) return [];
      return DB.find("approvals", function (a) { return a.type === Investor.TYPE && a.requestedBy === u.id; })
        .sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); });
    },
    // Aprovação válida = aprovada HOJE (data local de quem aprovou/hoje).
    approvalToday: function () {
      var today = Utils.todayISO();
      return Investor.myRequests().find(function (a) { return a.status === "aprovada" && invLocalDate(a.decidedAt) === today; }) || null;
    },
    pending: function () {
      return Investor.myRequests().find(function (a) { return a.status === "pendente"; }) || null;
    },
    lastRejected: function () {
      var today = Utils.todayISO();
      return Investor.myRequests().find(function (a) { return a.status === "recusada" && invLocalDate(a.decidedAt) === today; }) || null;
    },
    hiddenByUser: function () {
      try { return sessionStorage.getItem(INV_HIDE_KEY) === Utils.todayISO(); } catch (e) { return false; }
    },
    setHidden: function (v) {
      try { if (v) sessionStorage.setItem(INV_HIDE_KEY, Utils.todayISO()); else sessionStorage.removeItem(INV_HIDE_KEY); } catch (e) {}
      _invCache = null;
    },
    // "unlocked" = tem aprovação válida hoje; "revealed" = valores aparecendo agora.
    state: function () {
      if (!Investor.is()) return { investor: false, unlocked: true, revealed: true };
      if (_invCache && _invCache.day === Utils.todayISO()) return _invCache;
      var unlocked = !!Investor.approvalToday();
      var st = { investor: true, day: Utils.todayISO(), unlocked: unlocked, revealed: unlocked && !Investor.hiddenByUser() };
      // só guarda depois que os dados do banco chegaram (antes disso as solicitações ainda não estão no cache)
      if (global.DB && DB._readyDone) _invCache = st;
      return st;
    },
    isMasked: function () {
      try { return Investor.is() && !Investor.state().revealed; } catch (e) { return false; }
    },
    resetCache: function () { _invCache = null; },
    request: function () {
      var u = Investor.user();
      if (!u) return null;
      var name = (u.firstName + " " + (u.lastName || "")).trim();
      var summary = name + " (Investidor) pediu para ver os valores do sistema em " + Utils.fmtDate(Utils.todayISO()) + " — liberado até 23h59 de hoje se aprovado";
      if (global.Approvals && Approvals.request) return Approvals.request(Investor.TYPE, summary, { date: Utils.todayISO(), userId: u.id });
      var rec = DB.insert("approvals", { type: Investor.TYPE, status: "pendente", summary: summary, payload: { date: Utils.todayISO(), userId: u.id }, requestedBy: u.id, requestedByName: name });
      DB.log("Aprovação", "Solicitou: " + summary);
      return rec;
    }
  };
  global.Investor = Investor;
  if (global.DB && DB.ready && DB.ready.then) DB.ready.then(function () { DB._readyDone = true; _invCache = null; });

  // ---------------- Toast ----------------
  var Toast = {
    show: function (msg, type, ms) {
      var stack = document.getElementById("toast-stack");
      if (!stack) {
        stack = document.createElement("div");
        stack.id = "toast-stack";
        document.body.appendChild(stack);
      }
      var icon = type === "success" ? "✓" : type === "danger" ? "✕" : type === "info" ? "ℹ" : "•";
      var t = document.createElement("div");
      t.className = "toast" + (type ? " " + type : "");
      t.innerHTML = '<span>' + icon + '</span><span>' + Utils.escapeHtml(msg) + '</span>';
      stack.appendChild(t);
      setTimeout(function () {
        t.style.transition = "opacity .2s ease";
        t.style.opacity = "0";
        setTimeout(function () { t.remove(); }, 200);
      }, ms || 2800);
    }
  };

  // ---------------- Modal ----------------
  var Modal = {
    _overlay: null,
    open: function (opts) {
      this.close();
      if (global.Drawer) global.Drawer.close();
      var overlay = document.createElement("div");
      overlay.className = "modal-overlay open";
      overlay.id = "active-modal-overlay";
      var box = document.createElement("div");
      box.className = "modal-box" + (opts.wide ? " modal-wide" : "");
      box.innerHTML =
        '<div class="modal-head"><h3>' + Utils.escapeHtml(opts.title || "") + '</h3>' +
        '<button class="modal-close-btn" data-close-modal>&times;</button></div>' +
        '<div class="modal-body">' + (opts.bodyHtml || "") + '</div>' +
        (opts.footHtml ? '<div class="modal-foot">' + opts.footHtml + '</div>' : '');
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      overlay.addEventListener("click", function (e) {
        if (e.target === overlay || e.target.hasAttribute("data-close-modal")) Modal.close();
      });
      this._overlay = overlay;
      if (opts.onMount) opts.onMount(box);
      document.addEventListener("keydown", Modal._escHandler);
      // Trava o scroll da página por trás enquanto o modal está aberto —
      // sem isso, no celular, rolar até o fim do formulário do modal e
      // continuar arrastando "vaza" o gesto para a página de baixo, dando
      // a sensação de bug ao rolar a tela.
      document.body.classList.add("modal-open-lock");
      return box;
    },
    close: function () {
      var ex = document.getElementById("active-modal-overlay");
      if (ex) ex.remove();
      document.removeEventListener("keydown", Modal._escHandler);
      document.body.classList.remove("modal-open-lock");
    },
    _escHandler: function (e) { if (e.key === "Escape") Modal.close(); },
    confirm: function (opts) {
      var body = '<p>' + Utils.escapeHtml(opts.message || "Tem certeza?") + '</p>';
      var foot =
        '<button class="btn btn-secondary" data-close-modal>Cancelar</button>' +
        '<button class="btn ' + (opts.danger ? "btn-danger" : "btn-primary") + '" id="modal-confirm-btn">' + (opts.confirmLabel || "Confirmar") + '</button>';
      var box = this.open({ title: opts.title || "Confirmar ação", bodyHtml: body, footHtml: foot });
      box.querySelector("#modal-confirm-btn").addEventListener("click", function () {
        Modal.close();
        if (opts.onConfirm) opts.onConfirm();
      });
    },
    // Confirmação POR CIMA do modal que já está aberto (19/11/2026) — o
    // Modal.confirm acima substitui o modal atual, o que faria a pessoa
    // perder o formulário que estava editando se clicasse em "Cancelar".
    // Este abre uma segunda camada; "Cancelar"/Esc fecham só ela e o
    // formulário de baixo continua intacto. `opts.message` é texto puro
    // (escapado); `opts.detail` (opcional) vira uma segunda linha em destaque.
    confirmOver: function (opts) {
      var prev = document.getElementById("stacked-confirm-overlay");
      if (prev) prev.remove();
      var overlay = document.createElement("div");
      overlay.className = "modal-overlay open";
      overlay.id = "stacked-confirm-overlay";
      overlay.style.zIndex = "300";
      overlay.innerHTML =
        '<div class="modal-box" role="alertdialog" aria-modal="true">' +
          '<div class="modal-head"><h3>' + Utils.escapeHtml(opts.title || "Confirmar ação") + '</h3></div>' +
          '<div class="modal-body"><p>' + Utils.escapeHtml(opts.message || "Tem certeza?") + '</p>' +
            (opts.detail ? '<p class="small" style="margin-top:10px;padding:10px;border-radius:var(--radius-md);background:var(--color-warning-bg,#fdf2df);">' + Utils.escapeHtml(opts.detail) + '</p>' : '') +
          '</div>' +
          '<div class="modal-foot">' +
            '<button type="button" class="btn btn-secondary" data-stacked-cancel>Cancelar</button>' +
            '<button type="button" class="btn ' + (opts.danger ? "btn-danger" : "btn-primary") + '" data-stacked-ok>' + Utils.escapeHtml(opts.confirmLabel || "Confirmar") + '</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(overlay);
      function close() { overlay.remove(); global.removeEventListener("keydown", onKey, true); }
      // Captura o Esc antes do handler do Modal de baixo (que fecharia o formulário).
      function onKey(e) { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); } }
      global.addEventListener("keydown", onKey, true);
      overlay.addEventListener("click", function (e) { if (e.target === overlay) close(); });
      overlay.querySelector("[data-stacked-cancel]").addEventListener("click", close);
      overlay.querySelector("[data-stacked-ok]").addEventListener("click", function () {
        close();
        if (opts.onConfirm) opts.onConfirm();
      });
      return overlay;
    }
  };

  // ---------------- Drawer (painel lateral) ----------------
  // Mesmo padrão do Modal acima (overlay, trava de scroll, Esc fecha), mas
  // deslizando da direita e ocupando a altura inteira — pensado para
  // detalhe de um registro (ex.: um funcionário) que o usuário abre e
  // fecha em sequência, mantendo a lista de fundo visível/com o filtro
  // intacto. Criado para a Gestão de Ponto (16/09/2026), mas é genérico —
  // qualquer tela pode usar. Só um Drawer (ou um Modal) fica aberto por
  // vez: abrir um novo fecha o anterior, igual ao Modal.
  var Drawer = {
    _overlay: null,
    open: function (opts) {
      this.close();
      Modal.close();
      var overlay = document.createElement("div");
      overlay.className = "drawer-overlay open";
      overlay.id = "active-drawer-overlay";
      var box = document.createElement("div");
      box.className = "drawer-box";
      box.innerHTML =
        '<div class="drawer-head"><div class="drawer-head-title">' + (opts.titleHtml || Utils.escapeHtml(opts.title || "")) + '</div>' +
        '<button class="modal-close-btn" data-close-drawer>&times;</button></div>' +
        '<div class="drawer-body">' + (opts.bodyHtml || "") + '</div>' +
        (opts.footHtml ? '<div class="drawer-foot">' + opts.footHtml + '</div>' : '');
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      overlay.addEventListener("click", function (e) {
        if (e.target === overlay || e.target.hasAttribute("data-close-drawer")) Drawer.close();
      });
      this._overlay = overlay;
      if (opts.onMount) opts.onMount(box);
      document.addEventListener("keydown", Drawer._escHandler);
      document.body.classList.add("modal-open-lock");
      return box;
    },
    close: function () {
      var ex = document.getElementById("active-drawer-overlay");
      if (ex) ex.remove();
      document.removeEventListener("keydown", Drawer._escHandler);
      if (!document.getElementById("active-modal-overlay")) document.body.classList.remove("modal-open-lock");
    },
    _escHandler: function (e) { if (e.key === "Escape") Drawer.close(); }
  };

  // ---------------- ActionMenu (menu de "mais opções", 3 pontinhos) ----------------
  // Menu flutuante posicionado perto do botão que o abriu — para ações por
  // linha numa lista/tabela (ex.: "..." em cada item da Conciliação
  // Bancária) sem precisar abrir um modal cheio só para escolher uma opção.
  // Fecha ao clicar fora, no Esc, ou ao escolher uma opção. Só um
  // ActionMenu fica aberto por vez; abrir um novo fecha o anterior.
  var ActionMenu = {
    open: function (anchorEl, items) {
      this.close();
      var backdrop = document.createElement("div");
      backdrop.className = "action-menu-backdrop";
      backdrop.id = "active-action-menu-backdrop";
      var menu = document.createElement("div");
      menu.className = "action-menu";
      menu.id = "active-action-menu";
      menu.innerHTML = items.map(function (it, i) {
        if (it.divider) return '<div class="action-menu-divider"></div>';
        return '<button type="button" class="action-menu-item' + (it.danger ? " danger" : "") + '" data-action-idx="' + i + '">' +
          (it.icon ? '<i class="fa-solid ' + it.icon + '"></i>' : '<span class="action-menu-item-spacer"></span>') +
          '<span>' + Utils.escapeHtml(it.label) + '</span></button>';
      }).join("");
      document.body.appendChild(backdrop);
      document.body.appendChild(menu);

      var rect = anchorEl.getBoundingClientRect();
      var menuRect = menu.getBoundingClientRect();
      var left = rect.right - menuRect.width;
      if (left < 8) left = 8;
      if (left + menuRect.width > window.innerWidth - 8) left = window.innerWidth - menuRect.width - 8;
      var top = rect.bottom + 6;
      if (top + menuRect.height > window.innerHeight - 8) top = rect.top - menuRect.height - 6;
      if (top < 8) top = 8;
      menu.style.left = left + "px";
      menu.style.top = top + "px";

      backdrop.addEventListener("click", function () { ActionMenu.close(); });
      Utils.qsa("[data-action-idx]", menu).forEach(function (btn) {
        btn.addEventListener("click", function (e) {
          e.stopPropagation();
          var item = items[parseInt(btn.getAttribute("data-action-idx"), 10)];
          ActionMenu.close();
          if (item && item.onClick) item.onClick();
        });
      });
      document.addEventListener("keydown", ActionMenu._escHandler);
    },
    close: function () {
      var b = document.getElementById("active-action-menu-backdrop");
      if (b) b.remove();
      var m = document.getElementById("active-action-menu");
      if (m) m.remove();
      document.removeEventListener("keydown", ActionMenu._escHandler);
    },
    _escHandler: function (e) { if (e.key === "Escape") ActionMenu.close(); }
  };

  // ---- Indicador de rolagem horizontal em tabelas (26/09/2026) ----
  // A pedido do usuário, após relato de telas "encavaladas/estranhas" no
  // celular: uma varredura confirmou que nenhuma página tinha overflow de
  // página quebrado, mas tabelas com muitas colunas (Comissionamento,
  // Clientes, Funcionários, Estoque etc.) já dependiam da rolagem horizontal
  // do .table-wrap (ver comentário em style.css) sem nenhuma pista visual —
  // no celular isso parecia só um valor cortado, não uma tabela rolável.
  // Este helper roda em toda página (utils.js é carregado em todas), acha
  // todo .table-wrap presente no DOM, e liga/desliga a sombra de "tem mais
  // pra rolar" (classes .has-hscroll/.scrolled-end, CSS em style.css)
  // conforme o conteúdo real de cada tabela — não mexe em nenhum dado,
  // coluna ou estrutura, só nessas duas classes puramente visuais.
  // Como quase toda tabela do sistema é montada dinamicamente por
  // JavaScript (render() de cada tela, depois de DB.ready) — não existe no
  // HTML no momento do DOMContentLoaded — um MutationObserver no <body>
  // reescaneia (com debounce) sempre que o DOM muda, então funciona
  // igual independente de quando/como cada tela desenha sua tabela.
  var TABLE_HSCROLL_ATTR = "data-hscroll-bound";

  function updateTableScrollHint(wrap) {
    var hasOverflow = wrap.scrollWidth > wrap.clientWidth + 2;
    wrap.classList.toggle("has-hscroll", hasOverflow);
    if (!hasOverflow) { wrap.classList.remove("scrolled-end"); return; }
    var atEnd = wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 2;
    wrap.classList.toggle("scrolled-end", atEnd);
  }

  function bindTableScrollHint(wrap) {
    if (!wrap.hasAttribute(TABLE_HSCROLL_ATTR)) {
      wrap.setAttribute(TABLE_HSCROLL_ATTR, "1");
      wrap.addEventListener("scroll", function () { updateTableScrollHint(wrap); }, { passive: true });
    }
    updateTableScrollHint(wrap);
  }

  // ---- Cabeçalho alinhado com os valores (05/12/2026) ----
  // Relato do João (pop-up "Clientes Atendidos"): títulos das colunas de
  // número ficavam à esquerda e os valores à direita, "desenquadrado". Em
  // todo o sistema, a regra do cabeçalho (text-align:left) vencia o
  // .text-right das células. Agora cada título segue o alinhamento da
  // coluna: olha a 1ª linha de dados e copia o alinhamento (direita/centro)
  // para o <th> — vale para todas as tabelas, inclusive as que forem criadas.
  function alignTableHeaders(tbl) {
    var head = tbl.tHead && tbl.tHead.rows[tbl.tHead.rows.length - 1];
    var body = tbl.tBodies && tbl.tBodies[0];
    if (!head || !body || !body.rows.length) return;
    var ths = head.cells;
    if (ths.length && ths[0].hasAttribute("colspan")) return;
    var row = null;
    for (var r = 0; r < Math.min(body.rows.length, 5) && !row; r++) {
      if (body.rows[r].cells.length === ths.length) row = body.rows[r];
    }
    if (!row) return;
    var sig = ths.length + "|" + row.cells.length;
    if (tbl.getAttribute("data-th-aligned") === sig && head.getAttribute("data-th-aligned") === "1") return;
    for (var i = 0; i < ths.length; i++) {
      var th = ths[i], td = row.cells[i];
      if (th.classList.contains("text-left") || th.hasAttribute("colspan") || td.hasAttribute("colspan")) continue;
      var a = (global.getComputedStyle ? global.getComputedStyle(td).textAlign : "") || "";
      th.classList.remove("th-align-right", "th-align-center");
      if (a === "right" || a === "end") th.classList.add("th-align-right");
      else if (a === "center") th.classList.add("th-align-center");
    }
    tbl.setAttribute("data-th-aligned", sig);
    head.setAttribute("data-th-aligned", "1");
  }

  // Tabela fora de um .table-wrap (comum nos pop-ups) estourava a largura
  // no celular e o pop-up inteiro rolava de lado (05/12/2026). Embrulha na
  // mesma caixa de rolagem das demais tabelas: só a tabela rola, o resto fica
  // enquadrado na tela.
  function wrapLooseTable(tbl) {
    var parent = tbl.parentElement;
    if (!parent || parent.classList.contains("table-wrap") || tbl.closest(".table-wrap, [data-no-wrap]")) return;
    var wrap = document.createElement("div");
    wrap.className = "table-wrap";
    var mb = tbl.style.marginBottom;
    if (mb) { wrap.style.marginBottom = mb; tbl.style.marginBottom = ""; }
    parent.insertBefore(wrap, tbl);
    wrap.appendChild(tbl);
    bindTableScrollHint(wrap);
  }

  function scanTableScrollHints() {
    var wraps = document.querySelectorAll(".table-wrap");
    for (var i = 0; i < wraps.length; i++) bindTableScrollHint(wraps[i]);
    var tables = document.querySelectorAll("table.data-table");
    for (var j = 0; j < tables.length; j++) {
      try { wrapLooseTable(tables[j]); alignTableHeaders(tables[j]); } catch (e) {}
    }
  }

  if (typeof document !== "undefined") {
    var tableHintScanTimer = null;
    var scheduleTableHintScan = function () {
      if (tableHintScanTimer) return;
      tableHintScanTimer = setTimeout(function () {
        tableHintScanTimer = null;
        scanTableScrollHints();
      }, 150);
    };

    document.addEventListener("DOMContentLoaded", function () {
      scanTableScrollHints();
      if (typeof MutationObserver !== "undefined" && document.body) {
        new MutationObserver(scheduleTableHintScan).observe(document.body, { childList: true, subtree: true });
      }
      window.addEventListener("resize", scheduleTableHintScan);
    });
  }

  global.Utils = Utils;
  global.Toast = Toast;
  // ---------------- Tabelas em cartões no celular (10/10/2026) ----------------
  // Para tabelas com a classe .table-cards (ver style.css): copia o texto do
  // cabeçalho de cada coluna para o data-label das células (levando em conta
  // colspan), marca a 1ª célula (e a coluna "Funcionário") como título, a
  // coluna sem cabeçalho como barra de ações e as células com colspan como
  // largura total. Roda sozinho sempre que uma tabela .table-cards muda.
  function cardifyTable(tbl) {
    var heads = [];
    var hr = tbl.querySelector("thead tr");
    if (hr) Array.prototype.forEach.call(hr.children, function (th) {
      var n = Number(th.getAttribute("colspan")) || 1;
      var label = (th.textContent || "").replace(/\s+/g, " ").trim();
      for (var k = 0; k < n; k++) heads.push(label);
    });
    Array.prototype.forEach.call(tbl.querySelectorAll("tbody tr, tfoot tr"), function (tr) {
      var idx = 0, titled = false;
      Array.prototype.forEach.call(tr.children, function (td) {
        var span = Number(td.getAttribute("colspan")) || 1;
        var label = heads[idx];
        if (span > 1) { td.classList.add("tc-full"); if (!titled) { td.classList.add("tc-title"); titled = true; } }
        else if (!label && (td.classList.contains("col-check") || td.querySelector("input[type=checkbox]"))) { td.classList.add("tc-check"); }
        else if (!titled || label === "Funcionário") { td.classList.add("tc-title"); titled = true; }
        else if ((label === "" || label === "Ações") && td.querySelector("button, a")) { td.classList.add("tc-actions"); }
        else if (label && !td.hasAttribute("data-label")) { td.setAttribute("data-label", label); }
        // célula sem conteúdo visível: some do cartão (ex.: Tags vazias)
        if (td.hasAttribute("data-label") && !(td.textContent || "").trim() && !td.querySelector("img, svg, button, input, select, i")) td.classList.add("tc-empty");
        else td.classList.remove("tc-empty");
        idx += span;
      });
    });
  }
  var cardifyQueued = false;
  // Tabelas de lista que viram cartões no celular (Lote B, 29/10/2026). Fica de
  // fora o DRE (matriz de meses: cartão não faz sentido). Só aparência: em tela
  // larga a classe table-cards não tem efeito algum.
  var CARD_TABLE_IDS = ["tbl-upcoming", "tbl-clients", "tbl-products", "tbl-moves", "tbl-consumo", "tbl-chamados",
    "tbl-txn", "tbl-cp", "tbl-commission", "tbl-ec", "tbl-folha", "tbl-history", "tbl-mq", "tbl-mqr-history", "tbl-emp",
    "tbl-rv", "tbl-noshow", "tbl-inactive", "tbl-lowprod", "tbl-recurrence", "tbl-followup", "tbl-sales-breakdown",
    "tbl-cc", "tbl-cat", "tbl-srv", "tbl-roles", "tbl-pacotes", "tbl-paymethods", "tbl-users", "tbl-groups",
    "tbl-approvals", "tbl-log"];
  function cardifyAll() {
    cardifyQueued = false;
    CARD_TABLE_IDS.forEach(function (id) {
      var t = document.getElementById(id);
      if (t && !t.classList.contains("table-cards")) t.classList.add("table-cards");
    });
    Array.prototype.forEach.call(document.querySelectorAll("table.table-cards"), cardifyTable);
  }
  function queueCardify() {
    if (cardifyQueued) return;
    cardifyQueued = true;
    (global.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(cardifyAll);
  }
  if (typeof MutationObserver !== "undefined" && global.document) {
    var startCardify = function () {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          if (muts[i].type === "childList") { queueCardify(); return; }
        }
      }).observe(document.body, { childList: true, subtree: true });
      queueCardify();
    };
    if (document.body) startCardify(); else document.addEventListener("DOMContentLoaded", startCardify);
  }
  Utils.cardifyTables = cardifyAll;

  global.Modal = Modal;
  global.Drawer = Drawer;
  global.ActionMenu = ActionMenu;
})(window);
