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
//
// ATUALIZADO 28/12 (pedido do dono, no mesmo dia):
//   "se eu clicar em cancelar faturamento tem que cancelar nota fiscal de
//    serviço e de produto e retornar estoque e financeiro, mas estoque tem que
//    abrir diálogo para perguntar se está voltando para estoque produto — para
//    saber se retorna para estoque o produto ou não"
//   -> Passou a fazer TRÊS coisas a mais:
//      a) pede o cancelamento das NOTAS na SEFAZ (fila fiscal), tanto a de
//         serviço (NFS-e) quanto a de produto (NF-e);
//      b) devolve o FINANCEIRO (títulos a receber) — já fazia, mantido;
//      c) PERGUNTA se a peça volta ao estoque. O novo campo `devolver_estoque`
//         decide. Sem ele, mantém o comportamento antigo (volta para reserva),
//         para não quebrar quem já chama a rota.
//   -> LIMITE HONESTO: esta rota NÃO fala com a SEFAZ. Ela marca a nota como
//      `cancelamento_solicitado` (status da migration 0229) e o WORKER transmite
//      o evento. Enquanto o worker não souber transmitir cancelamento, a nota
//      fica nesse estado e o retorno diz isso com todas as letras — em vez de
//      responder "cancelada" sem ser verdade.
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

    // (a) A PEÇA VOLTA AO ESTOQUE OU NÃO?
    // O dono pediu (28/12) que o diálogo pergunte isso. Três estados:
    //   true  = volta ao estoque E volta a reservar para esta OS (padrão antigo)
    //   false = a peça SAIU com o cliente; não volta a estoque nem a reserva
    //   null/ausente = comportamento antigo, para não quebrar chamada existente
    // Não uso `Boolean(req.devolver_estoque)`: string "false" viraria true e
    // devolveria peça que o cliente levou. Comparação explícita.
    let devolverEstoque = null
    if (req.devolver_estoque === true || req.devolver_estoque === 'true') devolverEstoque = true
    else if (req.devolver_estoque === false || req.devolver_estoque === 'false')
      devolverEstoque = false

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

          // (c) ESCOLHA DO ESTOQUE (pedido do dono 28/12).
          // devolverEstoque === false => a peça foi com o cliente: não volta ao
          // estoque nem volta a reservar. Só desmarca a linha como cumprida.
          if (devolverEstoque === false) {
            it.set('quantity_reserved', 0)
            it.set('quantity_fulfilled', 0)
            txApp.save(it)
            continue
          }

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

    // (b) CANCELAMENTO DAS NOTAS — serviço E produto.
    // O dono pediu (28/12): "tem que cancelar nota fiscal de serviço e de
    // produto". A OS pode ter as DUAS (fiscal_document = 'nfse_nfe'), então o
    // laço cobre todas as autorizadas daquela OS.
    //
    // HONESTIDADE SOBRE O QUE ISSO É: marcar `cancelamento_solicitado` não
    // cancela nada na SEFAZ. É o PEDIDO. Quem transmite é o worker, e o status
    // só vira `cancelada` quando a SEFAZ homologar (ver migration 0229). Se o
    // worker ainda não souber transmitir, a nota fica no estado intermediário
    // e o retorno avisa — em vez de dizer "cancelada" sem ser verdade.
    const notasCanceladas = []
    const notasQueFalharam = []
    try {
      const fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '-created', 10, 0, {
        o: orderId,
      })
      for (let i = 0; i < fila.length; i++) {
        const f = fila[i]
        const st = String(f.getString('status') || '')
        const tipo = String(f.getString('document_type') || '')
        const num = Number(f.get('number') || 0)

        if (st === 'cancelada' || st === 'cancelamento_solicitado') {
          notasCanceladas.push({ tipo: tipo, numero: num, status: st, ja_estava: true })
          continue
        }
        if (st === 'autorizada') {
          try {
            f.set('status', 'cancelamento_solicitado')
            f.set(
              'error_message',
              (
                'Cancelamento pedido junto com o faturamento da OS ' +
                codigoOs +
                (motivo ? ': ' + motivo : '')
              ).slice(0, 900),
            )
            $app.save(f)
            notasCanceladas.push({ tipo: tipo, numero: num, status: 'cancelamento_solicitado' })
          } catch (eCanc) {
            notasQueFalharam.push({
              tipo: tipo,
              numero: num,
              erro: String(eCanc && eCanc.message ? eCanc.message : eCanc),
            })
          }
          continue
        }
        // pendente/processando: ainda não virou nota, então sai da fila direto.
        if (st === 'pendente' || st === 'processando') {
          try {
            f.set('status', 'cancelada')
            f.set('error_message', 'Cancelada antes de emitir (faturamento cancelado).')
            $app.save(f)
            notasCanceladas.push({ tipo: tipo, numero: num, status: 'cancelada' })
          } catch (eCanc2) {
            notasQueFalharam.push({
              tipo: tipo,
              numero: num,
              erro: String(eCanc2 && eCanc2.message ? eCanc2.message : eCanc2),
            })
          }
          continue
        }
        // rejeitada: não ocupou número, nada a cancelar.
        notasCanceladas.push({ tipo: tipo, numero: num, status: 'rejeitada_sem_efeito' })
      }
    } catch (eFila) {
      console.log('[CANCELAR-FAT-FILA-ERR]', String(eFila).slice(0, 160))
    }

    // Os campos fiscais da OS não podem continuar dizendo "autorizado" depois
    // do pedido de cancelamento — era isso que fazia a tela oferecer "Enviar
    // nota" de uma nota que o usuário acabou de cancelar.
    try {
      const osFinal = $app.findRecordById('orders', orderId)
      osFinal.set('fiscal_status', 'cancelamento_solicitado')
      $app.save(osFinal)
      order = osFinal
    } catch (_) {}

    console.log(
      '[CANCELAR-FATURAMENTO-OK]',
      JSON.stringify({
        os: codigoOs,
        motivo: motivo,
        devolver_estoque: devolverEstoque,
        notas: notasCanceladas.length,
        falhas: notasQueFalharam.length,
      }),
    )

    // Resumo em texto, para a tela dizer a verdade sobre cada nota em vez de
    // mostrar um "cancelado" genérico que pode não ser verdade ainda.
    let resumoNotas = 'Nenhuma nota na fila para cancelar.'
    if (notasCanceladas.length > 0) {
      const partes = []
      for (let i = 0; i < notasCanceladas.length; i++) {
        const n = notasCanceladas[i]
        partes.push((n.tipo === 'nfe' ? 'NF-e' : 'NFS-e') + ' ' + n.numero + ' — ' + n.status)
      }
      resumoNotas = partes.join('; ')
    }
    const avisoNotas =
      notasCanceladas.length > 0
        ? 'O cancelamento da nota e um PEDIDO: quem transmite para a SEFAZ e o worker. ' +
          'A nota so aparece como cancelada depois que a SEFAZ homologar.'
        : ''

    let msg = 'Faturamento da OS ' + codigoOs + ' cancelado. Titulos a receber cancelados. '
    msg +=
      devolverEstoque === false
        ? 'As pecas NAO voltaram ao estoque (o cliente levou).'
        : 'As pecas voltaram ao estoque e ficaram reservadas para esta OS.'
    if (notasCanceladas.length > 0) msg += ' Notas: ' + resumoNotas + '.'

    return e.json(200, {
      success: true,
      order: order,
      notas: notasCanceladas,
      notas_com_falha: notasQueFalharam,
      resumo_notas: resumoNotas,
      aviso_notas: avisoNotas,
      devolver_estoque: devolverEstoque,
      message: msg,
    })
  },
  $apis.requireAuth(),
)
