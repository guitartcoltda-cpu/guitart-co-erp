/* Teste — títulos das colunas alinhados com os valores (05/12/2026).
   Uso: node test/tabela-alinhamento.test.js */
"use strict";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
console.log("=== Tabelas: cabeçalho alinhado com os valores ===");

const css = fs.readFileSync(path.join(root, "assets", "css", "style.css"), "utf8");
const dom = new JSDOM("<!doctype html><html><head><style>" + css + "</style></head><body><div id='app'></div></body></html>", { runScripts: "outside-only", pretendToBeVisual: true, url: "https://x.test/" });
const w = dom.window, d = w.document;
w.eval(fs.readFileSync(path.join(root, "assets", "js", "utils.js"), "utf8"));
const al = el => w.getComputedStyle(el).textAlign;

(async () => {
  d.dispatchEvent(new w.Event("DOMContentLoaded"));
  // th com .text-right: agora vale (antes a regra do cabeçalho vencia)
  d.getElementById("app").innerHTML = '<div class="table-wrap"><table class="data-table" id="t1"><thead><tr><th>Cliente</th><th class="text-right">Total</th><th class="text-center">#</th></tr></thead>' +
    '<tbody><tr><td>Ana</td><td class="text-right">R$ 10,00</td><td class="text-center">1</td></tr></tbody>' +
    '<tfoot><tr><td>Total</td><td class="text-right">R$ 10,00</td><td></td></tr></tfoot></table></div>';
  // th sem classe, valores à direita: o título acompanha
  d.getElementById("app").insertAdjacentHTML("beforeend", '<table class="data-table" id="t2"><thead><tr><th>Cliente</th><th>Atendimentos</th><th>Último</th></tr></thead>' +
    '<tbody><tr><td>Ana</td><td class="text-right text-num">8</td><td>25/11/2026</td></tr></tbody></table>');
  await wait(300);
  const t1 = d.getElementById("t1").tHead.rows[0].cells, t2 = d.getElementById("t2").tHead.rows[0].cells;
  ok(al(t1[0]) === "left", "t1: Cliente à esquerda");
  ok(al(t1[1]) === "right", "t1: th.text-right fica à direita: " + al(t1[1]));
  ok(al(t1[2]) === "center", "t1: th.text-center centralizado: " + al(t1[2]));
  ok(al(t2[1]) === "right" && t2[1].classList.contains("th-align-right"), "t2: título sem classe segue os valores à direita: " + al(t2[1]));
  ok(al(t2[0]) === "left" && al(t2[2]) === "left", "t2: colunas de texto seguem à esquerda");
  const ft = d.querySelector("#t1 tfoot td");
  ok(w.getComputedStyle(ft).paddingLeft === "14px", "rodapé com o mesmo recuo das linhas: " + w.getComputedStyle(ft).paddingLeft);
  // tabela redesenhada (innerHTML novo) também é ajustada
  d.getElementById("t2").innerHTML = '<thead><tr><th>Cliente</th><th>Valor</th></tr></thead><tbody><tr><td>Bia</td><td class="text-right">R$ 5,00</td></tr></tbody>';
  await wait(300);
  ok(al(d.getElementById("t2").tHead.rows[0].cells[1]) === "right", "tabela redesenhada: título acompanha de novo");
  // tabela solta (ex.: dentro de um pop-up) ganha a caixa de rolagem
  ok(d.getElementById("t2").parentElement.classList.contains("table-wrap"), "tabela solta é embrulhada na caixa de rolagem");
  d.getElementById("app").insertAdjacentHTML("beforeend", '<div class="modal-body" id="mb"><table class="data-table" id="t3" style="margin-bottom:16px;"><thead><tr><th>Faixa</th><th>Clientes</th></tr></thead><tbody><tr><td>Até 100</td><td class="text-right">40</td></tr></tbody></table></div>');
  await wait(300);
  const t3 = d.getElementById("t3");
  ok(t3.parentElement.classList.contains("table-wrap") && t3.parentElement.parentElement.id === "mb" && t3.parentElement.style.marginBottom === "16px", "pop-up: tabela dentro da caixa, espaçamento preservado");
  ok(d.querySelectorAll("#t1").length === 1 && d.getElementById("t1").parentElement.parentElement.id === "app", "tabela já embrulhada não muda");
  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})();
