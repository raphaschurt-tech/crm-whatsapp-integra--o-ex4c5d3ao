// Rota: POST /backend/v1/orders/cancelar-tudo
//
// DECISÃO DO RAPHAEL (08/12/2026, voz):
//   "quando for feita a venda, para cancelar a venda, se foi emitida a nota, tem
//    que cancelar a nota e tudo mais. Aí podia ser um processo automático e só
//    quem pode cancelar a nota seria o ADM ou alguém com acesso."
//   "queria que o botão de cancelar nota, cancelar tudo, cancelar faturamento...
//    cancelaria a nota e se tornaria a forma de pagamento, cancelaria o boleto."
//
// É o "desfaz a venda inteira", na ordem certa. Cada etapa só roda se estiver
// pendente, então a mesma rota serve para os três casos:
//   • só faturado (sem nota)     -> estorna estoque, cancela títulos, reabre OS
//   • faturado com nota emitida  -> cancela a nota primeiro, depois o resto
//   • nota em fila (não enviada) -> tira da fila, não chega a existir nota
//
// ORDEM (importante, é a mesma que a legislação/banco exige):
//   1. NOTA: tira da fila o que nunca foi transmitido; o que já tem chave é
//      cancelado no SEFAZ pelo worker.
//   2. BOLETOS/TÍTULOS: cancela os títulos a receber da OS.
//   3. ESTOQUE: devolve o que foi baixado (entrada de estorno).
//   4. OS: volta para aberta, com a forma de pagamento mantida para ele conferir.
//
// ⚠️ ADMIN ONLY: é o que ele pediu — "só quem pode cancelar a nota seria o ADM
// ou alguém com acesso". O papel vem de users.role = 'admin'.
//
// ATENCAO: `$apis.requireAdmin` NAO EXISTE no PocketBase novo (v0.23+) — lá só há
// requireAuth/requireSuperuserAuth. Por isso o login é exigido pelo middleware e o
// papel é conferido aqui dentro, com a role do registro autenticado.
// (Descoberto em 08/12: publicar com requireAdmin derrubaria a rota.)
//
// ⚠️ O ESTORNO NO CARTÃO NÃO É FEITO AQUI: o CRM não tem credencial do Mercado
// Pago e o dinheiro volta para a fatura do cliente, não para a conta da RPA.
// A rota avisa isso na resposta para ele fazer na maquininha/app.

