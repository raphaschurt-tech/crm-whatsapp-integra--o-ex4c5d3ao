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

    // SKU EXATO VENCE (22/12/2026, pedido dele: "quando é código, o código é a
    // SKU que eu digitei... então não tem dúvida"). O SKU é único na base
    // (conferido: 0 duplicados entre ativos), então se o código digitado é
    // exatamente o SKU de um produto, é ele — não pergunta, mesmo que outro
    // produto tenha esse número como código de fornecedor (2.884 casos).
    let skuExato = null
    for (let i = 0; i < candidatos.length; i++) {
      if (candidatos[i].como === 'sku') {
        skuExato = candidatos[i]
        break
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
    } else if (skuExato) {
      prod = skuExato.prod
      comoAchou = 'sku'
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
            marca: p.getString('brand') || '',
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
        let supplierCode = ''
        let unitCost = 0
        try {
          const p = $app.findRecordById('products', it.getString('product'))
          supplierCode = String(p.getString('supplier_code') || '')
          loc =
            String(p.getString('location_1') || '') +
            (p.getString('location_2') ? '-' + p.getString('location_2') : '') +
            (p.getString('location_3') ? '-' + p.getString('location_3') : '')
          estoque = Number(p.get('stock_quantity') || 0)
          reservado = Number(p.get('reserved_quantity') || 0)
          // CUSTO (regra do dono, 31/12/2026): "todo produto tem que ter custo" —
          // a conferencia mostra o custo atual do produto para poder ajustar.
          unitCost = Number(p.get('cost') || 0)
        } catch (_) {}
        lista.push({
          id: it.id,
          product_id: it.getString('product'),
          sku: it.getString('sku'),
          supplier_code: supplierCode,
          nome: it.getString('product_name'),
          code_read: it.getString('code_read'),
          quantity: q,
          location: loc,
          estoque_atual: estoque,
          reservado: reservado,
          labels: Number(it.get('labels') || 0),
          unit_cost: unitCost,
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

    // ── REFERENCIA CANONICA (corrigido 27/12/2026, autorizado pelo dono) ──
    // PROBLEMA REAL MEDIDO: a mesma mercadoria entrava duas vezes porque os
    // dois caminhos gravavam referencias que nunca se encontram:
    //   - entrada pela FOTO DA OS grava em `reference` o numero da OS (PED-0011)
    //   - entrada pela NOTA grava a CHAVE DE ACESSO (44 digitos)
    // A trava compara `stock_movements.reference` com essa string unica, entao
    // OS e nota passavam as duas pela trava sem se enxergar -> mercadoria
    // duplicada no estoque.
    //
    // SOLUCAO: gravar TAMBEM uma referencia canonica que identifica a
    // mercadoria de forma independente do caminho. Quando a OS tem nota
    // vinculada (fiscal_key), a canonica e a chave da nota — assim foto da OS e
    // nota caem na MESMA string. Sem nota vinculada, a canonica e a propria
    // referencia.
    //
    // Como o campo `reference` de stock_movements e texto livre, grava-se nele
    // a canonica e a referencia de origem vai para a descricao/campo de nota,
    // preservando o rastro.
    function refCanonica(sess) {
      const propria = String(sess.getString('reference') || sess.getString('code') || '')
      // 1) a sessao pode ja trazer a chave da nota na propria referencia
      const soDig = propria.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
      if (soDig.length === 44) return { ref: soDig, origem: 'nota' }

      // 2) a OS vinculada pode ter chave fiscal — tenta achar a OS pela
      //    referencia e usar a chave dela
      try {
        const ordens = $app.findRecordsByFilter('orders', 'code = {:c}', '-created', 1, 0, {
          c: propria,
        })
        if (ordens && ordens.length > 0) {
          // A CHAVE NAO E SO DIGITO, E O TAMANHO NAO E SEMPRE 44.
          // Medido no dev em 27/12: fiscal_key = "NFS" + 44 chars = 50
          // caracteres (35503...26ZAM2 precedida de "NFS"). A NFS-e grava o
          // idDps com prefixo; a NF-e grava 44 limpos. Exigir exatamente 44
          // fazia a OS com nota parecer "sem nota", e a trava de duplicidade
          // continuava cega. Aceito as duas formas e guardo os 44 finais, que
          // sao a chave canonica nas duas.
          const bruta = String(ordens[0].getString('fiscal_key') || '')
            .replace(/[^0-9A-Za-z]/g, '')
            .toUpperCase()
          if (bruta.length >= 44) {
            return { ref: bruta.slice(-44), origem: 'os+nota' }
          }
        }
      } catch (_) {}

      // 3) sem nota vinculada: a canonica e a propria referencia
      return { ref: propria, origem: 'os-sem-nota' }
    }
    const canon = refCanonica(sessao)
    const ref = canon.ref
    console.log(
      '[ENTRADA-REF]',
      JSON.stringify({
        sessao: sessionId,
        referencia_sessao: String(sessao.getString('reference') || ''),
        canonica: ref,
        origem: canon.origem,
      }),
    )
    // ── CUSTO DO PRODUTO (regra do dono, 31/12/2026): "todo produto tem que ter
    // custo: gravar custo do XML no produto na entrada com nota, gerar preço de
    // venda pela margem da família e permitir custo nos itens fora da nota". ──
    // Prioridade por item: custo digitado na conferência > custo unitário do XML
    // da nota (item casado) > custo que o produto já tem (nunca zera).
    // CORREÇÃO DE BUG PRÉ-EXISTENTE: `movCol` era usado abaixo sem nunca ser
    // definido nesta rota (só o estornar definia o dele) — a finalização com
    // nota caía no catch por item (ex.: ENT-20261231-79584 gravou estoque mas
    // items_count 0 e nenhum movimento). Definir aqui:
    let movCol = null
    try {
      movCol = $app.findCollectionByNameOrId('stock_movements')
    } catch (_) {}

    // ── TRAVA DO DONO (31/12/2026): "assim não dá entrada em nota sem o produto
    // ou produto errado — tem que estar casado com produto do CRM". Se a sessão
    // tem nota vinculada, reconfere AGORA, na própria /finalizar, se TODO item
    // da nota está casado com produto do CRM — igual ao que a conferência
    // calcula. Item sem casar => rejeita e pede a Fila de Revisão. Defesa de
    // verdade: vale mesmo chamando a rota por fora do front.
    const nfeIdTrava = String(req.nfe_id || sessao.getString('nfe') || '').trim()
    if (nfeIdTrava) {
      let nfeTrava = null
      try {
        nfeTrava = $app.findRecordById('nfe_processed', nfeIdTrava)
      } catch (_) {
        nfeTrava = null
      }
      if (nfeTrava) {
        if (!sessao.getString('nfe')) {
          try {
            sessao.set('nfe', nfeIdTrava)
            $app.save(sessao)
          } catch (_) {}
        }
        let rawTrava = []
        try {
          let rt = ''
          try {
            rt = String(nfeTrava.getString('raw_items') || '')
          } catch (_) {}
          if (!rt) {
            try {
              rt = JSON.stringify(nfeTrava.get('raw_items'))
            } catch (_) {}
          }
          if (rt && rt.trim() && rt !== 'null') {
            const pt = JSON.parse(rt)
            if (Array.isArray(pt)) rawTrava = pt
          }
        } catch (eParseT) {
          console.log('[ENTRADA-TRAVA-PARSE-ERR]', String(eParseT).slice(0, 200))
          rawTrava = []
        }
        function acharProdutoTrava(codigo) {
          const c = String(codigo == null ? '' : codigo)
            .trim()
            .toUpperCase()
          if (!c) return null
          const semZeros = c.replace(/^0+/, '')
          const achados = []
          const vistos = {}
          function tentaT(filtro, params) {
            try {
              const a = $app.findRecordsByFilter('products', filtro, 'created', 5, 0, params)
              for (let k = 0; k < a.length; k++) {
                if (!vistos[a[k].id]) {
                  vistos[a[k].id] = true
                  achados.push(a[k])
                }
              }
            } catch (_) {}
          }
          tentaT('sku = {:c} && is_active = true', { c: c })
          tentaT('barcode = {:c} && is_active = true', { c: c })
          tentaT('reduced_code = {:c} && is_active = true', { c: c })
          tentaT('original_code = {:c} && is_active = true', { c: c })
          tentaT('supplier_code = {:c} && is_active = true', { c: c })
          if (semZeros !== c) {
            tentaT('barcode = {:c} && is_active = true', { c: semZeros })
            tentaT('reduced_code = {:c} && is_active = true', { c: semZeros })
            tentaT('supplier_code = {:c} && is_active = true', { c: semZeros })
          }
          if (achados.length === 1) return achados[0]
          if (achados.length > 1) return { ambiguo: true }
          return null
        }
        function doAprendizadoTrava(codigo) {
          try {
            const m = $app.findRecordsByFilter(
              'nfe_product_mappings',
              'supplier_cnpj = {:cnpj} && supplier_code = {:code}',
              '-created',
              1,
              0,
              {
                cnpj: nfeTrava.getString('supplier_cnpj'),
                code: String(codigo == null ? '' : codigo),
              },
            )
            if (m && m.length > 0) {
              const pid = m[0].getString('product')
              if (pid) return $app.findRecordById('products', pid)
            }
          } catch (_) {}
          return null
        }
        let semConciliarTrava = 0
        for (let ti = 0; ti < rawTrava.length; ti++) {
          const riT = rawTrava[ti]
          const codT = riT.cProd != null ? String(riT.cProd) : ''
          let pT = doAprendizadoTrava(codT)
          if (!pT) {
            const rT = acharProdutoTrava(codT)
            if (rT && rT.ambiguo) pT = null
            else pT = rT
          }
          if (!pT) {
            semConciliarTrava++
            console.log(
              '[ENTRADA-TRAVA-ITEM]',
              JSON.stringify({ sessao: sessionId, cProd: codT, desc: riT.xProd || '' }),
            )
          }
        }
        if (semConciliarTrava > 0) {
          console.log(
            '[ENTRADA-TRAVA]',
            JSON.stringify({ sessao: sessionId, sem_conciliar: semConciliarTrava }),
          )
          return e.json(400, {
            ok: false,
            error:
              'Esta nota tem ' +
              semConciliarTrava +
              ' item(ns) que não casou com produto do CRM. Resolva na Fila de Revisão ("Confirmar e Aprender" ou "Cadastrar a partir do XML") antes de dar entrada.',
            sem_conciliar: semConciliarTrava,
          })
        }
      }
    }

    // mapa do custo unitário do XML da nota da sessão, por código do fornecedor
    const custoXml = {}
    try {
      let nfeIdCusto = String(sessao.getString('nfe') || '').trim()
      if (!nfeIdCusto) nfeIdCusto = String(req.nfe_id || '').trim()
      if (nfeIdCusto) {
        const nfeCusto = $app.findRecordById('nfe_processed', nfeIdCusto)
        const xmlItens = nfeCusto.get('items') || []
        for (let xi = 0; xi < xmlItens.length; xi++) {
          const xiIt = xmlItens[xi]
          const uc = Number(xiIt.unit_cost || 0)
          if (!(uc > 0)) continue
          const chaves = [xiIt.supplier_code, xiIt.cProd, xiIt.codigo]
          for (let k = 0; k < chaves.length; k++) {
            const ck = String(chaves[k] || '')
              .replace(/\s+/g, '')
              .toUpperCase()
            if (!ck) continue
            custoXml[ck] = uc
            const ckD = ck.replace(/[^0-9]/g, '')
            if (ckD) custoXml[ckD] = uc
          }
        }
      }
    } catch (errXml) {
      console.log('[ENTRADA-CUSTO-XML-ERR]', String(errXml).slice(0, 200))
    }

    function chaveBuscaCusto(s) {
      const c = String(s == null ? '' : s)
        .replace(/\s+/g, '')
        .toUpperCase()
      return [c, c.replace(/^0+/, ''), c.replace(/[^0-9]/g, '')]
    }
    function custoXmlPara(codigos) {
      for (let i = 0; i < codigos.length; i++) {
        const chs = chaveBuscaCusto(codigos[i])
        for (let j = 0; j < chs.length; j++) {
          const v = chs[j]
          if (v && custoXml[v] > 0) return custoXml[v]
        }
      }
      return 0
    }

    // margem da família: fator margin_factor/margin do registro da família quando
    // existir; senão a fórmula do dono já usada no pipeline de preço (COXIM x2,8 /
    // demais x3,6). Produto SEM família => só custo, preço fica como está (0 =
    // "sob consulta").
    function margemDaFamilia(prod) {
      let nome = ''
      let margem = 0
      try {
        const sf = String(prod.getString('sou_family') || '').trim()
        if (sf) nome = sf
      } catch (_) {}
      try {
        const fid = String(prod.getString('family') || '').trim()
        if (fid) {
          const f = $app.findRecordById('item_families', fid)
          const fn = String(f.getString('name') || '').trim()
          if (!nome && fn) nome = fn
          try {
            const m = f.getFloat('margin_factor')
            if (m > 0) margem = m
          } catch (_) {}
          try {
            if (!(margem > 0)) {
              const m2 = f.getFloat('margin')
              if (m2 > 0) margem = m2
            }
          } catch (_) {}
        }
      } catch (_) {}
      if (!(margem > 0) && nome) {
        const ehCoxim =
          String(nome || '')
            .toUpperCase()
            .indexOf('COXIM') === 0
        margem = ehCoxim ? 2.8 : 3.6
      }
      return { nome: nome, margem: margem }
    }

    let totalQtd = 0
    const relatorio = []
    let erros = 0
    let custosGravados = 0
    // custo digitado na conferência: { item_id | product_id: valor }
    let custosFront = {}
    try {
      if (req.custos && typeof req.custos === 'object') custosFront = req.custos
    } catch (_) {}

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

      // TRAVA DE DUPLICIDADE (22/12/2026): se esta referencia ja deu entrada
      // neste mesmo produto, NAO soma de novo — sai no relatorio como
      // "ja lancado". Foi o que ele pediu: a nota pode chegar depois da foto
      // da OS e o item nao pode ser lancado duas vezes.
      try {
        if (ref) {
          // ESTORNO (22/12): se a entrada daquela referencia foi estornada, o
          // ultimo movimento da referencia e UM ESTORNO — entao a referencia
          // esta LIVRE para ser lancada de novo. So trava quando o ultimo
          // movimento e a propria entrada.
          const movsRef = $app.findRecordsByFilter(
            'stock_movements',
            'product_id = {:p} && reference = {:r} && (type = "entrada" || type = "estorno")',
            '-created',
            1,
            0,
            { p: pid, r: ref },
          )
          const jaEntrou =
            movsRef && movsRef.length > 0 && movsRef[0].getString('type') === 'entrada'
              ? movsRef
              : []
          if (jaEntrou && jaEntrou.length > 0) {
            relatorio.push({
              sku: prod.getString('sku'),
              nome: prod.getString('name'),
              quantidade: 0,
              estoque_antes: Number(prod.get('stock_quantity') || 0),
              estoque_depois: Number(prod.get('stock_quantity') || 0),
              location:
                String(prod.getString('location_1') || '') +
                (prod.getString('location_2') ? '-' + prod.getString('location_2') : '') +
                (prod.getString('location_3') ? '-' + prod.getString('location_3') : ''),
              labels: 0,
              ja_lancado: true,
              motivo: 'Ja entrou pela referencia ' + ref + '. Nao somado de novo.',
            })
            console.log(
              '[ENTRADA-DUPLICADA]',
              JSON.stringify({ sessao: sessionId, sku: prod.getString('sku'), ref: ref }),
            )
            continue
          }
        }
      } catch (eDup) {}

      try {
        const antes = Number(prod.get('stock_quantity') || 0)
        const depois = antes + q
        prod.set('stock_quantity', depois)
        $app.save(prod)

        // ── CUSTO + PREÇO DE VENDA (regra do dono, 31/12/2026) ──
        // Casado com o XML => grava o custo unitário da nota; fora da nota =>
        // usa o custo digitado na conferência (ou o que o produto já tem).
        // Ao gravar custo, preço de venda = custo x margem da família.
        try {
          const custoFront = Number((custosFront && (custosFront[it.id] || custosFront[pid])) || 0)
          const custoXmlIt = custoXmlPara([
            it.getString('code_read'),
            it.getString('sku'),
            prod.getString('supplier_code'),
          ])
          const custoAtual = Number(prod.get('cost') || 0)
          let novoCusto = custoFront > 0 ? custoFront : custoXmlIt > 0 ? custoXmlIt : custoAtual
          if (novoCusto > 0 && Math.abs(novoCusto - custoAtual) > 0.0001) {
            prod.set('cost', novoCusto)
            const fam = margemDaFamilia(prod)
            let precoNovo = 0
            if (fam.margem > 0 && novoCusto > 0) {
              // arredonda PARA CIMA no próximo 10 centavos (mesma fórmula do pipeline)
              precoNovo = Math.ceil(Math.round(novoCusto * fam.margem * 100) / 10) / 10
              if (precoNovo > 0) prod.set('price', precoNovo)
            }
            $app.save(prod)
            custosGravados++
            console.log(
              '[ENTRADA-CUSTO]',
              JSON.stringify({
                sku: prod.getString('sku'),
                custo: novoCusto,
                origem: custoFront > 0 ? 'conferencia' : custoXmlIt > 0 ? 'xml' : 'existente',
                familia: fam.nome,
                margem: fam.margem,
                preco: precoNovo,
              }),
            )
          }
        } catch (errCusto) {
          console.log('[ENTRADA-CUSTO-ERR]', String(errCusto).slice(0, 200))
        }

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
          custo: Number(prod.get('cost') || 0),
          custo_origem:
            custoFront && (custosFront[it.id] || custosFront[pid])
              ? 'conferencia'
              : custoXmlPara([
                    it.getString('code_read'),
                    it.getString('sku'),
                    prod.getString('supplier_code'),
                  ]) > 0
                ? 'xml'
                : 'existente',
        })
      } catch (errItem) {
        erros++
        console.log('[ENTRADA-FINALIZAR-ITEM-ERR]', String(errItem).slice(0, 200))
      }
    }

    let manifestacaoInfo = ''
    // MANIFESTAÇÃO DA NOTA (23/12/2026, pedido dele: "quando fazemos entrada com
    // nota tem que manifestar a nota do fornecedor"). Se a entrada foi conferida
    // contra uma nota (sessao.nfe), enfileira o comando pro worker DF-e, que é
    // quem tem o certificado e fala com a SEFAZ (evento 210200).
    if (req.manifestar !== false) {
      try {
        // a nota pode vir no corpo (escolhida na tela) ou ja estar na sessao
        let nfeId = String(sessao.getString('nfe') || '').trim()
        if (!nfeId) nfeId = String(req.nfe_id || '').trim()
        if (nfeId) {
          if (!sessao.getString('nfe')) {
            try {
              sessao.set('nfe', nfeId)
            } catch (_) {}
          }
          const nfe = $app.findRecordById('nfe_processed', nfeId)
          const accessKey = String(nfe.getString('access_key') || '').replace(/\D/g, '')
          if (
            accessKey.length === 44 &&
            String(nfe.getString('manifestacao_status') || '') !== 'enviada'
          ) {
            const ja = $app.findRecordsByFilter(
              'dfe_command_queue',
              'command = {:c} && status = {:s}',
              '-created',
              10,
              0,
              { c: 'manifestar_nota', s: 'pendente' },
            )
            let pendenteIgual = false
            for (let i = 0; i < ja.length; i++) {
              try {
                const p = ja[i].get('params') || {}
                if (String(p.access_key || '') === accessKey) pendenteIgual = true
              } catch (_) {}
            }
            if (!pendenteIgual) {
              const qCol = $app.findCollectionByNameOrId('dfe_command_queue')
              const cmd = new Record(qCol)
              cmd.set('command', 'manifestar_nota')
              cmd.set('params', { access_key: accessKey, nfe_id: nfeId })
              cmd.set('status', 'pendente')
              $app.save(cmd)
              nfe.set('manifestacao_status', 'pendente')
              $app.save(nfe)
              console.log(
                '[MANIFESTAR-ENFILEIRADO]',
                JSON.stringify({ nfe: nfe.getString('nfe_number'), cmd: cmd.id }),
              )
              manifestacaoInfo = 'enfileirada'
            }
          }
        }
      } catch (errManif) {
        console.log('[MANIFESTAR-ERR]', String(errManif).slice(0, 200))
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
        custosGravados: custosGravados,
      }),
    )

    return e.json(200, {
      ok: true,
      total_itens: relatorio.length,
      total_quantidade: totalQtd,
      erros: erros,
      relatorio: relatorio,
      manifestacao: manifestacaoInfo,
    })
  },
  $apis.requireAuth(),
)

