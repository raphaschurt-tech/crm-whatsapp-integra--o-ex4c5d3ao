// pocketbase/hooks/stock_entrada.js
//
// ENTRADA DE ESTOQUE — rotas do CRM. Pedido do Raphael em 22/12/2026 (voz).
//
// O QUE ELE DESCREVEU, COM AS PALAVRAS DELE:
//   "eu seleciono nota recebida ou OS sem nota. Ou eu bipo, ou eu digito o
//    código do fornecedor e quantidade. E se eu bipar duas vezes o mesmo, soma
//    a quantidade. E se eu bipar um outro, abre um próximo produto. Conforme eu
//    vou pegando, eu vou bipando e vou pondo do lado."
//   "no final eu clico salvar. Aí grava."
//   "vai sair com a quantidade do estoque e a localização."
//   "se já tiver reservado, né? Por exemplo, chegou produto, só que já tá
//    reservado pela OS (...) eu não vou pôr no estoque, mas eu também não vou
//    imprimir etiqueta. Então eu já deixo pra entregar pro cliente."
//
// DECISÕES TOMADAS AQUI (não são escolha minha, são o que ele disse):
//   - bipar o mesmo código SOMA na linha que já existe (não cria linha nova)
//   - bipar outro código abre uma linha nova
//   - a quantidade pode ser digitada quando a embalagem traz 2, 4, etc.
//   - o estoque só é mexido em "finalizar" — nada automático
//   - a baixa de reserva não é feita aqui: quem tem OS reservada aparece no
//     relatório como "separado para entrega" e ele decide
//
// A ROTA DE RESOLUÇÃO DO CÓDIGO COPIA a que já existe em stock_audit.js:
// o mesmo código pode ser SKU de um produto e código reduzido de OUTRO
// (2.882 casos medidos em 05/12) — quando empata, NÃO escolhe: devolve a
// lista para ele dizer qual é.
//
// JSVM: tudo inline.

