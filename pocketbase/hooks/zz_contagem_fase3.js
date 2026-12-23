// pocketbase/hooks/zz_contagem_fase3.js
// TEMPORARIO — conta registros para dimensionar os relatorios da fase 3.
// So le e escreve no log.
onBootstrap((e) => {
  e.next()
  try {
    const nomes = [
      'orders',
      'order_items',
      'products',
      'quotes',
      'nfe_processed',
      'stock_movements',
    ]
    for (let i = 0; i < nomes.length; i++) {
      try {
        const r = $app.findRecordsByFilter(nomes[i], 'id != ""', '', 1, 0)
        // count via findRecordsByFilter limitado: usar totalItems de um modelo
        let total = 0
        try {
          total = $app.countRecords(nomes[i])
        } catch (_) {
          total = -1
        }
        console.log('[F3] ' + nomes[i] + ' total=' + total)
      } catch (err) {
        console.log('[F3] ' + nomes[i] + ' erro=' + String(err).slice(0, 120))
      }
    }

    // custo preenchido nos itens e nos produtos
    try {
      const itens = $app.findRecordsByFilter('order_items', 'id != ""', '', 1, 0)
      const comCusto = $app.countRecords('order_items', 'cost_total > 0')
      console.log('[F3] order_items com cost_total>0: ' + comCusto)
      const prods = $app.countRecords('products', 'cost > 0')
      console.log('[F3] products com cost>0: ' + prods)
      const zeroStock = $app.countRecords('products', 'stock_quantity <= 0')
      console.log('[F3] products com estoque <=0: ' + zeroStock)
      const abaixoMin = $app.countRecords('products', 'min_stock > 0 && stock_quantity < min_stock')
      console.log('[F3] products abaixo do mínimo: ' + abaixoMin)
      const semGiro = $app.countRecords('products', 'abc_class = ""')
      console.log('[F3] products sem abc_class: ' + semGiro)
    } catch (err) {
      console.log('[F3] custo erro=' + String(err).slice(0, 150))
    }

    // vendas em nov/2026
    try {
      const ops = $app.findRecordsByFilter('orders', 'id != ""', '-created', 5000, 0)
      let nov = 0
      let novValor = 0
      for (let i = 0; i < ops.length; i++) {
        const d = String(ops[i].getString('created') || '').slice(0, 7)
        if (d === '2026-11') {
          nov++
          novValor += Number(ops[i].get('total') || 0)
        }
      }
      console.log('[F3] orders nov/2026: ' + nov + ' valor=' + novValor.toFixed(2))
    } catch (err) {
      console.log('[F3] nov erro=' + String(err).slice(0, 150))
    }

    // status das nf-e
    try {
      const st = ['processada', 'pendente_reconciliacao', 'erro', 'cancelada']
      const linha = []
      for (let i = 0; i < st.length; i++) {
        linha.push(st[i] + '=' + $app.countRecords('nfe_processed', 'status = "' + st[i] + '"'))
      }
      console.log('[F3] nfe_processed: ' + linha.join(' | '))
      console.log(
        '[F3] nfe_processed sem supplier_name=' +
          $app.countRecords('nfe_processed', 'supplier_name = ""'),
      )
    } catch (err) {
      console.log('[F3] nfe erro=' + String(err).slice(0, 150))
    }
  } catch (err) {
    console.log('[F3-ERR] ' + String(err).slice(0, 200))
  }
})
