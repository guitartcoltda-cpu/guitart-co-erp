/* ============================================================
   Salão ERP — Cálculo do "espelho de ponto"
   Módulo compartilhado (usado pela tela do funcionário, ponto.js, e pela
   Gestão de Ponto, ponto-gestao.js) que transforma os registros crus da
   tabela timeClockEntries em um resumo por dia: horário batido, horas
   trabalhadas, horas extras, horas faltantes e saldo (banco de horas) —
   comparando contra a carga horária diária cadastrada do funcionário
   (Funcionários → editar → "Carga Horária Diária"; sem esse campo
   preenchido, assume 8h como padrão).

   timeClockEntries guarda dois tipos de registro, diferenciados pelo
   campo `type`:
   - Batidas de ponto de verdade: entrada / saida_almoco / volta_almoco /
     saida (ver PUNCH_TYPES) — o que a pessoa bate na tela de Ponto.
   - Ocorrências: falta_justificada / atestado / folga_abono / outro (ver
     OCCURRENCE_KINDS) — não são uma batida, só um registro de que aquele
     dia teve uma situação especial (com motivo e, opcionalmente, um
     anexo — atestado médico etc.), pedido pelo funcionário ou lançado
     direto pela Gestão de Ponto, sempre pelo mesmo fluxo de aprovação de
     ajuste de ponto (ver ponto-ajustes.js).

   JORNADA (08/10/2026) — Funcionários → editar → "Jornada de trabalho"
   agora pode guardar um horário fixo por dia da semana (employee.
   workSchedule: dias de trabalho, entrada/saída de cada dia, duração do
   intervalo e uma janela sugerida de almoço). Quem tem esse horário:
   - tem o saldo (banco de horas) calculado minuto a minuto contra o
     horário previsto do DIA DA SEMANA (entrar/sair antes ou depois do
     previsto vira saldo positivo/negativo; sem tolerância); o almoço é
     flexível — pode ser tirado a qualquer hora, só a DURAÇÃO conta (mais
     que o previsto desconta, menos soma);
   - ganha no espelho uma linha para TODOS os dias do período (do primeiro
     registro dela até hoje): dia sem registro num dia de folga semanal
     aparece como "Salão fechado — folga semanal" (sem desconto), e dia
     de trabalho sem nenhuma batida nem justificativa aparece como "Sem
     registro — pendente de justificativa" (destacado, mas SEM descontar
     do banco de horas até alguém decidir — justificar com uma
     ocorrência ou lançar a batida).
   Quem NÃO tem horário fixo continua exatamente como antes: carga
   horária diária única e só os dias que têm algum registro.

   SAÍDA ANTECIPADA (10/10/2026) — ao bater a saída mais de 10 minutos antes
   do fim da jornada do dia (EARLY_TOLERANCE_MIN), a pessoa informa o motivo
   e se foi liberada pela gerência (ponto.js). A batida é concluída e o
   registro "saida" ganha `earlyLeave: { status, claimedAuthorized, reason }`
   e uma solicitação de aprovação (ponto-ajustes.js, kind "saida_antecipada").
   Efeito no banco de horas conforme o `status`: "pendente" (ainda sem
   decisão) e "abonada" (gerência aprovou) NEUTRALIZAM o trecho que faltou
   (o saldo do dia é calculado como se tivesse saído no horário); "recusada"
   conta normalmente (cai no banco como saldo negativo, como sempre).

   HORAS NEGATIVAS (08/10/2026) — terceiro tipo de registro, `debito_horas`
   (ver ADJUST_TYPE): um desconto de horas lançado à mão pela Gestão de
   Ponto (ex.: uma falta que precisa ser descontada). Guarda `debitMin`
   (minutos, positivo) e `useBank`: true = sai do saldo do banco de horas
   (se o saldo não cobrir, o banco fica negativo); false = não mexe no
   banco, vira desconto em folha (ver folha-calc.js). Não é batida nem
   ocorrência: convive com elas no mesmo dia (ex.: a ocorrência "FALTA"
   continua marcando o dia e o débito diz quantas horas descontar).
   ============================================================ */
