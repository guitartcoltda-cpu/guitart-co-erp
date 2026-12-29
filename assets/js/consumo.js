/* ============================================================
   Salão ERP — Consumo de Insumos (custo dividido entre profissional
   e salão, 50/50 por padrão)
   Módulo compartilhado usado pela Agenda (ao concluir um
   atendimento, sempre 50/50) e pelo Estoque (lançamento manual, onde
   o percentual pode ser ajustado — negociações nem sempre são meio a
   meio, ver "Lançar Consumo de Insumos"): registra o consumo de um
   produto de uso interno medido em ml/g, deduz do estoque e deixa a
   parte do profissional (employeeShare) disponível para reduzir o
   "Devido" no comissionamento (ver Consumo.deductionFor/
   deductionForRange, usados em comissoes.js/extrato-comissao.js).
   CORREÇÃO (24/09/2026, a pedido do usuário — dupla contagem na DRE):
   até aqui, a parte do salão (companyShare) também gerava um
   lançamento de despesa próprio ("Consumo de insumo — ...", forma de
   pagamento "Uso Interno") na categoria "Produtos e Insumos" — em
   cima da despesa que a compra do produto (nota do fornecedor) já
   gera na mesma categoria quando o produto é comprado. Como o
   sistema não tem nenhum vínculo entre a compra e o consumo (não é
   uma baixa de um "saldo" comprado, os dois lançamentos eram
   independentes), o custo do mesmo produto acabava entrando na DRE
   duas vezes: inteiro na compra, e de novo, picado, a cada uso. A
   despesa real já nasce na nota de compra — Consumo.register()
   continua registrando tudo (productConsumptions, baixa de estoque,
   stockMovements) só não cria mais esse segundo lançamento
   financeiro; companyShare continua sendo calculado e salvo em
   productConsumptions, só para referência/relatório de custo por
   atendimento, sem afetar a DRE.
   ============================================================ */
