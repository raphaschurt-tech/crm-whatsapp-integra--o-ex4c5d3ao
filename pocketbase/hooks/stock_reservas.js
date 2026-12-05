// Rota: GET /backend/v1/stock/reservas?ids=id1,id2,id3
//
// PEDIDO (voz 04/12 19:49): "quando for buscar o produto que tiver reservado,
// tem que aparecer que tem estoque, porém tá reservado para OS tal. Seria
// muito legal."
//
// Devolve, por produto, QUEM está segurando o estoque e por qual OS:
//   { "abc123": [ { quantidade: 2, order_code: "PED-0012", cliente: "..." } ] }
//
// A conta é feita a partir das OS VIVAS (commercial_status != 'cancelado'),
// somando `order_items.quantity_reserved`. Poderia usar `stock_movements`,
// mas a OS é a verdade viva: se uma OS for apagada, o histórico sobra e a
// reserva não existe mais. Aqui o resultado sempre fecha com o que a OS diz.
routerAdd(
  'GET',
  '/backend/v1/stock/reservas',
  (e) => {
    const idsParam = String(e.request.url.query().get('ids') || '').trim()
    if (!idsParam) {
      return e.json(200, { success: true, reservas: {} })
    }

    const ids = idsParam
      .split(',')
      .map(function (s) {
        return String(s).trim()
      })
      .filter(function (s) {
        return s.length > 0
      })
      .slice(0, 60) // a busca mostra no máximo 60 produtos por vez

    if (ids.length === 0) {
      return e.json(200, { success: true, reservas: {} })
    }

    const reservas = {}

    for (let i = 0; i < ids.length; i++) {
      const produtoId = ids[i]
      reservas[produtoId] = []
      try {
        // itens de OS viva com reserva deste produto
        const itens = $app.findRecordsByFilter(
          'order_items',
          'product_id = {:pid} && quantity_reserved > 0',
          '-created',
          60,
          0,
          { pid: produtoId },
        )

        for (let j = 0; j < itens.length; j++) {
          const it = itens[j]
          const osId = it.getString('order_id')
          if (!osId) continue

          let os = null
          try {
            os = $app.findRecordById('orders', osId)
          } catch (_) {
            continue
          }
          if (!os) continue
          if (String(os.getString('commercial_status') || '') === 'cancelado') continue

          reservas[produtoId].push({
            order_id: osId,
            order_code: os.getString('code') || '',
            cliente: os.getString('client_name') || '',
            quantidade: Number(it.get('quantity_reserved') || 0),
            status: os.getString('commercial_status') || '',
          })
        }
      } catch (err) {
        console.log('[STOCK-RESERVAS-ERR]', produtoId + ': ' + String(err).slice(0, 120))
      }
    }

    return e.json(200, { success: true, reservas: reservas })
  },
  $apis.requireAuth(),
)
