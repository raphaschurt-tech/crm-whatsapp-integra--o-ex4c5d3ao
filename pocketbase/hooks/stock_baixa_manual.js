// pocketbase/hooks/stock_baixa_manual.js
//
// BAIXA MANUAL DE ESTOQUE — pedido do Raphael em 22/12/2026 (voz):
//   "quando eu for dar baixa de estoque... Tenho que criar um campo em entrada
//    de estoque, dá baixa de estoque. Ou já existe alguma coisa na auditoria
//    nisso? Acho que não, né?"
//
// Não existia: só a baixa do faturamento de OS (orders_faturar.js) mexia para
// baixo em stock_quantity. Esta rota é a baixa avulsa, com motivo: perda,
// avaria, uso interno, correção de contagem.
//
// Regras:
//   - a quantidade sai de products.stock_quantity (nunca fica negativa)
//   - grava um movimento em stock_movements: type='saida', origin='manual',
//     notes com o motivo, balance_after = saldo depois
//   - acha o produto pelo código (mesmas pistas da entrada: SKU, barcode,
//     reduced_code, original_code, supplier_code) ou por product_id
//
// JSVM: tudo inline.
routerAdd(
  'POST',
  '/backend/v1/stock/baixa-manual',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    const productId = String(req.product_id || '').trim()
    const codigoBruto = String(req.code || '').trim()
    const qtd = Number(req.quantity || 0)
    const motivo = String(req.reason || '')
      .trim()
      .slice(0, 200)
    const obs = String(req.notes || '')
      .trim()
      .slice(0, 600)

    if (!productId && !codigoBruto)
      return e.json(400, { ok: false, error: 'Informe o codigo ou o produto.' })
    if (!(qtd > 0)) return e.json(400, { ok: false, error: 'Quantidade deve ser maior que zero.' })
    if (!motivo) return e.json(400, { ok: false, error: 'Informe o motivo da baixa.' })

    const codigo = codigoBruto.replace(/\s+/g, '').toUpperCase()
    const semZeros = codigo.replace(/^0+/, '')

    let prod = null
    if (productId) {
      try {
        prod = $app.findRecordById('products', productId)
      } catch (_) {
        return e.json(404, { ok: false, error: 'Produto nao encontrado.' })
      }
    } else {
      const pistas = []
      function junta(filtro, params) {
        try {
          const achou = $app.findRecordsByFilter('products', filtro, 'created', 8, 0, params)
          for (let i = 0; i < achou.length; i++) pistas.push(achou[i])
        } catch (_) {}
      }
      junta('sku = {:c} && is_active = true', { c: codigo })
      junta('barcode = {:c} && is_active = true', { c: codigo })
      junta('reduced_code = {:c} && is_active = true', { c: codigo })
      junta('original_code = {:c} && is_active = true', { c: codigo })
      junta('supplier_code = {:c} && is_active = true', { c: codigo })
      if (semZeros !== codigo) {
        junta('barcode = {:c} && is_active = true', { c: semZeros })
        junta('reduced_code = {:c} && is_active = true', { c: semZeros })
        junta('supplier_code = {:c} && is_active = true', { c: semZeros })
      }
      const unicos = []
      const vistos = {}
      for (let i = 0; i < pistas.length; i++) {
        if (!vistos[pistas[i].id]) {
          vistos[pistas[i].id] = true
          unicos.push(pistas[i])
        }
      }
      if (unicos.length === 0) {
        return e.json(200, {
          ok: true,
          encontrado: false,
          mensagem: 'Nao achei produto com o codigo ' + codigo + '.',
        })
      }
      // SKU exato vence (mesma regra da entrada)
      let skuExato = null
      for (let i = 0; i < unicos.length; i++) {
        if (String(unicos[i].getString('sku') || '') === codigo) skuExato = unicos[i]
      }
      if (skuExato) {
        prod = skuExato
      } else if (unicos.length === 1) {
        prod = unicos[0]
      } else {
        const ambiguos = []
        for (let i = 0; i < unicos.length; i++) {
          const p = unicos[i]
          ambiguos.push({
            id: p.id,
            sku: p.getString('sku'),
            nome: p.getString('name'),
            marca: p.getString('brand') || '',
            estoque: Number(p.get('stock_quantity') || 0),
          })
        }
        return e.json(200, {
          ok: true,
          encontrado: false,
          situacao: 'ambiguo',
          mensagem: 'Este codigo serve para ' + ambiguos.length + ' produtos. Escolha qual e.',
          ambiguos: ambiguos,
        })
      }
    }

    const antes = Number(prod.get('stock_quantity') || 0)
    if (qtd > antes) {
      return e.json(400, {
        ok: false,
        error:
          'So ha ' +
          antes +
          ' unidade(s) de ' +
          prod.getString('sku') +
          ' em estoque. Nao da para baixar ' +
          qtd +
          '.',
      })
    }

    const depois = antes - qtd
    try {
      prod.set('stock_quantity', depois)
      $app.save(prod)
    } catch (err) {
      return e.json(500, { ok: false, error: 'Erro ao gravar o estoque: ' + String(err) })
    }

    try {
      const movCol = $app.findCollectionByNameOrId('stock_movements')
      const mov = new Record(movCol)
      mov.set('product_id', prod.id)
      mov.set('type', 'saida')
      mov.set('quantity', qtd)
      mov.set('sku', prod.getString('sku'))
      mov.set('product_name', prod.getString('name'))
      mov.set('origin', 'manual')
      mov.set('reference', 'BAIXA-MANUAL')
      mov.set('notes', ('Baixa manual: ' + motivo + (obs ? ' — ' + obs : '')).slice(0, 1000))
      mov.set('balance_after', depois)
      $app.save(mov)
    } catch (errMov) {
      console.log('[BAIXA-MANUAL-MOV-ERR]', String(errMov).slice(0, 200))
    }

    console.log(
      '[BAIXA-MANUAL]',
      JSON.stringify({
        sku: prod.getString('sku'),
        qtd: qtd,
        antes: antes,
        depois: depois,
        motivo: motivo,
      }),
    )

    return e.json(200, {
      ok: true,
      encontrado: true,
      sku: prod.getString('sku'),
      nome: prod.getString('name'),
      quantidade: qtd,
      estoque_antes: antes,
      estoque_depois: depois,
      mensagem:
        'Baixa de ' + qtd + ' un. de ' + prod.getString('sku') + '. Estoque: ' + depois + '.',
    })
  },
  $apis.requireAuth(),
)

// ------------------------------------ ultimas baixas manuais (para conferir)
routerAdd(
  'GET',
  '/backend/v1/stock/baixa-manual/historico',
  (e) => {
    try {
      const movs = $app.findRecordsByFilter(
        'stock_movements',
        'origin = "manual" && type = "saida"',
        '-created',
        30,
        0,
      )
      const lista = []
      for (let i = 0; i < movs.length; i++) {
        const m = movs[i]
        lista.push({
          id: m.id,
          sku: m.getString('sku'),
          nome: m.getString('product_name'),
          quantidade: Number(m.get('quantity') || 0),
          notes: m.getString('notes'),
          balance_after: Number(m.get('balance_after') || 0),
          created: String(m.get('created') || ''),
        })
      }
      return e.json(200, { ok: true, lista: lista })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)
