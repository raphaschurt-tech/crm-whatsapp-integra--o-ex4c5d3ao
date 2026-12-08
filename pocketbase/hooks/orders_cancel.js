// Rota: POST /backend/v1/orders/cancel — CANCELAR A OS INTEIRA
//
// REGRA DITADA PELO RAPHAEL (05/12, voz):
//   "Aí eu cancelar a OS toda, aí sim volta pro estoque sem reserva nenhuma."
//
// Esta rota é DIFERENTE de /orders/cancelar-faturamento:
//   • cancelar o FATURAMENTO -> a peça volta a ficar RESERVADA (OS segue viva)
//   • cancelar a OS          -> a peça volta ao ESTOQUE, sem reserva nenhuma
//
// O que faz, em transação:
//   1. libera a reserva (reserved_quantity -= quantity_reserved)
//   2. se a OS estava FATURADA, estorna a baixa (stock_quantity += fulfilled)
//   3. cancela os títulos a receber da OS
//   4. marca commercial_status = 'cancelado'
//
// Estoque nunca fica negativo e a operação é idempotente.
routerAdd(
  'POST',
  '/backend/v1/orders/cancel',
  (e) => {
    let reqData = {}
    try {
      reqData = e.requestInfo().body || {}
    } catch (_) {
      reqData = {}
    }

    const orderId = String(reqData.order_id || '').trim()
    if (!orderId) {
      return e.json(400, { success: false, error: 'order_id é obrigatório' })
    }

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { success: false, error: 'Pedido não encontrado: ' + String(err) })
    }

    if (order.getString('commercial_status') === 'cancelado') {
      return e.json(200, {
        success: true,
        order: order,
        idempotent: true,
        message: 'Pedido já se encontra cancelado.',
      })
    }

    const codigoOs = order.getString('code') || ''
    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (itErr) {
      console.log('[ORDERS-CANCEL-FETCH-ITEMS-ERR]', String(itErr))
    }

    try {
      $app.runInTransaction((txApp) => {
        const orderInTx = txApp.findRecordById('orders', orderId)
        if (orderInTx.getString('commercial_status') === 'cancelado') return

        for (let i = 0; i < items.length; i++) {
          const item = items[i]
          const productId = item.getString('product_id')
          const reservedInItem = Number(item.get('quantity_reserved') || 0)
          const fulfilledInItem = Number(item.get('quantity_fulfilled') || 0)
          if (!productId) continue

          try {
            const prodRec = txApp.findRecordById('products', productId)
            let currentReserved = Number(prodRec.get('reserved_quantity') || 0)
            let currentStock = Number(prodRec.get('stock_quantity') || 0)
            let mexeu = false

            // 1. libera a reserva
            if (reservedInItem > 0) {
              const newReserved = Math.max(0, currentReserved - reservedInItem)
              prodRec.set('reserved_quantity', newReserved)
              currentReserved = newReserved
              mexeu = true
              try {
                const smCol = txApp.findCollectionByNameOrId('stock_movements')
                const mov = new Record(smCol)
                mov.set('product_id', productId)
                mov.set('type', 'liberacao')
                mov.set('quantity', reservedInItem)
                mov.set('sku', item.getString('sku') || '')
                mov.set('product_name', item.getString('name') || '')
                mov.set('origin', 'os')
                mov.set('reference', codigoOs)
                mov.set('order_code', codigoOs)
                mov.set('notes', 'Cancelamento da OS (liberacao da reserva)')
                mov.set('balance_after', newReserved)
                txApp.save(mov)
              } catch (eMov) {
                console.log('[ORDERS-CANCEL-MOV-ERR]', String(eMov).slice(0, 140))
              }
            }

            // 2. ESTORNO: se a OS estava faturada, a peça volta ao estoque.
            if (fulfilledInItem > 0) {
              const newStock = currentStock + fulfilledInItem
              prodRec.set('stock_quantity', newStock)
              currentStock = newStock
              mexeu = true
              try {
                const smCol2 = txApp.findCollectionByNameOrId('stock_movements')
                const mov2 = new Record(smCol2)
                mov2.set('product_id', productId)
                mov2.set('type', 'entrada')
                mov2.set('quantity', fulfilledInItem)
                mov2.set('sku', item.getString('sku') || '')
                mov2.set('product_name', item.getString('name') || '')
                mov2.set('origin', 'devolucao')
                mov2.set('reference', codigoOs)
                mov2.set('order_code', codigoOs)
                mov2.set('notes', 'Cancelamento de OS faturada (estorno da baixa)')
                mov2.set('balance_after', newStock)
                txApp.save(mov2)
              } catch (eMov2) {
                console.log('[ORDERS-CANCEL-MOV2-ERR]', String(eMov2).slice(0, 140))
              }
            }

            if (mexeu) txApp.save(prodRec)
          } catch (pErr) {
            console.log('[ORDERS-CANCEL-PROD-ERR]', 'Produto ' + productId + ': ' + String(pErr))
          }

          item.set('quantity_reserved', 0)
          item.set('quantity_fulfilled', 0)
          txApp.save(item)
        }

        // 3. títulos a receber da OS: cancelados
        try {
          const titulos = txApp.findRecordsByFilter(
            'accounts_receivable',
            'order = {:oid} && status != "cancelado"',
            '-created',
            100,
            0,
            { oid: orderId },
          )
          for (let t = 0; t < titulos.length; t++) {
            const tt = titulos[t]
            tt.set('status', 'cancelado')
            tt.set('notes', 'Cancelado junto com a OS ' + codigoOs)
            txApp.save(tt)
          }
        } catch (eTit) {
          console.log('[ORDERS-CANCEL-TITULO-ERR]', String(eTit).slice(0, 160))
        }

        // 4. OS cancelada
        orderInTx.set('commercial_status', 'cancelado')
        txApp.save(orderInTx)
        order = orderInTx

        // 5. ⭐ ORÇAMENTO VOLTA A FICAR EDITÁVEL (correção 08/12)
        // Ele reclamou, com razão: cancelou a OS em Pedidos e o orçamento
        // continuou 'aprovado' — travado, sem poder editar. A expectativa dele é
        // óbvia: "quando cancelar a OS, ela tem que retornar como orçamento e eu
        // alterar o que eu quiser". Sem este trecho, cancelar a OS deixava o
        // orçamento num limbo: nem OS viva, nem orçamento editável.
        const qidCancel = String(orderInTx.getString('quote_id') || '')
        if (qidCancel) {
          try {
            // Se outra OS viva ainda usa este orçamento, não mexe no status.
            const outras = txApp.findRecordsByFilter(
              'orders',
              "quote_id = {:q} && commercial_status != 'cancelado'",
              '-created',
              1,
              0,
              { q: qidCancel },
            )
            if (outras && outras.length > 0) {
              console.log('[ORDERS-CANCEL-QUOTE-MANTIDO]', JSON.stringify({ quote: qidCancel }))
            } else {
              const qCancel = txApp.findRecordById('quotes', qidCancel)
              qCancel.set('status', 'enviado')
              qCancel.set('approved_at', null)
              qCancel.set('approved_how', '')
              qCancel.set('rejected_at', null)
              qCancel.set('rejection_reason', '')
              txApp.save(qCancel)
              console.log(
                '[ORDERS-CANCEL-QUOTE-REABERTO]',
                JSON.stringify({ orcamento: qCancel.getString('number') || qidCancel }),
              )
            }
          } catch (qErrCancel) {
            console.log('[ORDERS-CANCEL-QUOTE-ERR]', String(qErrCancel).slice(0, 160))
          }
        }
      })
    } catch (txErr) {
      console.log('[ORDERS-CANCEL-TX-ERROR]', String(txErr))
      return e.json(500, {
        success: false,
        error: 'Erro na transação de cancelamento: ' + (txErr.message || String(txErr)),
      })
    }

    return e.json(200, {
      success: true,
      order: order,
      message: 'OS cancelada. As peças voltaram ao estoque sem reserva.',
    })
  },
  $apis.requireAuth(),
)
