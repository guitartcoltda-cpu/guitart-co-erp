/* ============================================================
   Importar Nota de Compra (NF-e de fornecedor) — 17/12/2026
   Pedido do João: importar a nota de compra de mercadoria (ex.: Lowell),
   mostrar os dados identificados e, depois que quem estiver operando
   confirmar, dar ENTRADA no estoque e lançar os BOLETOS em Contas a Pagar.

   Este arquivo só tem funções "puras" (arquivo/texto → dados), testadas em
   test/nfe-compra.test.js. A tela fica em nfe-compra.js.

   Três jeitos de ler a nota, do mais confiável ao menos:
   1. XML da NF-e (o fornecedor manda por e-mail): leitura EXATA — itens,
      códigos, CFOP, descontos/IPI/frete por item e as duplicatas (boletos).
   2. PDF da DANFE gerado pelo sistema do fornecedor (tem texto): o texto é
      lido direto do PDF e passa pelo mesmo leitor do item 3.
   3. DANFE escaneada / foto: leitura de texto por OCR (Tesseract). Tem
      erros de leitura, por isso cada item é conferido (qtd × unitário =
      total), o CFOP é "encaixado" nos CFOPs que a própria nota declara, as
      parcelas são conferidas contra o Valor Financeiro e tudo fica
      editável na tela de conferência.
   ============================================================ */
