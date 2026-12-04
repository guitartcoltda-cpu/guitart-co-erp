/* Teste — Perfil Investidor: vê tudo, não grava nada, valores ocultos até um
   Administrador liberar (olho), telas de dados pessoais bloqueadas.
   Uso: node test/investidor.test.js */
"use strict";
process.env.TZ = "America/Sao_Paulo";
const fs = require("fs"), path = require("path"), vm = require("vm");
const { JSDOM } = require("jsdom");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
const js = f => fs.readFileSync(path.join(root, "assets", "js", f), "utf8");
console.log("=== Perfil Investidor ===");

const INV = { id: "inv1", firstName: "Nilson", lastName: "Junior", role: "Investidor" };
const ADM = { id: "adm1", firstName: "Kaic", lastName: "Guitart", role: "Administrador" };
const GER = { id: "ger1", firstName: "Luiza", lastName: "Morais", role: "Gerente" };

// ---------- A. telas bloqueadas (auth.js) ----------
function runAuth(opts) {
  const store = {}, ls = {}, calls = { replace: [] };
  const ctx = {
    console, setTimeout, Promise, JSON, Date, Array, Object, String, Number, Math, Error, RegExp,
    sessionStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    localStorage: { getItem: k => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: k => { delete ls[k]; } },
    location: { pathname: opts.page, search: "", replace: u => calls.replace.push(u), reload() {} },
    addEventListener() {}
  };
  ctx.window = ctx;
  store.salao_erp_session = JSON.stringify(opts.session);
  ctx.DB = { ready: Promise.resolve(), get: () => opts.dbUser || null, hasRemote: () => true, lookupUser: () => Promise.resolve({ status: "unknown", user: null }) };
  vm.createContext(ctx);
  vm.runInContext(js("auth.js"), ctx);
  return new Promise(res => setTimeout(() => res({ calls, ctx }), 30));
}

// ---------- B. db.js real com servidor falso ----------
function makeServer() {
  const tables = {};
  const T = n => tables[n] || (tables[n] = []);
  let tick = 0;
  const put = (name, data) => { const i = T(name).findIndex(r => r.id === data.id); const row = { id: data.id, data: JSON.parse(JSON.stringify(data)), updated_at: new Date(Date.parse("2026-12-04T12:00:00Z") + (++tick) * 1000).toISOString() }; if (i >= 0) T(name)[i] = row; else T(name).push(row); };
  function from(name) {
    const st = { cols: "data", opts: {}, filters: [], op: "select", payload: null, range: null, lim: null };
    const api = {
      select(c, o) { st.cols = c || "data"; st.opts = o || {}; return api; },
      eq(k, v) { st.filters.push(["eq", k, v]); return api; }, neq() { return api; }, in(k, v) { st.filters.push(["in", k, v]); return api; },
      gt(k, v) { st.filters.push(["gt", k, v]); return api; }, order() { return api; }, limit(n) { st.lim = n; return api; }, range(a, b) { st.range = [a, b]; return api; },
      upsert(p) { st.op = "upsert"; st.payload = p; return api; }, update(p) { st.op = "update"; st.payload = p; return api; }, delete() { st.op = "delete"; return api; },
      then(res, rej) { return run().then(res, rej); }
    };
    async function run() {
      await wait(1);
      const base = name.replace(/_boot$/, "");
      if (st.op === "upsert") { (Array.isArray(st.payload) ? st.payload : [st.payload]).forEach(p => put(base, p.data)); return { error: null }; }
      if (st.op === "update") { T(base).filter(r => st.filters.every(f => f[1] !== "id" || r.id === f[2])).forEach(() => put(base, st.payload.data)); return { data: [], error: null }; }
      if (st.op === "delete") { tables[base] = T(base).filter(r => !st.filters.some(f => f[0] === "eq" && r.id === f[2])); return { error: null }; }
      let rows = T(base).map(r => ({ id: r.id, data: r.data, updated_at: r.updated_at }));
      st.filters.forEach(f => { if (f[0] === "eq") rows = rows.filter(r => (f[1] === "id" ? r.id : r.data[f[1]]) === f[2]); if (f[0] === "in") rows = rows.filter(r => f[2].indexOf(r.id) !== -1); });
      const total = rows.length;
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1);
      if (st.lim != null) rows = rows.slice(0, st.lim);
      const cols = st.cols.replace(/\s/g, "").split(",");
      rows = rows.map(r => { const o = {}; cols.forEach(c => { o[c] = r[c]; }); return o; });
      if (st.opts.head) return { data: null, count: total, error: null };
      return { data: rows, count: st.opts.count ? total : null, error: null };
    }
    return api;
  }
  return { from, put, tables, has: (n, id) => T(n).some(r => r.id === id), get: (n, id) => { const r = T(n).find(x => x.id === id); return r ? r.data : null; } };
}
async function openDb(server, user) {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", url: "https://x.test/index.html" });
  const w = dom.window;
  w.indexedDB = new IDBFactory(); w.IDBKeyRange = IDBKeyRange;
  w.ENV = { SUPABASE_URL: "https://fake", SUPABASE_ANON_KEY: "k" };
  w.supabase = { createClient: () => ({ from: server.from }) };
  w.toasts = []; w.Toast = { show: m => w.toasts.push(m) };
  w.console.error = () => {}; w.console.warn = () => {};
  w.CurrentUser = { get: () => user };
  w.eval(js("db.js"));
  await w.DB.ready;
  return w;
}
const nb = s => String(s).replace(/\u00a0/g, " ");
const gesture = w => w.document.dispatchEvent(new w.Event("click", { bubbles: true }));

