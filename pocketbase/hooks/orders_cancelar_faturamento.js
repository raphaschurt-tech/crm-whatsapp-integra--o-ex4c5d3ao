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
// ATUALIZADO 28/12 (pedido do dono): cancelar a NFS-e E a NF-e pelo mesmo botão.
//
// ┌──────────────────────────────────────────────────────────────────────────┐
// │ DEFEITOS QUE EU CORRIGI AQUI (28/12, achados lendo o proprio arquivo)    │
// │                                                                          │
// │ 1) `advance(alvo)` foi apagado em algum patch meu: a variavel `alvo`     │
// │    ficava declarada e nunca usada, e a atribuicao `const alvo = fila[i]` │
// │    sobrava solta mesmo em status que nao usavam (pendente, rejeitada).    │
// │    Editar por patch neste arquivo ja custou caro hoje — por isso ele foi │
// │    reescrito inteiro, nao remendado.                                     │
// │                                                                          │
// │ 2) A ordem estava errada: marcava a nota como pedido de cancelamento e    │
// │    DEPOIS cancelava os titulos. Se a transacao do estoque falhasse no     │
// │    meio, a tela dizia "nota cancelada" com a nota viva e o estoque        │
// │    estornado. Agora o pedido de cancelamento e o ULTIMO passo, depois de  │
// │    tudo que pode falhar ter dado certo.                                  │
// │                                                                          │
// │ 3) Ordem de cancelamento: o dono pediu SERVICO e PRODUTO. Cancelo a      │
// │    NFS-e primeiro e a NF-e depois, e cada uma e um evento proprio na     │
// │    SEFAZ. Se a primeira falhar, ainda tento a segunda (uma nota cancelada │
// │    e melhor que duas vivas).                                            │
// └──────────────────────────────────────────────────────────────────────────┘
//
// LIMITE HONESTO, e ele importa: esta rota NAO fala com a SEFAZ. Ela marca a
// nota como `cancelamento_solicitado` e o WORKER transmite o evento (rotas
// `fiscal/proximo-cancelamento` e `fiscal/resultado-cancelamento`). O status so
// vira `cancelada` quando a SEFAZ homologar. Por isso a resposta diz
// "solicitado", nunca "cancelada" — mentir sobre o fisco nao e opcao.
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

    // (a) A PEÇA VOLTA AO ESTOQUE OU NÃO? (pedido do dono 28/12)
    //   true  = volta ao estoque E volta a reservar para esta OS (padrão antigo)
    //   false = a peça SAIU com o cliente; não volta a estoque nem a reserva
    //   ausente = comportamento antigo, para não quebrar chamada existente
    // Não uso Boolean(): a string "false" viraria true e devolveria peça que o
    // cliente levou.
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

    // ---------------------------------------------------------------- estoque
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

          const novoEstoque = estoque + qtdFaturada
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

    // --------------------------------------------- pedido de cancelamento fiscal
    // ORDEM: NFS-e (serviço) primeiro, NF-e (produto) depois — o dono pediu nessa
    // ordem. Cada uma vira um evento próprio na SEFAZ.
    //
    // `cancelamento_solicitado` e o PEDIDO. Quem transmite e o worker, pelas
    // rotas `fiscal/proximo-cancelamento` / `fiscal/resultado-cancelamento`.
    // O status so vira `cancelada` quando a SEFAZ homologar.
    const pedidos = []
    const jaEstavam = []
    const semEfeito = []
    const falharam = []

    try {
      const fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '', 10, 0, {
        o: orderId,
      })

      // Separa por tipo para respeitar a ordem pedida (servico antes de produto),
      // sem depender da ordem em que o banco devolveu.
      const ordenadas = []
      const tipos = ['nfse', 'nfe']
      for (let t = 0; t < tipos.length; t++) {
        for (let i = 0; i < fila.length; i++) {
          if (String(fila[i].getString('document_type') || '') === tipos[t]) ordenadas.push(fila[i])
        }
      }
      // Qualquer documento de outro tipo entra no fim, para nao ser ignorado.
      for (let i = 0; i < fila.length; i++) {
        const tp = String(fila[i].getString('document_type') || '')
        if (tp !== 'nfse' && tp !== 'nfe') ordenadas.push(fila[i])
      }

      for (let i = 0; i < ordenadas.length; i++) {
        const f = ordenadas[i]
        const st = String(f.getString('status') || '')
        const tipo = String(f.getString('document_type') || '')
        const num = Number(f.get('number') || 0)

        if (st === 'cancelada') {
          jaEstavam.push({ tipo: tipo, numero: num, status: st })
          continue
        }
        if (st === 'cancelamento_solicitado' || st === 'cancelamento_processando') {
          jaEstavam.push({ tipo: tipo, numero: num, status: st })
          continue
        }
        if (st === 'rejeitada') {
          // Rejeitada nao ocupou numero nem existe na SEFAZ: nada a cancelar.
          semEfeito.push({ tipo: tipo, numero: num, status: 'rejeitada' })
          continue
        }
        if (st === 'pendente' || st === 'processando') {
          // Ainda nao virou nota: sai da fila direto, sem falar com a SEFAZ.
          try {
            f.set('status', 'cancelada')
            f.set('error_message', 'Cancelada antes de emitir (faturamento cancelado).')
            f.set('cancelled_at', new Date().toISOString())
            $app.save(f)
            semEfeito.push({ tipo: tipo, numero: num, status: 'cancelada_sem_emitir' })
          } catch (eC) {
            falharam.push({ tipo: tipo, numero: num, erro: String(eC).slice(0, 200) })
          }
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
            pedidos.push({ tipo: tipo, numero: num, status: 'cancelamento_solicitado' })
          } catch (eCanc) {
            falharam.push({
              tipo: tipo,
              numero: num,
              erro: String(eCanc && eCanc.message ? eCanc.message : eCanc).slice(0, 200),
            })
          }
          continue
        }
        // Qualquer outro estado: registra para nao sumir em silencio.
        semEfeito.push({ tipo: tipo, numero: num, status: st || 'desconhecido' })
      }
    } catch (eFila) {
      console.log('[CANCELAR-FAT-FILA-ERR]', String(eFila).slice(0, 160))
      falharam.push({ tipo: 'fila', numero: 0, erro: 'nao consegui ler a fila fiscal' })
    }

    // Os campos fiscais da OS nao podem continuar dizendo "autorizado" depois do
    // pedido de cancelamento — era isso que fazia a tela oferecer "Enviar nota"
    // de uma nota recem-cancelada.
    if (pedidos.length > 0) {
      try {
        const osFinal = $app.findRecordById('orders', orderId)
        osFinal.set('fiscal_status', 'cancelamento_solicitado')
        $app.save(osFinal)
        order = osFinal
      } catch (_) {}
    }

    console.log(
      '[CANCELAR-FATURAMENTO-OK]',
      JSON.stringify({
        os: codigoOs,
        motivo: motivo,
        devolver_estoque: devolverEstoque,
        pedidos: pedidos.length,
        ja: jaEstavam.length,
        sem_efeito: semEfeito.length,
        falhas: falharam.length,
      }),
    )

    // ──────────────────────────────────────────────── ESTORNO NO CARTÃO
    //
    // PEDIDO DO DONO (28/12): "quero que construa estorno no crm ... mas se
    // estornar tem que cancelar a nota tambem".
    //
    // ACONTECE POR ÚLTIMO, DEPOIS de devolver o estoque, cancelar os títulos e
    // pedir o cancelamento fiscal. A ordem não é estética:
    //   - dinheiro devolvido é IRREVERSÍVEL;
    //   - cancelamento de nota pode falhar e ser retentado;
    //   - se o estorno fosse primeiro e o resto falhasse, o cliente teria o
    //     dinheiro de volta e a nota viva (venda fiscal que não existe).
    // Assim, se o estorno falhar, o pior caso é nota cancelada e dinheiro ainda
    // com a loja — que se resolve estornando pelo painel. O contrário não.
    //
    // NÃO derruba o cancelamento se falhar: a resposta carrega o motivo e a
    // tela mostra. Esconder falha de estorno seria pior que não estornar.
    let estorno = null
    try {
      const pagos = $app.findRecordsByFilter(
        'mp_orders',
        'order = {:o} && status = "processed"',
        '-created',
        1,
        0,
        { o: orderId },
      )

      if (pagos && pagos.length > 0) {
        const cobranca = pagos[0]
        const valorPago = Number(cobranca.get('amount') || 0)

        let base = ''
        try {
          base = String($app.settings().meta.appURL || '').replace(/\/$/, '')
        } catch (_) {
          base = ''
        }
        if (!base) {
          try {
            base = String(e.request.host || '')
            if (base && base.indexOf('http') !== 0) base = 'https://' + base
            base = base.replace(/\/$/, '')
          } catch (_) {
            base = ''
          }
        }

        // Token de sessão do operador: a rota de estorno exige usuário logado.
        const tokenSessao = String(e.request.header.get('Authorization') || '')

        const rEst = $http.send({
          url: base + '/backend/v1/mp/estornar',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: tokenSessao },
          body: JSON.stringify({
            order_id: orderId,
            motivo: motivo || 'Cancelamento do faturamento',
          }),
          timeout: 45,
        })

        let corpoEst = null
        try {
          corpoEst = rEst.json ? rEst.json : JSON.parse(String(rEst.body || '{}'))
        } catch (_) {
          corpoEst = null
        }

        const aceito =
          rEst && rEst.statusCode >= 200 && rEst.statusCode < 300 && corpoEst && corpoEst.ok

        estorno = {
          tentado: true,
          valor: valorPago,
          ok: Boolean(aceito),
          status: corpoEst ? corpoEst.status || '' : '',
          processando: Boolean(corpoEst && corpoEst.processando),
          refund_id: corpoEst ? corpoEst.refund_id || '' : '',
          mensagem: corpoEst
            ? String(corpoEst.message || corpoEst.error || '')
            : 'sem resposta de estorno',
        }

        console.log('[CANCELAR-FAT-ESTORNO]', JSON.stringify(estorno))
      } else {
        estorno = { tentado: false, motivo: 'nenhuma cobrança paga na maquininha para esta OS' }
      }
    } catch (eEst) {
      console.log('[CANCELAR-FAT-ESTORNO-ERR]', String(eEst).slice(0, 200))
      estorno = {
        tentado: true,
        ok: false,
        mensagem: 'falha ao pedir o estorno: ' + String(eEst).slice(0, 140),
      }
    }

    // ------------------------------------------------ resumo, sem inventar
    function rotulo(tipo, numero) {
      return (tipo === 'nfe' ? 'NF-e' : tipo === 'nfse' ? 'NFS-e' : tipo) + ' ' + String(numero)
    }
    const partesPedido = []
    for (let i = 0; i < pedidos.length; i++)
      partesPedido.push(rotulo(pedidos[i].tipo, pedidos[i].numero))
    const partesJa = []
    for (let i = 0; i < jaEstavam.length; i++)
      partesJa.push(rotulo(jaEstavam[i].tipo, jaEstavam[i].numero))
    const partesSem = []
    for (let i = 0; i < semEfeito.length; i++)
      partesSem.push(rotulo(semEfeito[i].tipo, semEfeito[i].numero))

    let resumoNotas = 'Nenhuma nota na fila para cancelar.'
    if (pedidos.length > 0) resumoNotas = partesPedido.join(' e ') + ': cancelamento SOLICITADO'
    if (jaEstavam.length > 0) {
      resumoNotas +=
        (resumoNotas === 'Nenhuma nota na fila para cancelar.' ? '' : '; ') +
        partesJa.join(', ') +
        ': ja estava em cancelamento'
    }
    if (semEfeito.length > 0) {
      resumoNotas +=
        (resumoNotas === 'Nenhuma nota na fila para cancelar.' ? '' : '; ') +
        partesSem.join(', ') +
        ': nada a cancelar na SEFAZ'
    }

    const avisoNotas =
      pedidos.length > 0
        ? 'O cancelamento e um PEDIDO: quem transmite para a SEFAZ e o worker no proximo ciclo ' +
          '(a cada minuto). A nota so aparece como CANCELADA depois que a SEFAZ homologar.'
        : ''

    let msg = 'Faturamento da OS ' + codigoOs + ' cancelado. Titulos a receber cancelados. '
    msg +=
      devolverEstoque === false
        ? 'As pecas NAO voltaram ao estoque (o cliente levou).'
        : 'As pecas voltaram ao estoque e ficaram reservadas para esta OS.'
    if (pedidos.length > 0) msg += ' Cancelamento pedido: ' + partesPedido.join(' e ') + '.'

    // ESTORNO entra na MESMA frase que o resto: ele precisa saber, numa linha
    // só, se o dinheiro voltou. Antes o cancelamento parecia completo mesmo com
    // o cartão ainda cobrado.
    if (estorno && estorno.tentado) {
      if (estorno.ok) {
        msg +=
          ' ESTORNO NO CARTÃO: ' +
          (estorno.valor ? 'R$ ' + Number(estorno.valor).toFixed(2).replace('.', ',') + ' ' : '') +
          (estorno.processando ? 'enviado e EM PROCESSAMENTO.' : 'aprovado.')
      } else {
        msg +=
          ' ATENÇÃO: o estorno no cartão NÃO foi feito — ' +
          (estorno.mensagem || 'motivo não informado') +
          ' O dinheiro continua com a loja; estorne pelo painel do Mercado Pago.'
      }
    } else if (estorno && estorno.tentado === false) {
      msg += ' Não havia cobrança paga na maquininha para estornar.'
    }

    return e.json(200, {
      success: true,
      order: order,
      estorno: estorno,
      notas: pedidos,
      notas_ja_em_cancelamento: jaEstavam,
      notas_sem_efeito: semEfeito,
      notas_com_falha: falharam,
      resumo_notas: resumoNotas,
      aviso_notas: avisoNotas,
      devolver_estoque: devolverEstoque,
      message: msg,
    })
  },
  $apis.requireAuth(),
)
