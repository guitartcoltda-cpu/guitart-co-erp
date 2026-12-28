/* Teste (28/12/2026):
   1. Clicar várias vezes em "Confirmar Conclusão"/"Fechar Conta" grava UMA receita só.
   2. Sala alugada (employee.renter): atendimento não vira receita nem comissão.
   Uso: node test/conclusao-unica-sala-alugada.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Conclusão única (trava de clique) + sala alugada ===");
const now = new Date(), pad = n => String(n).padStart(2, "0");
const TODAY = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());

function boot(mutate) {
  const store = {
    employees: [
      { id: "e1", name: "Ronaldo Prof", role: "Cabeleireiro(a)", status: "ativo", performsServices: true, commissionRate: 60 },
      { id: "eR", name: "Catarina Sala", role: "Esteticista", status: "ativo", performsServices: true, commissionRate: 100, renter: true },
      { id: "eA", name: "Assistente", role: "Assistente", status: "ativo", performsServices: true, commissionRate: 20 }
    ],
    clients: [{ id: "c1", name: "Cliente Um", phone: "(11) 90000-0000" }],
    services: [{ id: "s1", name: "Corte", group: "Cabelo", price: 210, durationMin: 60, categoryId: "catServ" }],
    categories: [{ id: "catServ", name: "Serviços", type: "receita" }, { id: "catCom", name: "Comissões", type: "despesa" }],
    costCenters: [{ id: "cco", key: "operacional" }],
    appointments: [], transactions: [], approvals: [], occurrences: [], users: [], products: [], productConsumptions: [], commissionBonuses: [], cardMachines: []
  };
  mutate(store);
  const server = {}; // o servidor só "enxerga" a gravação depois de um tempo
  const html = fs.readFileSync(path.join(root, "agenda.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/agenda.html", pretendToBeVisual: true });
  const w = dom.window; let seq = 0; const T = t => store[t] || (store[t] = []);
  T("appointments").forEach(a => server[a.id] = Object.assign({}, a));
  w.DB = {
    ready: Promise.resolve(), all: t => T(t).slice(), get: (t, id) => T(t).find(x => x.id === id) || null,
    find: (t, fn) => T(t).filter(fn), findOne: (t, fn) => T(t).find(fn) || null,
    insert: (t, rec) => { const r = Object.assign({ id: "n" + (++seq) }, rec); T(t).push(r); return r; },
    update: (t, id, p) => { const r = T(t).find(x => x.id === id); Object.assign(r, p); if (t === "appointments") setTimeout(() => server[id] = Object.assign({}, r), 200); return r; },
    remove: (t, id) => { store[t] = T(t).filter(x => x.id !== id); return true; },
    mergeFieldUpdate: () => {}, mergeRecordUpdate: () => {}, batch: fn => fn(),
    fetchFresh: (t, id) => new Promise(r => setTimeout(() => r(server[id] ? Object.assign({}, server[id]) : null), 60)),
    hasRemote: () => true, uid: p => p + (++seq), nowISO: () => new Date().toISOString(), getSettings: () => ({}), getRoles: () => [],
    getPaymentMethods: () => [{ name: "Cartão de Crédito" }, { name: "Pix" }], getTreatmentPackages: () => [], getAttachmentFull: () => Promise.resolve(null), log: () => {}
  };
  w.CurrentUser = { get: () => ({ id: "u1", role: "Administrador", firstName: "João", lastName: "Master" }) };
  w.Layout = { init() {}, render() {} };
  const errors = []; w.addEventListener("error", e => errors.push(e.message));
  ["utils.js", "name-combo.js", "approvals.js", "consumo.js"].forEach(f => w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")));
  const toasts = []; w.Toast.show = m => toasts.push(m);
  w.eval(fs.readFileSync(path.join(root, "assets", "js", "agenda.js"), "utf8"));
  return { w, d: w.document, store, toasts, errors };
}
const appt = (id, emp, time, x) => Object.assign({ id, clientId: "c1", serviceId: "s1", employeeId: emp, price: 210, date: TODAY, time, status: "agendado" }, x);
const geral = d => d.querySelector('[data-view="geral"]').click();

(async function () {
  { // 1. único: 11 cliques
    const t = boot(s => s.appointments.push(appt("a1", "e1", "16:00")));
    await wait(80); geral(t.d);
    t.d.querySelector('[data-conclude="a1"]').click();
    const btn = t.d.querySelector("#cc-save");
    for (let i = 0; i < 11; i++) { btn.click(); btn.disabled = false; await wait(4); } // força o clique mesmo se o navegador atrasar o "disabled"
    await wait(150);
    ok(t.store.transactions.length === 1 && t.store.transactions[0].amount === 210, "1a: 11 cliques = 1 receita (gravou " + t.store.transactions.length + ")");
    ok(!t.d.querySelector("#active-modal-overlay"), "1b: modal fecha");
    // segunda tentativa logo depois, com o servidor ainda atrasado
    t.store.appointments[0].status = "concluido";
    btn.disabled = false; btn.click(); await wait(100);
    ok(t.store.transactions.length === 1, "1c: clique atrasado (servidor ainda diz agendado) também não duplica");
    ok(t.errors.length === 0, "1d: sem erros " + t.errors.join("|"));
  }
  { // 2. o botão trava e avisa
    const t = boot(s => s.appointments.push(appt("a1", "e1", "16:00")));
    await wait(80); geral(t.d); t.d.querySelector('[data-conclude="a1"]').click();
    const btn = t.d.querySelector("#cc-save"); btn.click();
    ok(btn.disabled && /Gravando/.test(btn.textContent), "2a: botão trava e mostra Gravando…");
    await wait(120);
  }
  { // 3. conta conjunta
    const t = boot(s => s.appointments.push(appt("a1", "e1", "10:00"), appt("a2", "e1", "11:00", { price: 90 })));
    await wait(80); geral(t.d); t.d.querySelector('[data-conclude="a1"]').click();
    t.d.querySelector("#cc-choice-group").click();
    const btn = t.d.querySelector("#ccg-save");
    for (let i = 0; i < 8; i++) { btn.click(); btn.disabled = false; }
    await wait(150);
    ok(t.store.transactions.length === 2 && t.store.transactions.reduce((s, x) => s + x.amount, 0) === 300, "3a: Fechar Conta com 8 cliques = 1 receita por atendimento (" + t.store.transactions.length + ")");
  }
  { // 4. editar e salvar duas vezes seguidas continua livre
    const t = boot(s => s.appointments.push(appt("a1", "e1", "16:00")));
    await wait(80); geral(t.d);
    for (const h of ["16:10", "16:20"]) { t.d.querySelector('[data-edit="a1"]').click(); t.d.querySelector("#am-time").value = h; t.d.querySelector("#am-save").click(); await wait(320); }
    ok(t.store.appointments[0].time === "16:20", "4a: duas edições seguidas são gravadas (" + t.store.appointments[0].time + ")");
  }
  { // 5. conflito real continua avisando
    const t = boot(s => s.appointments.push(appt("a1", "e1", "16:00")));
    await wait(80); geral(t.d); t.d.querySelector('[data-conclude="a1"]').click();
    t.w.DB.fetchFresh = () => Promise.resolve({ id: "a1", status: "cancelado" });
    t.d.querySelector("#cc-save").click(); await wait(30);
    ok(t.store.transactions.length === 0 && t.toasts.some(m => /alterado por outra pessoa/.test(m)), "5a: cancelado por outra pessoa: nada é lançado");
  }
  { // 6. sala alugada
    const t = boot(s => s.appointments.push(appt("r1", "eR", "15:00", { price: 1200, commissionPercent: 100, assistantId: "eA", assistantCommissionPercent: 10 }), appt("a2", "e1", "16:00")));
    await wait(80); geral(t.d);
    t.d.querySelector('[data-conclude="r1"]').click();
    ok(!!t.d.querySelector("#cc-renter-box") && !t.d.querySelector("#cc-choice-group"), "6a: vai direto ao atendimento dela, com o aviso de sala alugada");
    t.d.querySelector("#cc-tip-emp").value = "50,00";
    t.d.querySelector("#cc-save").click(); await wait(120);
    const U = t.w.Utils;
    ok(t.store.appointments[0].status === "concluido" && t.store.transactions.length === 0, "6b: conclui na agenda sem nenhum lançamento financeiro");
    ok(U.commissionItems().filter(i => i.employeeId === "eR").length === 0, "6c: nenhuma comissão para a locatária, nem com 100% no atendimento");
    ok(U.commissionItems().some(i => i.employeeId === "eA" && i.amount === 120), "6d: assistente do salão continua com a comissão dela");
    t.d.querySelector('[data-conclude="a2"]').click(); t.d.querySelector("#cc-save").click(); await wait(120);
    ok(t.store.transactions.length === 1 && U.commissionItems().some(i => i.key === "am:a2" && i.amount === 126), "6e: os outros profissionais seguem iguais (receita e 60%)");
    ok(t.errors.length === 0, "6f: sem erros " + t.errors.join("|"));
  }
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
