/* ============================================================
   Teste automatizado — escala 5x2 (Decreto 13.173/2026), histórico de
   jornada, relatório mensal para a contabilidade e folha de ponto no
   papel timbrado.

   Pedido do usuário (14/12/2026), resumido: atualizar a carga horária das
   meninas pelos termos aditivos (terça a sábado, 10:00–12:00 e
   13:00–19:00, 40h semanais, a partir de 16/12/2026); criar um botão que
   gere todo mês, em papel timbrado, o relatório que o DP da contabilidade
   pede (horas extras, adicional noturno, faltas, suspensão, desconto de
   DSR, vales etc.); banco de horas com controle mensal e ciência da
   funcionária; enviar a folha de ponto fechada para elas assinarem.

   Uso: node test/jornada-5x2-contabilidade.test.js
   ============================================================ */
"use strict";
const fs = require("fs"), path = require("path"), vm = require("vm");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
function eq(a, b, m) { ok(a === b, m + " (esperado " + JSON.stringify(b) + ", veio " + JSON.stringify(a) + ")"); }

// ---------------- PontoCalc puro ----------------
const sb = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, "assets", "js", "ponto-calc.js"), "utf8"), sb);
const PC = sb.window.PontoCalc;

function days(start, end) { const d = { 0: null, 1: null }; [2, 3, 4, 5, 6].forEach(k => { d[k] = { start, end }; }); return d; }
const OLD = { days: days("09:40", "19:00"), lunchMin: 60, lunchFrom: "12:00", lunchTo: "13:00" };
const NEW = { days: days("10:00", "19:00"), lunchMin: 60, lunchFrom: "12:00", lunchTo: "13:00" };
const LUIZA = { id: "e1", name: "Luiza Morais", status: "ativo", baseSalary: 1800, workSchedule: NEW, dailyWorkHours: 8,
  workScheduleHistory: [{ until: "2026-12-15", workSchedule: OLD, dailyWorkHours: 8.33 }] };

function ts(dateIso, hhmm) { const [y, m, d] = dateIso.split("-").map(Number); const [h, mi] = hhmm.split(":").map(Number); return new Date(y, m - 1, d, h, mi, 0).toISOString(); }
let seq = 0;
function punch(emp, date, type, hhmm) { return { id: "t" + (++seq), employeeId: emp.id, date, type, timestamp: ts(date, hhmm) }; }
function day(emp, date, a, b, c, d) { return [punch(emp, date, "entrada", a), punch(emp, date, "saida_almoco", b), punch(emp, date, "volta_almoco", c), punch(emp, date, "saida", d)]; }

console.log("=== Escala 5x2 · histórico de jornada · relatório da contabilidade ===");

// 1) histórico: 15/12 (ter) usa a jornada antiga, 16/12 (qua) a nova
const sc15 = PC.scheduleFor(LUIZA, "2026-12-15"), sc16 = PC.scheduleFor(LUIZA, "2026-12-16");
eq(sc15.startMin, 580, "15/12 ainda é 09:40 (jornada antiga)");
eq(sc15.expectedMin, 500, "15/12: 8h20 previstas");
eq(sc16.startMin, 600, "16/12 já é 10:00 (termo aditivo)");
eq(sc16.expectedMin, 480, "16/12: 8h previstas");
eq(PC.scheduleFor(LUIZA, "2026-12-14").working, false, "segunda continua folga");
eq(PC.weeklyExpectedMin(LUIZA, "2026-12-31"), 2400, "40h semanais a partir de 16/12");
eq(PC.weeklyExpectedMin(LUIZA, "2026-11-30"), 2500, "41h40 na jornada antiga");
eq(PC.currentScheduleFrom(LUIZA), "2026-12-16", "jornada atual vale desde 16/12");
ok(/Ter–Sáb · 10:00–19:00/.test(PC.scheduleSummary(LUIZA)), "resumo mostra a jornada atual: " + PC.scheduleSummary(LUIZA));
const rs = PC.scheduleSummaryForRange(LUIZA, "2026-12-01", "2026-12-31");
ok(/até 15\/12: .*09:40–19:00/.test(rs) && /a partir de 16\/12: .*10:00–19:00/.test(rs), "dezembro mostra as duas jornadas: " + rs);
ok(!/até/.test(PC.scheduleSummaryForRange(LUIZA, "2027-01-01", "2027-01-31")), "janeiro só a nova");

