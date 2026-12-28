/* Teste (28/12/2026) — pedidos da equipe:
   1. Novo agendamento: o campo Serviço abre VAZIO (antes vinha com o 1º serviço da lista).
   2. Lançamentos: a busca também encontra pelo VALOR ("150", "1.041,66", "1041,66", "R$ 495,97").
   Uso: node test/agenda-servico-vazio-busca-valor.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Serviço vazio no agendamento + busca por valor nos lançamentos ===");

function pad(n) { return String(n).padStart(2, "0"); }
const now = new Date();
const TODAY = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());

function fakeDB(w, store, extra) {
  let seq = 0;
  const T = t => store[t] || (store[t] = []);
  w.DB = Object.assign({
    ready: Promise.resolve(), all: t => T(t).slice(), get: (t, id) => T(t).find(x => x.id === id) || null,
    find: (t, fn) => T(t).filter(fn), findOne: (t, fn) => T(t).find(fn) || null,
    insert: (t, rec) => { const r = Object.assign({ id: "n" + (++seq) }, rec); T(t).push(r); return r; },
    update: (t, id, p) => Object.assign(T(t).find(x => x.id === id) || {}, p),
    remove: (t, id) => { store[t] = T(t).filter(x => x.id !== id); return true; },
    batch: fn => fn(), hasRemote: () => true, uid: p => p + (++seq), nowISO: () => new Date().toISOString(),
    getSettings: () => ({}), getRoles: () => [], getPaymentMethods: () => [{ name: "Pix" }],
    getTreatmentPackages: () => [], getAttachmentFull: () => Promise.resolve(null), log: () => {}
  }, extra || {});
}

(async function () {
  // ---------- 1. Agenda: Serviço vazio ----------
  {
    const store = {
      employees: [{ id: "e1", name: "Francisco Prof", role: "Cabeleireiro(a)", status: "ativo", performsServices: true, commissionRate: 40 }],
      clients: [{ id: "c1", name: "Cliente Um", phone: "(11) 90000-0000" }],
      services: [{ id: "s1", name: "Corte", group: "Cabelo", price: 100, durationMin: 60 }, { id: "s2", name: "Escova", group: "Cabelo", price: 70, durationMin: 45 }],
      categories: [], costCenters: [], appointments: [], transactions: [], approvals: [], occurrences: [], users: [], products: [], consumptions: []
    };
    const html = fs.readFileSync(path.join(root, "agenda.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
    const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/agenda.html", pretendToBeVisual: true });
    const w = dom.window, d = w.document;
    fakeDB(w, store);
    w.CurrentUser = { get: () => ({ id: "u1", role: "Administrador", firstName: "João", lastName: "Master" }) };
    w.Layout = { init() {}, render() {} };
    const errors = [];
    w.addEventListener("error", e => errors.push(e.message));
    ["utils.js", "name-combo.js", "approvals.js", "consumo.js", "agenda.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
    const toasts = []; w.Toast.show = (m, k) => toasts.push((k || "") + ":" + m);
    await wait(80);
    d.querySelector("#btn-new-appt").click();
    const box = d.querySelector("#active-modal-overlay");
    ok(box && box.querySelector("#am-service").value === "" && box.querySelector("#am-service-text").value === "", "1a: novo agendamento abre com o Serviço vazio");
    ok(box.querySelector("#am-service-text").placeholder === "Nome do serviço", "1b: mostra só a dica \"Nome do serviço\"");
    // escolher o serviço preenche valor e duração
    const txt = box.querySelector("#am-service-text");
    txt.value = "Esc"; txt.dispatchEvent(new w.Event("input", { bubbles: true }));
    const item = box.querySelector("#am-service-list .name-combo-item");
    if (item) item.dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    ok(box.querySelector("#am-service").value === "s2" && box.querySelector("#am-duration").value === "45" && /70,00/.test(box.querySelector("#am-price").value), "1c: ao escolher o serviço, entram valor e duração: " + box.querySelector("#am-price").value + " / " + box.querySelector("#am-duration").value);
    // sem serviço não salva
    txt.value = ""; txt.dispatchEvent(new w.Event("input", { bubbles: true }));
    box.querySelector("#am-service").value = "";
    box.querySelector("#am-client").value = "c1";
    box.querySelector("#am-save").click();
    await wait(20);
    ok(toasts.some(m => /Selecione o serviço/.test(m)) && store.appointments.length === 0, "1d: sem serviço não salva: " + toasts.join(" | "));
    ok(errors.length === 0, "1e: sem erros (" + errors.join(" | ") + ")");
  }

  // ---------- 2. Lançamentos: busca por valor ----------
  {
    const store = {
      categories: [{ id: "cat1", name: "Serviços - Cabelo", type: "receita" }, { id: "cat2", name: "EMPRÉSTIMOS", type: "despesa" }],
      costCenters: [{ id: "cc1", name: "Administrativo" }],
      clients: [{ id: "c1", name: "Maria Souza" }], employees: [{ id: "e1", name: "Francisco Prof", status: "ativo" }],
      transactions: [
        { id: "t1", type: "despesa", description: "JIM.COM GUITART CO — parcela 06/12", amount: 1041.66, date: TODAY, status: "pendente", categoryId: "cat2", costCenterId: "cc1" },
        { id: "t2", type: "receita", description: "Corte Feminino", amount: 150, date: TODAY, status: "pago", categoryId: "cat1", costCenterId: "cc1", clientId: "c1", employeeId: "e1" },
        { id: "t3", type: "receita", description: "Escova", amount: 1150, date: TODAY, status: "pago", categoryId: "cat1", costCenterId: "cc1" },
        { id: "t4", type: "despesa", description: "NF 1.579.605 Lowell — parcela 1/3", amount: 495.97, date: TODAY, status: "pendente", categoryId: "cat2", costCenterId: "cc1" },
        { id: "t5", type: "receita", description: "Hidratação 150ml", amount: 80, date: TODAY, status: "pago", categoryId: "cat1", costCenterId: "cc1" }
      ]
    };
    const html = fs.readFileSync(path.join(root, "financeiro.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
    const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/financeiro.html", pretendToBeVisual: true });
    const w = dom.window, d = w.document;
    fakeDB(w, store);
    w.CurrentUser = { get: () => ({ id: "u1", role: "Administrador", firstName: "João", lastName: "Master" }) };
    const errors = [];
    w.addEventListener("error", e => errors.push(e.message));
    ["utils.js", "name-combo.js", "financeiro.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
    w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    await wait(60);
    const search = d.getElementById("f-search");
    ok(/valor/.test(search.placeholder), "2a: a busca diz que procura também por valor: " + search.placeholder);
    async function find(q) {
      search.value = q; search.dispatchEvent(new w.Event("input", { bubbles: true }));
      await wait(320);
      return [...d.querySelectorAll("#tbl-txn tbody tr")].map(tr => tr.textContent).filter(t => !/Nenhum lançamento/.test(t));
    }
    let r = await find("1041,66");
    ok(r.length === 1 && /JIM\.COM/.test(r[0]), "2b: \"1041,66\" acha o lançamento de R$ 1.041,66");
    r = await find("1.041,66"); ok(r.length === 1 && /JIM\.COM/.test(r[0]), "2c: \"1.041,66\" também");
    r = await find("1041.66"); ok(r.length === 1, "2d: \"1041.66\" também");
    r = await find("R$ 495,97"); ok(r.length === 1 && /Lowell/.test(r[0]), "2e: \"R$ 495,97\" acha a parcela da Lowell");
    r = await find("150"); ok(r.length === 3, "2f: \"150\" acha 150,00, 1.150,00 e a descrição \"150ml\": " + r.length);
    r = await find("150,00"); ok(r.length === 2, "2g: \"150,00\" acha 150,00 e 1.150,00: " + r.length);
    r = await find("maria"); ok(r.length === 1 && /Corte Feminino/.test(r[0]), "2h: busca por cliente continua funcionando");
    r = await find("francisco"); ok(r.length === 1, "2i: busca por funcionário continua funcionando");
    r = await find("1.579.605"); ok(r.length === 1 && /Lowell/.test(r[0]), "2j: número na descrição continua sendo achado");
    ok(errors.length === 0, "2k: sem erros (" + errors.join(" | ") + ")");
  }

  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
