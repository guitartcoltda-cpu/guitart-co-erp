/* ============================================================
   Leitor de Nota Fiscal (NFC-e de mercado) — 05/12/2026
   Pedido do João: na tela Lançamentos, lançar despesas a partir da foto
   da nota do mercado. A Luiza tira a foto (ou escolhe uma imagem/PDF), o
   sistema lê a nota e abre um pop-up de conferência com cada item; ao
   salvar, entra UM LANÇAMENTO POR ITEM, cada um na sua categoria.

   Leitura (100% grátis, no próprio aparelho):
   1. QR Code da NFC-e (jsQR): dá a chave de acesso de 44 dígitos — com ela
      sabemos o CNPJ do mercado, série/número da nota e mês/ano, e evitamos
      lançar a mesma nota duas vezes. Os ITENS não estão no QR (ficam no
      site da Sefaz), por isso:
   2. Leitura de texto (Tesseract.js, português): lê os itens, quantidades,
      valores, descontos, total, data e forma de pagamento. Cupom térmico
      fotografado tem erros de leitura — o parser abaixo confere cada item
      (quantidade × valor unitário = total) e a soma contra o total da nota,
      e marca o que precisa de conferência. Tudo fica editável no pop-up.

   Este arquivo tem só funções "puras" (texto → dados), testadas em
   test/nf-leitor.test.js. A tela fica em nf-despesa.js.
   ============================================================ */
