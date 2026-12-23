// pocketbase/hooks/zz_contagem_fase3.js
// TEMPORARIO — mede os dados para dimensionar os relatorios da fase 3.
// So le e escreve no log. findRecordsByFilter aceita filtro em texto;
// $app.countRecords nao (exige $dbx), por isso a contagem e por lista.
onBootstrap((e) => {
  e.next()

  function conta(col, filtro) {
    try {
      const r = $app.findRecordsByFilter(col, filtro, '', 20000, 0)
      return r.length
    } catch (err) {
      return 'ERRO:' + String(err).slice(0, 80)
    }
  }

  try {
    console.log('[F3] itens com custo>0: ' + conta('order_items', 'cost_total > 0'))
    console.log('[F3] itens total: ' + conta('order_items', 'id != ""'))

    // soma de receita e custo dos itens
    try {
      const itens = $app.findRecordsByFilter('order_items', 'id != ""', '', 20000, 0)
      let receita = 0
      let custo = 0
      let semCusto = 0
      for (let i = 0; i < itens.length; i++) {
        const it = itens[i]
        receita += Number(it.get('line_total') || 0)
        const c = Number(it.get('cost_total') || 0)
        custo += c
        if (!c) semCusto++
      }
      console.log(
        '[F3] itens: receita=' +
          receita.toFixed(2) +
          ' custo=' +
          custo.toFixed(2) +
          ' semCusto=' +
          semCusto,
      )
    } catch (err) {
      console.log('[F3] soma itens erro=' + String(err).slice(0, 150))
    }

    // pedidos por status e por mes
    try {
      const ops = $app.findRecordsByFilter('orders', 'id != ""', '-created', 5000, 0)
      const porStatus = {}
      const porMes = {}
      for (let i = 0; i < ops.length; i++) {
        const s = ops[i].getString('commercial_status') || '(vazio)'
        porStatus[s] = (porStatus[s] || 0) + 1
        const m = String(ops[i].getString('created') || '').slice(0, 7)
        porMes[m] = (porMes[m] || 0) + 1
      }
      console.log('[F3] orders status: ' + JSON.stringify(porStatus))
      console.log('[F3] orders por mes: ' + JSON.stringify(porMes))
      console.log('[F3] orders fiscal_status: ' + conta('orders', 'fiscal_status = "autorizado"'))
    } catch (err) {
      console.log('[F3] orders erro=' + String(err).slice(0, 150))
    }

    // orcamentos
    try {
      const qs = $app.findRecordsByFilter('quotes', 'id != ""', '', 5000, 0)
      const st = {}
      for (let i = 0; i < qs.length; i++) {
        const s = qs[i].getString('status') || '(vazio)'
        st[s] = (st[s] || 0) + 1
      }
      console.log('[F3] quotes status: ' + JSON.stringify(st))
    } catch (err) {
      console.log('[F3] quotes erro=' + String(err).slice(0, 150))
    }

    // nf-e
    try {
      const nfes = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 5000, 0)
      const st = {}
      let soma = 0
      let min = ''
      let max = ''
      for (let i = 0; i < nfes.length; i++) {
        const n = nfes[i]
        const s = n.getString('status') || '(vazio)'
        st[s] = (st[s] || 0) + 1
        soma += Number(n.get('total_amount') || 0)
        const d = String(n.getString('issue_date') || '').slice(0, 10)
        if (d) {
          if (!min || d < min) min = d
          if (!max || d > max) max = d
        }
      }
      console.log('[F3] nfe: ' + JSON.stringify(st) + ' soma=' + soma.toFixed(2))
      console.log('[F3] nfe datas: ' + min + ' a ' + max)
    } catch (err) {
      console.log('[F3] nfe erro=' + String(err).slice(0, 150))
    }

    // estoque
    try {
      const ps = $app.findRecordsByFilter('products', 'id != ""', '', 20000, 0)
      let zerados = 0
      let abaixoMin = 0
      let semCusto = 0
      let valorCusto = 0
      let valorVenda = 0
      const abc = {}
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i]
        const q = Number(p.get('stock_quantity') || 0)
        const c = Number(p.get('cost') || 0)
        const v = Number(p.get('price') || 0)
        const m = Number(p.get('min_stock') || 0)
        if (q <= 0) zerados++
        if (m > 0 && q < m) abaixoMin++
        if (c <= 0) semCusto++
        valorCusto += q * c
        valorVenda += q * v
        const a = p.getString('abc_class') || '-'
        abc[a] = (abc[a] || 0) + 1
      }
      console.log(
        '[F3] estoque: total=' +
          ps.length +
          ' zerados=' +
          zerados +
          ' abaixoMin=' +
          abaixoMin +
          ' semCusto=' +
          semCusto,
      )
      console.log(
        '[F3] estoque valor custo=' +
          valorCusto.toFixed(2) +
          ' venda=' +
          valorVenda.toFixed(2) +
          ' abc=' +
          JSON.stringify(abc),
      )
    } catch (err) {
      console.log('[F3] estoque erro=' + String(err).slice(0, 150))
    }

    // movimentos de estoque
    try {
      const ms = $app.findRecordsByFilter('stock_movements', 'id != ""', '-created', 2000, 0)
      const tipos = {}
      for (let i = 0; i < ms.length; i++) {
        const t = ms[i].getString('type') || '(vazio)'
        tipos[t] = (tipos[t] || 0) + 1
      }
      console.log('[F3] stock_movements tipos: ' + JSON.stringify(tipos))
      console.log(
        '[F3] stock_movements data min/max: ' +
          (ms.length ? String(ms[ms.length - 1].getString('created')).slice(0, 10) : '') +
          ' / ' +
          (ms.length ? String(ms[0].getString('created')).slice(0, 10) : ''),
      )
    } catch (err) {
      console.log('[F3] movimentos erro=' + String(err).slice(0, 150))
    }
  } catch (err) {
    console.log('[F3-ERR] ' + String(err).slice(0, 200))
  }
})