(async function main() {
  // ---------- A ----------
  let r = await runAuth({ page: "configuracoes.html", session: INV, dbUser: Object.assign({ active: true }, INV) });
  ok(r.calls.replace[0] === "index.html", "A1: investidor em Configurações vai para o Dashboard: " + r.calls.replace);
  r = await runAuth({ page: "funcionarios.html", session: INV, dbUser: Object.assign({ active: true, allowedPages: ["funcionarios.html", "comissoes.html"] }, INV) });
  ok(r.calls.replace[0] === "comissoes.html", "A2: Funcionários bloqueado mesmo se marcado: " + r.calls.replace);
  r = await runAuth({ page: "financeiro.html", session: INV, dbUser: Object.assign({ active: true }, INV) });
  ok(r.calls.replace.length === 0, "A3: demais telas abrem");
  ok(r.ctx.CurrentUser.canAccess("ponto.html") === false && r.ctx.CurrentUser.canAccess("dre.html") === true, "A4: Bater Ponto bloqueado, DRE liberado");
  r = await runAuth({ page: "configuracoes.html", session: ADM, dbUser: Object.assign({ active: true }, ADM) });
  ok(r.calls.replace.length === 0, "A5: administrador continua abrindo Configurações");

  // ---------- B ----------
  const server = makeServer();
  server.put("users", Object.assign({ active: true, cpf: "1" }, INV));
  server.put("settings", { id: "settings", companyName: "Guitart" });
  server.put("clients", { id: "c1", name: "Ana" });
  server.put("timeClockEntries", { id: "k1", employeeId: "e1", selfieDataUrl: "data:image/jpeg;base64,AAAA" });
  const w = await openDb(server, INV);
  const sig = JSON.stringify(server.tables.clients);
  // rotina de fundo (sem clique): recusada em silêncio
  w.DB.insert("clients", { name: "Fantasma" });
  ok(!w.DB.all("clients").some(c => c.name === "Fantasma"), "B1: insert em segundo plano não grava");
  ok(w.DB.update("clients", "c1", { name: "Mudou" }) === null && w.DB.get("clients", "c1").name === "Ana", "B2: update recusado");
  ok(w.DB.remove("clients", "c1") === false, "B3: remove recusado");
  w.DB.updateSettings({ companyName: "X" });
  ok(w.DB.getSettings().companyName === "Guitart", "B4: configurações não mudam");
  // com clique: lança erro claro e avisa
  gesture(w);
  let err = null;
  try { w.DB.insert("transactions", { amount: 10 }); } catch (e) { err = e; }
  ok(err && err.investorReadOnly && /somente visualização/.test(err.message), "B5: clique em salvar lança erro de somente visualização");
  ok(w.toasts.some(t => /Perfil Investidor: somente visualização/.test(t)), "B6: aviso na tela: " + w.toasts.join(" | "));
  // exceções permitidas
  const req = w.DB.insert("approvals", { type: "ver_valores", status: "pendente", requestedBy: INV.id });
  ok(req && w.DB.get("approvals", req.id), "B7: pode pedir para ver valores");
  let err2 = null;
  try { w.DB.insert("approvals", { type: "comissao_agendamento", status: "pendente" }); } catch (e) { err2 = e; }
  ok(err2 && err2.investorReadOnly, "B8: outros tipos de solicitação recusados");
  ok(w.DB.update("users", INV.id, { password: "hash" }) && w.DB.get("users", INV.id).password === "hash", "B9: pode trocar a própria senha");
  let err3 = null;
  try { w.DB.update("users", INV.id, { role: "Administrador" }); } catch (e) { err3 = e; }
  ok(err3 && w.DB.get("users", INV.id).role === "Investidor", "B10: não pode mudar o próprio perfil");
  ok(!!w.DB.log("Acesso", "Investidor entrou"), "B11: log de atividade continua sendo gravado");
  const ids = await w.DB.hydrateSelfies(["k1"]);
  ok(Array.isArray(ids) && ids.length === 0, "B12: selfies do ponto não carregam para o investidor");
  await wait(40);
  ok(JSON.stringify(server.tables.clients) === sig && server.has("approvals", req.id), "B13: servidor: clientes intactos, pedido chegou");
  // administrador grava normal
  const wa = await openDb(server, ADM);
  const rec = wa.DB.insert("clients", { name: "Novo" });
  ok(rec && wa.DB.get("clients", rec.id), "B14: administrador grava normal");

  // ---------- C. tela: valores ocultos, olho, aprovação ----------
  const today = "2026-12-04";
  const NOW = new Date(2026, 11, 4, 15, 0, 0).getTime();
  const approvals = [];
  const users = [Object.assign({ active: true }, INV), Object.assign({ active: true }, ADM), Object.assign({ active: true, canApprove: true }, GER)];
  async function page(user, extra) {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
    const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://x.test/index.html", pretendToBeVisual: true });
    const pw = dom.window;
    const RealDate = pw.Date;
    class FakeDate extends RealDate { constructor(...a) { if (a.length === 0) super(NOW); else super(...a); } static now() { return NOW; } }
    pw.Date = FakeDate;
    const store = { approvals, users, clients: [], transactions: [], appointments: [] };
    pw.CurrentUser = { get: () => user, isLoginPage: () => false, canAccess: () => true };
    pw.DB = {
      ready: Promise.resolve(), _readyDone: true,
      all: t => (store[t] || []).slice(), get: (t, id) => (store[t] || []).find(x => x.id === id) || null,
      find: (t, fn) => (store[t] || []).filter(fn), findOne: (t, fn) => (store[t] || []).find(fn) || null,
      insert: (t, rec) => { rec = Object.assign({ id: "ap" + (store[t].length + 1), createdAt: new pw.Date().toISOString() }, rec); store[t].push(rec); return rec; },
      update: (t, id, p) => Object.assign(store[t].find(x => x.id === id), p),
      fetchFresh: (t, id) => Promise.resolve(store[t].find(x => x.id === id)),
      refresh: () => Promise.resolve(), clearBootCache: () => {}, log: () => {}, nowISO: () => new pw.Date().toISOString(),
      isOffline: () => false, writesLocked: () => false
    };
    pw.reloads = 0;
    pw.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
    Object.assign(pw, extra || {});
    ["utils.js", "approvals.js", "layout.js", "charts.js"].forEach(f => pw.eval(js(f)));
    pw.toasts = []; pw.Toast.show = m => pw.toasts.push(m);
    pw.document.dispatchEvent(new pw.Event("DOMContentLoaded"));
    await wait(30);
    return pw;
  }
  let p = await page(INV);
  ok(p.Utils.fmtMoney(1234.5) === "R$ ••••", "C1: valores ocultos: " + p.Utils.fmtMoney(1234.5));
  ok(p.document.body.classList.contains("role-investidor"), "C2: tela marcada como investidor");
  const eye = p.document.getElementById("btn-inv-eye");
  ok(eye && /Ver valores/.test(eye.textContent) && eye.querySelector(".fa-eye-slash"), "C3: olho fechado no topo");
  ok(/Somente visualização/.test(p.document.querySelector(".inv-badge").textContent), "C4: selo somente visualização");
  let dl = 0; p.URL.createObjectURL = () => { dl++; return "blob:x"; };
  p.Utils.downloadFile("x.csv", "a;b");
  ok(dl === 0 && p.toasts.some(t => /Para exportar/.test(t)), "C5: exportar bloqueado com valores ocultos");
  // gráfico em R$: eixo oculto
  const box = p.document.createElement("div"); p.document.body.appendChild(box);
  p.Charts.line({ container: box, categories: ["jan", "fev"], series: [{ name: "Receita", color: "#000", data: [100, 2000] }], valueFormatter: v => p.Utils.fmtMoney(v) });
  ok([...box.querySelectorAll("text")].some(t => t.textContent === "•••") && ![...box.querySelectorAll("text")].some(t => /2K|1K/.test(t.textContent)), "C6: eixo do gráfico em R$ oculto");
  // botão de gravar fica travado (mesma trava do modo só consulta)
  const btn = p.document.createElement("button"); btn.className = "btn btn-primary"; btn.textContent = "Salvar Lançamento"; p.document.body.appendChild(btn);
  let fired = false; btn.addEventListener("click", () => { fired = true; });
  btn.click();
  ok(!fired && p.toasts.some(t => /Perfil Investidor/.test(t)), "C7: botão Salvar não dispara para o investidor");
  // pedir para ver
  eye.click();
  const modal = p.document.querySelector(".modal-box");
  ok(modal && /um administrador precisa aprovar/.test(modal.textContent.replace(/\s+/g, " ")) && /23h59/.test(modal.textContent), "C8: pop-up explica o pedido");
  p.document.getElementById("inv-req-btn").click();
  ok(approvals.length === 1 && approvals[0].type === "ver_valores" && approvals[0].status === "pendente" && approvals[0].requestedBy === INV.id, "C9: solicitação criada: " + JSON.stringify(approvals[0]));
  ok(/Nilson Junior \(Investidor\) pediu para ver os valores do sistema em 04\/12\/2026/.test(approvals[0].summary), "C10: resumo da solicitação: " + approvals[0].summary);
  ok(/Aguardando liberação/.test(eye.textContent), "C11: olho mostra aguardando");
  ok(p.Approvals.TYPE_LABELS.ver_valores === "Investidor: ver valores", "C12: tipo aparece nas Aprovações");
  // Gerente com "pode aprovar" não libera; Administrador libera
  let g = await page(GER);
  let res = await g.Approvals.approve(approvals[0].id);
  ok(!res.ok && res.reason === "admin_only" && approvals[0].status === "pendente", "C13: só Administrador libera os valores");
  let a = await page(ADM);
  ok(nb(a.Utils.fmtMoney(10)) === "R$ 10,00" && !a.document.getElementById("btn-inv-eye"), "C14: administrador vê valores e não tem olho");
  res = await a.Approvals.approve(approvals[0].id);
  ok(res.ok && approvals[0].status === "aprovada", "C15: administrador aprova");
  // investidor: liberado hoje
  p = await page(INV);
  ok(nb(p.Utils.fmtMoney(1234.5)) === "R$ 1.234,50", "C16: depois da aprovação os valores aparecem: " + p.Utils.fmtMoney(1234.5));
  ok(/Ocultar valores/.test(p.document.getElementById("btn-inv-eye").textContent), "C17: olho aberto");
  // esconder de novo (sem nova aprovação)
  p.Investor.setHidden(true);
  ok(p.Utils.fmtMoney(5) === "R$ ••••", "C18: investidor pode esconder de novo");
  p.Investor.setHidden(false);
  ok(nb(p.Utils.fmtMoney(5)) === "R$ 5,00", "C19: e mostrar de novo no mesmo dia, sem pedir");
  // aprovação de ontem não vale
  approvals[0].decidedAt = "2026-12-03T20:00:00Z";
  p = await page(INV);
  ok(p.Utils.fmtMoney(5) === "R$ ••••", "C20: liberação de ontem expirou");
  // recusa
  approvals.push({ id: "ap9", type: "ver_valores", status: "recusada", requestedBy: INV.id, decidedAt: new Date(NOW).toISOString(), rejectReason: "hoje não" });
  p = await page(INV);
  p.document.getElementById("btn-inv-eye").click();
  ok(/recusado: hoje não/.test(p.document.querySelector(".modal-box").textContent), "C21: pop-up mostra a recusa de hoje");

  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
