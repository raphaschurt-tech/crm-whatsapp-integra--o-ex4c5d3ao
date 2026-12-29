// Converter orçamento aprovado em ORDEM DE SERVIÇO
// Rota: POST /backend/v1/orders/convert
//
// REESCRITO EM 04/12 (versão 0.0.556). O que mudou, e por quê:
//
// 1. SERVIÇO PASSA A ENTRAR. Antes o hook criava order_items só a partir de
//    `quote_items.product`, exigindo produto em toda linha. Orçamento com
//    serviço (mão de obra) era recusado ou perdia a linha. Agora o item leva
//    `item_type`, `service`, `service_description` e `replaced_part` (o
//    descritivo dos produtos substituídos, pedido dele em 04/12).
//
// 2. A OS HERDA DO ORÇAMENTO: nota/sem-nota e forma de pagamento. Ele decidiu
//    (03/12 e 04/12) que essas duas coisas são marcadas no orçamento e podem
//    ser ALTERADAS depois, na hora da retirada.
//
// 3. `customer_id` é gravado como ligação (o `client_name` continua sendo o
//    retrato do momento, para a OS impressa não mudar se o cadastro mudar).
//
// 4. `print_token`: código curto para o link público da folha de produção.
//
// 5. RESERVA DE ESTOQUE só para linha de PRODUTO (serviço não reserva nada).
//
// O que NÃO mudou: idempotência por quote_id, numeração PED-XXXX, transação
// atômica, e o rastro de reserva em products.reserved_quantity.
routerAdd(
  'POST',
  '/backend/v1/orders/convert',
  (e) => {
    let reqData = {}
    try {
      reqData = e.requestInfo().body || {}
    } catch (_) {
      reqData = {}
    }

    const quoteId = String(reqData.quote_id || '').trim()
    const promisedDeliveryDate = String(reqData.promised_delivery_date || '').trim()
    let responsibleUserId = String(reqData.responsible || '').trim()

    if (!quoteId) {
      return e.json(400, { success: false, error: 'quote_id é obrigatório' })
    }

    const authRecord = e.get('authRecord')
    if (!responsibleUserId && authRecord) {
      responsibleUserId = authRecord.id
    }

    // 1. orçamento
    let quote = null
    try {
      quote = $app.findRecordById('quotes', quoteId)
    } catch (err) {
      return e.json(404, { success: false, error: 'Orçamento não encontrado: ' + String(err) })
    }

    const quoteStatus = String(quote.getString('status') || '')
      .toLowerCase()
      .trim()
    if (quoteStatus !== 'aprovado' && quoteStatus !== 'pago') {
      return e.json(400, {
        success: false,
        error: "Apenas orçamentos com status 'aprovado' ou 'pago' podem abrir OS.",
        current_status: quoteStatus,
      })
    }

    // idempotência: já existe OS viva para este orçamento?
    try {
      const existingActiveOrders = $app.findRecordsByFilter(
        'orders',
        "quote_id = {:qid} && commercial_status != 'cancelado'",
        '-created',
        1,
        0,
        { qid: quoteId },
      )
      if (existingActiveOrders && existingActiveOrders.length > 0) {
        const existingOrder = existingActiveOrders[0]
        return e.json(200, {
          success: true,
          order: existingOrder,
          idempotent: true,
          message: 'OS já existente para este orçamento (' + existingOrder.getString('code') + ').',
        })
      }
    } catch (findErr) {
      console.log('[ORDERS-CONVERT-FIND-EXISTING-ERR]', String(findErr))
    }

    // 2. cliente (ligação + retrato do nome)
    let clientName = 'Cliente'
    const customerId = quote.getString('customer')
    if (customerId) {
      try {
        const custRec = $app.findRecordById('customers', customerId)
        clientName = custRec.getString('name') || custRec.getString('company') || 'Cliente'
      } catch (_) {}
    }

    // 3. itens do orçamento
    let quoteItems = []
    try {
      quoteItems = $app.findRecordsByFilter('quote_items', 'quote = {:qid}', 'created', 200, 0, {
        qid: quoteId,
      })
    } catch (qiErr) {
      return e.json(400, {
        success: false,
        error: 'Falha ao buscar itens do orçamento: ' + String(qiErr),
      })
    }

    if (!quoteItems || quoteItems.length === 0) {
      return e.json(400, {
        success: false,
        error: 'O orçamento não possui itens para abrir OS.',
      })
    }

    const orderFinancialStatus = quoteStatus === 'pago' ? 'pago' : 'pendente'
    const orderTotal = Number(quote.get('total') || 0)

    // herdado do orçamento (pode ser trocado depois na retirada)
    const herdadoNota = String(quote.getString('invoice_mode') || '')
    const herdadoPagamento = String(quote.getString('payment_method') || '')
    const herdadoParcelas = Number(quote.get('installments') || 0)

    // token de impressão: curto e sem colisão (timestamp em base36 + sufixo)
    const printToken = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

    let createdOrder = null

    try {
      $app.runInTransaction((txApp) => {
        const checkInside = txApp.findRecordsByFilter(
          'orders',
          "quote_id = {:qid} && commercial_status != 'cancelado'",
          '-created',
          1,
          0,
          { qid: quoteId },
        )
        if (checkInside && checkInside.length > 0) {
          createdOrder = checkInside[0]
          return
        }

        // numeração PED-XXXX
        let nextNumber = 1
        try {
          const lastOrderList = txApp.findRecordsByFilter('orders', "code != ''", '-created', 1, 0)
          if (lastOrderList && lastOrderList.length > 0) {
            const lastCode = lastOrderList[0].getString('code')
            const match = lastCode.match(/PED-(\d+)/i)
            if (match && match[1]) {
              nextNumber = parseInt(match[1], 10) + 1
            }
          }
        } catch (_) {}

        const paddedNum = ('0000' + nextNumber).slice(-4)
        const orderCode = 'PED-' + paddedNum

        const ordersCol = txApp.findCollectionByNameOrId('orders')
        const orderRec = new Record(ordersCol)
        orderRec.set('code', orderCode)
        orderRec.set('quote_id', quoteId)
        orderRec.set('client_name', clientName)
        orderRec.set('total', orderTotal)
        orderRec.set('financial_status', orderFinancialStatus)
        orderRec.set('commercial_status', 'aberto')
        orderRec.set('print_token', printToken)
        if (customerId) orderRec.set('customer_id', customerId)
        if (promisedDeliveryDate) {
          orderRec.set('promised_delivery_date', promisedDeliveryDate)
        }
        if (responsibleUserId) {
          orderRec.set('responsible', responsibleUserId)
        }
        if (herdadoNota === 'nota' || herdadoNota === 'sem_nota') {
          orderRec.set('invoice_mode', herdadoNota)
        }
        if (herdadoPagamento) {
          orderRec.set('payment_method', herdadoPagamento)
        }
        if (herdadoParcelas > 0) {
          orderRec.set('installments', herdadoParcelas)
        }
        // observação: o que ele escreveu no orçamento vem junto, e ele edita na OS
        const obsOrcamento = String(quote.getString('notes') || '')
        if (obsOrcamento) orderRec.set('notes', obsOrcamento)
        // VEICULO (05/12): carro, placa e KM do orçamento seguem para a OS —
        // é o mesmo carro que está na oficina.
        const veiculoOrc = String(quote.getString('vehicle') || '')
        const placaOrc = String(quote.getString('vehicle_plate') || '')
        const kmOrc = Number(quote.get('vehicle_km') || 0)
        if (veiculoOrc) orderRec.set('vehicle', veiculoOrc.slice(0, 200))
        if (placaOrc) orderRec.set('vehicle_plate', placaOrc.slice(0, 10))
        if (kmOrc > 0) orderRec.set('vehicle_km', kmOrc)

        // FRETE (29/12): o frete lançado no orçamento vem junto para a OS —
        // pedido do dono: "até no orçamento podemos lançar o frete para OS já
        // vir com frete". Mesmo vocabulário da 0285, cópia direta: sem frete,
        // CIF (cobramos do cliente, entra no vFrete da nota) ou FOB (o cliente
        // paga a transportadora). Orçamento antigo, sem o campo, chega aqui como
        // vazio e a OS fica com 'sem_frete', que é o padrão de balcão.
        const freteModoOrc = String(quote.getString('frete_modo') || '')
        const freteValorOrc = Number(quote.get('frete_valor') || 0)
        const freteTranspOrc = String(quote.getString('frete_transportadora') || '')
        if (freteModoOrc === 'cif' || freteModoOrc === 'fob') {
          orderRec.set('frete_modo', freteModoOrc)
          orderRec.set('frete_valor', freteModoOrc === 'cif' ? freteValorOrc : 0)
          orderRec.set('frete_transportadora', freteTranspOrc.slice(0, 120))
        } else {
          orderRec.set('frete_modo', 'sem_frete')
          orderRec.set('frete_valor', 0)
        }
        txApp.save(orderRec)

        const orderItemsCol = txApp.findCollectionByNameOrId('order_items')

        for (let i = 0; i < quoteItems.length; i++) {
          const qi = quoteItems[i]
          const tipoItem = String(qi.getString('item_type') || 'produto') || 'produto'
          const productId = qi.getString('product')
          const serviceId = qi.getString('service')
          const qtyOrdered = Number(qi.get('quantity') || 1)
          const unitPrice = Number(qi.get('unit_price') || 0)
          const lineTotal = Number(qi.get('total') || qtyOrdered * unitPrice)

          // ---- linha de SERVIÇO: não reserva estoque, não precisa de produto
          if (tipoItem === 'servico') {
            let nomeServico = String(qi.getString('service_description') || '')
            if (!nomeServico && serviceId) {
              try {
                const srvRec = txApp.findRecordById('services', serviceId)
                nomeServico = srvRec.getString('name') || 'Serviço'
              } catch (_) {}
            }
            if (!nomeServico) nomeServico = 'Serviço'

            const oiServ = new Record(orderItemsCol)
            oiServ.set('order_id', orderRec.id)
            oiServ.set('item_type', 'servico')
            oiServ.set('name', nomeServico)
            oiServ.set('service_description', nomeServico)
            oiServ.set('unit_price', unitPrice)
            oiServ.set('quantity_ordered', qtyOrdered)
            oiServ.set('quantity_reserved', 0)
            oiServ.set('line_total', lineTotal)
            if (serviceId) oiServ.set('service', serviceId)
            txApp.save(oiServ)
            continue
          }

          // ---- linha de PRODUTO (com reserva de estoque)
          let sku = ''
          let name = 'Produto'
          let qtyReserved = 0

          if (productId) {
            try {
              const prodRec = txApp.findRecordById('products', productId)
              sku = prodRec.getString('sku') || ''
              name = prodRec.getString('name') || 'Produto'

              // ⭐ REGRA DITADA PELO RAPHAEL (08/12): reserva a quantidade CHEIA, mesmo
              // com estoque zero. Antes era Math.min(qtyOrdered, available) — com
              // estoque 0 a OS segurava ZERO e a peca ficava livre para outro cliente
              // comprar enquanto a reposicao nao chegava.
              //
              // Com a reserva cheia: estoque 0 e reservado 2 -> disponivel = max(0, 0-2)
              // = 0 (nada livre, que e o certo). Chegam 4 -> estoque 4, reservado 2,
              // disponivel 2. NENHUM numero precisa ficar negativo.
              const reservedQuantity = Number(prodRec.get('reserved_quantity') || 0)
              qtyReserved = qtyOrdered

              if (qtyReserved > 0) {
                prodRec.set('reserved_quantity', reservedQuantity + qtyReserved)
                txApp.save(prodRec)

                // HISTÓRICO (passo 2): registra a reserva apontando para a OS.
                // É esta linha que permite a busca responder "reservado 2 un.
                // (OS 1234)" em vez de só um número solto.
                try {
                  const smCol = txApp.findCollectionByNameOrId('stock_movements')
                  const mov = new Record(smCol)
                  mov.set('product_id', productId)
                  mov.set('type', 'reserva')
                  mov.set('quantity', qtyReserved)
                  mov.set('sku', sku)
                  mov.set('product_name', name)
                  mov.set('origin', 'os')
                  mov.set('reference', orderCode)
                  mov.set('order_code', orderCode)
                  mov.set('balance_after', reservedQuantity + qtyReserved)
                  txApp.save(mov)
                } catch (eMov) {
                  console.log('[ORDERS-CONVERT-MOV-ERR]', String(eMov).slice(0, 140))
                }
              }
            } catch (pErr) {
              console.log('[ORDERS-CONVERT-PROD-ERR]', 'Produto ' + productId + ': ' + String(pErr))
            }
          }

          const oiRec = new Record(orderItemsCol)
          oiRec.set('order_id', orderRec.id)
          oiRec.set('item_type', 'produto')
          oiRec.set('sku', sku)
          oiRec.set('name', name)
          oiRec.set('unit_price', unitPrice)
          oiRec.set('quantity_ordered', qtyOrdered)
          oiRec.set('quantity_reserved', qtyReserved)
          oiRec.set('line_total', lineTotal)
          if (productId) oiRec.set('product_id', productId)
          txApp.save(oiRec)
        }

        createdOrder = orderRec
      })
    } catch (txErr) {
      console.log('[ORDERS-CONVERT-TX-ERROR]', String(txErr))
      return e.json(500, {
        success: false,
        error: 'Erro na transação de conversão da OS: ' + (txErr.message || String(txErr)),
      })
    }

    return e.json(200, {
      success: true,
      order: createdOrder,
      message:
        'Orçamento convertido em OS (' +
        (createdOrder ? createdOrder.getString('code') : '') +
        ').',
    })
  },
  $apis.requireAuth(),
)