(function (global) {
  "use strict";

  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function r3(n) { return Math.round((Number(n) || 0) * 1000) / 1000; }
  function strip(s) { return String(s == null ? "" : s).normalize("NFD").replace(/[\u0300-\u036f]/g, ""); }
  function up(s) { return strip(s).toUpperCase(); }

  // ---------------- números ----------------
  // Corrige confusões típicas de OCR dentro de um "número": O→0, C→0
  // (ex.: "3,C0"), l/I→1, S→5, B→8. Só é aplicado em tokens que já têm
  // cara de número (dígitos + vírgula).
  function fixDigits(tok) {
    return String(tok).replace(/[Oo]/g, "0").replace(/[Cc]/g, "0").replace(/[lI]/g, "1").replace(/[S]/g, "5").replace(/[B]/g, "8");
  }
  // "1.487,90" → 1487.9 · "495,9" → 495.9 · "4,00200" → 4.002
  function parseBr(tok) {
    if (tok == null) return null;
    var s = fixDigits(String(tok).trim());
    if (!/^\d{1,3}(\.\d{3})*(,\d{1,4})?$|^\d+(,\d{1,4})?$/.test(s)) return null;
    return Number(s.replace(/\./g, "").replace(",", "."));
  }
  var MONEY_RE = /(?:^|[^\d,.])((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2,4})(?![\d])/g;
  function moneyTokens(line) {
    var out = [], m;
    MONEY_RE.lastIndex = 0;
    while ((m = MONEY_RE.exec(line))) out.push(parseBr(m[1]));
    return out.filter(function (v) { return v != null; });
  }

  // ---------------- chave / CNPJ ----------------
  function keyDigitOk(key) {
    if (!/^\d{44}$/.test(key)) return false;
    var sum = 0, w = 2;
    for (var i = 42; i >= 0; i--) { sum += Number(key[i]) * w; w = w === 9 ? 2 : w + 1; }
    var r = sum % 11, dv = (r === 0 || r === 1) ? 0 : 11 - r;
    return dv === Number(key[43]);
  }
  function keyInfo(key) {
    key = String(key || "").replace(/\D/g, "");
    if (!keyDigitOk(key)) return null;
    return { key: key, cnpj: key.slice(6, 20), model: key.slice(20, 22), serie: String(Number(key.slice(22, 25))), numero: String(Number(key.slice(25, 34))), year: 2000 + Number(key.slice(2, 4)), month: Number(key.slice(4, 6)) };
  }
  function cnpjOk(c) {
    c = String(c || "").replace(/\D/g, "");
    if (c.length !== 14 || /^(\d)\1+$/.test(c)) return false;
    function dv(base) {
      var w = base.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
      var s = 0; for (var i = 0; i < w.length; i++) s += Number(base[i]) * w[i];
      var r = s % 11; return r < 2 ? 0 : 11 - r;
    }
    return dv(c.slice(0, 12)) === Number(c[12]) && dv(c.slice(0, 13)) === Number(c[13]);
  }
  function fmtCnpj(c) {
    c = String(c || "").replace(/\D/g, "");
    return c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : c;
  }
  function fmtNumero(n) { n = String(n || "").replace(/\D/g, "").replace(/^0+/, ""); return n ? Number(n).toLocaleString("pt-BR") : ""; }
  // Procura uma chave de 44 dígitos válida no texto (o OCR às vezes separa
  // os blocos com espaços). Devolve a primeira com dígito verificador ok.
  function keyFromText(text) {
    var lines = String(text || "").split(/\n/);
    for (var i = 0; i < lines.length; i++) {
      var joined = lines[i].replace(/(\d)[ .]+(?=\d)/g, "$1");
      var m, re = /\d{44,}/g;
      while ((m = re.exec(joined))) {
        for (var k = 0; k + 44 <= m[0].length; k++) { var c = m[0].substr(k, 44); if (keyDigitOk(c)) return c; }
      }
    }
    return null;
  }

  // A chave mal lida pelo OCR (letras no lugar de números, um dígito
  // trocado...) ainda serve: a chave é montada com os campos que a nota
  // confirma por outros lugares (mês da emissão, CNPJ, série, número) e só o
  // "código numérico" + dígito verificador vêm da leitura — e o dígito
  // verificador tem que bater.
  var LETTER_DIGIT = { O: "0", o: "0", D: "0", Q: "0", N: "0", U: "0", S: "5", s: "5", I: "1", l: "1", i: "1", "|": "1", B: "8", Z: "2", z: "2", T: "7", G: "6", g: "9", A: "4" };
  function keyHints(text) {
    var out = [];
    String(text || "").split(/\n/).forEach(function (line) {
      var m, re = /[0-9OoDQNUSsIliBZzTGgA|][0-9OoDQNUSsIliBZzTGgA| .]{38,70}[0-9OoDQNUSsIliBZzTGgA|]/g;
      while ((m = re.exec(line))) {
        var raw = m[0].replace(/[ .]/g, "");
        var digits = raw.replace(/[^0-9]/g, "").length;
        if (raw.length < 42 || raw.length > 46 || digits < raw.length * 0.7) continue;
        var mapped = raw.split("").map(function (c) { return LETTER_DIGIT[c] || c; }).join("");
        if (/^\d+$/.test(mapped)) out.push(mapped);
      }
    });
    return out;
  }
  var UF_CODES = ["11", "12", "13", "14", "15", "16", "17", "21", "22", "23", "24", "25", "26", "27", "28", "29", "31", "32", "33", "35", "41", "42", "43", "50", "51", "52", "53"];
  function rebuildKey(hints, f) {
    var cnpj = String(f.cnpj || "").replace(/\D/g, ""), num = String(f.number || "").replace(/\D/g, ""), ser = String(f.series || "").replace(/\D/g, "");
    var mDate = /^(\d{4})-(\d{2})/.exec(f.issueDate || "");
    if (!hints || !hints.length || cnpj.length !== 14 || !num || !ser || !mDate) return null;
    var mid = mDate[1].slice(2) + mDate[2] + cnpj + "55" + ("000" + ser).slice(-3) + ("000000000" + num).slice(-9);
    for (var h = 0; h < hints.length; h++) {
      var hint = hints[h];
      if (hint.length < 44) continue;
      hint = hint.slice(-44); // o OCR às vezes gruda um caractere antes da chave
      var tail = hint.slice(-10); // tpEmis + código numérico + DV
      var uf = hint.slice(0, 2);
      if (UF_CODES.indexOf(uf) >= 0 && keyDigitOk(uf + mid + tail)) return uf + mid + tail;
      var found = UF_CODES.filter(function (u) { return hamming2(u, uf) === 1 && keyDigitOk(u + mid + tail); });
      if (found.length === 1) return found[0] + mid + tail;
    }
    return null;
  }
  function hamming2(a, b) { return (a[0] !== b[0] ? 1 : 0) + (a[1] !== b[1] ? 1 : 0); }

  // ---------------- datas ----------------
  function brDateToIso(s) {
    var m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(s || "");
    if (!m) return null;
    var d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
    if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000 || y > 2100) return null;
    return m[3] + "-" + m[2] + "-" + m[1];
  }

  // ---------------- CFOP ----------------
  // 5910/6910 = bonificação, doação ou brinde · 5911/6911 = amostra grátis:
  // entram no estoque, mas não têm custo (não são cobrados no boleto).
  function isBonusCfop(c) { return /^[56]91[01]$/.test(String(c || "")); }
  var COMMON_CFOPS = ["5101", "5102", "5103", "5104", "5401", "5403", "5405", "5910", "5911", "5949", "6101", "6102", "6401", "6403", "6404", "6910", "6911", "6949"];
  function hamming(a, b) { var d = 0; for (var i = 0; i < 4; i++) if (a[i] !== b[i]) d++; return d; }
  // Encaixa um CFOP lido com erro (ex.: "5916", "5402") no CFOP válido mais
  // próximo — de preferência entre os que a própria nota declara no quadro
  // de totais por operação.
  function snapCfop(c, declared) {
    c = fixDigits(String(c || "")).replace(/\D/g, "");
    var pool = declared && declared.length ? declared : COMMON_CFOPS;
    if (c.length === 5) { // um dígito a mais (ex.: "56910"): tira um e vê se vira um CFOP da nota
      for (var k = 0; k < 5; k++) { var c4 = c.slice(0, k) + c.slice(k + 1); if (pool.indexOf(c4) >= 0) return { cfop: c4, fixed: true }; }
      c = c.slice(1);
    }
    if (c.length !== 4) return { cfop: c, fixed: false };
    if (pool.indexOf(c) >= 0) return { cfop: c, fixed: false };
    var best = null, bd = 9;
    pool.forEach(function (p) { var d = hamming(c, p); if (d < bd) { bd = d; best = p; } });
    if (best && bd <= 1) return { cfop: best, fixed: true };
    if (COMMON_CFOPS.indexOf(c) >= 0) return { cfop: c, fixed: false };
    return { cfop: best && bd <= 2 ? best : c, fixed: !!(best && bd <= 2) };
  }

  // ---------------- descrição ----------------
  var SIZE_TOKEN = /^\d+(?:[.,]\d+)?(?:ML|L|G|KG|MG)$/i;
  function cleanDesc(s) {
    var t = String(s || "")
      .replace(/[“”"’'`´|[\]{}()<>_~^*=+]/g, " ")
      .replace(/([A-Za-zÀ-ú])(\d{1,2}\.\d{1,2}\b)/g, "$1 $2") // "COLORAÇÃO10.0" → "COLORAÇÃO 10.0"
      .replace(/(^|\s)([0-9SOIlB$]{1,2})[.,](\d{1,2})(?=\s|$)/g, function (m0, a, b, c) { // tom com letra: "S$.0" → "5.0"
        if (/^\d+$/.test(b)) return m0;
        var d = b.replace(/[S$]+/g, "5").replace(/O/g, "0").replace(/[Il]/g, "1").replace(/B/g, "8");
        return /^\d{1,2}$/.test(d) ? a + d + "." + c : m0;
      })
      .replace(/\s+/g, " ").trim();
    var toks = t.split(" ");
    var alphaToks = toks.filter(function (x) { return /[A-Za-zÀ-ú]{3,}/.test(x); });
    var upperToks = alphaToks.filter(function (x) { return x === x.toUpperCase(); });
    var upperMostly = alphaToks.length >= 2 && upperToks.length / alphaToks.length >= 0.6;
    function junk(tok) {
      var x = tok.replace(/[^A-Za-zÀ-ú0-9.,]/g, "");
      if (!x) return true;
      if (/^(UNICA|ÚNICA|UNICO|ÚNICO)/i.test(x)) return true;
      if (SIZE_TOKEN.test(x)) return false;
      if (/^\d{1,2}[.,]\d{1,2}$/.test(x)) return false;
      if (/[a-zà-ú]/.test(x) && upperMostly) return true; // DANFE é em maiúsculas: "Iazossonoloco" é NCM mal lido
      return x.length <= 2;
    }
    while (toks.length && junk(toks[toks.length - 1])) toks.pop();
    while (toks.length && /^[^A-Za-zÀ-ú0-9]+$/.test(toks[0])) toks.shift();
    var res = toks.join(" ").replace(/[-,.;:/]+$/, "").trim();
    return upperMostly ? res.toUpperCase() : res; // "coLORAÇÃO" → "COLORAÇÃO"
  }
  // Texto de uma linha de continuação (descrição quebrada em 2 linhas no
  // DANFE): só palavras em MAIÚSCULAS com 3+ letras e medidas (400G, 1L).
  function continuationWords(line) {
    return String(line || "").replace(/[|[\]{}()“”"'`]/g, " ").split(/\s+/).map(function (w) { return w.replace(/[,.;:]+$/, ""); }).filter(function (w) {
      if (SIZE_TOKEN.test(w)) return true;
      if (/^(UNICA|ÚNICA|UNICO|ÚNICO)$/i.test(w)) return false;
      return /^[A-ZÀ-Ý]{3,}$/.test(w);
    });
  }
  // "SHAMPOO 2,5L" → {unit:"ml", size:2500} · "DESCOLORANTE 400G" → {unit:"g", size:400}
  function packageFromDesc(desc) {
    var m = /(\d+(?:[.,]\d+)?)\s*(ML|L|KG|G)\b/i.exec(up(desc));
    if (!m) return null;
    var v = Number(m[1].replace(",", ".")), u = m[2].toUpperCase();
    if (!(v > 0)) return null;
    if (u === "L") return { unit: "ml", size: Math.round(v * 1000) };
    if (u === "ML") return { unit: "ml", size: Math.round(v) };
    if (u === "KG") return { unit: "g", size: Math.round(v * 1000) };
    return { unit: "g", size: Math.round(v) };
  }

  // ---------------- linha de item do DANFE ----------------
  // Formato típico: CÓDIGO | DESCRIÇÃO | NCM | CST | CFOP | QTD | UN | V.UNIT | V.TOTAL | BC ICMS | ...
  var ITEM_RE = /(?:^|\s)([0-9OoSs]{4,5})\s+([0-9OoCcl]{1,6}(?:[.,][0-9OoCcl]{1,4})?)\s*([A-Za-z]{1,4})\s+((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2,4})\s+((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})/;
  function parseItemLine(raw, declaredCfops) {
    var line = String(raw || "").replace(/[|[\]{}()\/!]/g, " ").replace(/[“”"’`´]/g, " ").replace(/[—–]+/g, " ").replace(/\s-+\s/g, " ").replace(/\s+/g, " ").trim();
    var m = ITEM_RE.exec(line);
    if (!m) return null;
    var unitTok = m[3].toUpperCase();
    var UNITS = /^(UN|UND|UNID|PC|PCT|CX|FR|KG|G|L|ML|LT|KIT|PAR|DZ|TB|BIS|POT|FRS|CJ|RL|M)$/;
    if (!UNITS.test(unitTok) && unitTok.length >= 3 && UNITS.test(unitTok.slice(1))) unitTok = unitTok.slice(1); // "JUN" → "UN"
    if (!UNITS.test(unitTok)) return null;
    var qty = parseBr(m[2]);
    var unitPrice = parseBr(m[4]);
    var total = parseBr(m[5]);
    if (!(qty > 0) || unitPrice == null || total == null) return null;
    var notes = [];
    var after = moneyTokens(line.slice(m.index + m[0].length));
    // confere qtd × unitário = total; se não bater, tenta o próximo número
    // (BC do ICMS costuma repetir o total) antes de marcar para conferência.
    var ok = Math.abs(r2(qty * unitPrice) - total) <= 0.02;
    if (!ok && after.length && Math.abs(r2(qty * unitPrice) - after[0]) <= 0.02) { total = after[0]; ok = true; }
    if (!ok && unitPrice > 0 && Math.abs(Math.round(total / unitPrice) - total / unitPrice) < 0.005) {
      notes.push("Quantidade lida como " + String(qty).replace(".", ",") + " e corrigida pela conta (total ÷ unitário) para " + Math.round(total / unitPrice) + ".");
      qty = Math.round(total / unitPrice); ok = true; var qtyFixed = true;
    }
    // o total confirmado pela base do ICMS (o número seguinte repete o
    // total) e a qtd inteira: o unitário mal lido (38,99 → 38,90) sai da conta
    if (!ok && after.length && Math.abs(after[0] - total) <= 0.001 && qty === Math.round(qty)) {
      var up2 = r2(total / qty);
      if (Math.abs(r2(up2 * qty) - total) <= 0.001 && Math.abs(up2 - unitPrice) <= Math.max(1, unitPrice * 0.1)) {
        notes.push("Valor unitário lido como " + unitPrice.toFixed(2).replace(".", ",") + " e corrigido pela conta (total ÷ qtd) para " + up2.toFixed(2).replace(".", ",") + ".");
        unitPrice = up2; ok = true; qtyFixed = true;
      }
    }
    if (!ok) notes.push("Qtd × valor unitário não bate com o total — confira.");
    var snap = snapCfop(m[1], declaredCfops);
    if (snap.fixed) notes.push("CFOP lido como " + m[1] + " e ajustado para " + snap.cfop + ".");
    // antes do CFOP: código + descrição + NCM (8 dígitos) + CST
    var pre = line.slice(0, m.index + (m[0][0] === " " ? 1 : 0)).trim();
    var ncm = "";
    var nm = /([0-9sSoO]{8})(?:\s+[0-9oO]{3})?\s*$/.exec(pre);
    if (nm && (nm[1].replace(/\D/g, "").length >= 5)) { ncm = fixDigits(nm[1]); pre = pre.slice(0, nm.index).trim(); }
    else pre = pre.replace(/\s+[0-9]{3}\s*$/, "").trim();
    var code = "";
    var cm = /^[^A-Za-z0-9]*([0-9]{1,3}[. ][0-9]{3}[. ][0-9OoCc]{2,8}|[0-9][0-9.OoCc]{3,17}(?: [0-9][0-9.]{2,12})?)\s+/.exec(pre);
    if (cm) { code = cm[1].replace(/ /g, "."); pre = pre.slice(cm[0].length); }
    var desc = cleanDesc(pre);
    return {
      code: code, ean: "", desc: desc, ncm: ncm, cfop: snap.cfop, cfopRaw: m[1], unit: unitTok, qty: r3(qty),
      unitPrice: r2(unitPrice), total: r2(total), discount: 0, extras: 0,
      bonus: isBonusCfop(snap.cfop), check: !ok || snap.fixed || !desc || !!qtyFixed, notes: notes
    };
  }

  // Cabeçalhos "rótulo  rótulo  rótulo" com os valores na linha de baixo
  // (quadro CÁLCULO DO IMPOSTO). Mapeia por posição quando a contagem bate.
  var TOTAL_LABELS = [
    [/TOTAL\s*(DOS\s*)?PRODUTOS/, "vProd"], [/FRETE/, "vFrete"], [/SEGURO/, "vSeg"], [/DESCONTO/, "vDesc"],
    [/OUTRAS\s*DESP/, "vOutro"], [/^(VALOR|VLR)\.?\s*(DO\s*)?IPI$/, "vIPI"], [/ICMS\s*SUBST|VALOR\s*(DO\s*)?ICMS\s*ST/, "vST"],
    [/TOTAL\s*GERAL|TOTAL\s*DA\s*NOTA/, "vNF"]
  ];
  function parseTotals(lines) {
    var out = {};
    for (var i = 0; i < lines.length - 1; i++) {
      var L = up(lines[i]).replace(/[|[\]]/g, " ");
      if (!/(VALOR|VLR|BASE|TOTAL)/.test(L) || moneyTokens(L).length) continue;
      var labels = L.split(/\s{2,}/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (labels.length < 2) continue;
      var vals = null;
      for (var j = i + 1; j <= Math.min(i + 2, lines.length - 1); j++) { var mt = moneyTokens(lines[j]); if (mt.length) { vals = mt; break; } }
      if (!vals || vals.length !== labels.length) continue;
      labels.forEach(function (lab, idx) {
        if (/^BASE/.test(lab)) return;
        for (var k = 0; k < TOTAL_LABELS.length; k++) {
          if (TOTAL_LABELS[k][0].test(lab)) { if (out[TOTAL_LABELS[k][1]] == null) out[TOTAL_LABELS[k][1]] = vals[idx]; break; }
        }
      });
    }
    return out;
  }

  // ---------------- DANFE em texto (OCR ou PDF com texto) ----------------
  function parseDanfeText(text) {
    var lines = String(text || "").replace(/\r/g, "").split("\n");
    var U = lines.map(up);
    var out = { source: "danfe", key: null, number: "", series: "", issueDate: null, entryDate: null,
      supplier: { name: "", cnpj: "" }, totals: {}, financialValue: null, installments: [], items: [], cfopTotals: {}, order: "", warnings: [] };

    // chave
    var key = keyFromText(text);
    var ki = key ? keyInfo(key) : null;
    if (ki) { out.key = key; out.number = ki.numero; out.series = ki.serie; out.supplier.cnpj = ki.cnpj; }
    else out.keyHints = keyHints(text);

    // emitente
    for (var i = 0; i < lines.length; i++) {
      var em = /A[OC0]\s+LADO(?:\s+DE)?\s*:?\s+(.+)$/i.exec(lines[i]);
      if (em) { out.supplier.name = em[1].replace(/[|[\]]/g, " ").replace(/^[\s—–:\-]+/, "").replace(/\s{2,}.*$/, "").replace(/\s+NF-?E\s*$/i, "").trim(); if (out.supplier.name.length > 3) break; }
    }
    if (!out.supplier.cnpj) {
      var cm, cre = /(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})/g;
      while ((cm = cre.exec(text))) { if (cnpjOk(cm[1])) { out.supplier.cnpj = cm[1].replace(/\D/g, ""); break; } }
    }
    // número / série (quando a chave não foi lida)
    if (!out.number) {
      for (i = 0; i < U.length; i++) {
        var nm = /N[UO]MERO\s*:?\s*(\d{1,3}(?:\.\d{3})+|\d{3,9})\b/.exec(U[i]) || /N[º°O]\s*:?\s*\d?\s+(\d{1,3}(?:\.\d{3})+)\b/.exec(U[i]);
        if (nm) { out.number = String(Number(nm[1].replace(/\./g, ""))); break; }
      }
    }
    if (!out.series) { for (i = 0; i < U.length; i++) { var sm = /S[EÉ]RIE\s*:?\s*(\d{1,3})\b/.exec(U[i]); if (sm) { out.series = String(Number(sm[1])); break; } } }

    // datas: emissão (1ª data depois de "DATA DA EMISSÃO") e saída/entrada (a seguinte)
    for (i = 0; i < U.length; i++) {
      if (/DATA\s*(DA|DE)?\s*EMISS/.test(U[i])) {
        var ds = [];
        for (var j = i; j < Math.min(U.length, i + 4); j++) {
          var dm, dre = /(\d{2}\/\d{2}\/\d{4})/g;
          while ((dm = dre.exec(lines[j]))) { var iso = brDateToIso(dm[1]); if (iso) ds.push(iso); }
        }
        if (ds.length) { out.issueDate = ds[0]; if (ds[1] && ds[1] >= ds[0]) out.entryDate = ds[1]; }
        break;
      }
    }

    // fatura / duplicatas
    var fStart = -1, fEnd = U.length;
    for (i = 0; i < U.length; i++) { if (/FATURA|DUPLICATA/.test(U[i])) { fStart = i; break; } }
    if (fStart >= 0) {
      for (i = fStart + 1; i < U.length; i++) { if (/CALCULO\s*DO\s*IMPOSTO|IMPOSTO|TRANSPORTADOR/.test(U[i])) { fEnd = i; break; } }
      var fin = /VALOR\s*(?:FINANCEIRO|L[IÍ]QUIDO)\s*:?\s*R?\$?\s*((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})/.exec(U.slice(fStart, fEnd + 1).join("  "));
      if (fin) out.financialValue = parseBr(fin[1]);
      for (i = fStart; i < fEnd; i++) {
        // vencimento seguido do valor; se o valor saiu ilegível, a parcela
        // entra sem valor e é completada pelo Valor Financeiro (ver finalize)
        var dup, dre2 = /(\d{2}\/\d{2}\/\d{4})(?:\s+(?:R\$\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+),\d{1,2})(?![\d\/]))?/g;
        while ((dup = dre2.exec(lines[i]))) {
          var due = brDateToIso(dup[1]);
          if (due) out.installments.push({ dueDate: due, amount: dup[2] ? parseBr(dup[2]) : null });
        }
      }
      // datas que não são vencimento (ex.: emissão na mesma faixa) sem valor e antes da fatura: descarta se todas forem sem valor
      if (out.installments.length && out.installments.every(function (p) { return p.amount == null; })) out.installments = [];
    }
    if (out.financialValue != null) out.financialFromFatura = true;
    else {
      // fora do quadro FATURA (ignora o "VALOR FINANCEIRO R$0,00" dos brindes no quadro de totais por CFOP)
      U.forEach(function (L) {
        if (out.financialValue != null || /^\W*[1-7]\d{3}\s/.test(L)) return;
        var vf = /VALOR\s*FINANCEIRO\s*R?\$?\s*((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})/.exec(L);
        if (vf && parseBr(vf[1]) > 0) out.financialValue = parseBr(vf[1]);
      });
    }

    // totais por operação ("5102 VENDA DE MERCADORIA R$ 1.487,90")
    var declared = [];
    U.forEach(function (L) {
      var om, ore = /\b([1-7]\d{3})\s+[A-Z][A-Z .\-]{2,40}?R\$\s*((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})/g;
      while ((om = ore.exec(L))) { out.cfopTotals[om[1]] = parseBr(om[2]); if (declared.indexOf(om[1]) < 0) declared.push(om[1]); }
    });
    var pm = /PEDIDO(?:\(S\))?\s*:?\s*(\d{3,})/.exec(U.join("\n"));
    if (pm) out.order = pm[1];

    out.totals = parseTotals(lines);

    // itens (+ linhas de continuação da descrição)
    var last = null;
    for (i = 0; i < lines.length; i++) {
      var it = parseItemLine(lines[i], declared);
      if (it) { out.items.push(it); last = it; continue; }
      // parece linha de item (NCM + valores) mas não deu para ler: avisa e não
      // gruda a continuação dela no item anterior
      if (last && moneyTokens(lines[i]).length >= 2 && /\b(UN|UND|PC|CX|KG|FR|LT)\b/i.test(lines[i])) {
        out.unreadLines = (out.unreadLines || []).concat([lines[i].replace(/\s+/g, " ").trim().slice(0, 90)]);
        last = null; continue;
      }
      if (!last) continue;
      if (/DADOS\s*ADICIONAIS|INFORMA[CÇ][OÕ]ES\s*COMPLEMENTARES|CALCULO\s*DO\s*ISSQN|RESERVADO\s*AO\s*FISCO/.test(U[i])) { last = null; continue; }
      if (moneyTokens(lines[i]).length) continue;
      var words = continuationWords(lines[i]);
      if (words.length) last.desc = cleanDesc(last.desc + " " + words.join(" "));
    }
    finalize(out);
    return out;
  }

  // Altura de tom pela descrição (escala universal de coloração):
  // "LOURO MUITO CLARO" = 9, "CASTANHO CLARO" = 5... A ordem importa (do
  // nome mais longo para o mais curto).
  var LEVEL_NAMES = [
    [/LOURO\s+ULTRA\s+CLARO/, 12], [/LOURO\s+EXTRA\s+CLARO|LOURO\s+CLARISSIMO/, 10], [/LOURO\s+MUITO\s+CLARO/, 9],
    [/LOURO\s+CLARO/, 8], [/LOURO\s+ESCURO/, 6], [/LOURO\s+MEDIO|LOURO/, 7],
    [/CASTANHO\s+CLARO/, 5], [/CASTANHO\s+MEDIO/, 4], [/CASTANHO\s+ESCURO/, 3], [/CASTANHO/, 4], [/PRETO\s+AZULADO|PRETO/, 1]
  ];
  function levelFromName(desc) {
    var U = up(desc);
    for (var i = 0; i < LEVEL_NAMES.length; i++) if (LEVEL_NAMES[i][0].test(U)) return LEVEL_NAMES[i][1];
    return null;
  }
  // Só na leitura por imagem (OCR): confere o tom lido com o nome da cor e
  // recupera a palavra "COLORAÇÃO" quando o OCR a destruiu (ex.: "RR 5.7").
  function fixColorItems(out) {
    var famWords = {};
    out.items.forEach(function (it) {
      var t = tokens(it.desc);
      if (shadeOf(it.desc) && familyOf(t) === "cor") famWords[t[0]] = (famWords[t[0]] || 0) + 1;
    });
    var commonFam = Object.keys(famWords).sort(function (a, b) { return famWords[b] - famWords[a]; })[0] || null;
    var origFam = null;
    out.items.forEach(function (it) {
      var sh = shadeOf(it.desc);
      if (!sh) return;
      var t = tokens(it.desc);
      if (!familyOf(t) && commonFam && t.length > 1 && t[0].length <= 4 && /^\d/.test(t[1])) {
        var w = it.desc.split(" ");
        origFam = origFam || (out.items.find(function (x) { return up(x.desc.split(" ")[0]) === commonFam; }) || {}).desc;
        var famWord = origFam ? origFam.split(" ")[0] : commonFam;
        it.notes.push("Início da descrição lido como \"" + w[0] + "\" — trocado por \"" + famWord + "\".");
        w[0] = famWord; it.desc = w.join(" "); it.check = true;
        t = tokens(it.desc);
      }
      if (familyOf(t) !== "cor") return;
      var parts = sh.split("."), lv = levelFromName(it.desc);
      if (lv && Number(parts[0]) > 0 && Number(parts[0]) !== lv) {
        var fixed = lv + "." + parts[1];
        it.notes.push("Tom lido como " + sh + ", mas a descrição diz nível " + lv + " — ajustado para " + fixed + ". Confira na nota.");
        it.desc = it.desc.replace(new RegExp("(^|\\s)" + sh.replace(".", "[.,]") + "(?=\\s|$)"), "$1" + fixed);
        it.check = true;
      }
    });
    // o mesmo tom duas vezes na mesma nota (fora brinde do mesmo item) é suspeito
    var seen = {};
    out.items.forEach(function (it) {
      var k = (familyOf(tokens(it.desc)) || "") + "|" + (shadeOf(it.desc) || "");
      if (!shadeOf(it.desc)) return;
      if (seen[k] && seen[k].bonus === it.bonus) { it.check = true; seen[k].check = true; it.notes.push("Mesmo tom de outro item desta nota — confira."); }
      seen[k] = it;
    });
  }

  // Conferências finais (vale para DANFE e XML)
  function finalize(out) {
    if (out.source === "danfe" && !out._colorChecked) { fixColorItems(out); out._colorChecked = true; }
    // CFOP: com os CFOPs declarados no quadro de totais (às vezes só na
    // página 2), encaixa de novo os que ficaram fora deles
    var declared = Object.keys(out.cfopTotals || {});
    if (out.source === "danfe" && declared.length) {
      out.items.forEach(function (it) {
        if (declared.indexOf(it.cfop) >= 0) return;
        var sn = snapCfop(it.cfopRaw || it.cfop, declared);
        if (declared.indexOf(sn.cfop) < 0) return;
        it.notes = it.notes.filter(function (n) { return n.indexOf("CFOP lido como") !== 0; });
        it.notes.push("CFOP lido como " + (it.cfopRaw || it.cfop) + " e ajustado para " + sn.cfop + ".");
        it.cfop = sn.cfop; it.bonus = isBonusCfop(sn.cfop); it.check = true;
      });
    }
    if (!out.key && out.keyHints && out.keyHints.length) {
      var rk = rebuildKey(out.keyHints, { cnpj: out.supplier.cnpj, number: out.number, series: out.series, issueDate: out.issueDate });
      if (rk) out.key = rk;
    }
    if (out.unreadLines && out.unreadLines.length) {
      out.unreadLines = out.unreadLines.filter(function (l, i, a) { return a.indexOf(l) === i; });
      out.warnings = out.warnings.filter(function (w) { return w.indexOf("Linha(s) de item") !== 0; });
      out.warnings.push("Linha(s) de item que não consegui ler — inclua com \"Adicionar item\": " + out.unreadLines.join(" · "));
    }
    // parcela com valor ilegível: completa com o que falta para o Valor Financeiro
    var missing = (out.installments || []).filter(function (p) { return p.amount == null; });
    if (missing.length) {
      if (missing.length === 1 && out.financialValue != null) {
        var known = r2(out.installments.reduce(function (a, p) { return a + (p.amount || 0); }, 0));
        missing[0].amount = r2(out.financialValue - known); missing[0].fixed = true;
        if (out.warnings.indexOf("O valor de uma parcela saiu ilegível e foi completado pelo Valor Financeiro da nota.") < 0) out.warnings.push("O valor de uma parcela saiu ilegível e foi completado pelo Valor Financeiro da nota.");
      } else missing.forEach(function (p) { p.amount = 0; });
    }
    var buy = out.items.filter(function (i) { return !i.bonus; });
    var bonus = out.items.filter(function (i) { return i.bonus; });
    var sumBuy = r2(buy.reduce(function (s, i) { return s + i.total; }, 0));
    var sumBonus = r2(bonus.reduce(function (s, i) { return s + i.total; }, 0));
    out.sumPurchased = sumBuy; out.sumBonus = sumBonus;
    // parcelas: o OCR às vezes corta o último centavo ("495,9") — se só uma
    // parcela não fecha com o Valor Financeiro por menos de R$ 1, ajusta.
    if (out.installments.length && out.financialValue != null) {
      var s = r2(out.installments.reduce(function (a, p) { return a + p.amount; }, 0));
      var diff = r2(out.financialValue - s);
      if (diff !== 0 && Math.abs(diff) < 1) {
        var lastP = out.installments[out.installments.length - 1];
        lastP.amount = r2(lastP.amount + diff); lastP.fixed = true;
        out.warnings.push("A última parcela foi ajustada em " + (diff > 0 ? "+" : "") + diff.toFixed(2).replace(".", ",") + " para fechar com o Valor Financeiro da nota (leitura cortada).");
      }
    }
    out.installments.forEach(function (p, idx) { p.n = idx + 1; });
    // custo unitário: valor do item + rateio de frete/IPI/ST/outras − desconto (só itens comprados)
    if (out.source === "danfe") {
      var t = out.totals || {};
      var extra = r2((t.vFrete || 0) + (t.vSeg || 0) + (t.vOutro || 0) + (t.vIPI || 0) + (t.vST || 0) - (t.vDesc || 0));
      buy.forEach(function (i) { i.extras = sumBuy > 0 ? r2(extra * i.total / sumBuy) : 0; });
    }
    out.items.forEach(function (i) {
      i.unitCost = i.bonus ? 0 : (i.qty > 0 ? r2((i.total - (i.discount || 0) + (i.extras || 0)) / i.qty) : i.unitPrice);
    });
    // confere a soma dos itens contra os totais que a nota declara
    var checks = [];
    Object.keys(out.cfopTotals || {}).forEach(function (c) {
      var s = r2(out.items.filter(function (i) { return i.cfop === c; }).reduce(function (a, i) { return a + i.total; }, 0));
      if (Math.abs(s - out.cfopTotals[c]) > 0.05) checks.push("Itens com CFOP " + c + " somam R$ " + s.toFixed(2).replace(".", ",") + ", mas a nota declara R$ " + out.cfopTotals[c].toFixed(2).replace(".", ",") + ".");
    });
    if (out.totals && out.totals.vProd != null) {
      var all = r2(sumBuy + sumBonus);
      if (Math.abs(all - out.totals.vProd) > 0.05) checks.push("A soma dos itens lidos (R$ " + all.toFixed(2).replace(".", ",") + ") não bate com o total de produtos da nota (R$ " + out.totals.vProd.toFixed(2).replace(".", ",") + ") — pode faltar item.");
    }
    if (out.financialValue != null && out.installments.length) {
      var si = r2(out.installments.reduce(function (a, p) { return a + p.amount; }, 0));
      if (Math.abs(si - out.financialValue) > 0.02) checks.push("As parcelas somam R$ " + si.toFixed(2).replace(".", ",") + " e o Valor Financeiro é R$ " + out.financialValue.toFixed(2).replace(".", ",") + ".");
    }
    out.checks = checks;
    out.supplier.cnpjFmt = fmtCnpj(out.supplier.cnpj);
    out.numberFmt = fmtNumero(out.number);
    return out;
  }

  // Junta o resultado de várias páginas/arquivos da MESMA nota.
  function merge(list) {
    list = (list || []).filter(Boolean);
    if (!list.length) return null;
    var out = list[0];
    for (var k = 1; k < list.length; k++) {
      var b = list[k];
      if (!out.key && b.key) out.key = b.key;
      if (!out.number && b.number) out.number = b.number;
      if (!out.series && b.series) out.series = b.series;
      if (!out.issueDate && b.issueDate) out.issueDate = b.issueDate;
      if (!out.entryDate && b.entryDate) out.entryDate = b.entryDate;
      if (!out.supplier.name && b.supplier.name) out.supplier.name = b.supplier.name;
      if (!out.supplier.cnpj && b.supplier.cnpj) out.supplier.cnpj = b.supplier.cnpj;
      if (b.financialValue > 0 && (!(out.financialValue > 0) || (b.financialFromFatura && !out.financialFromFatura))) { out.financialValue = b.financialValue; out.financialFromFatura = b.financialFromFatura; }
      if (!out.installments.length && b.installments.length) out.installments = b.installments;
      if (!out.order && b.order) out.order = b.order;
      Object.keys(b.cfopTotals || {}).forEach(function (c) { if (out.cfopTotals[c] == null) out.cfopTotals[c] = b.cfopTotals[c]; });
      Object.keys(b.totals || {}).forEach(function (c) { if (out.totals[c] == null) out.totals[c] = b.totals[c]; });
      out.items = out.items.concat(b.items || []);
      out.warnings = out.warnings.concat(b.warnings || []);
      out.keyHints = (out.keyHints || []).concat(b.keyHints || []);
      out.unreadLines = (out.unreadLines || []).concat(b.unreadLines || []);
    }
    if (out.key) { var ki = keyInfo(out.key); if (ki) { out.number = ki.numero; out.series = ki.serie; out.supplier.cnpj = ki.cnpj; } }
    out.warnings = out.warnings.filter(function (w, i, arr) { return arr.indexOf(w) === i; });
    return finalize(out);
  }

  // ---------------- BOLETO (18/12/2026) ----------------
  // Pedido do João: o arquivo da NOTA não vai mais anexado nas contas a
  // pagar. Se junto com a nota vierem os BOLETOS (PDF/foto), cada boleto é
  // reconhecido, lido (vencimento e valor) e anexado à sua parcela; se não
  // vier boleto, a parcela fica sem anexo (anexa-se depois em Contas a Pagar).
  var BOLETO_MARKS = [/LINHA\s*DIGIT/, /FICHA\s*DE\s*COMPENSA/, /BENEFICIARIO|CEDENTE/, /NOSSO\s*N[UO]MERO/, /LOCAL\s*DE\s*PAGAMENTO/, /PAGAVEL/,
    /VALOR\s*DO\s*DOCUMENTO/, /AGENCIA\s*\/?\s*CODIGO/, /RECIBO\s*DO\s*(PAGADOR|SACADO)/, /CARTEIRA/, /ESPECIE\s*DOC/, /AUTENTICA[CG]AO\s*MECANICA/];
  function isBoletoText(text) {
    var U = up(text);
    if (/DANFE|DOCUMENTO\s*AUXILIAR\s*DA\s*NOTA/.test(U)) return false;
    var hits = BOLETO_MARKS.filter(function (re) { return re.test(U); }).length;
    return hits >= 3 || (hits >= 1 && !!boletoLineFromText(text));
  }
  function mod10(num) {
    var sum = 0, w = 2;
    for (var i = num.length - 1; i >= 0; i--) { var p = Number(num[i]) * w; sum += p > 9 ? Math.floor(p / 10) + (p % 10) : p; w = w === 2 ? 1 : 2; }
    return (10 - (sum % 10)) % 10;
  }
  function mod11Barcode(code43) {
    var sum = 0, w = 2;
    for (var i = code43.length - 1; i >= 0; i--) { sum += Number(code43[i]) * w; w = w === 9 ? 2 : w + 1; }
    var dv = 11 - (sum % 11);
    return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
  }
  // Linha digitável de boleto bancário (47 dígitos) com os 3 dígitos dos
  // campos e o dígito geral conferidos.
  function boletoLineOk(d) {
    if (!/^\d{47}$/.test(d)) return false;
    if (mod10(d.slice(0, 9)) !== Number(d[9]) || mod10(d.slice(10, 20)) !== Number(d[20]) || mod10(d.slice(21, 31)) !== Number(d[31])) return false;
    var bar = d.slice(0, 4) + d.slice(33, 47) + d.slice(4, 9) + d.slice(10, 20) + d.slice(21, 31);
    return mod11Barcode(bar) === Number(d[32]);
  }
  function boletoLineFromText(text) {
    var lines = String(text || "").split(/\n/);
    for (var i = 0; i < lines.length; i++) {
      var joined = lines[i].replace(/(\d)[ .]+(?=\d)/g, "$1");
      var m, re = /\d{47,}/g;
      while ((m = re.exec(joined))) {
        for (var k = 0; k + 47 <= m[0].length; k++) { var c = m[0].substr(k, 47); if (boletoLineOk(c)) return c; }
      }
    }
    return null;
  }
  function isoAddDays(iso, n) { var d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((new Date(a + "T12:00:00Z") - new Date(b + "T12:00:00Z")) / 864e5); }
  // Fator de vencimento: dias desde 07/10/1997; ao chegar em 9999
  // (21/02/2025) recomeçou em 1000 (22/02/2025). Fica a data mais perto da
  // data de referência (emissão da nota).
  function dueFromFactor(factor, refIso) {
    factor = Number(factor);
    if (!(factor > 0)) return null;
    var a = isoAddDays("1997-10-07", factor), b = factor >= 1000 ? isoAddDays("2025-02-22", factor - 1000) : null;
    if (!b) return a;
    var ref = refIso || new Date().toISOString().slice(0, 10);
    return Math.abs(daysBetween(a, ref)) <= Math.abs(daysBetween(b, ref)) ? a : b;
  }
  function parseBoleto(text, refIso) {
    var out = { dueDate: null, amount: null, line: null, fromLine: false };
    var line = boletoLineFromText(text);
    if (line) {
      out.line = line;
      out.dueDate = dueFromFactor(line.slice(33, 37), refIso);
      var v = Number(line.slice(37, 47)) / 100;
      out.amount = v > 0 ? r2(v) : null;
      out.fromLine = true;
    }
    var lines = String(text || "").split(/\n/), U = lines.map(up);
    function after(re, getter) {
      for (var i = 0; i < U.length; i++) {
        var m = re.exec(U[i]);
        if (!m) continue;
        var v = getter(lines[i].slice(m.index + m[0].length)); if (v != null) return v;
        for (var j = i + 1; j <= Math.min(i + 2, lines.length - 1); j++) { v = getter(lines[j]); if (v != null) return v; }
      }
      return null;
    }
    var dLab = after(/VENCIMENTO/, function (s) { var m = /(\d{2}\/\d{2}\/\d{4})/.exec(s); return m ? brDateToIso(m[1]) : null; });
    var vLab = after(/VALOR\s*(DO\s*)?DOCUMENTO|VALOR\s*COBRADO/, function (s) { var t = moneyTokens(s).filter(function (x) { return x > 0; }); return t.length ? t[0] : null; });
    if (!out.dueDate && dLab) out.dueDate = dLab;
    if (out.amount == null && vLab != null) out.amount = vLab;
    out.labelsAgree = !out.fromLine || ((!dLab || dLab === out.dueDate) && (vLab == null || Math.abs(vLab - out.amount) < 0.01));
    return out;
  }
  // Liga cada boleto a uma parcela: 1º pelo vencimento, depois pelo valor,
  // e por fim pela ordem (se sobrar exatamente o mesmo número dos dois lados).
  // Devolve, para cada parcela, o índice do boleto (ou -1).
  function matchBoletos(installments, boletos) {
    var res = installments.map(function () { return -1; }), used = {};
    function pass(test) {
      installments.forEach(function (p, i) {
        if (res[i] >= 0) return;
        for (var k = 0; k < boletos.length; k++) { if (used[k]) continue; if (test(p, boletos[k])) { res[i] = k; used[k] = true; return; } }
      });
    }
    pass(function (p, b) { return b.dueDate && p.dueDate === b.dueDate && (b.amount == null || p.amount == null || Math.abs(b.amount - p.amount) < 0.01); });
    pass(function (p, b) { return b.dueDate && p.dueDate === b.dueDate; });
    pass(function (p, b) { return b.amount != null && p.amount != null && Math.abs(b.amount - p.amount) < 0.01 && !b.dueDate; });
    var freeP = res.map(function (r, i) { return r < 0 ? i : -1; }).filter(function (i) { return i >= 0; });
    var freeB = boletos.map(function (b, k) { return used[k] ? -1 : k; }).filter(function (k) { return k >= 0; });
    if (freeP.length && freeP.length === freeB.length && freeB.every(function (k) { return !boletos[k].dueDate; })) freeP.forEach(function (i, n) { res[i] = freeB[n]; });
    return res;
  }

  // ---------------- XML da NF-e ----------------
  function parseXml(xmlText, DOMParserImpl) {
    var P = DOMParserImpl || global.DOMParser;
    var doc = new P().parseFromString(String(xmlText || ""), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("O arquivo XML está corrompido ou não é uma NF-e.");
    function all(el, name) { return el ? Array.prototype.slice.call(el.getElementsByTagName(name)) : []; }
    function first(el, name) { var a = all(el, name); return a[0] || null; }
    function txt(el, name) { var e = first(el, name); return e ? String(e.textContent || "").trim() : ""; }
    function num(el, name) { var v = txt(el, name); return v ? Number(v) : 0; }
    var inf = first(doc, "infNFe");
    if (!inf) throw new Error("Esse XML não é de uma NF-e (não achei <infNFe>).");
    var ide = first(inf, "ide"), emit = first(inf, "emit"), tot = first(inf, "ICMSTot"), cobr = first(inf, "cobr");
    var out = { source: "xml", key: null, number: txt(ide, "nNF"), series: txt(ide, "serie"),
      issueDate: (txt(ide, "dhEmi") || txt(ide, "dEmi")).slice(0, 10) || null,
      entryDate: (txt(ide, "dhSaiEnt") || txt(ide, "dSaiEnt")).slice(0, 10) || null,
      supplier: { name: txt(emit, "xNome"), fantasy: txt(emit, "xFant"), cnpj: txt(emit, "CNPJ") || txt(emit, "CPF") },
      totals: {}, financialValue: null, installments: [], items: [], cfopTotals: {}, order: "", warnings: [] };
    var id = (inf.getAttribute("Id") || "").replace(/^NFe/, "");
    if (keyDigitOk(id)) out.key = id;
    if (tot) ["vProd", "vNF", "vDesc", "vFrete", "vSeg", "vOutro", "vIPI", "vST"].forEach(function (k) { if (txt(tot, k)) out.totals[k] = num(tot, k); });
    all(inf, "det").forEach(function (det) {
      var p = first(det, "prod"), imp = first(det, "imposto");
      var cfop = txt(p, "CFOP");
      var ipi = first(imp, "IPI");
      var item = {
        code: txt(p, "cProd"), ean: /^\d{8,14}$/.test(txt(p, "cEAN")) ? txt(p, "cEAN") : "",
        desc: txt(p, "xProd"), ncm: txt(p, "NCM"), cfop: cfop, unit: (txt(p, "uCom") || "UN").toUpperCase(),
        qty: r3(num(p, "qCom")), unitPrice: r2(num(p, "vUnCom")), total: r2(num(p, "vProd")),
        discount: r2(num(p, "vDesc")),
        extras: r2(num(p, "vFrete") + num(p, "vSeg") + num(p, "vOutro") + (ipi ? num(ipi, "vIPI") : 0) + (imp ? num(imp, "vICMSST") + num(imp, "vFCPST") : 0)),
        bonus: isBonusCfop(cfop), check: false, notes: []
      };
      out.items.push(item);
    });
    if (cobr) {
      var fat = first(cobr, "fat");
      if (fat && txt(fat, "vLiq")) out.financialValue = num(fat, "vLiq");
      all(cobr, "dup").forEach(function (d) { out.installments.push({ number: txt(d, "nDup"), dueDate: txt(d, "dVenc").slice(0, 10), amount: r2(num(d, "vDup")) }); });
      if (out.financialValue == null && out.installments.length) out.financialValue = r2(out.installments.reduce(function (a, p) { return a + p.amount; }, 0));
    }
    var tPag = all(inf, "tPag").map(function (e) { return String(e.textContent || "").trim(); });
    out.paymentHint = tPag.indexOf("15") >= 0 ? "Boleto" : tPag.indexOf("17") >= 0 ? "Pix" : tPag.indexOf("03") >= 0 ? "Cartão de Crédito" : (tPag.indexOf("90") >= 0 ? "" : (out.installments.length ? "Boleto" : ""));
    var cpl = txt(inf, "infCpl");
    var pm = /PEDIDO(?:\(S\))?\s*:?\s*(\d{3,})/i.exec(cpl);
    if (pm) out.order = pm[1];
    if (out.financialValue == null && !out.installments.length && out.totals.vNF) out.warnings.push("A nota não traz duplicatas (boletos) — informe as parcelas manualmente, se houver.");
    return finalize(out);
  }

  // Reflexo pelo nome da cor (".7" = marrom, ".8" = pérola...). Serve para
  // desconfiar de um tom mal lido: "9.29 ... PÉROLA" não tem o 8 da pérola.
  var NUANCES = [[/CINZA|ACINZ/, "1"], [/IRISAD|VIOLET/, "2"], [/DOURAD/, "3"], [/COBRE|ACOBRE/, "4"], [/ACAJU|MOGNO/, "5"], [/VERMELH/, "6"], [/MARROM|CHOCOLATE/, "7"], [/PEROLA/, "8"]];
  function nuanceConflict(shade, desc) {
    var dec = String(shade || "").split(".")[1] || "";
    if (!dec || /^0+$/.test(dec)) return false;
    var U = up(desc), set = [];
    NUANCES.forEach(function (n) { if (n[0].test(U)) set.push(n[1]); });
    if (!set.length) return false;
    return !dec.split("").some(function (c) { return set.indexOf(c) >= 0; });
  }

  // ---------------- casamento com os produtos do estoque ----------------
  var FAMILY = [
    ["cor", /^(TINTA|COLORACAO|COLORACOES|TONALIZANTE|TONALIZANTES|COR)$/],
    ["descolorante", /^(DESCOLORANTE|PO|DESCOLORACAO)$/],
    ["shampoo", /^(SHAMPOO|XAMPU)$/], ["condicionador", /^(CONDICIONADOR)$/],
    ["mascara", /^(MASCARA)$/], ["oxidante", /^(OX|EMULSAO|OXIDANTE|OXIGENADA|REVELADOR)$/],
    ["alisante", /^(ALISANTE|ALISAMENTO|PROGRESSIVA)$/], ["oleo", /^(OLEO)$/]
  ];
  var STOP = /^(DE|DA|DO|DAS|DOS|E|COM|SEM|EM|PARA|P|C|UN|UND|UNICA|UNICO|PRO|PROFISSIONAL|LTDA|BRASIL|COSMETICOS|COSMETICO|IND|COM|ME|EIRELI|SA)$/;
  function tokens(s) { return up(s).replace(/[^A-Z0-9.,]+/g, " ").split(" ").filter(Boolean); }
  function shadeOf(s) {
    var m = /(?:^|\s)(\d{1,2}[.,]\d{1,2})(?=\s|$)/.exec(" " + up(s).replace(/[^A-Z0-9.,]+/g, " ") + " ");
    return m ? m[1].replace(",", ".") : null;
  }
  function familyOf(toks) {
    for (var i = 0; i < toks.length; i++) for (var f = 0; f < FAMILY.length; f++) if (FAMILY[f][1].test(toks[i])) return FAMILY[f][0];
    return null;
  }
  function words(s, extraStop) {
    return tokens(s).filter(function (t) {
      if (STOP.test(t) || (extraStop && extraStop[t])) return false;
      if (/^\d/.test(t)) return false; // tom, medida e números ficam fora (tom é conferido à parte)
      return t.length >= 3;
    }).map(function (t) { for (var f = 0; f < FAMILY.length; f++) if (FAMILY[f][1].test(t)) return "#" + FAMILY[f][0]; return t; });
  }
  function supplierMatches(productSupplier, supplierName) {
    var ps = up(productSupplier).trim();
    if (!ps) return null; // sem fornecedor cadastrado: neutro
    var sn = " " + up(supplierName).replace(/[^A-Z0-9]+/g, " ") + " ";
    var firstWord = ps.replace(/[^A-Z0-9]+/g, " ").trim().split(" ")[0];
    return sn.indexOf(" " + firstWord + " ") >= 0;
  }
  function normCode(c) { return String(c || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase(); }
  function normDesc(d) { return up(d).replace(/[^A-Z0-9]+/g, " ").trim(); }

  // Devolve [{product, score, how}] do melhor para o pior (máx. 5).
  // 1º) vínculo salvo em importações anteriores (CNPJ + código, ou a mesma
  //     descrição) — é o que torna a 2ª nota do mesmo fornecedor automática;
  // 2º) semelhança do nome: o TOM (ex.: 7.0, 9.89) tem que ser igual, o
  //     fornecedor tem que bater (quando o produto tem fornecedor) e
  //     tinta/coloração/tonalizante contam como a mesma família.
  function matchProducts(item, products, ctx) {
    ctx = ctx || {};
    var cnpj = String(ctx.cnpj || "").replace(/\D/g, "");
    var code = normCode(item.code), nd = normDesc(item.desc);
    var res = [];
    (products || []).forEach(function (p) {
      var links = p.nfeLinks || [];
      for (var i = 0; i < links.length; i++) {
        var L = links[i];
        if (cnpj && L.cnpj && L.cnpj !== cnpj) continue;
        if ((code && L.code && normCode(L.code) === code) || (item.ean && L.ean && L.ean === item.ean) || (nd && L.desc && L.desc === nd)) {
          res.push({ product: p, score: 1, how: "vinculo", factor: Number(L.factor) || 1 }); return;
        }
      }
    });
    if (res.length) return res.slice(0, 5);
    var supStop = {};
    tokens(ctx.supplierName).forEach(function (t) { supStop[t] = true; });
    var iShade = shadeOf(item.desc), iToks = tokens(item.desc), iFam = familyOf(iToks);
    var iWords = words(item.desc, supStop);
    (products || []).forEach(function (p) {
      if (p.active === false) return;
      var sm = supplierMatches(p.supplier, ctx.supplierName || "");
      if (sm === false) return;
      var pShade = shadeOf(p.name);
      if ((iShade || pShade) && iShade !== pShade) return;
      var pToks = tokens(p.name), pFam = familyOf(pToks);
      if (iFam && pFam && iFam !== pFam) return;
      var supStop2 = Object.assign({}, supStop); tokens(p.supplier).forEach(function (t) { supStop2[t] = true; });
      var pWords = words(p.name, supStop2);
      var inter = pWords.filter(function (w) { return iWords.indexOf(w) >= 0; }).length;
      var score = 0;
      if (iShade && pShade === iShade) score += 0.55;
      if (iFam && pFam === iFam) score += 0.25;
      if (sm === true) score += 0.1;
      // palavras do nome do produto que aparecem na descrição da nota
      var pw = pWords.filter(function (w) { return w.charAt(0) !== "#"; });
      var pin = pw.filter(function (w) { return iWords.indexOf(w) >= 0; }).length;
      if (pw.length) score += 0.35 * (pin / pw.length);
      else if (!iShade) score += 0.1;
      if (!iShade && !inter) return;
      // tamanho: se os dois têm medida e ela é diferente, é outro produto
      var ipk = packageFromDesc(item.desc), ppk = packageFromDesc(p.name);
      if (ipk && ppk && (ipk.unit !== ppk.unit || ipk.size !== ppk.size)) return;
      if (ipk && p.packageSize && p.packageUnit === ipk.unit && Number(p.packageSize) === ipk.size) score += 0.1;
      if (r2(score) >= 0.45) res.push({ product: p, score: Math.min(0.99, r2(score)), how: "nome" });
    });
    // nada com o tom exato: o OCR pode ter trocado UM dígito do tom (9.89 →
    // 9.29). Sugere o produto do mesmo fornecedor/família com o tom quase
    // igual (mesma altura, 1 dígito diferente) — sempre marcado para conferir.
    if (!res.length && iShade && ctx.ocr && nuanceConflict(iShade, item.desc)) {
      (products || []).forEach(function (p) {
        if (p.active === false || supplierMatches(p.supplier, ctx.supplierName || "") !== true) return;
        var pShade = shadeOf(p.name), pFam = familyOf(tokens(p.name));
        if (!pShade || pShade.length !== iShade.length || pShade.split(".")[0] !== iShade.split(".")[0]) return;
        if (iFam && pFam && iFam !== pFam) return;
        var diff = 0; for (var k = 0; k < pShade.length; k++) if (pShade[k] !== iShade[k]) diff++;
        if (diff === 1 && !nuanceConflict(pShade, item.desc)) res.push({ product: p, score: 0.3, how: "tom-parecido" });
      });
    }
    res.sort(function (a, b) { return b.score - a.score || String(a.product.name).localeCompare(String(b.product.name)); });
    return res.slice(0, 5);
  }

  // Sugestão de cadastro para um item que ainda não existe no estoque:
  // copia o "jeito" de um produto parecido do mesmo fornecedor (ex.: os
  // outros "Tinta X.Y LOWELL" com embalagem de 60 g) — inclusive o padrão
  // de nome, trocando só o tom.
  function suggestNewProduct(item, products, ctx) {
    ctx = ctx || {};
    var iShade = shadeOf(item.desc), iFam = familyOf(tokens(item.desc));
    var pk = packageFromDesc(item.desc);
    // candidatos: mesmo fornecedor, mesma família; entre eles vence o
    // "padrão de nome" mais comum (ex.: "Tinta # LOWELL"), para não copiar
    // um nome fora do padrão como "Tinta 0.0 Clear Glow".
    var cands = [], best = -1;
    (products || []).forEach(function (p) {
      if (supplierMatches(p.supplier, ctx.supplierName || "") !== true) return;
      var pShade = shadeOf(p.name), pFam = familyOf(tokens(p.name));
      if (!!iShade !== !!pShade) return;
      if (iFam && pFam && iFam !== pFam) return;
      if (!iFam && !iShade) return;
      var s = (iFam && pFam === iFam ? 2 : 0) + (iShade && pShade ? 1 : 0);
      if (s > best) { best = s; cands = []; }
      if (s === best) cands.push(p);
    });
    var patCount = {};
    function pattern(p) { var sh = shadeOf(p.name); return up(sh ? p.name.replace(sh, "#").replace(sh.replace(".", ","), "#") : p.name).trim(); }
    cands.forEach(function (p) { var k = pattern(p); patCount[k] = (patCount[k] || 0) + 1; });
    var template = cands.slice().sort(function (a, b) { return (patCount[pattern(b)] - patCount[pattern(a)]) || String(a.name).localeCompare(String(b.name)); })[0] || null;
    var name = item.desc ? item.desc.charAt(0) + item.desc.slice(1).toLowerCase() : "";
    if (template && iShade) {
      var ts = shadeOf(template.name);
      var re = new RegExp("(^|\\s)" + ts.replace(".", "[.,]") + "(?=\\s|$)");
      name = template.name.replace(re, "$1" + iShade);
    }
    var brand = (ctx.brand || (template && template.supplier) || "").trim();
    return {
      name: name.trim(),
      type: template ? template.type : "uso_interno",
      unit: template ? (template.unit || "un") : "un",
      supplier: brand || (ctx.supplierName || ""),
      packageUnit: pk ? pk.unit : (template && template.packageUnit) || null,
      packageSize: pk ? pk.size : (template && template.packageSize) || null,
      minStock: template ? (template.minStock || 0) : 1,
      templateId: template ? template.id : null
    };
  }

  // Quantas "unidades de estoque" entram por unidade da nota.
  function stockFactor(item, product, linkFactor) {
    if (linkFactor) return linkFactor;
    var u = String(item.unit || "").toUpperCase();
    var size = Number(product && product.packageSize) || 0;
    if (size > 0 && product.packageUnit === "g" && (u === "KG" || u === "G")) return r3((u === "KG" ? 1000 : 1) / size);
    if (size > 0 && product.packageUnit === "ml" && (u === "L" || u === "LT" || u === "ML")) return r3((u === "ML" ? 1 : 1000) / size);
    return 1;
  }

  global.NfeCompra = {
    parseXml: parseXml, parseDanfeText: parseDanfeText, parseItemLine: parseItemLine, merge: merge, finalize: finalize,
    matchProducts: matchProducts, suggestNewProduct: suggestNewProduct, stockFactor: stockFactor,
    keyInfo: keyInfo, keyDigitOk: keyDigitOk, keyFromText: keyFromText, cnpjOk: cnpjOk, fmtCnpj: fmtCnpj, fmtNumero: fmtNumero,
    isBonusCfop: isBonusCfop, snapCfop: snapCfop, cleanDesc: cleanDesc, packageFromDesc: packageFromDesc, shadeOf: shadeOf,
    normCode: normCode, normDesc: normDesc, nuanceConflict: nuanceConflict, parseBr: parseBr, moneyTokens: moneyTokens,
    isBoletoText: isBoletoText, parseBoleto: parseBoleto, boletoLineOk: boletoLineOk, dueFromFactor: dueFromFactor, matchBoletos: matchBoletos
  };
})(typeof window !== "undefined" ? window : globalThis);
