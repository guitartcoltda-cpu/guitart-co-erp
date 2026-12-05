/* Teste — Notificações WhatsApp: regras "vale enviar", agrupamento e ENVIO GUIADO.
   Uso: node test/notificacoes-envio.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Notificações: envio guiado ===");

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
// Confirmação de Agendamento foi desativada em 05/12/2026; este teste segue
// cobrindo o comportamento antigo (agrupamento, limpeza) com ela ligada.
w.Notificacoes._retired.confirmacao = false;
const toasts = [];
w.Toast.show = (m, k) => toasts.push(k + ":" + m);
const opens = [];
w.open = (url, name) => { opens.push({ url, name }); return {}; };
const N = w.Notificacoes;
const d = w.document;
const st = id => store.notifications.find(n => n.id === id).status;

(async function () {
  // ---------- 1) Regras: pronta / vencida / sem telefone ----------
  const rd = id => N.readiness(w.DB.get("notifications", id));
  ok(rd("n1").state === "pronta" && rd("n2").state === "pronta", "confirmações de amanhã: prontas");
  ok(rd("n3").state === "pronta", "lembrete de véspera: pronto (agendamento é amanhã)");
  ok(rd("n4").state === "vencida" && /passou/i.test(rd("n4").reason), "confirmação de agendamento que já passou: vencida");
  ok(rd("n5").state === "pronta", "avaliação de ontem: pronta");
  ok(rd("n6").state === "vencida" && /dias/.test(rd("n6").reason), "avaliação de 10 dias atrás: vencida");
  ok(rd("n7").state === "sem_telefone", "cliente sem telefone: sem_telefone");
  ok(rd("n8").state === "vencida" && /ativo/.test(rd("n8").reason), "agendamento cancelado: confirmação vencida");
  ok(rd("n9").state === "pronta", "cliente ausente (sem retorno): pronta");
  ok(rd("n10").state === "vencida" && /voltou/.test(rd("n10").reason), "cliente ausente que já voltou: vencida");
  ok(rd("n11").state === "outra", "já enviada: fora da fila");
  ok(N.phoneOk("11999990003") && N.phoneOk("(11) 99999-0001") && !N.phoneOk("12345") && !N.phoneOk(""), "validação de telefone");

  // ---------- 2) Fila agrupada ----------
  const pend = () => store.notifications.filter(n => n.status === "pendente");
  const groups = N.buildQueue(pend());
  ok(groups.length === 4, "4 mensagens na fila (conf. juntas): " + groups.length);
  ok(groups.map(g => g.type).join() === "lembrete,confirmacao,avaliacao,inatividade", "ordem: lembrete, confirmação, avaliação, ausente: " + groups.map(g => g.type).join());
  const gConf = groups.find(g => g.type === "confirmacao");
  ok(gConf.ids.length === 2 && gConf.ids.indexOf("n1") >= 0 && gConf.ids.indexOf("n2") >= 0, "2 confirmações do mesmo cliente/dia viram 1 mensagem");
  ok(/10:00 — Corte com Marina/.test(gConf.message) && /11:00 — Escova com João/.test(gConf.message) && /01\/12\/2026/.test(gConf.message), "mensagem agrupada lista os 2 atendimentos: " + gConf.message);
  ok(gConf.link && gConf.link.indexOf("https://wa.me/5511999990001?text=") === 0, "link wa.me com DDI 55");
  const gAv = groups.find(g => g.type === "avaliacao");
  ok(/ontem/.test(gAv.message) && !/hoje/.test(gAv.message), "avaliação de ontem fala 'ontem': " + gAv.message);
  // avaliação no Google (01/12/2026): link padrão, limpo, e trocável em Configurações
  ok(gAv.message.indexOf("👉 " + N.DEFAULT_GOOGLE_REVIEW_URL) >= 0 && /avaliação no \*Google\*/.test(gAv.message), "avaliação leva o link do Google: " + gAv.message);
  ok(!/rlz=|gs_lcrp|sourceid/.test(gAv.message), "link sem parâmetros de rastreio");
  ok(/^Oi, Carla! ✨\nObrigado por ter vindo à Guitart & Co\. ontem para Corte com Marina\./.test(gAv.message), "abertura da avaliação: " + gAv.message.split("\n")[1]);
  w.DB.getSettings = () => ({ googleReviewUrl: "https://g.page/r/ABC123/review" });
  ok(N.buildQueue(pend()).find(g => g.type === "avaliacao").message.indexOf("👉 https://g.page/r/ABC123/review") >= 0, "link configurado substitui o padrão");
  w.DB.getSettings = () => ({ googleReviewUrl: "javascript:alert(1)" });
  ok(N.googleReviewUrl() === N.DEFAULT_GOOGLE_REVIEW_URL, "link inválido em settings: usa o padrão");
  delete w.DB.getSettings;
  ok(decodeURIComponent(gAv.link.split("?text=")[1]) === gAv.message, "wa.me leva a mensagem inteira (emojis, quebras e link)");
  const gLem = groups.find(g => g.type === "lembrete");
  ok(/amanhã \(01\/12\/2026\)/.test(gLem.message), "lembrete: amanhã + data");
  ok(N.messageFor(w.DB.get("notifications", "n1")).indexOf("Olá, Ana!") === 0, "mensagem individual segue igual");
  // atendimento lançado 3x igual (mesmo horário/serviço/profissional): vira mensagem simples, sem linhas repetidas
  ["a8", "a9", "a10"].forEach((id, i) => {
    store.appointments.push({ id, clientId: "c4", date: "2026-12-03", time: "10:30", status: "agendado", serviceId: "s1", employeeId: "e1" });
    store.notifications.push({ id: "d" + i, type: "confirmacao", refId: id, clientId: "c4", appointmentId: id, status: "pendente", createdDate: "2026-11-30", meta: null });
  });
  const gDup = N.buildQueue(store.notifications.filter(n => /^d\d$/.test(n.id)))[0];
  ok(gDup.ids.length === 3 && gDup.message === N.messageFor(w.DB.get("notifications", "d0")) && (gDup.message.match(/10:30/g) || []).length === 1, "3 lançamentos idênticos: mensagem única sem repetição: " + gDup.message);
  store.appointments.push({ id: "a11", clientId: "c4", date: "2026-12-03", time: "15:00", status: "agendado", serviceId: "s2", employeeId: "e2" });
  store.notifications.push({ id: "d3", type: "confirmacao", refId: "a11", clientId: "c4", appointmentId: "a11", status: "pendente", createdDate: "2026-11-30", meta: null });
  const gMix = N.buildQueue(store.notifications.filter(n => /^d\d$/.test(n.id)))[0];
  ok((gMix.message.match(/•/g) || []).length === 2 && /15:00 — Escova com João/.test(gMix.message), "idênticas + 1 diferente: 2 linhas: " + gMix.message);
  store.notifications = store.notifications.filter(n => !/^d\d$/.test(n.id));
  store.appointments = store.appointments.filter(a => !["a8", "a9", "a10", "a11"].includes(a.id));
  const sm = N.summary(store.notifications);
  ok(sm.pending === 10 && sm.ready === 4 && sm.stale === 4 && sm.noPhone === 1, "resumo: " + JSON.stringify(sm));

  // ---------- 3) Tela ----------
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  await wait(60);
  ok(errors.length === 0, "sem erros de JS: " + errors.join(" | "));
  const panel = d.getElementById("nt-ready-body").textContent;
  ok(/Iniciar envio guiado \(3\)/.test(panel), "botão principal: 3 (ausentes ficam de fora do 'tudo'): " + panel.replace(/\s+/g, " ").slice(0, 160));
  ok(/4 notificação\(ões\) vencida/.test(panel) && /1 sem telefone/.test(panel), "painel avisa vencidas e sem telefone");
  ok(d.querySelectorAll("#nt-list .nt-row").length === 5, "lista padrão = só as prontas (5): " + d.querySelectorAll("#nt-list .nt-row").length);
  ok(d.getElementById("nt-status").value === "pronta", "filtro padrão 'Prontas para enviar'");

  // ---------- 4) Envio guiado: fluxo completo ----------
  d.querySelector('[data-ready-act="start-all"]').click();
  let ov = d.getElementById("nt-guided-overlay");
  ok(!!ov && /Mensagem 1 de 3/.test(ov.textContent), "abre o envio guiado: 1 de 3");
  ok(/lembrar do seu horário amanhã|lembrar dos seus horários amanhã/.test(ov.textContent) || /lembrar/.test(ov.textContent), "primeira mensagem é o lembrete");
  ok(!!d.querySelector('[data-g="open"]') && !d.querySelector('[data-g="sent"]'), "antes de abrir: só 'Abrir WhatsApp'");
  d.querySelector('[data-g="open"]').click();
  ok(opens.length === 1 && opens[0].name === "guitart_whatsapp" && opens[0].url.indexOf("wa.me/5511999990001") > 0, "abre o WhatsApp numa aba nomeada reaproveitável");
  ok(st("n3") === "pendente", "abrir NÃO marca como enviada ainda");
  ok(!!d.querySelector('[data-g="sent"]') && /Enviei, próximo/.test(d.getElementById("nt-guided-overlay").textContent), "depois de abrir: 'Enviei, próximo'");
  d.querySelector('[data-g="sent"]').click();
  ok(st("n3") === "enviada" && !!store.notifications.find(n => n.id === "n3").sentAt, "'Enviei' marca enviada (com horário)");
  ok(opens.length === 2 && opens[1].url.indexOf("wa.me/5511999990001") > 0 && /Mensagem 2 de 3/.test(d.getElementById("nt-guided-overlay").textContent), "abre o próximo automaticamente (confirmações agrupadas)");
  ok(decodeURIComponent(opens[1].url).indexOf("10:00 — Corte com Marina") > 0, "o link aberto leva a mensagem agrupada");
  ok(st("n1") === "pendente" && st("n2") === "pendente", "confirmações ainda pendentes até confirmar");
  d.querySelector('[data-g="sent"]').click();
  ok(st("n1") === "enviada" && st("n2") === "enviada", "as 2 confirmações do grupo marcadas juntas");
  ok(opens.length === 3 && /Mensagem 3 de 3/.test(d.getElementById("nt-guided-overlay").textContent), "terceira: avaliação");
  // outra pessoa envia essa avaliação no meio → ao pular, não quebra
  d.querySelector('[data-g="skip"]') ? d.querySelector('[data-g="skip"]').click() : null;
  ok(st("n5") === "pendente", "pular mantém pendente");
  ov = d.getElementById("nt-guided-overlay");
  ok(/Envio concluído/.test(ov.textContent) && /3 mensagem|3 enviada|1 pulada/.test(ov.textContent), "tela final: " + ov.textContent.replace(/\s+/g, " ").slice(0, 200));
  ok(logs.filter(l => /Marcou como enviada/.test(l)).length === 3, "log de atividade: 3 notificações marcadas (n3, n1, n2): " + logs.length);
  d.querySelector('[data-g="stop"]').click();
  ok(!d.getElementById("nt-guided-overlay"), "fecha o envio guiado");
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));

  // ---------- 5) Automático desligado + envio feito por outra pessoa ----------
  ["n1", "n2", "n3"].forEach(id => { const n = store.notifications.find(x => x.id === id); n.status = "pendente"; delete n.sentAt; });
  w.localStorage.setItem("salaoErpNtAutoNext", "0");
  d.getElementById("nt-status").dispatchEvent(new w.Event("change", { bubbles: true })); // redesenha (o teste mexeu no "banco" por fora)
  await wait(20);
  const before = opens.length;
  d.querySelector('[data-start-type="confirmacao"]').click();
  d.querySelector('[data-g="open"]').click();
  ok(opens.length === before + 1, "abriu 1");
  store.notifications.find(n => n.id === "n1").status = "enviada"; // outra pessoa já enviou 1 do grupo
  d.querySelector('[data-g="sent"]').click();
  ok(st("n2") === "enviada" && opens.length === before + 1, "com 'abrir próximo' desligado não abre sozinho; só n2 era devido");
  ok(/Envio concluído/.test(d.getElementById("nt-guided-overlay").textContent), "fila acaba");
  d.querySelector('[data-g="stop"]').click();
  w.localStorage.removeItem("salaoErpNtAutoNext");

  // ---------- 6) Selecionados (inclui uma vencida) ----------
  const stBefore = JSON.stringify(store.notifications.map(n => [n.id, n.status]));
  d.getElementById("nt-status").value = "pendente";
  d.getElementById("nt-status").dispatchEvent(new w.Event("change", { bubbles: true }));
  await wait(20);
  const cbs = {};
  d.querySelectorAll("[data-select]").forEach(cb => { cbs[cb.getAttribute("data-select")] = cb; });
  ok(Object.keys(cbs).length > 5, "lista 'todas as pendentes' tem as vencidas também");
  ["n3", "n4"].forEach(id => { cbs[id].checked = true; cbs[id].dispatchEvent(new w.Event("change", { bubbles: true })); });
  d.getElementById("nt-bulk-open").click();
  ok(!!d.getElementById("nt-guided-overlay") && /Mensagem 1 de 1/.test(d.getElementById("nt-guided-overlay").textContent), "selecionados abrem o guiado só com as prontas (1)");
  ok(toasts.some(t => /1 selecionada\(s\) ficaram de fora/.test(t)), "avisa que a vencida ficou de fora");
  ok(JSON.stringify(store.notifications.map(n => [n.id, n.status])) === stBefore, "abrir o guiado não altera nada");
  d.querySelector('[data-g="stop"]').click();

  // ---------- 7) Linhas vencidas + dispensar vencidas ----------
  ok(/Vencida: O horário já passou/.test(d.getElementById("nt-list").textContent), "linha vencida mostra o motivo");
  ok(/Enviar mesmo assim/.test(d.getElementById("nt-list").textContent), "vencida permite 'Enviar mesmo assim'");
  const totalBefore = store.notifications.length;
  d.querySelector('[data-ready-act="dismiss-stale"]').click();
  ok(!!d.getElementById("modal-confirm-btn"), "pede confirmação antes de dispensar");
  d.getElementById("modal-confirm-btn").click();
  await wait(1700);
  ok(["n4", "n6", "n8", "n10"].every(id => st(id) === "cancelada"), "vencidas dispensadas");
  ok(st("n7") === "pendente" && st("n9") === "pendente" && st("n5") === "pendente", "sem telefone e prontas intactas");
  ok(store.notifications.length === totalBefore, "nada foi apagado (só mudou a situação)");
  ok(errors.length === 0, "sem erros no final: " + errors.join(" | "));

  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO:", e); process.exit(1); });