(function (global) {
  "use strict";

  var PUNCH_TYPES = ["entrada", "saida_almoco", "volta_almoco", "saida"];
  var PUNCH_LABELS = {
    entrada: "Entrada",
    saida_almoco: "Saída para Almoço",
    volta_almoco: "Volta do Almoço",
    saida: "Saída"
  };

  var OCCURRENCE_KINDS = {
    falta_justificada: { label: "Falta Justificada", icon: "fa-user-slash", badge: "badge-warning" },
    atestado: { label: "Atestado Médico", icon: "fa-file-medical", badge: "badge-info" },
    folga_abono: { label: "Folga / Abono", icon: "fa-umbrella-beach", badge: "badge-gray" },
    outro: { label: "Outra Ocorrência", icon: "fa-circle-info", badge: "badge-gray" },
    // 14/12/2026 — lançados só pela gestão (a tela da funcionária tem lista
    // própria em ponto.js). O dia fica neutro no banco de horas e as horas
    // previstas viram DESCONTO EM FOLHA (unpaidMin) — e entram no relatório
    // mensal da contabilidade (faltas / suspensão / DSR).
    falta_injustificada: { label: "Falta Injustificada", icon: "fa-user-xmark", badge: "badge-danger", unpaid: true, managerOnly: true },
    suspensao: { label: "Suspensão Disciplinar", icon: "fa-ban", badge: "badge-danger", unpaid: true, managerOnly: true }
  };

  // Horas negativas (desconto) — ver cabeçalho. Não entra em PUNCH_TYPES nem
  // em OCCURRENCE_KINDS de propósito: não é batida e não "justifica" o dia.
  var ADJUST_TYPE = "debito_horas";
  var ADJUST_LABEL = "Horas negativas (desconto)";
  function isAdjustType(type) { return type === ADJUST_TYPE; }
  // minutos de um registro de horas negativas (sempre >= 0)
  function debitMinOf(t) { var n = Math.round(Number(t && t.debitMin) || 0); return n > 0 ? n : 0; }
  // AJUSTE DE SALDO (10/10/2026): o mesmo registro "debito_horas" pode ser um
  // CRÉDITO (direction:"credito") — soma horas ao banco. Crédito sempre vai
  // para o banco (não há "pagar em folha" nesse sentido).
  var CREDIT_LABEL = "Horas positivas (crédito)";
  function isCreditAdjust(t) { return !!(t && t.direction === "credito"); }
  function adjustLabelOf(t) { return isCreditAdjust(t) ? CREDIT_LABEL : ADJUST_LABEL; }

  function isPunchType(type) { return PUNCH_TYPES.indexOf(type) !== -1; }
  function isOccurrenceType(type) { return !!OCCURRENCE_KINDS[type]; }

  // Saída final até 10 min antes do fim da jornada não pergunta nada (conta normal).
  var EARLY_TOLERANCE_MIN = 10;
  // TOLERÂNCIA DE ENTRADA/SAÍDA (10/10/2026): entrada ou saída até 10 min antes OU
  // depois do horário previsto do dia conta como se fosse exatamente no horário
  // (não entra nem sai do banco). Passou de 10 min: conta o desvio INTEIRO (estilo
  // CLT, art. 58 §1º), não só o excedente. Vale para entrada e saída
  // separadamente e só para quem tem horário fixo no dia.
  var PUNCH_TOLERANCE_MIN = 10;
  var EARLY_LABELS = {
    pendente: { label: "Saída antecipada — aguardando a gerência", badge: "badge-warning" },
    abonada: { label: "Saída antecipada autorizada (sem desconto)", badge: "badge-success" },
    recusada: { label: "Saída antecipada recusada (conta no banco)", badge: "badge-danger" }
  };

  // ---------------- Jornada (employee.workSchedule) ----------------
  var WEEKDAY_NAMES = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];
  var WEEKDAY_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  var WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // segunda a domingo (dias de folga ficam juntos nas faixas)

  // "9:40" / "09:40" / "0940" / "940" → minutos desde 00:00 (ou null se inválido).
  function parseHM(str) {
    if (str == null) return null;
    var m = String(str).trim().match(/^(\d{1,2}):?(\d{2})$/);
    if (!m) return null;
    var h = Number(m[1]), min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }
  // minutos → "09:40"
  function fmtClock(min) {
    var n = Math.max(0, Math.round(Number(min) || 0));
    return String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
  }
  function weekdayOf(dateIso) { return new Date(dateIso + "T00:00:00").getDay(); }
  function hasSchedule(employee) {
    return !!(employee && employee.workSchedule && employee.workSchedule.days && typeof employee.workSchedule.days === "object");
  }

  // HISTÓRICO DE JORNADA (14/12/2026 — escala 5x2 do Decreto 13.173/2026):
  // mudar a jornada não pode recalcular os dias já trabalhados com o horário
  // antigo (banco de horas e folhas já fechadas). A jornada anterior fica em
  // employee.workScheduleHistory = [{ until: "AAAA-MM-DD", workSchedule,
  // dailyWorkHours }] — "valeu até `until`, inclusive". Para uma data, vale a
  // primeira versão (em ordem de `until`) cujo `until` >= data; depois da
  // última, vale a jornada atual (employee.workSchedule).
  function scheduleSourceFor(employee, dateIso) {
    var hist = employee && Array.isArray(employee.workScheduleHistory) ? employee.workScheduleHistory : null;
    if (hist && hist.length && dateIso) {
      var sorted = hist.filter(function (h) { return h && h.until; }).slice().sort(function (a, b) { return a.until.localeCompare(b.until); });
      for (var i = 0; i < sorted.length; i++) {
        if (dateIso <= sorted[i].until) return { workSchedule: sorted[i].workSchedule || null, dailyWorkHours: sorted[i].dailyWorkHours, until: sorted[i].until, historic: true };
      }
    }
    return { workSchedule: employee ? employee.workSchedule || null : null, dailyWorkHours: employee ? employee.dailyWorkHours : null, historic: false };
  }
  // Data a partir da qual a jornada ATUAL vale (dia seguinte ao último `until`), ou null.
  function currentScheduleFrom(employee) {
    var hist = employee && Array.isArray(employee.workScheduleHistory) ? employee.workScheduleHistory : [];
    var last = null;
    hist.forEach(function (h) { if (h && h.until && (!last || h.until > last)) last = h.until; });
    if (!last) return null;
    var d = new Date(last + "T00:00:00");
    d.setDate(d.getDate() + 1);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  // Jornada prevista de um dia específico. null = funcionário sem horário
  // fixo (usa a carga horária diária única). { working:false } = folga
  // semanal. { working:true, ... } = dia de trabalho com horário.
  function scheduleFor(employee, dateIso) {
    if (!dateIso) return null;
    var src = scheduleSourceFor(employee, dateIso);
    if (!hasSchedule({ workSchedule: src.workSchedule })) return null;
    var ws = src.workSchedule;
    var lunchMin = Number(ws.lunchMin);
    if (!(lunchMin >= 0)) lunchMin = 0;
    var day = ws.days[String(weekdayOf(dateIso))];
    if (!day) return { working: false, startMin: null, endMin: null, lunchMin: lunchMin, expectedMin: 0 };
    var start = parseHM(day.start), end = parseHM(day.end);
    if (start == null || end == null || end <= start) return null; // dado inválido: cai na carga única
    return {
      working: true, startMin: start, endMin: end, lunchMin: lunchMin,
      lunchFromMin: parseHM(ws.lunchFrom), lunchToMin: parseHM(ws.lunchTo),
      expectedMin: Math.max(0, end - start - lunchMin)
    };
  }

  // O funcionário deveria trabalhar neste dia? (sem horário fixo: sempre sim)
  function isWorkingDay(employee, dateIso) {
    var sc = scheduleFor(employee, dateIso);
    return sc ? sc.working : true;
  }

  // Minutos previstos. Com `dateIso` e horário fixo: o previsto daquele dia
  // da semana (0 na folga). Sem data / sem horário fixo: a carga horária
  // diária única (padrão 8h).
  function dailyExpectedMin(employee, dateIso) {
    if (dateIso) {
      var sc = scheduleFor(employee, dateIso);
      if (sc) return sc.expectedMin;
    }
    var h = dateIso ? Number(scheduleSourceFor(employee, dateIso).dailyWorkHours) : (employee && Number(employee.dailyWorkHours));
    if (!h || h <= 0) h = 8;
    return h * 60;
  }

  // Minutos que a saída (timestamp ISO ou Date) ficou ANTES do fim previsto do dia
  // (0 se não há horário fixo, é folga ou saiu no horário/depois).
  function earlyMinutes(employee, dateIso, saidaTimestamp) {
    var sc = scheduleFor(employee, dateIso);
    if (!sc || !sc.working || !saidaTimestamp) return 0;
    var d = new Date(saidaTimestamp);
    var min = d.getHours() * 60 + d.getMinutes();
    return Math.max(0, sc.endMin - min);
  }
  // Essa saída (feita agora ou no timestamp dado) precisa de justificativa? (> tolerância)
  function needsEarlyLeaveReason(employee, dateIso, saidaTimestamp) {
    return earlyMinutes(employee, dateIso, saidaTimestamp) > EARLY_TOLERANCE_MIN;
  }

  // Minutos previstos na semana que contém `dateIso` pela jornada vigente
  // nessa data (soma dos 7 dias da semana daquela versão). Sem horário fixo:
  // carga diária × 5. Usado para o divisor do valor-hora (40h → 200).
  function weeklyExpectedMin(employee, dateIso) {
    var src = scheduleSourceFor(employee, dateIso || isoOf(new Date()));
    var emp = { workSchedule: src.workSchedule, dailyWorkHours: src.dailyWorkHours };
    if (!hasSchedule(emp)) {
      var h = Number(src.dailyWorkHours);
      if (!h || h <= 0) h = 8;
      return Math.round(h * 60 * 5);
    }
    var total = 0;
    for (var wd = 0; wd < 7; wd++) {
      var sc = scheduleFor(emp, nextDateWithWeekday(wd));
      if (sc && sc.working) total += sc.expectedMin;
    }
    return total;
  }

  // Resumo das jornadas que valeram dentro de um período (ex.: um mês em que
  // a jornada mudou): "até 15/12: ... | a partir de 16/12: ...".
  function scheduleSummaryForRange(employee, startIso, endIso) {
    var parts = [], cursor = startIso, guard = 0;
    while (cursor && cursor <= endIso && guard++ < 24) {
      var src = scheduleSourceFor(employee, cursor);
      var emp = { workSchedule: src.workSchedule, dailyWorkHours: src.dailyWorkHours };
      var stop = src.historic ? (src.until < endIso ? src.until : endIso) : endIso;
      parts.push({ from: cursor, to: stop, text: scheduleSummary(emp) });
      if (stop >= endIso) break;
      var d = new Date(stop + "T00:00:00"); d.setDate(d.getDate() + 1); cursor = isoOf(d);
    }
    if (parts.length <= 1) return parts.length ? parts[0].text : scheduleSummary(employee);
    function br(iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }
    return parts.map(function (p, i) {
      return (i === 0 ? "até " + br(p.to) : "a partir de " + br(p.from)) + ": " + p.text;
    }).join(" | ");
  }

  // Minutos trabalhados no horário noturno (22:00–05:00, hora-relógio) de um
  // dia já calculado por computeDay (entrada→saída menos o almoço batido que
  // cair nesse horário). Só informativo (relatório da contabilidade).
  function nightMinutes(d) {
    if (!d || !d.entrada || !d.saida) return 0;
    var a = new Date(d.entrada.timestamp).getTime(), b = new Date(d.saida.timestamp).getTime();
    if (!(b > a)) return 0;
    function overlapNight(x, y) {
      var tot = 0, base = new Date(x); base.setHours(0, 0, 0, 0);
      for (var k = -1; k <= 2; k++) {
        var day0 = base.getTime() + k * 86400000;
        // janela [22:00 do dia k, 05:00 do dia k+1]
        var ws = day0 + 22 * 3600000, we = day0 + 29 * 3600000;
        var s = Math.max(x, ws), e = Math.min(y, we);
        if (e > s) tot += e - s;
      }
      return tot;
    }
    var ms = overlapNight(a, b);
    if (d.saidaAlmoco && d.voltaAlmoco) {
      var la = new Date(d.saidaAlmoco.timestamp).getTime(), lb = new Date(d.voltaAlmoco.timestamp).getTime();
      if (lb > la) ms -= overlapNight(la, lb);
    }
    return Math.max(0, Math.round(ms / 60000));
  }

  // Texto resumo da jornada, ex.: "Ter–Sáb · 09:40–19:00 · almoço 1h00 (12:00–13:00) · 8h20/dia".
  function scheduleSummary(employee) {
    // só a jornada ATUAL do objeto (o histórico não entra no resumo — e as
    // datas de referência abaixo são de 2024, que cairiam numa versão antiga)
    employee = { workSchedule: employee && employee.workSchedule, dailyWorkHours: employee && employee.dailyWorkHours };
    if (!hasSchedule(employee)) return "Carga horária diária: " + (dailyExpectedMin(employee) / 60) + "h";
    var ws = employee.workSchedule;
    var groups = [], byKey = {};
    WEEK_ORDER.forEach(function (wd) {
      var d = ws.days[String(wd)];
      if (!d) return;
      var key = d.start + "-" + d.end;
      if (!byKey[key]) { byKey[key] = { start: d.start, end: d.end, days: [] }; groups.push(byKey[key]); }
      byKey[key].days.push(wd);
    });
    if (!groups.length) return "Sem dias de trabalho definidos";
    function daysLabel(days) {
      var out = [], i = 0;
      while (i < days.length) {
        var j = i;
        while (j + 1 < days.length && WEEK_ORDER.indexOf(days[j + 1]) === WEEK_ORDER.indexOf(days[j]) + 1) j++;
        out.push(j > i ? WEEKDAY_SHORT[days[i]] + "–" + WEEKDAY_SHORT[days[j]] : WEEKDAY_SHORT[days[i]]);
        i = j + 1;
      }
      return out.join(", ");
    }
    var lunch = Number(ws.lunchMin) > 0
      ? " · almoço " + fmtHM(Number(ws.lunchMin)) + (parseHM(ws.lunchFrom) != null && parseHM(ws.lunchTo) != null ? " (" + ws.lunchFrom + "–" + ws.lunchTo + ")" : "")
      : "";
    return groups.map(function (g) {
      var sc = scheduleFor(employee, nextDateWithWeekday(g.days[0]));
      return daysLabel(g.days) + " · " + g.start + "–" + g.end + lunch + (sc ? " · " + fmtHM(sc.expectedMin) + "/dia" : "");
    }).join(" | ");
  }
  // Uma data qualquer (ISO) cujo dia da semana seja `wd` — só para reaproveitar scheduleFor.
  function nextDateWithWeekday(wd) {
    var d = new Date(2024, 0, 7); // 07/01/2024 = domingo
    d.setDate(d.getDate() + wd);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  // Formata minutos como "7h30" (ou "-1h15" para saldo negativo).
  function fmtHM(min) {
    var n = Math.round(Number(min) || 0);
    var neg = n < 0;
    var abs = Math.abs(n);
    var h = Math.floor(abs / 60), m = abs % 60;
    return (neg ? "-" : "") + h + "h" + String(m).padStart(2, "0");
  }

  function entriesByDate(entries) {
    var map = {};
    entries.forEach(function (t) {
      if (!map[t.date]) map[t.date] = [];
      map[t.date].push(t);
    });
    return map;
  }

  // Resumo de um único dia a partir dos registros (já filtrados) daquele dia.
  function computeDay(date, dayEntries, employee) {
    var occurrence = dayEntries.find(function (t) { return isOccurrenceType(t.type); }) || null;
    var sc = scheduleFor(employee, date);
    var expectedMin = sc ? sc.expectedMin : dailyExpectedMin(employee, date);
    var punches = {};
    dayEntries.filter(function (t) { return isPunchType(t.type); }).forEach(function (t) {
      if (!punches[t.type]) punches[t.type] = t;
    });
    // horas negativas do dia: as que saem do banco (adjustMin, negativo) e as
    // que viram desconto em folha (adjustPayMin, positivo)
    var adjustEntries = dayEntries.filter(function (t) { return isAdjustType(t.type); });
    var adjustMin = 0, adjustPayMin = 0;
    adjustEntries.forEach(function (t) {
      if (isCreditAdjust(t)) adjustMin += debitMinOf(t);
      else if (t.useBank === false) adjustPayMin += debitMinOf(t);
      else adjustMin -= debitMinOf(t);
    });

    var result = {
      date: date,
      entrada: punches.entrada || null,
      saidaAlmoco: punches.saida_almoco || null,
      voltaAlmoco: punches.volta_almoco || null,
      saida: punches.saida || null,
      occurrence: occurrence,
      schedule: sc,
      expectedMin: expectedMin,
      lunchMinActual: null,
      lunchAssumed: false,
      workedMin: null,
      extraMin: 0,
      missingMin: 0,
      saldoMin: 0,
      earlyLeave: null,
      earlyLeaveMin: 0,
      adjustEntries: adjustEntries,
      adjustMin: adjustMin,
      adjustPayMin: adjustPayMin,
      status: "incompleto",
      statusLabel: "Incompleto"
    };

    if (occurrence) {
      result.status = occurrence.type;
      result.statusLabel = (OCCURRENCE_KINDS[occurrence.type] || {}).label || "Ocorrência";
      result.unpaidMin = (OCCURRENCE_KINDS[occurrence.type] || {}).unpaid ? expectedMin : 0;
      return result;
    }

    if (result.entrada && result.saida) {
      var inTs = new Date(result.entrada.timestamp).getTime();
      var outTs = new Date(result.saida.timestamp).getTime();
      var rawMs = outTs - inTs;
      var tolIn = false, tolOut = false;
      if (sc && sc.working) {
        var dayStartMs = new Date(date + "T00:00:00").getTime();
        var schedIn = dayStartMs + sc.startMin * 60000, schedOut = dayStartMs + sc.endMin * 60000;
        var devIn = Math.round((inTs - schedIn) / 60000), devOut = Math.round((outTs - schedOut) / 60000);
        if (devIn !== 0 && Math.abs(devIn) <= PUNCH_TOLERANCE_MIN) { inTs = schedIn; tolIn = true; }
        if (devOut !== 0 && Math.abs(devOut) <= PUNCH_TOLERANCE_MIN) { outTs = schedOut; tolOut = true; }
      }
      result.entradaTolerada = tolIn;
      result.saidaTolerada = tolOut;
      var workedMs = outTs - inTs;
      var rawWorkedMs = rawMs;
      if (result.saidaAlmoco && result.voltaAlmoco) {
        var almocoMs = new Date(result.voltaAlmoco.timestamp).getTime() - new Date(result.saidaAlmoco.timestamp).getTime();
        workedMs -= Math.max(0, almocoMs);
        rawWorkedMs -= Math.max(0, almocoMs);
        result.lunchMinActual = Math.max(0, Math.round(almocoMs / 60000));
      } else if (sc && sc.working && sc.lunchMin > 0) {
        // Com horário fixo e sem as batidas do almoço: desconta o intervalo
        // previsto (senão o dia contaria o almoço como trabalhado) e avisa.
        workedMs -= sc.lunchMin * 60000;
        rawWorkedMs -= sc.lunchMin * 60000;
        result.lunchMinActual = sc.lunchMin;
        result.lunchAssumed = true;
      }
      var workedMin = Math.max(0, Math.round(workedMs / 60000));
      result.workedMin = workedMin;
      result.workedRawMin = Math.max(0, Math.round(rawWorkedMs / 60000));
      // Saída antecipada justificada: "pendente" e "abonada" neutralizam o trecho
      // que faltou; "recusada" (ou sem justificativa) conta normal.
      var el = result.saida && result.saida.earlyLeave;
      var early = 0;
      if (el && !tolOut && (el.status === "pendente" || el.status === "abonada")) early = earlyMinutes(employee, date, result.saida.timestamp);
      result.earlyLeave = el ? { status: el.status, claimedAuthorized: !!el.claimedAuthorized, reason: el.reason || "", min: earlyMinutes(employee, date, result.saida.timestamp) } : null;
      result.earlyLeaveMin = early;
      var effective = workedMin + early;
      result.extraMin = Math.max(0, effective - expectedMin);
      result.missingMin = Math.max(0, expectedMin - effective);
      result.saldoMin = effective - expectedMin;
      result.status = "completo";
      result.statusLabel = "Completo";
    } else if (result.entrada && !result.saida) {
      result.status = "em_andamento";
      result.statusLabel = "Em andamento";
    } else if (dayEntries.length > adjustEntries.length) {
      result.status = "incompleto";
      result.statusLabel = "Incompleto";
    } else if (adjustEntries.length) {
      result.status = "ajuste";
      var nCred = adjustEntries.filter(isCreditAdjust).length;
      result.statusLabel = nCred === adjustEntries.length ? CREDIT_LABEL : (nCred === 0 ? ADJUST_LABEL : "Ajuste de saldo");
    }
    return result;
  }

  // Espelho de ponto de um funcionário num período: um item por dia com
  // algum registro (batida ou ocorrência), mais os totais do período.
  // `allEntries`, se informado, evita repetir DB.all("timeClockEntries")
  // quando o chamador já tem a lista (ex.: montando o espelho de vários
  // funcionários de uma vez).
  function isoOf(dt) { return dt.getFullYear() + "-" + String(dt.getMonth() + 1).padStart(2, "0") + "-" + String(dt.getDate()).padStart(2, "0"); }

  // Linha "sem registro" de um dia sem nenhuma batida nem ocorrência — só
  // para quem tem horário fixo (ver cabeçalho do arquivo).
  function placeholderDay(date, sc, todayIso) {
    var working = sc ? sc.working : true;
    var status, label;
    if (!working) { status = "folga_semanal"; label = "Salão fechado — folga semanal"; }
    else if (date >= todayIso) { status = "aguardando"; label = "Aguardando registro"; }
    else { status = "sem_registro"; label = "Sem registro — pendente de justificativa"; }
    return {
      date: date, entrada: null, saidaAlmoco: null, voltaAlmoco: null, saida: null, occurrence: null,
      schedule: sc, expectedMin: sc ? sc.expectedMin : 0, lunchMinActual: null, lunchAssumed: false,
      workedMin: null, extraMin: 0, missingMin: 0, saldoMin: 0, earlyLeave: null, earlyLeaveMin: 0, entradaTolerada: false, saidaTolerada: false, adjustEntries: [], adjustMin: 0, adjustPayMin: 0, status: status, statusLabel: label, placeholder: true
    };
  }

  // Espelho de ponto de um funcionário num período: um item por dia com
  // algum registro (batida ou ocorrência), mais os totais do período.
  // `allEntries`, se informado, evita repetir DB.all("timeClockEntries")
  // quando o chamador já tem a lista (ex.: montando o espelho de vários
  // funcionários de uma vez).
  // `opts.fillDays` (padrão: true só para quem tem horário fixo) inclui
  // também os dias SEM registro — do primeiro registro do funcionário até
  // hoje (ou o fim do período, o que vier primeiro) — como "folga semanal"
  // ou "sem registro". `opts.today` existe só para teste.
  function espelho(employeeId, startDate, endDate, employee, allEntries, opts) {
    var source = allEntries || DB.all("timeClockEntries");
    var mine = source.filter(function (t) {
      return t.employeeId === employeeId && (!startDate || t.date >= startDate) && (!endDate || t.date <= endDate);
    });
    var byDate = entriesByDate(mine);
    var dates = Object.keys(byDate).sort();
    var days = dates.map(function (d) { return computeDay(d, byDate[d], employee); });

    var fill = opts && opts.fillDays != null ? !!opts.fillDays : hasSchedule(employee);
    if (fill && startDate && endDate) {
      var firstDate = null;
      source.forEach(function (t) {
        if (t.employeeId === employeeId && t.date && (firstDate === null || t.date < firstDate)) firstDate = t.date;
      });
      if (firstDate) {
        var todayIso = (opts && opts.today) || isoOf(new Date());
        var from = startDate > firstDate ? startDate : firstDate;
        var to = endDate < todayIso ? endDate : todayIso;
        var cursor = new Date(from + "T00:00:00");
        var stop = new Date(to + "T00:00:00");
        // evita laço gigante se alguém passar um período absurdo (ex.: 10 anos)
        for (var guard = 0; cursor <= stop && guard < 800; guard++) {
          var iso = isoOf(cursor);
          if (!byDate[iso]) days.push(placeholderDay(iso, scheduleFor(employee, iso), todayIso));
          cursor.setDate(cursor.getDate() + 1);
        }
      }
    }
    days.sort(function (a, b) { return b.date.localeCompare(a.date); }); // mais recente primeiro

    var totals = days.reduce(function (acc, d) {
      if (d.workedMin != null) acc.workedMin += d.workedMin;
      acc.extraMin += d.extraMin;
      acc.missingMin += d.missingMin;
      if (d.status === "completo") acc.saldoMin += d.saldoMin;
      // horas negativas que saem do banco entram no saldo (mesmo em dia sem batida/com ocorrência)
      acc.saldoMin += d.adjustMin || 0;
      acc.adjustMin += d.adjustMin || 0;
      acc.adjustPayMin += d.adjustPayMin || 0;
      acc.unpaidMin += d.unpaidMin || 0;
      if (d.status === "folga_semanal") acc.folgaDays++;
      if (d.status === "sem_registro") acc.pendingDays++;
      return acc;
    }, { workedMin: 0, extraMin: 0, missingMin: 0, saldoMin: 0, adjustMin: 0, adjustPayMin: 0, unpaidMin: 0, folgaDays: 0, pendingDays: 0 });
    return { days: days, totals: totals };
  }

  // Saldo do dia no banco de horas, já com as horas negativas que saíram do
  // banco. `show` = tem algo para mostrar (dia com batidas completas ou com
  // horas negativas lançadas).
  function dayBank(d) {
    var punch = d.workedMin != null ? d.saldoMin : 0;
    var adj = d.adjustMin || 0;
    return { min: punch + adj, show: d.workedMin != null || adj !== 0, adjustMin: adj, adjustPayMin: d.adjustPayMin || 0 };
  }

  // Selo da saída antecipada de um dia (ou null): { label, badge, status, min, reason }.
  function earlyLeaveMeta(d) {
    if (!d || !d.earlyLeave) return null;
    var m = EARLY_LABELS[d.earlyLeave.status];
    if (!m) return null;
    return { label: m.label, badge: m.badge, status: d.earlyLeave.status, min: d.earlyLeave.min, reason: d.earlyLeave.reason, claimedAuthorized: d.earlyLeave.claimedAuthorized };
  }

  // Intervalo (datas ISO) do mês de `ref` (Date ou "yyyy-mm-dd"; padrão hoje).
  function monthRange(ref) {
    var d = typeof ref === "string" ? new Date(ref + "T00:00:00") : (ref instanceof Date ? ref : new Date());
    var y = d.getFullYear(), m = d.getMonth();
    var start = new Date(y, m, 1);
    var end = new Date(y, m + 1, 0);
    function iso(dt) { return dt.getFullYear() + "-" + String(dt.getMonth() + 1).padStart(2, "0") + "-" + String(dt.getDate()).padStart(2, "0"); }
    return { start: iso(start), end: iso(end), label: start.toLocaleDateString("pt-BR", { month: "long", year: "numeric" }) };
  }

  global.PontoCalc = {
    PUNCH_TYPES: PUNCH_TYPES,
    PUNCH_LABELS: PUNCH_LABELS,
    OCCURRENCE_KINDS: OCCURRENCE_KINDS,
    isPunchType: isPunchType,
    isOccurrenceType: isOccurrenceType,
    EARLY_TOLERANCE_MIN: EARLY_TOLERANCE_MIN,
    earlyMinutes: earlyMinutes,
    needsEarlyLeaveReason: needsEarlyLeaveReason,
    earlyLeaveMeta: earlyLeaveMeta,
    PUNCH_TOLERANCE_MIN: PUNCH_TOLERANCE_MIN,
    ADJUST_TYPE: ADJUST_TYPE,
    ADJUST_LABEL: ADJUST_LABEL,
    isAdjustType: isAdjustType,
    isCreditAdjust: isCreditAdjust,
    adjustLabelOf: adjustLabelOf,
    CREDIT_LABEL: CREDIT_LABEL,
    debitMinOf: debitMinOf,
    dayBank: dayBank,
    dailyExpectedMin: dailyExpectedMin,
    WEEKDAY_NAMES: WEEKDAY_NAMES,
    WEEKDAY_SHORT: WEEKDAY_SHORT,
    WEEK_ORDER: WEEK_ORDER,
    parseHM: parseHM,
    fmtClock: fmtClock,
    hasSchedule: hasSchedule,
    scheduleFor: scheduleFor,
    scheduleSourceFor: scheduleSourceFor,
    currentScheduleFrom: currentScheduleFrom,
    weeklyExpectedMin: weeklyExpectedMin,
    scheduleSummaryForRange: scheduleSummaryForRange,
    nightMinutes: nightMinutes,
    isWorkingDay: isWorkingDay,
    scheduleSummary: scheduleSummary,
    fmtHM: fmtHM,
    computeDay: computeDay,
    espelho: espelho,
    monthRange: monthRange
  };
})(window);