(function (global) {
  "use strict";

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  // Quanto custa 1 ml/g (ou 1 unidade, se o produto não tiver embalagem
  // cadastrada) — a partir do preço de custo da embalagem comprada.
  function unitCostOf(product) {
    var size = Number(product.packageSize) || 0;
    if (size > 0 && (product.packageUnit === "ml" || product.packageUnit === "g")) {
      return (Number(product.costPrice) || 0) / size;
    }
    return Number(product.costPrice) || 0;
  }

  function unitLabelOf(product) {
    if (product.packageUnit === "ml" || product.packageUnit === "g") return product.packageUnit;
    return product.unit || "un";
  }

  // Quanto custa 1 ml/g (ou 1 unidade, se não tiver embalagem cadastrada)
  // a partir do preço de VENDA da embalagem — mesmo raciocínio de
  // unitCostOf, mas usado quando a referência de valor é o preço de venda
  // normal do produto (ver "Lançar Consumo de Insumos" no Estoque, que
  // parte do preço de venda em vez do custo de compra). Separado de
  // unitCostOf porque os dois preços podem existir juntos no mesmo
  // produto (custo de compra × preço de venda) e cada tela usa um deles.
  function unitSalePriceOf(product) {
    var size = Number(product.packageSize) || 0;
    if (size > 0 && (product.packageUnit === "ml" || product.packageUnit === "g")) {
      return (Number(product.salePrice) || 0) / size;
    }
    return Number(product.salePrice) || 0;
  }

  // Formata uma quantidade consumida para exibição, convertendo
  // automaticamente para a unidade "maior" quando passa de 1000 — g vira
  // kg, ml vira L. Unidades que não são de medida (ex.: "un", "pct")
  // não são convertidas, só formatadas.
  function fmtQty(quantity, unit) {
    var q = Number(quantity) || 0;
    if (unit === "g" && q >= 1000) return Utils.fmtNumber(q / 1000, 2) + " kg";
    if (unit === "ml" && q >= 1000) return Utils.fmtNumber(q / 1000, 2) + " L";
    return Utils.fmtNumber(q, q % 1 ? 2 : 0) + " " + unit;
  }

  var Consumo = {
    unitCostOf: unitCostOf,
    unitSalePriceOf: unitSalePriceOf,
    unitLabelOf: unitLabelOf,
    fmtQty: fmtQty,

    // Lista os produtos elegíveis para lançamento de consumo (uso interno).
    produtosElegiveis: function () {
      return DB.all("products").filter(function (p) { return p.type === "uso_interno"; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
    },

    // opts: { productId, employeeId, quantity, appointmentId?, clientId?, date?, notes?, unitPriceOverride?, employeeSharePercent? }
    // `unitPriceOverride`, quando informado, substitui o preço de custo por
    // ml/g/unidade calculado a partir da embalagem — usado pela tela
    // "Lançar Consumo" do Estoque, que parte do preço de venda normal do
    // produto (com desconto opcional só ali, ver estoque.js) em vez do
    // custo de compra. O restante do sistema (ex.: Agenda ao concluir um
    // atendimento) continua usando o custo de compra, sem essa opção.
    // `employeeSharePercent` (0-100), quando informado, substitui o padrão
    // de 50% — usado pela mesma tela do Estoque, onde a negociação de
    // quem paga o quê nem sempre é meio a meio. A Agenda nunca informa
    // esse parâmetro, então continua sempre 50/50 como sempre foi.
    // Lança 1 consumo. Lança exceção (string) em caso de dado inválido —
    // quem chama deve envolver em try/catch e mostrar via Toast.
    register: function (opts) {
      var product = DB.get("products", opts.productId);
      if (!product) throw "Produto não encontrado";
      var quantity = Number(opts.quantity) || 0;
      if (quantity <= 0) throw "Informe uma quantidade válida";
      var employee = opts.employeeId ? DB.get("employees", opts.employeeId) : null;

      var unitCost = opts.unitPriceOverride != null ? Number(opts.unitPriceOverride) || 0 : unitCostOf(product);
      var totalCost = round2(unitCost * quantity);
      var employeeSharePercent = opts.employeeSharePercent != null ? Math.max(0, Math.min(100, Number(opts.employeeSharePercent))) : 50;
      var employeeShare = round2(totalCost * (employeeSharePercent / 100));
      var companyShare = round2(totalCost - employeeShare);
      var date = opts.date || Utils.todayISO();

      var record = null;
      DB.batch(function () {
        record = DB.insert("productConsumptions", {
          productId: product.id, employeeId: opts.employeeId || null, appointmentId: opts.appointmentId || null,
          clientId: opts.clientId || null, quantity: quantity, unit: unitLabelOf(product),
          unitCost: Math.round(unitCost * 10000) / 10000, totalCost: totalCost, employeeSharePercent: employeeSharePercent,
          employeeShare: employeeShare, companyShare: companyShare, date: date, notes: opts.notes || ""
        });

        var packageSize = Number(product.packageSize) || 0;
        var stockDelta = (packageSize > 0 && (product.packageUnit === "ml" || product.packageUnit === "g"))
          ? quantity / packageSize
          : quantity;
        // BUG CORRIGIDO (18/09/2026): mesmo padrão do "Movimentar Estoque"
        // (ver comentário em db.js/remoteMergeField) — usa DB.mergeFieldUpdate
        // para o desconto de estoque nunca apagar uma movimentação
        // concorrente do mesmo produto.
        DB.mergeFieldUpdate("products", product.id, "currentStock", function (current) {
          return Math.max(0, Math.round(((Number(current) || 0) - stockDelta) * 1000) / 1000);
        });

        DB.insert("stockMovements", {
          productId: product.id, type: "saida", reason: "consumo",
          quantity: Math.round(stockDelta * 1000) / 1000, date: date,
          // quantity acima está em "unidades de embalagem" (o mesmo padrão
          // usado por compra/venda/ajuste, para bater com currentStock) —
          // mas isso confunde quem lançou "100g" e vê "0,1 un" na tabela de
          // Movimentações. displayQuantity/displayUnit guardam o valor como
          // a pessoa realmente digitou (ex.: 100 g), só para exibição.
          displayQuantity: quantity, displayUnit: unitLabelOf(product),
          notes: "Consumo de insumo" + (employee ? " — " + employee.name : "") + (opts.notes ? " (" + opts.notes + ")" : ""),
          relatedConsumptionId: record.id
        });

        // Não gera mais um lançamento de despesa aqui — ver o comentário no
        // topo do arquivo (correção de 24/09/2026). companyShare continua
        // calculado e salvo em productConsumptions (linha acima) para
        // referência de custo por atendimento; a despesa real do produto
        // já foi contabilizada na nota de compra.
      });

      DB.log("Estoque", "Registrou consumo de " + quantity + unitLabelOf(product) + " de " + product.name +
        (employee ? " para " + employee.name : "") + " — total " + Utils.fmtMoney(totalCost) +
        (employeeSharePercent === 50 ? " (metade empresa, metade profissional)" : " (" + employeeSharePercent + "% profissional, " + round2(100 - employeeSharePercent) + "% empresa)"));

      return record;
    },

    // Remove um lançamento de consumo e o movimento de estoque associado,
    // devolvendo a quantidade ao estoque (a despesa da empresa já lançada
    // fica no histórico financeiro — se precisar estornar, é feito lá,
    // como qualquer outro lançamento).
    remove: function (id) {
      var record = DB.get("productConsumptions", id);
      if (!record) return false;
      var product = DB.get("products", record.productId);
      DB.batch(function () {
        if (product) {
          var packageSize = Number(product.packageSize) || 0;
          var stockDelta = (packageSize > 0 && (product.packageUnit === "ml" || product.packageUnit === "g"))
            ? record.quantity / packageSize
            : record.quantity;
          // BUG CORRIGIDO (18/09/2026): idem — devolução de estoque ao
          // excluir um consumo, agora aplicada em cima do valor mais
          // recente do servidor.
          DB.mergeFieldUpdate("products", product.id, "currentStock", function (current) {
            return round2((Number(current) || 0) + stockDelta);
          });
        }
        DB.removeWhere("stockMovements", function (m) { return m.relatedConsumptionId === id; });
        DB.remove("productConsumptions", id);
      });
      DB.log("Estoque", "Removeu um lançamento de consumo de insumo" + (product ? " (" + product.name + ")" : ""));
      return true;
    },

    // Aplica um desconto (em R$) sobre um lançamento de consumo já salvo,
    // reduzindo o custo total e recalculando a divisão profissional/salão —
    // mantendo o mesmo percentual definido no lançamento original
    // (employeeSharePercent), não necessariamente 50/50. Lançamentos
    // antigos, gravados antes de o percentual ser configurável, não têm
    // esse campo e continuam assumindo 50% (o único valor que existia até
    // então). Usado tanto quando um Administrador dá desconto direto na
    // tela de Estoque quanto quando uma solicitação de desconto é aprovada
    // em Configurações → Aprovações (ver assets/js/approvals.js e
    // configuracoes.js).
    // BUG CORRIGIDO (18/09/2026, varredura de "múltiplos usuários em tempo
    // real"): lia totalCost/discountApplied do CACHE LOCAL e gravava com
    // DB.update (upsert do registro inteiro) — se dois descontos fossem
    // aplicados ao MESMO lançamento quase ao mesmo tempo por pessoas
    // diferentes (ex.: um Administrador dá desconto direto em Estoque
    // enquanto outro aprova uma solicitação de desconto pendente para o
    // mesmo lançamento, sem saber da outra ação), o segundo a gravar
    // apagava silenciosamente o desconto do primeiro (o registro voltava
    // a refletir só UM dos dois descontos, mesmo as duas telas tendo
    // mostrado sucesso). Trocado por DB.mergeRecordUpdate: recalcula os 4
    // campos juntos (são interdependentes — não dá pra tratar isolados)
    // sempre em cima do registro mais recente do SERVIDOR.
    applyDiscount: function (consumptionId, discountAmount) {
      var discount = Math.max(0, Number(discountAmount) || 0);
      return DB.mergeRecordUpdate("productConsumptions", consumptionId, function (c) {
        var newTotal = Math.max(0, round2(c.totalCost - discount));
        var pct = c.employeeSharePercent != null ? c.employeeSharePercent : 50;
        var employeeShare = round2(newTotal * (pct / 100));
        var companyShare = round2(newTotal - employeeShare);
        return {
          totalCost: newTotal, employeeShare: employeeShare, companyShare: companyShare,
          discountApplied: round2((Number(c.discountApplied) || 0) + discount)
        };
      });
    },

    // Soma a metade (do profissional) do consumo de insumos de um
    // funcionário num mês — usado para reduzir o "Devido" no comissionamento.
    deductionFor: function (employeeId, monthKey) {
      var items = DB.all("productConsumptions").filter(function (c) {
        return c.employeeId === employeeId && Utils.monthKey(Utils.linkedCommDate(c)) === monthKey;
      });
      var total = items.reduce(function (s, c) { return s + (Number(c.employeeShare) || 0); }, 0);
      return { total: round2(total), items: items };
    },

    // Mesma soma, mas por um intervalo de datas (início/fim ISO, ambos
    // inclusive) em vez de um mês calendário inteiro — usado no
    // comissionamento com corte de data personalizado (profissionais pagos
    // semanal/quinzenal). Como productConsumptions já guarda uma data real
    // por lançamento, o filtro é exato, sem aproximação por mês.
    deductionForRange: function (employeeId, range) {
      var items = DB.all("productConsumptions").filter(function (c) {
        if (c.employeeId !== employeeId) return false;
        var d = Utils.linkedCommDate(c); // concluído com atraso: acompanha o atendimento
        return d >= range.start && d <= range.end;
      });
      var total = items.reduce(function (s, c) { return s + (Number(c.employeeShare) || 0); }, 0);
      return { total: round2(total), items: items };
    }
  };

  global.Consumo = Consumo;
})(window);