// ---------------------------------------------------- abrir sessão de entrada
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/iniciar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    const origin = String(req.origin || 'nota').trim() === 'os' ? 'os' : 'nota'
    const reference = String(req.reference || '').slice(0, 120)
    const supplier = String(req.supplier || '').slice(0, 160)

    const agora = new Date(Date.now() - 3 * 3600 * 1000)
    const code =
      'ENT-' +
      agora.toISOString().slice(0, 10).replace(/-/g, '') +
      '-' +
      String(Date.now()).slice(-5)

    try {
      const col = $app.findCollectionByNameOrId('stock_entry_sessions')
      const rec = new Record(col)
      rec.set('code', code)
      rec.set('origin', origin)
      rec.set('reference', reference)
      rec.set('supplier', supplier)
      rec.set('status', 'aberta')
      rec.set('items_count', 0)
      rec.set('total_quantity', 0)
      if (e.auth) rec.set('created_by', e.auth.id)
      $app.save(rec)
      console.log('[ENTRADA-INICIAR]', JSON.stringify({ code: code, id: rec.id, origin: origin }))
      return e.json(200, { ok: true, id: rec.id, code: code })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// -------------------------------------------- bipar / digitar um código
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/bipar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    const sessionId = String(req.session_id || '').trim()
    const codigoBruto = String(req.code || '').trim()
    const qtd = Number(req.quantity || 1)
    const produtoEscolhido = String(req.product_id || '').trim()

    if (!sessionId) return e.json(400, { ok: false, error: 'session_id obrigatorio' })
    if (!codigoBruto && !produtoEscolhido)
      return e.json(400, { ok: false, error: 'Informe o codigo ou o produto.' })
    if (!(qtd > 0)) return e.json(400, { ok: false, error: 'Quantidade deve ser maior que zero.' })

    function soDigitos(s) {
      return String(s == null ? '' : s).replace(/[^0-9]/g, '')
    }
    const codigo = codigoBruto.replace(/\s+/g, '').toUpperCase()
    const semZeros = codigo.replace(/^0+/, '')

    let sessao = null
    try {
      sessao = $app.findRecordById('stock_entry_sessions', sessionId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Sessao de entrada nao encontrada' })
    }
    if (String(sessao.getString('status') || '') !== 'aberta') {
      return e.json(400, { ok: false, error: 'Esta sessao ja foi finalizada ou cancelada.' })
    }

    // ---- procura o produto (mesmas pistas da auditoria de localizacao)
    const pistas = []
    function junta(filtro, params, rotulo) {
      try {
        const achou = $app.findRecordsByFilter('products', filtro, 'created', 8, 0, params)
        for (let i = 0; i < achou.length; i++) pistas.push({ prod: achou[i], como: rotulo })
      } catch (_) {}
    }
    junta('sku = {:c} && is_active = true', { c: codigo }, 'sku')
    junta('barcode = {:c} && is_active = true', { c: codigo }, 'barcode')
    junta('reduced_code = {:c} && is_active = true', { c: codigo }, 'fornecedor')
    junta('original_code = {:c} && is_active = true', { c: codigo }, 'original')
    junta('supplier_code = {:c} && is_active = true', { c: codigo }, 'fornecedor')
    if (semZeros !== codigo) {
      junta('barcode = {:c} && is_active = true', { c: semZeros }, 'barcode')
      junta('reduced_code = {:c} && is_active = true', { c: semZeros }, 'fornecedor')
      junta('supplier_code = {:c} && is_active = true', { c: semZeros }, 'fornecedor')
    }
    if (soDigitos(codigo).length >= 8 && soDigitos(codigo) !== codigo) {
      junta('barcode = {:c} && is_active = true', { c: soDigitos(codigo) }, 'barcode')
    }

    const candidatos = []
    const vistos = {}
    for (let i = 0; i < pistas.length; i++) {
      if (!vistos[pistas[i].prod.id]) {
        vistos[pistas[i].prod.id] = true
        candidatos.push(pistas[i])
      }
    }

    let prod = null
    let comoAchou = 'manual'
    let ambiguos = []

    if (produtoEscolhido) {
      try {
        prod = $app.findRecordById('products', produtoEscolhido)
        comoAchou = 'escolhido'
      } catch (_) {
        prod = null
      }
    } else if (candidatos.length === 1) {
      prod = candidatos[0].prod
      comoAchou = candidatos[0].como
    } else if (candidatos.length > 1) {
      // MEMÓRIA DA ESCOLHA (22/12): ele já disse, nesta sessão, qual produto
      // este código é. Bipar de novo tem que SOMAR, não perguntar outra vez —
      // foi o que ele pediu: "se eu bipar duas vezes o mesmo, soma a
      // quantidade". Sem isso, o 2º bipe do mesmo código ambíguo travava.
      let jaEscolhido = null
      try {
        const anteriores = $app.findRecordsByFilter(
          'stock_entry_items',
          'session = {:s} && code_read = {:c}',
          '-created',
          1,
          0,
          { s: sessionId, c: codigo },
        )
        if (anteriores && anteriores.length > 0) {
          const pidAnt = anteriores[0].getString('product')
          if (pidAnt) {
            for (let k = 0; k < candidatos.length; k++) {
              if (candidatos[k].prod.id === pidAnt) {
                jaEscolhido = candidatos[k]
                break
              }
            }
          }
        }
      } catch (_) {}

      if (jaEscolhido) {
        prod = jaEscolhido.prod
        comoAchou = 'memoria-da-escolha'
      } else {
        ambiguos = candidatos.map(function (c) {
          const p = c.prod
          return {
            id: p.id,
            sku: p.getString('sku'),
            nome: p.getString('name'),
            como: c.como,
            estoque: Number(p.get('stock_quantity') || 0),
          }
        })
        return e.json(200, {
          ok: true,
          encontrado: false,
          situacao: 'ambiguo',
          mensagem: 'Este codigo serve para ' + ambiguos.length + ' produtos. Escolha qual e.',
          ambiguos: ambiguos,
        })
      }
    } else {
      return e.json(200, {
        ok: true,
        encontrado: false,
        situacao: 'nao_encontrado',
        mensagem: 'Nao achei produto com o codigo ' + codigo + '.',
      })
    }

    if (!prod) {
      return e.json(200, {
        ok: true,
        encontrado: false,
        situacao: 'nao_encontrado',
        mensagem: 'Nao achei produto com o codigo ' + codigo + '.',
      })
    }

    // ---- já existe linha deste produto nesta sessão? então SOMA
    let item = null
    try {
      const achouItem = $app.findRecordsByFilter(
        'stock_entry_items',
        'session = {:s} && product = {:p}',
        '-created',
        1,
        0,
        { s: sessionId, p: prod.id },
      )
      item = achouItem && achouItem.length > 0 ? achouItem[0] : null
    } catch (_) {
      item = null
    }

    let somou = false
    try {
      if (item) {
        const antes = Number(item.get('quantity') || 0)
        item.set('quantity', antes + qtd)
        item.set('code_read', codigo || String(item.getString('code_read') || ''))
        $app.save(item)
        somou = true
      } else {
        const colIt = $app.findCollectionByNameOrId('stock_entry_items')
        item = new Record(colIt)
        item.set('session', sessionId)
        item.set('product', prod.id)
        item.set('sku', prod.getString('sku'))
        item.set('product_name', prod.getString('name'))
        item.set('code_read', codigo)
        item.set('quantity', qtd)
        item.set('unit_cost', Number(prod.get('cost') || 0))
        $app.save(item)
      }
    } catch (errSave) {
      return e.json(500, { ok: false, error: String(errSave) })
    }

    // ---- reserva por OS aberta (para o relatório)
    let reservado = 0
    let reservadoPara = ''
    try {
      const itensOs = $app.findRecordsByFilter(
        'order_items',
        'product_id = {:p} && quantity_reserved > 0',
        '-created',
        20,
        0,
        { p: prod.id },
      )
      for (let j = 0; j < itensOs.length; j++) {
        const io = itensOs[j]
        const osId = io.getString('order_id')
        if (!osId) continue
        try {
          const os = $app.findRecordById('orders', osId)
          if (String(os.getString('commercial_status') || '') === 'cancelado') continue
          reservado += Number(io.get('quantity_reserved') || 0)
          reservadoPara += (reservadoPara ? ', ' : '') + String(os.getString('code') || '')
        } catch (_) {}
      }
    } catch (_) {}

    console.log(
      '[ENTRADA-BIPE]',
      JSON.stringify({
        sessao: sessionId,
        sku: prod.getString('sku'),
        qtd: qtd,
        somou: somou,
        como: comoAchou,
      }),
    )

    return e.json(200, {
      ok: true,
      encontrado: true,
      situacao: 'ok',
      item_id: item.id,
      product_id: prod.id,
      sku: prod.getString('sku'),
      nome: prod.getString('name'),
      quantity: Number(item.get('quantity') || 0),
      somou: somou,
      como_achou: comoAchou,
      estoque_atual: Number(prod.get('stock_quantity') || 0),
      localizacao:
        String(prod.getString('location_1') || '') +
        (prod.getString('location_2') ? '-' + prod.getString('location_2') : '') +
        (prod.getString('location_3') ? '-' + prod.getString('location_3') : ''),
      reservado: reservado,
      reservado_para: reservadoPara,
      mensagem: somou
        ? 'Somado. ' +
          prod.getString('sku') +
          ' agora com ' +
          Number(item.get('quantity') || 0) +
          '.'
        : 'Adicionado. ' + prod.getString('sku'),
    })
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------- itens da sessão
routerAdd(
  'GET',
  '/backend/v1/stock/entrada/itens',
  (e) => {
    const sessionId = String(e.request.url.query().get('session_id') || '').trim()
    if (!sessionId) return e.json(400, { ok: false, error: 'session_id obrigatorio' })
    try {
      const itens = $app.findRecordsByFilter(
        'stock_entry_items',
        'session = {:s}',
        '-created',
        500,
        0,
        { s: sessionId },
      )
      const lista = []
      let totalQtd = 0
      for (let i = 0; i < itens.length; i++) {
        const it = itens[i]
        const q = Number(it.get('quantity') || 0)
        totalQtd += q
        let loc = ''
        let estoque = 0
        let reservado = 0
        try {
          const p = $app.findRecordById('products', it.getString('product'))
          loc =
            String(p.getString('location_1') || '') +
            (p.getString('location_2') ? '-' + p.getString('location_2') : '') +
            (p.getString('location_3') ? '-' + p.getString('location_3') : '')
          estoque = Number(p.get('stock_quantity') || 0)
          reservado = Number(p.get('reserved_quantity') || 0)
        } catch (_) {}
        lista.push({
          id: it.id,
          product_id: it.getString('product'),
          sku: it.getString('sku'),
          nome: it.getString('product_name'),
          code_read: it.getString('code_read'),
          quantity: q,
          location: loc,
          estoque_atual: estoque,
          reservado: reservado,
          labels: Number(it.get('labels') || 0),
        })
      }
      return e.json(200, {
        ok: true,
        itens: lista,
        total_itens: lista.length,
        total_quantidade: totalQtd,
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// ---------------------------------------------- ajustar quantidade / etiquetas
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/item',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const itemId = String(req.item_id || '').trim()
    if (!itemId) return e.json(400, { ok: false, error: 'item_id obrigatorio' })
    try {
      const it = $app.findRecordById('stock_entry_items', itemId)
      if (req.quantity !== undefined && req.quantity !== null) {
        const q = Number(req.quantity)
        if (!(q > 0)) return e.json(400, { ok: false, error: 'Quantidade invalida.' })
        it.set('quantity', q)
      }
      if (req.labels !== undefined && req.labels !== null) {
        it.set('labels', Number(req.labels))
      }
      $app.save(it)
      return e.json(200, { ok: true, id: it.id })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------- remover item
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/remover',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const itemId = String(req.item_id || '').trim()
    if (!itemId) return e.json(400, { ok: false, error: 'item_id obrigatorio' })
    try {
      const it = $app.findRecordById('stock_entry_items', itemId)
      $app.delete(it)
      return e.json(200, { ok: true })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// -------------------------------------------- FINALIZAR: dá a entrada de verdade
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/finalizar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const sessionId = String(req.session_id || '').trim()
    if (!sessionId) return e.json(400, { ok: false, error: 'session_id obrigatorio' })

    let sessao = null
    try {
      sessao = $app.findRecordById('stock_entry_sessions', sessionId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Sessao de entrada nao encontrada' })
    }
    if (String(sessao.getString('status') || '') !== 'aberta') {
      return e.json(400, { ok: false, error: 'Esta sessao ja foi finalizada.' })
    }

    let itens = []
    try {
      itens = $app.findRecordsByFilter('stock_entry_items', 'session = {:s}', 'created', 500, 0, {
        s: sessionId,
      })
    } catch (_) {
      itens = []
    }
    if (!itens || itens.length === 0) {
      return e.json(400, { ok: false, error: 'Nao ha itens para dar entrada.' })
    }

    const movCol = $app.findCollectionByNameOrId('stock_movements')
    const ref = String(sessao.getString('reference') || sessao.getString('code') || '')
    let totalQtd = 0
    const relatorio = []
    let erros = 0

    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      const q = Number(it.get('quantity') || 0)
      if (!(q > 0)) continue
      const pid = it.getString('product')
      if (!pid) continue
      let prod = null
      try {
        prod = $app.findRecordById('products', pid)
      } catch (_) {
        continue
      }

      try {
        const antes = Number(prod.get('stock_quantity') || 0)
        const depois = antes + q
        prod.set('stock_quantity', depois)
        $app.save(prod)

        const mov = new Record(movCol)
        mov.set('product_id', pid)
        mov.set('type', 'entrada')
        mov.set('quantity', q)
        mov.set('sku', prod.getString('sku'))
        mov.set('product_name', prod.getString('name'))
        mov.set('origin', String(sessao.getString('origin') || '') === 'os' ? 'compra' : 'nfe')
        mov.set('reference', ref)
        mov.set('notes', 'Entrada de estoque ' + String(sessao.getString('code') || ''))
        mov.set('balance_after', depois)
        $app.save(mov)

        totalQtd += q
        relatorio.push({
          sku: prod.getString('sku'),
          nome: prod.getString('name'),
          quantidade: q,
          estoque_antes: antes,
          estoque_depois: depois,
          location:
            String(prod.getString('location_1') || '') +
            (prod.getString('location_2') ? '-' + prod.getString('location_2') : '') +
            (prod.getString('location_3') ? '-' + prod.getString('location_3') : ''),
          labels: Number(it.get('labels') || 0),
        })
      } catch (errItem) {
        erros++
        console.log('[ENTRADA-FINALIZAR-ITEM-ERR]', String(errItem).slice(0, 200))
      }
    }

    try {
      sessao.set('status', 'finalizada')
      sessao.set('items_count', relatorio.length)
      sessao.set('total_quantity', totalQtd)
      sessao.set('finished_at', new Date().toISOString())
      $app.save(sessao)
    } catch (_) {}

    console.log(
      '[ENTRADA-FINALIZADA]',
      JSON.stringify({
        sessao: sessionId,
        code: sessao.getString('code'),
        itens: relatorio.length,
        totalQtd: totalQtd,
        erros: erros,
      }),
    )

    return e.json(200, {
      ok: true,
      total_itens: relatorio.length,
      total_quantidade: totalQtd,
      erros: erros,
      relatorio: relatorio,
    })
  },
  $apis.requireAuth(),
)
