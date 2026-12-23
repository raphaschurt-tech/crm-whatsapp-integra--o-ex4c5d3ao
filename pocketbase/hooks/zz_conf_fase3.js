// pocketbase/hooks/zz_conf_fase3.js
// TEMPORARIO — roda a mesma conta das rotas de relatorio da fase 3 e escreve
// no log, para conferir os numeros sem precisar de login. Nao altera nada.
onBootstrap((e) => {
  e.next()

  const de = '2026-12-01'
  const ate = '2026-12-31'

  try {
    const ops = $app.findRecordsByFilter('orders', 'id != ""', '-created', 5000, 0)
    let pedidos = 0
    let valorPedidos = 0
    let faturado = 0
    let pedidosFaturados = 0
    let cancelados = 0
    let receitaItens = 0
    let custoItens = 0
    let itensSemCusto = 0
    let itens = 0

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      const d = String(op.getString('created') || '').slice(0, 10)
      if (d < de || d > ate) continue
      const st = String(op.getString('commercial_status') || '')
      const total = Number(op.get('total') || 0)
      if (st === 'cancelado') {
        cancelados++
        continue
      }
      pedidos++
      valorPedidos += total
      if (st === 'faturado' || st === 'entregue') {
        pedidosFaturados++
        faturado += total
      }
      let its = []
      try {
        its = $app.findRecordsByFilter('order_items', 'order_id = {:o}', 'created', 300, 0, {
          o: op.id,
        })
      } catch (_) {}
      for (let k = 0; k < its.length; k++) {
        const it = its[k]
        if (it.getBool('is_courtesy')) continue
        let v = Number(it.get('line_total') || 0)
        if (!v) v = Number(it.get('quantity_ordered') || 0) * Number(it.get('unit_price') || 0)
        itens++
        receitaItens += v
        const c = Number(it.get('cost_total') || 0)
        if (c > 0) custoItens += c
        else itensSemCusto++
      }
    }
    console.log(
      '[F3CONF] vendas: pedidos=' +
        pedidos +
        ' valor=' +
        valorPedidos.toFixed(2) +
        ' faturado=' +
        faturado +
        ' nFaturados=' +
        pedidosFaturados +
        ' cancelados=' +
        cancelados +
        ' itens=' +
        itens +
        ' receitaItens=' +
        receitaItens.toFixed(2) +
        ' custoItens=' +
        custoItens.toFixed(2) +
        ' semCusto=' +
        itensSemCusto,
    )
  } catch (err) {
    console.log('[F3CONF-ERR-VENDAS] ' + String(err).slice(0, 200))
  }

  try {
    const ps = $app.findRecordsByFilter('products', 'id != ""', '', 20000, 0)
    let vc = 0
    let vv = 0
    let zerados = 0
    let semCusto = 0
    let abaixo = 0
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]
      const q = Number(p.get('stock_quantity') || 0)
      const c = Number(p.get('cost') || 0)
      const v = Number(p.get('price') || 0)
      const m = Number(p.get('min_stock') || 0)
      vc += q * c
      vv += q * v
      if (q <= 0) zerados++
      if (c <= 0) semCusto++
      if (m > 0 && q < m) abaixo++
    }
    console.log(
      '[F3CONF] estoque: itens=' +
        ps.length +
        ' valorCusto=' +
        vc.toFixed(2) +
        ' valorVenda=' +
        vv.toFixed(2) +
        ' zerados=' +
        zerados +
        ' abaixoMin=' +
        abaixo +
        ' semCusto=' +
        semCusto,
    )
  } catch (err) {
    console.log('[F3CONF-ERR-ESTOQUE] ' + String(err).slice(0, 200))
  }

  try {
    const nfes = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 5000, 0)
    let notas = 0
    let valor = 0
    let pend = 0
    let erro = 0
    for (let i = 0; i < nfes.length; i++) {
      const n = nfes[i]
      const d = String(n.getString('issue_date') || n.getString('created') || '').slice(0, 10)
      if (d < de || d > ate) continue
      notas++
      valor += Number(n.get('total_amount') || 0)
      const st = String(n.getString('status') || '')
      if (st === 'pendente_reconciliacao') pend++
      if (st === 'erro') erro++
    }
    console.log(
      '[F3CONF] fiscal: notas=' +
        notas +
        ' valor=' +
        valor.toFixed(2) +
        ' pendentes=' +
        pend +
        ' erros=' +
        erro,
    )
  } catch (err) {
    console.log('[F3CONF-ERR-FISCAL] ' + String(err).slice(0, 200))
  }
})
