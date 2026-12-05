// Rota: POST /backend/v1/orders/faturar
//
// REGRAS DITADAS PELO RAPHAEL
//
// 04/12: "pode reservar peça com estoque 0, mas não pode efetivar a venda com
//        estoque negativo; para efetivar a venda tem que ter quantidade disponível."
// 05/12: faturar escolhendo FORMA DE PAGAMENTO e documento na própria tela.
// 05/12: "quando a gente fatura é que o cliente já fez o pagamento, já levou.
//        Se a gente cancelar o faturamento, ele volta à reserva."
// 05/12: cartão tem custo de maquininha — tem que calcular quanto cai na conta.
// 05/12: boleto não é para todo cliente — só para os marcados.
// 03/12 (desenho): três escolhas — ROMANEIO (nada) | NFS-e (serviço) | NF-e
//        (produto). Estoque e financeiro são IGUAIS nas três; só muda o
//        documento. O romaneio é "faturamento sem documento fiscal", não uma
//        quarta nota.
//
// FATURAR faz, numa transação só:
//   1. confere estoque disponível (aborta dizendo qual peça falta)
//   2. baixa o estoque e grava o movimento
//   3. calcula o líquido do cartão (taxa da maquininha)
//   4. gera o TÍTULO A RECEBER (uma linha por parcela, com categoria de receita)
//   5. marca a OS como faturada e guarda a escolha fiscal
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
    if (!orderId) {
      return e.json(400, { success: false, error: 'order_id é obrigatório' })
    }

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { success: false, error: 'OS não encontrada: ' + String(err) })
    }

    const statusAtual = String(order.getString('commercial_status') || '')
    if (statusAtual === 'cancelado') {
      return e.json(400, { success: false, error: 'OS cancelada não pode ser faturada.' })
    }
    if (statusAtual === 'faturado' || statusAtual === 'entregue') {
      return e.json(200, {
        success: true,
        order: order,
        idempotent: true,
        message: 'Esta OS já está faturada (' + order.getString('code') + ').',
      })
    }

    const novoPagamento = String(req.payment_method || '').trim()
    const pagamentoFinal = novoPagamento || String(order.getString('payment_method') || '').trim()
    const novoDocumento = String(req.invoice_mode || '').trim()
    // Escolha fiscal da 03/12: romaneio | nfse | nfe
    const escolhaFiscal = String(req.fiscal_document || '').trim()
    const fiscalFinal =
      escolhaFiscal === 'nfse' || escolhaFiscal === 'nfe' || escolhaFiscal === 'romaneio'
        ? escolhaFiscal
        : novoDocumento === 'sem_nota'
          ? 'romaneio'
          : ''

    // Sem forma de pagamento, não fatura. Ele pediu que avisasse em vez de fechar.
    if (!pagamentoFinal) {
      return e.json(400, {
        success: false,
        error: 'Escolha a forma de pagamento antes de faturar.',
        precisa_pagamento: true,
      })
    }

    // Boleto só para cliente liberado.
    let customerRec = null
    const customerId = order.getString('customer_id')
    if (customerId) {
      try {
        customerRec = $app.findRecordById('customers', customerId)
      } catch (_) {
        customerRec = null
      }
    }
    if (pagamentoFinal === 'boleto') {
      const liberado = customerRec ? Boolean(customerRec.getBool('allows_boleto')) : false
      if (!liberado) {
        return e.json(400, {
          success: false,
          error:
            'Este cliente não está liberado para boleto. Fature de outra forma ou libere o boleto no cadastro do cliente.',
          precisa_liberar_boleto: true,
        })
      }
    }

    const parcelas = Math.max(
      1,
      Number(req.installments || 0) || Number(order.get('installments') || 0) || 1,
    )
    const total = Number(order.get('total') || 0)

    // ---- taxa da maquininha (o que cai na conta) ----
    let taxaPercentual = 0
    if (
      pagamentoFinal === 'debito' ||
      pagamentoFinal === 'credito' ||
      pagamentoFinal === 'credito_parcelado'
    ) {
      taxaPercentual = Number(req.card_fee_percent || 0)
      if (!taxaPercentual) {
        try {
          const stList = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
          const tabela =
            stList && stList.length > 0 ? String(stList[0].getString('card_fee_table') || '') : ''
          if (tabela) {
            const mapa = JSON.parse(tabela)
            const chave = String(pagamentoFinal === 'debito' ? 1 : parcelas)
            if (mapa[chave] !== undefined && mapa[chave] !== null) {
              taxaPercentual = Number(mapa[chave])
            }
          }
        } catch (_) {
          taxaPercentual = 0
        }
      }
    }
    const taxaValor = taxaPercentual > 0 ? Math.round(total * taxaPercentual) / 100 : 0
    const liquido = Math.round((total - taxaValor) * 100) / 100

    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (itErr) {
      return e.json(400, { success: false, error: 'Falha ao ler os itens: ' + String(itErr) })
    }

    // Categoria de receita: peça e serviço têm categorias diferentes, e é isso
    // que faz o relatório financeiro separar os dois.
    const temProduto = items.some(
      (it) => String(it.getString('item_type') || 'produto') === 'produto',
    )
    const temServico = items.some((it) => String(it.getString('item_type')) === 'servico')
    let categoriaId = ''
    try {
      const nomeCat = temProduto && !temServico ? 'Venda de Peças' : 'Prestação de Serviços'
      const cats = $app.findRecordsByFilter(
        'financial_categories',
        'name = {:n} && type = "receita"',
        'created',
        1,
        0,
        { n: nomeCat },
      )
      if (cats && cats.length > 0) categoriaId = cats[0].id
    } catch (_) {
      categoriaId = ''
    }

    // ---------------- 1. CONFERÊNCIA DE ESTOQUE ----------------
    const faltando = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      if (String(it.getString('item_type') || 'produto') !== 'produto') continue
      if (it.getBool('is_courtesy')) continue

      const prodId = it.getString('product_id')
      if (!prodId) continue
      const qtd = Number(it.get('quantity_ordered') || 0)
      if (qtd <= 0) continue

      let prod = null
      try {
        prod = $app.findRecordById('products', prodId)
      } catch (_) {
        faltando.push({
          sku: it.getString('sku') || '',
          nome: it.getString('name') || '',
          pedido: qtd,
          disponivel: 0,
        })
        continue
      }

      const estoque = Number(prod.get('stock_quantity') || 0)
      const reservado = Number(prod.get('reserved_quantity') || 0)
      const reservadoNoItem = Number(it.get('quantity_reserved') || 0)
      const reservadoPorOutros = Math.max(0, reservado - reservadoNoItem)
      const disponivel = Math.max(0, estoque - reservadoPorOutros)

      if (disponivel < qtd) {
        faltando.push({
          sku: it.getString('sku') || '',
          nome: prod.getString('name') || it.getString('name') || '',
          pedido: qtd,
          disponivel: disponivel,
        })
      }
    }

    if (faltando.length > 0) {
      const partes = []
      for (let k = 0; k < faltando.length; k++) {
        const f = faltando[k]
        partes.push(
          (f.sku ? f.sku + ' — ' : '') +
            f.nome +
            ': precisa ' +
            f.pedido +
            ', disponível ' +
            f.disponivel,
        )
      }
      console.log(
        '[ORDERS-FATURAR-SEM-ESTOQUE]',
        JSON.stringify({ os: order.getString('code'), faltando: partes }),
      )
      return e.json(400, {
        success: false,
        error: 'Não é possível faturar: falta estoque disponível.',
        detalhes: partes,
        faltando: faltando,
      })
    }

    // ---------------- 2..5 numa transação ----------------
    const codigoOs = order.getString('code') || ''
    let titulos = 0
    try {
      $app.runInTransaction((txApp) => {
        const osTx = txApp.findRecordById('orders', orderId)

        // 2. baixa de estoque
        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          if (String(it.getString('item_type') || 'produto') !== 'produto') continue
          if (it.getBool('is_courtesy')) continue

          const prodId = it.getString('product_id')
          if (!prodId) continue
          const qtd = Number(it.get('quantity_ordered') || 0)
          if (qtd <= 0) continue

          const prod = txApp.findRecordById('products', prodId)
          const estoque = Number(prod.get('stock_quantity') || 0)
          const reservado = Number(prod.get('reserved_quantity') || 0)
          const reservadoNoItem = Number(it.get('quantity_reserved') || 0)

          const novoEstoque = Math.max(0, estoque - qtd)
          prod.set('stock_quantity', novoEstoque)
          prod.set('reserved_quantity', Math.max(0, reservado - reservadoNoItem))
          txApp.save(prod)

          try {
            const smCol = txApp.findCollectionByNameOrId('stock_movements')
            const mov = new Record(smCol)
            mov.set('product_id', prodId)
            mov.set('type', 'baixa')
            mov.set('quantity', qtd)
            mov.set('sku', it.getString('sku') || '')
            mov.set('product_name', prod.getString('name') || it.getString('name') || '')
            mov.set('origin', 'os')
            mov.set('reference', codigoOs)
            mov.set('order_code', codigoOs)
            mov.set('balance_after', novoEstoque)
            txApp.save(mov)
          } catch (eMov) {
            console.log('[ORDERS-FATURAR-MOV-ERR]', String(eMov).slice(0, 140))
          }

          it.set('quantity_reserved', 0)
          it.set('quantity_fulfilled', qtd)
          txApp.save(it)
        }

        // 4. TÍTULO A RECEBER (uma linha por parcela)
        try {
          const arCol = txApp.findCollectionByNameOrId('accounts_receivable')
          const baseMs = Date.now()
          const valorParcela = Math.round((total / parcelas) * 100) / 100
          let acumulado = 0
          for (let p = 1; p <= parcelas; p++) {
            const rec = new Record(arCol)
            const valorFinal =
              p === parcelas ? Math.round((total - acumulado) * 100) / 100 : valorParcela
            acumulado += valorFinal

            rec.set(
              'description',
              'OS ' + codigoOs + (parcelas > 1 ? ' - parcela ' + p + '/' + parcelas : ''),
            )
            rec.set('customer', customerId || '')
            rec.set('customer_name', osTx.getString('client_name') || '')
            rec.set('order', orderId)
            rec.set('order_code', codigoOs)
            if (categoriaId) rec.set('category', categoriaId)
            rec.set('amount', valorFinal)
            const venc = new Date(baseMs + (p - 1) * 30 * 24 * 60 * 60 * 1000)
            rec.set('due_date', venc.toISOString())
            rec.set('status', 'pendente')
            rec.set('origin', 'manual')
            rec.set('installment_number', p)
            rec.set('installment_total', parcelas)

            const metodo =
              pagamentoFinal === 'pix'
                ? 'PIX'
                : pagamentoFinal === 'boleto'
                  ? 'boleto'
                  : pagamentoFinal === 'transferencia'
                    ? 'transferencia'
                    : pagamentoFinal === 'dinheiro'
                      ? 'dinheiro'
                      : pagamentoFinal === 'debito' ||
                          pagamentoFinal === 'credito' ||
                          pagamentoFinal === 'credito_parcelado'
                        ? 'cartao'
                        : 'outros'
            rec.set('payment_method', metodo)

            const obs = []
            if (fiscalFinal === 'romaneio') obs.push('Romaneio (sem nota)')
            if (fiscalFinal === 'nfse') obs.push('NFS-e')
            if (fiscalFinal === 'nfe') obs.push('NF-e')
            if (taxaValor > 0) {
              obs.push(
                'Taxa da maquininha ' +
                  taxaPercentual +
                  '% = R$ ' +
                  taxaValor.toFixed(2) +
                  ' (líquido R$ ' +
                  liquido.toFixed(2) +
                  ')',
              )
            }
            if (obs.length > 0) rec.set('notes', obs.join(' | '))

            txApp.save(rec)
            titulos++
          }
        } catch (eAr) {
          console.log('[ORDERS-FATURAR-TITULO-ERR]', String(eAr).slice(0, 200))
        }

        // 5. OS faturada
        osTx.set('commercial_status', 'faturado')
        osTx.set('payment_method', pagamentoFinal)
        if (parcelas > 1) osTx.set('installments', parcelas)
        if (novoDocumento === 'nota' || novoDocumento === 'sem_nota') {
          osTx.set('invoice_mode', novoDocumento)
        }
        if (fiscalFinal) {
          osTx.set('fiscal_document', fiscalFinal)
          // A nota em si ainda não é emitida pelo CRM: fica declarado e pendente,
          // nunca "autorizado" sem número e chave de verdade.
          osTx.set('fiscal_status', fiscalFinal === 'romaneio' ? 'nao_emitido' : 'pendente_dados')
        }
        if (taxaPercentual > 0) {
          osTx.set('card_fee_percent', taxaPercentual)
          osTx.set('card_fee_amount', taxaValor)
        }
        osTx.set('net_amount', liquido)
        osTx.set('billing_count', Number(osTx.get('billing_count') || 0) + 1)
        osTx.set('billing_cancelled_at', null)
        osTx.set('billing_cancel_reason', '')
        txApp.save(osTx)
        order = osTx
      })
    } catch (txErr) {
      console.log('[ORDERS-FATURAR-TX-ERR]', String(txErr))
      return e.json(500, {
        success: false,
        error: 'Erro ao faturar a OS: ' + (txErr.message || String(txErr)),
      })
    }

    console.log(
      '[ORDERS-FATURAR-OK]',
      JSON.stringify({
        os: codigoOs,
        itens: items.length,
        titulos: titulos,
        pagamento: pagamentoFinal,
        fiscal: fiscalFinal,
        taxa: taxaPercentual,
        liquido: liquido,
      }),
    )
    return e.json(200, {
      success: true,
      order: order,
      titulos: titulos,
      fiscal_document: fiscalFinal,
      taxa_percent: taxaPercentual,
      taxa_valor: taxaValor,
      liquido: liquido,
      message:
        'OS ' +
        codigoOs +
        ' faturada. Estoque baixado e ' +
        titulos +
        ' título(s) a receber gerado(s).' +
        (taxaValor > 0 ? ' Líquido na conta: R$ ' + liquido.toFixed(2) + '.' : ''),
    })
  },
  $apis.requireAuth(),
)
