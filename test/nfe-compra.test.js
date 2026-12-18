/* Teste — Importar Nota de Compra (NF-e): leitura do XML e da DANFE
   escaneada (OCR real da nota Lowell 1.579.605), ligação com os produtos do
   estoque, tela de conferência e gravação (estoque + boletos).
   Uso: node test/nfe-compra.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Importar Nota de Compra (NF-e) ===");

global.window = global;
require(path.join(root, "assets", "js", "nfe-compra-parser.js"));
const P = global.NfeCompra;
const KEY = "35261207221340000191550010015796051006286057";
const p1 = fs.readFileSync(path.join(__dirname, "nfe-lowell-p1.fixture.txt"), "utf8");
const p2 = fs.readFileSync(path.join(__dirname, "nfe-lowell-p2.fixture.txt"), "utf8");
const PRODUCTS = JSON.parse(fs.readFileSync(path.join(__dirname, "nfe-produtos.fixture.json"), "utf8"));

// ---------- básicos ----------
ok(P.keyDigitOk(KEY) && !P.keyDigitOk(KEY.slice(0, 43) + "8"), "chave: dígito verificador");
const ki = P.keyInfo(KEY);
ok(ki.cnpj === "07221340000191" && ki.numero === "1579605" && ki.serie === "1", "chave: CNPJ, número e série");
ok(P.snapCfop("5916", ["5102", "5910"]).cfop === "5910" && P.snapCfop("5402", ["5102", "5910"]).cfop === "5102" && P.snapCfop("5102", ["5102"]).fixed === false, "CFOP lido errado é encaixado nos CFOPs da nota");
ok(P.isBonusCfop("5910") && P.isBonusCfop("6911") && !P.isBonusCfop("5102"), "CFOP de brinde/bonificação");
ok(JSON.stringify(P.packageFromDesc("SHAMPOO PRO LAVATÓRIO 2,5L")) === '{"unit":"ml","size":2500}' && P.packageFromDesc("DESCOLORANTE 400G").size === 400, "embalagem pela descrição");
const li = P.parseItemLine("05.400.00004 | COLORAÇÃO 5.0 CASTANHO CLARO | |33059000/000| 5102]  4,00]UN     38,90      155,60      155,60) 25,00     38,90) 0,00) 0,00", ["5102", "5910"]);
ok(li && li.code === "05.400.00004" && li.desc === "COLORAÇÃO 5.0 CASTANHO CLARO" && li.qty === 4 && li.unitPrice === 38.9 && li.total === 155.6 && li.cfop === "5102" && !li.check, "linha de item da DANFE: " + JSON.stringify(li));

// ---------- DANFE escaneada (as duas páginas) ----------
const d = P.merge([P.parseDanfeText(p1), P.parseDanfeText(p2)]);
ok(d.key === KEY && d.number === "1579605" && d.numberFmt === "1.579.605", "DANFE: chave e número (a chave da pág. 1 saiu ilegível, veio da pág. 2)");
ok(/LOWELL COSM[EÉ]TICOS DO BRASIL LTDA/.test(d.supplier.name) && d.supplier.cnpj === "07221340000191", "DANFE: fornecedor e CNPJ");
ok(d.issueDate === "2026-12-14" && d.entryDate === "2026-12-16", "DANFE: emissão e saída");
ok(d.financialValue === 1487.9, "DANFE: valor financeiro");
ok(d.installments.length === 3 && d.installments.map(p => p.dueDate).join() === "2027-01-05,2027-01-25,2027-02-14" && d.installments.map(p => p.amount).join() === "495.97,495.97,495.96", "DANFE: 3 boletos (o último, cortado no OCR, fecha com o valor financeiro): " + JSON.stringify(d.installments));
ok(d.items.length === 17, "DANFE: 17 itens: " + d.items.length);
ok(d.items.filter(i => i.bonus).length === 8 && d.sumPurchased === 1487.9 && d.sumBonus === 774.9, "DANFE: 9 comprados (1.487,90) e 8 brindes (774,90)");
ok(d.checks.length === 0, "DANFE: somas conferem com os totais por CFOP e o total de produtos: " + d.checks.join(" | "));
ok(d.totals.vProd === 2262.8 && d.totals.vNF === 2262.8 && d.totals.vDesc === 0, "DANFE: quadro de totais lido");
const i6 = d.items[5];
ok(i6.desc === "COLORAÇÃO 9.0 LOURO MUITO CLARO" && i6.cfop === "5102" && i6.check, "DANFE: tom lido 5.0 corrigido para 9.0 pela descrição (louro muito claro) e marcado: " + i6.desc);
const i9 = d.items[8];
ok(i9.desc === "COLORAÇÃO 5.7 CASTANHO CLARO MARROM" && i9.check, "DANFE: início ilegível (\"RR\") volta a ser COLORAÇÃO + descrição de 2 linhas: " + i9.desc);
ok(d.items[9].cfop === "5910" && d.items[9].bonus, "DANFE: CFOP 5916 (OCR) vira 5910 brinde");
ok(d.items.find(i => /0\.34/.test(i.desc)).unitPrice === 48.5, "DANFE: tonalizante 0.34 a 48,50");
ok(d.items.every(i => i.bonus ? i.unitCost === 0 : i.unitCost === i.unitPrice), "DANFE: custo dos comprados = unitário (sem frete/IPI/desconto); brinde sem custo");

// ---------- a mesma nota lida pelo leitor do navegador (tesseract.js) — mais erros de OCR ----------
const j1 = fs.readFileSync(path.join(__dirname, "nfe-lowell-js-p1.fixture.txt"), "utf8");
const j2 = fs.readFileSync(path.join(__dirname, "nfe-lowell-js-p2.fixture.txt"), "utf8");
const dj = P.merge([P.parseDanfeText(j1), P.parseDanfeText(j2)]);
ok(dj.key === KEY, "OCR do navegador: chave remontada (letras no lugar de dígitos + 1 caractere a mais), conferida pelo dígito verificador: " + dj.key);
ok(dj.items.length === 17 && dj.sumPurchased === 1487.9 && dj.sumBonus === 774.9 && dj.checks.length === 0, "OCR do navegador: 17 itens, somas conferem: " + dj.items.length + " " + dj.checks.join(" | "));
ok(dj.installments.length === 3 && dj.installments[2].amount === 495.96 && dj.installments[2].fixed && dj.warnings.some(w => /parcela saiu ilegível/.test(w)), "OCR do navegador: 3ª parcela sem valor legível completada pelo valor financeiro");
const dsc = dj.items.find(i => /DUSY/.test(i.desc));
ok(dsc.cfop === "5910" && dsc.bonus && dsc.check, "OCR do navegador: CFOP \"56910\" vira 5910 (CFOP declarado na página 2)");
ok(dj.items[1].qty === 4 && dj.items[1].check && /lida como 400/.test(dj.items[1].notes.join()), "OCR do navegador: quantidade \"400\" corrigida para 4 pela conta e marcada");
ok(dj.items[5].desc === "COLORAÇÃO 9.0 LOURO MUITO CLARO", "OCR do navegador: lixo do NCM (\"7 Iazossonoloco\") tirado da descrição: " + dj.items[5].desc);
ok(dj.items[4].code === "06.460.00007" && dj.items[9].desc === "COLORAÇÃO 7.7 LOURO MARROM", "OCR do navegador: código com espaço e \"coLORAÇÃO\" normalizado");
const m929 = P.matchProducts(dj.items[10], PRODUCTS, { supplierName: dj.supplier.name, ocr: true });
ok(m929.length === 1 && m929[0].how === "tom-parecido" && m929[0].product.name === "Tinta 9.89 LOWELL", "tom 9.29 (não existe) com PÉROLA no nome → sugere 9.89 para conferir");
ok(P.matchProducts(dj.items[8], PRODUCTS, { supplierName: dj.supplier.name, ocr: true }).length === 0, "tom 5.7 com MARROM no nome é coerente → produto novo (não confunde com 5.0)");
ok(P.nuanceConflict("9.29", "LOURO MUITO CLARO PÉROLA") && !P.nuanceConflict("9.89", "LOURO MUITO CLARO PÉROLA") && !P.nuanceConflict("7.0", "LOURO"), "reflexo da cor confere o tom");

// ---------- a mesma nota lida no Chrome do salão (teste ao vivo) — mais variações de OCR ----------
const cpages = fs.readFileSync(path.join(__dirname, "nfe-lowell-chrome.fixture.txt"), "utf8").split(/=====PAGE\d\n/).filter(Boolean);
const dc = P.merge(cpages.map(t => P.parseDanfeText(t))); // aqui a página 2 veio primeiro
ok(dc.key === KEY && dc.financialValue === 1487.9, "Chrome: chave e valor financeiro (não pega o \"VALOR FINANCEIRO R$0,00\" dos brindes): " + dc.financialValue);
ok(dc.items.length === 17 && dc.sumPurchased === 1487.9 && dc.sumBonus === 774.9 && dc.checks.length === 0, "Chrome: 17 itens e somas conferem: " + dc.items.length + " " + dc.checks.join(" | "));
ok(dc.items[5].desc === "COLORAÇÃO 9.0 LOURO MUITO CLARO" && dc.items[5].unitPrice === 38.9 && dc.items[5].check, "Chrome: \"S$.0\" + unitário 38,99 corrigidos (tom 9.0 pela descrição, 38,90 pela conta)");
ok(dc.items[15].unit === "UN" && dc.items[15].cfop === "5910" && /7\.73/.test(dc.items[15].desc), "Chrome: unidade \"JUN\" lida como UN e CFOP 6910 → 5910");
ok(dc.supplier.name === "LOWELL COSMÉTICOS DO BRASIL LTDA", "Chrome: fornecedor sem lixo (\"AC LADO DE: —\"): " + dc.supplier.name);

// ---------- BOLETOS junto com a nota ----------
function m10(n) { let s = 0, w = 2; for (let i = n.length - 1; i >= 0; i--) { let p = +n[i] * w; s += p > 9 ? Math.floor(p / 10) + p % 10 : p; w = w === 2 ? 1 : 2; } return (10 - s % 10) % 10; }
function m11(n) { let s = 0, w = 2; for (let i = n.length - 1; i >= 0; i--) { s += +n[i] * w; w = w === 9 ? 2 : w + 1; } const d = 11 - s % 11; return d === 0 || d > 9 ? 1 : d; }
function factorOf(iso) { return 1000 + Math.round((new Date(iso + "T12:00:00Z") - new Date("2025-02-22T12:00:00Z")) / 864e5); }
function linha(due, cents, livre) {
  const fv = String(factorOf(due)).padStart(4, "0") + String(cents).padStart(10, "0");
  const dv = m11("2379" + fv + livre);
  const f1 = "2379" + livre.slice(0, 5), f2 = livre.slice(5, 15), f3 = livre.slice(15, 25);
  const d = f1 + m10(f1) + f2 + m10(f2) + f3 + m10(f3) + dv + fv;
  return d.slice(0, 5) + "." + d.slice(5, 10) + " " + d.slice(10, 15) + "." + d.slice(15, 21) + " " + d.slice(21, 26) + "." + d.slice(26, 32) + " " + d[32] + " " + d.slice(33);
}
function boletoTxt(due, cents, livre, withLine) {
  const br = due.split("-").reverse().join("/"), val = (cents / 100).toFixed(2).replace(".", ",");
  return (withLine ? "Bradesco   237-2   " + linha(due, cents, livre) + "\n" : "Bradesco   237-2   2379x ilegível\n") +
    "Local de Pagamento                                   Vencimento\nPagável preferencialmente na rede Bradesco           " + br + "\n" +
    "Beneficiário   LOWELL COSMETICOS DO BRASIL LTDA       Agência/Código Beneficiário\n" +
    "Data do Documento   Nº do Documento   Espécie Doc   Aceite   Nosso Número\n14/12/2026   1579605/1   DM   N\n" +
    "Carteira   Espécie   Quantidade   Valor   (=) Valor do Documento\n09   R$            " + val + "\nPagador DESTINATARIO EXEMPLO\nFicha de Compensação   Autenticação Mecânica\n";
}
const LIVRE = "1234567890123456789012345";
const bt1 = boletoTxt("2027-01-05", 49597, LIVRE, true);
ok(P.isBoletoText(bt1) && !P.isBoletoText(p1) && !P.isBoletoText(p2), "reconhece boleto x DANFE");
const pb1 = P.parseBoleto(bt1, "2026-12-14");
ok(pb1.line && pb1.line.length === 47 && pb1.fromLine && pb1.dueDate === "2027-01-05" && pb1.amount === 495.97 && pb1.labelsAgree, "boleto: linha digitável conferida (DVs) → vencimento e valor: " + JSON.stringify(pb1));
ok(P.dueFromFactor(1000, "2026-12-01") === "2025-02-22" && P.dueFromFactor(9999, "2024-12-01") === "2025-02-21", "fator de vencimento (recomeço em 22/02/2025)");
const pb2 = P.parseBoleto(boletoTxt("2027-02-14", 49596, LIVRE, false), "2026-12-14");
ok(!pb2.line && pb2.dueDate === "2027-02-14" && pb2.amount === 495.96, "boleto sem linha legível: lê pelos campos Vencimento / Valor do Documento: " + JSON.stringify(pb2));
const pbBad = P.parseBoleto(bt1.replace(/(\d{5}\.\d{5}) /, (m0, a) => a.slice(0, 4) + ((+a[4] + 1) % 10) + a.slice(5) + " "), "2026-12-14");
ok(!pbBad.line && pbBad.dueDate === "2027-01-05", "linha digitável com dígito errado é ignorada (cai nos campos)");
const mb = P.matchBoletos([{ dueDate: "2027-01-05", amount: 495.97 }, { dueDate: "2027-01-25", amount: 495.97 }, { dueDate: "2027-02-14", amount: 495.96 }],
  [{ dueDate: "2027-02-14", amount: 495.96 }, { dueDate: "2027-01-05", amount: 495.97 }, { dueDate: "2027-01-25", amount: 495.97 }]);
ok(mb.join() === "1,2,0", "cada boleto vai para a parcela do mesmo vencimento: " + mb);
ok(P.matchBoletos([{ dueDate: "2027-01-05", amount: 10 }], [{ dueDate: "2027-03-01", amount: 99 }]).join() === "-1", "boleto que não bate com nenhuma parcela não é ligado");

// ---------- XML ----------
function det(n, code, desc, cfop, qty, vu, extra) {
  return `<det nItem="${n}"><prod><cProd>${code}</cProd><cEAN>SEM GTIN</cEAN><xProd>${desc}</xProd><NCM>33059000</NCM><CFOP>${cfop}</CFOP><uCom>UN</uCom><qCom>${qty.toFixed(4)}</qCom><vUnCom>${vu.toFixed(10)}</vUnCom><vProd>${(qty * vu).toFixed(2)}</vProd>${extra || ""}</prod><imposto><IPI><IPITrib><vIPI>${n === 1 ? "4.00" : "0.00"}</vIPI></IPITrib></IPI></imposto></det>`;
}
const XML = `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${KEY}" versao="4.00">
<ide><serie>1</serie><nNF>1579605</nNF><dhEmi>2026-12-14T06:19:00-03:00</dhEmi><dhSaiEnt>2026-12-16T06:08:00-03:00</dhSaiEnt></ide>
<emit><CNPJ>07221340000191</CNPJ><xNome>LOWELL COSMETICOS DO BRASIL LTDA</xNome></emit>
${det(1, "06.400.00006", "COLORACAO 7.0 LOURO UNICA", "5102", 5, 38.9, "<vDesc>9.45</vDesc>")}
${det(2, "06.405.00033", "TONALIZANTE 0.34 MIX DOURADO ACOBREADO UNICA", "5910", 1, 48.5)}
${det(3, "04.200.00042004", "SHAMPOO PRO LAVATORIO 2,5L", "5102", 1, 125.6)}
<total><ICMSTot><vProd>368.60</vProd><vDesc>9.45</vDesc><vIPI>4.00</vIPI><vNF>314.65</vNF></ICMSTot></total>
<cobr><fat><nFat>1579605</nFat><vOrig>320.05</vOrig><vLiq>310.65</vLiq></fat><dup><nDup>001</nDup><dVenc>2027-01-05</dVenc><vDup>155.33</vDup></dup><dup><nDup>002</nDup><dVenc>2027-01-25</dVenc><vDup>155.32</vDup></dup></cobr>
<pag><detPag><tPag>15</tPag><vPag>310.65</vPag></detPag></pag><infAdic><infCpl>PEDIDO(S): 267070</infCpl></infAdic></infNFe></NFe></nfeProc>`;
const x = P.parseXml(XML, new JSDOM("").window.DOMParser);
ok(x.source === "xml" && x.key === KEY && x.number === "1579605" && x.series === "1" && x.issueDate === "2026-12-14", "XML: chave, número, série, emissão");
ok(x.supplier.cnpj === "07221340000191" && x.items.length === 3 && x.items[0].code === "06.400.00006", "XML: fornecedor e itens com código exato");
ok(x.items[0].unitCost === 37.81 && x.items[1].bonus && x.items[1].unitCost === 0 && x.items[2].unitCost === 125.6, "XML: custo com desconto e IPI do item (5×38,90 −9,45 +4,00)/5 = 37,81: " + x.items.map(i => i.unitCost));
ok(x.installments.length === 2 && x.installments[1].dueDate === "2027-01-25" && x.financialValue === 310.65 && x.paymentHint === "Boleto" && x.order === "267070", "XML: duplicatas, valor líquido, forma (boleto) e pedido");
let bad = null; try { P.parseXml("<html></html>", new JSDOM("").window.DOMParser); } catch (e) { bad = e.message; }
ok(/não é de uma NF-e/.test(bad || ""), "XML que não é NF-e é recusado");

// ---------- ligação com o estoque ----------
const ctx = { supplierName: d.supplier.name, cnpj: d.supplier.cnpj };
const name = it => (P.matchProducts(it, PRODUCTS, ctx)[0] || {}).product;
const expect = ["Shampoo Lavatório", "Tinta 5.0 LOWELL", "Tinta 6.0 LOWELL", "Tinta 7.0 LOWELL", "Tinta 8.0 LOWELL", "Tinta 9.0 LOWELL", "Tinta 10.0 LOWELL", "Tinta 8.1 LOWELL", null, "Tinta 7.7 LOWELL", "Tinta 9.89 LOWELL", "Tinta 12.89 LOWELL", "Descolorante em Pó", "Descolorante em Pó", "Tinta 10.31 LOWELL", "Tinta 7.73 LOWELL", "Tinta 0.34 LOWELL"];
const got = d.items.map(i => (name(i) || {}).name || null);
ok(JSON.stringify(got) === JSON.stringify(expect), "liga cada item ao produto certo (coloração/tonalizante = Tinta, tom exato, só LOWELL): " + JSON.stringify(got));
ok(!P.matchProducts({ desc: "COLORAÇÃO 7.0 LOURO" }, PRODUCTS, ctx).some(m => /VIGNES|TRUSS/.test(m.product.name)), "não liga a tinta de outra marca com o mesmo tom");
ok(!P.matchProducts({ desc: "COLORAÇÃO 5.7 CASTANHO CLARO MARROM" }, PRODUCTS, ctx).some(m => m.product.name === "Tinta 5.07 LOWELL"), "5.7 não é 5.07");
const sug = P.suggestNewProduct(d.items[8], PRODUCTS, ctx);
ok(sug.name === "Tinta 5.7 LOWELL" && sug.packageUnit === "g" && sug.packageSize === 60 && sug.supplier === "LOWELL" && sug.type === "uso_interno", "produto novo segue o padrão dos outros (Tinta 5.7 LOWELL, 60 g): " + JSON.stringify(sug));
const linked = PRODUCTS.map(p => p.name === "Tinta 7.0 LOWELL" ? Object.assign({}, p, { nfeLinks: [{ cnpj: "07221340000191", code: "06.400.00006", desc: "X" }] }) : p);
const lm = P.matchProducts({ code: "06.400.00006", desc: "QUALQUER NOME" }, linked, ctx);
ok(lm.length === 1 && lm[0].how === "vinculo" && lm[0].product.name === "Tinta 7.0 LOWELL", "vínculo salvo: a próxima nota já vem ligada pelo código do fornecedor");
ok(P.stockFactor({ unit: "KG" }, { packageUnit: "g", packageSize: 400 }) === 2.5 && P.stockFactor({ unit: "UN" }, { packageUnit: "g", packageSize: 60 }) === 1, "fator de conversão (1 KG = 2,5 potes de 400 g; UN = 1)");

// ---------- tela de conferência + gravação (jsdom) ----------
(async () => {
  const NOW = new Date(2026, 11, 17, 15, 0, 0).getTime();
  const store = {
    products: JSON.parse(JSON.stringify(PRODUCTS)),
    categories: [{ id: "c-ins", name: "Produtos e Insumos", type: "despesa" }, { id: "c-rev", name: "Produtos para Revenda (compra)", type: "despesa" }, { id: "c-out", name: "Outras Despesas", type: "despesa" }],
    costCenters: [{ id: "cc-adm", name: "Administrativo" }, { id: "cc-op", name: "Operacional - Salão" }],
    transactions: [], stockMovements: []
  };
  const html = fs.readFileSync(path.join(root, "estoque.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/estoque.html", pretendToBeVisual: true });
  const w = dom.window;
  const RealDate = w.Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
  w.Date = FakeDate;
  let seq = 0; const logs = [], merges = [];
  w.DB = {
    ready: Promise.resolve(), all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
    insert: (t, r) => { r = Object.assign({ id: "n" + (++seq), createdAt: new w.Date().toISOString() }, r); store[t].push(r); return r; },
    update: (t, id, p) => Object.assign(store[t].find(x => x.id === id), p), batch: fn => fn(),
    mergeRecordUpdate: (t, id, fn) => { const r = store[t].find(x => x.id === id); const patch = fn(r); merges.push({ id, patch }); return Object.assign(r, patch); },
    log: (a, b) => logs.push(a + ": " + b), getSettings: () => ({})
  };
  w.CurrentUser = { get: () => ({ id: "u-luiza", firstName: "Luiza", lastName: "Morais", role: "Gerente" }) };
  const errors = [];
  w.addEventListener("error", e => errors.push(e.message));
  ["utils.js", "nfe-compra-parser.js", "nfe-compra.js"].forEach(f => w.eval(fs.readFileSync(path.join(root, "assets", "js", f), "utf8")));
  const toasts = []; w.Toast.show = m => toasts.push(m);
  w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
  let imported = 0; w.addEventListener("salao:nfe-imported", () => imported++);
  const doc = w.document, $ = id => doc.getElementById(id);
  const box = () => doc.querySelector(".modal-box");
  const txt = () => (box() ? box().textContent.replace(/\s+/g, " ") : "");

  ok(!!$("btn-import-nfe") && /Importar Nota de Compra/.test($("btn-import-nfe").textContent), "botão Importar Nota de Compra no Estoque");
  $("btn-import-nfe").click();
  ok($("nfc-file") && $("nfc-file").multiple && /xml/.test($("nfc-file").accept) && /pdf/.test($("nfc-file").accept), "escolher XML, PDF ou imagem (vários arquivos)");
  w.Modal.close();

  const parsed = w.NfeCompra.merge([w.NfeCompra.parseDanfeText(p1), w.NfeCompra.parseDanfeText(p2)]);
  parsed.ocr = true;
  const file = new w.File(["%PDF-1.4 teste"], "WhatsApp Scan.pdf", { type: "application/pdf" });
  w.NfeCompraUI.openReview({ parsed, pages: [], files: [file] });
  ok(/Conferir nota de compra nº 1\.579\.605/.test(txt()) && $("nfc-supplier").value === "Lowell Cosméticos do Brasil Ltda" && $("nfc-issue").value === "2026-12-14" && $("nfc-entry").value === "2026-12-17", "conferência: cabeçalho (fornecedor, número, emissão, entrada = hoje)");
  ok(/CNPJ 07\.221\.340\/0001-91/.test(txt()) && /Chave 3526 1207/.test(txt()) && /Pedido 287070/.test(txt()), "conferência: CNPJ, chave e pedido");
  ok(/Lido pela imagem/.test(txt()), "conferência: avisa que foi lido pela imagem");
  const items = () => [...box().querySelectorAll(".nf-item")];
  ok(items().length === 17 && box().querySelectorAll(".nfc-bonus").length >= 8, "17 itens, brindes identificados");
  ok(items()[5].classList.contains("nf-item-check") && /ajustado para 9\.0/.test(items()[5].textContent), "item com tom corrigido aparece para conferir");
  const sel = i => items()[i].querySelector('[data-f="productId"]');
  const byId = id => store.products.find(p => p.id === id);
  ok(byId(sel(1).value).name === "Tinta 5.0 LOWELL" && byId(sel(14).value).name === "Tinta 10.31 LOWELL", "produto sugerido em cada item");
  ok(sel(8).value === "__new" && items()[8].querySelector('[data-f="np.name"]').value === "Tinta 5.7 LOWELL", "item sem produto: cadastrar novo com nome sugerido");
  ok($("nfc-cat").value === "c-ins" && $("nfc-cc").value === "cc-op" && $("nfc-pay").value === "Boleto", "boletos: categoria Produtos e Insumos, centro Operacional, forma Boleto");
  ok(box().querySelectorAll(".nfc-bill").length === 3 && /Total dos boletos: R\$\s?1\.487,90/.test(txt()) && /confere com o valor financeiro/.test(txt()), "3 boletos somando o valor financeiro");
  ok(/Itens comprados \(incluídos\)\s?R\$\s?1\.487,90/.test(txt()) && /Brindes \/ bonificação \(sem custo\)\s?R\$\s?774,90/.test(txt()), "resumo: comprados e brindes");
  // custo: padrão = não altera; modo efetivo rateia os brindes
  ok($("nfc-costmode").value === "keep" && items()[1].querySelector('[data-f="cost"]').disabled, "custo dos produtos existentes não muda por padrão");
  $("nfc-costmode").value = "efetivo"; $("nfc-costmode").dispatchEvent(new w.Event("change", { bubbles: true }));
  ok(items()[1].querySelector('[data-f="cost"]').value === "25,58" && items()[7].querySelector('[data-f="cost"]').value === "25,58" && /65,75%/.test(txt()), "custo efetivo: 38,90 × (1.487,90 ÷ 2.262,80) = 25,58, brinde também");
  $("nfc-costmode").value = "keep"; $("nfc-costmode").dispatchEvent(new w.Event("change", { bubbles: true }));
  // Luiza atualiza só o custo do shampoo (preço da nota)
  const up0 = items()[0].querySelector('[data-f="updateCost"]'); up0.checked = true; up0.dispatchEvent(new w.Event("change", { bubbles: true }));
  // e desmarca o item 3 (não chegou)
  const inc = items()[2].querySelector('[data-f="include"]'); inc.checked = false; inc.dispatchEvent(new w.Event("change", { bubbles: true }));
  ok(/Itens comprados \(incluídos\)\s?R\$\s?1\.293,40/.test(txt()), "desmarcar item tira do resumo");
  const inc2 = items()[2].querySelector('[data-f="include"]'); inc2.checked = true; inc2.dispatchEvent(new w.Event("change", { bubbles: true }));

  // item que não foi lido: adicionar à mão
  $("nfc-add-item").click();
  ok(items().length === 18 && items()[17].querySelector('[data-f="desc"]') && items()[17].querySelector('[data-f="productId"]').value === "__skip", "adicionar item à mão (começa sem entrar no estoque)");
  const dsc18 = items()[17].querySelector('[data-f="desc"]'); dsc18.value = "COLORAÇÃO 6.0 LOURO ESCURO"; dsc18.dispatchEvent(new w.Event("change", { bubbles: true }));
  ok(byId(items()[17].querySelector('[data-f="productId"]').value).name === "Tinta 6.0 LOWELL", "item manual: ao escrever a descrição, liga ao produto");
  const in18 = items()[17].querySelector('[data-f="include"]'); in18.checked = false; in18.dispatchEvent(new w.Event("change", { bubbles: true }));
  const before = id => PRODUCTS.find(p => p.id === id);
  const idOf = n => store.products.find(p => p.name === n).id;
  $("nfc-save").click();
  await wait(30);
  ok(!box() && imported === 1, "gravou e fechou");
  const mv = store.stockMovements;
  ok(mv.length === 17 && mv.every(m => m.type === "entrada" && m.date === "2026-12-17" && m.nfeKey === KEY && m.nfeNumber === "1579605" && m.createdByName === "Luiza Morais"), "17 entradas no estoque, com a chave da nota e quem confirmou");
  ok(mv.filter(m => m.reason === "bonificacao").length === 8 && mv.filter(m => m.reason === "compra").length === 9, "motivo: 9 compras e 8 bonificações");
  ok(mv.find(m => m.reason === "compra" && m.productId === idOf("Tinta 5.0 LOWELL")).unitCost === 38.9 && mv.filter(m => m.reason === "bonificacao").every(m => m.unitCost === 0), "custo registrado na movimentação (brinde = 0)");
  ok(mv.find(m => m.productId === idOf("Tinta 7.7 LOWELL")).displayQuantity === 300 && mv.find(m => m.productId === idOf("Tinta 7.7 LOWELL")).displayUnit === "g", "movimentação mostra também em gramas (5 × 60 g)");
  const t77 = store.products.find(p => p.name === "Tinta 7.7 LOWELL"), desc = store.products.find(p => p.name === "Descolorante em Pó");
  ok(t77.currentStock === before(t77.id).currentStock + 5 && desc.currentStock === before(desc.id).currentStock + 4, "estoque somado (7.7: +5; descolorante comprado 3 + brinde 1 = +4)");
  ok(merges.length === 15 && merges.every(m => "currentStock" in m.patch), "estoque somado sobre o valor do servidor (mergeRecordUpdate) — 15 produtos");
  const sh = store.products.find(p => p.name === "Shampoo Lavatório");
  ok(sh.costPrice === 125.6 && t77.costPrice === 21.2 && store.products.find(p => p.name === "Tinta 5.0 LOWELL").costPrice === 21.2, "custo: só o shampoo (marcado) foi atualizado; tintas mantêm 21,20");
  ok((sh.nfeLinks || []).some(l => l.cnpj === "07221340000191" && l.code === "04.200.00042"), "vínculo código do fornecedor → produto salvo");
  const novo = store.products.find(p => p.name === "Tinta 5.7 LOWELL");
  ok(novo && novo.currentStock === 3 && novo.packageUnit === "g" && novo.packageSize === 60 && novo.costPrice === 38.9 && novo.supplier === "LOWELL" && novo.type === "uso_interno", "produto novo cadastrado com 3 un: " + JSON.stringify(novo && [novo.currentStock, novo.costPrice]));
  const bills = store.transactions;
  ok(bills.length === 3 && bills.every(t => t.type === "despesa" && t.status === "pendente" && t.paymentMethod === "Boleto" && t.categoryId === "c-ins" && t.costCenterId === "cc-op" && t.nfeKey === KEY), "3 boletos pendentes em Contas a Pagar");
  ok(bills.map(t => t.date + "=" + t.amount).join() === "2027-01-05=495.97,2027-01-25=495.97,2027-02-14=495.96", "vencimentos e valores dos boletos");
  ok(bills[0].description === "NF 1.579.605 Lowell Cosméticos do Brasil Ltda — parcela 1/3" && bills[2].installmentNumber === 3 && bills[2].installmentCount === 3, "descrição do boleto: " + bills[0].description);
  ok(bills.every(t => t.attachment === null && t.boletoLine === null), "sem boleto junto: as parcelas ficam SEM anexo (a nota não é anexada)");
  ok(logs.some(l => /Importou a NF 1\.579\.605 de Lowell Cosméticos do Brasil Ltda: 17 item\(ns\) com entrada no estoque \(1 produto\(s\) novo\(s\): Tinta 5\.7 LOWELL\); 3 parcela\(s\) em Contas a Pagar, total R\$\s?1\.487,90 \(sem boleto anexado\)/.test(l)), "registrado no log: " + logs.join(" | "));
  ok(toasts.some(t => /Nota 1\.579\.605 importada: 17 item\(ns\) no estoque e 3 boleto\(s\)/.test(t)), "aviso de sucesso");

  // a mesma nota de novo: bloqueada
  w.NfeCompraUI.openReview({ parsed: w.NfeCompra.merge([w.NfeCompra.parseDanfeText(p1), w.NfeCompra.parseDanfeText(p2)]), pages: [], files: [file] });
  ok(/já foi importada/.test(txt()) && $("nfc-save").disabled, "nota repetida: aviso e botão bloqueado");
  $("nfc-save").click(); await wait(10);
  ok(store.stockMovements.length === 17 && store.transactions.length === 3, "nota repetida: nada gravado em dobro");
  w.Modal.close();

  // validação: boleto sem vencimento
  w.NfeCompraUI.openReview({ parsed: x, pages: [], files: [] });
  ok(/já foi importada/.test(txt()), "XML da mesma nota (mesma chave) também é bloqueado");
  w.Modal.close();
  const x2 = P.parseXml(XML.replace(KEY, "35261207221340000191550010015796061006286054").replace("<nNF>1579605", "<nNF>1579606"), new JSDOM("").window.DOMParser);
  x2.key = null; x2.number = "1579606";
  w.NfeCompraUI.openReview({ parsed: x2, pages: [], files: [] });
  ok(/Lido do XML da NF-e/.test(txt()) && !$("nfc-save").disabled, "XML de outra nota: liberado");
  const bdate = box().querySelector('[data-b-f="dueDate"]'); bdate.value = ""; bdate.dispatchEvent(new w.Event("change", { bubbles: true }));
  $("nfc-save").click(); await wait(10);
  ok(toasts.some(t => /Parcela 1: informe o vencimento/.test(t)) && store.transactions.length === 3, "boleto sem vencimento não deixa gravar");
  w.Modal.close();

  // importação COM boletos: XML de outra nota + 2 boletos (fora de ordem) + 1 boleto que não é desta nota
  const x3 = P.parseXml(XML.replace(KEY, "35261207221340000191550010015796071006286050").replace("<nNF>1579605", "<nNF>1579607"), new JSDOM("").window.DOMParser);
  x3.key = null; x3.number = "1579607";
  const bf = (n) => new w.File(["%PDF-1.4 boleto " + n], n, { type: "application/pdf" });
  const mkB = (name, due, cents) => ({ file: bf(name), page: 1, pageCount: 1, label: name, info: w.NfeCompra.parseBoleto(boletoTxt(due, cents, LIVRE, true), "2026-12-14") });
  const boletosRes = [mkB("boleto-2.pdf", "2027-01-25", 15532), mkB("boleto-1.pdf", "2027-01-05", 15533), mkB("boleto-outro.pdf", "2027-03-10", 99900)];
  w.NfeCompraUI.openReview({ parsed: x3, boletos: boletosRes, files: [] });
  const bsel = () => [...box().querySelectorAll('[data-b-f="boleto"]')].map(s => s.value);
  ok(bsel().join() === "1,0", "cada parcela já vem com o seu boleto (pelo vencimento): " + bsel());
  ok(/boleto-1\.pdf/.test(txt()) && /Sem boleto \(anexar depois\)/.test(txt()), "mostra o boleto ligado e a opção sem boleto");
  $("nfc-save").click(); await wait(10);
  ok(toasts.some(t => /1 boleto\(s\) lido\(s\) não foram ligados a nenhuma parcela: boleto-outro\.pdf/.test(t)) && store.transactions.length === 3, "boleto que sobrou: avisa antes de gravar");
  $("nfc-save").click(); await wait(40);
  const nb = store.transactions.filter(t => t.nfeNumber === "1579607");
  ok(nb.length === 2 && nb[0].attachment && nb[0].attachment.name === "boleto-1.pdf" && nb[1].attachment.name === "boleto-2.pdf" && /^data:application\/pdf/.test(nb[0].attachment.dataUrl), "cada parcela gravada com o SEU boleto anexado: " + nb.map(t => t.attachment && t.attachment.name));
  ok(nb[0].boletoLine && nb[0].boletoLine.length === 47 && nb[0].date === "2027-01-05" && nb[0].amount === 155.33, "linha digitável guardada na parcela");
  ok(logs.some(l => /NF 1\.579\.607.*2 parcela\(s\) em Contas a Pagar.*\(2 com boleto anexado\)/.test(l)), "log informa os boletos anexados");

  // Contas a Pagar também tem o botão
  const html2 = fs.readFileSync(path.join(root, "contas-pagar.html"), "utf8");
  ok(/id="btn-cp-import-nfe"/.test(html2) && /nfe-compra\.js/.test(html2) && /nfe-compra-parser\.js/.test(html2), "botão e scripts também em Contas a Pagar");
  ok(errors.length === 0, "sem erros: " + errors.join(" | "));
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
