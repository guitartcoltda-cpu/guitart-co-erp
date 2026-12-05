/* Teste — Despesa por foto: leitura da nota (QR, texto da foto, texto da
   Sefaz) e tela de conferência que lança um item por categoria.
   Uso: node test/nf-leitor.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Despesa por foto (nota do mercado) ===");

global.window = global;
require(path.join(root, "assets", "js", "nf-leitor.js"));
const P = global.NfParser;

// ---------- QR / chave ----------
const QR = "https://www.nfce.fazenda.sp.gov.br/NFCeConsultaPublica/Paginas/ConsultaQRCode.aspx?p=35261221010503001947650220001223911001499295|2|1|1|10ea92b6aaaa354af98bffe5c592baf2817a1a7d";
const q = P.parseQr(QR);
ok(q && q.key === "35261221010503001947650220001223911001499295", "QR: chave de 44 dígitos");
ok(q.cnpj === "21010503001947" && q.uf === "SP" && q.numero === "122391" && q.serie === "22" && q.year === 2026 && q.month === 12, "QR: CNPJ, UF, número, série, mês: " + JSON.stringify(q));
ok(q.url === QR, "QR: guarda o link da Sefaz");
ok(P.parseQr(QR.replace("9295|", "9294|")) === null, "QR: chave com dígito errado é recusada");
ok(P.cnpjOk("21010503001947") && !P.cnpjOk("21010503001948"), "CNPJ: dígito verificador");
ok(P.fmtCnpj("21010503001947") === "21.010.503/0019-47", "CNPJ formatado");

// ---------- texto da foto (OCR real da nota do Krill) ----------
const ocr = P.parseText(fs.readFileSync(path.join(__dirname, "nf-krill-ocr.fixture.txt"), "utf8"));
ok(/REDE KRILL SUPERMERCADOS/.test(ocr.store), "foto: estabelecimento: " + ocr.store);
ok(ocr.cnpj === "21010503001947", "foto: CNPJ: " + ocr.cnpj);
ok(ocr.date === "2026-12-04" && ocr.time === "21:43", "foto: data e hora: " + ocr.date + " " + ocr.time);
ok(ocr.total === 124.86, "foto: total da nota: " + ocr.total);
ok(ocr.payment === "Cartão de Débito", "foto: forma de pagamento: " + ocr.payment);
const it1 = ocr.items.find(i => i.seq === 1), it9 = ocr.items.find(i => i.seq === 9), it10 = ocr.items.find(i => i.seq === 10);
ok(it1 && it1.qty === 2 && it1.unitPrice === 3.99 && it1.total === 7.98, "foto: item 1 (2 x 3,99 = 7,98): " + JSON.stringify(it1));
ok(it9 && it9.unitPrice === 23.99 && it9.total === 23.99 && it9.ok, "foto: item 9 corrigido (23,39 lido → 23,99 pela conta): " + JSON.stringify(it9 && [it9.unitPrice, it9.total]));
ok(it10 && it10.unitPrice === 5.49 && it10.total === 5.49, "foto: item 10 (5,48 lido → 5,49): " + JSON.stringify(it10 && [it10.unitPrice, it10.total]));
ok(ocr.items.some(i => !i.ok), "foto: itens mal lidos ficam marcados para conferir");
ok(ocr.discountSeqs.indexOf(5) !== -1, "foto: viu o desconto do item 5");
ok(ocr.difference != null && ocr.difference !== 0, "foto: avisa que a soma não fecha com o total");
const ocr2 = P.parseText(fs.readFileSync(path.join(__dirname, "nf-krill-ocr2.fixture.txt"), "utf8"));
const merged = P.merge(ocr, ocr2);
ok(merged.items.length >= ocr.items.length && merged.total === 124.86, "duas leituras juntas: " + merged.items.length + " itens");

// segundo modelo: "Comprovante de venda" (loja de material de construção), 2 linhas por item
const cv = P.parseText(fs.readFileSync(path.join(__dirname, "nf-construir-ocr.fixture.txt"), "utf8"));
ok(cv.store === "CONSTRUIR MATERIAIS PARA CONSTRUCAO" && cv.date === "2026-12-04" && cv.payment === "Dinheiro" && cv.nonFiscal, "comprovante: loja, data, pagamento, sem valor fiscal: " + [cv.store, cv.date, cv.payment, cv.nonFiscal]);
ok(cv.items.length === 2 && cv.items[0].code === "2100002043109" && cv.items[0].qty === 1 && cv.items[0].unitPrice === 18 && cv.items[0].total === 18 && /TOMADA DUPLA/.test(cv.items[0].desc), "comprovante: item 1 (tomada): " + JSON.stringify(cv.items[0]));
ok(cv.items[1].qty === 3 && cv.items[1].unitPrice === 3.45 && cv.items[1].total === 10.35 && cv.items[1].ok && /CABO/.test(cv.items[1].desc), "comprovante: item 2 (cabo 3 x 3,45; total lido '1035.' → 10,35): " + JSON.stringify(cv.items[1]));
ok(cv.total === 28.35 && cv.totalFixed && cv.difference === 0, "comprovante: total lido 28,30/28,39 corrigido pela soma 28,35: " + cv.total);
const catsM = [{ id: "m", name: "Manutenção e Reparos" }, { id: "ci", name: "Produtos e Insumos" }];
ok(cv.items.every(i => P.suggestCategory(i, catsM).categoryId === "m"), "comprovante: tomada e cabo → Manutenção e Reparos");

// leituras piores da mesma foto (como sai no navegador do celular)
["nf-construir-ocr2.fixture.txt", "nf-construir-ocr3.fixture.txt"].forEach(f => {
  const r = P.parseText(fs.readFileSync(path.join(__dirname, f), "utf8"));
  ok(r.items.length === 2 && r.items[0].total === 18 && r.items[1].qty === 3 && r.items[1].unitPrice === 3.45 && r.items[1].total === 10.35 && r.total === 28.35 && r.difference === 0,
    f + ": valores certos mesmo com OCR ruim: " + JSON.stringify(r.items.map(i => [i.qty, i.unitPrice, i.total, i.ok])) + " total " + r.total);
  ok(r.items.some(i => !i.ok), f + ": item corrigido fica marcado para conferir");
});

// linhas isoladas
const l = P.parseItemLine("07 07898215152439 LEITE PO PIR.IN.400g 2 UN x 15,99 F 31,98");
ok(l && l.seq === 7 && l.code === "07898215152439" && l.desc === "LEITE PO PIR.IN.400g" && l.qty === 2 && l.unitPrice === 15.99 && l.total === 31.98 && l.ok, "linha limpa: " + JSON.stringify(l));
const kg = P.parseItemLine("03 2000123000005 TOMATE KG 0,512 KG x 7,98 T00 4,09");
ok(kg && kg.qty === 0.512 && kg.unit === "KG" && kg.total === 4.09, "item a granel (KG): " + JSON.stringify(kg && [kg.qty, kg.unit, kg.unitPrice, kg.total]));

// ---------- texto colado da página da Sefaz ----------
const SEFAZ = [
  "REDE KRILL SUPERMERCADOS LTDA",
  "CNPJ: 21.010.503/0019-47",
  "AV DOS CAICARAS, S/N, LOTE01 02 03 05 06 07 08, JARDIM LAS PALMAS, GUARUJA, SP",
  "ACUCAR REF DA BARRA 1KG (Código: 7896032501010 )",
  "Qtde.:2 UN: UN Vl. Unit.:   3,99\tVl. Total",
  "7,98",
  "CAFE PILAO SOLUVEL 40G (Código: 7896089088656 )",
  "Qtde.:2 UN: UN Vl. Unit.:   6,99\tVl. Total",
  "13,98",
  "REFRIG COCA COLA 2,25L (Código: 7894900701517 )",
  "Qtde.:1 UN: UN Vl. Unit.:   10,99\tVl. Total",
  "10,99",
  "AGUA SANITARIA SUPREMA 2L (Código: 7896524726518 )",
  "Qtde.:1 UN: UN Vl. Unit.:   5,79\tVl. Total",
  "5,79",
  "Qtd. total de itens:\t4",
  "Valor total R$:\t38,74",
  "Descontos R$:\t3,80",
  "Valor a pagar R$:\t34,94",
  "Forma de pagamento:\tValor pago R$:",
  "Cartão de Débito\t34,94",
  "Troco\t0,00",
  "Chave de acesso:",
  "3526 1221 0105 0300 1947 6502 2000 1223 9110 0149 9295",
  "Número: 122391 Série: 22 Emissão: 04/12/2026 21:43:02 - Via Consumidor"
].join("\n");
const s = P.parseSefazText(SEFAZ);
ok(s.items.length === 4, "Sefaz: 4 itens: " + s.items.length);
ok(s.items[0].desc === "ACUCAR REF DA BARRA 1KG" && s.items[0].code === "7896032501010" && s.items[0].qty === 2 && s.items[0].unitPrice === 3.99 && s.items[0].total === 7.98, "Sefaz: item 1 exato: " + JSON.stringify(s.items[0]));
ok(s.items[2].desc === "REFRIG COCA COLA 2,25L" && s.items[2].total === 10.99, "Sefaz: descrição com vírgula: " + s.items[2].desc);
ok(s.store === "REDE KRILL SUPERMERCADOS LTDA" && s.cnpj === "21010503001947", "Sefaz: estabelecimento e CNPJ");
ok(s.total === 34.94 && s.discount === 3.8 && s.gross === 38.74, "Sefaz: total, desconto e bruto");
ok(s.payment === "Cartão de Débito" && s.date === "2026-12-04" && s.time === "21:43", "Sefaz: pagamento e data: " + s.payment + " " + s.date);
ok(s.accessKey === "35261221010503001947650220001223911001499295", "Sefaz: chave de acesso");
// página colada numa linha só
const one = P.parseSefazText(SEFAZ.replace(/\n/g, " "));
ok(one.items.length === 4 && one.items[0].desc === "ACUCAR REF DA BARRA 1KG" && one.items[1].desc === "CAFE PILAO SOLUVEL 40G", "Sefaz em uma linha só: " + one.items.map(i => i.desc).join(" | "));
// leiaute da consulta completa (tabela de produtos)
const tab = P.parseSefazText("Dados dos Produtos e Serviços\nNum. Descrição Qtd. Unidade Comercial Valor(R$)\n1 ACUCAR REF DA BARRA 1KG 2,0000 UN 7,98\n2 TOMATE 0,5120 KG 4,09\nValor a pagar R$: 12,07");
ok(tab.items.length === 2 && tab.items[0].qty === 2 && tab.items[0].unitPrice === 3.99 && tab.items[1].unit === "KG" && tab.total === 12.07, "Sefaz (consulta completa): " + JSON.stringify(tab.items.map(i => [i.desc, i.qty, i.unit, i.unitPrice, i.total])));
// desconto geral distribuído nos itens que a foto mostrou com desconto (2 e 4)
const its = JSON.parse(JSON.stringify(s.items));
P.distributeDiscount(its, 3.8, [2, 4]);
ok(its[0].discount === 0 && its[2].discount === 0, "desconto só nos itens indicados");
ok(P.round2(its[1].discount + its[3].discount) === 3.8, "desconto distribuído soma 3,80: " + its[1].discount + " + " + its[3].discount);
ok(P.round2(its.reduce((a, i) => a + i.total - i.discount, 0)) === 34.94, "soma dos itens = total pago");

// ---------- categoria sugerida ----------
const cats = [{ id: "ci", name: "Produtos e Insumos", type: "despesa", costCenterId: "cc1" }, { id: "cl", name: "Limpeza e Higiene", type: "despesa", costCenterId: "cc1" }, { id: "co", name: "Outras Despesas", type: "despesa" }];
ok(P.suggestCategory({ desc: "DESINF.SUPR.OCEAN 2l" }, cats).categoryId === "cl", "desinfetante → Limpeza e Higiene");
ok(P.suggestCategory({ desc: "AGUA SANIT.SUPREMA 2" }, cats).categoryId === "cl", "água sanitária → Limpeza e Higiene");
ok(P.suggestCategory({ desc: "ESP.ESFR.MULT.LV4PG3" }, cats).categoryId === "cl", "esponja → Limpeza e Higiene");
ok(P.suggestCategory({ desc: "CAF.PILAO SOLUV.40g" }, cats).categoryId === "ci", "café → Produtos e Insumos (padrão)");
const hist = [{ nfItem: { code: "7896089088656", desc: "CAF.PILAO" }, categoryId: "co", date: "2026-11-01" }];
const sug = P.suggestCategory({ desc: "CAFE PILAO SOLUVEL 40G", code: "7896089088656" }, cats, hist);
ok(sug.categoryId === "co" && sug.source === "historico", "aprende: mesmo produto usa a categoria escolhida antes");

// ---------- tela de conferência (jsdom) ----------
(async () => {
  const NOW = new Date(2026, 11, 5, 10, 0, 0).getTime();
  const store = {
    categories: cats, costCenters: [{ id: "cc1", name: "Operacional" }],
    transactions: [{ id: "old", type: "despesa", status: "pago", date: "2026-11-20", description: "Café", amount: 10, categoryId: "co", nfItem: { code: "7896089088656", desc: "x" } }],
    clients: [], employees: [], products: []
  };
  const html = fs.readFileSync(path.join(root, "financeiro.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/financeiro.html", pretendToBeVisual: true });
  const w = dom.window;
  const RealDate = w.Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
  w.Date = FakeDate;
  let seq = 0; const logs = [];
  w.DB = {
    ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
    find: (t, fn) => (store[t] || []).filter(fn), findOne: (t, fn) => (store[t] || []).find(fn) || null,
    insert: (t, r) => { r = Object.assign({ id: "t" + (++seq), createdAt: new w.Date().toISOString() }, r); store[t].push(r); return r; },
    update: (t, id, p) => Object.assign(store[t].find(x => x.id === id), p), batch: fn => fn(), uid: p => p + "_" + (++seq),
    log: (a, b) => logs.push(a + ": " + b), getAttachmentFull: () => Promise.resolve(null), getSettings: () => ({})
  };
  w.CurrentUser = { get: () => ({ id: "u1", firstName: "Luiza", lastName: "Morais", role: "Gerente" }) };
  const errors = [];
  w.addEventListener("error", e => errors.push(e.message));
  ["utils.js", "nf-leitor.js", "nf-despesa.js"].forEach(f => w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")));
  const toasts = []; w.Toast.show = m => toasts.push(m);
  w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
  let saved = 0; w.addEventListener("salao:nf-saved", () => saved++);
  const d = w.document, $ = id => d.getElementById(id);
  ok(!!$("btn-new-txn-photo"), "botão Despesa por foto na tela Lançamentos");
  $("btn-new-txn-photo").click();
  ok(!!$("nf-cam") && $("nf-cam").getAttribute("capture") === "environment" && /image/.test($("nf-cam").accept), "tirar foto na hora (câmera traseira)");
  ok(/pdf/.test($("nf-file").accept), "escolher imagem ou PDF do aparelho");
  w.Modal.close();

  // conferência com o resultado da leitura da foto + QR
  const att = { name: "nota.jpg", type: "image/jpeg", size: 10, dataUrl: "data:image/jpeg;base64,AAAA" };
  w.NfDespesa.openReview({ parsed: w.NfParser.parseText(fs.readFileSync(path.join(__dirname, "nf-krill-ocr.fixture.txt"), "utf8")), qr: w.NfParser.parseQr(QR), attachment: att });
  const box = () => d.querySelector(".modal-box");
  const txt = () => box().textContent.replace(/\s+/g, " ");
  ok(/Conferir nota do mercado/.test(txt()) && $("nf-store").value === "REDE KRILL SUPERMERCADOS LTDA" && $("nf-date").value === "2026-12-04" && $("nf-pay").value === "Cartão de Débito", "conferência: cabeçalho preenchido");
  ok(/CNPJ 21\.010\.503\/0019-47/.test(txt()) && /Nota nº 122391 série 22/.test(txt()) && /QR Code lido/.test(txt()), "conferência: CNPJ e número da nota pelo QR");
  ok(box().querySelector('a[href^="https://www.nfce.fazenda.sp.gov.br"]'), "botão Abrir na Sefaz");
  ok(box().querySelectorAll(".nf-item").length >= 8 && box().querySelectorAll(".nf-item-check").length >= 1, "conferência: itens lidos, duvidosos marcados");
  ok(/Diferença/.test(txt()), "conferência: mostra a diferença para o total");

  // colar itens da Sefaz
  $("nf-paste-toggle").click();
  $("nf-paste").value = SEFAZ;
  $("nf-paste-apply").click();
  ok(box().querySelectorAll(".nf-item").length === 4 && box().querySelectorAll(".nf-item-check").length === 0, "Sefaz colada: 4 itens exatos, nada a conferir");
  ok(/Soma confere com o total da nota/.test(txt()), "Sefaz colada: soma confere (desconto distribuído): " + (txt().match(/Soma dos itens[^R]*R\$\s?[\d.,]+/) || [""])[0]);
  const rows = [...box().querySelectorAll(".nf-item")];
  const catOf = i => rows[i].querySelector('[data-f="categoryId"]').value;
  ok(catOf(0) === "ci" && catOf(3) === "cl" && catOf(1) === "co", "categorias sugeridas (padrão, limpeza, aprendida): " + [0, 1, 2, 3].map(catOf));
  // Luiza corrige: descrição, quantidade e categoria
  const desc0 = rows[0].querySelector('[data-f="desc"]'); desc0.value = "Açúcar refinado 1kg"; desc0.dispatchEvent(new w.Event("input", { bubbles: true }));
  const cat2 = rows[2].querySelector('[data-f="categoryId"]'); cat2.value = "co"; cat2.dispatchEvent(new w.Event("change", { bubbles: true }));
  // tira o refrigerante e vê a soma mudar
  const inc2 = rows[2].querySelector('[data-f="include"]'); inc2.checked = false; inc2.dispatchEvent(new w.Event("change", { bubbles: true }));
  ok(/Lançar 3 despesas/.test($("nf-save").textContent), "item desmarcado não entra: " + $("nf-save").textContent);
  inc2.checked = true; inc2.dispatchEvent(new w.Event("change", { bubbles: true }));
  $("nf-save").click();
  await wait(20);
  const novos = store.transactions.filter(t => t.nfGroup);
  ok(novos.length === 4 && saved === 1, "salvar: 4 lançamentos, um por item: " + novos.length);
  ok(novos.every(t => t.type === "despesa" && t.status === "pago" && t.date === "2026-12-04" && t.paymentMethod === "Cartão de Débito" && t.nfKey === q.key && t.nfCnpj === "21010503001947"), "salvar: despesa paga, data, pagamento e chave da nota");
  ok(novos[0].description === "Açúcar refinado 1kg — REDE KRILL SUPERMERCADOS" && novos[0].categoryId === "ci" && novos[0].costCenterId === "cc1", "salvar: descrição corrigida + mercado, categoria e centro de custo: " + novos[0].description);
  ok(novos[2].categoryId === "co" && novos[3].categoryId === "cl", "salvar: cada item na sua categoria");
  ok(P.round2(novos.reduce((a, t) => a + t.amount, 0)) === 34.94, "salvar: soma = total pago (com desconto): " + novos.map(t => t.amount));
  ok(novos[0].attachment && novos[0].attachment.dataUrl && !novos[1].attachment && novos[1].attachmentRef === novos[0].id, "foto anexada uma vez; os outros itens apontam para ela");
  ok(novos[0].nfItem.code === "7896032501010" && novos[0].nfItem.qty === 2 && novos[0].nfItem.unitPrice === 3.99, "detalhe do item guardado (código, qtd, unitário)");
  ok(logs.some(x => /Lançou nota de REDE KRILL SUPERMERCADOS LTDA nº 122391 por foto: 4 despesa\(s\), total R\$\s?34,94/.test(x.replace(/ /g, " "))), "registrado no log: " + logs.join(" | "));
  ok(!box(), "pop-up fecha depois de salvar");

  // mesma nota de novo: avisa que já foi lançada
  w.NfDespesa.openReview({ parsed: w.NfParser.parseSefazText(SEFAZ), qr: w.NfParser.parseQr(QR), attachment: null });
  ok(/já foi lançada em 04\/12\/2026 por Luiza Morais/.test(txt()), "nota repetida: aviso de lançamento em dobro");
  $("nf-save").click();
  await wait(10);
  ok(d.getElementById("stacked-confirm-overlay") && store.transactions.filter(t => t.nfGroup).length === 4, "nota repetida: pede confirmação antes de lançar");
  w.Modal.close(); const so = d.getElementById("stacked-confirm-overlay"); if (so) so.remove();

  // validação: item sem valor não deixa salvar
  w.NfDespesa.openReview({ parsed: { store: "Mercado X", items: [{ seq: 1, desc: "ITEM", qty: 1, unitPrice: null, ok: false }], warnings: [] }, qr: null, attachment: null });
  $("nf-save").click();
  ok(toasts.some(t => /Confira o\(s\) item\(ns\) 1/.test(t)) && store.transactions.filter(t => t.nfGroup).length === 4, "item sem valor: não salva e aponta o item");
  w.Modal.close();
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
