/* ============================================================
   Teste — Concluir Atendimento / Fechar Conta (16/12/2026):
   - pagar com 2 ou mais formas (ex.: 2 cartões, cartão + Pix): um lançamento
     de receita por forma, com parcelas, maquininha e quem paga a taxa;
   - "Taxa da maquininha cobrada do cliente" virou caixa de marcar, em
     qualquer pagamento com taxa;
   - maquininha do dia da semana já vem escolhida; Pix tem taxa na PagBank;
   - % do insumo para o profissional vem do cadastro (ex.: Francisco 60%).
   Uso: node test/agenda-pagamento-dividido.test.js
   ============================================================ */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m, det) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m + (det !== undefined ? " — " + JSON.stringify(det) : "")); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Pagamento em mais de uma forma / taxa do cliente ===");

function pad(n) { return String(n).padStart(2, "0"); }
const now = new Date();
const TODAY = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
const PAG = { id: "pag", name: "PagBank", active: true, feeDebitPercent: 2.39, feeCreditPercent: 4.46, feePixPercent: 0.99, installmentFeesCredit: { "2": 3.46, "3": 3.46 } };
const INF = { id: "inf", name: "InfinitePay", active: true, feeDebitPercent: 1.975, feeCreditPercent: 4.03, feePixPercent: 0, installmentFeesCredit: { "2": 5.93, "3": 6.66 } };
const GET = { id: "get", name: "Getnet", active: false, feeDebitPercent: 0.8, feeCreditPercent: 3.34 };
const allDaysPag = {}; for (let i = 0; i < 7; i++) allDaysPag[String(i)] = "pag";

