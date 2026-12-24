// TEMPORARIO — exercita a mesma logica da rota montar-e-enfileirar em modo
// conferencia, nas OS reais, para ver o que ela responderia.
onBootstrap((e) => {
  e.next()
  try {
    function soDigitos(s) {
      return String(s == null ? '' : s).replace(/[^0-9]/g, '')
    }
    function txt(rec, campo) {
      try {
        return String(rec.getString(campo) || '').trim()
      } catch (_) {
        return ''
      }
    }
    function num(v) {
      const n = Number(v)
      return isNaN(n) ? 0 : n
    }

    let st = null
    try {
      const l = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      st = l && l.length > 0 ? l[0] : null
    } catch (_) {}
    if (!st) {
      console.log('[CONF-ROTA] sem settings')
      return
    }
    console.log(
      '[CONF-ROTA] settings ctrib=' +
        soDigitos(txt(st, 'fiscal_ctrib_nac')) +
        ' nbs=' +
        txt(st, 'fiscal_nbs') +
        ' cst=' +
        txt(st, 'fiscal_cst') +
        ' cclass=' +
        txt(st, 'fiscal_cclass_trib') +
        ' cind=' +
        txt(st, 'fiscal_cind_op') +
        ' im=' +
        txt(st, 'inscricao_municipal'),
    )

    let ordens = []
    try {
      ordens = $app.findRecordsByFilter('orders', 'id != ""', '-created', 50, 0)
    } catch (err) {
      console.log('[CONF-ROTA] OS ERR ' + String(err).slice(0, 120))
      return
    }

    for (let o = 0; o < ordens.length; o++) {
      const order = ordens[o]
      if (String(order.getString('commercial_status') || '') === 'cancelado') continue

      let itens = []
      try {
        itens = $app.findRecordsByFilter('order_items', 'order_id = {:i}', 'created', 200, 0, {
          i: order.id,
        })
      } catch (_) {}
      if (!itens.length) continue

      const produtos = []
      const servicos = []
      for (let i = 0; i < itens.length; i++) {
        if (itens[i].getBool('is_courtesy')) continue
        if (String(itens[i].getString('item_type') || 'produto') === 'servico')
          servicos.push(itens[i])
        else produtos.push(itens[i])
      }

      const cliId = txt(order, 'customer_id')
      let doc = ''
      let nome = ''
      if (cliId) {
        try {
          const c = $app.findRecordById('customers', cliId)
          doc = soDigitos(txt(c, 'cnpj') || txt(c, 'cpf'))
          nome = txt(c, 'name')
        } catch (_) {}
      }

      // NFS-e: faltas
      const faltasNfse = []
      if (servicos.length === 0) faltasNfse.push('sem linha de servico')
      for (let i = 0; i < servicos.length; i++) {
        const it = servicos[i]
        let ctrib = ''
        const sid = txt(it, 'service')
        if (sid) {
          try {
            ctrib = soDigitos(txt($app.findRecordById('services', sid), 'ctrib_nac'))
          } catch (_) {}
        }
        if (!ctrib) ctrib = soDigitos(txt(st, 'fiscal_ctrib_nac'))
        if (!ctrib || ctrib.length !== 6) faltasNfse.push('ctrib invalido')
      }
      if (!doc) faltasNfse.push('tomador sem CPF/CNPJ')
      if (!txt(st, 'inscricao_municipal')) faltasNfse.push('sem IM')

      // NF-e: faltas
      const faltasNfe = []
      if (produtos.length === 0) faltasNfe.push('sem item de produto')
      for (let i = 0; i < produtos.length; i++) {
        const it = produtos[i]
        const pid = txt(it, 'product_id')
        if (!pid) continue
        try {
          const p = $app.findRecordById('products', pid)
          if (soDigitos(txt(p, 'ncm')).length !== 8) faltasNfe.push('sem NCM')
          if (!txt(p, 'tax_code')) faltasNfe.push('sem CSOSN')
        } catch (_) {}
      }
      if (!doc) faltasNfe.push('destinatario sem CPF/CNPJ')

      console.log(
        '[CONF-ROTA] ' +
          txt(order, 'code') +
          ' cliente=' +
          (nome || '(sem)').slice(0, 20) +
          ' doc=' +
          (doc ? 'ok' : 'FALTA') +
          ' itens=' +
          itens.length +
          ' prod=' +
          produtos.length +
          ' serv=' +
          servicos.length +
          ' | NFSE faltas=' +
          (faltasNfse.length ? JSON.stringify(faltasNfse.slice(0, 3)) : '0') +
          ' | NFE faltas=' +
          (faltasNfe.length ? JSON.stringify(faltasNfe.slice(0, 3)) : '0'),
      )
    }
  } catch (err) {
    console.log('[CONF-ROTA-FATAL] ' + String(err).slice(0, 200))
  }
})
