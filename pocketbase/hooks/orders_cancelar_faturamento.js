// Rota: POST /backend/v1/orders/cancelar-faturamento
//
// REGRA DITADA PELO RAPHAEL (05/12, voz):
//   "Eu posso cancelar o faturamento e não a OS. São coisas diferentes. A OS
//    continua do mesmo formato sem faturar. Aí eu mudo algum detalhe e o produto
//    continua reservado. Quando eu faturar novamente, vai dar baixa definitiva
//    de novo. ... Quando cancela o faturamento, a OS continua normal, só fica de
//    novo o botão faturar novamente, como era antes."
//
// Então esta rota NÃO cancela a OS:
//   1. devolve a quantidade ao ESTOQUE (a baixa é estornada)
//   2. volta a peça para RESERVA (a OS continua viva segurando a peça)
//   3. cancela os títulos a receber daquela OS
//   4. a OS volta para ABERTA — o botão Faturar aparece de novo
//
// Cancelar a OS inteira é a OUTRA rota (/orders/cancel): essa devolve ao estoque
// sem reserva nenhuma.
routerAdd(
  'POST',
  '/backend/v1/orders/cancelar-faturamento',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    const motivo = String(req.reason || '').trim()
    if (!orderId) {
      return e.json(400, { success: false, error: 'order_id é obrigatório' })
    }

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { success: false, error: 'OS não encontrada: ' + String(err) })
    }

    const status = String(order.getString('commercial_status') || '')
    if (status === 'cancelado') {
      return e.json(400, {
        success: false,
        error: 'Esta OS está cancelada. Cancelar a OS já devolveu tudo ao estoque.',
      })
    }
    if (status !== 'faturado' && status !== 'entregue') {
      return e.json(400, {
        success: false,
        error: 'Esta OS não está faturada — não há faturamento para cancelar.',
      })
    }

    const codigoOs = order.getString('code') || ''
    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (_) {
      items = []
    }

    try {
      $app.runInTransaction((txApp) => {
        const osTx = txApp.findRecordById('orders', orderId)

        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          if (String(it.getString('item_type') || 'produto') !== 'produto') continue
          if (it.getBool('is_courtesy')) continue

          const prodId = it.getString('product_id')
          if (!prodId) continue
          // Quantidade que FOI baixada no faturamento (quantity_fulfilled).
          // Se a OS foi faturada antes do campo existir, cai em quantity_ordered.
          const qtdFaturada =
            Number(it.get('quantity_fulfilled') || 0) || Number(it.get('quantity_ordered') || 0)
          if (qtdFaturada <= 0) continue

          let prod = null
          try {
            prod = txApp.findRecordById('products', prodId)
          } catch (_) {
            continue
          }

          const estoque = Number(prod.get('stock_quantity') || 0)
          const reservado = Number(prod.get('reserved_quantity') || 0)

          // ESTORNO da baixa: a peça volta ao estoque...
          const novoEstoque = estoque + qtdFaturada
          // ...e volta a ficar RESERVADA para esta OS (é o que ele pediu).
          const novaReserva = reservado + qtdFaturada

          prod.set('stock_quantity', novoEstoque)
          prod.set('reserved_quantity', novaReserva)
          txApp.save(prod)

          // Histórico: entrada de estorno + reserva de volta, para o livro fechar.
          try {
            const smCol = txApp.findCollectionByNameOrId('stock_movements')
            const movEntrada = new Record(smCol)
            movEntrada.set('product_id', prodId)
            movEntrada.set('type', 'entrada')
            movEntrada.set('quantity', qtdFaturada)
            movEntrada.set('sku', it.getString('sku') || '')
            movEntrada.set('product_name', prod.getString('name') || it.getString('name') || '')
            movEntrada.set('origin', 'devolucao')
            movEntrada.set('reference', codigoOs)
            movEntrada.set('order_code', codigoOs)
            movEntrada.set('notes', 'Estorno do faturamento' + (motivo ? ': ' + motivo : ''))
            movEntrada.set('balance_after', novoEstoque)
            txApp.save(movEntrada)

            const movReserva = new Record(smCol)
            movReserva.set('product_id', prodId)
            movReserva.set('type', 'reserva')
            movReserva.set('quantity', qtdFaturada)
            movReserva.set('sku', it.getString('sku') || '')
            movReserva.set('product_name', prod.getString('name') || it.getString('name') || '')
            movReserva.set('origin', 'os')
            movReserva.set('reference', codigoOs)
            movReserva.set('order_code', codigoOs)
            movReserva.set('notes', 'Volta a reservar apos cancelar o faturamento')
            movReserva.set('balance_after', novaReserva)
            txApp.save(movReserva)
          } catch (eMov) {
            console.log('[CANCELAR-FAT-MOV-ERR]', String(eMov).slice(0, 140))
          }

          // A linha volta a estar reservada, não cumprida.
          it.set('quantity_reserved', qtdFaturada)
          it.set('quantity_fulfilled', 0)
          txApp.save(it)
        }

        // Títulos a receber daquela OS: cancelados, não apagados (rastro).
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
            const obs = String(tt.getString('notes') || '')
            tt.set(
              'notes',
              (obs ? obs + ' | ' : '') +
                'Cancelado junto com o faturamento da OS ' +
                codigoOs +
                (motivo ? ': ' + motivo : ''),
            )
            txApp.save(tt)
          }
          console.log('[CANCELAR-FAT-TITULOS]', String(titulos.length))
        } catch (eTit) {
          console.log('[CANCELAR-FAT-TITULO-ERR]', String(eTit).slice(0, 160))
        }

        // A OS volta a ficar aberta, com o pagamento mantido para ele só confirmar.
        osTx.set('commercial_status', 'aberto')
        osTx.set('financial_status', 'pendente')
        osTx.set('billing_cancelled_at', new Date().toISOString())
        osTx.set('billing_cancel_reason', motivo.slice(0, 300))
        txApp.save(osTx)
        order = osTx
      })
    } catch (txErr) {
      console.log('[CANCELAR-FAT-TX-ERR]', String(txErr))
      return e.json(500, {
        success: false,
        error: 'Erro ao cancelar o faturamento: ' + (txErr.message || String(txErr)),
      })
    }

    console.log('[CANCELAR-FATURAMENTO-OK]', JSON.stringify({ os: codigoOs, motivo: motivo }))
    return e.json(200, {
      success: true,
      order: order,
      message:
        'Faturamento da OS ' +
        codigoOs +
        ' cancelado. As peças voltaram para reserva e o botão Faturar está liberado de novo.',
    })
  },
  $apis.requireAuth(),
)
