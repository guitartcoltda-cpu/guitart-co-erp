/* Teste — Notificações: quadros clicáveis, lista em partes e EXCLUSÃO em lotes
   (com a marca de limpeza que impede os robôs de recriarem o que foi excluído).
   Uso: node test/notificacoes-limpeza.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Notificações: quadros, lista e exclusão ===");

// "agora": terça 01/12/2026, 18:00 (depois das 17h: lembretes de amanhã já "saíram")
const NOW = new Date(2026, 11, 1, 18, 0, 0).getTime();
const OLD = "2026-11-20T12:00:00.000Z";
const store = {
  settings: {},
  clients: [
    { id: "c1", name: "Ana Souza", phone: "11999990001" },
    { id: "c2", name: "Bia Lima", phone: "11999990002" },
    { id: "c3", name: "Carla Dias", phone: "11999990003" }
  ],
  services: [{ id: "s1", name: "Corte" }],
  employees: [{ id: "e1", name: "Marina" }],
  users: [],
  appointments: [
    // amanhã, criado há tempo: o lembrete deveria existir (ainda não gerado)
    { id: "a1", clientId: "c1", date: "2026-12-02", time: "10:00", status: "agendado", serviceId: "s1", employeeId: "e1", createdAt: OLD },
    // c2: último atendimento há 60 dias, sem retorno → cliente ausente
    { id: "a2", clientId: "c2", date: "2026-10-02", time: "10:00", status: "concluido", serviceId: "s1", employeeId: "e1", createdAt: OLD },
    // c3: concluído há 5 dias
    { id: "a3", clientId: "c3", date: "2026-11-26", time: "10:00", status: "concluido", serviceId: "s1", employeeId: "e1", createdAt: OLD },
    { id: "a3b", clientId: "c3", date: "2026-12-20", time: "10:00", status: "agendado", serviceId: "s1", employeeId: "e1", createdAt: OLD }
  ],
  notifications: []
};
// 450 pendentes antigas (confirmações vencidas) + 1 ausente + 1 enviada
for (let i = 0; i < 450; i++) store.notifications.push({ id: "p" + i, type: "confirmacao", refId: "old" + i, clientId: "c3", appointmentId: "zz" + i, status: "pendente", createdDate: "2026-10-01", meta: null });
store.notifications.push({ id: "in1", type: "inatividade", refId: "c2_2026-10-02", clientId: "c2", appointmentId: null, status: "pendente", createdDate: "2026-11-20", meta: { daysSince: 49, lastDate: "2026-10-02", rule: "fixo" } });
store.notifications.push({ id: "av1", type: "avaliacao", refId: "a3", clientId: "c3", appointmentId: "a3", status: "pendente", createdDate: "2026-11-26", meta: null });
store.notifications.push({ id: "env1", type: "confirmacao", refId: "a3b", clientId: "c3", appointmentId: "a3b", status: "enviada", createdDate: "2026-11-20", meta: null });

const logs = [], removed = [];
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
let locked = false;
w.DB = {
  ready: Promise.resolve(),
  all: t => (store[t] || []).slice(),
  get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
  findOne: (t, fn) => (store[t] || []).find(fn) || null,
  insert: (t, rec) => { if (!rec.id) rec.id = "x" + (++seq); if (!rec.createdAt) rec.createdAt = new FakeDate().toISOString(); store[t].push(rec); return rec; },
  update: (t, id, p) => Object.assign(store[t].find(x => x.id === id), p),
  remove: (t, id) => { if (locked) return false; const b = store[t].length; store[t] = store[t].filter(x => x.id !== id); if (store[t].length < b) { removed.push(id); return true; } return false; },
  getSettings: () => store.settings,
  mergeSettingsField: (f, fn) => { store.settings[f] = fn(store.settings[f]); return store.settings; },
  batch: fn => fn(),
  log: (a, b) => logs.push(a + ": " + b)
};
let role = "Recepção";
w.CurrentUser = { get: () => ({ id: "u1", role }) };
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
["utils.js", "notificacoes.js", "notificacoes-page.js"].forEach(f => {
  try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); }
});
// Confirmação de Agendamento foi desativada em 05/12/2026; este teste segue
// cobrindo o comportamento antigo (agrupamento, limpeza) com ela ligada.
w.Notificacoes._retired.confirmacao = false;
const toasts = [];
w.Toast.show = (m, k) => toasts.push(k + ":" + m);
const N = w.Notificacoes;
const d = w.document;
const click = el => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
const rows = () => d.querySelectorAll("#nt-list .nt-row").length;

(async function () {
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  await wait(60);
  ok(errors.length === 0, "sem erros de JS: " + errors.join(" | "));

  // ---------- 1) Quadros clicáveis ----------
  const cards = d.querySelectorAll("#nt-kpis [data-kpi]");
  ok(cards.length === 7, "7 quadros clicáveis: " + cards.length);
  click(d.querySelector('[data-kpi="pendentes"]'));
  ok(d.getElementById("nt-status").value === "pendente", "Pendentes: filtro vira 'Todas as pendentes'");
  ok(d.querySelector('[data-kpi="pendentes"]').classList.contains("nt-kpi-active"), "quadro Pendentes fica destacado");
  ok(/452 no filtro/.test(d.getElementById("nt-list-count").textContent), "contagem do filtro: " + d.getElementById("nt-list-count").textContent);
  ok(rows() === 200, "lista desenha só 200 de 452: " + rows());
  click(d.getElementById("nt-show-more"));
  ok(rows() === 400, "Mostrar mais: 400");
  click(d.querySelector('[data-kpi="inatividade"]'));
  ok(rows() === 1 && d.querySelector('#nt-tabs .tab-btn.active').getAttribute("data-type") === "inatividade", "Clientes ausentes: aba e lista filtradas");
  click(d.querySelector('[data-kpi="enviadas"]'));
  ok(d.getElementById("nt-status").value === "enviada" && rows() === 1, "Já enviadas: lista de enviadas");
  ok(d.querySelector('#nt-tabs .tab-btn.active').getAttribute("data-type") === "", "Já enviadas: aba Todos");
  // teclado
  d.querySelector('[data-kpi="avaliacao"]').dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  ok(rows() === 1 && d.getElementById("nt-status").value === "pendente", "Enter no quadro também filtra");

  // ---------- 2) Excluir só para Administrador ----------
  click(d.querySelector('[data-kpi="pendentes"]'));
  ok(d.getElementById("nt-bulk-delete").style.display === "none", "não-admin: sem botão Excluir");
  role = "Administrador";
  click(d.querySelector('[data-kpi="pendentes"]'));
  ok(d.getElementById("nt-bulk-delete").style.display === "", "admin: botão Excluir aparece");
  ok(d.getElementById("nt-bulk-delete").disabled, "Excluir desabilitado sem seleção");

  // ---------- 3) Selecionar todos pega até o que não foi desenhado ----------
  const sa = d.getElementById("nt-select-all");
  sa.checked = true; sa.dispatchEvent(new w.Event("change"));
  ok(/452 selecionado/.test(d.getElementById("nt-select-count").textContent), "selecionar todos: 452 (não só os 200 visíveis): " + d.getElementById("nt-select-count").textContent);

  // ---------- 4) Exclusão em lotes ----------
  ok(!store.notifications.some(n => n.type === "lembrete"), "antes: lembrete de amanhã ainda não gerado");
  click(d.getElementById("nt-bulk-delete"));
  const msg = d.querySelector(".modal-body, .modal-box") ? d.body.textContent : "";
  ok(/Excluir definitivamente 452/.test(msg) && /não podem ser recuperadas/.test(msg), "confirmação explica a exclusão definitiva");
  click(d.getElementById("modal-confirm-btn"));
  ok(store.settings.notifResetAt === new FakeDate().toISOString(), "marca de limpeza gravada: " + store.settings.notifResetAt);
  const lem = store.notifications.find(n => n.type === "lembrete" && n.refId === "a1");
  ok(!!lem && lem.status === "pendente", "lembrete que já devia existir é gerado ANTES da limpeza e fica");
  ok(removed.length === 25, "1º lote: 25 excluídas: " + removed.length);
  ok(/Excluindo… 25 de 452/.test(d.getElementById("nt-del-progress").textContent), "progresso visível: " + d.getElementById("nt-del-progress").textContent);
  ok(d.getElementById("nt-bulk-delete").disabled && d.getElementById("nt-bulk-dismiss").disabled, "botões travados durante a exclusão");
  await wait(1100);
  ok(removed.length === 50, "2º lote após pausa: " + removed.length);
  // acelera: reduz o resto (espera os lotes)
  for (let i = 0; i < 25 && removed.length < 452; i++) await wait(1010);
  ok(removed.length === 452, "todas excluídas: " + removed.length);
  await wait(1100); // último ciclo: fecha a exclusão
  ok(store.notifications.length === 2 && store.notifications.some(n => n.id === "env1") && store.notifications.some(n => n.id === lem.id), "sobram só a enviada e o lembrete novo: " + store.notifications.map(n => n.id).join());
  ok(logs.some(l => /Excluiu definitivamente 452/.test(l)), "registrado no log de atividade");
  ok(toasts.some(t => /Pronto: 452/.test(t)), "aviso de conclusão");
  ok(d.getElementById("nt-del-progress").style.display === "none", "progresso some ao terminar");

  // ---------- 5) Os robôs não recriam o que foi excluído ----------
  N.syncAll();
  ok(!store.notifications.some(n => n.type === "inatividade"), "cliente ausente excluído NÃO volta");
  ok(N.queueReviewRequest(store.appointments.find(a => a.id === "a3")) === null, "avaliação de atendimento antigo NÃO volta");
  ok(N.queueBookingConfirmation(store.appointments.find(a => a.id === "a1")) === null, "confirmação de agendamento antigo NÃO volta ao editar");
  store.notifications = store.notifications.filter(n => n.type !== "lembrete");
  N.syncDayBeforeReminders();
  ok(!store.notifications.some(n => n.type === "lembrete"), "lembrete antigo excluído depois das 17h NÃO volta");

  // ...mas o que acontece depois da limpeza segue normal
  const novo = w.DB.insert("appointments", { clientId: "c1", date: "2026-12-02", time: "15:00", status: "agendado", serviceId: "s1", employeeId: "e1", createdAt: new RealDate(NOW + 60000).toISOString() });
  ok(!!N.queueBookingConfirmation(novo), "agendamento novo: confirmação gerada");
  N.syncDayBeforeReminders();
  ok(store.notifications.some(n => n.type === "lembrete" && n.refId === novo.id), "agendamento novo para amanhã: lembrete gerado");
  const hoje = w.DB.insert("appointments", { clientId: "c3", date: "2026-12-01", time: "16:00", status: "concluido", serviceId: "s1", employeeId: "e1" });
  ok(!!N.queueReviewRequest(hoje), "atendimento de hoje concluído: avaliação gerada");
  // cliente que fica ausente depois da limpeza: alerta volta a ser gerado
  store.appointments.push({ id: "a9", clientId: "c1", date: "2026-10-20", time: "10:00", status: "concluido", serviceId: "s1", employeeId: "e1" });
  store.appointments = store.appointments.filter(a => a.clientId !== "c1" || a.id === "a9");
  N.syncInactiveAlerts();
  ok(!store.notifications.some(n => n.type === "inatividade" && n.clientId === "c1"), "c1 ainda não venceu hoje (20/10 + 45 dias = 04/12): sem alerta");
  // 20/10 + 45 dias = 04/12 → ainda não venceu hoje; avança o relógio para 05/12
  w.Date = class extends RealDate { constructor(...a) { if (a.length === 0) super(NOW + 4 * 864e5); else super(...a); } static now() { return NOW + 4 * 864e5; } };
  N.syncInactiveAlerts();
  ok(store.notifications.some(n => n.type === "inatividade" && n.clientId === "c1"), "cliente que vence DEPOIS da limpeza: alerta gerado");
  w.Date = FakeDate;

  // ---------- 6) Sem conexão (gravação recusada): para e avisa ----------
  const extra = [];
  for (let i = 0; i < 30; i++) { const r = { id: "q" + i, type: "confirmacao", refId: "q" + i, clientId: "c3", appointmentId: "q" + i, status: "cancelada", createdDate: "2026-10-01", meta: null }; store.notifications.push(r); extra.push(r); }
  d.getElementById("nt-status").value = "cancelada"; d.getElementById("nt-status").dispatchEvent(new w.Event("change"));
  ok(rows() === 30, "Dispensadas: 30 na lista");
  sa.checked = true; sa.dispatchEvent(new w.Event("change"));
  locked = true;
  click(d.getElementById("nt-bulk-delete"));
  click(d.getElementById("modal-confirm-btn"));
  ok(toasts.some(t => /interrompida/.test(t)), "sem conexão: exclusão interrompida com aviso");
  ok(store.notifications.filter(n => /^q/.test(n.id)).length === 30, "nada some da tela quando o banco recusa");
  ok(d.getElementById("nt-del-progress").style.display === "none", "estado de exclusão encerrado");
  locked = false;

  ok(errors.length === 0, "sem erros de JS no fim: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
