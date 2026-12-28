/* ============================================================
   Salão ERP — Análise do Caixa do Salão (28/12/2026, pedido do João)
   ------------------------------------------------------------
   Só cálculo (sem tela): em cima do CaixaSalao.compute (receita, taxas,
   comissões, despesas, lucro) monta a leitura de gestão do período:
   comparação, evolução mensal, custo fixo e ponto de equilíbrio, equipe,
   serviços, dias/horários, excessos de despesa, perdas, clientes, sala
   alugada, qualidade dos dados e os PONTOS PARA DISCUTIR com o sócio.

   Regras que valem para tudo:
   - Sala alugada (Utils.isRenter) não é produção do salão; só o aluguel é.
   - Custo mensal típico de uma categoria fixa = média dos meses em que ela
     foi lançada (mês sem o lançamento não puxa a média para baixo — vira
     alerta de "conta faltando").
   ============================================================ */
(function () {
  "use strict";

  var FIXED = /alugu|sal[aá]rio|contabil|internet|[aá]gua|energia|benef|pr[oó]-?labore|empr[eé]st|financ|sistema|software|assinatura|seguro|imposto|limpeza|telefon/i;
  var EXCLUDED = /^(comiss|gorjeta)/i;
  var RENT_CAT = "Aluguel de Sala";
  var WD = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  var WD_LONG = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function money(v) { return Utils.fmtMoney(v); }
  function pct(v, d) { return (v == null || !isFinite(v) ? 0 : v).toFixed(d == null ? 1 : d).replace(".", ",") + "%"; }
  function monthOf(d) { return String(d).slice(0, 7); }
  function monthEnd(m) { return Utils.addDays(Utils.addMonths(m + "-01", 1), -1); }
  function monthLabel(m) { var n = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]; return n[parseInt(m.slice(5), 10) - 1] + "/" + m.slice(2, 4); }
  function weekday(d) { return Utils.parseDate(d).getDay(); }
  function mapBy(t) { var m = {}; DB.all(t).forEach(function (r) { m[r.id] = r; }); return m; }
  function sum(a, f) { return round2(a.reduce(function (s, x) { return s + (Number(f ? f(x) : x) || 0); }, 0)); }

  // Período de comparação: começou no dia 1º → mesmos dias do mês anterior;
  // senão, a mesma quantidade de dias logo antes.
  function prevRange(r) {
    if (r.start.slice(8) === "01" && monthOf(r.start) === monthOf(r.end)) {
      var pm = monthOf(Utils.addMonths(r.start, -1)), pe = monthEnd(pm);
      var full = r.end === monthEnd(monthOf(r.end));
      var same = pm + r.end.slice(7);
      return { start: pm + "-01", end: full || same > pe ? pe : same, label: full ? "mês anterior" : "mesmos dias do mês anterior" };
    }
    var n = Utils.daysBetween(r.start, r.end) + 1;
    return { start: Utils.addDays(r.start, -n), end: Utils.addDays(r.start, -1), label: "período anterior" };
  }

  // Receita acima do que o atendimento vale, e receita de atendimento que não
  // existe mais: não são necessariamente erro, mas precisam de conferência.
  function dataChecks(range) {
    var appts = mapBy("appointments");
    var tx = DB.all("transactions").filter(function (t) { return t.type === "receita" && t.appointmentId && t.date >= range.start && t.date <= range.end; });
    var dups = Utils.duplicateReceitas(tx), dupIds = {};
    dups.forEach(function (g) { g.extras.forEach(function (t) { dupIds[t.id] = true; }); });
    var by = {}, orphans = [];
    tx.forEach(function (t) {
      if (!appts[t.appointmentId]) { if (!t.isTip) orphans.push(t); return; }
      if (t.isTip || t.productId || dupIds[t.id] || /^complemento de pagamento/i.test(t.description || "")) return;
      (by[t.appointmentId] = by[t.appointmentId] || []).push(t);
    });
    var over = [];
    Object.keys(by).forEach(function (id) {
      var a = appts[id], l = by[id];
      if (a.packagePurchaseId || l.length < 2) return;
      var tot = sum(l, function (t) { return t.amount; }), price = Number(a.price) || 0;
      if (tot > price * 1.1 + 1) over.push({ appt: a, txns: l, total: tot, excess: round2(tot - price) });
    });
    return { duplicates: dups, dupExcess: sum(dups, function (g) { return g.excess; }), orphans: orphans, orphanTotal: sum(orphans, function (t) { return t.amount; }), over: over, overExcess: sum(over, function (o) { return o.excess; }) };
  }

  function build(rangeIn) {
    var today = Utils.todayISO();
    var allTx = DB.all("transactions"), appts = DB.all("appointments");
    var firstTx = allTx.reduce(function (m, t) { return t.date && t.date <= today && (!m || t.date < m) ? t.date : m; }, null) || today;
    var range = { start: rangeIn.start < firstTx && Utils.daysBetween(rangeIn.start, firstTx) > 45 ? firstTx : rangeIn.start, end: rangeIn.end };
    if (range.start > range.end) range = { start: rangeIn.start, end: rangeIn.end };
    var emps = mapBy("employees"), svcs = mapBy("services"), cats = mapBy("categories"), apptById = mapBy("appointments");
    var cur = CaixaSalao.compute(range), pr = prevRange(range), hasPrev = pr.end >= firstTx;
    var prev = hasPrev ? CaixaSalao.compute(pr) : null;
    var inR = function (d) { return d && d >= range.start && d <= range.end; };
    var isRenter = function (a) { var e = emps[a.employeeId]; return !!(e && e.renter); };
    var nDays = Utils.daysBetween(range.start, range.end) + 1;
    var nMonths = Math.max(1, Math.round(nDays / 30.4));

    // ---------------- atendimentos ----------------
    function apptStats(r) {
      var l = appts.filter(function (a) { return a.date >= r.start && a.date <= r.end && !isRenter(a); });
      var conc = l.filter(function (a) { return a.status === "concluido"; });
      var paying = conc.filter(function (a) { return !Utils.isParceriaAppt(a); });
      var visits = {}; paying.forEach(function (a) { visits[a.clientId + "|" + a.date] = 1; });
      return { all: l, conc: conc, paying: paying, visits: Object.keys(visits).length, ticketVisit: 0, canc: l.filter(function (a) { return a.status === "cancelado"; }), falt: l.filter(function (a) { return a.status === "faltou"; }) };
    }
    var A = apptStats(range), Ap = hasPrev ? apptStats(pr) : null;
    var svcRevenue = function (c) { return round2(c.rec.servicos); };
    A.ticketVisit = A.visits ? round2(svcRevenue(cur) / A.visits) : 0;
    if (Ap) Ap.ticketVisit = Ap.visits ? round2(svcRevenue(prev) / Ap.visits) : 0;

    // ---------------- evolução mensal (até 6 meses) ----------------
    var lastM = monthOf(range.end), months = [];
    for (var i = 5; i >= 0; i--) {
      var m = monthOf(Utils.addMonths(lastM + "-01", -i));
      if (monthEnd(m) < firstTx || m > monthOf(today)) continue;
      var me = monthEnd(m), partial = me > today || (firstTx > m + "-01" && Utils.daysBetween(m + "-01", firstTx) > 3);
      var mr = { start: m + "-01", end: me < today ? me : today };
      var mc = CaixaSalao.compute(mr), ms = apptStats(mr);
      months.push({ m: m, label: monthLabel(m), partial: partial, res: mc.res, byCat: mc.desp.byCat, saldo: mc.cash.saldo, atend: ms.conc.length, ticket: ms.visits ? round2(mc.rec.servicos / ms.visits) : 0, margemPct: mc.res.receita ? mc.res.margem / mc.res.receita * 100 : 0, lucroPct: mc.res.receita ? mc.res.lucro / mc.res.receita * 100 : 0 });
    }

    // ---------------- custo fixo típico e ponto de equilíbrio ----------------
    var closed = months.filter(function (x) { return !x.partial; });
    var fixedCats = {};
    months.forEach(function (x) { Object.keys(x.byCat).forEach(function (c) { if (FIXED.test(c)) (fixedCats[c] = fixedCats[c] || {})[x.m] = x.byCat[c]; }); });
    var fixed = Object.keys(fixedCats).map(function (c) {
      var by = fixedCats[c], ks = Object.keys(by);
      var missing = closed.filter(function (x) { return by[x.m] == null; }).map(function (x) { return x.label; });
      return { cat: c, typical: round2(ks.reduce(function (s, k) { return s + by[k]; }, 0) / ks.length), months: ks.length, missing: missing };
    }).sort(function (a, b) { return b.typical - a.typical; });
    var fixedTotal = sum(fixed, function (f) { return f.typical; });
    var base = closed.length ? closed.slice(-3) : months.slice(-1);
    var bRec = sum(base, function (x) { return x.res.receita; }), bMar = sum(base, function (x) { return x.res.margem; });
    var bVar = sum(base, function (x) { return Object.keys(x.byCat).reduce(function (s, c) { return s + (FIXED.test(c) ? 0 : x.byCat[c]); }, 0); });
    var contrib = bRec > 0 ? (bMar - bVar) / bRec : 0;
    var openDays = {}; allTx.forEach(function (t) { if (t.type === "receita" && t.status !== "pendente" && Number(t.amount) > 0) openDays[t.date] = true; });
    var daysIn = function (r) { return Object.keys(openDays).filter(function (d) { return d >= r.start && d <= r.end; }).length; };
    var baseDays = base.reduce(function (s, x) { return s + daysIn({ start: x.m + "-01", end: monthEnd(x.m) }); }, 0);
    var daysPerMonth = base.length ? Math.max(1, Math.round(baseDays / base.length)) : 25;
    var be = { fixed: fixedTotal, contribPct: contrib * 100, revenue: contrib > 0.01 ? round2(fixedTotal / contrib) : null, daysPerMonth: daysPerMonth, base: base.map(function (x) { return x.label; }) };
    be.perDay = be.revenue != null ? round2(be.revenue / daysPerMonth) : null;
    var workDays = daysIn(range);
    be.actualPerDay = workDays ? round2(cur.res.receita / workDays) : 0;
    be.monthly = round2(be.actualPerDay * daysPerMonth);
    be.coverPct = be.revenue ? be.monthly / be.revenue * 100 : null;

    // ---------------- equipe ----------------
    var team = {};
    function T(id) { var e = emps[id]; return team[id] || (team[id] = { id: id, name: e ? e.name : "Sem profissional", receita: 0, taxas: 0, comissao: 0, atend: 0, faltas: 0, cancel: 0, open: 0 }); }
    var active = DB.all("cardMachines").filter(function (x) { return x.active !== false; });
    var txR = allTx.filter(function (t) { return t.type === "receita" && inR(t.date); });
    txR.forEach(function (t) {
      var a = t.appointmentId ? apptById[t.appointmentId] : null;
      var id = t.isTip ? t.employeeId : ((a && a.employeeId) || t.employeeId);
      if (!id || (emps[id] && emps[id].renter)) return;
      var x = T(id); x.receita += Number(t.amount) || 0; x.taxas += CaixaSalao.feeInfo(t, active).fee;
    });
    cur.comm.rows.forEach(function (r) { if (Math.abs(r.devido) > 0.004) T(r.id).comissao += r.devido; });
    var feeShareBy = {};
    if (Utils.machineFeeShareItems) Utils.machineFeeShareItems().forEach(function (f) { if (inR(f.date)) feeShareBy[f.employeeId] = (feeShareBy[f.employeeId] || 0) + f.amount; });
    A.all.forEach(function (a) { if (!a.employeeId) return; var k = { concluido: "atend", faltou: "faltas", cancelado: "cancel" }[a.status]; if (k) T(a.employeeId)[k]++; else if (a.date < today) T(a.employeeId).open++; });
    team = Object.keys(team).map(function (k) {
      var x = team[k];
      x.receita = round2(x.receita); x.taxas = round2(x.taxas); x.comissao = round2(x.comissao);
      // o "devido" já vem sem a parte da taxa que é do profissional
      x.margem = round2(x.receita - x.comissao - x.taxas); x.margemPct = x.receita > 0 ? x.margem / x.receita * 100 : null;
      x.ticket = x.atend ? round2(x.receita / x.atend) : 0;
      return x;
    }).filter(function (x) { return x.receita || x.comissao || x.atend; }).sort(function (a, b) { return b.receita - a.receita; });

    // ---------------- serviços ----------------
    var sm = {};
    var txBySvcAppt = {};
    txR.forEach(function (t) { if (t.appointmentId && !t.isTip && !t.productId) txBySvcAppt[t.appointmentId] = (txBySvcAppt[t.appointmentId] || 0) + (Number(t.amount) || 0); });
    var discount = 0, discountN = 0;
    A.paying.forEach(function (a) {
      var s = svcs[a.serviceId], k = a.serviceId || "x";
      var x = sm[k] || (sm[k] = { name: s ? s.name : "Outros", qtd: 0, receita: 0, comissao: 0 });
      var sp = Utils.apptCommissionSplit(a, emps[a.employeeId]);
      x.qtd++; x.receita += a.packagePurchaseId ? (Number(a.price) || 0) : (txBySvcAppt[a.id] != null ? txBySvcAppt[a.id] : (Number(a.price) || 0));
      x.comissao += sp.mainCommission + sp.assistantCommission;
      if (s && !a.packagePurchaseId && Number(s.price) > Number(a.price) && Number(a.price) > 0) { discount += Number(s.price) - Number(a.price); discountN++; }
    });
    var services = Object.keys(sm).map(function (k) { var x = sm[k]; x.receita = round2(x.receita); x.comissao = round2(x.comissao); x.margem = round2(x.receita - x.comissao); x.margemPct = x.receita ? x.margem / x.receita * 100 : null; x.ticket = round2(x.receita / x.qtd); return x; }).sort(function (a, b) { return b.receita - a.receita; });

    // ---------------- dias da semana e horários ----------------
    var wd = WD.map(function (n, i) { return { i: i, name: n, long: WD_LONG[i], total: 0, days: 0, atend: 0 }; });
    var dayTot = {}; txR.forEach(function (t) { if (t.status !== "pendente") dayTot[t.date] = (dayTot[t.date] || 0) + (Number(t.amount) || 0); });
    Object.keys(dayTot).forEach(function (d) { if (dayTot[d] <= 0) return; var x = wd[weekday(d)]; x.total += dayTot[d]; x.days++; });
    A.conc.forEach(function (a) { wd[weekday(a.date)].atend++; });
    wd.forEach(function (x) { x.avg = x.days ? round2(x.total / x.days) : 0; x.avgAtend = x.days ? x.atend / x.days : 0; });
    var hours = {}; A.conc.forEach(function (a) { var h = parseInt(a.time, 10); if (!isNaN(h)) hours[h] = (hours[h] || 0) + 1; });
    var hs = Object.keys(hours).map(Number).sort(function (a, b) { return a - b; }), hourly = [];
    if (hs.length) for (var h = hs[0]; h <= hs[hs.length - 1]; h++) hourly.push({ h: h, n: hours[h] || 0 });

    // ---------------- despesas: atual x média mensal ----------------
    // compara com os outros meses fechados (sem contar o próprio período)
    var others = closed.filter(function (x) { return x.m < monthOf(range.start); }).slice(-3);
    var expCats = Object.keys(cur.desp.byCat).map(function (c) {
      // conta fixa: média só dos meses em que foi lançada (mês sem o lançamento é
      // conta faltando, não gasto zero); as demais, média de todos os meses
      var vals = others.map(function (x) { return x.byCat[c]; });
      if (FIXED.test(c) && vals.some(function (v) { return v != null; })) vals = vals.filter(function (v) { return v != null; });
      var avg = others.length ? round2(vals.reduce(function (s, v) { return s + (v || 0); }, 0) / vals.length * nMonths) : null;
      var v = round2(cur.desp.byCat[c]);
      return { cat: c, value: v, share: cur.res.receita ? v / cur.res.receita * 100 : 0, avg: avg, diff: avg == null ? null : round2(v - avg), fixed: FIXED.test(c) };
    }).sort(function (a, b) { return b.value - a.value; });
    var topExp = allTx.filter(function (t) { return t.type === "despesa" && inR(t.date) && !EXCLUDED.test((cats[t.categoryId] || {}).name || ""); }).sort(function (a, b) { return b.amount - a.amount; }).slice(0, 10)
      .map(function (t) { return { desc: t.description, date: t.date, amount: Number(t.amount) || 0, cat: (cats[t.categoryId] || {}).name || "Sem categoria", status: t.status }; });

    // ---------------- perdas ----------------
    var open = window.AtendAbertos ? AtendAbertos.compute() : null;
    var openIn = open ? open.late.filter(function (r) { return inR(r.a.date); }) : [];
    var parc = allTx.filter(function (t) { return t.type === "despesa" && inR(t.date) && /^parceria - /i.test(t.description || ""); });
    var price = function (a) { return a.price; };
    var losses = [
      { key: "falta", label: "Faltas (cliente não veio)", n: A.falt.length, value: sum(A.falt, price), note: "horário perdido" },
      { key: "canc", label: "Cancelamentos", n: A.canc.length, value: sum(A.canc, price), note: "parte pode ter sido remarcada" },
      { key: "aberto", label: "Atendimentos sem finalização", n: openIn.length, value: sum(openIn, function (r) { return r.toReceive; }), note: "pode já ter sido feito e não lançado", href: "atendimentos-abertos.html" },
      { key: "desc", label: "Cobrado abaixo da tabela", n: discountN, value: round2(discount), note: "preço do cadastro − preço cobrado" },
      { key: "taxa", label: "Taxas de maquininha (parte do salão)", n: null, value: cur.res.taxasSalao, note: pct(cur.res.receita ? cur.res.taxasSalao / cur.res.receita * 100 : 0) + " da receita" },
      { key: "parceria", label: "Parcerias (atendimento sem cobrança)", n: parc.length, value: sum(parc, function (t) { return t.amount; }), note: "custo que o salão assume" }
    ];

    // ---------------- pagamentos ----------------
    var pay = {}; txR.forEach(function (t) { var k = t.paymentMethod || "Não informado"; pay[k] = (pay[k] || 0) + (Number(t.amount) || 0); });
    var payments = Object.keys(pay).map(function (k) { return { name: k, value: round2(pay[k]), share: cur.res.receita ? pay[k] / cur.res.receita * 100 : 0 }; }).filter(function (x) { return x.value > 0; }).sort(function (a, b) { return b.value - a.value; });
    var cashIn = pay["Dinheiro"] || 0;
    var cashOut = sum(allTx.filter(function (t) { return t.type === "despesa" && t.status === "pago" && inR(t.date) && t.paymentMethod === "Dinheiro"; }), function (t) { return t.amount; });

    // ---------------- clientes ----------------
    var first = {}, hasFuture = {};
    appts.forEach(function (a) { if (isRenter(a) || !a.clientId) return; if (a.status === "concluido" && (!first[a.clientId] || a.date < first[a.clientId])) first[a.clientId] = a.date; if (a.status === "agendado" && a.date >= today) hasFuture[a.clientId] = true; });
    var served = {}; A.conc.forEach(function (a) { if (a.clientId) served[a.clientId] = true; });
    var sIds = Object.keys(served), novos = sIds.filter(function (id) { return inR(first[id]); }).length;
    var clients = { served: sIds.length, novos: novos, retorno: sIds.length - novos, semRetorno: sIds.filter(function (id) { return !hasFuture[id]; }).length };

    // ---------------- sala alugada ----------------
    var renters = DB.all("employees").filter(function (e) { return e.renter; }).map(function (e) {
      var got = allTx.filter(function (t) { return t.type === "receita" && t.renterEmployeeId === e.id && inR(t.date); });
      var l = appts.filter(function (a) { return a.employeeId === e.id && inR(a.date) && a.status === "concluido"; });
      var monthly = Number(e.renterMonthlyRent) || 0;
      return { id: e.id, name: e.name, monthly: monthly, months: nMonths, expected: round2(monthly * nMonths), received: sum(got, function (t) { return t.amount; }), atend: l.length, volume: sum(l, price) };
    });

    var checks = dataChecks(range);
    checks.missing = fixed.filter(function (f) { return f.missing.length && f.typical >= 100 && (f.months >= 2 || /alugu|contabil/i.test(f.cat)); }); // 1 mês só pode ser conta nova
    checks.deleted = DB.all("activityLog").filter(function (l) { return /^Excluiu o agendamento/.test(l.description || "") && inR(String(l.timestamp || l.createdAt || "").slice(0, 10)); }).length;
    checks.estimatedFee = cur.fees.estimated;
    checks.bankLines = DB.all("bankLines").filter(function (b) { return inR(b.date); }).length;
    checks.noMethod = txR.filter(function (t) { return !t.paymentMethod; }).length;

    var d = {
      range: range, prevRange: hasPrev ? pr : null, nMonths: nMonths, cur: cur, prev: prev, appt: A, apptPrev: Ap, months: months, fixed: fixed, be: be, workDays: workDays,
      team: team, services: services, weekdays: wd, hourly: hourly, expenses: expCats, topExpenses: topExp, comparedMonths: others.map(function (x) { return x.label; }), losses: losses,
      payments: payments, cashIn: round2(cashIn), cashOut: cashOut, clients: clients, renters: renters, checks: checks, open: open
    };
    d.points = points(d);
    return d;
  }

  // ---------------------------------------------------------------- pontos
  // sev: "alta" (agir já) | "media" (discutir) | "boa" (está funcionando).
  // impact = R$ em jogo no período (só para ordenar e mostrar).
  function points(d) {
    var out = [], r = d.cur.res, p = d.prev && d.prev.res;
    function add(sev, area, title, text, action, impact, href) { out.push({ sev: sev, area: area, title: title, text: text, action: action, impact: impact == null ? null : round2(impact), href: href || null }); }
    if (!r.receita && !r.despesas) return out;

    // resultado
    var lp = r.receita ? r.lucro / r.receita * 100 : 0, pt = p && p.receita ? p.lucro / p.receita * 100 : null;
    if (r.lucro < 0) add("alta", "Resultado", "O salão fechou o período no prejuízo", "Depois de profissionais, taxas e despesas, faltaram " + money(-r.lucro) + ".", "Olhar primeiro as despesas acima da média e os serviços de menor margem.", -r.lucro);
    else if (lp < 10) add("media", "Resultado", "Sobra pouco: " + pct(lp) + " da receita", "De cada R$ 100 que entram, ficam " + money(lp) + " para o salão.", "Definir uma meta de sobra e atacar o maior gasto.", null);
    else add("boa", "Resultado", "O salão ficou com " + pct(lp) + " da receita", "Lucro de " + money(r.lucro) + (pt != null ? " (era " + pct(pt) + " no período de comparação)" : "") + ".", "Separar parte como reserva para meses fracos.", null);

    if (p && p.receita > 0) {
      var dv = (r.receita - p.receita) / p.receita * 100;
      if (dv <= -8) add("alta", "Receita", "Receita caiu " + pct(-dv), "De " + money(p.receita) + " para " + money(r.receita) + " (" + d.prevRange.label + ").", "Ver em Equipe e Movimento onde caiu: profissional, dia ou serviço.", p.receita - r.receita);
      else if (dv >= 8) add("boa", "Receita", "Receita cresceu " + pct(dv), "De " + money(p.receita) + " para " + money(r.receita) + " (" + d.prevRange.label + ").", "Entender o que puxou e repetir.", null);
    }
    var cp = r.receita ? r.comissoes / r.receita * 100 : 0;
    if (cp > 50) add("media", "Profissionais", "Comissões levam " + pct(cp) + " da receita", "São " + money(r.comissoes) + ". Cada 1 ponto a menos vale " + money(r.receita / 100) + " no período.", "Rever percentuais e o custo dos assistentes nos serviços com muito produto, em que o salão paga o material.", r.comissoes - r.receita * 0.5);

    // ponto de equilíbrio
    if (d.be.revenue != null && d.be.coverPct != null && d.workDays >= 5) {
      if (d.be.coverPct < 100) add("alta", "Custos fixos", "O ritmo atual não cobre os custos fixos", "Entram em média " + money(d.be.actualPerDay) + " por dia aberto; precisa de " + money(d.be.perDay) + ".", "Aumentar o movimento nos dias fracos ou cortar custo fixo.", d.be.revenue - d.be.monthly);
      else if (d.be.coverPct < 115) add("media", "Custos fixos", "Folga pequena sobre os custos fixos", "O ritmo atual cobre " + pct(d.be.coverPct, 0) + " do necessário (" + money(d.be.perDay) + " por dia aberto).", "Evitar novo compromisso mensal até a folga aumentar.", d.be.monthly - d.be.revenue);
    }
    // despesas acima da média
    d.expenses.filter(function (x) { return x.diff != null && x.diff > 200 && x.value > x.avg * 1.25; }).sort(function (a, b) { return b.diff - a.diff; }).slice(0, 4).forEach(function (x) {
      add(x.diff > r.receita * 0.02 ? "alta" : "media", "Despesas", x.cat + ": " + money(x.diff) + " acima da média", "Foram " + money(x.value) + " contra média de " + money(x.avg) + " (" + d.comparedMonths.join(", ") + ").", x.avg === 0 ? "Gasto novo: confirmar se vai se repetir." : "Abrir os lançamentos e separar o que foi pontual do que virou rotina.", x.diff);
    });
    var ins = d.expenses.filter(function (x) { return /insumo|produto.*(uso|consumo)|^produtos e/i.test(x.cat); }).reduce(function (s, x) { return s + x.value; }, 0);
    if (r.receita && ins / r.receita > 0.08) add("media", "Despesas", "Insumos custam " + pct(ins / r.receita * 100) + " da receita", "Foram " + money(ins) + " em produtos de uso.", "Conferir estoque parado antes de comprar e medir o consumo por serviço químico.", ins - r.receita * 0.08);
    var loan = d.expenses.filter(function (x) { return /empr[eé]st|financ/i.test(x.cat); }).reduce(function (s, x) { return s + x.value; }, 0);
    if (loan > 0 && r.receita && loan / r.receita > 0.02) add("media", "Dívidas", "Empréstimos levaram " + money(loan), "Equivale a " + pct(r.margem ? loan / r.margem * 100 : 0) + " da margem do salão no período.", "Listar saldo devedor e data final de cada um; não assumir parcela nova antes disso.", loan);
    if (d.cur.pend.vencidas > 0.004) add("alta", "Contas", "Há " + money(d.cur.pend.vencidas) + " em contas vencidas", "Lançadas como pendentes com data já passada.", "Pagar, renegociar ou marcar como pago o que já foi quitado.", d.cur.pend.vencidas, "contas-pagar.html");

    // perdas
    var L = {}; d.losses.forEach(function (x) { L[x.key] = x; });
    if (d.open && d.open.late.length) add(d.open.lateValue > r.receita * 0.03 || d.open.old.length > 5 ? "alta" : "media", "Agenda", d.open.late.length + " atendimentos sem finalização", "Somam " + money(d.open.lateValue) + " que não viraram receita. O mais antigo é de " + Utils.fmtDate(d.open.oldest.a.date) + ".", "Finalizar todo dia antes de fechar o salão.", d.open.lateValue, "atendimentos-abertos.html");
    var tot = d.appt.conc.length + d.appt.falt.length + d.appt.canc.length;
    if (tot >= 20 && (d.appt.falt.length + d.appt.canc.length) / tot > 0.08) add("media", "Agenda", pct((d.appt.falt.length + d.appt.canc.length) / tot * 100, 0) + " dos horários foram perdidos", d.appt.canc.length + " cancelamentos e " + d.appt.falt.length + " faltas, " + money(L.canc.value + L.falta.value) + " em serviços.", "Confirmar na véspera e pedir sinal nos serviços longos.", L.canc.value + L.falta.value);
    if (d.appt.conc.length >= 50 && !d.appt.falt.length && !d.appt.canc.length) add("media", "Agenda", "Faltas e cancelamentos não estão sendo registrados", d.appt.conc.length + " serviços concluídos e nenhuma falta ou cancelamento no período" + (d.checks.deleted ? ", mas " + d.checks.deleted + " agendamentos foram excluídos" : "") + ".", "Usar Faltou ou Cancelar em vez de excluir: só assim dá para medir quanto se perde e quem falta sempre.", null);
    if (L.desc.value > r.receita * 0.03) add("media", "Preços", money(L.desc.value) + " cobrados abaixo da tabela", L.desc.n + " atendimentos com preço menor que o do cadastro.", "Definir quem pode dar desconto e até quanto, ou atualizar a tabela se o preço real é outro.", L.desc.value);

    // equipe e movimento
    var top = d.team[0];
    if (top && r.receita && top.receita / r.receita > 0.35 && d.team.length > 2) add("media", "Equipe", top.name + " responde por " + pct(top.receita / r.receita * 100, 0) + " da receita", "Uma ausência ou saída derruba o resultado.", "Fortalecer a agenda dos demais e ter plano para férias e faltas.", null);
    d.team.filter(function (x) { return x.receita > 500 && x.margemPct < 30; }).slice(0, 3).forEach(function (x) { add("media", "Equipe", x.name + " deixa só " + pct(x.margemPct) + " para o salão", "Gerou " + money(x.receita) + " e o salão ficou com " + money(x.margem) + ", antes dos produtos e custos fixos.", "Verificar comissão, bônus e acertos lançados para este profissional.", null); });
    var od = d.weekdays.filter(function (x) { return x.days >= 2; }).sort(function (a, b) { return b.avg - a.avg; });
    if (od.length >= 4) { var w = od[od.length - 1], b = od[0]; if (w.avg < b.avg * 0.55) add("media", "Movimento", w.long.charAt(0).toUpperCase() + w.long.slice(1) + " rende " + pct(w.avg / b.avg * 100, 0) + " do melhor dia", "Média de " + money(w.avg) + " contra " + money(b.avg) + " de " + b.long + ".", "Criar ação para esse dia (pacotes, horários para retorno) ou ajustar a escala.", null); }
    if (d.clients.served >= 20 && d.clients.semRetorno / d.clients.served > 0.6) add("media", "Clientes", pct(d.clients.semRetorno / d.clients.served * 100, 0) + " dos clientes saíram sem o próximo horário", d.clients.semRetorno + " de " + d.clients.served + " atendidos não têm retorno marcado.", "Oferecer o retorno na hora do pagamento.", null);
    if (r.receita > 5000 && d.cur.rec.produtos / r.receita < 0.03) add("media", "Oportunidade", "Venda de produtos é só " + pct(d.cur.rec.produtos / r.receita * 100) + " da receita", "Foram " + money(d.cur.rec.produtos) + " no período.", "Indicar o produto usado ao fim do atendimento. Definir meta por profissional.", null);

    // sala alugada
    d.renters.forEach(function (x) {
      if (!x.monthly) add("media", "Sala alugada", "Falta informar o aluguel de " + x.name, "Os atendimentos dela não entram na receita, mas o aluguel que ela paga também não está registrado.", "Informar o valor mensal no cadastro da funcionária e lançar os recebimentos.", null, "funcionarios.html");
      else if (x.received + 0.004 < x.expected) add("alta", "Sala alugada", "Aluguel de " + x.name + " não consta como recebido", "Esperado " + money(x.expected) + ", lançado " + money(x.received) + ".", "Cobrar, ou lançar o recebimento no quadro Sala Alugada (fim da página).", x.expected - x.received);
    });

    // confiança nos números
    var c = d.checks;
    if (c.duplicates.length) add("alta", "Dados", c.duplicates.length + " receita(s) repetida(s)", "Inflam a receita em " + money(c.dupExcess) + ".", "Unificar na aba Conferência.", c.dupExcess);
    if (c.missing.length) add("alta", "Dados", "Contas fixas sem lançamento", c.missing.slice(0, 5).map(function (f) { return f.cat + " (" + f.missing.join(", ") + ")"; }).join("; ") + ".", "Lançar as contas que faltam: sem elas o lucro aparece maior do que foi.", sum(c.missing, function (f) { return f.typical * f.missing.length; }));
    if (c.over.length || c.orphans.length) add("media", "Dados", (c.over.length + c.orphans.length) + " receita(s) para conferir", "Valor acima do atendimento ou atendimento que não existe mais: " + money(c.overExcess + c.orphanTotal) + ".", "Conferir a lista na aba Conferência.", c.overExcess + c.orphanTotal);
    if (!c.bankLines) add("media", "Dados", "Nenhum extrato bancário importado no período", "Sem o extrato, o saldo do sistema não é comparado com o do banco.", "Importar o extrato em Conciliação Bancária toda semana.", null, "conciliacao.html");
    var o = { alta: 0, media: 1, boa: 2 };
    return out.sort(function (a, b) { return o[a.sev] - o[b.sev] || (b.impact || 0) - (a.impact || 0); });
  }

  function summaryText(d) {
    var r = d.cur.res, p = d.prev && d.prev.res, em = r.receita || 1;
    var cmp = function (a, b) { return !p || !b ? "" : " (" + (a >= b ? "+" : "-") + pct(Math.abs((a - b) / Math.abs(b) * 100)) + ")"; };
    var L = ["*Caixa do Salão — " + Utils.fmtDate(d.range.start) + " a " + Utils.fmtDate(d.range.end) + "*", "",
      "Receita: " + money(r.receita) + cmp(r.receita, p && p.receita),
      "Comissões e gorjetas: " + money(r.comissoes) + " (" + pct(r.comissoes / em * 100) + " da receita)",
      "Taxas (parte do salão): " + money(r.taxasSalao), "Despesas: " + money(r.despesas), "*Lucro do salão: " + money(r.lucro) + "* (" + pct(r.lucro / em * 100) + " da receita)",
      "Saldo de caixa: " + money(d.cur.cash.saldo)];
    if (d.be.revenue != null) L.push("Para cobrir os custos fixos: " + money(d.be.revenue) + "/mês, ou " + money(d.be.perDay) + " por dia aberto. Hoje entram " + money(d.be.actualPerDay) + ".");
    var pts = d.points.filter(function (x) { return x.sev !== "boa"; }).slice(0, 8);
    if (pts.length) { L.push("", "*Para discutir:*"); pts.forEach(function (x, i) { L.push((i + 1) + ". " + x.title + ". " + x.action); }); }
    return L.join("\n");
  }

  window.CaixaAnalise = { build: build, prevRange: prevRange, dataChecks: dataChecks, summaryText: summaryText, RENT_CAT: RENT_CAT, pct: pct };
})();