// 2) o mesmo horário batido conta diferente antes e depois da mudança
const e1 = [].concat(day(LUIZA, "2026-12-15", "09:40", "12:00", "13:00", "19:00"), day(LUIZA, "2026-12-16", "09:40", "12:00", "13:00", "19:00"));
const m = PC.espelho("e1", "2026-12-15", "2026-12-16", LUIZA, e1, { fillDays: false });
const d15 = m.days.find(d => d.date === "2026-12-15"), d16 = m.days.find(d => d.date === "2026-12-16");
eq(d15.saldoMin, 0, "15/12 09:40–19:00: saldo zero (jornada antiga)");
eq(d16.saldoMin, 20, "16/12 09:40–19:00: +20 min (entrou 20 min antes das 10:00)");

// 3) falta injustificada e suspensão: dia neutro no banco, horas viram desconto em folha
const occ = [
  { id: "o1", employeeId: "e1", date: "2026-12-17", type: "falta_injustificada", note: "faltou sem avisar" },
  { id: "o2", employeeId: "e1", date: "2026-12-18", type: "suspensao", note: "suspensão" }
];
const m2 = PC.espelho("e1", "2026-12-17", "2026-12-18", LUIZA, occ, { fillDays: false });
eq(m2.totals.saldoMin, 0, "falta/suspensão não mexem no banco de horas");
eq(m2.totals.unpaidMin, 960, "2 dias × 8h viram desconto em folha");
ok(PC.OCCURRENCE_KINDS.falta_injustificada.managerOnly && PC.OCCURRENCE_KINDS.suspensao.managerOnly, "novos tipos são só da gestão");

// 4) adicional noturno
const night = PC.computeDay("2026-12-19", [punch(LUIZA, "2026-12-19", "entrada", "15:00"), punch(LUIZA, "2026-12-19", "saida", "23:30")], LUIZA);
eq(PC.nightMinutes(night), 90, "saída 23:30: 1h30 no horário noturno");
eq(PC.nightMinutes(d16), 0, "dia normal: zero noturno");

// 5) folha-calc: divisor 200
const fcSb = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, "assets", "js", "folha-calc.js"), "utf8"), fcSb);
const FC = fcSb.window.FolhaCalc;
const s220 = FC.computePayslip({ monthKey: "2026-11", baseSalary: 2000, hoursDiscountMin: 600 });
const s200 = FC.computePayslip({ monthKey: "2026-12", baseSalary: 2000, hoursDiscountMin: 600, monthlyHours: 200 });
const disc = s => (s.deductions.find(x => x.num === 14) || {}).amount;
eq(disc(s220), 90.91, "10h a descontar ÷ 220 = R$ 90,91 (como antes)");
eq(disc(s200), 100, "10h a descontar ÷ 200 = R$ 100,00 (40h semanais)");

