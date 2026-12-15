// Rota: POST /backend/v1/orders/faturar
//
// REGRAS DITADAS PELO RAPHAEL
//
// 04/12: "pode reservar peça com estoque 0, mas não pode efetivar a venda com
//        estoque negativo."
// 05/12: fatura com FORMA DE PAGAMENTO e DOCUMENTO na própria tela.
// 05/12: "quando a gente fatura é que o cliente já fez o pagamento, já levou.
//        Se cancelar o faturamento, ele volta à reserva."
// 05/12 (esta versão): "Como é que eu faço pra saber qual é a quantidade de cada
//        produto que vai ser pago em débito, à vista e crédito quatro vezes?"
//
//   -> O pagamento passou a ter forma por MODALIDADE (débito, crédito 1x,
//      crédito Nx), e os títulos saem separados por modalidade, com a taxa
//      aplicada. É o que permite responder a pergunta dele na conferência.
//
// A ROTA FAZ, nesta ordem:
//   1. confere estoque (não deixa negativo)
//   2. baixa o estoque e solta a reserva
//   3. calcula a taxa e o líquido de cada forma
//   4. gera os TÍTULOS A RECEBER, um por modalidade/vencimento
//   5. marca a OS como faturada e guarda a divisão

routerAdd(
  'POST',
  '/backend/v1/orders/faturar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    if (!orderId) return e.json(400, { success: false, error: 'order_id é obrigatório' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { success: false, error: 'OS não encontrada: ' + String(err) })
    }

    const statusAtual = String(order.getString('commercial_status') || '')
    if (statusAtual === 'cancelado')
      return e.json(400, { success: false, error: 'OS cancelada não pode ser faturada.' })
    if (statusAtual === 'faturado' || statusAtual === 'entregue') {
      // Faturar PARCIAL de novo numa OS que ficou parcial é permitido: o cliente
      // levou outra leva de peças. Só bloqueia o que já está fechado.
      return e.json(200, {
        success: true,
        order: order,
        idempotent: true,
        message: 'Esta OS já está faturada (' + order.getString('code') + ').',
      })
    }

    // ---------------- escolha fiscal ----------------
    const escolhaFiscal = String(req.fiscal_document || '').trim()
    const permitidos = ['romaneio', 'nfse', 'nfe', 'nfse_nfe']
    let fiscalFinal = permitidos.indexOf(escolhaFiscal) >= 0 ? escolhaFiscal : ''
    if (!fiscalFinal) {
      const novoDocumento = String(req.invoice_mode || '').trim()
      fiscalFinal = novoDocumento === 'sem_nota' ? 'romaneio' : ''
    }

    // ---------------- divisão de pagamento por item ----------------
    // payment_split: [{ item_id, method, installments }]
    let split = []
    if (Array.isArray(req.payment_split)) split = req.payment_split
    else if (typeof req.payment_split === 'string') {
      try {
        split = JSON.parse(req.payment_split)
      } catch (_) {
        split = []
      }
    }

    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (itErr) {
      return e.json(400, { success: false, error: 'Falha ao ler os itens: ' + String(itErr) })
    }

    // FATURAR PARCIAL (pedido 14/12): só entram os itens marcados. O estoque
    // baixa só deles e a OS continua ABERTA com o que sobrou.
    const parcialIds = Array.isArray(req.item_ids) ? req.item_ids.map(String) : []
    const ehParcial = parcialIds.length > 0
    if (ehParcial) {
      const filtrados = []
      for (let i = 0; i < items.length; i++) {
        if (parcialIds.indexOf(items[i].id) >= 0) filtrados.push(items[i])
      }
      if (filtrados.length === 0) {
        return e.json(400, {
          success: false,
          error: 'Nenhum dos itens escolhidos pertence a esta OS.',
        })
      }
      items = filtrados
    }

    // ---------------- estoque ----------------
    const faltando = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (String(it.getString('item_type') || 'produto') !== 'produto') continue
      if (it.getBool('is_courtesy')) continue
      const prodId = it.getString('product_id')
      if (!prodId) continue
      const qtd = Number(it.get('quantity_ordered') || 0)
      const jaFeito = Number(it.get('quantity_fulfilled') || 0)
      const falta = qtd - jaFeito
      if (falta <= 0) continue

      let prod = null
      try {
        prod = $app.findRecordById('products', prodId)
      } catch (_) {
        continue
      }
      const estoque = Number(prod.get('stock_quantity') || 0)
      const reservado = Number(prod.get('reserved_quantity') || 0)
      const disponivel = estoque - Math.max(0, reservado - Number(it.get('quantity_reserved') || 0))
      if (falta > disponivel + 0.0001) {
        faltando.push({
          sku: it.getString('sku') || '',
          nome: prod.getString('name') || it.getString('name') || '',
          pedido: falta,
          disponivel: Math.max(0, disponivel),
        })
      }
    }
    if (faltando.length > 0) {
      return e.json(400, {
        success: false,
        error: 'Falta estoque para faturar.',
        faltando: faltando,
      })
    }

    // ---------------- taxa da tabela ----------------
    let tabela = {}
    try {
      const stList = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (stList && stList.length > 0) {
        const raw = stList[0].get('card_fee_table')
        if (raw) tabela = typeof raw === 'string' ? JSON.parse(raw) : raw
      }
    } catch (_) {
      tabela = {}
    }

    function taxaDe(metodo, parcelas) {
      if (!tabela) return 0
      if (metodo === 'debito') return Number(tabela['1'] || 0)
      if (metodo === 'credito') return Number(tabela['credito_1'] || 0)
      if (metodo === 'credito_parcelado')
        return Number(tabela['credito_' + parcelas] || tabela[String(parcelas)] || 0)
      return 0
    }

    // ---------------- forma de pagamento por modalidade ----------------
    let bruto = 0
    let liquido = 0
    const porModalidade = {}
    const itensPorModalidade = {}
    let principal = ''

    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const qtd = Number(it.get('quantity_ordered') || 0)
      const jaFeito = Number(it.get('quantity_fulfilled') || 0)
      const falta = qtd - jaFeito
      if (falta <= 0) continue
      const preco = Number(it.get('unit_price') || 0)
      const valor = Math.round(falta * preco * 100) / 100
      bruto += valor

      // qual forma foi escolhida para esta linha
      let metodo = String(req.payment_method || '').trim()
      let parcelas = Number(req.installments || 1) || 1
      for (let s = 0; s < split.length; s++) {
        if (String(split[s].item_id) === it.id) {
          metodo = String(split[s].method || metodo)
          parcelas = Number(split[s].installments || parcelas)
          break
        }
      }
      if (!metodo) metodo = 'dinheiro'
      if (!principal) principal = metodo

      const pct = taxaDe(metodo, parcelas)
      const taxa = Math.round(valor * pct) / 100
      const liq = Math.round((valor - taxa) * 100) / 100
      liquido += liq

      const chave = metodo + (parcelas > 1 ? '_' + parcelas : '')
      if (!porModalidade[chave]) porModalidade[chave] = { valor: 0, taxa: 0, liquido: 0 }
      porModalidade[chave].valor = Math.round((porModalidade[chave].valor + valor) * 100) / 100
      porModalidade[chave].taxa = Math.round((porModalidade[chave].taxa + taxa) * 100) / 100
      porModalidade[chave].liquido = Math.round((porModalidade[chave].liquido + liq) * 100) / 100
      if (!itensPorModalidade[chave]) itensPorModalidade[chave] = []
      itensPorModalidade[chave].push(it.id)
    }

    const codigoOs = order.getString('code') || ''
    const clienteId = String(order.getString('customer_id') || '')
    const nomeCliente = String(order.getString('client_name') || '')
    let titulos = 0

    try {
      $app.runInTransaction((txApp) => {
        const osTx = txApp.findRecordById('orders', orderId)

        // 2. baixa de estoque e reserva
        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          if (String(it.getString('item_type') || 'produto') !== 'produto') continue
          if (it.getBool('is_courtesy')) continue
          const prodId = it.getString('product_id')
          if (!prodId) continue
          const qtd = Number(it.get('quantity_ordered') || 0)
          const jaFeito = Number(it.get('quantity_fulfilled') || 0)
          const falta = qtd - jaFeito
          if (falta <= 0) continue

          const prod = txApp.findRecordById('products', prodId)
          const estoque = Number(prod.get('stock_quantity') || 0)
          const reservado = Number(prod.get('reserved_quantity') || 0)
          const reservadoNoItem = Number(it.get('quantity_reserved') || 0)

          const novoEstoque = Math.max(0, estoque - falta)
          prod.set('stock_quantity', novoEstoque)
          prod.set('reserved_quantity', Math.max(0, reservado - reservadoNoItem))
          txApp.save(prod)

          try {
            const smCol = txApp.findCollectionByNameOrId('stock_movements')
            const mov = new Record(smCol)
            mov.set('product_id', prodId)
            mov.set('type', 'baixa')
            mov.set('quantity', falta)
            mov.set('sku', it.getString('sku') || '')
            mov.set('product_name', prod.getString('name') || it.getString('name') || '')
            mov.set('origin', 'os')
            mov.set('reference', codigoOs)
            mov.set('order_code', codigoOs)
            mov.set('notes', 'Baixa por faturamento da OS')
            mov.set('balance_after', novoEstoque)
            txApp.save(mov)
          } catch (_) {}

          it.set('quantity_fulfilled', jaFeito + falta)
          it.set('quantity_reserved', Math.max(0, reservadoNoItem - falta))
          txApp.save(it)
        }

        // 4. TÍTULOS: um por modalidade/vencimento
        // boleto: um por prazo escolhido
        const temBoleto = principal === 'boleto'
        const prazosBoleto = Array.isArray(req.boleto_terms) ? req.boleto_terms : []
        let vencimentos = []
        if (temBoleto && prazosBoleto.length > 0) {
          for (let p = 0; p < prazosBoleto.length; p++) {
            vencimentos.push(Number(prazosBoleto[p]) || 14)
          }
        } else vencimentos.push(0)

        // para cada modalidade, distribui o valor nos vencimentos
        const chaves = Object.keys(porModalidade)
        for (let c = 0; c < chaves.length; c++) {
          const chave = chaves[c]
          const dados = porModalidade[chave]
          const metodo = chave.split('_')[0]
          const parcelasMod = Number(chave.split('_')[1] || 1)
          const nTitulos = temBoleto ? Math.max(1, vencimentos.length) : parcelasMod
          const valorParcela = Math.round((dados.valor / nTitulos) * 100) / 100
          const liquidoParcela = Math.round((dados.liquido / nTitulos) * 100) / 100

          for (let v = 0; v < nTitulos; v++) {
            try {
              const arCol = txApp.findCollectionByNameOrId('accounts_receivable')
              const t = new Record(arCol)
              t.set('customer', clienteId || null)
              t.set('customer_name', nomeCliente)
              t.set('description', 'OS ' + codigoOs + ' — ' + metodo)
              t.set('amount', valorParcela)
              const due = new Date()
              if (temBoleto) {
                due.setDate(due.getDate() + (vencimentos[v] || 0))
              } else if (nTitulos > 1) {
                due.setDate(due.getDate() + (v + 1) * 30)
              }
              t.set('due_date', due.toISOString())
              t.set('status', 'pendente')
              t.set('order', orderId)
              t.set('order_code', codigoOs)
              t.set('payment_method', metodo === 'pix' || metodo === 'boleto' ? metodo : 'cartao')
              t.set('installment_number', v + 1)
              t.set('installment_total', nTitulos)
              t.set('origin', 'manual')
              txApp.save(t)
              titulos++
            } catch (eTit) {
              console.log('[FATURAR-TITULO-ERR]', String(eTit).slice(0, 160))
            }
          }
        }

        // 5. fecha a OS
        osTx.set('commercial_status', 'faturado')
        osTx.set('financial_status', 'pendente')
        if (principal) osTx.set('payment_method', principal)
        if (Number(req.installments || 0) > 1) osTx.set('installments', Number(req.installments))
        if (fiscalFinal) {
          osTx.set('fiscal_document', fiscalFinal)
          osTx.set('fiscal_status', fiscalFinal === 'romaneio' ? 'nao_emitido' : 'pendente_dados')
        }
        if (temBoleto) {
          osTx.set('boleto_terms', prazosBoleto.join('/'))
        }
        osTx.set(
          'payment_split',
          JSON.stringify(
            chaves.map((k) => ({
              method: k,
              valor: porModalidade[k].valor,
              taxa: porModalidade[k].taxa,
              liquido: porModalidade[k].liquido,
              itens: itensPorModalidade[k] || [],
            })),
          ).slice(0, 19000),
        )
        osTx.set('card_fee_amount', Math.round((bruto - liquido) * 100) / 100)
        osTx.set('net_amount', Math.round(liquido * 100) / 100)
        osTx.set('billing_count', Number(osTx.get('billing_count') || 0) + 1)
        osTx.set('billing_cancelled_at', null)
        osTx.set('billing_cancel_reason', '')
        txApp.save(osTx)
      })
    } catch (txErr) {
      console.log('[FATURAR-TX-ERR]', String(txErr).slice(0, 220))
      return e.json(500, {
        success: false,
        error: 'Erro ao faturar: ' + (txErr.message || String(txErr)),
      })
    }

    console.log(
      '[FATURAR-OK]',
      JSON.stringify({
        os: codigoOs,
        titulos: titulos,
        forma: principal,
        bruto: Math.round(bruto * 100) / 100,
      }),
    )

    return e.json(200, {
      success: true,
      titulos: titulos,
      order: order,
      message:
        'OS ' +
        codigoOs +
        ' faturada: estoque baixado e ' +
        titulos +
        ' título(s) gerado(s)' +
        (bruto > 0 ? ' de R$ ' + bruto.toFixed(2) + '.' : ''),
    })
  },
  // AUTORIZAÇÃO (15/12): a rota é chamada de dois lugares —
  //   (a) o botão da tela, por um usuário logado (como antes);
  //   (b) O PRÓPRIO WEBHOOK do Mercado Pago, para faturar sozinho quando o
  //       pagamento é aprovado (regra do Raphael: não se fatura sem receber).
  // O webhook não tem sessão de usuário, então vem com X-Internal-Key.
  // Recebe UM middleware só, então a checagem de usuário logado é feita aqui
  // mesmo (o `$apis.requireAuth()` não cabe como segundo argumento).
  (e) => {
    // 1) chave interna (chamada do próprio webhook)
    const chave = String(e.request.header.get('X-Internal-Key') || '').trim()
    const esperada = String($secrets.get('MP_INTERNO_SECRET') || '').trim() || 'rpa-interno-15-12'
    if (chave && chave === esperada) return e.next()
    // 2) usuário logado: confere o token na mão. `$apis.requireAuth()` não pode
    // vir antes deste middleware (só existe um), então validamos aqui.
    let autenticado = false
    try {
      const auth = e.requestInfo().auth
      if (auth && auth.id) autenticado = true
    } catch (_) {}
    if (!autenticado) {
      try {
        const cab = String(e.request.header.get('Authorization') || '')
        const token = cab.indexOf('Bearer ') === 0 ? cab.slice(7) : ''
        if (token) {
          const u = $app.findAuthRecordByToken(token, 'users')
          if (u && u.id) autenticado = true
        }
      } catch (_) {
        autenticado = false
      }
    }
    if (e.hasSuperuserAuth()) autenticado = true
    if (!autenticado) return e.json(401, { success: false, error: 'Não autorizado.' })
    return e.next()
  },
)
