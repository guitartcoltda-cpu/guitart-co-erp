/* Teste — Configurações → Dados da Empresa (registro do Cartão CNPJ + Ficha JUCESP).
   Uso: node test/configuracoes-empresa.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Configurações: Dados da Empresa ===");

let settings = { companyName: "Guitart & Co.", googleReviewUrl: "" };
const store = { users: [{ id: "u1", role: "Administrador", firstName: "João", lastName: "Pujol" }], costCenters: [], categories: [], services: [], activityLog: [], approvals: [], employees: [], timeClockEntries: [] };
const logs = [];
const html = fs.readFileSync(path.join(root, "configuracoes.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/configuracoes.html", pretendToBeVisual: true });
const w = dom.window;
let seq = 0;
w.DB = {
  ready: Promise.resolve(),
  all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
  find: (t, fn) => (store[t] || []).filter(fn), findOne: (t, fn) => (store[t] || []).find(fn) || null,
  insert: (t, r) => { r = Object.assign({ id: "n" + (++seq) }, r); (store[t] = store[t] || []).push(r); return r; },
  update: (t, id, p) => Object.assign(store[t].find(x => x.id === id), p), remove: () => true, batch: fn => fn(),
  uid: () => "id" + (++seq), getSettings: () => settings,
  updateSettings: p => { settings = Object.assign({}, settings, p); return settings; },
  mergeSettingsField: (f, fn) => { settings[f] = fn(settings[f]); return settings; }, mergeFieldUpdate: () => {},
  getRoles: () => [], getTreatmentPackages: () => [], getPaymentMethods: () => [], savePaymentMethods: () => {},
  exportJSON: () => Promise.resolve("{}"), importJSON: () => {}, log: (a, b) => logs.push(a + ": " + b), hasRemote: () => false
};
w.CurrentUser = { get: () => ({ id: "u1", role: "Administrador", firstName: "João", lastName: "Pujol" }) };
w.Approvals = { listPending: () => [], canApprove: () => true, TYPE_LABELS: {}, list: () => [] };
w.AppLayout = { NAV: [] };
w.ResetSenha = { isEmailConfigured: () => false, isConfigured: () => false, getConfig: () => null };
let clip = null;
Object.defineProperty(w.navigator, "clipboard", { value: { writeText: t => { clip = t; return Promise.resolve(); } }, configurable: true });
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
["utils.js", "configuracoes.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
const toasts = [];
w.Toast.show = (m, k) => toasts.push(k + ":" + m);
const d = w.document;
const $ = id => d.getElementById(id);
const setv = (id, v) => { $(id).value = v; $(id).dispatchEvent(new w.Event("input", { bubbles: true })); };

(async function () {
  // o jsdom dispara DOMContentLoaded sozinho logo após criar a página
  await wait(120);
  const companyErrors = errors.filter(e => /emp-|Company|company/.test(e));
  ok(companyErrors.length === 0, "sem erros na parte da empresa: " + errors.join(" | "));

  // ---- aba e preenchimento inicial (ainda não salvo) ----
  const tab = d.querySelector('#cfg-tabs [data-panel="p-empresa"]');
  ok(!!tab && tab.classList.contains("active") && $("p-empresa").classList.contains("active"), "aba Dados da Empresa é a primeira e abre ativa");
  ok($("emp-razao").value === "GUITART & CO LTDA" && $("emp-cnpj").value === "61.794.868/0001-03" && $("emp-nire").value === "35267439759", "identificação vem dos documentos");
  ok($("emp-logradouro").value === "Rua Buenos Aires" && $("emp-numero").value === "470" && $("emp-cep").value === "11410-010" && $("emp-municipio").value === "Guarujá" && $("emp-uf").value === "SP", "endereço vem do CNPJ");
  ok($("emp-abertura").value === "2025-07-17" && $("emp-inicio").value === "2025-07-04", "datas de abertura e início");
  ok(/96\.02-5-01/.test($("emp-cnae-principal").value) && $("emp-cnae-sec").value.split("\n").length === 2, "CNAE principal e 2 secundários");
  const socios = d.querySelectorAll("#emp-socios .emp-socio");
  ok(socios.length === 2 && socios[0].querySelector('[data-socio="nome"]').value === "Kaic Guitart Marques da Silva", "2 sócios");
  ok(!/\d{3}\.\d{3}\.\d{3}-\d{2}/.test($("p-empresa").innerHTML), "nenhum CPF na tela");
  ok(/Confira e clique em Salvar/.test($("emp-status").textContent), "avisa que ainda não foi salvo");
  ok(/falta o 9/.test($("emp-telefone-hint").textContent), "alerta do telefone com 8 dígitos");
  ok($("cfg-company").value === "Guitart & Co.", "nome do salão no sistema mantido");
  ok(!$("p-data").querySelector("#cfg-company"), "nome do salão saiu da aba Backup");

  // ---- validações ----
  setv("emp-cnpj", "61.794.868/0001-04");
  $("btn-save-company").click();
  ok(toasts.pop() === "danger:CNPJ inválido: confira os números" && !settings.companyInfo, "CNPJ com dígito errado é recusado");
  setv("emp-cnpj", "61.794.868/0001-03");
  setv("emp-uf", "São Paulo");
  $("btn-save-company").click();
  ok(/UF/.test(toasts.pop()) && !settings.companyInfo, "UF inválida é recusada");
  setv("emp-uf", "sp");

  // ---- sócios: adicionar e remover ----
  $("emp-add-socio").click();
  const rows = d.querySelectorAll("#emp-socios .emp-socio");
  ok(rows.length === 3, "adicionar sócio cria linha: " + rows.length + " " + errors.slice(-2).join(" / "));
  rows[2].querySelector('[data-socio-remove]').click();
  ok(d.querySelectorAll("#emp-socios .emp-socio").length === 2, "remover sócio");
  $("emp-add-socio").click(); // linha vazia: não é gravada

  // ---- salvar ----
  setv("emp-telefone", "(13) 98222-5005");
  ok($("emp-telefone-hint").textContent === "", "telefone com 9 dígitos: sem alerta");
  $("btn-save-company").click();
  const ci = settings.companyInfo;
  ok(ci && ci.razaoSocial === "GUITART & CO LTDA" && ci.uf === "SP" && ci.telefone === "(13) 98222-5005", "salvo em settings.companyInfo (UF em maiúsculas)");
  ok(ci.socios.length === 2, "linha de sócio vazia não é gravada");
  ok(ci.updatedBy === "João Pujol" && !!ci.updatedAt, "guarda quem e quando");
  ok(/Última atualização: .* por João Pujol/.test($("emp-status").textContent), "status mostra a última atualização");
  ok(logs.some(l => /dados cadastrais da empresa \(GUITART & CO LTDA, CNPJ 61\.794\.868\/0001-03\)/.test(l)), "registrado no log");
  ok(settings.companyName === "Guitart & Co." && settings.googleReviewUrl === "", "nome e link seguem gravados juntos");

  // ---- copiar ----
  $("emp-copy").click();
  await wait(10);
  ok(clip && /^Razão social: GUITART & CO LTDA/.test(clip) && /CNPJ: 61\.794\.868\/0001-03/.test(clip) && /Data de abertura: 17\/07\/2025/.test(clip) && /Sócios:\n  Kaic Guitart Marques da Silva · Sócio e administrador/.test(clip), "copiar gera resumo em texto: " + (clip || "").slice(0, 80));
  ok(!/Inscrição estadual/.test(clip), "campos vazios não entram no resumo");

  // ---- recarregar: usa o que foi salvo ----
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