(async function () {
  // ---------------- Tela: Folha de Pagamento + Relatório ----------------
  const html = fs.readFileSync(path.join(root, "folha-pagamento.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  ok(/id="btn-fp-contabil"/.test(fs.readFileSync(path.join(root, "folha-pagamento.html"), "utf8")) && /relatorio-contabil\.js/.test(fs.readFileSync(path.join(root, "folha-pagamento.html"), "utf8")), "botão e script do relatório na Folha de Pagamento");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/folha-pagamento.html" });
  const w = dom.window;
  const VIT = { id: "e2", name: "Vitória Rodrigues", role: "Cabeleireira", status: "ativo", baseSalary: 1621, workSchedule: NEW, dailyWorkHours: 8,
    workScheduleHistory: [{ until: "2026-12-15", workSchedule: { days: days("09:30", "19:00"), lunchMin: 60 }, dailyWorkHours: 8.5 }] };
  const store = {
    employees: [LUIZA, VIT],
    transactions: [{ id: "v1", type: "despesa", employeeId: "e2", description: "Vale", amount: 300, date: "2026-11-10", status: "pago", categoryId: "c1" }],
    categories: [{ id: "c1", name: "Salários" }],
    timeClockEntries: [].concat(
      day(VIT, "2026-11-03", "09:30", "13:00", "14:00", "19:30"),     // +30 min
      day(VIT, "2026-11-04", "09:30", "13:00", "14:00", "22:40"),     // noturno 40 min
      [{ id: "f1", employeeId: "e2", date: "2026-11-05", type: "falta_injustificada" },
       { id: "f2", employeeId: "e2", date: "2026-11-06", type: "falta_injustificada" },
       { id: "f3", employeeId: "e2", date: "2026-11-12", type: "falta_injustificada" },
       { id: "s1", employeeId: "e2", date: "2026-11-18", type: "suspensao" },
       { id: "a1", employeeId: "e2", date: "2026-11-20", type: "atestado" }]
    ),
    timeSheets: []
  };
  const settings = {};
  const logs = [], pdf = { texts: [], saved: [] };
  w.DB = {
    ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
    update: (t, id, p) => Object.assign(store[t].find(x => x.id === id), p),
    getSettings: () => settings,
    mergeSettingsField: (f, fn) => { settings[f] = fn(settings[f]); return settings; },
    log: (a, b) => logs.push(a + ": " + b)
  };
  w.CurrentUser = { get: () => ({ id: "u", role: "Administrador", firstName: "João", lastName: "Pujol" }) };
  w.ComissoesCalc = { rowsForRange: () => [{ employee: VIT, devido: 412.5, pago: 0 }] };
  w.fetch = () => Promise.reject(new Error("offline"));
  w.jspdf = { jsPDF: function () {
    let pages = 1;
    const d = { internal: { pageSize: { getWidth: () => 595, getHeight: () => 842 } } };
    ["setFont", "setFontSize", "setLineWidth", "line", "rect", "setDrawColor", "setFillColor", "setTextColor", "addImage", "setPage"].forEach(n => d[n] = function () {});
    d.addPage = () => { pages++; };
    d.getNumberOfPages = () => pages;
    d.splitTextToSize = t => [String(t)];
    d.text = t => { (Array.isArray(t) ? t : [t]).forEach(x => pdf.texts.push(String(x))); };
    d.save = n => pdf.saved.push(n);
    return d;
  } };
  ["utils.js", "ponto-calc.js", "folha-calc.js", "folha-ponto.js", "holerite.js"].forEach(f => w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")));
  w.Toast.show = () => {};
  w.eval(fs.readFileSync(path.join(root, "assets", "js", "folha-pagamento.js"), "utf8"));
  w.eval(fs.readFileSync(path.join(root, "assets", "js", "relatorio-contabil.js"), "utf8"));
  // o DOMContentLoaded já passou no jsdom: liga o botão como a página faria
  w.document.getElementById("btn-fp-contabil").addEventListener("click", () => w.RelatorioContabil.open());
  await new Promise(r => setTimeout(r, 40));

  // divisor da folha
  eq(w.FolhaPagamentoDivisor(LUIZA, "2026-11"), 220, "novembro segue com divisor 220");
  eq(w.FolhaPagamentoDivisor(LUIZA, "2026-12"), 200, "dezembro em diante: divisor 200 (40h)");

  // cálculo automático
  const RC = w.RelatorioContabil;
  eq(RC.previousMonthKey("2026-12-01"), "2026-11", "competência padrão = mês anterior");
  const a = RC.computeAuto(VIT, "2026-11", { today: "2026-12-14" });
  eq(a.absences.join(","), "2026-11-05,2026-11-06,2026-11-12", "3 faltas injustificadas com as datas");
  eq(a.dsrWeeks.length, 2, "2 semanas com falta → 2 DSR");
  eq(a.suspension.join(","), "2026-11-18", "1 dia de suspensão");
  eq(a.justified.length, 1, "atestado aparece como abonado");
  eq(a.night, 40, "40 min de adicional noturno (22:00–22:40)");
  eq(a.vales, 300, "vale de R$ 300 do mês");
  eq(a.commission, 412.5, "comissão do mês");
  ok(a.credits >= 30 + 220, "horas excedentes do mês vão para o banco (créditos " + a.credits + ")");
  ok(a.pending.length > 0, "dias úteis sem registro aparecem como pendência");
  eq(a.bankFinal, a.bankPrevious + a.bankMonth, "saldo final = anterior + mês");

  // tela
  w.document.getElementById("btn-fp-contabil").click();
  const box = w.document.querySelector(".modal") || w.document.body;
  ok(!!w.document.getElementById("rc-month") && w.document.getElementById("rc-month").value === RC.previousMonthKey(w.Utils.todayISO()), "modal abriu na competência do mês anterior");
  w.document.getElementById("rc-month").value = "2026-11";
  w.document.getElementById("rc-month").dispatchEvent(new w.Event("change"));
  const absInput = w.document.querySelector('input[data-emp="e2"][data-key="absences"]');
  eq(absInput && absInput.value, "3", "campo de faltas já vem preenchido");
  eq(w.document.querySelector('input[data-emp="e2"][data-key="dsr"]').value, "2", "DSR preenchido");
  eq(w.document.querySelector('input[data-emp="e2"][data-key="night"]').value, "00:40", "adicional noturno em HH:MM");
  ok(/sem registro/i.test(w.document.getElementById("rc-body").textContent), "aviso de dias sem registro");
  ok(/ainda não foi fechada/.test(w.document.getElementById("rc-body").textContent), "aviso de folha de ponto não enviada");
  // ajuste manual + observação
  w.document.querySelector('input[data-emp="e2"][data-key="extraPay"]').value = "02:00";
  w.document.querySelector('input[data-emp="e2"][data-key="notes"]').value = "Suspensão conforme comunicado";
  w.document.getElementById("rc-notes").value = "Termos aditivos assinados em 16/12/2026.";
  w.document.getElementById("rc-save").click();
  eq(settings.accountingReports["2026-11"].values.e2.extraPay, 120, "ajuste manual salvo (2h extras)");
  w.document.getElementById("rc-pdf").click();
  await new Promise(r => setTimeout(r, 30));
  eq(pdf.saved[0], "contabilidade_folha_2026-11.pdf", "PDF gerado");
  const all = pdf.texts.join("\n");
  ok(/GUITART & CO LTDA/.test(all) && /61\.794\.868\/0001-03/.test(all) && /Rua Buenos Aires, 470/.test(all), "PDF no papel timbrado");
  ok(/Informações para a Folha de Pagamento/.test(all) && /Competência: Novembro de 2026/.test(all), "título e competência");
  ok(/Faltas injustificadas: 3 — 05\/11, 06\/11, 12\/11/.test(all), "faltas com datas no PDF");
  ok(/Suspensão disciplinar: 1 dia\(s\) — 18\/11/.test(all), "suspensão no PDF");
  ok(/DSR a descontar: 2/.test(all), "DSR no PDF");
  ok(/Horas extras 50% a pagar: 02:00/.test(all), "valor ajustado à mão vai para o PDF");
  ok(/Adicional noturno \(22h às 5h\): 00:40/.test(all), "adicional noturno no PDF");
  ok(/Vales \/ adiantamentos pagos no mês: R\$\s?300,00/.test(all), "vales no PDF");
  ok(/Banco de horas — saldo anterior/.test(all), "banco de horas no PDF");
  ok(/Suspensão conforme comunicado/.test(all) && /Termos aditivos assinados/.test(all), "observações no PDF");
  ok(settings.accountingReports["2026-11"].generatedBy === "João Pujol", "registro de quem gerou");
  ok(logs.some(l => /relatório para a contabilidade/.test(l)), "log de atividade");

  // ---------------- Funcionários: mudar jornada guarda o histórico ----------------
  const fhtml = fs.readFileSync(path.join(root, "funcionarios.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const fdom = new JSDOM(fhtml, { runScripts: "outside-only", url: "https://x.test/funcionarios.html" });
  const fw = fdom.window;
  const sheets = [];
  fw.DB = { ready: new Promise(() => {}), all: t => (t === "timeSheets" ? sheets : []), get: () => null, getSettings: () => ({}) };
  fw.CurrentUser = { get: () => ({ role: "Administrador" }) };
  ["utils.js", "ponto-calc.js", "funcionarios.js"].forEach(f => fw.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")));
  const SC = fw.__FuncionariosJornada.scheduleChangeFor;
  const emp = { id: "e9", workSchedule: OLD, dailyWorkHours: 8.33 };
  let r = SC(emp, { schedule: OLD, dailyWorkHours: 8.33 }, "2026-12-16");
  eq(r.changed, false, "sem mudança de jornada, nada de histórico");
  r = SC(emp, { schedule: NEW, dailyWorkHours: 8 }, "2026-12-16");
  ok(r.changed && r.history.length === 1 && r.history[0].until === "2026-12-15" && r.history[0].workSchedule === OLD, "mudança guarda a jornada antiga até 15/12");
  // segunda mudança no mesmo dia: não cria versão fantasma
  const emp2 = Object.assign({}, emp, { workSchedule: NEW, dailyWorkHours: 8, workScheduleHistory: r.history });
  const r2 = SC(emp2, { schedule: { days: days("10:00", "18:30"), lunchMin: 60 }, dailyWorkHours: 7.5 }, "2026-12-16");
  ok(r2.changed && r2.history.length === 1 && r2.history[0].workSchedule === OLD, "corrigir a nova jornada na mesma data mantém só a antiga no histórico");
  sheets.push({ employeeId: "e9", monthKey: "2026-12", status: "publicada", monthLabel: "Dezembro de 2026" });
  ok(!!SC(emp, { schedule: NEW, dailyWorkHours: 8 }, "2026-12-16").error, "não deixa mudar jornada dentro de mês com folha já enviada");

  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
