/* Dados fictícios (set–dez/2026) usados pelos testes de Atendimentos em Aberto
   e Caixa do Salão, no Node e no navegador. "Hoje" = 28/12/2026 (segunda). */
(function (root) {
  function build() {
    var S = {
      employees: [
        { id: "e1", name: "Rui Barbeiro", status: "ativo", performsServices: true, commissionRate: 50 },
        { id: "e2", name: "Lia Cabelo", status: "ativo", performsServices: true, commissionRate: 60 },
        { id: "eR", name: "Nina Estética", status: "ativo", performsServices: true, commissionRate: 100, renter: true, renterMonthlyRent: 800 }
      ],
      services: [{ id: "s1", name: "Corte", price: 100, durationMin: 60 }, { id: "s2", name: "Mechas", price: 500, durationMin: 180 }, { id: "sR", name: "Limpeza de Pele", price: 300, durationMin: 60 }],
      clients: [], categories: [
        { id: "cS", name: "Serviços - Cabelo", type: "receita" }, { id: "cP", name: "Venda de Produtos", type: "receita" },
        { id: "cA", name: "Aluguel", type: "despesa" }, { id: "cL", name: "Salários", type: "despesa" }, { id: "cI", name: "Produtos e Insumos", type: "despesa" }, { id: "cC", name: "Comissões", type: "despesa" }],
      costCenters: [{ id: "cc", key: "operacional", name: "Operacional" }], cardMachines: [{ id: "m1", name: "PagBank", active: true, feeDebitPercent: 2, feeCreditPercent: 4, feePixPercent: 0, installmentFeesCredit: {} }],
      appointments: [], transactions: [], commissionBonuses: [], productConsumptions: [], bankLines: [], occurrences: [], users: [], approvals: [], products: [], stockMovements: [], notifications: [], activityLog: []
    };
    for (var i = 0; i < 30; i++) S.clients.push({ id: "c" + i, name: "Cliente " + String(i + 1).padStart(2, "0"), phone: "(13) 90000-00" + String(i).padStart(2, "0") });
    var n = 0;
    function A(x) { var a = Object.assign({ id: "a" + (++n), status: "concluido", time: "10:00", employeeId: "e1", serviceId: "s1", price: 100, clientId: "c" + (n % 30) }, x); S.appointments.push(a); return a; }
    function R(a, x) { var t = Object.assign({ id: "t" + S.transactions.length, type: "receita", status: "pago", description: "Serviço - " + a.clientId, amount: a.price, date: a.date, appointmentId: a.id, clientId: a.clientId, employeeId: a.employeeId, categoryId: "cS", paymentMethod: "Pix", createdAt: a.date + "T18:00:00Z" }, x); S.transactions.push(t); return t; }
    function D(date, cat, amount, x) { S.transactions.push(Object.assign({ id: "t" + S.transactions.length, type: "despesa", status: "pago", description: "Despesa " + cat, amount: amount, date: date, categoryId: cat, paymentMethod: "Pix" }, x)); }
    ["2026-09", "2026-10", "2026-11", "2026-12"].forEach(function (m, mi) {
      for (var d = 1; d <= (m === "2026-12" ? 26 : 30); d++) {
        var dt = m + "-" + String(d).padStart(2, "0"), w = new Date(dt + "T12:00:00").getDay();
        if (w === 0 || w === 1) continue; // fecha domingo e segunda
        var k = w === 6 ? 4 : (w === 2 ? 1 : 2);
        for (var q = 0; q < k; q++) R(A({ date: dt, time: (9 + q * 2) + ":00" }), { paymentMethod: q % 2 ? "Cartão de Crédito" : "Pix", cardMachineId: q % 2 ? "m1" : null });
        R(A({ date: dt, time: "14:00", employeeId: "e2", serviceId: "s2", price: 400 }));
      }
      if (m !== "2026-11") D(m + "-10", "cA", 2000);           // novembro sem aluguel lançado
      D(m + "-05", "cL", 1500);
      D(m + "-12", "cI", mi === 3 ? 1800 : 600);               // insumos dispararam em dezembro
    });
    // sala alugada: 1 concluído e 1 em aberto atrasado
    A({ date: "2026-12-10", employeeId: "eR", serviceId: "sR", price: 300 });
    A({ id: "rOpen", date: "2026-12-20", employeeId: "eR", serviceId: "sR", price: 300, status: "agendado" });
    // perdas
    A({ id: "falta", date: "2026-12-15", status: "faltou", price: 100 }); A({ id: "canc", date: "2026-12-16", status: "cancelado", price: 500, serviceId: "s2" });
    // em aberto
    A({ id: "o1", date: "2026-11-20", status: "agendado", price: 500, serviceId: "s2", employeeId: "e2", clientId: "c1" });                       // 38 dias
    A({ id: "o2", date: "2026-12-26", status: "agendado", price: 100, clientId: "c2", depositPaid: true, depositAmount: 40 });                    // 2 dias, sinal
    var b = A({ id: "o3", date: "2026-12-18", status: "agendado", price: 100, clientId: "c3" }); R(b, { id: "tb" });                              // já tem receita
    var x = A({ id: "o4x", date: "2026-12-22", price: 100, clientId: "c4" }); R(x); A({ id: "o4", date: "2026-12-22", time: "16:00", status: "agendado", price: 100, clientId: "c4" }); // duplicado
    A({ id: "h1", date: "2026-12-28", time: "09:00", status: "agendado", price: 100, clientId: "c5" });                                          // hoje, já passou às 12h
    A({ id: "h2", date: "2026-12-28", time: "17:00", status: "agendado", price: 100, clientId: "c6" });                                          // hoje, por vir
    A({ id: "f1", date: "2026-12-30", status: "agendado", price: 100, clientId: "c7" });
    // receita repetida (3x) e receita de atendimento excluído
    var dup = A({ id: "dup", date: "2026-12-19", price: 210, clientId: "c8" });
    R(dup, { id: "d1", cardMachineId: "m1", paymentMethod: "Pix" }); R(dup, { id: "d2" }); R(dup, { id: "d3" });
    S.transactions.push({ id: "orf", type: "receita", status: "pago", description: "Corte - excluído", amount: 85, date: "2026-12-09", appointmentId: "sumiu", categoryId: "cS", paymentMethod: "Pix" });
    return S;
  }
  // DB em memória com a mesma regra de "anulado" do db.js
  function makeDB(S, server) {
    var seq = 0, T = function (t) { return S[t] || (S[t] = []); };
    return {
      ready: Promise.resolve(), logs: [],
      all: function (t) { return t === "transactions" ? T(t).filter(function (x) { return !x.voided; }) : T(t).slice(); },
      get: function (t, id) { return T(t).find(function (x) { return x.id === id; }) || null; },
      find: function (t, f) { return this.all(t).filter(f); }, findOne: function (t, f) { return this.all(t).find(f) || null; },
      insert: function (t, r) { r = Object.assign({ id: "n" + (++seq), createdAt: new Date().toISOString() }, r); T(t).push(r); return r; },
      update: function (t, id, p) { var r = this.get(t, id); return r ? Object.assign(r, p) : null; },
      remove: function (t, id) { S[t] = T(t).filter(function (x) { return x.id !== id; }); return true; },
      voidedTransactions: function () { return T("transactions").filter(function (x) { return x.voided; }); },
      voidTransaction: function (id, why) { var r = this.get("transactions", id); return !r || r.voided || r.reconciled ? null : Object.assign(r, { voided: true, voidReason: why, voidedAt: "2026-12-28T12:00:00Z", voidedBy: "Teste" }); },
      restoreTransaction: function (id) { var r = this.get("transactions", id); return r && r.voided ? Object.assign(r, { voided: false }) : null; },
      batch: function (f) { f(); }, log: function (a, d) { this.logs.push(d); }, mergeFieldUpdate: function () {}, mergeRecordUpdate: function () {},
      hasRemote: function () { return !!server; }, fetchFresh: function (t, id) { return Promise.resolve(server && server[id] ? server[id] : Object.assign({}, this.get(t, id))); },
      getSettings: function () { return {}; }, getRoles: function () { return []; }, getTreatmentPackages: function () { return []; }, pendingCount: function () { return 0; }, isOffline: function () { return false; }, isInvestor: function () { return false; },
      getPaymentMethods: function () { return [{ name: "Pix" }, { name: "Cartão de Crédito" }]; }
    };
  }
  root.FixtureGestao = { build: build, makeDB: makeDB, today: "2026-12-28" };
  if (typeof module !== "undefined") module.exports = root.FixtureGestao;
})(typeof window !== "undefined" ? window : globalThis);
