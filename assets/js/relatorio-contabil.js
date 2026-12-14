/* ============================================================
   Salão ERP — Relatório mensal para a Contabilidade (14/12/2026)
   ------------------------------------------------------------
   Pedido do DP da contabilidade (Solange): no 1º dia útil de cada mês,
   mandar as informações para a folha de pagamento — por empregado:
   horas extras, adicional noturno, faltas, suspensão, desconto de DSR,
   vales etc. — e controle mensal do banco de horas.

   Botão "Relatório para a Contabilidade" na Folha de Pagamento (só
   administração). Os números vêm do Ponto (PontoCalc.espelho), das
   ocorrências (Falta Injustificada / Suspensão Disciplinar / atestados),
   dos vales lançados (mesma busca da Folha de Pagamento) e da comissão do
   mês (ComissoesCalc). Tudo fica EDITÁVEL antes de gerar; o que for
   ajustado à mão fica salvo em settings.accountingReports[AAAA-MM].
   O PDF sai no papel timbrado da Guitart & Co. (mesmo cabeçalho da Folha
   de Ponto — FolhaPonto.drawLetterhead).
   ============================================================ */
(function (global) {
  "use strict";

  var ADMIN_ROLES = ["Administrador", "Desenvolvedor"];
  var FIELDS = [
    { key: "extraPay", label: "Horas extras 50% a pagar", type: "hm" },
    { key: "night", label: "Adicional noturno (horas 22h–5h)", type: "hm" },
    { key: "absences", label: "Faltas injustificadas (dias)", type: "int" },
    { key: "suspension", label: "Suspensão (dias)", type: "int" },
    { key: "dsr", label: "DSR a descontar (qtde)", type: "int" },
    { key: "hoursDiscount", label: "Horas a descontar em folha", type: "hm" },
    { key: "vales", label: "Vales / adiantamentos pagos (R$)", type: "money" },
    { key: "commission", label: "Comissões + gorjetas do mês (R$)", type: "money" }
  ];

  function U() { return global.Utils; }
  function PC() { return global.PontoCalc; }
  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function esc(s) { return U().escapeHtml(s == null ? "" : String(s)); }
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function br(isoDate) { return isoDate.slice(8, 10) + "/" + isoDate.slice(5, 7); }
  function hm(min) { min = Math.round(Number(min) || 0); return (min < 0 ? "-" : "") + PC().fmtClock(Math.abs(min)); }
  function capFirst(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  function previousMonthKey(todayIso) {
    var d = new Date(todayIso.slice(0, 7) + "-01T00:00:00");
    d.setMonth(d.getMonth() - 1);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  }

  function employees() {
    var FP = global.FolhaPagamentoData;
    if (FP && FP.payrollEmployees) return FP.payrollEmployees();
    return global.DB.all("employees").filter(function (e) { return e.status === "ativo" && Number(e.baseSalary) > 0; });
  }

  // Domingo da semana (dom–sáb) de uma data — referência do DSR perdido.
  function sundayOf(dateIso) {
    var d = new Date(dateIso + "T00:00:00");
    d.setDate(d.getDate() - d.getDay());
    return iso(d);
  }

  // ---------- cálculo automático (puro, testável) ----------
  // Devolve os números de UMA funcionária num mês (end = último dia apurado).
  function computeAuto(emp, monthKey, opts) {
    opts = opts || {};
    var P = PC();
    var range = P.monthRange(monthKey + "-01");
    var today = opts.today || U().todayISO();
    var end = range.end < today ? range.end : today;
    var all = opts.entries || global.DB.all("timeClockEntries");
    var data = P.espelho(emp.id, range.start, end, emp, all, opts.today ? { today: opts.today } : undefined);
    var out = {
      monthKey: monthKey, start: range.start, end: end, fullMonth: end === range.end,
      night: 0, credits: 0, debits: 0, absences: [], suspension: [], justified: [], pending: [],
      hoursDiscount: data.totals.adjustPayMin || 0, extraPay: 0
    };
    data.days.forEach(function (d) {
      if (d.status === "completo") out.night += P.nightMinutes ? P.nightMinutes(d) : 0;
      var b = P.dayBank(d);
      var v = d.status === "completo" ? b.min : (d.adjustMin || 0);
      if (v > 0) out.credits += v; else out.debits += v;
      if (d.occurrence) {
        var t = d.occurrence.type;
        if (t === "falta_injustificada") out.absences.push(d.date);
        else if (t === "suspensao") out.suspension.push(d.date);
        else if (t === "atestado" || t === "falta_justificada") out.justified.push({ date: d.date, label: (P.OCCURRENCE_KINDS[t] || {}).label || t });
      }
      if (d.status === "sem_registro") out.pending.push(d.date);
    });
    ["absences", "suspension", "pending"].forEach(function (k) { out[k].sort(); });
    out.justified.sort(function (a, b) { return a.date.localeCompare(b.date); });
    var weeks = {};
    out.absences.forEach(function (dt) { weeks[sundayOf(dt)] = true; });
    out.dsrWeeks = Object.keys(weeks).sort();
    var dPrev = new Date(range.start + "T00:00:00"); dPrev.setDate(dPrev.getDate() - 1);
    out.bankPrevious = P.espelho(emp.id, "2000-01-01", iso(dPrev), emp, all, { fillDays: false }).totals.saldoMin;
    out.bankMonth = data.totals.saldoMin;
    out.bankFinal = out.bankPrevious + out.bankMonth;
    // vales e comissão (dependem de outras telas; opcionais nos testes)
    out.valeItems = [];
    try {
      var FP = global.FolhaPagamentoData;
      if (FP && FP.valeCandidates) out.valeItems = FP.valeCandidates(emp, monthKey).map(function (v) { return { description: v.description, amount: v.amount, status: v.status }; });
    } catch (e) { out.valeItems = []; }
    out.vales = round2(out.valeItems.reduce(function (s, v) { return s + (Number(v.amount) || 0); }, 0));
    out.commission = 0;
    try {
      if (opts.commissionRows) out.commission = round2((opts.commissionRows[emp.id] || {}).devido || 0);
      else if (global.ComissoesCalc) {
        var row = (global.ComissoesCalc.rowsForRange(range.start, end) || []).find(function (r) { return r.employee && r.employee.id === emp.id; });
        out.commission = round2(row ? row.devido : 0);
      }
    } catch (e2) { out.commission = 0; }
    return out;
  }

  // Valores que vão para o formulário/PDF: o automático, com o que foi salvo à mão por cima.
  function defaultsFrom(auto) {
    return {
      extraPay: 0, night: auto.night, absences: auto.absences.length, suspension: auto.suspension.length,
      dsr: auto.dsrWeeks.length, hoursDiscount: auto.hoursDiscount, vales: auto.vales, commission: auto.commission, notes: ""
    };
  }

  function savedFor(monthKey) {
    var all = (global.DB.getSettings() || {}).accountingReports || {};
    return all[monthKey] || null;
  }

  function saveReport(monthKey, values, meta) {
    global.DB.mergeSettingsField("accountingReports", function (old) {
      var all = Object.assign({}, old || {});
      all[monthKey] = Object.assign({}, all[monthKey] || {}, { values: values }, meta || {});
      return all;
    });
  }

  // ---------- PDF ----------
  function buildPdf(monthKey, rows, meta) {
    var Ctor = global.jspdf && global.jspdf.jsPDF;
    if (!Ctor) return null;
    var doc = new Ctor({ unit: "pt", format: "a4", orientation: "portrait" });
    var FPo = global.FolhaPonto;
    var W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    var mx = 40, right = W - mx;
    var monthLabel = capFirst(PC().monthRange(monthKey + "-01").label);

    function header() { return FPo && FPo.drawLetterhead ? FPo.drawLetterhead(doc) : 50; }
    function ensure(y, need) {
      if (y + need <= H - 56) return y;
      doc.addPage();
      return header() + 4;
    }

    var y = header();
    doc.setFont("helvetica", "bold"); doc.setFontSize(14);
    doc.text("Informações para a Folha de Pagamento", mx, y);
    y += 16;
    doc.setFont("helvetica", "normal"); doc.setFontSize(10);
    doc.text("Competência: " + monthLabel, mx, y);
    doc.text("Emitido em " + U().fmtDate(U().todayISO()) + (meta.by ? " por " + meta.by : ""), right, y, { align: "right" });
    y += 14;
    doc.setFontSize(8.5); doc.setTextColor(90);
    doc.text("Destinatário: Departamento Pessoal da contabilidade. Valores apurados pelo controle de ponto e lançamentos do sistema Guitart & Co.", mx, y, { maxWidth: right - mx });
    doc.setTextColor(0);
    y += 20;

    // Quadro-resumo
    var cols = [
      { t: "Empregado", w: 120 }, { t: "H. extras", w: 48 }, { t: "Ad. not.", w: 44 }, { t: "Faltas", w: 38 },
      { t: "Suspensão", w: 52 }, { t: "DSR", w: 30 }, { t: "Horas desc.", w: 54 }, { t: "Vales R$", w: 60 }, { t: "Comissão R$", w: 70 }
    ];
    var total = cols.reduce(function (s, c) { return s + c.w; }, 0);
    var scale = (right - mx) / total;
    cols.forEach(function (c) { c.w = c.w * scale; });
    function rowCells(cells, bold) {
      var x = mx;
      doc.setFont("helvetica", bold ? "bold" : "normal");
      cells.forEach(function (txt, i) {
        var c = cols[i];
        if (i === 0) doc.text(String(txt), x + 3, y, { maxWidth: c.w - 6 });
        else doc.text(String(txt), x + c.w - 4, y, { align: "right" });
        x += c.w;
      });
    }
    doc.setFillColor(244, 242, 238); doc.rect(mx, y - 11, right - mx, 16, "F");
    doc.setFontSize(8);
    rowCells(cols.map(function (c) { return c.t; }), true);
    y += 14;
    doc.setFontSize(8.5);
    rows.forEach(function (r) {
      y = ensure(y, 16);
      var v = r.values;
      rowCells([r.emp.name, hm(v.extraPay), hm(v.night), String(v.absences), String(v.suspension), String(v.dsr), hm(v.hoursDiscount), U().fmtMoney(v.vales).replace("R$", "").trim(), U().fmtMoney(v.commission).replace("R$", "").trim()], false);
      doc.setDrawColor(220); doc.line(mx, y + 4, right, y + 4); doc.setDrawColor(0);
      y += 16;
    });
    y += 6;

    // Detalhe por empregado
    rows.forEach(function (r) {
      var a = r.auto, v = r.values, e = r.emp;
      y = ensure(y, 120);
      y += 8;
      doc.setFont("helvetica", "bold"); doc.setFontSize(10.5);
      doc.text(e.name + (e.role ? " — " + e.role : ""), mx, y);
      y += 4;
      doc.setDrawColor(190); doc.line(mx, y, right, y); doc.setDrawColor(0);
      y += 12;
      doc.setFont("helvetica", "normal"); doc.setFontSize(8.8);
      var lines = [];
      var sched = PC().scheduleSummaryForRange ? PC().scheduleSummaryForRange(e, a.start, a.end) : PC().scheduleSummary(e);
      lines.push("Jornada: " + sched);
      lines.push("Horas extras 50% a pagar: " + hm(v.extraPay) + "   ·   Horas excedentes lançadas no banco de horas no mês: +" + hm(a.credits).replace("-", ""));
      lines.push("Adicional noturno (22h às 5h): " + hm(v.night));
      lines.push("Faltas injustificadas: " + v.absences + (a.absences.length ? " — " + a.absences.map(br).join(", ") : ""));
      lines.push("Suspensão disciplinar: " + v.suspension + " dia(s)" + (a.suspension.length ? " — " + a.suspension.map(br).join(", ") : ""));
      lines.push("DSR a descontar: " + v.dsr + (a.dsrWeeks.length ? " — semana(s) com falta injustificada: " + a.dsrWeeks.map(function (s) { var d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + 6); return br(s) + " a " + br(iso(d)); }).join("; ") : ""));
      if (a.justified.length) lines.push("Faltas justificadas / atestados (abonados): " + a.justified.map(function (j) { return br(j.date) + " (" + j.label + ")"; }).join(", "));
      lines.push("Horas a descontar em folha: " + hm(v.hoursDiscount));
      lines.push("Vales / adiantamentos pagos no mês: " + U().fmtMoney(v.vales) + (a.valeItems.length ? " — " + a.valeItems.map(function (x) { return x.description + " " + U().fmtMoney(x.amount); }).join("; ") : ""));
      lines.push("Comissões + gorjetas apuradas no mês: " + U().fmtMoney(v.commission));
      lines.push("Banco de horas — saldo anterior: " + hm(a.bankPrevious) + "   ·   saldo do mês: " + hm(a.bankMonth) + "   ·   saldo final: " + hm(a.bankFinal));
      if (v.notes) lines.push("Observações: " + v.notes);
      if (a.pending.length) lines.push("Atenção: dia(s) sem registro de ponto e sem justificativa: " + a.pending.map(br).join(", "));
      lines.forEach(function (ln) {
        var wrapped = doc.splitTextToSize(ln, right - mx);
        y = ensure(y, wrapped.length * 11 + 2);
        doc.text(wrapped, mx, y);
        y += wrapped.length * 11 + 2;
      });
    });

    if (meta.notes) {
      y = ensure(y, 40);
      y += 10;
      doc.setFont("helvetica", "bold"); doc.setFontSize(9.5);
      doc.text("Observações gerais", mx, y); y += 12;
      doc.setFont("helvetica", "normal"); doc.setFontSize(8.8);
      var w2 = doc.splitTextToSize(meta.notes, right - mx);
      doc.text(w2, mx, y); y += w2.length * 11;
    }

    y = ensure(y, 70);
    y += 50;
    doc.setLineWidth(0.6);
    doc.line(mx, y, mx + 220, y);
    doc.setFontSize(8.5);
    doc.text("GUITART & CO LTDA — responsável", mx, y + 11);
    doc.text("Data: ____/____/______", right, y + 11, { align: "right" });

    var pages = doc.getNumberOfPages();
    for (var p = 1; p <= pages; p++) {
      doc.setPage(p);
      if (FPo && FPo.drawLetterheadFooter) FPo.drawLetterheadFooter(doc);
      doc.setFontSize(7.5); doc.setTextColor(110);
      doc.text("Folha de pagamento · " + monthLabel + " · página " + p + " de " + pages, right, H - 24, { align: "right" });
      doc.setTextColor(0);
    }
    return doc;
  }

  // ---------- tela (modal) ----------
  function fieldInput(empId, f, value) {
    var v;
    if (f.type === "hm") v = hm(value);
    else if (f.type === "money") v = (Number(value) || 0).toFixed(2).replace(".", ",");
    else v = String(Number(value) || 0);
    return '<div><label>' + f.label + '</label><input type="text" inputmode="decimal" data-emp="' + empId + '" data-key="' + f.key + '" data-type="' + f.type + '" value="' + esc(v) + '"></div>';
  }

  function readValue(inp) {
    var t = inp.getAttribute("data-type"), raw = String(inp.value || "").trim();
    if (t === "hm") { var m = U().timeToMin(raw.replace("-", "")); return m == null ? 0 : (raw.charAt(0) === "-" ? -m : m); }
    if (t === "money") return round2(parseFloat(raw.replace(/\./g, "").replace(",", ".")) || 0);
    return Math.max(0, parseInt(raw, 10) || 0);
  }

  function open() {
    var u = global.CurrentUser ? global.CurrentUser.get() : null;
    if (!u || ADMIN_ROLES.indexOf(u.role) === -1) { global.Toast.show("Somente a administração gera o relatório da contabilidade", "danger"); return; }
    if (global.FolhaPonto && global.FolhaPonto.loadLetterheadLogo) global.FolhaPonto.loadLetterheadLogo();
    var mk = previousMonthKey(U().todayISO());
    var body = '<div class="filters-bar" style="margin-bottom:10px;"><div class="form-field"><label>Competência (mês)</label><input type="month" id="rc-month" value="' + mk + '"></div>' +
      '<div class="small text-muted" style="align-self:center;">Enviar no 1º dia útil do mês seguinte. Confira e ajuste os números antes de gerar o PDF.</div></div>' +
      '<div id="rc-body"></div>' +
      '<div class="form-field full" style="margin-top:8px;"><label>Observações gerais (vão no PDF)</label><textarea id="rc-notes" rows="2"></textarea></div>';
    var foot = '<button class="btn btn-secondary" data-close-modal>Fechar</button>' +
      '<button class="btn btn-outline" id="rc-reset"><i class="fa-solid fa-rotate"></i> Recalcular do sistema</button>' +
      '<button class="btn btn-outline" id="rc-save"><i class="fa-solid fa-floppy-disk"></i> Salvar</button>' +
      '<button class="btn btn-primary" id="rc-pdf"><i class="fa-solid fa-file-pdf"></i> Gerar PDF</button>';
    var box = global.Modal.open({ title: "Relatório para a Contabilidade", wide: true, bodyHtml: body, footHtml: foot });
    var monthInput = box.querySelector("#rc-month");
    var current = null; // { mk, rows: [{emp, auto}] }

    function render(ignoreSaved) {
      var m = monthInput.value;
      if (!/^\d{4}-\d{2}$/.test(m)) return;
      var saved = ignoreSaved ? null : savedFor(m);
      var entries = global.DB.all("timeClockEntries");
      var rows = employees().map(function (emp) {
        var auto = computeAuto(emp, m, { entries: entries });
        var vals = Object.assign(defaultsFrom(auto), saved && saved.values && saved.values[emp.id] ? saved.values[emp.id] : {});
        return { emp: emp, auto: auto, values: vals };
      });
      current = { mk: m, rows: rows };
      box.querySelector("#rc-notes").value = saved && saved.notes ? saved.notes : "";
      var html = "";
      if (saved && saved.generatedAt) html += '<div class="small text-muted mb-8">Último PDF gerado em ' + esc(U().fmtDate(saved.generatedAt.slice(0, 10))) + (saved.generatedBy ? " por " + esc(saved.generatedBy) : "") + '.</div>';
      if (!rows.length) html += '<div class="small text-muted">Nenhuma funcionária ativa com salário na folha.</div>';
      rows.forEach(function (r) {
        var a = r.auto;
        var warns = [];
        if (!a.fullMonth) warns.push("Mês ainda em andamento: números apurados só até " + U().fmtDate(a.end) + ".");
        if (a.pending.length) warns.push("Dias sem registro e sem justificativa: " + a.pending.map(br).join(", ") + " — justifique no Ponto (falta injustificada, atestado…) antes de enviar.");
        if (global.FolhaPonto && global.FolhaPonto.activeSheet && !global.FolhaPonto.activeSheet(r.emp.id, m)) warns.push("A folha de ponto deste mês ainda não foi fechada e enviada para a funcionária assinar (Gestão de Ponto → Assinaturas).");
        html += '<div class="rc-emp-card"><h4>' + esc(r.emp.name) + (r.emp.role ? ' <span class="small text-muted">— ' + esc(r.emp.role) + '</span>' : '') + '</h4>' +
          warns.map(function (w) { return '<div class="rc-warn">' + esc(w) + '</div>'; }).join("") +
          '<div class="rc-grid">' + FIELDS.map(function (f) { return fieldInput(r.emp.id, f, r.values[f.key]); }).join("") + '</div>' +
          '<div class="rc-auto">No mês: +' + hm(a.credits).replace("-", "") + ' de horas excedentes foram para o banco de horas · banco: anterior ' + hm(a.bankPrevious) + ', mês ' + hm(a.bankMonth) + ', final <b>' + hm(a.bankFinal) + '</b>' +
            (a.absences.length ? ' · faltas: ' + a.absences.map(br).join(", ") : '') +
            (a.suspension.length ? ' · suspensão: ' + a.suspension.map(br).join(", ") : '') +
            (a.justified.length ? ' · abonados: ' + a.justified.map(function (j) { return br(j.date); }).join(", ") : '') + '</div>' +
          '<div class="form-field full" style="margin-top:8px;"><label class="small">Observações desta funcionária (vão no PDF)</label><input type="text" data-emp="' + r.emp.id + '" data-key="notes" data-type="text" value="' + esc(r.values.notes || "") + '"></div>' +
        '</div>';
      });
      box.querySelector("#rc-body").innerHTML = html;
      U().qsa('input[data-type="hm"]', box).forEach(function (inp) { if (U().wireTimeMask) U().wireTimeMask(inp); });
    }

    function collect() {
      var values = {};
      current.rows.forEach(function (r) {
        var v = Object.assign({}, r.values);
        U().qsa('input[data-emp="' + r.emp.id + '"]', box).forEach(function (inp) {
          var k = inp.getAttribute("data-key");
          v[k] = inp.getAttribute("data-type") === "text" ? inp.value.trim() : readValue(inp);
        });
        r.values = v;
        values[r.emp.id] = v;
      });
      return values;
    }

    monthInput.addEventListener("change", function () { render(false); });
    box.querySelector("#rc-reset").addEventListener("click", function () { render(true); global.Toast.show("Valores recalculados a partir do sistema (ainda não salvos)", "info"); });
    box.querySelector("#rc-save").addEventListener("click", function () {
      if (!current) return;
      saveReport(current.mk, collect(), { notes: box.querySelector("#rc-notes").value.trim(), savedAt: new Date().toISOString() });
      global.Toast.show("Relatório salvo", "success");
    });
    box.querySelector("#rc-pdf").addEventListener("click", function () {
      if (!current) return;
      var values = collect();
      var who = global.CurrentUser ? global.CurrentUser.get() : null;
      var by = who ? ((who.firstName || "") + " " + (who.lastName || "")).trim() : "";
      var notes = box.querySelector("#rc-notes").value.trim();
      var go = function () {
        var doc = buildPdf(current.mk, current.rows, { by: by, notes: notes });
        if (!doc) { global.Toast.show("Não foi possível carregar a biblioteca de PDF — verifique a conexão", "danger"); return; }
        doc.save("contabilidade_folha_" + current.mk + ".pdf");
        saveReport(current.mk, values, { notes: notes, generatedAt: new Date().toISOString(), generatedBy: by });
        global.DB.log("Folha", "Gerou o relatório para a contabilidade (competência " + current.mk + ", " + current.rows.length + " funcionária(s))");
      };
      var p = global.FolhaPonto && global.FolhaPonto.loadLetterheadLogo ? global.FolhaPonto.loadLetterheadLogo() : null;
      if (p && p.then) p.then(go, go); else go();
    });
    render(false);
  }

  if (global.document) {
    global.document.addEventListener("DOMContentLoaded", function () {
      var btn = global.document.getElementById("btn-fp-contabil");
      if (btn) btn.addEventListener("click", function () { global.DB.ready.then(open); });
    });
  }

  global.RelatorioContabil = { computeAuto: computeAuto, defaultsFrom: defaultsFrom, buildPdf: buildPdf, open: open, previousMonthKey: previousMonthKey, sundayOf: sundayOf, FIELDS: FIELDS };
})(window);
