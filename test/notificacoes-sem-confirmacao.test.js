/* Teste — Confirmação de Agendamento desativada (05/12/2026): marcar um
   atendimento não gera mais notificação; fica só o Lembrete de Véspera.
   Uso: node test/notificacoes-sem-confirmacao.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Notificações: sem confirmação de agendamento ===");
// "agora": segunda 30/11/2026, 10:00
const NOW = new Date(2026, 10, 30, 10, 0, 0).getTime();
const store = {
  clients: [
    { id: "c1", name: "Ana Souza", phone: "(11) 99999-0001" },
    { id: "c2", name: "Bia Lima", phone: "" },
    { id: "c3", name: "Carla Dias", phone: "11999990003" },
    { id: "c4", name: "Dani Rocha", phone: "11 99999-0004" }
  ],
  services: [{ id: "s1", name: "Corte" }, { id: "s2", name: "Escova" }],
  employees: [{ id: "e1", name: "Marina" }, { id: "e2", name: "João" }],
  users: [],
  appointments: [
    { id: "a1", clientId: "c1", date: "2026-12-01", time: "10:00", status: "agendado", serviceId: "s1", employeeId: "e1" },
    { id: "a2", clientId: "c1", date: "2026-12-01", time: "11:00", status: "agendado", serviceId: "s2", employeeId: "e2" },
    { id: "a3", clientId: "c3", date: "2026-11-20", time: "09:00", status: "agendado", serviceId: "s1", employeeId: "e1" },
    { id: "a4", clientId: "c3", date: "2026-11-29", time: "15:00", status: "concluido", serviceId: "s1", employeeId: "e1" },
    { id: "a5", clientId: "c4", date: "2026-11-20", time: "15:00", status: "concluido", serviceId: "s1", employeeId: "e1" },
    { id: "a6", clientId: "c2", date: "2026-12-02", time: "10:00", status: "agendado", serviceId: "s1", employeeId: "e1" },
    { id: "a7", clientId: "c3", date: "2026-12-01", time: "14:00", status: "cancelado", serviceId: "s1", employeeId: "e1" }
  ],
  notifications: [
    { id: "n1", type: "confirmacao", refId: "a1", clientId: "c1", appointmentId: "a1", status: "pendente", createdDate: "2026-11-28", meta: null },
    { id: "n2", type: "confirmacao", refId: "a2", clientId: "c1", appointmentId: "a2", status: "pendente", createdDate: "2026-11-28", meta: null },
    { id: "n3", type: "lembrete", refId: "a1", clientId: "c1", appointmentId: "a1", status: "pendente", createdDate: "2026-11-30", meta: null },
    { id: "n4", type: "confirmacao", refId: "a3", clientId: "c3", appointmentId: "a3", status: "pendente", createdDate: "2026-11-10", meta: null },
    { id: "n5", type: "avaliacao", refId: "a4", clientId: "c3", appointmentId: "a4", status: "pendente", createdDate: "2026-11-29", meta: null },
    { id: "n6", type: "avaliacao", refId: "a5", clientId: "c4", appointmentId: "a5", status: "pendente", createdDate: "2026-11-20", meta: null },
    { id: "n7", type: "confirmacao", refId: "a6", clientId: "c2", appointmentId: "a6", status: "pendente", createdDate: "2026-11-29", meta: null },
    { id: "n8", type: "confirmacao", refId: "a7", clientId: "c3", appointmentId: "a7", status: "pendente", createdDate: "2026-11-25", meta: null },
    { id: "n9", type: "inatividade", refId: "c4_x", clientId: "c4", appointmentId: null, status: "pendente", createdDate: "2026-11-30", meta: { daysSince: 10, lastDate: "2026-11-20", rule: "fixo" } },
    { id: "n10", type: "inatividade", refId: "c3_y", clientId: "c3", appointmentId: null, status: "pendente", createdDate: "2026-11-30", meta: { daysSince: 60, lastDate: "2026-10-01", rule: "fixo" } },
    { id: "n11", type: "confirmacao", refId: "a1b", clientId: "c1", appointmentId: "a1", status: "enviada", createdDate: "2026-11-27", meta: null }
  ]
};
const logs = [];
const html = fs.readFileSync(path.join(root, "notificacoes.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/notificacoes.html", pretendToBeVisual: true });
const w = dom.window;
const RealDate = w.Date;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return NOW; }
}
w.Date = FakeDate;
let seq = 0;
w.DB = {
  ready: Promise.resolve(),
  all: t => (store[t] || []).slice(),
  get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
  findOne: (t, fn) => (store[t] || []).find(fn) || null,
  insert: (t, rec) => { if (!rec.id) rec.id = "x" + (++seq); store[t].push(rec); return rec; },
  update: (t, id, p) => Object.assign(store[t].find(x => x.id === id), p),
  batch: fn => fn(),
  log: (a, b) => logs.push(a + ": " + b)
};
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
["utils.js", "notificacoes.js", "notificacoes-page.js"].forEach(f => {
  try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); }
});

const N = w.Notificacoes, d = w.document;
const txt = el => (el ? el.textContent : "").replace(/\s+/g, " ");
(async () => {
  const before = store.notifications.length;
  const novo = { id: "aNovo", clientId: "c1", date: "2026-12-03", time: "15:00", status: "agendado", serviceId: "s1", employeeId: "e1", createdAt: new w.Date().toISOString() };
  store.appointments.push(novo);
  ok(N.queueBookingConfirmation(novo) === null && store.notifications.length === before, "agendar não cria confirmação");
  ok(N.isRetired({ type: "confirmacao", status: "pendente" }) && !N.isRetired({ type: "confirmacao", status: "enviada" }) && !N.isRetired({ type: "lembrete", status: "pendente" }), "só a confirmação pendente sai da tela; enviadas ficam no histórico");
  const sm = N.summary(store.notifications);
  ok(!sm.readyByType.confirmacao && sm.pending === store.notifications.filter(n => n.status === "pendente" && n.type !== "confirmacao").length, "resumo ignora confirmações antigas: " + JSON.stringify(sm.readyByType));
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  await wait(60);
  ok(!d.querySelector('[data-kpi="confirmacao"]') && !/Confirmações/.test(txt(d.getElementById("nt-kpis"))), "sem quadro de Confirmações");
  ok(!d.querySelector('#nt-tabs [data-type="confirmacao"]'), "sem aba Confirmação de Agendamento");
  ok(!d.querySelector('[data-start-type="confirmacao"]'), "sem botão de envio de confirmações");
  ok(/Lembretes de Véspera/.test(txt(d.getElementById("nt-kpis"))), "lembrete de véspera continua");
  d.getElementById("nt-status").value = ""; d.getElementById("nt-status").dispatchEvent(new w.Event("change"));
  await wait(20);
  ok(!/Confirmação de Agendamento/.test(txt(d.getElementById("nt-list")).replace(/Enviada[^]*$/, "")) || !d.querySelectorAll(".nt-type-confirmacao").length || [...d.querySelectorAll(".nt-row")].every(r => !r.querySelector(".nt-type-confirmacao") || /Enviada/.test(r.textContent)), "lista não mostra confirmações pendentes antigas");
  ok(store.notifications.filter(n => n.type === "confirmacao").length === 6, "nada foi apagado do banco");
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
