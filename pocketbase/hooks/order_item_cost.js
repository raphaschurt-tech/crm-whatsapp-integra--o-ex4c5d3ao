// pocketbase/hooks/order_item_cost.js
// ---------------------------------------------------------------------------
// 0255 (fase 1 dos relatorios, aprovada pelo Raphael em 22/12/2026): grava o
// CUSTO no item do pedido NO MOMENTO em que ele nasce.
//
// POR QUE: o item guardava so o preco (unit_price, line_total). Para margem por
// produto e por cliente o relatorio precisa do custo daquele dia — o custo de
// hoje nao serve para o mes passado (o produto pode ter mudado de preco).
//
// COMO: gancho de criacao na colecao order_items. Vale para qualquer caminho
// que crie o item (conversao do orcamento, OS manual, importacao).
//   - produto: pega products.cost
//   - servico: pega services.cost, se existir
//   - nao sobrescreve se o custo ja veio preenchido (ex.: importacao)
//
// REGRA DO JSVM: e.next() no fim, sempre — sem ele a gravacao e descartada.
// ---------------------------------------------------------------------------
onRecordCreate((e) => {
  try {
    const rec = e.record

    // se ja veio com custo (ex.: importacao), respeita
    if (Number(rec.get('unit_cost') || 0) > 0) {
      e.next()
      return
    }

    const tipo = String(rec.getString('item_type') || 'produto') || 'produto'
    let custo = 0

    if (tipo === 'servico') {
      const sid = rec.getString('service')
      if (sid) {
        try {
          const srv = $app.findRecordById('services', sid)
          custo = Number(srv.get('cost') || 0)
        } catch (_) {}
      }
    } else {
      const pid = rec.getString('product_id')
      if (pid) {
        try {
          const prod = $app.findRecordById('products', pid)
          custo = Number(prod.get('cost') || 0)
        } catch (_) {}
      }
    }

    if (custo > 0) {
      const qtd = Number(rec.get('quantity_ordered') || 0)
      rec.set('unit_cost', custo)
      rec.set('cost_total', Number((custo * qtd).toFixed(2)))
      rec.set('cost_source', 'custo_do_cadastro_na_venda')
    }
  } catch (err) {
    console.log('[ORDER-ITEM-COST-ERR]', String(err).slice(0, 200))
  }
  e.next()
}, 'order_items')
