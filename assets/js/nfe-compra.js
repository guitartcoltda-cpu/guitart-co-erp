/* ============================================================
   Importar Nota de Compra (NF-e) — tela — 17/12/2026
   Botão "Importar Nota de Compra" no Estoque e em Contas a Pagar.
   1. Escolhe o arquivo (XML da NF-e, PDF da DANFE ou foto/scan — pode
      escolher mais de um, ex.: as duas páginas da DANFE).
   2. O sistema lê (ver nfe-compra-parser.js) e abre a CONFERÊNCIA: dados da
      nota, cada item ligado a um produto do estoque (ou "cadastrar novo"),
      quantidade que entra, custo, e os boletos.
   3. Quem estiver operando confere/corrige e clica em "Confirmar inclusão":
      - entrada no estoque (stockMovements "entrada", motivo compra ou
        bonificação) — o estoque é somado em cima do valor mais recente do
        servidor (DB.mergeRecordUpdate), como em "Movimentar Estoque";
      - um lançamento PENDENTE em Contas a Pagar por boleto, com o arquivo
        da nota anexado;
      - a chave da nota fica gravada para impedir importar a mesma nota 2x;
      - o vínculo "código do fornecedor → produto" fica salvo no produto,
        para a próxima nota do mesmo fornecedor já vir ligada.
   ============================================================ */