function boot() {
  const store = {
    employees: [{ id: "fra", name: "Francisco", role: "Cabeleireiro(a)", status: "ativo", performsServices: true, commissionRate: 60, consumoSharePercent: 60 },
      { id: "ana", name: "Ana", role: "Manicure", status: "ativo", performsServices: true, commissionRate: 50 }],
    clients: [{ id: "c1", name: "Cliente Um", phone: "(11) 90000-0000" }],
    services: [{ id: "s1", name: "Corte", group: "Cabelo", price: 300, durationMin: 60, categoryId: "catServ" }, { id: "s2", name: "Unha", group: "Mãos", price: 100, durationMin: 60, categoryId: "catServ" }],
    categories: [{ id: "catServ", name: "Serviços - Cabelo" }],
    costCenters: [{ id: "cco", key: "operacional" }],
    cardMachines: [PAG, INF, GET],
    appointments: [
      { id: "a1", clientId: "c1", serviceId: "s1", employeeId: "fra", price: 300, date: TODAY, time: "10:00", status: "agendado" },
      { id: "g1", clientId: "c1", serviceId: "s1", employeeId: "fra", price: 300, date: TODAY, time: "15:00", status: "agendado" },
      { id: "g2", clientId: "c1", serviceId: "s2", employeeId: "ana", price: 100, date: TODAY, time: "15:00", status: "agendado" }
    ],
    transactions: [], approvals: [], occurrences: [], users: [], products: [], productConsumptions: []
  };
  const settings = { cardMachineSchedule: { from: "2020-01-01", days: allDaysPag } };
  const html = fs.readFileSync(path.join(root, "agenda.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/agenda.html", pretendToBeVisual: true });
  const w = dom.window;
  let seq = 0;
  const T = t => store[t] || (store[t] = []);
  w.DB = {
    ready: Promise.resolve(), all: t => T(t).slice(), get: (t, id) => T(t).find(x => x.id === id) || null,
    find: (t, fn) => T(t).filter(fn), findOne: (t, fn) => T(t).find(fn) || null,
    insert: (t, rec) => { const r = Object.assign({ id: "n" + (++seq) }, rec); T(t).push(r); return r; },
    update: (t, id, p) => Object.assign(T(t).find(x => x.id === id) || {}, p),
    remove: () => true, removeWhere: () => {},
    mergeRecordUpdate: (t, id, fn) => { const r = T(t).find(x => x.id === id); return Object.assign(r, fn(r)); },
    mergeFieldUpdate: (t, id, f, fn) => { const r = T(t).find(x => x.id === id); if (r) r[f] = fn(r[f]); }, batch: fn => fn(),
    fetchFresh: (t, id) => Promise.resolve(T(t).find(x => x.id === id) || null),
    hasRemote: () => true, uid: p => p + (++seq), nowISO: () => new Date().toISOString(),
    getSettings: () => settings, getRoles: () => [],
    getPaymentMethods: () => [{ name: "Cartão de Crédito" }, { name: "Cartão de Débito" }, { name: "Pix" }, { name: "Dinheiro" }, { name: "Parceria", isParceria: true }],
    getTreatmentPackages: () => [], getAttachmentFull: () => Promise.resolve(null), log: () => {}
  };
  w.CurrentUser = { get: () => ({ id: "u1", role: "Administrador", firstName: "João", lastName: "Master" }) };
  w.Layout = { init() {}, render() {} };
  const errors = [];
  w.addEventListener("error", e => errors.push(e.message));
  ["utils.js", "name-combo.js", "approvals.js", "consumo.js"].forEach(f => w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")));
  w.Toast.show = () => {};
  try { w.eval(fs.readFileSync(path.join(root, "assets", "js", "agenda.js"), "utf8")); } catch (e) { errors.push("load: " + e.message); }
  return { w, d: w.document, store, errors };
}
function fire(el, ev) { el.dispatchEvent(new el.ownerDocument.defaultView.Event(ev, { bubbles: true })); }
function setMoney(el, v) { el.value = v; fire(el, "input"); }
async function openConclude(t, id, which) {
  t.d.querySelector('[data-view="geral"]').click();
  t.d.querySelector('[data-conclude="' + id + '"]').click();
  await wait(20);
  const ch = t.d.querySelector(which === "group" ? "#cc-choice-group" : "#cc-choice-single");
  if (ch) { ch.click(); await wait(20); }
  return t.d.querySelector("#active-modal-overlay");
}

(async function () {
  // ---------- Concluir Atendimento: crédito 3x + Pix ----------
  {
    const t = boot();
    await wait(80);
    ok(t.errors.length === 0, "carrega sem erro", t.errors);
    const box = await openConclude(t, "a1");
    ok(!!box.querySelector("#cc-split-on"), "opção 'Pagar com mais de uma forma'");
    const pay = box.querySelector("#cc-pay");
    pay.value = "Cartão de Débito"; fire(pay, "change");
    ok(box.querySelector("#cc-machine").value === "pag", "maquininha do dia já vem escolhida (PagBank)");
    ok(!Array.from(box.querySelectorAll("#cc-machine option")).some(o => o.value === "get"), "Getnet inativa não aparece");
    const payer = box.querySelector("#cc-payer");
    ok(payer && payer.type === "checkbox" && box.querySelector("#cc-payer-field").style.display !== "none", "débito: caixa 'Taxa cobrada do cliente' aparece");
    pay.value = "Pix"; fire(pay, "change");
    ok(box.querySelector("#cc-fee-breakdown").style.display !== "none" && /0\.99%/.test(box.querySelector("#cc-fee-rate").textContent), "Pix na PagBank mostra taxa 0,99%");
    pay.value = "Cartão de Crédito"; fire(pay, "change");
    const inst = box.querySelector("#cc-installments"); inst.value = "3"; fire(inst, "change");
    // divide: crédito 3x (200, cliente paga a taxa) + Pix 100
    payer.checked = true; fire(payer, "change");
    const on = box.querySelector("#cc-split-on"); on.checked = true; fire(on, "change");
    const row = box.querySelector(".split-row");
    ok(!!row, "abre uma linha de outra forma");
    const rm = row.querySelector(".sp-method"); rm.value = "Pix"; fire(rm, "change");
    setMoney(row.querySelector(".sp-amount"), "100,00");
    ok(row.querySelector(".sp-mach").value === "pag" && /0\.99%/.test(row.querySelector(".sp-fee").textContent), "linha extra: Pix na PagBank com taxa", row.querySelector(".sp-fee").textContent);
    ok(/200,00/.test(box.querySelector("#cc-split-main").textContent), "mostra o restante na primeira forma (R$ 200,00)", box.querySelector("#cc-split-main").textContent);
    // insumo: % padrão do cadastro
    box.querySelector("#cc-add-insumo").click();
    ok(box.querySelector(".ir-pct").value === "60", "insumo já vem com 60% (cadastro do Francisco)", box.querySelector(".ir-pct").value);
    box.querySelector(".ir-remove").click();
    box.querySelector("#cc-save").click();
    await wait(60);
    const rec = t.store.transactions.filter(x => x.appointmentId === "a1" && x.type === "receita");
    ok(rec.length === 2, "dois lançamentos de receita", rec);
    const cr = rec.find(x => x.paymentMethod === "Cartão de Crédito"), px = rec.find(x => x.paymentMethod === "Pix");
    ok(cr && cr.amount === 200 && cr.installments === 3 && cr.cardMachineId === "pag" && cr.feePaidBy === "cliente", "crédito 3x de 200, PagBank, taxa do cliente", cr);
    ok(px && px.amount === 100 && px.cardMachineId === "pag" && !px.feePaidBy && /pagamento 2 de 2/.test(px.description), "Pix 100 na PagBank, taxa do salão", px);
    const a = t.store.appointments.find(x => x.id === "a1");
    ok(a.status === "concluido" && a.price === 300 && a.paymentSplit && a.paymentSplit.length === 2, "atendimento guarda a divisão do pagamento", a.paymentSplit);
    ok(t.w.Utils.machineFeeOf(cr).fee === 0 && t.w.Utils.machineFeeOf(px).fee === 0.99, "taxas: zero no crédito (cliente pagou), 0,99 no Pix");

    // ---- depois de concluído: Ajustar Taxa / Maquininha ----
    t.d.querySelector('[data-view="geral"]').click();
    t.d.querySelector('[data-edit="a1"]').click();
    await wait(20);
    const ed = t.d.querySelector("#active-modal-overlay");
    const adj = ed.querySelector("#am-adjust-fee");
    ok(!!adj, "atendimento concluído tem o botão 'Ajustar Taxa / Maquininha' (master)");
    adj.click();
    await wait(20);
    const af = t.d.querySelector("#active-modal-overlay");
    const rowsAf = af.querySelectorAll(".af-row");
    ok(rowsAf.length === 2, "lista os 2 pagamentos do atendimento");
    const pixRow = Array.from(rowsAf).find(r => r.querySelector(".af-method").value === "Pix");
    ok(/0,99%/.test(pixRow.querySelector(".af-fee").textContent), "mostra a taxa atual do Pix", pixRow.querySelector(".af-fee").textContent);
    const chk = pixRow.querySelector(".af-payer"); chk.checked = true; fire(chk, "change");
    ok(/cobrada do cliente/.test(pixRow.querySelector(".af-fee").textContent), "marcar mostra 'cobrada do cliente'");
    af.querySelector("#af-save").click();
    await wait(30);
    ok(px.feePaidBy === "cliente" && px.amount === 100 && px.paymentMethod === "Pix", "Pix passa a ter a taxa cobrada do cliente; valor não muda", px);
    ok(t.w.Utils.machineFeeOf(px).fee === 0, "taxa do salão some");
  }

  // ---------- não-master não vê o ajuste ----------
  {
    const t = boot();
    t.store.appointments[0].status = "concluido";
    t.w.CurrentUser.get = () => ({ id: "u2", role: "Recepcionista", firstName: "Rita", lastName: "R" });
    await wait(80);
    t.d.querySelector('[data-view="geral"]').click();
    t.d.querySelector('[data-edit="a1"]').click();
    await wait(20);
    ok(!t.d.querySelector("#active-modal-overlay #am-adjust-fee"), "recepção não vê o botão de ajuste em atendimento concluído");
  }

  // ---------- validação: outras formas maiores que o total ----------
  {
    const t = boot();
    await wait(80);
    const box = await openConclude(t, "a1");
    const on = box.querySelector("#cc-split-on"); on.checked = true; fire(on, "change");
    setMoney(box.querySelector(".split-row .sp-amount"), "400,00");
    ok(/mais que o total/.test(box.querySelector("#cc-split-main").textContent), "avisa quando passa do total");
    box.querySelector("#cc-save").click();
    await wait(40);
    ok(t.store.appointments.find(x => x.id === "a1").status === "agendado" && !t.store.transactions.length, "não conclui com valor maior que o total");
  }

  // ---------- Fechar Conta: forma extra dividida entre os atendimentos ----------
  {
    const t = boot();
    await wait(80);
    const box = await openConclude(t, "g1", "group");
    ok(!!box.querySelector("#ccg-split-on"), "Fechar Conta também tem a opção");
    const pay = box.querySelector("#ccg-pay"); pay.value = "Pix"; fire(pay, "change");
    const on = box.querySelector("#ccg-split-on"); on.checked = true; fire(on, "change");
    const row = box.querySelector(".split-row");
    const rm = row.querySelector(".sp-method"); rm.value = "Cartão de Débito"; fire(rm, "change");
    setMoney(row.querySelector(".sp-amount"), "350,00");
    box.querySelector("#ccg-save").click();
    await wait(60);
    const rec = t.store.transactions.filter(x => x.type === "receita");
    const sum = (id, pm) => rec.filter(x => x.appointmentId === id && x.paymentMethod === pm).reduce((s, x) => s + x.amount, 0);
    // total 700 (300+300+100); débito 350 dividido na proporção 300/300/100
    ok(Math.abs(sum("a1", "Cartão de Débito") - 150) < 0.01 && Math.abs(sum("g1", "Cartão de Débito") - 150) < 0.01 && Math.abs(sum("g2", "Cartão de Débito") - 50) < 0.01, "débito dividido proporcionalmente (150/150/50)", rec.map(x => [x.appointmentId, x.paymentMethod, x.amount]));
    ok(Math.abs(sum("a1", "Pix") - 150) < 0.01 && Math.abs(sum("g2", "Pix") - 50) < 0.01, "restante em Pix em cada atendimento");
    ok(Math.abs(rec.reduce((s, x) => s + x.amount, 0) - 700) < 0.01, "total lançado bate com o cobrado (700)");
  }

  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