routerAdd(
  'POST',
  '/backend/v1/orders/cancelar-tudo',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    const motivo = String(req.reason || '')
      .trim()
      .slice(0, 300)
    if (!orderId) {
      return e.json(400, { success: false, error: 'order_id é obrigatório' })
    }

    // ---- TRAVA DE ADMIN (pedido dele 08/12) ----
    // `e.get('authRecord')` NÃO existe nesta versão: o registro autenticado é `e.auth`
    // (mesmo padrão das outras rotas do projeto, ex. /dfe/token/manage).
    let papel = ''
    try {
      if (e.auth) papel = String(e.auth.getString('role') || '')
    } catch (_) {
      papel = ''
    }
    if (papel !== 'admin') {
      console.log('[CANCELAR-TUDO-SEM-PERMISSAO]', JSON.stringify({ papel: papel }))
      return e.json(403, {
        success: false,
        error: 'Só o administrador pode cancelar nota e faturamento.',
      })
    }

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { success: false, error: 'OS não encontrada: ' + String(err) })
    }

    const codigoOs = order.getString('code') || ''
    const statusInicial = String(order.getString('commercial_status') || '')

    if (statusInicial === 'cancelado') {
      return e.json(400, { success: false, error: 'Esta OS já está cancelada.' })
    }

    const feito = []
    const pendencias = []

    // ------------------------------------------------------------------ 1. NOTA
    let notaCancelada = false
    let notaLiberadaParaCancelar = false
    try {
      const fila = $app.findRecordsByFilter(
        'fiscal_queue',
        'order = {:oid} && status != "cancelada" && status != "rejeitada"',
        '-created',
        10,
        0,
        { oid: orderId },
      )
      for (let i = 0; i < fila.length; i++) {
        const f = fila[i]
        const st = String(f.getString('status') || '')
        const tipo = f.getString('document_type') || ''
        if (st === 'pendente') {
          // Nunca foi transmitida: cancela antes de existir.
          f.set('status', 'cancelada')
          f.set('error_message', 'Cancelada antes do envio (cancelar-tudo da OS ' + codigoOs + ')')
          $app.save(f)
          notaCancelada = true
          feito.push(
            'nota ' +
              tipo +
              ' ' +
              Number(f.get('number') || 0) +
              ' tirada da fila (nunca foi enviada)',
          )
        } else if (st === 'processando') {
          pendencias.push(
            'A nota ' +
              tipo +
              ' está sendo transmitida agora. Espere alguns minutos e tente de novo.',
          )
        } else if (st === 'autorizada') {
          // Precisa do evento de cancelamento na SEFAZ — o worker faz isso.
          notaLiberadaParaCancelar = true
          try {
            f.set('status', 'cancelamento_solicitado')
            f.set(
              'error_message',
              'Cancelamento pedido pelo CRM: ' + (motivo || 'sem motivo informado'),
            )
            $app.save(f)
          } catch (_) {}
          feito.push(
            'nota ' +
              tipo +
              ' ' +
              Number(f.get('number') || 0) +
              ' enviada para cancelamento na SEFAZ (chave ' +
              String(f.getString('access_key') || '').slice(0, 8) +
              '...)',
          )
        }
      }
    } catch (fErr) {
      pendencias.push('Não consegui consultar a fila fiscal: ' + String(fErr).slice(0, 120))
    }

    // ------------------------------------------------- 2 e 3. TÍTULOS + ESTOQUE
    let titulosCancelados = 0
    let itensEstornados = 0
    let eraFaturada = statusInicial === 'faturado' || statusInicial === 'entregue'

    try {
      $app.runInTransaction((txApp) => {
        const osTx = txApp.findRecordById('orders', orderId)

        // --- estoque: devolve o que foi baixado no faturamento
        let items = []
        try {
          items = txApp.findRecordsByFilter('order_items', 'order_id = {:oid}', 'created', 500, 0, {
            oid: orderId,
          })
        } catch (_) {
          items = []
        }

        for (let i = 0; i < items.length; i++) {
          const it = items[i]
          if (String(it.getString('item_type') || 'produto') !== 'produto') continue
          if (it.getBool('is_courtesy')) continue

          const prodId = it.getString('product_id')
          if (!prodId) continue

          const reservado = Number(it.get('quantity_reserved') || 0)
          const faturado = Number(it.get('quantity_fulfilled') || 0)
          if (reservado <= 0 && faturado <= 0) continue

          let prod = null
          try {
            prod = txApp.findRecordById('products', prodId)
          } catch (_) {
            continue
          }

          const estoqueAtual = Number(prod.get('stock_quantity') || 0)
          const reservaAtual = Number(prod.get('reserved_quantity') || 0)

          let novoEstoque = estoqueAtual
          let novaReserva = Math.max(0, reservaAtual - reservado)

          if (faturado > 0) {
            novoEstoque = estoqueAtual + faturado
            itensEstornados++
          }

          prod.set('stock_quantity', novoEstoque)
          prod.set('reserved_quantity', novaReserva)
          txApp.save(prod)

          try {
            const smCol = txApp.findCollectionByNameOrId('stock_movements')
            if (faturado > 0) {
              const m1 = new Record(smCol)
              m1.set('product_id', prodId)
              m1.set('type', 'entrada')
              m1.set('quantity', faturado)
              m1.set('sku', it.getString('sku') || '')
              m1.set('product_name', prod.getString('name') || it.getString('name') || '')
              m1.set('origin', 'devolucao')
              m1.set('reference', codigoOs)
              m1.set('order_code', codigoOs)
              m1.set(
                'notes',
                'Cancelamento total da OS (estorno da baixa)' + (motivo ? ': ' + motivo : ''),
              )
              m1.set('balance_after', novoEstoque)
              txApp.save(m1)
            }
            if (reservado > 0) {
              const m2 = new Record(smCol)
              m2.set('product_id', prodId)
              m2.set('type', 'liberacao')
              m2.set('quantity', reservado)
              m2.set('sku', it.getString('sku') || '')
              m2.set('product_name', prod.getString('name') || it.getString('name') || '')
              m2.set('origin', 'os')
              m2.set('reference', codigoOs)
              m2.set('order_code', codigoOs)
              m2.set('notes', 'Cancelamento total da OS (liberacao da reserva)')
              m2.set('balance_after', novaReserva)
              txApp.save(m2)
            }
          } catch (eMov) {
            console.log('[CANCELAR-TUDO-MOV-ERR]', String(eMov).slice(0, 140))
          }

          it.set('quantity_reserved', 0)
          it.set('quantity_fulfilled', 0)
          txApp.save(it)
        }

        // --- títulos a receber (é o boleto/cartão/pix lançado no financeiro)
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
                'Cancelado junto com a OS ' +
                codigoOs +
                (motivo ? ': ' + motivo : ''),
            )
            txApp.save(tt)
            titulosCancelados++
          }
        } catch (eTit) {
          console.log('[CANCELAR-TUDO-TITULO-ERR]', String(eTit).slice(0, 160))
        }

        // --- OS volta a aberta (forma de pagamento mantida para ele conferir)
        osTx.set('commercial_status', 'aberto')
        osTx.set('financial_status', 'pendente')
        osTx.set('billing_cancelled_at', new Date().toISOString())
        osTx.set('billing_cancel_reason', motivo)
        txApp.save(osTx)
        order = osTx
      })
    } catch (txErr) {
      console.log('[CANCELAR-TUDO-TX-ERR]', String(txErr).slice(0, 220))
      return e.json(500, {
        success: false,
        error: 'Erro ao cancelar a OS: ' + (txErr.message || String(txErr)),
      })
    }

    // ---------------------------------- forma de pagamento de volta ao orçamento
    let formaDevolvida = false
    const quoteId = String(order.getString('quote_id') || '')
    if (quoteId) {
      try {
        const q = $app.findRecordById('quotes', quoteId)
        q.set('payment_method', '')
        q.set('installments', 0)
        q.set('define_later', false)
        $app.save(q)
        formaDevolvida = true
      } catch (qErr) {
        console.log('[CANCELAR-TUDO-QUOTE-ERR]', String(qErr).slice(0, 140))
      }
    }

    // ------------------------------------------------------------------- avisos
    const avisos = []
    if (notaLiberadaParaCancelar) {
      avisos.push(
        'A nota autorizada foi enviada para cancelamento na SEFAZ. Confirme no painel fiscal quando o worker concluir.',
      )
    }
    if (eraFaturada) {
      avisos.push(
        'Se o cliente pagou no CARTÃO, o estorno é feito por você na maquininha/app do Mercado Pago ("Devolver pagamento") — o CRM não tem essa credencial. O crédito cai na fatura do cliente.',
      )
    }
    if (pendencias.length > 0) {
      avisos.push.apply(avisos, pendencias)
    }

    console.log(
      '[CANCELAR-TUDO-OK]',
      JSON.stringify({
        os: codigoOs,
        nota_cancelada: notaCancelada,
        nota_autorizada: notaLiberadaParaCancelar,
        titulos: titulosCancelados,
        itens_estornados: itensEstornados,
        era_faturada: eraFaturada,
      }),
    )

    return e.json(200, {
      success: true,
      order: order,
      nota_cancelada: notaCancelada,
      nota_enviada_cancelamento: notaLiberadaParaCancelar,
      titulos_cancelados: titulosCancelados,
      itens_estornados: itensEstornados,
      forma_pagamento_devolvida: formaDevolvida,
      era_faturada: eraFaturada,
      feito: feito,
      avisos: avisos,
      message:
        'OS ' +
        codigoOs +
        ' cancelada' +
        (titulosCancelados > 0 ? ', ' + titulosCancelados + ' título(s) cancelado(s)' : '') +
        (itensEstornados > 0 ? ', estoque estornado' : '') +
        '. A OS voltou para aberta.',
    })
  },
  $apis.requireAuth(),
)
