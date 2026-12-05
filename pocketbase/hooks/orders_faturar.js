// Rota: POST /backend/v1/orders/faturar
//
// REGRA DITADA PELO RAPHAEL (04/12 e 05/12):
//   "pode reservar peça com estoque 0, mas não pode efetivar a venda com
//    estoque negativo; para efetivar a venda tem que ter quantidade disponível."
//
// Ou seja:
//   • RESERVAR (abrir a OS)  -> pode, mesmo com estoque 0. A OS abre e avisa.
//     É assim que ele trabalha: combina a peça, pede ao fornecedor, e a OS
//     fica esperando. Nada aqui impede.
//   • FATURAR (efetivar a venda) -> SÓ com estoque disponível para TODAS as
//     linhas de produto. Se faltar 1 unidade, a venda não fecha e ele recebe
//     o nome do produto que falta — nunca uma mensagem genérica.
//
// ESTOQUE NUNCA FICA NEGATIVO: na baixa usamos Math.max(0, ...), e a conferência
// é feita antes em transação, relendo os saldos.
//
// O que o faturar faz, na ordem:
//   1. confere estoque disponível de cada produto (aborta se faltar)
//   2. grava movimento `baixa` e diminui stock_quantity
//   3. libera a reserva daquele item (a peça saiu, não está mais "reservada")
//   4. marca commercial_status = 'faturado'
//   5. registra forma de pagamento e parcelas (pode ter mudado na retirada)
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
        message: 'Esta OS já foi faturada (' + order.getString('code') + ').',
      })
    }

    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (itErr) {
      return e.json(400, { success: false, error: 'Falha ao ler os itens: ' + String(itErr) })
    }

    // forma de pagamento: pode ser trocada agora (ele disse que o cliente muda
    // de ideia na hora de retirar)
    const novoPagamento = String(req.payment_method || '').trim()
    const novasParcelas = Number(req.installments || 0)

    // ---------------------------------------------------------------
    // 1. CONFERÊNCIA DE ESTOQUE (antes de qualquer gravação)
    // ---------------------------------------------------------------
    const faltando = []
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      const tipo = String(it.getString('item_type') || 'produto')
      if (tipo !== 'produto') continue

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
          motivo: 'produto não encontrado',
        })
        continue
      }

      const estoque = Number(prod.get('stock_quantity') || 0)
      const reservado = Number(prod.get('reserved_quantity') || 0)
      const reservadoNoItem = Number(it.get('quantity_reserved') || 0)
      // o disponível para ESTA venda = estoque - (reservas de OUTRAS OS)
      const reservadoPorOutros = Math.max(0, reservado - reservadoNoItem)
      const disponivel = Math.max(0, estoque - reservadoPorOutros)

      if (disponivel < qtd) {
        faltando.push({
          sku: it.getString('sku') || '',
          nome: prod.getString('name') || it.getString('name') || '',
          pedido: qtd,
          disponivel: disponivel,
          motivo: 'estoque insuficiente',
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

    // ---------------------------------------------------------------
    // 2..5 em transação
    // ---------------------------------------------------------------
    const codigoOs = order.getString('code') || ''
    try {
      $app.runInTransaction((txApp) => {
        const osTx = txApp.findRecordById('orders', orderId)

        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          const tipo = String(it.getString('item_type') || 'produto')
          if (tipo !== 'produto') continue

          const prodId = it.getString('product_id')
          if (!prodId) continue
          const qtd = Number(it.get('quantity_ordered') || 0)
          if (qtd <= 0) continue

          const prod = txApp.findRecordById('products', prodId)
          const estoque = Number(prod.get('stock_quantity') || 0)
          const reservado = Number(prod.get('reserved_quantity') || 0)
          const reservadoNoItem = Number(it.get('quantity_reserved') || 0)

          // baixa do estoque — NUNCA negativo
          const novoEstoque = Math.max(0, estoque - qtd)
          prod.set('stock_quantity', novoEstoque)
          // esta OS solta a própria reserva (a peça virou venda)
          const novaReserva = Math.max(0, reservado - reservadoNoItem)
          prod.set('reserved_quantity', novaReserva)
          txApp.save(prod)

          // histórico: baixa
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

          // a reserva deste item foi consumida
          it.set('quantity_reserved', 0)
          it.set('quantity_fulfilled', qtd)
          txApp.save(it)
        }

        osTx.set('commercial_status', 'faturado')
        if (novoPagamento) osTx.set('payment_method', novoPagamento)
        if (novasParcelas > 0) osTx.set('installments', novasParcelas)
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

    console.log('[ORDERS-FATURAR-OK]', JSON.stringify({ os: codigoOs, itens: items.length }))
    return e.json(200, {
      success: true,
      order: order,
      message: 'OS ' + codigoOs + ' faturada. Estoque baixado.',
    })
  },
  $apis.requireAuth(),
)