// ---------------------------------------- NOTAS para escolher na conferencia
routerAdd(
  'GET',
  '/backend/v1/stock/entrada/notas',
  (e) => {
    try {
      const notas = $app.findRecordsByFilter(
        'nfe_processed',
        "nfe_number != ''",
        '-issue_date',
        60,
        0,
      )
      const lista = []
      for (let i = 0; i < notas.length; i++) {
        const n = notas[i]
        lista.push({
          id: n.id,
          nfe_number: n.getString('nfe_number'),
          series: n.getString('series'),
          supplier_name: n.getString('supplier_name'),
          supplier_cnpj: n.getString('supplier_cnpj'),
          issue_date: n.getString('issue_date'),
          items_count: Number(n.get('items_count') || 0),
          pending_items_count: Number(n.get('pending_items_count') || 0),
          total_amount: Number(n.get('total_amount') || 0),
          status: n.getString('status'),
        })
      }
      return e.json(200, { ok: true, notas: lista })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------ CONFERIR: bipado x o que a nota diz
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/conferir',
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

    // a nota pode vir no corpo (escolhida agora) ou ja estar na sessao
    let nfeId = String(req.nfe_id || sessao.getString('nfe') || '').trim()
    if (!nfeId) {
      return e.json(400, { ok: false, error: 'Escolha a nota para conferir.' })
    }
    let nfe = null
    try {
      nfe = $app.findRecordById('nfe_processed', nfeId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Nota nao encontrada' })
    }

    if (!sessao.getString('nfe')) {
      try {
        sessao.set('nfe', nfeId)
        $app.save(sessao)
      } catch (_) {}
    }

    // itens bipados da sessao, por produto
    const bipadosPorProduto = {}
    const bipadosLista = []
    try {
      const itens = $app.findRecordsByFilter(
        'stock_entry_items',
        'session = {:s}',
        '-created',
        500,
        0,
        { s: sessionId },
      )
      for (let i = 0; i < itens.length; i++) {
        const it = itens[i]
        const pid = it.getString('product')
        const q = Number(it.get('quantity') || 0)
        bipadosLista.push({ item: it, pid: pid, q: q, sku: it.getString('sku') })
        if (pid) {
          if (!bipadosPorProduto[pid]) bipadosPorProduto[pid] = 0
          bipadosPorProduto[pid] += q
        }
      }
    } catch (_) {}

    let rawItems = []
    try {
      // No JSVM do PocketBase um campo JSON vem como JsonRaw (bytes), nao como
      // array de objetos. Ler como string e fazer JSON.parse.
      let r = ''
      try {
        r = String(nfe.getString('raw_items') || '')
      } catch (_) {}
      if (!r) {
        try {
          r = JSON.stringify(nfe.get('raw_items'))
        } catch (_) {}
      }
      if (r && r.trim() && r !== 'null') {
        const p = JSON.parse(r)
        if (Array.isArray(p)) rawItems = p
      }
    } catch (eParse) {
      console.log('[ENTRADA-CONF-PARSE-ERR]', String(eParse).slice(0, 200))
      rawItems = []
    }
    // resolve o produto de um item da nota pelas MESMAS pistas do bipar
    function acharProduto(codigo) {
      const c = String(codigo == null ? '' : codigo)
        .trim()
        .toUpperCase()
      if (!c) return null
      const semZeros = c.replace(/^0+/, '')
      const achados = []
      const vistos = {}
      function tenta(filtro, params) {
        try {
          const a = $app.findRecordsByFilter('products', filtro, 'created', 5, 0, params)
          for (let k = 0; k < a.length; k++) {
            if (!vistos[a[k].id]) {
              vistos[a[k].id] = true
              achados.push(a[k])
            }
          }
        } catch (_) {}
      }
      tenta('sku = {:c} && is_active = true', { c: c })
      tenta('barcode = {:c} && is_active = true', { c: c })
      tenta('reduced_code = {:c} && is_active = true', { c: c })
      tenta('original_code = {:c} && is_active = true', { c: c })
      tenta('supplier_code = {:c} && is_active = true', { c: c })
      if (semZeros !== c) {
        tenta('barcode = {:c} && is_active = true', { c: semZeros })
        tenta('reduced_code = {:c} && is_active = true', { c: semZeros })
        tenta('supplier_code = {:c} && is_active = true', { c: semZeros })
      }
      if (achados.length === 1) return achados[0]
      if (achados.length > 1)
        return {
          ambiguo: true,
          ids: achados.map(function (p) {
            return p.id
          }),
        }
      return null
    }

    // aprendizado fornecedor -> SKU (nfe_product_mappings)
    const cnpj = nfe.getString('supplier_cnpj')
    function doAprendizado(codigo) {
      try {
        const m = $app.findRecordsByFilter(
          'nfe_product_mappings',
          'supplier_cnpj = {:cnpj} && supplier_code = {:code}',
          '-created',
          1,
          0,
          { cnpj: cnpj, code: String(codigo == null ? '' : codigo) },
        )
        if (m && m.length > 0) {
          const pid = m[0].getString('product')
          if (pid) return $app.findRecordById('products', pid)
        }
      } catch (_) {}
      return null
    }

    const linhas = []
    const produtoVisto = {}
    let faltando = 0
    let aMais = 0
    let semConciliar = 0

    for (let i = 0; i < rawItems.length; i++) {
      const ri = rawItems[i]
      const codigo = ri.cProd != null ? String(ri.cProd) : ''
      const desc = ri.xProd != null ? String(ri.xProd) : ''
      const qNota = Number(ri.qCom || 0)

      let prod = doAprendizado(codigo)
      let ambiguo = false
      if (!prod) {
        const r = acharProduto(codigo)
        if (r && r.ambiguo) ambiguo = true
        else if (r) prod = r
      }

      if (!prod || ambiguo) {
        semConciliar++
        linhas.push({
          situacao: ambiguo ? 'ambiguo' : 'sem_conciliar',
          codigo: codigo,
          descricao: desc,
          qtd_nota: qNota,
          qtd_bipada: 0,
          sku: '',
          produto_id: '',
        })
        continue
      }

      const pid = prod.id
      if (produtoVisto[pid]) {
        // dois itens da nota caem no mesmo produto: soma
        produtoVisto[pid].qtd_nota += qNota
        continue
      }
      const qBip = bipadosPorProduto[pid] || 0
      let situacao = 'ok'
      if (qBip === 0) {
        situacao = 'nao_veio'
        faltando += qNota
      } else if (qBip < qNota) {
        situacao = 'faltou'
        faltando += qNota - qBip
      } else if (qBip > qNota) {
        situacao = 'veio_a_mais'
        aMais += qBip - qNota
      }
      const linha = {
        situacao: situacao,
        codigo: codigo,
        descricao: desc,
        qtd_nota: qNota,
        qtd_bipada: qBip,
        sku: prod.getString('sku'),
        produto_id: pid,
        nome: prod.getString('name'),
      }
      produtoVisto[pid] = linha
      linhas.push(linha)
    }

    // bipado que nao esta na nota
    const foraDaNota = []
    for (let i = 0; i < bipadosLista.length; i++) {
      const b = bipadosLista[i]
      if (b.pid && !produtoVisto[b.pid]) {
        foraDaNota.push({
          sku: b.sku,
          produto_id: b.pid,
          qtd_bipada: b.q,
        })
      }
    }

    const resumo = {
      nota: nfe.getString('nfe_number'),
      fornecedor: nfe.getString('supplier_name'),
      itens_nota: rawItems.length,
      itens_bipados: bipadosLista.length,
      ok: linhas.filter(function (l) {
        return l.situacao === 'ok'
      }).length,
      faltando: faltando,
      a_mais: aMais,
      sem_conciliar: semConciliar,
      fora_da_nota: foraDaNota.length,
    }

    try {
      sessao.set(
        'conferencia',
        JSON.stringify({ resumo: resumo, linhas: linhas, fora: foraDaNota }),
      )
      $app.save(sessao)
    } catch (_) {}

    console.log(
      '[ENTRADA-CONFERENCIA]',
      JSON.stringify({
        sessao: sessionId,
        nota: resumo.nota,
        faltando: faltando,
        a_mais: aMais,
        sem_conciliar: semConciliar,
        fora_da_nota: foraDaNota.length,
      }),
    )

    return e.json(200, { ok: true, resumo: resumo, linhas: linhas, fora_da_nota: foraDaNota })
  },
  $apis.requireAuth(),
)

// -------------------------------------- ESTORNAR uma entrada ja finalizada
// PEDIDO (22/12/2026, voz): "eu adicionei uma unidade do 3255. Tenho que
// deletar ela agora. Como que eu faco?" — a entrada estava gravada e nao
// havia como desfazer. O estorno devolve a quantidade ao estoque, grava o
// movimento `estorno` no historico (fica tudo auditavel) e marca a sessao
// como cancelada. Nao apaga movimento nenhum.
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/estornar',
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
    if (String(sessao.getString('status') || '') !== 'finalizada') {
      return e.json(400, { ok: false, error: 'Só dá para estornar uma entrada finalizada.' })
    }
    const code = String(sessao.getString('code') || '')
    const marca = 'Entrada de estoque ' + code
    const marcaEstorno = 'Estorno da entrada ' + code

    // ja estornada?
    try {
      const ja = $app.findRecordsByFilter(
        'stock_movements',
        'type = "estorno" && notes = {:n}',
        '-created',
        1,
        0,
        { n: marcaEstorno },
      )
      if (ja && ja.length > 0) {
        return e.json(400, { ok: false, error: 'Esta entrada já foi estornada.' })
      }
    } catch (_) {}

    let movs = []
    try {
      movs = $app.findRecordsByFilter(
        'stock_movements',
        'type = "entrada" && notes = {:n}',
        '-created',
        200,
        0,
        { n: marca },
      )
    } catch (_) {
      movs = []
    }
    if (!movs || movs.length === 0) {
      return e.json(400, {
        ok: false,
        error: 'Nao achei os movimentos desta entrada para estornar.',
      })
    }

    const movCol = $app.findCollectionByNameOrId('stock_movements')
    const relatorio = []
    let totalQtd = 0
    for (let i = 0; i < movs.length; i++) {
      const mv = movs[i]
      const pid = String(mv.getString('product_id') || '')
      const q = Number(mv.get('quantity') || 0)
      if (!pid || !(q > 0)) continue
      let prod = null
      try {
        prod = $app.findRecordById('products', pid)
      } catch (_) {
        continue
      }
      try {
        const antes = Number(prod.get('stock_quantity') || 0)
        const depois = Math.max(0, antes - q)
        prod.set('stock_quantity', depois)
        $app.save(prod)

        const em = new Record(movCol)
        em.set('product_id', pid)
        em.set('type', 'estorno')
        em.set('quantity', q)
        em.set('sku', prod.getString('sku'))
        em.set('product_name', prod.getString('name'))
        em.set('origin', 'manual')
        em.set('reference', mv.getString('reference') || '')
        em.set('notes', marcaEstorno)
        em.set('balance_after', depois)
        $app.save(em)

        totalQtd += q
        relatorio.push({
          sku: prod.getString('sku'),
          nome: prod.getString('name'),
          quantidade: q,
          estoque_antes: antes,
          estoque_depois: depois,
        })
      } catch (errItem) {
        console.log('[ENTRADA-ESTORNO-ITEM-ERR]', String(errItem).slice(0, 200))
      }
    }

    try {
      sessao.set('status', 'cancelada')
      sessao.set(
        'notes',
        (
          String(sessao.getString('notes') || '') +
          ' | estornada em ' +
          new Date().toISOString()
        ).slice(0, 2000),
      )
      $app.save(sessao)
    } catch (_) {}

    console.log(
      '[ENTRADA-ESTORNO]',
      JSON.stringify({
        sessao: sessionId,
        code: code,
        itens: relatorio.length,
        totalQtd: totalQtd,
      }),
    )
    return e.json(200, {
      ok: true,
      itens: relatorio.length,
      total_quantidade: totalQtd,
      relatorio: relatorio,
    })
  },
  $apis.requireAuth(),
)

// ---------------------------------------- ULTIMAS ENTRADAS (para estornar)
routerAdd(
  'GET',
  '/backend/v1/stock/entrada/sessoes',
  (e) => {
    try {
      const ss = $app.findRecordsByFilter('stock_entry_sessions', "code != ''", '-created', 15, 0)
      const lista = []
      for (let i = 0; i < ss.length; i++) {
        const s = ss[i]
        lista.push({
          id: s.id,
          code: s.getString('code'),
          origin: s.getString('origin'),
          reference: s.getString('reference'),
          supplier: s.getString('supplier'),
          status: s.getString('status'),
          items_count: Number(s.get('items_count') || 0),
          total_quantity: Number(s.get('total_quantity') || 0),
          created: String(s.get('created') || ''),
          finished_at: s.getString('finished_at'),
        })
      }
      return e.json(200, { ok: true, sessoes: lista })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)
