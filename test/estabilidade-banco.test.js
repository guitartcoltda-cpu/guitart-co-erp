/* Teste — estabilidade do banco (incidente 08/12/2026): sincronização leve
   (view + sync_state), sem cair para a tabela pesada, e anexos no Storage.
   Uso: node test/estabilidade-banco.test.js */
"use strict";
const fs = require("fs"), path = require("path");
const { JSDOM } = require("jsdom");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
const root = path.join(__dirname, "..");
let passed = 0, failed = 0;
function ok(c, m) { if (c) passed++; else { failed++; console.log("  FALHOU: " + m); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms) { const t0 = Date.now(); while (Date.now() - t0 < (ms || 3000)) { if (await fn()) return true; await wait(20); } return false; }
console.log("=== Estabilidade do banco: sincronização leve e anexos no Storage ===");
const DBJS = fs.readFileSync(path.join(root, "assets", "js", "db.js"), "utf8");
const T0 = Date.parse("2026-12-08T12:00:00Z");
function makeServer() {
  const tables = {}; const reqs = []; let tick = 0;
  const srv = { tables, reqs, writesDown: false, readsDown: false, hangWrites: false, hangReads: false };
  const T = n => tables[n] || (tables[n] = []);
  const stamp = () => new Date(T0 + (++tick) * 1000).toISOString();
  srv.put = (name, data) => { const i = T(name).findIndex(r => r.id === data.id); const row = { id: data.id, data: JSON.parse(JSON.stringify(data)), updated_at: stamp() }; if (i >= 0) T(name)[i] = row; else T(name).push(row); };
  srv.del = (name, id) => { tables[name] = T(name).filter(r => r.id !== id); };
  srv.has = (name, id) => T(name).some(r => r.id === id);
  srv.get = (name, id) => { const r = T(name).find(x => x.id === id); return r ? r.data : null; };
  function from(name) {
    const st = { name, cols: "data", opts: {}, filters: [], orders: [], op: "select", payload: null, range: null, lim: null };
    const api = {
      select(c, o) { st.cols = c || "data"; st.opts = o || {}; return api; },
      eq(k, v) { st.filters.push(["eq", k, v]); return api; },
      neq(k, v) { st.filters.push(["neq", k, v]); return api; },
      not(k, op, v) { st.filters.push(["not", k, op]); return api; },
      in(k, vs) { st.filters.push(["in", k, vs]); return api; },
      gt(k, v) { st.filters.push(["gt", k, v]); return api; },
      order(k, o) { st.orders.push([k, !(o && o.ascending === false)]); return api; },
      limit(n) { st.lim = n; return api; },
      range(a, b) { st.range = [a, b]; return api; },
      upsert(p) { st.op = "upsert"; st.payload = p; return api; },
      update(p) { st.op = "update"; st.payload = p; return api; },
      delete() { st.op = "delete"; return api; },
      then(res, rej) { return run().then(res, rej); }
    };
    async function run() {
      const isWrite = st.op !== "select";
      reqs.push({ table: name, op: st.op, cols: st.cols, head: !!st.opts.head, filters: st.filters.map(f => f[0]), range: st.range });
      if (name === "sync_state") {
        if (srv.noSyncState) return { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.sync_state'" } };
        await wait(1);
        return { data: Object.keys(tables).filter(k => !/_boot$/.test(k)).map(k => { const rs = tables[k]; let m = null; rs.forEach(r => { if (!m || r.updated_at > m) m = r.updated_at; }); return { t: k, m, n: rs.length }; }), error: null };
      }
      if (srv.viewFails && /_boot$/.test(name) && st.op === "select") return { error: { message: "TypeError: Failed to fetch" } };
      if (isWrite && srv.hangWrites) return new Promise(() => {});
      if (isWrite && srv.writesDown) return { error: { message: "TypeError: Failed to fetch" } };
      if (!isWrite && srv.hangReads) return new Promise(() => {});
      if (!isWrite && srv.readsDown) return { error: { message: "TypeError: Failed to fetch" } };
      if (!isWrite && srv.failTables && srv.failTables[name.replace(/_boot$/, "")]) return { error: { message: "TypeError: Failed to fetch" } };
      await wait(1);
      const base = name.replace(/_boot$/, "");
      if (st.op === "upsert") { (Array.isArray(st.payload) ? st.payload : [st.payload]).forEach(p => srv.put(base, p.data)); return { error: null }; }
      if (st.op === "update") {
        let rows = T(base).slice();
        st.filters.forEach(f => { if (f[0] === "eq") rows = rows.filter(r => (f[1] === "id" ? r.id : f[1] === "updated_at" ? r.updated_at : null) === f[2]); });
        rows.forEach(r => srv.put(base, st.payload.data));
        return { data: rows.map(r => ({ id: r.id })), error: null };
      }
      if (st.op === "delete") {
        let rows = T(base).slice();
        st.filters.forEach(f => { if (f[0] === "eq") rows = rows.filter(r => r.id === f[2]); if (f[0] === "neq") rows = rows.filter(r => r.id !== f[2]); });
        rows.forEach(r => srv.del(base, r.id));
        return { error: null };
      }
      let rows = T(base).map(r => {
        let d = r.data;
        if (/_boot$/.test(name)) { d = Object.assign({}, d); if (d.attachment) { d.attachment = Object.assign({}, d.attachment); delete d.attachment.dataUrl; } if (d.selfieDataUrl) { d.hasSelfie = true; delete d.selfieDataUrl; } }
        return { id: r.id, data: d, updated_at: r.updated_at };
      });
      st.filters.forEach(f => {
        if (f[0] === "eq") rows = rows.filter(r => (f[1] === "id" ? r.id : r.data[f[1]]) === f[2]);
        if (f[0] === "in") rows = rows.filter(r => f[2].indexOf(r.id) !== -1);
        if (f[0] === "gt") rows = rows.filter(r => Date.parse(r.updated_at) > Date.parse(f[2]));
        if (f[0] === "not") rows = rows.filter(r => { const a = r.data.attachment; return a && a.dataUrl != null; });
      });
      st.orders.slice().reverse().forEach(o => { rows.sort((a, b) => { const x = o[0] === "id" ? a.id : a.updated_at, y = o[0] === "id" ? b.id : b.updated_at; return (x < y ? -1 : x > y ? 1 : 0) * (o[1] ? 1 : -1); }); });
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
  srv.from = from;
  return srv;
}


function makeStorage() {
  const files = {}; const calls = [];
  const st = { files, calls, missing: false };
  st.from = bucket => ({
    upload: async (p, blob, o) => { calls.push(["upload", bucket, p]); if (st.missing) return { error: { message: "Bucket not found" } }; files[bucket + "/" + p] = { blob, type: o && o.contentType }; return { data: { path: p }, error: null }; },
    download: async (p) => { calls.push(["download", bucket, p]); const f = files[bucket + "/" + p]; return f ? { data: f.blob, error: null } : { data: null, error: { message: "Object not found" } }; }
  });
  return st;
}
function makeDevice() { return { idb: new IDBFactory() }; }
async function openPage(device, server, storage, noWait) {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only", url: "https://x.test/financeiro.html" });
  const w = dom.window;
  w.indexedDB = device.idb; w.IDBKeyRange = IDBKeyRange;
  w.ENV = { SUPABASE_URL: "https://fake", SUPABASE_ANON_KEY: "k" };
  w.supabase = { createClient: () => ({ from: server.from, storage }) };
  w.toasts = []; w.Toast = { show: m => w.toasts.push(m) };
  w.console.error = () => {}; w.console.warn = () => {};
  w.eval(DBJS);
  if (noWait) { await wait(1500); return w; }
  await w.DB.ready;
  return w;
}
const PDF = "data:application/pdf;base64," + Buffer.from("%PDF-1.4 boleto wella 3/3 " + "x".repeat(3000)).toString("base64");
function seed(srv) {
  srv.put("users", { id: "u1", cpf: "1", firstName: "Admin", active: true });
  srv.put("settings", { id: "settings", companyName: "Guitart" });
  srv.put("clients", { id: "c1", name: "Ana" });
  srv.put("transactions", { id: "t1", type: "despesa", description: "BOLETO WELLA 3/3", amount: 500, attachment: { name: "wella.pdf", type: "application/pdf", size: 3000, dataUrl: PDF } });
  srv.put("transactions", { id: "t2", type: "despesa", description: "Luz", amount: 100 });
}
const reqsSince = (srv, n) => srv.reqs.slice(n);

(async () => {
  // ---------- 1. boot usa a view leve; nada de PDF no aparelho ----------
  const srv = makeServer(); seed(srv);
  const storage = makeStorage();
  const dev = makeDevice();
  let w = await openPage(dev, srv, storage);
  ok(srv.reqs.some(r => r.table === "transactions_boot") && !srv.reqs.some(r => r.table === "transactions" && /data/.test(r.cols) && r.op === "select"), "boot: lançamentos pela view leve, nunca a tabela com o PDF");
  ok(w.DB.get("transactions", "t1").attachment && !("dataUrl" in w.DB.get("transactions", "t1").attachment), "cache sem o PDF");

  // ---------- 2. nada mudou: 1 consulta só (sync_state) ----------
  await w.DB.refresh(["settings"]); // 1ª vez marca a versão das configurações
  let n0 = srv.reqs.length;
  await w.DB.refresh(["transactions", "clients", "appointments", "notifications", "settings"]);
  let rq = reqsSince(srv, n0);
  ok(rq.length === 1 && rq[0].table === "sync_state", "sem mudança: só a consulta sync_state (" + rq.map(r => r.table).join(",") + ")");

  // ---------- 3. mudou só clientes: busca só clientes ----------
  srv.put("clients", { id: "c2", name: "Bia" });
  n0 = srv.reqs.length;
  const changed = await w.DB.refresh(["transactions", "clients", "appointments"]);
  rq = reqsSince(srv, n0);
  ok(changed.indexOf("clients") !== -1 && w.DB.get("clients", "c2"), "cliente novo chegou");
  ok(rq.every(r => r.table === "sync_state" || r.table === "clients"), "só a tabela que mudou foi buscada: " + rq.map(r => r.table).join(","));

  // ---------- 4. lançamento alterado: vem pela view, sem o PDF ----------
  srv.put("transactions", Object.assign({}, srv.get("transactions", "t1"), { amount: 520 }));
  n0 = srv.reqs.length;
  await w.DB.refresh(["transactions"]);
  rq = reqsSince(srv, n0);
  ok(rq.some(r => r.table === "transactions_boot") && !rq.some(r => r.table === "transactions" && r.op === "select" && /data/.test(r.cols)), "alteração incremental pela view leve: " + rq.map(r => r.table + ":" + r.cols).join(","));
  ok(w.DB.get("transactions", "t1").amount === 520 && !("dataUrl" in w.DB.get("transactions", "t1").attachment), "valor novo, ainda sem PDF no aparelho");

  // ---------- 5. lançamento apagado por outro aparelho: some do cache ----------
  srv.del("transactions", "t2");
  await w.DB.refresh(["transactions"]);
  ok(!w.DB.get("transactions", "t2"), "exclusão de outro aparelho detectada pela contagem do sync_state");

  // ---------- 6. anexo novo vai para o Storage ----------
  const rec = w.DB.insert("transactions", { type: "despesa", description: "Boleto Lowell 1/3", amount: 300, attachment: { name: "Boleto Lowell (1).pdf", type: "application/pdf", size: 3000, dataUrl: PDF } });
  await until(() => srv.has("transactions", rec.id));
  const onServer = srv.get("transactions", rec.id);
  ok(onServer && onServer.attachment && onServer.attachment.path && !("dataUrl" in onServer.attachment), "no banco fica só a referência (path), sem o arquivo: " + JSON.stringify(onServer && onServer.attachment));
  ok(storage.calls.some(c => c[0] === "upload" && c[1] === "anexos" && /^transactions\//.test(c[2])), "arquivo enviado ao bucket anexos");
  ok(w.DB.get("transactions", rec.id).attachment.path === onServer.attachment.path, "cache passa a ter o path");
  const full = await w.DB.getAttachmentFull("transactions", rec.id);
  ok(full && full.dataUrl && full.dataUrl.indexOf("data:application/pdf") === 0 && full.name === "Boleto Lowell (1).pdf", "abrir o anexo baixa do Storage: " + (full && full.dataUrl ? full.dataUrl.slice(0, 30) : full));

  // ---------- 7. editar o lançamento não relê nem regrava o arquivo ----------
  n0 = srv.reqs.length; const up0 = storage.calls.length;
  w.DB.update("transactions", rec.id, { status: "pago" });
  await until(() => srv.get("transactions", rec.id).status === "pago");
  rq = reqsSince(srv, n0);
  ok(!rq.some(r => r.table === "transactions" && r.op === "select"), "editar não busca a linha inteira antes de gravar");
  ok(storage.calls.length === up0 && srv.get("transactions", rec.id).attachment.path === onServer.attachment.path, "editar não reenvia o arquivo e mantém o anexo");

  // ---------- 8. migração dos anexos antigos ----------
  const rep = await w.DB.migrateAttachmentsToStorage({ pauseMs: 0 });
  const t1 = srv.get("transactions", "t1");
  ok(rep.moved === 1 && rep.failed === 0, "migração: 1 anexo antigo levado ao Storage: " + JSON.stringify(rep));
  ok(t1.attachment.path && !("dataUrl" in t1.attachment) && t1.amount === 520 && t1.description === "BOLETO WELLA 3/3", "linha migrada: só referência, resto intacto");
  const f1 = await w.DB.getAttachmentFull("transactions", "t1");
  ok(f1 && f1.dataUrl === PDF, "arquivo migrado abre igual ao original");
  const rep2 = await w.DB.migrateAttachmentsToStorage({ pauseMs: 0 });
  ok(rep2.moved === 0 && rep2.failed === 0, "rodar de novo não faz nada");

  // ---------- 9. view lenta/fora: NÃO cai para a tabela pesada ----------
  const dev2 = makeDevice();
  srv.viewFails = true;
  n0 = srv.reqs.length;
  const w2 = await openPage(dev2, srv, storage, true);
  rq = reqsSince(srv, n0);
  ok(!rq.some(r => r.table === "transactions" && r.op === "select" && /data/.test(r.cols)), "view com falha: não busca a tabela completa com os PDFs");
  srv.viewFails = false;

  // ---------- 10. sem bucket: grava do jeito antigo (nada se perde) ----------
  const st3 = makeStorage(); st3.missing = true;
  const w4 = await openPage(makeDevice(), srv, st3);
  const r4 = w4.DB.insert("transactions", { type: "despesa", description: "Sem bucket", amount: 1, attachment: { name: "a.pdf", type: "application/pdf", size: 10, dataUrl: PDF } });
  await until(() => srv.has("transactions", r4.id));
  ok(srv.get("transactions", r4.id).attachment.dataUrl === PDF, "sem bucket: anexo fica na linha (fallback seguro)");

  // ---------- 11. banco antigo sem sync_state: volta ao comportamento anterior ----------
  srv.noSyncState = true;
  srv.put("clients", { id: "c3", name: "Cris" });
  await w.DB.refresh(["clients"]);
  ok(w.DB.get("clients", "c3"), "sem sync_state: continua sincronizando");

  console.log("\n" + passed + " passaram, " + failed + " falharam");
  process.exit(failed ? 1 : 0);
})().catch(e => { console.log("ERRO", e); process.exit(1); });