(function (global) {
  "use strict";

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  // Confusões comuns do OCR em números de cupom térmico.
  function fixDigits(s) {
    return String(s || "")
      .replace(/[Oo]/g, "0").replace(/[Il|!\]\[]/g, "1").replace(/[Ss]/g, "5")
      .replace(/B/g, "8").replace(/[Zz]/g, "2").replace(/G/g, "6").replace(/T/g, "7");
  }
  function parseMoney(tok) {
    if (tok == null) return null;
    var m = String(tok).match(/(\d{1,5})[.,](\d{2})(?!\d)/);
    return m ? round2(Number(m[1]) + Number(m[2]) / 100) : null;
  }
  function moneyTokens(s) {
    var out = [], re = /(\d{1,5})\s?[.,;]\s?(\d{2})(?![\d])/g, m;
    while ((m = re.exec(s))) out.push({ value: round2(Number(m[1]) + Number(m[2]) / 100), index: m.index, text: m[0] });
    return out;
  }

  // ---------------- Chave de acesso (44 dígitos) ----------------
  function keyDigitOk(key) {
    if (!/^\d{44}$/.test(key)) return false;
    var sum = 0, w = 2;
    for (var i = 42; i >= 0; i--) { sum += Number(key[i]) * w; w = w === 9 ? 2 : w + 1; }
    var r = sum % 11, dv = (r === 0 || r === 1) ? 0 : 11 - r;
    return dv === Number(key[43]);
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
  var UF_CODES = { "11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA", "16": "AP", "17": "TO", "21": "MA", "22": "PI", "23": "CE", "24": "RN", "25": "PB", "26": "PE", "27": "AL", "28": "SE", "29": "BA", "31": "MG", "32": "ES", "33": "RJ", "35": "SP", "41": "PR", "42": "SC", "43": "RS", "50": "MS", "51": "MT", "52": "GO", "53": "DF" };
  function keyInfo(key) {
    if (!keyDigitOk(key)) return null;
    return {
      key: key, uf: UF_CODES[key.slice(0, 2)] || key.slice(0, 2),
      year: 2000 + Number(key.slice(2, 4)), month: Number(key.slice(4, 6)),
      cnpj: key.slice(6, 20), model: key.slice(20, 22),
      serie: String(Number(key.slice(22, 25))), numero: String(Number(key.slice(25, 34)))
    };
  }
  // Conteúdo do QR da NFC-e: URL da Sefaz com ?p=CHAVE|versão|ambiente|...
  // (ou, em alguns estados, ?chNFe=CHAVE). Devolve keyInfo + url, ou null.
  function parseQr(text) {
    if (!text) return null;
    var s = String(text).trim();
    var m = s.match(/[?&](?:p|chNFe)=(\d{44})/i) || s.match(/(\d{44})/);
    if (!m) return null;
    var info = keyInfo(m[1]);
    if (!info) return null;
    info.url = /^https?:\/\//i.test(s) ? s : null;
    return info;
  }
  // Chave impressa no cupom (11 grupos de 4 dígitos) lida pelo OCR — só
  // vale se o dígito verificador conferir.
  function keyFromText(text) {
    var lines = String(text || "").split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var digits = fixDigits(lines[i]).replace(/[^\d]/g, "");
      if (digits.length >= 44) {
        for (var j = 0; j + 44 <= digits.length; j++) { var k = digits.slice(j, j + 44); if (keyDigitOk(k)) return k; }
      }
    }
    return null;
  }

  // ---------------- Itens ----------------
  var UNIT_RE = /(\d{1,3}(?:[.,]\d{1,3})?)\s*(UN|UND|UM|UH|UR|UT|UNID|KG|K6|LT|L|PC|PCT|CX|FD|DZ|M)\b\.?\s*[xX×*+]?\s*(\d{1,5}\s?[.,]\s?\d{2,3})?/i;
  var SUBST = { "0": "865", "1": "7", "2": "7", "3": "985", "4": "9", "5": "63890", "6": "58", "7": "1", "8": "39605", "9": "385" };
  function variants(v) {
    var s = v.toFixed(2).replace(".", ""), out = [{ v: v, cost: 0 }];
    for (var i = 0; i < s.length; i++) {
      (SUBST[s[i]] || "").split("").forEach(function (d) {
        var t = s.slice(0, i) + d + s.slice(i + 1);
        out.push({ v: round2(Number(t) / 100), cost: 1 });
      });
    }
    return out;
  }
  // Escolhe valor unitário e total que fecham com a quantidade, tolerando
  // um dígito trocado pelo OCR em cada um. Devolve { unitPrice, total, ok }.
  function reconcile(qty, unit, total) {
    if (!qty) qty = 1;
    if (unit != null && total != null && Math.abs(round2(qty * unit) - total) < 0.005) return { unitPrice: unit, total: total, ok: true };
    if (unit != null && total != null) {
      var best = null;
      variants(unit).forEach(function (u) {
        variants(total).forEach(function (t) {
          if (Math.abs(round2(qty * u.v) - t.v) < 0.005) {
            var c = u.cost + t.cost;
            if (!best || c < best.c) best = { c: c, u: u.v, t: t.v };
          }
        });
      });
      if (best && best.c <= 1) return { unitPrice: best.u, total: best.t, ok: true, fixed: true };
      // não fechou: confia no unitário × quantidade (o total é a coluna mais apagada)
      return { unitPrice: unit, total: round2(qty * unit), ok: false };
    }
    if (unit != null) return { unitPrice: unit, total: round2(qty * unit), ok: false };
    if (total != null) return { unitPrice: round2(total / qty), total: total, ok: false };
    return { unitPrice: null, total: null, ok: false };
  }

  // Linha "qtd  unitário  total" com sujeira do OCR ("1,00\" 18100\" 18500",
  // "9,005 13,45% 1035."): gera leituras possíveis de cada número e fica com
  // a combinação em que quantidade × unitário = total, com menos correções.
  function numCands(tok, isQty) {
    var raw = String(tok || ""), out = [], seen = {};
    function add(v, c) { v = round2(v); if (!(v > 0) || v > 99999) return; if (seen[v] == null || seen[v] > c) { seen[v] = c; out.push({ v: v, cost: c }); } }
    var m = raw.match(/(\d{1,5})[.,;](\d{2})/);
    var d = raw.replace(/\D/g, "");
    if (m) add(Number(m[1]) + Number(m[2]) / 100, 0);
    else if (d.length >= 3) {
      add(Number(d) / 100, 1);                                   // vírgula sumiu: 1035 → 10,35
      add(Number(d.slice(0, -3) + d.slice(-2)) / 100, 1);         // vírgula lida como dígito: 18100 → 18,00
    } else if (d.length) add(Number(d), isQty ? 0 : 2);
    if (m && m[1].length >= 2) add(Number(m[1].slice(1)) + Number(m[2]) / 100, 1); // dígito a mais na frente: 13,45 → 3,45
    out.slice().forEach(function (c) { variants(c.v).forEach(function (vv) { if (vv.cost) add(vv.v, c.cost + 1); }); });
    return out;
  }
  function solveQtyUnitTotal(rest) {
    var toks = String(rest || "").split(/\s+/).filter(function (t) { return /\d/.test(t); });
    var qt = toks[0], ut = toks[1], tt = toks.slice(2).join("");
    var Q = numCands(qt, true), U = numCands(ut), T = numCands(tt);
    var best = null;
    Q.forEach(function (q) {
      if (q.v > 999) return;
      U.forEach(function (u) {
        T.forEach(function (t) {
          if (Math.abs(round2(q.v * u.v) - t.v) < 0.005) {
            var c = q.cost + u.cost + t.cost;
            if (!best || c < best.c) best = { c: c, q: q.v, u: u.v, t: t.v };
          }
        });
      });
    });
    if (best && best.c <= 3) return { qty: best.q, unitPrice: best.u, total: best.t, ok: best.c <= 1, Q: Q, U: U };
    var q0 = Q[0] ? Q[0].v : 1, u0 = U[0] ? U[0].v : null, t0 = T[0] ? T[0].v : null;
    var r = reconcile(q0, u0, t0);
    return { qty: q0, unitPrice: r.unitPrice, total: r.total, ok: false, Q: Q, U: U };
  }

  function cleanDesc(s) {
    return String(s || "").replace(/[—–=+>»|_~]+/g, " ").replace(/\s{2,}/g, " ").replace(/[\s\-.,:;!|']+$/, "").trim();
  }

  // Linha de item: "01 07896032501010 ACUC.REF.DA BAR.1kg 2 UN x 3,99 T07 7,98"
  var ITEM_HEAD_RE = /^\s*[|(\[]?\s*([0-9OoIlTG]{1,3})\s+([0-9A-Za-z]{3,14}(?:\s[0-9A-Za-z]{3,8})?)\s+(.+)$/;
  function codeLike(tok) {
    var d = fixDigits(tok).replace(/\D/g, "");
    return d.length >= 7;
  }
  function parseItemLine(line) {
    var m = line.match(ITEM_HEAD_RE);
    if (!m) return null;
    var seq = Number(fixDigits(m[1]).replace(/\D/g, ""));
    if (!seq || seq > 400) return null;
    var codeRaw = m[2], rest = m[3];
    // código quebrado em dois pedaços ("07896524 705858")
    var parts = codeRaw.split(" ");
    if (parts.length === 2 && !codeLike(parts[0] + parts[1])) return null;
    if (parts.length === 2 && fixDigits(parts[0] + parts[1]).replace(/\D/g, "").length > 14) { rest = parts[1] + " " + rest; parts = [parts[0]]; }
    var code = fixDigits(parts.join("")).replace(/\D/g, "");
    if (code.length < 7) return null;
    var item = { seq: seq, code: code, desc: "", qty: 1, unit: "UN", unitPrice: null, total: null, discount: 0, ok: false, raw: line.trim() };
    var q = rest.match(UNIT_RE);
    var tail = rest;
    if (q && q.index > 2) {
      item.desc = cleanDesc(rest.slice(0, q.index));
      item.qty = Number(String(q[1]).replace(",", ".")) || 1;
      if (item.qty > 99 && !/[.,]/.test(q[1])) item.qty = 1;
      item.unit = q[2].toUpperCase().replace(/^U[MHRT]$/, "UN").replace("K6", "KG");
      var up = q[3] ? parseMoney(q[3].replace(/\s/g, "")) : null;
      tail = rest.slice(q.index + q[0].length);
      var monies = moneyTokens(tail);
      var unitPrice = up;
      if (unitPrice == null && monies.length >= 2) unitPrice = monies[0].value;
      var total = monies.length ? monies[monies.length - 1].value : null;
      if (up == null && monies.length === 1) total = monies[0].value;
      var r = reconcile(item.qty, unitPrice, total);
      // quantidade grudada em número da descrição ("OCEAN 21 UN" → 1 UN,
      // "PIR.IN.4007 UN" → 7?): tenta só o último dígito quando a conta não fecha
      if (!r.ok && item.qty >= 10 && item.qty === Math.floor(item.qty)) {
        var q1 = item.qty % 10 || 1;
        var r1 = reconcile(q1, unitPrice, total);
        if (r1.ok || total == null) { item.qty = q1; r = r1; }
      }
      item.unitPrice = r.unitPrice; item.total = r.total; item.ok = r.ok;
    } else {
      var all = moneyTokens(rest);
      var cut = all.length ? all[0].index : rest.length;
      item.desc = cleanDesc(rest.slice(0, cut).replace(/\s+\S{0,2}U[NMHR]\s*[xX]?\s*$/i, ""));
      if (all.length >= 2) {
        var r2 = reconcile(1, all[all.length - 2].value, all[all.length - 1].value);
        item.unitPrice = r2.unitPrice; item.total = r2.total; item.ok = r2.ok;
      } else if (all.length === 1) { item.unitPrice = item.total = all[0].value; }
    }
    if (!item.desc) item.desc = "Item " + seq;
    return item;
  }

  function findHeader(lines) {
    for (var i = 0; i < Math.min(lines.length, 8); i++) {
      var l = cleanDesc(lines[i].replace(/^[^A-Za-zÀ-ú]+/, ""));
      if ((l.match(/[A-Za-zÀ-ú]/g) || []).length >= 6 && !/CNPJ|DOCUMENTO|AUXILIAR|COMPROVANTE|SEM VALOR|CUPOM|NOTA FISCAL|EXTRATO/i.test(l)) return l.replace(/\s+[a-z]{1,2}$/, "");
    }
    return "";
  }

  var PAY_MAP = [
    [/cart[aã]o\s*(de\s*)?d[eé]b|d[eé]bito/i, "Cartão de Débito"],
    [/cart[aã]o\s*(de\s*)?cr[eé]d|cr[eé]dito/i, "Cartão de Crédito"],
    [/\bpix\b/i, "Pix"],
    [/dinheiro/i, "Dinheiro"],
    [/vale\s*(alim|refei)/i, "Vale Alimentação"]
  ];

  // Texto do OCR → dados da nota.
  function parseText(text) {
    var lines = String(text || "").split(/\r?\n/).map(function (l) { return l.replace(/ /g, " "); });
    var out = { store: findHeader(lines), cnpj: null, date: null, time: null, total: null, payment: null, items: [], discountSeqs: [], accessKey: null, warnings: [] };
    // CNPJ do cabeçalho
    for (var i = 0; i < Math.min(lines.length, 10); i++) {
      var cm = lines[i].match(/CNPJ\s*[:.]?\s*([\dOoIlSB.,\/\- ]{14,24})/i);
      if (cm) { var c = fixDigits(cm[1]).replace(/\D/g, "").slice(0, 14); if (cnpjOk(c)) out.cnpj = c; break; }
    }
    var byseq = {};
    var lastItemSeq = null;
    var totalCands = [];
    var prevLine = "";
    var pendingNeg = null; // "-3,00" impresso na linha entre o item e o "Desconto Item"
    lines.forEach(function (l) {
      // Modelo "Comprovante de venda" (2 linhas por item):
      //   CABO * 2.5MM FLEXIVEL - SIL/COBRECOM
      //   2000000006796   3,00   3,45   10,35
      var two = l.match(/^[\s|!\-—–]*([0-9OoIl]{7,14})\s+(.+)$/);
      if (two && prevLine && (prevLine.match(/[A-Za-zÀ-ú]/g) || []).length >= 4 && !/c[óo]digo|barras|qtde|produto/i.test(prevLine) && (two[2].match(/\d+/g) || []).length >= 3) {
        var seq2 = (lastItemSeq || 0) + 1;
        var best2 = solveQtyUnitTotal(two[2]);
        var it2 = { seq: seq2, code: fixDigits(two[1]).replace(/\D/g, ""), desc: cleanDesc(prevLine.replace(/^[^A-Za-zÀ-ú0-9]+/, "")), qty: best2.qty, unit: "UN", unitPrice: best2.unitPrice, total: best2.total, discount: 0, ok: best2.ok, raw: prevLine + " / " + l.trim() };
        if (!best2.ok) Object.defineProperty(it2, "_cands", { value: { Q: best2.Q, U: best2.U }, enumerable: false });
        byseq[seq2] = it2; out.items.push(it2); lastItemSeq = seq2; prevLine = ""; return;
      }
      if (l.trim()) prevLine = l.trim();
      var it = parseItemLine(l);
      if (it && (!lastItemSeq || it.seq > lastItemSeq || !byseq[it.seq]) && !/desconto/i.test(l)) {
        if (!byseq[it.seq]) { byseq[it.seq] = it; out.items.push(it); lastItemSeq = it.seq; pendingNeg = null; }
        return;
      }
      var neg = l.match(/-\s?(\d{1,4})\s?[.,]\s?(\d{2})(?!\d)/);
      var dm = l.match(/Descon\w*\s*(?:It\w*|Tt\w*)?\s*[:.]?\s*([0-9OoIl]{1,3})?/i);
      if (dm) {
        var seq = Number(fixDigits(dm[1] || "").replace(/\D/g, "")) || lastItemSeq;
        if (!seq) return;
        var val = neg ? round2(Number(neg[1]) + Number(neg[2]) / 100) : pendingNeg;
        if (out.discountSeqs.indexOf(seq) === -1) out.discountSeqs.push(seq);
        if (byseq[seq] && val != null && val < (byseq[seq].total || 0)) byseq[seq].discount = val;
        else if (byseq[seq]) byseq[seq].discountUnknown = true;
        pendingNeg = null;
        return;
      }
      if (neg && lastItemSeq && !/total|troco|valor/i.test(l) && l.replace(/[^A-Za-z]/g, "").length < 4) pendingNeg = round2(Number(neg[1]) + Number(neg[2]) / 100);
    });
    out.items.sort(function (a, b) { return a.seq - b.seq; });
    // Total, pagamento, data
    for (var j = 0; j < lines.length; j++) {
      var l2 = lines[j];
      if (/VALOR\s*(TOTAL|A\s*PAGAR)|^\W*(SUB)?\s*TOTAL\b|SUBIOTAL/i.test(l2)) { var mt = moneyTokens(l2); if (mt.length) { totalCands.push(mt[mt.length - 1].value); if (out.total == null && /VALOR|^\W*TOTAL/i.test(l2)) out.total = mt[mt.length - 1].value; } }
      if (j > 0 && /FORMA\s*DE\s*PAG|PAGAMENTO/i.test(lines[j - 1])) { var mp = moneyTokens(l2); if (mp.length) totalCands.push(mp[mp.length - 1].value); }
      if (!out.payment && j > 0 && (out.total != null || /total|pagamento/i.test(lines[j - 1]))) {
        for (var p = 0; p < PAY_MAP.length; p++) if (PAY_MAP[p][0].test(l2)) { out.payment = PAY_MAP[p][1]; break; }
      }
      var dmt = l2.match(/^\W*DATA\s*[:.]?\s*([0-9OoIl]{2})\/([0-9OoIl]{2})\/([0-9OoIl]{4})/i) || l2.match(/Emis\w*\s*[:.;,]*\s*([0-9OoIl]{2})\s*[\/(]\s*([0-9OoIl(]{2})\s*\/\s*([0-9OoIl]{4})(?:\s+([0-9OoIl]{2})[:.,]([0-9OoIl]{2}))?/i) ||
                l2.match(/(?:^|\s)([0-3]\d)\/([01]\d)\/(20\d\d)\s+([0-2]\d):([0-5]\d)/);
      if (!out.date && dmt) {
        var dd = fixDigits(dmt[1]).replace(/\D/g, ""), mm = fixDigits(dmt[2].replace("(", "1")).replace(/\D/g, ""), yy = fixDigits(dmt[3]).replace(/\D/g, "");
        if (Number(dd) >= 1 && Number(dd) <= 31 && Number(mm) >= 1 && Number(mm) <= 12) {
          out.date = yy + "-" + ("0" + Number(mm)).slice(-2) + "-" + ("0" + Number(dd)).slice(-2);
          if (dmt[4]) out.time = fixDigits(dmt[4]) + ":" + fixDigits(dmt[5]);
        }
      }
    }
    out.accessKey = keyFromText(text);
    out.totalCandidates = totalCands;
    out.nonFiscal = /sem\s*valor\s*fiscal|comprovante\s*de\s*venda|n[aã]o\s*[ée]\s*documento\s*fiscal/i.test(text);
    return finalize(out);
  }

  // Confere a soma dos itens com o total da nota e explica a diferença.
  function finalize(out) {
    var sum = round2(out.items.reduce(function (s, it) { return s + (it.total || 0) - (it.discount || 0); }, 0));
    out.itemsSum = sum;
    // total lido com um dígito trocado (28,39 / 28,30 x itens 28,35): se
    // algum total da nota (TOTAL, SUBTOTAL, valor pago) fecha com a soma
    // dos itens trocando no máximo um dígito, fica o da soma.
    // um único item ilegível: o total da nota (TOTAL, SUBTOTAL ou valor pago,
    // aceitando um dígito trocado) menos os outros itens dá o valor dele;
    // procura quantidade × unitário que feche com isso. Fica marcado para conferir.
    var bad = out.items.filter(function (it) { return !it.ok; });
    if (bad.length === 1 && bad[0]._cands && (out.totalCandidates || []).length) {
      var b = bad[0], others = round2(sum - (b.total || 0) + (b.discount || 0));
      var bestI = null;
      out.totalCandidates.forEach(function (tc) {
        variants(tc).forEach(function (tv) {
          var rem = round2(tv.v - others);
          if (rem <= 0) return;
          b._cands.Q.forEach(function (q) {
            b._cands.U.forEach(function (u) {
              if (Math.abs(round2(q.v * u.v) - rem) < 0.005) { var c = tv.cost + q.cost + u.cost; if (!bestI || c < bestI.c) bestI = { c: c, q: q.v, u: u.v, t: rem }; }
            });
          });
        });
      });
      if (bestI && bestI.c <= 3) {
        b.qty = bestI.q; b.unitPrice = bestI.u; b.total = bestI.t; b.inferred = true;
        sum = round2(others + b.total - (b.discount || 0)); out.itemsSum = sum;
      }
    }
    // valor pago/total exatamente igual à soma dos itens: é o total
    if (sum > 0 && out.total != null && Math.abs(out.total - sum) > 0.004 && (out.totalCandidates || []).some(function (c) { return Math.abs(c - sum) < 0.005; })) {
      out.total = sum; out.totalFixed = true;
    }
    if (sum > 0 && out.total != null && Math.abs(out.total - sum) > 0.004 && out.items.every(function (it) { return it.ok || it.inferred; })) {
      var cands = (out.totalCandidates || []).concat([out.total]);
      var hit = cands.some(function (c) { return variants(c).some(function (v) { return Math.abs(v.v - sum) < 0.005; }); });
      if (hit) { out.total = sum; out.totalFixed = true; }
    }
    out.difference = out.total != null ? round2(out.total - sum) : null;
    var unknown = out.items.filter(function (it) { return it.discountUnknown; });
    // um só desconto sem valor lido e a diferença é negativa: é ele
    if (unknown.length === 1 && out.difference != null && out.difference < 0 && -out.difference < (unknown[0].total || 0)) {
      unknown[0].discount = round2(-out.difference); unknown[0].discountUnknown = false; unknown[0].discountInferred = true;
      out.difference = 0; out.itemsSum = out.total;
    }
    out.items.forEach(function (it, idx) {
      if (idx > 0 && it.seq !== out.items[idx - 1].seq + 1) out.warnings.push("Pode faltar item entre o " + out.items[idx - 1].seq + " e o " + it.seq + ".");
    });
    return out;
  }

  // Junta duas leituras da mesma nota: por item, fica a versão que fecha
  // (quantidade × unitário = total); cabeçalho, o que vier preenchido.
  function merge(a, b) {
    if (!a) return b; if (!b) return a;
    var by = {};
    a.items.forEach(function (it) { by[it.seq] = it; });
    b.items.forEach(function (it) {
      var cur = by[it.seq];
      if (!cur) { by[it.seq] = it; return; }
      var pick = (!cur.ok && it.ok) ? it : cur;
      var other = pick === cur ? it : cur;
      if (pick.desc.length < 4 && other.desc.length > pick.desc.length) pick.desc = other.desc;
      if (!pick.discount && other.discount) pick.discount = other.discount;
      if (other.discountUnknown && !pick.discount) pick.discountUnknown = true;
      by[it.seq] = pick;
    });
    var out = {
      store: a.store || b.store, cnpj: a.cnpj || b.cnpj, date: a.date || b.date, time: a.time || b.time,
      total: a.total != null ? a.total : b.total, payment: a.payment || b.payment,
      accessKey: a.accessKey || b.accessKey, nonFiscal: a.nonFiscal || b.nonFiscal, totalCandidates: (a.totalCandidates || []).concat(b.totalCandidates || []),
      items: Object.keys(by).map(function (k) { return by[k]; }).sort(function (x, y) { return x.seq - y.seq; }),
      discountSeqs: a.discountSeqs.concat(b.discountSeqs.filter(function (x) { return a.discountSeqs.indexOf(x) === -1; })), warnings: []
    };
    return finalize(out);
  }
  function needsSecondPass(r) {
    return !r || !r.items.length || r.items.some(function (it) { return !it.ok; }) || (r.difference != null && Math.abs(r.difference) > 0.01) || r.total == null;
  }

  // ---------------- Texto copiado da página da Sefaz ----------------
  // A Sefaz-SP bloqueia a busca automática pelo servidor ("Request
  // Rejected"), mas abre normal no celular. A Luiza toca em "Abrir na
  // Sefaz", seleciona tudo, copia e cola no sistema: este parser lê os itens
  // exatos. Formato da página (cada item):
  //   AÇUCAR REF DA BARRA 1KG (Código: 7896032501010 ) Qtde.:2 UN: UN
  //   Vl. Unit.: 3,99 Vl. Total 7,98
  function num(s) {
    if (s == null) return null;
    var t = String(s).replace(/[^\d,.-]/g, "");
    if (/,\d{1,4}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
    var n = Number(t);
    return isFinite(n) ? n : null;
  }
  function parseSefazText(text) {
    var t = String(text || "").replace(/\u00a0/g, " ").replace(/\r/g, "");
    var flat = t.replace(/[ \t]+/g, " ");
    var out = { store: "", cnpj: null, date: null, time: null, total: null, discount: null, gross: null, payment: null, items: [], accessKey: null, warnings: [], fromSefaz: true };
    var re = /\(?\s*C[óo]d(?:igo)?\.?\s*:\s*([0-9A-Za-z]+)\s*\)?\s*Qtde\.?\s*:?\s*([\d.,]+)\s*UN\s*:?\s*([A-Za-z0-9]+)\s*Vl\.?\s*Unit\.?\s*:?\s*([\d.,]+)\s*Vl\.?\s*Total\s*:?\s*([\d.,]+)/gi;
    var m, last = 0, seq = 0;
    while ((m = re.exec(flat))) {
      seq++;
      var before = flat.slice(last, m.index).split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
      var desc = before.length ? before[before.length - 1] : "";
      // página colada numa linha só: o 1º item vem grudado no cabeçalho
      if (desc.length > 70) desc = desc.split(/(?:Eletr[ôo]nica|ELETR[ÔO]NICA|\bSP\b|CEP\s*:?\s*[\d.-]+|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/).pop().trim();
      if (desc.length > 70) desc = desc.slice(-70).replace(/^\S*\s/, "");
      if (!desc && before.length === 0) desc = "Item " + seq;
      var qty = num(m[2]) || 1, unitPrice = num(m[4]), total = num(m[5]);
      out.items.push({ seq: seq, code: m[1].replace(/\D/g, ""), desc: cleanDesc(desc) || ("Item " + seq), qty: qty, unit: m[3].toUpperCase(), unitPrice: unitPrice, total: total, discount: 0, ok: total != null });
      last = re.lastIndex;
    }
    var lines = t.split("\n").map(function (x) { return x.trim(); }).filter(Boolean);
    // outro leiaute da Sefaz (aba "Produtos e Serviços" da consulta completa):
    // "1  AÇUCAR REF DA BARRA 1KG  2,0000  UN  7,98"
    if (!out.items.length) {
      lines.forEach(function (l) {
        var mm = l.match(/^(\d{1,3})\s+(.+?)\s+(\d+(?:[.,]\d{1,4})?)\s+(UN|UND|KG|LT|L|PC|PCT|CX|FD|DZ|M|G|ML)\s+(\d{1,3}(?:\.\d{3})*,\d{2})$/i);
        if (!mm) return;
        var q = num(mm[3]) || 1, tot = num(mm[5]);
        out.items.push({ seq: Number(mm[1]), code: "", desc: cleanDesc(mm[2]), qty: q, unit: mm[4].toUpperCase(), unitPrice: round2(tot / q), total: tot, discount: 0, ok: true });
      });
    }
    var firstItemLine = lines.findIndex(function (l) { return /C[óo]digo\s*:/i.test(l); });
    var cnpjIdx = lines.findIndex(function (l) { return /CNPJ\s*:/i.test(l); });
    if (cnpjIdx > 0) out.store = cleanDesc(lines[cnpjIdx - 1]);
    var cm = flat.match(/CNPJ\s*:\s*([\d.\/-]{14,18})/i);
    if (cm && cnpjOk(cm[1])) out.cnpj = cm[1].replace(/\D/g, "");
    var em = flat.match(/Emiss[ãa]o\s*:?\s*(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/i);
    if (em) { out.date = em[3] + "-" + em[2] + "-" + em[1]; if (em[4]) out.time = em[4] + ":" + em[5]; }
    var tp = flat.match(/Valor\s+a\s+pagar\s*R\$\s*:?\s*([\d.,]+)/i); if (tp) out.total = num(tp[1]);
    var vt = flat.match(/Valor\s+total\s*R\$\s*:?\s*([\d.,]+)/i); if (vt) out.gross = num(vt[1]);
    var dc = flat.match(/Descontos?\s*R\$\s*:?\s*([\d.,]+)/i); if (dc) out.discount = num(dc[1]);
    if (out.total == null && out.gross != null) out.total = round2(out.gross - (out.discount || 0));
    var fp = flat.match(/Forma de pagamento[\s\S]{0,60}?Valor pago R\$\s*:?\s*\n?\s*([^\n\d]+?)\s+[\d.,]+/i);
    var payText = fp ? fp[1] : flat;
    for (var p = 0; p < PAY_MAP.length; p++) if (PAY_MAP[p][0].test(payText)) { out.payment = PAY_MAP[p][1]; break; }
    var key = flat.replace(/\s/g, "").match(/\d{44}/g) || [];
    for (var k = 0; k < key.length; k++) if (keyDigitOk(key[k])) { out.accessKey = key[k]; break; }
    if (firstItemLine < 0 && !out.items.length) out.warnings.push("Não encontrei itens no texto colado. Confira se copiou a página inteira da Sefaz.");
    out.itemsSum = round2(out.items.reduce(function (s, it) { return s + (it.total || 0); }, 0));
    out.difference = out.total != null ? round2(out.total - out.itemsSum) : null;
    return out;
  }

  // Desconto geral da nota (a Sefaz não diz de qual item): distribui
  // proporcionalmente entre os itens indicados (ou todos), centavo a centavo,
  // para a soma bater exatamente com o total pago.
  function distributeDiscount(items, discount, seqs) {
    discount = round2(discount || 0);
    if (discount <= 0) return items;
    var target = items.filter(function (it) { return !seqs || !seqs.length || seqs.indexOf(it.seq) !== -1; });
    if (!target.length) target = items;
    var base = target.reduce(function (s, it) { return s + (it.total || 0); }, 0);
    if (base <= 0) return items;
    var given = 0;
    target.forEach(function (it, i) {
      var d = i === target.length - 1 ? round2(discount - given) : round2(discount * (it.total || 0) / base);
      it.discount = round2((it.discount || 0) + d); given = round2(given + d);
    });
    return items;
  }

  // ---------------- Categoria sugerida ----------------
  var CATEGORY_RULES = [
    [/DESINF|SANIT|DETERG|SAB[AÃ]O|SABAO|AMAC|ALCOOL|[AÁ]LCOOL|ESP\.?\s*ESF|ESPONJA|PAPEL\s*(HIG|TOAL)|P\.?\s*HIG|SACO\s*(DE\s*)?LIXO|S\.?\s*LIXO|LIMP|MULTI\s*US|CLORO|LYSOL|AROMAT|LUVA|PANO|VASSOUR|RODO|LENCO|LEN[CÇ]O|ABS\.?\s*INT|ABSORV|ALGOD|COTONETE|SHAMP|COND\.|CREME\s*DENT|DESOD|SAB\.|LAVA\s*(LOU|ROU)|VEJA|PINHO|QBOA|YPE|OMO|COMFORT|AM\.C\.|AMAC/i, "Limpeza e Higiene"],
    [/TOMADA|INTERRUP|CABO\b|CABO\s*\*|\bFIO\b|FLEXIVEL|L[AÂ]MPADA|LAMP\.|DISJUNT|PARAFUS|BUCHA|PREGO|TINTA|MASSA\s*CORR|CIMENTO|ARGAMASS|REJUNTE|SILICONE|VEDA|REGISTRO|TORNEIRA|SIF[AÃ]O|CANO|TUBO|JOELHO|LUVA\s*PVC|ADAPTADOR|EXTENS[AÃ]O|BENJAMIN|PLUG|FITA\s*ISOL|CONSTRU[CÇ]|FERRAG|FECHADUR|DOBRADI|LIXA|PINCEL|ROLO|BROCA/i, "Manutenção e Reparos"],
    [/CANETA|CADERN|PAPEL\s*A4|SULFITE|GRAMP|CLIPS|FITA\s*ADES|DUREX|ETIQUET|PASTA|ENVELOP|GRAFITE|L[AÁ]PIS|BORRACHA|COLA\s*BAST/i, "Materiais de Escritório"]
  ];
  function normDesc(s) { return String(s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Z0-9]+/g, " ").trim(); }
  // history: lançamentos anteriores ({ nfItem:{code,desc}, categoryId, date })
  function suggestCategory(item, categories, history, fallbackName) {
    var byName = {};
    (categories || []).forEach(function (c) { byName[normDesc(c.name)] = c; });
    var h = (history || []).slice().sort(function (x, y) { return String(y.date || "").localeCompare(String(x.date || "")); });
    var hit = item.code && h.find(function (t) { return t.nfItem && t.nfItem.code === item.code && t.categoryId; });
    if (!hit) { var nd = normDesc(item.desc); hit = nd && h.find(function (t) { return t.nfItem && normDesc(t.nfItem.desc) === nd && t.categoryId; }); }
    if (hit && (categories || []).some(function (c) { return c.id === hit.categoryId; })) return { categoryId: hit.categoryId, source: "historico" };
    for (var i = 0; i < CATEGORY_RULES.length; i++) {
      if (CATEGORY_RULES[i][0].test(item.desc)) { var c = byName[normDesc(CATEGORY_RULES[i][1])]; if (c) return { categoryId: c.id, source: "regra" }; }
    }
    var fb = byName[normDesc(fallbackName || "Produtos e Insumos")];
    return { categoryId: fb ? fb.id : null, source: "padrao" };
  }

  global.NfParser = {
    parseText: parseText, parseItemLine: parseItemLine, parseSefazText: parseSefazText, distributeDiscount: distributeDiscount, num: num, merge: merge, needsSecondPass: needsSecondPass,
    parseQr: parseQr, keyInfo: keyInfo, keyDigitOk: keyDigitOk, keyFromText: keyFromText,
    cnpjOk: cnpjOk, fmtCnpj: fmtCnpj, parseMoney: parseMoney, reconcile: reconcile,
    suggestCategory: suggestCategory, normDesc: normDesc, round2: round2
  };
})(typeof window !== "undefined" ? window : globalThis);
