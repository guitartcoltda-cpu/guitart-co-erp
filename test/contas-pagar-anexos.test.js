/* Teste — Contas a Pagar mostra o que foi registrado no lançamento: anexo
   (boleto/fatura/comprovante), forma de pagamento, parcelas, funcionário/cliente
   vinculado e conciliação. Uso: node test/contas-pagar-anexos.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Contas a Pagar: anexos e dados do lançamento ===");

const NOW = new Date(2026, 11, 3, 10, 0, 0).getTime();
const LIGHT = { name: "boleto-luz.pdf", type: "application/pdf", size: 1200, dataUrl: null };
const FULL = { name: "boleto-luz.pdf", type: "application/pdf", size: 1200, dataUrl: "data:application/pdf;base64,JVBERi0=" };
const store = {
  categories: [{ id: "cat1", name: "Energia", type: "despesa", costCenterId: "cc1" }, { id: "cat2", name: "Comissões", type: "despesa", costCenterId: "cc1" }],
  costCenters: [{ id: "cc1", name: "Administrativo" }],
  employees: [{ id: "e1", name: "Ronaldo Oliveira", status: "ativo" }],
  clients: [],
  transactions: [
    { id: "t1", type: "despesa", status: "pendente", description: "Conta de luz", amount: 450, date: "2026-12-10", categoryId: "cat1", costCenterId: "cc1", paymentMethod: "Boleto", attachment: LIGHT },
    { id: "t2", type: "despesa", status: "pendente", description: "Máquina nova", amount: 1200, date: "2026-12-05", categoryId: "cat1", costCenterId: "cc1", paymentMethod: "Cartão de Crédito", installments: 3 },
    { id: "t3", type: "despesa", status: "pago", description: "Comissão - Ronaldo", amount: 798, date: "2026-11-14", categoryId: "cat2", costCenterId: "cc1", paymentMethod: "Pix", employeeId: "e1", reconciled: true, attachment: { name: "comprovante.jpg", type: "image/jpeg", dataUrl: null } }
  ]
};
const html = fs.readFileSync(path.join(root, "contas-pagar.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/contas-pagar.html", pretendToBeVisual: true });
const w = dom.window;
const RealDate = w.Date;
class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
w.Date = FakeDate;
const updates = [], logs = [], fetched = [];
w.DB = {
  ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
  findOne: (t, fn) => (store[t] || []).find(fn) || null, batch: fn => fn(),
  update: (t, id, p) => { updates.push({ id, p }); return Object.assign(store[t].find(x => x.id === id), p); },
  log: (a, b) => logs.push(a + ": " + b),
  insert: (t, r) => { r = Object.assign({ id: "n" + (store[t].length + 1) }, r); store[t].push(r); return r; },
  getAttachmentFull: (t, id) => { fetched.push(id); return Promise.resolve(id === "t1" ? FULL : null); }
};
w.Charts = { palette: ["#1", "#2", "#3", "#4", "#5"], bar: () => {}, line: () => {}, rankingList: () => {}, hbar: () => {} };
const approvals = [];
w.Approvals = { request: (type, summary, payload) => approvals.push({ type, summary, payload }) };
const opened = [];
w.open = () => { const win = { location: { href: "" }, closed: false, close() { this.closed = true; } }; opened.push(win); return win; };
w.URL.createObjectURL = () => "blob:fake";
const errors = [];
w.addEventListener("error", e => errors.push(e.message));
["utils.js", "contas-pagar.js"].forEach(f => { try { w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")); } catch (e) { errors.push(f + ": " + e.message); } });
let csv = "";
w.Utils.downloadFile = (name, content) => { csv = content; };
w.Toast.show = () => {};
const d = w.document;
const $ = id => d.getElementById(id);
const txt = el => { if (!el) return ""; const c = el.cloneNode(true); c.querySelectorAll("td, th, div, span, a, option").forEach(n => n.insertAdjacentText("beforeend", " ")); return c.textContent.replace(/ /g, " ").replace(/\s+/g, " ").trim(); };
const rowOf = desc => [...$("tbl-cp").tBodies[0].rows].find(r => r.textContent.indexOf(desc) !== -1);

(async function () {
  await wait(120);
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));

  // ---- tabela pendentes ----
  const head = txt($("tbl-cp").tHead);
  ok(/Situação Pagamento Valor/.test(head), "pendentes: coluna Pagamento ao lado da Situação: " + head);
  const r1 = rowOf("Conta de luz");
  ok(r1 && r1.querySelector('[data-view-attachment="t1"]') && /boleto-luz\.pdf/.test(r1.querySelector("[data-view-attachment]").getAttribute("title")), "clipe do anexo na linha, com o nome do arquivo");
  ok(/Boleto/.test(txt(r1)), "forma de pagamento Boleto na linha: " + txt(r1));
  const r2 = rowOf("Máquina nova");
  ok(/Cartão de Crédito \(3x\)/.test(txt(r2)) && !r2.querySelector("[data-view-attachment]"), "parcelas aparecem; sem anexo, sem clipe");

  // ---- abrir anexo ----
  r1.querySelector("[data-view-attachment]").click();
  await wait(20);
  ok(fetched.includes("t1") && opened.length === 1 && opened[0].location.href === "blob:fake", "clipe busca o arquivo completo e abre numa aba");

  // ---- marcar como pago: mostra o boleto e já vem com a forma do lançamento ----
  r1.querySelector('[data-pay="t1"]').click();
  const payBox = d.querySelector(".modal-box") || d.body;
  ok($("cp-pay-method").value === "Boleto", "pagar: forma do lançamento pré-selecionada");
  ok(/Anexo do lançamento boleto-luz\.pdf/.test(txt(payBox)), "pagar: link para o boleto: " + txt(payBox).slice(0, 200));
  payBox.querySelector("[data-view-attachment]").click();
  await wait(20);
  ok(opened.length === 2, "pagar: abre o boleto");
  d.querySelector("[data-close-modal]").click();

  // ---- editar: anexo, forma e parcelas ----
  rowOf("Conta de luz").querySelector('[data-edit="t1"]').click();
  await wait(20);
  ok($("cp-edit-pay").value === "Boleto", "editar pendente: forma de pagamento editável e preenchida");
  ok(/boleto-luz\.pdf/.test(txt($("cpe-attach-preview"))), "editar: anexo atual no preview");
  ok($("cp-edit-inst-field").style.display === "none", "parcelas escondidas fora do cartão");
  $("cp-edit-pay").value = "Cartão de Crédito"; $("cp-edit-pay").dispatchEvent(new w.Event("change"));
  ok($("cp-edit-inst-field").style.display === "", "parcelas aparecem no cartão de crédito");
  $("cp-edit-inst").value = "2";
  $("cp-edit-save").click();
  const up = updates.find(u => u.id === "t1");
  ok(up && up.p.paymentMethod === "Cartão de Crédito" && up.p.installments === 2, "salva forma e parcelas");
  ok(up && up.p.attachment && up.p.attachment.name === "boleto-luz.pdf", "salvar mantém o anexo");
  // volta ao boleto para não atrapalhar o resto
  store.transactions[0].paymentMethod = "Boleto"; store.transactions[0].installments = null;

  // ---- editar sem anexo: campo para anexar ----
  w.Utils.qsa("[data-close-modal]").forEach(b => b.click());
  rowOf("Máquina nova").querySelector('[data-edit="t2"]').click();
  ok(!!$("cpe-attach-input") && txt($("cpe-attach-preview")) === "", "editar sem anexo: campo para anexar boleto/fatura");
  d.querySelector("[data-close-modal]").click();

  // ---- aba Pagas ----
  d.querySelector('[data-bucket="paga"]').click();
  const r3 = rowOf("Comissão - Ronaldo");
  ok(r3 && /Funcionário: Ronaldo Oliveira/.test(txt(r3)), "pagas: funcionário vinculado aparece");
  ok(/Pix Conciliado/.test(txt(r3)), "pagas: conciliação aparece: " + txt(r3));
  ok(r3.querySelector('[data-view-attachment="t3"]'), "pagas: comprovante anexado aparece");
  r3.querySelector('[data-edit="t3"]').click();
  ok(/Vinculado a ?Funcionário: Ronaldo Oliveira/.test(txt(d.querySelector(".modal-box") || d.body)), "editar: vínculo em modo leitura");
  d.querySelector("[data-close-modal]").click();

  // ---- CSV ----
  d.querySelector('[data-bucket=""]').click();
  $("btn-cp-export").click();
  ok(/"Forma de Pagamento";"Anexo"/.test(csv) && /"Conta de luz".*"Boleto";"boleto-luz\.pdf"/.test(csv), "CSV com forma de pagamento e anexo");

  // ---- Nova conta a pagar ----
  const before = store.transactions.length;
  $("btn-cp-new").click();
  ok(!!$("cp-new-desc") && $("cp-new-pay").value === "Boleto", "nova conta: modal abre com Boleto");
  $("cp-new-save").click();
  ok(store.transactions.length === before, "sem descrição/valor não salva");
  $("cp-new-desc").value = "Aluguel";
  $("cp-new-amount").value = "2.500,00";
  $("cp-new-date").value = "2027-01-31";
  $("cp-new-repeat").value = "3"; $("cp-new-repeat").dispatchEvent(new w.Event("change"));
  ok(/3 contas pendentes, uma por mês, de 31\/01\/2027 a 31\/03\/2027/.test(txt($("cp-new-repeat-note"))), "aviso da repetição: " + txt($("cp-new-repeat-note")));
  $("cp-new-save").click();
  const novos = store.transactions.slice(before);
  ok(novos.length === 3 && novos.every(t => t.type === "despesa" && t.status === "pendente" && t.amount === 2500 && t.categoryId === "cat1" && t.costCenterId === "cc1" && t.paymentMethod === "Boleto"), "3 contas pendentes de R$ 2.500: " + JSON.stringify(novos.map(t => [t.description, t.date, t.amount])));
  ok(novos.map(t => t.date).join() === "2027-01-31,2027-02-28,2027-03-31", "vencimentos mês a mês (fim de mês ajustado): " + novos.map(t => t.date).join());
  ok(novos[1].description === "Aluguel (2/3)", "descrição numerada");
  ok(!!rowOf("Aluguel (1/3)"), "aparece na lista");
  ok(logs.some(l => /Criou 3 contas a pagar mensais "Aluguel"/.test(l)), "registrado no log");
  // cartão acima de 3x: aprovação
  $("btn-cp-new").click();
  $("cp-new-desc").value = "Cadeira nova"; $("cp-new-amount").value = "3.000,00";
  $("cp-new-pay").value = "Cartão de Crédito"; $("cp-new-pay").dispatchEvent(new w.Event("change"));
  ok($("cp-new-inst-field").style.display === "", "parcelas aparecem no cartão");
  $("cp-new-inst").value = "6";
  const before2 = store.transactions.length;
  $("cp-new-save").click();
  ok(store.transactions.length === before2 && approvals.length === 1 && approvals[0].payload.records[0].installments === 6, "6x no cartão vai para aprovação, nada gravado");

  ok(errors.length === 0, "sem erros no fim: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
