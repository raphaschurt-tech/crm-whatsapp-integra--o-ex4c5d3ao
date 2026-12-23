// pocketbase/hooks/stock_produto_consulta.js
//
// CONSULTA O PRODUTO PELO CÓDIGO, sem gravar nada — pedido do Raphael 23/12/2026:
//   "em Baixa de estoque (manual) quando digitar ou bipar o código quero que
//    aparece igual quando fazemos entrada estoque 'discrição, localização...'"
//
// A entrada de estoque já devolve, ao bipar, o SKU, a descrição, a localização,
// o estoque e o reservado. Esta rota faz a MESMA coisa, só para mostrar antes
// de clicar em Baixar. Não mexe em nada.
//
// As pistas de busca são as mesmas da entrada e da baixa manual:
//   sku, barcode, reduced_code, original_code, supplier_code (com e sem zeros).
// SKU exato vence (regra de 22/12).
//
// JSVM: tudo inline, uma rota por arquivo.
routerAdd(
  'POST',
  '/backend/v1/stock/produto/consultar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const codigoBruto = String(req.code || '').trim()
    const codigo = codigoBruto.replace(/\s+/g, '').toUpperCase()
    if (!codigo) return e.json(400, { ok: false, error: 'Informe o codigo.' })
    const semZeros = codigo.replace(/^0+/, '')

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

    function ficha(p) {
      let reservado = 0
      try {
        const itensOs = $app.findRecordsByFilter(
          'order_items',
          'product_id = {:p} && quantity_reserved > 0',
          '-created',
          20,
          0,
          { p: p.id },
        )
        for (let j = 0; j < itensOs.length; j++) {
          const io = itensOs[j]
          const osId = io.getString('order_id')
          if (!osId) continue
          try {
            const os = $app.findRecordById('orders', osId)
            if (String(os.getString('commercial_status') || '') === 'cancelado') continue
            reservado += Number(io.get('quantity_reserved') || 0)
          } catch (_) {}
        }
      } catch (_) {}
      return {
        id: p.id,
        sku: p.getString('sku'),
        nome: p.getString('name'),
        marca: p.getString('brand') || '',
        estoque: Number(p.get('stock_quantity') || 0),
        reservado: reservado,
        localizacao:
          String(p.getString('location_1') || '') +
          (p.getString('location_2') ? '-' + p.getString('location_2') : '') +
          (p.getString('location_3') ? '-' + p.getString('location_3') : ''),
      }
    }

    // SKU exato vence
    let skuExato = null
    for (let i = 0; i < unicos.length; i++) {
      if (String(unicos[i].getString('sku') || '') === codigo) skuExato = unicos[i]
    }

    if (skuExato) {
      return e.json(200, { ok: true, encontrado: true, produto: ficha(skuExato) })
    }
    if (unicos.length === 1) {
      return e.json(200, { ok: true, encontrado: true, produto: ficha(unicos[0]) })
    }

    const ambiguos = []
    for (let i = 0; i < unicos.length; i++) ambiguos.push(ficha(unicos[i]))
    return e.json(200, {
      ok: true,
      encontrado: false,
      situacao: 'ambiguo',
      mensagem: 'Este codigo serve para ' + ambiguos.length + ' produtos. Escolha qual e.',
      ambiguos: ambiguos,
    })
  },
  $apis.requireAuth(),
)
