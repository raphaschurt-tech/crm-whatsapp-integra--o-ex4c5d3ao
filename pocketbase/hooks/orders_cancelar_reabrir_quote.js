// CANCELAR A OS E DEVOLVER O ORÇAMENTO AO ESTADO ABERTO
// Rota: POST /backend/v1/orders/cancelar-e-reabrir-orcamento
//
// DECISÃO DO RAPHAEL (08/12/2026, voz):
//   "antes da nota, cancela a OS, porque não tá faturado ainda, não tá feita a
//    venda, não recebeu dinheiro, não fez nada. Então dá pra cancelar e ele vira
//    o orçamento novamente, acerta o que tem que acertar e começa o processo
//    tudo de novo."
//   "a OS não é perdida, é porque ela vira o orçamento, o orçamento fica em
//    aberto novamente."
//
// DIFERENTE da rota /orders/cancel:
//   • /orders/cancel  -> cancela e o orçamento continua APROVADO (não dá para
//                        editar). Serve quando o cliente desistiu de vez.
//   • ESTA rota       -> cancela E devolve o orçamento a 'enviado', liberando a
//                        edição. É o caminho normal de "preciso mudar uma coisa".
//
// TRAVA DE SEGURANÇA: só faz isso enquanto NÃO houve faturamento. Se a OS já
// foi faturada (baixou estoque, gerou título, ou seja lá o que for), ele mesmo
// disse que "aí já é outra história" — esta rota recusa e manda cancelar o
// faturamento antes.
routerAdd(
  'POST',
  '/backend/v1/orders/cancelar-e-reabrir-orcamento',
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

    const codigoOs = order.getString('code') || ''
    const statusComercial = String(order.getString('commercial_status') || '')

    if (statusComercial === 'cancelado') {
      return e.json(400, {
        success: false,
        error: 'Esta OS já está cancelada.',
      })
    }

    // ---- TRAVA: faturada não volta para orçamento ----
    const faturada = statusComercial === 'faturado' || statusComercial === 'entregue'
    if (faturada) {
      return e.json(400, {
        success: false,
        ja_faturada: true,
        error:
          'A OS ' +
          codigoOs +
          ' já foi faturada — já baixou estoque e gerou financeiro. ' +
          'Primeiro cancele o faturamento (e a nota, se ela já saiu). Depois disso a OS volta para orçamento em aberto.',
      })
    }

    // Título a receber vivo significa financeiro já lançado.
    let titulosVivos = 0
    try {
      titulosVivos = $app.findRecordsByFilter(
        'accounts_receivable',
        'order = {:oid} && status != "cancelado"',
        '-created',
        1,
        0,
        { oid: orderId },
      ).length
    } catch (_) {
      titulosVivos = 0
    }
    if (titulosVivos > 0) {
      return e.json(400, {
        success: false,
        ja_faturada: true,
        error:
          'A OS ' +
          codigoOs +
          ' já tem título a receber em aberto. Cancele o faturamento antes de devolver a OS para orçamento.',
      })
    }

    // Nota emitida e autorizada também trava.
    const fiscalStatus = String(order.getString('fiscal_status') || '')
    if (fiscalStatus === 'autorizado' || fiscalStatus === 'processando') {
      return e.json(400, {
        success: false,
        nota_emitida: true,
        error:
          'A OS ' +
          codigoOs +
          ' tem nota fiscal ' +
          fiscalStatus +
          '. Cancele a nota primeiro — isso só o administrador pode fazer.',
      })
    }

    const quoteId = String(order.getString('quote_id') || '')
    let items = []
    try {
      items = $app.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
        oid: orderId,
      })
    } catch (_) {
      items = []
    }

    let orcamentoNumero = ''

    try {
      $app.runInTransaction((txApp) => {
        // 1. devolve a reserva ao estoque
        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          if (String(it.getString('item_type') || 'produto') !== 'produto') continue
          const prodId = it.getString('product_id')
          const reservado = Number(it.get('quantity_reserved') || 0)
          if (!prodId || reservado <= 0) continue

          try {
            const prod = txApp.findRecordById('products', prodId)
            const atual = Number(prod.get('reserved_quantity') || 0)
            const novo = Math.max(0, atual - reservado)
            prod.set('reserved_quantity', novo)
            txApp.save(prod)

            try {
              const smCol = txApp.findCollectionByNameOrId('stock_movements')
              const mov = new Record(smCol)
              mov.set('product_id', prodId)
              mov.set('type', 'liberacao')
              mov.set('quantity', reservado)
              mov.set('sku', it.getString('sku') || '')
              mov.set('product_name', it.getString('product_name') || it.getString('name') || '')
              mov.set('origin', 'os')
              mov.set('reference', codigoOs)
              mov.set('order_code', codigoOs)
              mov.set(
                'notes',
                'OS cancelada para voltar ao orçamento' + (motivo ? ': ' + motivo : ''),
              )
              mov.set('balance_after', novo)
              txApp.save(mov)
            } catch (eMov) {
              console.log('[REABRIR-MOV-ERR]', String(eMov).slice(0, 140))
            }
          } catch (pErr) {
            console.log('[REABRIR-PROD-ERR]', String(pErr).slice(0, 140))
          }

          it.set('quantity_reserved', 0)
          it.set('quantity_fulfilled', 0)
          txApp.save(it)
        }

        // 2. cancela a OS
        const osTx = txApp.findRecordById('orders', orderId)
        osTx.set('commercial_status', 'cancelado')
        osTx.set('financial_status', 'pendente')
        txApp.save(osTx)
        order = osTx

        // 3. devolve o orçamento para aberto (editável de novo)
        if (quoteId) {
          try {
            const q = txApp.findRecordById('quotes', quoteId)
            orcamentoNumero = q.getString('number') || quoteId
            q.set('status', 'enviado')
            q.set('approved_at', null)
            q.set('approved_how', '')
            q.set('rejected_at', null)
            q.set('rejection_reason', '')
            txApp.save(q)
          } catch (qErr) {
            console.log('[REABRIR-QUOTE-ERR]', String(qErr).slice(0, 160))
            throw qErr
          }
        }
      })
    } catch (txErr) {
      console.log('[REABRIR-TX-ERR]', String(txErr).slice(0, 200))
      return e.json(500, {
        success: false,
        error: 'Erro ao cancelar a OS: ' + (txErr.message || String(txErr)),
      })
    }

    console.log(
      '[OS-REABERTA-ORCAMENTO]',
      JSON.stringify({ os: codigoOs, orcamento: orcamentoNumero, motivo: motivo }),
    )

    return e.json(200, {
      success: true,
      order: order,
      quote_id: quoteId,
      quote_number: orcamentoNumero,
      message: quoteId
        ? 'OS ' +
          codigoOs +
          ' cancelada. O orçamento ' +
          orcamentoNumero +
          ' voltou a ficar aberto para edição — ajuste o que precisa e aprove de novo.'
        : 'OS ' +
          codigoOs +
          ' cancelada e a reserva devolvida ao estoque. Esta OS não veio de orçamento, então não há orçamento para reabrir.',
    })
  },
  $apis.requireAuth(),
)