(function (global) {
  "use strict";

  var LIBS = {
    tesseract: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js",
    pdfjs: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js",
    pdfWorker: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js",
    langPath: "https://cdn.jsdelivr.net/npm/@tesseract.js-data/por/4.0.0_best_int",
    jspdf: "assets/vendor/jspdf.umd.min.js"
  };
  var PAY_METHODS = ["Boleto", "Pix", "Transferência", "Cartão de Crédito", "Cartão de Débito", "Dinheiro"];
  var MAX_PAGES = 6;

  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function r3(n) { return Math.round((Number(n) || 0) * 1000) / 1000; }
  function esc(s) { return Utils.escapeHtml(s == null ? "" : String(s)); }
  function money(v) { return Utils.fmtMoney(r2(v)); }
  function moneyIn(v) { return v == null || v === "" ? "" : r2(v).toFixed(2).replace(".", ","); }
  function parseIn(v) { var s = String(v || "").trim().replace(/\s/g, "").replace(/R\$/i, ""); if (!s) return 0; if (s.indexOf(",") >= 0) s = s.replace(/\./g, "").replace(",", "."); var n = Number(s); return isFinite(n) ? n : 0; }
  function titleCase(s) {
    return String(s || "").toLowerCase().replace(/(^|\s)([a-zà-ú])/g, function (m, a, b) { return a + b.toUpperCase(); })
      .replace(/\b(Do|Da|De|Dos|Das|E)\b/g, function (w) { return w.toLowerCase(); }).replace(/\bLtda\b/i, "Ltda");
  }

  // ---------------- carregadores (iguais aos da "Despesa por foto") ----------------
  var _loaded = {};
  function loadScript(url) {
    if (_loaded[url]) return _loaded[url];
    _loaded[url] = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = url; s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { delete _loaded[url]; reject(new Error("Não foi possível carregar o leitor de notas. Confira a internet.")); };
      document.head.appendChild(s);
    });
    return _loaded[url];
  }
  var _worker = null;
  function getWorker(onStatus) {
    if (_worker) return _worker;
    _worker = loadScript(LIBS.tesseract).then(function () {
      return global.Tesseract.createWorker("por", 1, {
        langPath: LIBS.langPath,
        logger: function (m) {
          if (!m || !m.status) return;
          if (/recognizing/.test(m.status)) onStatus("Lendo a nota… " + Math.round((m.progress || 0) * 100) + "%");
          else if (/loading|initializ/.test(m.status)) onStatus("Preparando o leitor (só demora na primeira vez)…");
        }
      });
    }).then(function (w) {
      return w.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" }).then(function () { return w; });
    });
    _worker.catch(function () { _worker = null; });
    return _worker;
  }
  function grayscale(canvas) {
    var c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height;
    var ctx = c.getContext("2d"); ctx.drawImage(canvas, 0, 0);
    var d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
    for (var i = 0; i < p.length; i += 4) { var g = (p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114) | 0; p[i] = p[i + 1] = p[i + 2] = g; }
    ctx.putImageData(d, 0, 0);
    return c;
  }
  function ocr(canvas, onStatus) {
    return getWorker(onStatus).then(function (w) { return w.recognize(grayscale(canvas)); }).then(function (r) { return (r && r.data && r.data.text) || ""; });
  }

  // Texto de uma página de PDF que já tem texto (DANFE gerada pelo sistema
  // do fornecedor): agrupa os pedaços por linha (y) e separa colunas com
  // 2+ espaços quando há um vão — o mesmo formato que o OCR produz.
  function pageTextLines(page) {
    return page.getTextContent().then(function (tc) {
      var rows = [];
      tc.items.forEach(function (it) {
        if (!it.str || !it.str.trim()) return;
        var x = it.transform[4], y = it.transform[5], h = Math.abs(it.transform[3]) || 8;
        var row = null;
        for (var i = 0; i < rows.length; i++) if (Math.abs(rows[i].y - y) <= Math.max(2, h * 0.35)) { row = rows[i]; break; }
        if (!row) { row = { y: y, parts: [] }; rows.push(row); }
        row.parts.push({ x: x, w: it.width || 0, s: it.str, h: h });
      });
      rows.sort(function (a, b) { return b.y - a.y; });
      return rows.map(function (r) {
        r.parts.sort(function (a, b) { return a.x - b.x; });
        var out = "", end = null;
        r.parts.forEach(function (p) {
          if (end != null) { var gap = p.x - end; out += gap > p.h * 1.2 ? "   " : (gap > p.h * 0.15 ? " " : ""); }
          out += p.s; end = p.x + p.w;
        });
        return out;
      }).join("\n");
    });
  }
  function renderPage(page) {
    var vp1 = page.getViewport({ scale: 1 });
    var scale = Math.max(1, Math.min(3, 2200 / vp1.width));
    var vp = page.getViewport({ scale: scale });
    var c = document.createElement("canvas");
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    var ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    return page.render({ canvasContext: ctx, viewport: vp }).promise.then(function () { return c; });
  }
  function imageToCanvas(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var scale = Math.min(1, 2400 / img.naturalWidth);
        var c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
        var ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url); resolve(c);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Não consegui abrir a imagem " + file.name + ".")); };
      img.src = url;
    });
  }
  function readAsText(file) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(String(r.result || "")); }; r.onerror = function () { rej(new Error("Não consegui ler " + file.name)); }; r.readAsText(file); }); }
  function readAsDataUrl(file) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(String(r.result || "")); }; r.onerror = function () { rej(new Error("Não consegui ler " + file.name)); }; r.readAsDataURL(file); }); }
  function isXml(f) { return /xml/i.test(f.type) || /\.xml$/i.test(f.name || ""); }
  function isPdf(f) { return /pdf/i.test(f.type) || /\.pdf$/i.test(f.name || ""); }

  // Lê todos os arquivos escolhidos e devolve { parsed, boletos, files }.
  // Cada página é classificada: BOLETO (vai para a parcela correspondente
  // em Contas a Pagar) ou NOTA (DANFE — é lida, mas não é anexada).
  function processFiles(files, onStatus) {
    var P = global.NfeCompra;
    var xmls = files.filter(isXml), others = files.filter(function (f) { return !isXml(f); });
    var parts = [], boletos = [];
    var chain = Promise.resolve();
    var xmlResult = null;
    xmls.forEach(function (f) {
      chain = chain.then(function () { onStatus("Lendo o XML " + f.name + "…"); return readAsText(f); }).then(function (t) {
        var r = P.parseXml(t);
        if (!xmlResult) xmlResult = r;
      });
    });
    function handlePage(f, pn, pageCount, canvas, text, textPdf) {
      if (P.isBoletoText(text)) {
        boletos.push({ file: f, page: pn, pageCount: pageCount, canvas: canvas, text: text, label: f.name + (pageCount > 1 ? " (pág. " + pn + ")" : "") });
        return;
      }
      if (xmlResult) return; // DANFE junto com o XML: o XML já tem tudo
      var part = P.parseDanfeText(text);
      if (textPdf) part.textPdf = true;
      parts.push(part);
    }
    others.forEach(function (f) {
      chain = chain.then(function () {
        if (isPdf(f)) {
          onStatus("Abrindo " + f.name + "…");
          return loadScript(LIBS.pdfjs).then(function () {
            global.pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
            return f.arrayBuffer().then(function (buf) { return global.pdfjsLib.getDocument({ data: buf }).promise; });
          }).then(function (pdf) {
            var n = Math.min(pdf.numPages, MAX_PAGES), seq = Promise.resolve();
            for (var i = 1; i <= n; i++) (function (pn) {
              seq = seq.then(function () { return pdf.getPage(pn); }).then(function (page) {
                return pageTextLines(page).then(function (txt) {
                  return renderPage(page).then(function (canvas) {
                    if (txt.replace(/\s/g, "").length > 300 && /\d{2}\/\d{2}\/\d{4}/.test(txt)) return handlePage(f, pn, pdf.numPages, canvas, txt, true);
                    onStatus("Lendo a página " + pn + " de " + f.name + "…");
                    return ocr(canvas, onStatus).then(function (t) { handlePage(f, pn, pdf.numPages, canvas, t, false); });
                  });
                });
              });
            })(i);
            return seq;
          });
        }
        if (/^image\//i.test(f.type) || /\.(jpe?g|png|webp|heic)$/i.test(f.name || "")) {
          return imageToCanvas(f).then(function (canvas) {
            onStatus("Lendo " + f.name + "…");
            return ocr(canvas, onStatus).then(function (t) { handlePage(f, 1, 1, canvas, t, false); });
          });
        }
        throw new Error("Formato não reconhecido: " + f.name + ". Use XML, PDF ou imagem.");
      });
    });
    return chain.then(function () {
      var parsed = xmlResult || P.merge(parts);
      if (!parsed) throw new Error(boletos.length ? "Só encontrei boleto(s). Escolha também a nota (XML, PDF ou foto da DANFE)." : "Não consegui ler a nota.");
      if (!xmlResult) {
        parsed.ocr = !parts.every(function (p) { return p.textPdf; });
        if (!parsed.items.length) throw new Error("Não encontrei os itens da nota. Se tiver o XML da NF-e (o fornecedor manda por e-mail), importe ele — a leitura é exata.");
      }
      boletos.forEach(function (b) { b.info = P.parseBoleto(b.text, parsed.issueDate); });
      return { parsed: parsed, boletos: boletos, files: files };
    });
  }

  // Anexo de UM boleto: o arquivo original quando ele é só esse boleto;
  // quando o PDF tem vários boletos, só a página dele (vira um PDF de 1 página).
  function boletoAttachment(b, label) {
    var f = b.file;
    if (b.pageCount === 1 && f.size <= 4 * 1024 * 1024) {
      return readAsDataUrl(f).then(function (d) { return { name: f.name, type: f.type || (isPdf(f) ? "application/pdf" : "image/jpeg"), size: f.size, dataUrl: d }; });
    }
    if (!b.canvas) return Promise.resolve(null);
    return loadScript(LIBS.jspdf).then(function () {
      var JsPDF = global.jspdf && global.jspdf.jsPDF;
      if (!JsPDF) return null;
      var c = b.canvas, w = Math.min(1400, c.width), h = Math.round(c.height * w / c.width);
      var cc = document.createElement("canvas"); cc.width = w; cc.height = h; cc.getContext("2d").drawImage(c, 0, 0, w, h);
      var img = cc.toDataURL("image/jpeg", 0.75);
      var doc = new JsPDF({ orientation: h >= w ? "p" : "l", unit: "mm", format: "a4" });
      var pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight(), sc = Math.min(pw / w, ph / h);
      doc.addImage(img, "JPEG", (pw - w * sc) / 2, (ph - h * sc) / 2, w * sc, h * sc);
      var dataUrl = doc.output("datauristring").replace(/^data:application\/pdf;filename=[^;]*;/, "data:application/pdf;");
      return { name: (label || "Boleto") + ".pdf", type: "application/pdf", size: Math.round(dataUrl.length * 0.75), dataUrl: dataUrl };
    }).catch(function () { return null; });
  }
  function fileAttachment(f) {
    return new Promise(function (resolve) {
      if (Utils.fileToAttachmentDataUrl) Utils.fileToAttachmentDataUrl(f, 4 * 1024 * 1024, function (r) { resolve(r && !r.error ? r : (r && r.error === "toolarge" ? { error: "toolarge" } : null)); });
      else readAsDataUrl(f).then(function (d) { resolve({ name: f.name, type: f.type, size: f.size, dataUrl: d }); }, function () { resolve(null); });
    });
  }

  // ---------------- nota já importada? ----------------
  function findDuplicate(parsed) {
    var key = parsed.key, cnpj = String(parsed.supplier.cnpj || "").replace(/\D/g, ""), num = String(parsed.number || "");
    function same(r) { return (key && r.nfeKey === key) || (cnpj && num && r.nfeCnpj === cnpj && String(r.nfeNumber) === num); }
    return DB.all("stockMovements").find(same) || DB.all("transactions").find(same) || null;
  }

  // ---------------- tela 1: escolher arquivo ----------------
  function open() {
    var body =
      '<p class="small text-muted" style="margin-bottom:14px;">Escolha o <strong>XML da NF-e</strong> (o fornecedor manda por e-mail — a leitura é exata) ou o <strong>PDF/foto da DANFE</strong>. Pode escolher mais de um arquivo da mesma nota (ex.: página 1 e página 2) e, se tiver, <strong>os boletos</strong> junto — cada boleto é anexado à sua parcela em Contas a Pagar. Antes de gravar, você confere tudo.</p>' +
      '<div class="flex" style="gap:10px;flex-wrap:wrap;">' +
        '<label class="btn btn-primary" style="cursor:pointer;flex:1;justify-content:center;min-width:180px;"><i class="fa-solid fa-file-import"></i> Escolher arquivo(s) da nota' +
          '<input type="file" id="nfc-file" multiple accept=".xml,text/xml,application/xml,application/pdf,image/*" style="display:none;"></label>' +
        '<label class="btn btn-outline" style="cursor:pointer;flex:1;justify-content:center;min-width:150px;"><i class="fa-solid fa-camera"></i> Fotografar a nota' +
          '<input type="file" id="nfc-cam" accept="image/*" capture="environment" style="display:none;"></label>' +
      '</div>' +
      '<div id="nfc-status" class="small" style="margin-top:14px;min-height:20px;"></div>';
    var box = Modal.open({ title: "Importar Nota de Compra", bodyHtml: body, footHtml: '<button class="btn btn-secondary" data-close-modal>Cancelar</button>' });
    var status = box.querySelector("#nfc-status");
    function setStatus(msg, kind) { status.innerHTML = msg ? '<i class="fa-solid ' + (kind === "err" ? "fa-triangle-exclamation text-danger" : "fa-spinner fa-spin") + '"></i> ' + esc(msg) : ""; }
    var busy = false;
    function onFile(ev) {
      var files = Array.prototype.slice.call(ev.target.files || []);
      ev.target.value = "";
      if (!files.length || busy) return;
      busy = true;
      box.querySelectorAll("label.btn").forEach(function (l) { l.style.pointerEvents = "none"; l.style.opacity = ".5"; });
      processFiles(files, setStatus).then(function (res) {
        busy = false;
        openReview(res);
      }).catch(function (e) {
        busy = false;
        box.querySelectorAll("label.btn").forEach(function (l) { l.style.pointerEvents = ""; l.style.opacity = ""; });
        setStatus(e && e.message ? e.message : "Não consegui ler essa nota.", "err");
      });
    }
    box.querySelector("#nfc-file").addEventListener("change", onFile);
    box.querySelector("#nfc-cam").addEventListener("change", onFile);
  }

  // ---------------- tela 2: conferência ----------------
  function openReview(res) {
    var P = global.NfeCompra;
    var d = res.parsed;
    var products = DB.all("products").filter(function (p) { return p.active !== false; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    var categories = DB.all("categories").filter(function (c) { return c.type === "despesa"; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    var costCenters = DB.all("costCenters");
    var cnpj = String(d.supplier.cnpj || "").replace(/\D/g, "");
    // nome do fornecedor: o usado numa importação anterior com o mesmo CNPJ, senão o da nota
    var prev = DB.all("transactions").filter(function (t) { return cnpj && t.nfeCnpj === cnpj && t.supplier; })[0];
    var supplierName = (prev && prev.supplier) || titleCase(d.supplier.name || "");
    var ctx = { supplierName: d.supplier.name || supplierName, cnpj: cnpj, ocr: d.source === "danfe" && !!d.ocr };
    var dup = findDuplicate(d);

    function makeRow(it, i) {
      var m = P.matchProducts(it, products, ctx);
      var best = m[0] || null;
      var sug = P.suggestNewProduct(it, products, ctx);
      var row = {
        i: i, it: it, include: true, matches: m,
        productId: best ? best.product.id : "__new",
        how: best ? best.how : "",
        score: best ? best.score : 0,
        linkFactor: best && best.factor ? best.factor : null,
        np: sug, qty: it.qty, unitPrice: it.unitPrice,
        updateCost: false,
        check: !!it.check || !!it.manual || (best && (best.how === "tom-parecido" || (best.how === "nome" && best.score < 0.6)))
      };
      return row;
    }
    var rows = d.items.map(makeRow);
    function rematch(row) {
      var fresh = makeRow(row.it, row.i);
      ["matches", "productId", "how", "score", "linkFactor", "np"].forEach(function (k) { row[k] = fresh[k]; });
      row.stockQtyEdited = null; row.costEdited = null;
    }
    function prodOf(row) { return row.productId && row.productId.charAt(0) !== "_" ? DB.get("products", row.productId) : null; }
    function factorOf(row) {
      var p = prodOf(row);
      return P.stockFactor(row.it, p || { packageUnit: row.np.packageUnit, packageSize: row.np.packageSize }, row.productId === (row.matches[0] && row.matches[0].product.id) ? row.linkFactor : null);
    }
    function stockQty(row) { return row.stockQtyEdited != null ? row.stockQtyEdited : r3(row.qty * factorOf(row)); }
    function rowTotal(row) { return r2(row.qty * row.unitPrice); }
    // Custo "pela nota": valor do item − desconto + frete/IPI/ST rateados, por unidade da nota.
    function notaUnitCost(row) {
      var it = row.it, base = rowTotal(row);
      return row.qty > 0 ? (base - (it.discount || 0) + (it.extras || 0)) / row.qty : row.unitPrice;
    }
    // Custo EFETIVO: o que foi pago (valor financeiro) dividido por TUDO o
    // que veio na nota, brindes incluídos — ex.: R$ 1.487,90 pagos por
    // R$ 2.262,80 em mercadoria = cada item sai por 65,76% do preço da nota.
    function effectiveRatio() {
      var all = r2(rows.reduce(function (s, r) { return s + rowTotal(r); }, 0));
      var paid = d.financialValue != null ? d.financialValue : r2(rows.reduce(function (s, r) { return s + (r.it.bonus ? 0 : rowTotal(r)); }, 0));
      return all > 0 && paid > 0 ? Math.min(1, paid / all) : 1;
    }
    var costMode = "keep"; // keep | nota | efetivo
    function costPerStockUnit(row) {
      if (row.costEdited != null) return row.costEdited;
      var f = factorOf(row) || 1;
      if (costMode === "efetivo") return r2(row.unitPrice * effectiveRatio() / f);
      return r2(notaUnitCost(row) / f);
    }
    function movementUnitCost(row) { return row.it.bonus ? 0 : r2(notaUnitCost(row) / (factorOf(row) || 1)); }
    function applyCostMode() {
      rows.forEach(function (r) {
        r.costEdited = null;
        r.updateCost = costMode === "efetivo" || (costMode === "nota" && !r.it.bonus);
      });
    }
    var hasBonus = d.items.some(function (i) { return i.bonus; });

    var boletos = res.boletos || [];
    var inst = (d.installments || []).map(function (p) { return { dueDate: p.dueDate || "", amount: p.amount }; });
    // a nota não trouxe as parcelas, mas vieram boletos: uma parcela por boleto
    if (!inst.length && boletos.length) {
      boletos.slice().sort(function (a, b) { return String(a.info.dueDate || "9").localeCompare(String(b.info.dueDate || "9")); })
        .forEach(function (b) { inst.push({ dueDate: b.info.dueDate || "", amount: b.info.amount != null ? b.info.amount : 0 }); });
    }
    if (!inst.length && d.financialValue > 0) inst.push({ dueDate: "", amount: d.financialValue });
    // cada parcela: boleto lido junto (índice em `boletos`) ou arquivo anexado à mão
    var bmatch = P.matchBoletos(inst, boletos.map(function (b) { return b.info; }));
    inst.forEach(function (p, i) { p.boleto = bmatch[i]; p.manual = null; });

    function defaultCategoryId() {
      var cnt = { uso_interno: 0, revenda: 0 };
      rows.forEach(function (r) { if (!r.include || r.it.bonus) return; var p = prodOf(r); var t = p ? p.type : r.np.type; cnt[t === "revenda" ? "revenda" : "uso_interno"] += rowTotal(r); });
      var name = cnt.revenda > cnt.uso_interno ? "Produtos para Revenda (compra)" : "Produtos e Insumos";
      var c = categories.find(function (x) { return x.name === name; });
      return c ? c.id : (categories[0] && categories[0].id);
    }
    var ccDefault = (costCenters.find(function (c) { return /operacional/i.test(c.name); }) || costCenters[0] || {}).id;
    var label = "NF " + (d.numberFmt || d.number || "s-n") + " " + (supplierName.split(" ")[0] || "");

    var head =
      (dup ? '<div class="nf-alert nf-alert-danger"><i class="fa-solid fa-triangle-exclamation"></i> Esta nota <strong>já foi importada</strong> em ' + esc(Utils.fmtDate((dup.createdAt || dup.date || "").slice(0, 10))) + (dup.createdByName ? ' por ' + esc(dup.createdByName) : '') + '. Para não lançar estoque e boletos em dobro, a inclusão está bloqueada.</div>' : '') +
      (d.source === "xml"
        ? '<div class="nf-alert" style="background:var(--color-success-bg,#e6f6ec);color:var(--color-success,#1f7a3f);border-color:transparent;"><i class="fa-solid fa-circle-check"></i> Lido do <strong>XML da NF-e</strong> — dados exatos da nota.</div>'
        : '<div class="nf-alert"><i class="fa-solid fa-eye"></i> ' + (d.ocr ? 'Lido <strong>pela imagem</strong> (leitura automática). Confira os itens com a etiqueta <span class="nf-check-badge">conferir</span> olhando a nota.' : 'Lido do texto do PDF da DANFE. Confira os itens antes de confirmar.') + '</div>') +
      (d.checks && d.checks.length ? '<div class="nf-alert nf-alert-danger">' + d.checks.map(function (c) { return '<div><i class="fa-solid fa-triangle-exclamation"></i> ' + esc(c) + '</div>'; }).join("") + '</div>' : '') +
      (d.warnings && d.warnings.length ? '<div class="nf-alert">' + d.warnings.map(function (c) { return '<div><i class="fa-solid fa-circle-info"></i> ' + esc(c) + '</div>'; }).join("") + '</div>' : '') +
      '<div class="form-grid nfc-head">' +
        '<div class="form-field"><label>Fornecedor</label><input type="text" id="nfc-supplier" value="' + esc(supplierName) + '"></div>' +
        '<div class="form-field"><label>Nota fiscal</label><input type="text" id="nfc-number" value="' + esc(d.numberFmt || d.number || "") + '"' + (d.key ? " readonly" : "") + '></div>' +
        '<div class="form-field"><label>Emissão</label><input type="date" id="nfc-issue" value="' + esc(d.issueDate || "") + '"></div>' +
        '<div class="form-field"><label>Entrada no estoque</label><input type="date" id="nfc-entry" value="' + esc(Utils.todayISO()) + '"></div>' +
      '</div>' +
      '<div class="small text-muted" style="margin:4px 0 10px;">' +
        (cnpj ? 'CNPJ ' + esc(P.fmtCnpj(cnpj)) : '<span class="text-danger">CNPJ não lido</span>') +
        (d.series ? ' · Série ' + esc(d.series) : '') +
        (d.order ? ' · Pedido ' + esc(d.order) : '') +
        (d.key ? ' · <i class="fa-solid fa-key"></i> Chave ' + esc(d.key.replace(/(\d{4})(?=\d)/g, "$1 ")) : ' · <span class="text-danger">chave de acesso não lida</span>') +
      '</div>';

    var body = head +
      '<div class="nf-items-head"><strong>Itens da nota</strong> <span class="small text-muted">— escolha o produto do estoque de cada item. Itens de <span class="nfc-bonus">brinde/bonificação</span> entram no estoque sem custo.</span></div>' +
      '<div class="nfc-costmode"><label for="nfc-costmode" class="small" style="font-weight:600;">Custo dos produtos que já existem:</label> <select id="nfc-costmode">' +
        '<option value="keep" selected>Manter o custo atual (não alterar)</option>' +
        '<option value="nota">Atualizar pelo preço da nota</option>' +
        '<option value="efetivo">Atualizar pelo custo efetivo' + (hasBonus ? ' (brindes rateados)' : '') + '</option>' +
      '</select> <span class="small text-muted" id="nfc-costmode-hint"></span></div>' +
      '<div id="nfc-items"></div>' +
      '<button type="button" class="btn btn-sm btn-ghost" id="nfc-add-item"><i class="fa-solid fa-plus"></i> Adicionar item (que não foi lido)</button>' +
      '<div class="nf-summary" id="nfc-sum"></div>' +
      '<div class="divider" style="margin:14px 0;"></div>' +
      '<div class="nfc-bills-head"><label class="checkbox-wrap" style="display:flex;gap:8px;align-items:center;"><input type="checkbox" id="nfc-bills-on"' + (inst.length ? " checked" : "") + '> <strong>Lançar os boletos em Contas a Pagar</strong></label></div>' +
      '<div id="nfc-bills-box">' +
        '<div class="form-grid" style="margin-top:8px;">' +
          '<div class="form-field"><label>Categoria</label><select id="nfc-cat">' + categories.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join("") + '</select></div>' +
          '<div class="form-field"><label>Centro de custo</label><select id="nfc-cc">' + costCenters.map(function (c) { return '<option value="' + c.id + '"' + (c.id === ccDefault ? " selected" : "") + '>' + esc(c.name) + '</option>'; }).join("") + '</select></div>' +
          '<div class="form-field"><label>Forma de pagamento</label><select id="nfc-pay">' + PAY_METHODS.map(function (p) { return '<option' + (p === (d.paymentHint || "Boleto") ? " selected" : "") + '>' + esc(p) + '</option>'; }).join("") + '</select></div>' +
        '</div>' +
        '<div id="nfc-bills"></div>' +
        '<button type="button" class="btn btn-sm btn-ghost" id="nfc-add-bill"><i class="fa-solid fa-plus"></i> Adicionar parcela</button>' +
        '<div class="small text-muted" style="margin-top:4px;">As parcelas entram como <strong>pendentes</strong>. O arquivo da nota não é anexado; o boleto é anexado quando vier junto — sem boleto, a parcela fica sem anexo para anexar depois em Contas a Pagar.</div>' +
      '</div>';

    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="nfc-save"' + (dup ? " disabled" : "") + '><i class="fa-solid fa-check"></i> Confirmar inclusão</button>';
    var box = Modal.open({ title: "Conferir nota de compra" + (d.numberFmt ? " nº " + d.numberFmt : ""), wide: true, bodyHtml: body, footHtml: foot });
    box.classList.add("nfc-modal");
    var catSel = box.querySelector("#nfc-cat");
    catSel.value = defaultCategoryId() || "";
    var catTouched = false;
    catSel.addEventListener("change", function () { catTouched = true; });

    function productOptions(row) {
      var opts = [];
      var seen = {};
      if (row.matches.length) {
        opts.push('<optgroup label="Sugestões">');
        row.matches.forEach(function (m) { seen[m.product.id] = 1; opts.push('<option value="' + m.product.id + '"' + (row.productId === m.product.id ? " selected" : "") + '>' + esc(m.product.name) + (m.how === "vinculo" ? " (já ligado antes)" : "") + '</option>'); });
        opts.push('</optgroup>');
      }
      opts.push('<option value="__new"' + (row.productId === "__new" ? " selected" : "") + '>+ Cadastrar como produto novo</option>');
      opts.push('<option value="__skip"' + (row.productId === "__skip" ? " selected" : "") + '>Não dar entrada no estoque</option>');
      opts.push('<optgroup label="Todos os produtos">');
      products.forEach(function (p) { if (!seen[p.id]) opts.push('<option value="' + p.id + '"' + (row.productId === p.id ? " selected" : "") + '>' + esc(p.name) + (p.supplier ? " · " + esc(p.supplier) : "") + '</option>'); });
      opts.push('</optgroup>');
      return opts.join("");
    }

    function rowHtml(row) {
      var it = row.it, p = prodOf(row);
      var isNew = row.productId === "__new", skip = row.productId === "__skip";
      var unitLbl = p ? (p.unit || "un") : (isNew ? (row.np.unit || "un") : "");
      var pk = p ? (p.packageSize && (p.packageUnit === "g" || p.packageUnit === "ml") ? p.packageSize + " " + p.packageUnit : "") : (isNew && row.np.packageSize ? row.np.packageSize + " " + row.np.packageUnit : "");
      var notes = (it.notes || []).slice();
      if (row.how === "nome" && row.score < 0.6 && !isNew && !skip) notes.push("Ligação pelo nome com pouca certeza — confira o produto.");
      if (row.how === "tom-parecido" && !isNew && !skip && p) notes.push("O tom " + (P.shadeOf(it.desc) || "") + " não existe no estoque; sugeri " + p.name + " (1 dígito diferente — o OCR pode ter errado). Confira na nota.");
      return '<div class="nf-item' + (row.include ? "" : " nf-item-off") + (row.check ? " nf-item-check" : "") + '" data-i="' + row.i + '">' +
        '<div class="nf-item-top">' +
          '<label class="nf-inc" title="Incluir este item"><input type="checkbox" data-f="include"' + (row.include ? " checked" : "") + '></label>' +
          '<span class="nf-seq">' + (row.i + 1) + '</span>' +
          (it.manual
            ? '<div class="nf-desc"><input type="text" data-f="desc" placeholder="Descrição do item, como está na nota" value="' + esc(it.desc) + '" style="width:100%;"> <label class="small" style="font-weight:400;"><input type="checkbox" data-f="bonus"' + (it.bonus ? " checked" : "") + '> brinde / bonificação (sem custo)</label></div>'
            : '<div class="nf-desc">' + esc(it.desc || "(sem descrição)") + ' <span class="small text-muted" style="font-weight:400;">' + (it.code ? "cód. " + esc(it.code) + " · " : "") + "CFOP " + esc(it.cfop) + '</span></div>') +
          (it.bonus ? '<span class="nfc-bonus">brinde / bonificação</span>' : '') +
          (row.check ? '<span class="nf-check-badge">conferir</span>' : '') +
        '</div>' +
        (notes.length ? '<div class="small" style="color:#9a6413;margin:4px 0 0 52px;">' + notes.map(esc).join(" · ") + '</div>' : '') +
        '<div class="nfc-grid">' +
          '<div class="form-field"><label>Qtd. na nota (' + esc(it.unit) + ')</label><input type="text" inputmode="decimal" data-f="qty" value="' + String(row.qty).replace(".", ",") + '"></div>' +
          '<div class="form-field"><label>Valor unit.</label><input type="text" inputmode="decimal" data-f="unitPrice" value="' + moneyIn(row.unitPrice) + '"></div>' +
          '<div class="form-field nfc-tot"><label>Total</label><div class="nf-total">' + money(rowTotal(row)) + (it.bonus ? ' <span class="small text-muted" style="font-weight:400;">(sem custo)</span>' : '') + '</div></div>' +
          '<div class="form-field nfc-prod"><label>Produto no estoque</label><select data-f="productId">' + productOptions(row) + '</select></div>' +
          (skip ? '' :
            '<div class="form-field"><label>Entra no estoque' + (unitLbl ? " (" + esc(unitLbl) + ")" : "") + '</label><input type="text" inputmode="decimal" data-f="stockQty" value="' + String(stockQty(row)).replace(".", ",") + '">' +
              '<div class="small text-muted">' + (p ? "Hoje: " + Utils.fmtNumber(p.currentStock || 0, 2) + " " + esc(p.unit || "un") : "") + (pk ? (p ? " · " : "") + "1 " + esc(unitLbl || "un") + " = " + esc(pk) : "") + '</div></div>' +
            '<div class="form-field"><label>Custo por ' + esc(unitLbl || "un") + '</label>' +
              '<input type="text" inputmode="decimal" data-f="cost" value="' + moneyIn(costPerStockUnit(row)) + '"' + (p && !row.updateCost ? ' disabled title="O custo deste produto não será alterado"' : '') + '>' +
              (p ? '<label class="small" style="display:flex;gap:4px;align-items:center;font-weight:400;margin-top:2px;"><input type="checkbox" data-f="updateCost"' + (row.updateCost ? " checked" : "") + '> atualizar (hoje ' + money(p.costPrice || 0) + ')</label>' : '<div class="small text-muted">custo do cadastro</div>') +
            '</div>') +
        '</div>' +
        (isNew ? '<div class="nfc-new">' +
          '<div class="form-field nfc-new-name"><label>Nome do produto novo</label><input type="text" data-f="np.name" value="' + esc(row.np.name) + '"></div>' +
          '<div class="form-field"><label>Tipo</label><select data-f="np.type"><option value="uso_interno"' + (row.np.type !== "revenda" ? " selected" : "") + '>Uso Interno</option><option value="revenda"' + (row.np.type === "revenda" ? " selected" : "") + '>Revenda</option></select></div>' +
          '<div class="form-field"><label>Embalagem</label><select data-f="np.packageUnit"><option value="">Sem (só unidades)</option><option value="g"' + (row.np.packageUnit === "g" ? " selected" : "") + '>Gramas</option><option value="ml"' + (row.np.packageUnit === "ml" ? " selected" : "") + '>Mililitros</option></select></div>' +
          '<div class="form-field"><label>Tamanho</label><input type="number" min="1" step="1" data-f="np.packageSize" value="' + (row.np.packageSize || "") + '"></div>' +
        '</div>' : '') +
      '</div>';
    }
    var listEl = box.querySelector("#nfc-items");
    var cmSel = box.querySelector("#nfc-costmode");
    box.querySelector("#nfc-add-item").addEventListener("click", function () {
      var it = { code: "", ean: "", desc: "", ncm: "", cfop: "5102", unit: "UN", qty: 1, unitPrice: 0, total: 0, discount: 0, extras: 0, bonus: false, manual: true, check: true, notes: [] };
      d.items.push(it);
      var row = makeRow(it, rows.length);
      row.productId = "__skip";
      rows.push(row);
      renderItems();
      var inp = listEl.querySelector('[data-i="' + row.i + '"] [data-f="desc"]'); if (inp) inp.focus();
    });
    function costHint() {
      var h = box.querySelector("#nfc-costmode-hint");
      h.textContent = costMode === "efetivo" ? "Pago " + money(d.financialValue != null ? d.financialValue : 0) + " ÷ mercadoria da nota = " + (effectiveRatio() * 100).toFixed(2).replace(".", ",") + "% do preço de cada item." :
        costMode === "nota" ? "Brindes não mudam o custo." : "Produtos novos usam o custo mostrado no item.";
    }
    cmSel.addEventListener("change", function () { costMode = cmSel.value; applyCostMode(); costHint(); renderItems(); });
    function renderItems() { listEl.innerHTML = rows.map(rowHtml).join(""); renderSum(); }
    function renderSum() {
      var buy = 0, bonus = 0, nStock = 0, nNew = 0;
      rows.forEach(function (r) {
        if (!r.include) return;
        if (r.it.bonus) bonus += rowTotal(r); else buy += rowTotal(r);
        if (r.productId !== "__skip") nStock++;
        if (r.productId === "__new") nNew++;
      });
      buy = r2(buy); bonus = r2(bonus);
      var fin = d.financialValue;
      var billsSum = r2(inst.reduce(function (s, p) { return s + (Number(p.amount) || 0); }, 0));
      var ok = fin == null || Math.abs(buy - fin) <= 0.05;
      box.querySelector("#nfc-sum").innerHTML =
        '<div class="nf-sum-row"><span>Itens comprados (incluídos)</span><strong>' + money(buy) + '</strong></div>' +
        (bonus ? '<div class="nf-sum-row"><span>Brindes / bonificação (sem custo)</span><span>' + money(bonus) + '</span></div>' : '') +
        (fin != null ? '<div class="nf-sum-row"><span>Valor financeiro da nota (a pagar)</span><span>' + money(fin) + (ok ? ' <i class="fa-solid fa-circle-check" style="color:var(--color-success,#1f7a3f);"></i>' : ' <span class="text-danger small">diferença ' + money(r2(buy - fin)) + '</span>') + '</span></div>' : '') +
        '<div class="nf-sum-row small text-muted"><span>' + nStock + ' item(ns) entram no estoque' + (nNew ? ' · ' + nNew + ' produto(s) novo(s) serão cadastrados' : '') + '</span><span>' + (box.querySelector("#nfc-bills-on") && box.querySelector("#nfc-bills-on").checked ? inst.length + ' boleto(s) · ' + money(billsSum) : 'sem boletos') + '</span></div>';
    }
    function billsHtml() {
      var sum = r2(inst.reduce(function (s, p) { return s + (Number(p.amount) || 0); }, 0));
      var fin = d.financialValue;
      return '<div class="nfc-bills">' + inst.map(function (p, i) {
        return '<div class="nfc-bill" data-b="' + i + '"><span class="nf-seq">' + (i + 1) + '/' + inst.length + '</span>' +
          '<div class="form-field"><label>Vencimento</label><input type="date" data-b-f="dueDate" value="' + esc(p.dueDate || "") + '"></div>' +
          '<div class="form-field"><label>Valor</label><input type="text" inputmode="decimal" data-b-f="amount" value="' + moneyIn(p.amount) + '"></div>' +
          boletoCellHtml(p, i) +
          '<button type="button" class="btn btn-sm btn-ghost" data-b-del title="Remover parcela"><i class="fa-solid fa-trash"></i></button></div>';
      }).join("") + '</div>' +
      '<div class="small" style="margin:4px 0;">Total dos boletos: <strong>' + money(sum) + '</strong>' + (fin != null ? (Math.abs(sum - fin) <= 0.02 ? ' <i class="fa-solid fa-circle-check" style="color:var(--color-success,#1f7a3f);"></i> confere com o valor financeiro' : ' <span class="text-danger">— a nota diz ' + money(fin) + '</span>') : '') + '</div>';
    }
    function boletoDesc(b, k) {
      var inf = b.info || {};
      return "Boleto " + (k + 1) + (inf.dueDate ? " · venc. " + Utils.fmtDate(inf.dueDate) : "") + (inf.amount != null ? " · " + money(inf.amount) : "") + (inf.dueDate || inf.amount != null ? "" : " (" + b.label + ")");
    }
    function boletoCellHtml(p, i) {
      var html = '<div class="form-field nfc-bill-att"><label>Boleto</label>';
      if (p.manual) {
        html += '<div class="nfc-att-name"><i class="fa-solid fa-paperclip"></i> ' + esc(p.manual.name) + ' <button type="button" class="btn btn-sm btn-ghost" data-b-unmanual title="Tirar este anexo">×</button></div>';
      } else {
        html += '<select data-b-f="boleto"><option value="-1">Sem boleto (anexar depois)</option>' +
          boletos.map(function (b, k) { return '<option value="' + k + '"' + (p.boleto === k ? " selected" : "") + '>' + esc(boletoDesc(b, k)) + '</option>'; }).join("") + '</select>';
        var b = p.boleto >= 0 ? boletos[p.boleto] : null;
        if (b) {
          var warn = [];
          if (b.info.dueDate && p.dueDate && b.info.dueDate !== p.dueDate) warn.push("vencimento do boleto " + Utils.fmtDate(b.info.dueDate));
          if (b.info.amount != null && p.amount != null && Math.abs(b.info.amount - p.amount) >= 0.01) warn.push("valor do boleto " + money(b.info.amount));
          html += '<div class="small ' + (warn.length ? 'text-danger' : 'text-muted') + '">' + (warn.length ? '<i class="fa-solid fa-triangle-exclamation"></i> Confira: ' + esc(warn.join(" · ")) : '<i class="fa-solid fa-paperclip"></i> ' + esc(b.label)) + '</div>';
        }
        html += '<label class="small nfc-att-pick" style="cursor:pointer;font-weight:400;"><i class="fa-solid fa-paperclip"></i> anexar arquivo<input type="file" data-b-file accept="image/*,application/pdf" style="display:none;"></label>';
      }
      return html + '</div>';
    }
    var billsEl = box.querySelector("#nfc-bills");
    function renderBills() { billsEl.innerHTML = billsHtml(); renderSum(); }

    listEl.addEventListener("change", function (e) {
      var el = e.target, f = el.getAttribute("data-f"); if (!f) return;
      var row = rows[Number(el.closest("[data-i]").getAttribute("data-i"))];
      if (f === "include") row.include = el.checked;
      else if (f === "desc") { row.it.desc = el.value.trim(); rematch(row); }
      else if (f === "bonus") { row.it.bonus = el.checked; row.it.cfop = el.checked ? "5910" : "5102"; row.costEdited = null; }
      else if (f === "productId") { row.productId = el.value; row.stockQtyEdited = null; row.costEdited = null; row.check = row.check && el.value === (row.matches[0] && row.matches[0].product.id); row.how = ""; }
      else if (f === "qty") { row.qty = r3(parseIn(el.value)); row.stockQtyEdited = null; row.costEdited = null; }
      else if (f === "unitPrice") { row.unitPrice = r2(parseIn(el.value)); row.costEdited = null; }
      else if (f === "stockQty") { row.stockQtyEdited = r3(parseIn(el.value)); return renderSum(); }
      else if (f === "cost") { row.costEdited = r2(parseIn(el.value)); return; }
      else if (f === "updateCost") { row.updateCost = el.checked; }
      else if (f.indexOf("np.") === 0) {
        var k = f.slice(3);
        row.np[k] = k === "packageSize" ? (Number(el.value) || null) : el.value;
        if (k === "name") return;
      }
      if (!catTouched) catSel.value = defaultCategoryId() || catSel.value;
      renderItems();
    });
    billsEl.addEventListener("change", function (e) {
      var el = e.target;
      var p = el.closest("[data-b]") ? inst[Number(el.closest("[data-b]").getAttribute("data-b"))] : null;
      if (!p) return;
      if (el.hasAttribute("data-b-file")) {
        var f = el.files && el.files[0]; el.value = "";
        if (!f) return;
        fileAttachment(f).then(function (att) {
          if (!att) { Toast.show("Não foi possível carregar esse arquivo", "danger"); return; }
          if (att.error === "toolarge") { Toast.show("Arquivo muito grande (máximo 4MB)", "danger"); return; }
          p.manual = att; renderBills();
        });
        return;
      }
      var f2 = el.getAttribute("data-b-f"); if (!f2) return;
      if (f2 === "boleto") {
        var k = Number(el.value);
        // o mesmo boleto não fica em duas parcelas
        if (k >= 0) inst.forEach(function (q) { if (q !== p && q.boleto === k) q.boleto = -1; });
        p.boleto = k;
      } else p[f2] = f2 === "amount" ? r2(parseIn(el.value)) : el.value;
      renderBills();
    });
    billsEl.addEventListener("click", function (e) {
      var um = e.target.closest("[data-b-unmanual]");
      if (um) { inst[Number(um.closest("[data-b]").getAttribute("data-b"))].manual = null; renderBills(); return; }
      var b = e.target.closest("[data-b-del]"); if (!b) return;
      inst.splice(Number(b.closest("[data-b]").getAttribute("data-b")), 1);
      renderBills();
    });
    box.querySelector("#nfc-add-bill").addEventListener("click", function () {
      var sum = r2(inst.reduce(function (s, p) { return s + (Number(p.amount) || 0); }, 0));
      var rest = d.financialValue != null ? r2(d.financialValue - sum) : 0;
      inst.push({ dueDate: "", amount: rest > 0 ? rest : 0, boleto: -1, manual: null });
      renderBills();
    });
    var billsOn = box.querySelector("#nfc-bills-on");
    function syncBills() { box.querySelector("#nfc-bills-box").style.display = billsOn.checked ? "" : "none"; renderSum(); }
    billsOn.addEventListener("change", syncBills);
    costHint(); renderItems(); renderBills(); syncBills();

    box.querySelector("#nfc-save").addEventListener("click", function () {
      var btn = this;
      if (dup) return;
      var head = {
        supplier: box.querySelector("#nfc-supplier").value.trim(),
        number: box.querySelector("#nfc-number").value.replace(/\D/g, "") || d.number || "",
        issueDate: box.querySelector("#nfc-issue").value || d.issueDate || null,
        entryDate: box.querySelector("#nfc-entry").value || Utils.todayISO(),
        categoryId: catSel.value, costCenterId: box.querySelector("#nfc-cc").value, payMethod: box.querySelector("#nfc-pay").value,
        bills: billsOn.checked
      };
      var err = validate(rows, inst, head);
      if (err) { Toast.show(err, "danger", 6000); return; }
      if (head.bills) {
        var usedB = inst.map(function (p) { return p.manual ? -1 : p.boleto; });
        var left = boletos.filter(function (b, k) { return usedB.indexOf(k) < 0; });
        if (left.length && !btn.getAttribute("data-left-ok")) {
          btn.setAttribute("data-left-ok", "1");
          Toast.show(left.length + " boleto(s) lido(s) não foram ligados a nenhuma parcela: " + left.map(function (b) { return b.label; }).join(", ") + ". Escolha a parcela em \"Boleto\" ou clique em Confirmar de novo para seguir sem eles.", "warning", 9000);
          return;
        }
      }
      btn.disabled = true;
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Gravando…';
      var labelNum = P.fmtNumero(head.number) || "s/n";
      // anexo de cada parcela: o boleto dela (lido junto ou anexado à mão) — nunca a nota
      var attP = Promise.all((head.bills ? inst : []).map(function (p, i) {
        if (p.manual) return Promise.resolve(p.manual);
        var b = p.boleto >= 0 ? boletos[p.boleto] : null;
        return b ? boletoAttachment(b, "Boleto " + (i + 1) + "-" + inst.length + " NF " + labelNum).catch(function () { return null; }) : Promise.resolve(null);
      }));
      attP.catch(function () { return []; }).then(function (atts) {
        try {
          var summary = save({ d: d, rows: rows, inst: inst, head: head, attachments: atts, boletos: boletos, cnpj: cnpj, prodOf: prodOf, stockQty: stockQty, costPerStockUnit: costPerStockUnit, movementUnitCost: movementUnitCost, factorOf: factorOf });
          Modal.close();
          Toast.show("Nota " + labelNum + " importada: " + summary.items + " item(ns) no estoque" + (summary.bills ? " e " + summary.bills + " boleto(s) em Contas a Pagar" : "") + ".", "success", 6000);
          try { global.dispatchEvent(new CustomEvent("salao:nfe-imported", { detail: summary })); } catch (e) {}
        } catch (e) {
          btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-check"></i> Confirmar inclusão';
          if (e && e.investorReadOnly) return;
          Toast.show(e && e.message ? e.message : "Não foi possível gravar.", "danger", 6000);
        }
      });
    });
  }

  function validate(rows, inst, head) {
    var inc = rows.filter(function (r) { return r.include && r.productId !== "__skip"; });
    if (!inc.length && !(head.bills && inst.length)) return "Nada para incluir: marque ao menos um item ou os boletos.";
    for (var i = 0; i < inc.length; i++) {
      var r = inc[i];
      if (r.it.manual && !r.it.desc) return "Item " + (r.i + 1) + ": escreva a descrição do item.";
      if (r.it.manual && !r.it.bonus && !(r.unitPrice > 0)) return "Item " + (r.i + 1) + ": informe o valor unitário (ou marque como brinde).";
      if (r.productId === "__new" && !String(r.np.name || "").trim()) return "Item " + (r.i + 1) + ": informe o nome do produto novo.";
      if (r.productId === "__new" && r.np.packageUnit && !(Number(r.np.packageSize) > 0)) return "Item " + (r.i + 1) + ": informe o tamanho da embalagem.";
      var q = r.stockQtyEdited != null ? r.stockQtyEdited : r.qty;
      if (!(q > 0)) return "Item " + (r.i + 1) + ": quantidade inválida.";
    }
    if (head.bills) {
      if (!inst.length) return "Informe ao menos uma parcela ou desmarque \"Lançar os boletos\".";
      for (var k = 0; k < inst.length; k++) {
        if (!inst[k].dueDate) return "Parcela " + (k + 1) + ": informe o vencimento.";
        if (!(Number(inst[k].amount) > 0)) return "Parcela " + (k + 1) + ": informe o valor.";
      }
      if (!head.categoryId) return "Escolha a categoria dos boletos.";
    }
    return null;
  }

  function currentActor() {
    var u = null;
    try { u = global.CurrentUser && global.CurrentUser.get && global.CurrentUser.get(); } catch (e) { u = null; }
    var nm = u ? ((u.firstName || "") + " " + (u.lastName || "")).trim() : "";
    return { id: (u && u.id) || null, name: nm || null };
  }

  // Grava tudo. Exposto para os testes.
  function save(o) {
    var P = global.NfeCompra;
    var d = o.d, head = o.head, cnpj = o.cnpj || "";
    var nfeKey = d.key || null, nfeNumber = String(head.number || d.number || "");
    var numFmt = P.fmtNumero(nfeNumber) || "s/n";
    var supShort = head.supplier || "Fornecedor";
    var who = currentActor();
    var stamp = { nfeKey: nfeKey, nfeNumber: nfeNumber, nfeCnpj: cnpj || null, createdById: who.id, createdByName: who.name };
    var inc = o.rows.filter(function (r) { return r.include && r.productId !== "__skip"; });
    var newByName = {}, perProduct = {}, movements = 0, created = [];
    var link = function (r, factor) { return { cnpj: cnpj || null, code: r.it.code || "", ean: r.it.ean || "", desc: P.normDesc(r.it.desc), factor: factor !== 1 ? factor : undefined, at: head.entryDate }; };

    // 1) produtos novos (o mesmo nome em 2 itens — ex.: comprado + brinde — vira UM produto)
    inc.forEach(function (r) {
      if (r.productId !== "__new") return;
      var nk = P.normDesc(r.np.name);
      var g = newByName[nk] || (newByName[nk] = { np: r.np, qty: 0, cost: 0, links: [] });
      g.qty = r3(g.qty + o.stockQty(r));
      var c = o.costPerStockUnit(r);
      if (!g.cost || (!r.it.bonus && g.fromBonus)) { g.cost = c; g.fromBonus = r.it.bonus; }
      g.links.push(link(r, o.factorOf(r)));
    });
    DB.batch(function () {
      Object.keys(newByName).forEach(function (nk) {
        var g = newByName[nk];
        g.product = DB.insert("products", {
          name: g.np.name.trim(), sku: "SKU-" + Math.random().toString(36).slice(2, 7).toUpperCase(), type: g.np.type || "uso_interno",
          unit: g.np.unit || "un", supplier: g.np.supplier || "", currentStock: g.qty, minStock: Number(g.np.minStock) || 0,
          costPrice: g.cost || 0, salePrice: null,
          packageUnit: g.np.packageUnit || null, packageSize: g.np.packageUnit ? Number(g.np.packageSize) || null : null,
          nfeLinks: g.links, createdById: who.id, createdByName: who.name
        });
        created.push(g.product.name);
      });
      // 2) movimentações de entrada (uma por item da nota)
      inc.forEach(function (r) {
        var qty = o.stockQty(r);
        var cost = o.costPerStockUnit(r);
        var pid = r.productId;
        if (pid === "__new") pid = newByName[P.normDesc(r.np.name)].product.id;
        else {
          var acc = perProduct[pid] || (perProduct[pid] = { delta: 0, cost: null, links: [] });
          acc.delta = r3(acc.delta + qty);
          if (r.updateCost && cost > 0 && (acc.cost == null || !r.it.bonus)) acc.cost = cost;
          acc.links.push(link(r, o.factorOf(r)));
        }
        var prod = DB.get("products", pid);
        var mv = {
          productId: pid, type: "entrada", reason: r.it.bonus ? "bonificacao" : "compra", quantity: qty, date: head.entryDate,
          notes: "NF " + numFmt + " — " + supShort + (r.it.bonus ? " (brinde/bonificação)" : "") + (r.it.code ? " · cód. " + r.it.code : ""),
          unitCost: o.movementUnitCost ? o.movementUnitCost(r) : (r.it.bonus ? 0 : cost), nfeItem: r.it.desc, nfeCfop: r.it.cfop, supplier: supShort
        };
        if (prod && Number(prod.packageSize) > 0 && (prod.packageUnit === "g" || prod.packageUnit === "ml")) { mv.displayQuantity = r3(qty * prod.packageSize); mv.displayUnit = prod.packageUnit; }
        DB.insert("stockMovements", Object.assign(mv, stamp));
        movements++;
      });
    });

    // estoque/custo/vínculo dos produtos que já existiam: soma em cima do valor mais recente do servidor
    Object.keys(perProduct).forEach(function (pid) {
      var acc = perProduct[pid];
      DB.mergeRecordUpdate("products", pid, function (rec) {
        var patch = { currentStock: r3((Number(rec.currentStock) || 0) + acc.delta) };
        if (acc.cost != null) patch.costPrice = acc.cost;
        var links = (rec.nfeLinks || []).slice();
        acc.links.forEach(function (L) {
          var exists = links.some(function (x) { return x.cnpj === L.cnpj && ((L.code && x.code === L.code) || (!L.code && x.desc === L.desc)); });
          if (!exists) links.push(L);
        });
        if (links.length > 20) links = links.slice(links.length - 20);
        patch.nfeLinks = links;
        return patch;
      });
    });

    var bills = [];
    if (head.bills && o.inst.length) {
      DB.batch(function () {
        o.inst.forEach(function (p, i) {
          bills.push(DB.insert("transactions", Object.assign({
            type: "despesa",
            description: "NF " + numFmt + " " + supShort + (o.inst.length > 1 ? " — parcela " + (i + 1) + "/" + o.inst.length : ""),
            amount: r2(p.amount), date: p.dueDate, categoryId: head.categoryId || null, costCenterId: head.costCenterId || null,
            paymentMethod: head.payMethod || "Boleto", status: "pendente", clientId: null, employeeId: null, reconciled: false,
            attachment: (o.attachments && o.attachments[i]) || null, supplier: supShort, nfeIssueDate: head.issueDate || null,
            boletoLine: (!p.manual && p.boleto >= 0 && o.boletos && o.boletos[p.boleto] && o.boletos[p.boleto].info.line) || null,
            installmentNumber: i + 1, installmentCount: o.inst.length
          }, stamp)));
        });
      });
    }
    var billsTotal = r2(bills.reduce(function (s, t) { return s + t.amount; }, 0));
    var withAtt = bills.filter(function (t) { return t.attachment; }).length;
    DB.log("Estoque", "Importou a NF " + numFmt + " de " + supShort + ": " + movements + " item(ns) com entrada no estoque" +
      (created.length ? " (" + created.length + " produto(s) novo(s): " + created.join(", ") + ")" : "") +
      (bills.length ? "; " + bills.length + " parcela(s) em Contas a Pagar, total " + Utils.fmtMoney(billsTotal) + " (" + (withAtt ? withAtt + " com boleto anexado" : "sem boleto anexado") + ")" : "") + ".");
    return { items: movements, newProducts: created.length, bills: bills.length, billsTotal: billsTotal, billsWithBoleto: withAtt };
  }

  function wire() {
    ["btn-import-nfe", "btn-cp-import-nfe"].forEach(function (id) {
      var b = document.getElementById(id);
      if (b) b.addEventListener("click", open);
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire); else wire();

  global.NfeCompraUI = { open: open, openReview: openReview, processFiles: processFiles, save: save, findDuplicate: findDuplicate, LIBS: LIBS };
})(window);
