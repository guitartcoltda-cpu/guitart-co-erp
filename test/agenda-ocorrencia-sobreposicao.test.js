/* Teste — Agenda: ocorrência (Ausência Médica etc.) não esconde agendamento
   marcado no mesmo horário; ficam lado a lado. Uso: node test/agenda-ocorrencia-sobreposicao.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Agenda: ocorrência x agendamento no mesmo horário ===");
function pad(n) { return String(n).padStart(2, "0"); }
const now = new Date();
const TODAY = now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
function baseStore() {
  return {
    employees: [{ id: "e1", name: "Kaic Guitart", role: "Gerente", status: "ativo", performsServices: true, commissionRate: 40 },
                { id: "e2", name: "Francisco", role: "Cabeleireiro(a)", status: "ativo", performsServices: true, commissionRate: 40 }],
    clients: [{ id: "c1", name: "Cliente Um" }, { id: "c2", name: "Cliente Dois" }],
    services: [{ id: "s1", name: "Corte", group: "Cabelo", price: 100, durationMin: 60 }],
    categories: [], costCenters: [],
    appointments: [
      { id: "aDentro", clientId: "c2", serviceId: "s1", employeeId: "e1", price: 100, date: TODAY, time: "11:00", status: "agendado" },
      { id: "aCanc", clientId: "c1", serviceId: "s1", employeeId: "e1", price: 100, date: TODAY, time: "10:30", status: "cancelado" },
      { id: "aFora", clientId: "c1", serviceId: "s1", employeeId: "e1", price: 100, date: TODAY, time: "14:00", status: "agendado" },
      { id: "aOutro", clientId: "c1", serviceId: "s1", employeeId: "e2", price: 100, date: TODAY, time: "10:30", status: "agendado" }
    ],
    occurrences: [{ id: "o1", employeeId: "e1", date: TODAY, startTime: "10:30", endTime: "12:30", type: "Ausência Médica", note: "Jessica Medico" }],
    transactions: [], approvals: [], users: [], products: [], consumptions: []
  };
}
function boot(user, mutate) {
  const store = baseStore();
  if (mutate) mutate(store);
  const logs = [], updates = [], removes = [], merges = [];
  const html = fs.readFileSync(path.join(root, "agenda.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/agenda.html", pretendToBeVisual: true });
  const w = dom.window;
  let seq = 0;
  const T = t => store[t] || (store[t] = []);
  w.DB = {
    ready: Promise.resolve(), all: t => T(t).slice(), get: (t, id) => T(t).find(x => x.id === id) || null,
    find: (t, fn) => T(t).filter(fn), findOne: (t, fn) => T(t).find(fn) || null,
    insert: (t, rec) => { const r = Object.assign({ id: "n" + (++seq) }, rec); T(t).push(r); return r; },
    update: (t, id, p) => { updates.push([t, id, p]); return Object.assign(T(t).find(x => x.id === id) || {}, p); },
    remove: (t, id) => { removes.push([t, id]); store[t] = T(t).filter(x => x.id !== id); return true; },
    removeWhere: (t, fn) => { store[t] = T(t).filter(x => !fn(x)); },
    mergeRecordUpdate: (t, id, fn) => { const r = T(t).find(x => x.id === id); return Object.assign(r, fn(r)); },
    mergeFieldUpdate: (t, id, f, fn) => { merges.push([t, id, f]); const r = T(t).find(x => x.id === id); if (r) r[f] = fn(r[f]); }, batch: fn => fn(), fetchFresh: (t, id) => Promise.resolve(T(t).find(x => x.id === id) || null),
    hasRemote: () => true, uid: p => p + (++seq), nowISO: () => new Date().toISOString(),
    getSettings: () => ({}), getRoles: () => [], getPaymentMethods: () => [{ name: "Pix" }, { name: "Dinheiro" }],
    getTreatmentPackages: () => [], getAttachmentFull: () => Promise.resolve(null),
    log: (a, b) => logs.push(a + ": " + b)
  };
  w.CurrentUser = { get: () => user };
  w.Layout = { init() {}, render() {} };
  const errors = [];
  w.addEventListener("error", e => errors.push(e.message));
  ["utils.js", "name-combo.js", "approvals.js", "consumo.js"].forEach(f => w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")));
  const toasts = [];
  w.Toast.show = (m, k) => toasts.push((k || "") + ":" + m);
  try { w.eval(fs.readFileSync(path.join(root, "assets", "js", "agenda.js"), "utf8")); } catch (e) { errors.push("load: " + e.message); }
  return { w, d: w.document, store, logs, updates, removes, merges, toasts, errors };
}

const px = s => s ? parseFloat(s) : null;
(async () => {
  const U = { id: "u1", firstName: "Admin", lastName: "X", role: "Administrador" };
  const { w, d, errors } = boot(U);
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  await wait(150);
  const q = sel => d.querySelector(sel);
  const occ = q('.cal-occ-block[data-occ-id="o1"]');
  const dentro = q('.cal-block[data-appt-id="aDentro"]');
  const canc = q('.cal-block[data-appt-id="aCanc"]');
  const fora = q('.cal-block[data-appt-id="aFora"]');
  const outro = q('.cal-block[data-appt-id="aOutro"]');
  ok(occ && dentro && canc && fora && outro, "blocos desenhados: " + [!!occ, !!dentro, !!canc, !!fora, !!outro]);
  const lanes = el => (el.getAttribute("style").match(/\/ (\d+)\)/) || [])[1];
  ok(/width:calc/.test(occ.getAttribute("style")) && lanes(occ) === "3", "ocorrência divide a coluna (3 faixas): " + occ.getAttribute("style"));
  ok(/left:calc\(3px \+ \(100% - 6px\) \* 0 \/ 3\)/.test(occ.getAttribute("style")), "ocorrência na 1ª faixa");
  ok(/width:calc/.test(dentro.getAttribute("style")) && /width:calc/.test(canc.getAttribute("style")), "agendamentos do mesmo horário ficam ao lado, não por baixo");
  const laneOf = el => (el.getAttribute("style").match(/\* (\d+) \//) || [])[1];
  ok(new Set([laneOf(occ), laneOf(dentro), laneOf(canc)]).size === 3, "cada um na sua faixa: " + [laneOf(occ), laneOf(dentro), laneOf(canc)]);
  ok(!/width:calc/.test(fora.getAttribute("style")), "agendamento fora do horário da ocorrência continua com largura cheia");
  ok(!/width:calc/.test(outro.getAttribute("style")), "outro profissional não é afetado");
  ok(/Ausência Médica 10:30–12:30 — Jessica Medico/.test(occ.getAttribute("title")), "dica com o tipo, horário e observação");
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
