/* ============================================================
   Lançamentos → "Despesa por foto" (05/12/2026)
   Fluxo: foto/arquivo da nota do mercado → lê o QR (chave da NFC-e) e o
   texto da nota no próprio aparelho (grátis) → pop-up de conferência com
   cada item editável → ao salvar, UM lançamento de despesa POR ITEM, cada
   um na sua categoria, com a foto anexada.
   Para itens 100% exatos: "Abrir na Sefaz" (pelo QR), copiar a página e
   colar aqui — a Sefaz-SP bloqueia a busca automática pelo servidor.
   Regras de leitura: ver nf-leitor.js (NfParser).
   ============================================================ */
(function (global) {
  "use strict";

  var LIBS = {
    jsqr: "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js",
    tesseract: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js",
    pdfjs: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js",
    pdfWorker: "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js",
    langPath: "https://cdn.jsdelivr.net/npm/@tesseract.js-data/por/4.0.0_best_int"
  };
  var PAY_OPTIONS = ["Cartão de Débito", "Cartão de Crédito", "Pix", "Dinheiro", "Transferência", "Boleto"];
  var DEFAULT_CATEGORY = "Produtos e Insumos";
  var r2 = function (n) { return Math.round((Number(n) || 0) * 100) / 100; };
  var esc = function (s) { return Utils.escapeHtml(s == null ? "" : String(s)); };

  // ---------------- carregamento das bibliotecas (só quando usar) ----------------
  var _loaded = {};
  function loadScript(url) {
    if (_loaded[url]) return _loaded[url];
    _loaded[url] = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = url; s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { delete _loaded[url]; reject(new Error("Não foi possível carregar o leitor (" + url.split("/npm/")[1] + "). Confira a internet.")); };
      document.head.appendChild(s);
    });
    return _loaded[url];
  }

  // ---------------- imagem ----------------
  function fileToCanvas(file, onStatus) {
    var isPdf = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name || "");
    if (isPdf) {
      onStatus("Abrindo o PDF…");
      return loadScript(LIBS.pdfjs).then(function () {
        var lib = global.pdfjsLib;
        lib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
        return file.arrayBuffer().then(function (buf) { return lib.getDocument({ data: buf }).promise; });
      }).then(function (pdf) { return pdf.getPage(1); }).then(function (page) {
        var vp1 = page.getViewport({ scale: 1 });
        var scale = Math.min(3, 1600 / vp1.width);
        var vp = page.getViewport({ scale: scale });
        var c = document.createElement("canvas");
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        var ctx = c.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        return page.render({ canvasContext: ctx, viewport: vp }).promise.then(function () { return c; });
      });
    }
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        // cupom é estreito e comprido: limita a largura (rápido no celular)
        var scale = Math.min(1, 1600 / img.naturalWidth, 4200 / img.naturalHeight);
        var c = document.createElement("canvas");
        c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
        var ctx = c.getContext("2d");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("Não consegui abrir essa imagem. Tente outra foto (JPG ou PNG).")); };
      img.src = url;
    });
  }
  function scaled(canvas, f) {
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(canvas.width * f)); c.height = Math.max(1, Math.round(canvas.height * f));
    c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
    return c;
  }
  // Foto anexada ao lançamento: JPEG leve (o anexo fica no banco).
  function attachmentFromCanvas(canvas, name) {
    var c = canvas.width > 1100 ? scaled(canvas, 1100 / canvas.width) : canvas;
    var q = 0.72, dataUrl = c.toDataURL("image/jpeg", q);
    while (dataUrl.length > 450000 && q > 0.4) { q -= 0.1; dataUrl = c.toDataURL("image/jpeg", q); }
    return { name: (name || "nota").replace(/\.[a-z0-9]+$/i, "") + ".jpg", type: "image/jpeg", size: Math.round(dataUrl.length * 0.75), dataUrl: dataUrl };
  }

  // ---------------- QR ----------------
  function readQr(canvas) {
    var tries = [0.5, 0.35, 0.75, 1];
    function viaBarcodeDetector() {
      if (!global.BarcodeDetector) return Promise.resolve(null);
      try {
        var det = new global.BarcodeDetector({ formats: ["qr_code"] });
        return det.detect(canvas).then(function (r) { return r && r[0] ? r[0].rawValue : null; }).catch(function () { return null; });
      } catch (e) { return Promise.resolve(null); }
    }
    return viaBarcodeDetector().then(function (v) {
      if (v) return v;
      return loadScript(LIBS.jsqr).then(function () {
        var jsQR = global.jsQR;
        for (var i = 0; i < tries.length; i++) {
          var c = tries[i] === 1 ? canvas : scaled(canvas, tries[i]);
          if (c.width * c.height > 6e6) continue;
          var d = c.getContext("2d").getImageData(0, 0, c.width, c.height);
          var r = jsQR(d.data, d.width, d.height, { inversionAttempts: "dontInvert" });
          if (r && r.data) return r.data;
        }
        return null;
      }).catch(function () { return null; });
    });
  }

  // ---------------- texto (OCR) ----------------
  var _worker = null;
  function getWorker(onStatus) {
    if (_worker) return _worker;
    _worker = loadScript(LIBS.tesseract).then(function () {
      return global.Tesseract.createWorker("por", 1, {
        langPath: LIBS.langPath,
        logger: function (m) {
          if (!m || !m.status) return;
          if (/recognizing/.test(m.status)) onStatus("Lendo os itens da nota… " + Math.round((m.progress || 0) * 100) + "%");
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
    var c = scaled(canvas, 1);
    var ctx = c.getContext("2d"), d = ctx.getImageData(0, 0, c.width, c.height), p = d.data;
    for (var i = 0; i < p.length; i += 4) { var g = (p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114) | 0; p[i] = p[i + 1] = p[i + 2] = g; }
    ctx.putImageData(d, 0, 0);
    return c;
  }
  function readText(canvas, onStatus) {
    return getWorker(onStatus).then(function (w) { return w.recognize(grayscale(canvas)); }).then(function (r) { return r.data.text || ""; });
  }

  // ---------------- histórico (aprende a categoria de cada produto) ----------------
  function history() {
    return DB.all("transactions").filter(function (t) { return t.type === "despesa" && t.nfItem; });
  }
  function storeNameFor(cnpj) {
    if (!cnpj) return "";
    var t = DB.all("transactions").filter(function (x) { return x.nfCnpj === cnpj && x.nfStore; })
      .sort(function (a, b) { return String(b.createdAt || "").localeCompare(String(a.createdAt || "")); })[0];
    return t ? t.nfStore : "";
  }
  function alreadyLaunched(key) {
    if (!key) return null;
    return DB.all("transactions").find(function (t) { return t.nfKey === key; }) || null;
  }

  // ---------------- passo 1: escolher a foto ----------------
  function open() {
    var body =
      '<p class="small text-muted" style="margin-bottom:14px;">Fotografe a nota inteira, reta e com boa luz (o QR Code precisa aparecer). Depois você confere cada item antes de lançar.</p>' +
      '<div class="flex" style="gap:10px;flex-wrap:wrap;">' +
        '<label class="btn btn-primary" style="cursor:pointer;flex:1;justify-content:center;min-width:150px;" data-offline-ok><i class="fa-solid fa-camera"></i> Tirar foto' +
          '<input type="file" id="nf-cam" accept="image/*" capture="environment" style="display:none;"></label>' +
        '<label class="btn btn-outline" style="cursor:pointer;flex:1;justify-content:center;min-width:150px;"><i class="fa-solid fa-image"></i> Escolher imagem ou PDF' +
          '<input type="file" id="nf-file" accept="image/*,application/pdf" style="display:none;"></label>' +
      '</div>' +
      '<div id="nf-status" class="small" style="margin-top:14px;min-height:20px;"></div>' +
      '<div style="margin-top:12px;"><a href="#" id="nf-paste-only" class="small"><i class="fa-solid fa-paste"></i> Não tenho a foto: colar o texto da página da Sefaz</a></div>';
    var box = Modal.open({ title: "Despesa por foto (nota do mercado)", bodyHtml: body, footHtml: '<button class="btn btn-secondary" data-close-modal>Cancelar</button>' });
    var status = box.querySelector("#nf-status");
    function setStatus(msg, kind) { status.innerHTML = msg ? '<i class="fa-solid ' + (kind === "err" ? "fa-triangle-exclamation text-danger" : "fa-spinner fa-spin") + '"></i> ' + esc(msg) : ""; }
    var busy = false;
    function onFile(ev) {
      var file = ev.target.files && ev.target.files[0];
      ev.target.value = "";
      if (!file || busy) return;
      busy = true;
      box.querySelectorAll("label.btn").forEach(function (l) { l.style.pointerEvents = "none"; l.style.opacity = ".5"; });
      process(file, setStatus).then(function (res) {
        busy = false;
        openReview(res);
      }).catch(function (e) {
        busy = false;
        box.querySelectorAll("label.btn").forEach(function (l) { l.style.pointerEvents = ""; l.style.opacity = ""; });
        setStatus(e && e.message ? e.message : "Não consegui ler essa nota.", "err");
      });
    }
    box.querySelector("#nf-cam").addEventListener("change", onFile);
    box.querySelector("#nf-file").addEventListener("change", onFile);
    box.querySelector("#nf-paste-only").addEventListener("click", function (e) {
      e.preventDefault();
      openReview({ parsed: { store: "", items: [], warnings: [] }, qr: null, attachment: null, startWithPaste: true });
    });
  }

  function process(file, setStatus) {
    setStatus("Abrindo a imagem…");
    var result = { qr: null, parsed: null, attachment: null, fileName: file.name };
    return fileToCanvas(file, setStatus).then(function (canvas) {
      result.attachment = attachmentFromCanvas(canvas, file.name);
      setStatus("Procurando o QR Code…");
      return readQr(canvas).then(function (qrText) {
        result.qr = global.NfParser.parseQr(qrText);
        setStatus("Preparando o leitor (só demora na primeira vez)…");
        return readText(canvas, setStatus);
      });
    }).then(function (text) {
      result.ocrText = text;
      result.parsed = global.NfParser.parseText(text);
      return result;
    });
  }

  // ---------------- passo 2: conferência ----------------
  function openReview(res) {
    var P = global.NfParser;
    var categories = DB.all("categories").filter(function (c) { return c.type === "despesa"; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    var parsed = res.parsed || { items: [], warnings: [] };
    var qr = res.qr;
    var key = (qr && qr.key) || parsed.accessKey || null;
    var info = key ? P.keyInfo(key) : null;
    var cnpj = parsed.cnpj || (info && info.cnpj) || null;
    var hist = history();
    var ocrDiscountSeqs = (parsed.discountSeqs || []).slice();

    var head = {
      store: storeNameFor(cnpj) || parsed.store || "",
      cnpj: cnpj,
      date: parsed.date || Utils.todayISO(),
      payment: parsed.payment || "Cartão de Débito",
      status: "pago",
      total: parsed.total != null ? parsed.total : null
    };
    var items = [];
    function setItems(list) {
      items = list.map(function (it) {
        var sug = P.suggestCategory(it, categories, hist, DEFAULT_CATEGORY);
        return {
          include: true, seq: it.seq, code: it.code || "", origDesc: it.desc || "", desc: it.desc || "", qty: it.qty || 1, unit: it.unit || "UN",
          unitPrice: it.unitPrice, discount: r2(it.discount || 0), categoryId: sug.categoryId || "", catSource: sug.source,
          check: !it.ok || it.unitPrice == null || it.discountUnknown
        };
      });
    }
    setItems(parsed.items || []);
    var dup = alreadyLaunched(key);

    var catOptions = function (sel) {
      return '<option value="">Escolha…</option>' + categories.map(function (c) { return '<option value="' + c.id + '"' + (c.id === sel ? " selected" : "") + '>' + esc(c.name) + '</option>'; }).join("");
    };
    var money = function (v) { return v == null || v === "" ? "" : String(r2(v).toFixed(2)).replace(".", ","); };
    function itemTotal(it) { return it.unitPrice == null ? 0 : r2(r2(it.qty * it.unitPrice) - (it.discount || 0)); }

    var body =
      (dup ? '<div class="nf-alert nf-alert-danger"><i class="fa-solid fa-triangle-exclamation"></i> Esta nota já foi lançada em ' + Utils.fmtDate(dup.date) + (dup.createdByName ? ' por ' + esc(dup.createdByName) : '') + '. Confira para não lançar em dobro.</div>' : '') +
      '<div class="nf-review">' +
        (res.attachment ? '<div class="nf-photo"><a href="#" id="nf-photo-open" title="Ver a foto inteira"><img src="' + res.attachment.dataUrl + '" alt="Foto da nota"></a><div class="small text-muted" style="margin-top:4px;">Toque para ampliar</div></div>' : '') +
        '<div class="nf-head">' +
          '<div class="form-grid">' +
            '<div class="form-field"><label>Estabelecimento</label><input type="text" id="nf-store" value="' + esc(head.store) + '" placeholder="Ex.: Mercado Krill"></div>' +
            '<div class="form-field"><label>Data da compra</label><input type="date" id="nf-date" value="' + esc(head.date) + '"></div>' +
            '<div class="form-field"><label>Forma de pagamento</label><select id="nf-pay">' + Utils.withCurrentOption(PAY_OPTIONS, head.payment).map(function (p) { return '<option' + (p === head.payment ? " selected" : "") + '>' + esc(p) + '</option>'; }).join("") + '</select></div>' +
            '<div class="form-field"><label>Situação</label><select id="nf-status-sel"><option value="pago" selected>Pago</option><option value="pendente">Pendente (a pagar)</option></select></div>' +
          '</div>' +
          '<div class="small text-muted" style="margin-top:6px;">' +
            (cnpj ? 'CNPJ ' + esc(P.fmtCnpj(cnpj)) : 'CNPJ não lido') +
            (info ? ' · Nota nº ' + esc(info.numero) + ' série ' + esc(info.serie) : '') +
            (qr ? ' · <i class="fa-solid fa-qrcode"></i> QR Code lido' : (parsed.nonFiscal ? ' · comprovante sem valor fiscal (sem QR Code)' : (res.attachment ? ' · <span class="text-danger">QR Code não lido</span>' : ''))) +
          '</div>' +
          '<div class="nf-sefaz"' + (parsed.nonFiscal && !qr ? ' style="display:none;"' : '') + '>' +
            (qr && qr.url ? '<a class="btn btn-sm btn-outline" href="' + esc(qr.url) + '" target="_blank" rel="noopener"><i class="fa-solid fa-up-right-from-square"></i> Abrir na Sefaz</a> ' : '') +
            '<button type="button" class="btn btn-sm btn-ghost" id="nf-paste-toggle"><i class="fa-solid fa-paste"></i> Colar itens da Sefaz (100% exatos)</button>' +
            '<div id="nf-paste-box" style="display:none;margin-top:8px;">' +
              '<div class="small text-muted" style="margin-bottom:6px;">' + (qr && qr.url ? 'Na página da Sefaz que abriu, selecione tudo, copie e cole aqui.' : 'Abra a nota no site da Sefaz (pelo QR Code com a câmera do celular), selecione tudo, copie e cole aqui.') + '</div>' +
              '<textarea id="nf-paste" rows="4" style="width:100%;" placeholder="Cole aqui o texto da página da Sefaz"></textarea>' +
              '<button type="button" class="btn btn-sm btn-primary" id="nf-paste-apply" style="margin-top:6px;" data-offline-ok><i class="fa-solid fa-check"></i> Usar os itens da Sefaz</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div id="nf-warn"></div>' +
      '<div class="nf-items-head"><strong>Itens da nota</strong> <span class="small text-muted">— cada item vira um lançamento na sua categoria. Itens com <span class="nf-check-badge">conferir</span> tiveram leitura duvidosa.</span></div>' +
      '<div id="nf-items"></div>' +
      '<button type="button" class="btn btn-sm btn-ghost" id="nf-add" style="margin-top:6px;" data-offline-ok><i class="fa-solid fa-plus"></i> Adicionar item</button>' +
      '<div class="nf-summary" id="nf-summary"></div>';

    var foot = '<button class="btn btn-secondary" data-close-modal>Cancelar</button><button class="btn btn-primary" id="nf-save"><i class="fa-solid fa-check"></i> Lançar despesas</button>';
    var box = Modal.open({ title: "Conferir nota do mercado", wide: true, bodyHtml: body, footHtml: foot });
    var listEl = box.querySelector("#nf-items");

    function rowHtml(it, i) {
      return '<div class="nf-item' + (it.include ? "" : " nf-item-off") + (it.check ? " nf-item-check" : "") + '" data-i="' + i + '">' +
        '<div class="nf-item-top">' +
          '<label class="nf-inc" title="Lançar este item"><input type="checkbox" data-f="include"' + (it.include ? " checked" : "") + '></label>' +
          '<span class="nf-seq">' + (it.seq || i + 1) + '</span>' +
          '<input type="text" class="nf-desc" data-f="desc" value="' + esc(it.desc) + '" placeholder="Descrição do item">' +
          (it.check ? '<span class="nf-check-badge" title="Leitura duvidosa: confira na foto">conferir</span>' : '') +
          '<button type="button" class="btn btn-icon btn-ghost" data-remove="' + i + '" title="Tirar item" data-offline-ok><i class="fa-solid fa-xmark"></i></button>' +
        '</div>' +
        '<div class="nf-item-grid">' +
          '<div class="form-field"><label>Qtd.</label><input type="text" inputmode="decimal" data-f="qty" value="' + esc(String(it.qty).replace(".", ",")) + '"></div>' +
          '<div class="form-field"><label>Vl. unit.</label><input type="text" inputmode="decimal" data-f="unitPrice" value="' + money(it.unitPrice) + '" placeholder="0,00"></div>' +
          '<div class="form-field"><label>Desconto</label><input type="text" inputmode="decimal" data-f="discount" value="' + (it.discount ? money(it.discount) : "") + '" placeholder="0,00"></div>' +
          '<div class="form-field"><label>Total</label><div class="nf-total" data-total>' + Utils.fmtMoney(itemTotal(it)) + '</div></div>' +
          '<div class="form-field nf-cat"><label>Categoria' + (it.catSource === "historico" ? ' <span class="small text-muted" title="Mesma categoria usada antes para este produto">(já usada antes)</span>' : '') + '</label><select data-f="categoryId">' + catOptions(it.categoryId) + '</select></div>' +
        '</div>' +
      '</div>';
    }
    function renderItems() {
      listEl.innerHTML = items.length ? items.map(rowHtml).join("") : '<div class="small text-muted" style="padding:10px 0;">Nenhum item lido. Cole os itens da Sefaz ou adicione manualmente.</div>';
      renderSummary();
    }
    function sumItems() { return r2(items.filter(function (it) { return it.include; }).reduce(function (s, it) { return s + itemTotal(it); }, 0)); }
    function renderSummary() {
      var sum = sumItems(), n = items.filter(function (it) { return it.include; }).length;
      var total = head.total;
      var diff = total != null ? r2(total - sum) : null;
      var el = box.querySelector("#nf-summary");
      el.innerHTML =
        '<div class="nf-sum-row"><span>Soma dos itens (' + n + ')</span><strong>' + Utils.fmtMoney(sum) + '</strong></div>' +
        '<div class="nf-sum-row"><span>Total da nota</span><span><input type="text" inputmode="decimal" id="nf-total" value="' + money(total) + '" placeholder="0,00" style="width:110px;text-align:right;"></span></div>' +
        (diff != null && Math.abs(diff) > 0.009 ? '<div class="nf-sum-row text-danger"><span><i class="fa-solid fa-triangle-exclamation"></i> Diferença: falta conferir</span><strong>' + (diff > 0 ? "+" : "−") + Utils.fmtMoney(Math.abs(diff)) + '</strong></div>'
          : (diff != null ? '<div class="nf-sum-row text-success"><span><i class="fa-solid fa-circle-check"></i> Soma confere com o total da nota</span></div>' : ''));
      var w = [];
      if (parsed.warnings && parsed.warnings.length) w = w.concat(parsed.warnings);
      var unk = items.filter(function (it) { return it.check; }).length;
      if (unk) w.push(unk + " item(ns) com leitura duvidosa: confira quantidade e valores na foto" + (qr && qr.url ? " ou cole os itens da Sefaz" : "") + ".");
      if (ocrDiscountSeqs.length && diff != null && Math.abs(diff) > 0.009) w.push("A nota tem desconto no(s) item(ns) " + ocrDiscountSeqs.join(", ") + ". Preencha o campo Desconto deles.");
      box.querySelector("#nf-warn").innerHTML = w.length ? '<div class="nf-alert">' + w.map(esc).join("<br>") + '</div>' : "";
      var save = box.querySelector("#nf-save");
      save.innerHTML = '<i class="fa-solid fa-check"></i> Lançar ' + n + ' despesa' + (n === 1 ? "" : "s") + ' (' + Utils.fmtMoney(sum) + ')';
      box.querySelector("#nf-total").addEventListener("change", function (e) { head.total = P.num(e.target.value); renderSummary(); });
    }
    renderItems();

    listEl.addEventListener("input", function (e) {
      var row = e.target.closest(".nf-item"); if (!row) return;
      var it = items[Number(row.getAttribute("data-i"))], f = e.target.getAttribute("data-f");
      if (!it || !f) return;
      if (f === "desc") it.desc = e.target.value;
      else if (f === "qty") it.qty = P.num(e.target.value) || 0;
      else if (f === "unitPrice") it.unitPrice = P.num(e.target.value);
      else if (f === "discount") it.discount = P.num(e.target.value) || 0;
      if (f !== "desc") { row.querySelector("[data-total]").textContent = Utils.fmtMoney(itemTotal(it)); renderSummary(); }
    });
    listEl.addEventListener("change", function (e) {
      var row = e.target.closest(".nf-item"); if (!row) return;
      var it = items[Number(row.getAttribute("data-i"))], f = e.target.getAttribute("data-f");
      if (f === "include") { it.include = e.target.checked; row.classList.toggle("nf-item-off", !it.include); renderSummary(); }
      if (f === "categoryId") it.categoryId = e.target.value;
    });
    listEl.addEventListener("click", function (e) {
      var b = e.target.closest("[data-remove]"); if (!b) return;
      items.splice(Number(b.getAttribute("data-remove")), 1); renderItems();
    });
    box.querySelector("#nf-add").addEventListener("click", function () {
      var sug = P.suggestCategory({ desc: "" }, categories, [], DEFAULT_CATEGORY);
      items.push({ include: true, seq: items.length ? Math.max.apply(null, items.map(function (x) { return x.seq || 0; })) + 1 : 1, code: "", origDesc: "", desc: "", qty: 1, unit: "UN", unitPrice: null, discount: 0, categoryId: sug.categoryId || "", catSource: "padrao", check: false });
      renderItems();
      var last = listEl.querySelector(".nf-item:last-child .nf-desc"); if (last) last.focus();
    });
    var photoLink = box.querySelector("#nf-photo-open");
    if (photoLink) photoLink.addEventListener("click", function (e) {
      e.preventDefault();
      var u = Utils.dataUrlToBlobUrl(res.attachment.dataUrl); if (u) global.open(u, "_blank");
    });
    box.querySelector("#nf-paste-toggle").addEventListener("click", function () {
      var pb = box.querySelector("#nf-paste-box"); pb.style.display = pb.style.display === "none" ? "" : "none";
      if (pb.style.display === "") box.querySelector("#nf-paste").focus();
    });
    if (res.startWithPaste) { box.querySelector("#nf-paste-box").style.display = ""; }
    box.querySelector("#nf-paste-apply").addEventListener("click", function () {
      var txt = box.querySelector("#nf-paste").value;
      var s = P.parseSefazText(txt);
      if (!s.items.length) { Toast.show("Não encontrei itens nesse texto. Copie a página inteira da Sefaz (selecionar tudo → copiar).", "danger", 6000); return; }
      // desconto geral da nota: vai para os itens que a foto mostrou com desconto (ou para todos)
      if (s.discount) P.distributeDiscount(s.items, s.discount, ocrDiscountSeqs);
      s.items.forEach(function (it) { it.ok = true; });
      setItems(s.items);
      if (s.total != null) head.total = s.total;
      if (s.store && !box.querySelector("#nf-store").value.trim()) box.querySelector("#nf-store").value = s.store;
      if (s.date) box.querySelector("#nf-date").value = s.date;
      if (s.payment) { var sel = box.querySelector("#nf-pay"); if (![].some.call(sel.options, function (o) { return o.value === s.payment; })) sel.insertAdjacentHTML("beforeend", "<option>" + esc(s.payment) + "</option>"); sel.value = s.payment; }
      if (s.cnpj) cnpj = s.cnpj;
      if (!key && s.accessKey) { key = s.accessKey; info = P.keyInfo(key); dup = alreadyLaunched(key); if (dup) Toast.show("Atenção: esta nota já foi lançada em " + Utils.fmtDate(dup.date) + ".", "danger", 7000); }
      parsed.warnings = s.warnings || [];
      box.querySelector("#nf-paste-box").style.display = "none";
      renderItems();
      Toast.show(s.items.length + " itens da Sefaz carregados" + (s.discount ? " (desconto de " + Utils.fmtMoney(s.discount) + " distribuído)" : "") + ".", "success", 5000);
    });

    box.querySelector("#nf-save").addEventListener("click", function () {
      var store = box.querySelector("#nf-store").value.trim();
      var date = box.querySelector("#nf-date").value;
      var pay = box.querySelector("#nf-pay").value;
      var status = box.querySelector("#nf-status-sel").value;
      var chosen = items.filter(function (it) { return it.include; });
      if (!chosen.length) { Toast.show("Nenhum item marcado para lançar.", "danger"); return; }
      if (!date) { Toast.show("Informe a data da compra.", "danger"); return; }
      var bad = chosen.filter(function (it) { return !String(it.desc || "").trim() || !(itemTotal(it) > 0) || !it.categoryId; });
      if (bad.length) {
        Toast.show("Confira o(s) item(ns) " + bad.map(function (it) { return it.seq; }).join(", ") + ": precisa de descrição, valor e categoria.", "danger", 6000);
        bad.forEach(function (it) { var el = listEl.querySelector('.nf-item[data-i="' + items.indexOf(it) + '"]'); if (el) el.classList.add("nf-item-error"); });
        return;
      }
      var sum = sumItems(), diff = head.total != null ? r2(head.total - sum) : null;
      var problems = [];
      if (dup) problems.push("Esta nota já foi lançada em " + Utils.fmtDate(dup.date) + ".");
      if (diff != null && Math.abs(diff) > 0.009) problems.push("A soma dos itens (" + Utils.fmtMoney(sum) + ") não bate com o total da nota (" + Utils.fmtMoney(head.total) + ").");
      function doSave() { save({ store: store, date: date, pay: pay, status: status, cnpj: cnpj, key: key, info: info, items: chosen, attachment: res.attachment, total: head.total }); }
      if (problems.length) {
        Modal.confirmOver({ title: "Lançar mesmo assim?", message: problems.join(" "), confirmLabel: "Lançar mesmo assim", danger: true, onConfirm: doSave });
      } else doSave();
    });
  }

  // ---------------- gravação: um lançamento por item ----------------
  function save(d) {
    var cats = {};
    DB.all("categories").forEach(function (c) { cats[c.id] = c; });
    var group = DB.uid ? DB.uid("nf") : ("nf" + Date.now());
    var storeShort = (d.store || "Mercado").split(/\s+/).slice(0, 3).join(" ");
    var created = [];
    var u = global.CurrentUser && CurrentUser.get ? CurrentUser.get() : null;
    try {
      DB.batch(function () {
        d.items.forEach(function (it, i) {
          var total = r2(r2(it.qty * it.unitPrice) - (it.discount || 0));
          var rec = {
            type: "despesa", status: d.status, date: d.date,
            description: String(it.desc).trim() + " — " + storeShort,
            amount: total, categoryId: it.categoryId, costCenterId: cats[it.categoryId] ? cats[it.categoryId].costCenterId || null : null,
            paymentMethod: d.pay, reconciled: false,
            nfGroup: group, nfKey: d.key || null, nfStore: d.store || null, nfCnpj: d.cnpj || null,
            nfNumber: d.info ? d.info.numero : null,
            nfItem: { seq: it.seq || i + 1, code: it.code || "", desc: it.origDesc || it.desc, qty: it.qty, unit: it.unit || "UN", unitPrice: it.unitPrice, discount: it.discount || 0 },
            createdByName: u ? (u.firstName + " " + (u.lastName || "")).trim() : null
          };
          // a foto vai só no 1º item; os demais apontam para ele (não pesa o banco)
          if (i === 0 && d.attachment) rec.attachment = d.attachment;
          else if (created[0] && d.attachment) rec.attachmentRef = created[0].id;
          created.push(DB.insert("transactions", rec));
        });
      });
    } catch (e) {
      if (e && e.investorReadOnly) return;
      Toast.show(e && e.message ? e.message : "Não foi possível salvar.", "danger", 6000);
      return;
    }
    var sum = r2(created.reduce(function (s, t) { return s + (t.amount || 0); }, 0));
    DB.log("Financeiro", "Lançou nota de " + (d.store || "mercado") + (d.info ? " nº " + d.info.numero : "") + " por foto: " + created.length + " despesa(s), total " + Utils.fmtMoney(sum));
    Modal.close();
    Toast.show(created.length + " despesa(s) lançada(s) — " + Utils.fmtMoney(sum) + ".", "success", 5000);
    try { global.dispatchEvent(new CustomEvent("salao:nf-saved", { detail: { group: group, count: created.length } })); } catch (e) {}
  }

  function wire() {
    var b = document.getElementById("btn-new-txn-photo");
    if (b) b.addEventListener("click", open);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire); else wire();

  global.NfDespesa = { open: open, openReview: openReview, process: process, save: save, LIBS: LIBS };
})(window);
