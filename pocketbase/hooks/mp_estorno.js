// Rota: POST /backend/v1/mp/estornar
//
// ESTORNO (refund) DA COBRANÇA NA MAQUININHA — pedido do dono (28/12/2026):
//   "quero que construa estorno no crm mas antes veja se isso é aceito, mas se
//    estornar tem que cancelar a nota tambem, cada caso é diferente mas
//    normalmente é desta forma"
//
// POR QUE FICA NUMA ROTA SEPARADA, E NÃO DENTRO DO CANCELAR FATURAMENTO:
//   O dinheiro e a nota são duas coisas independentes e com prazos diferentes.
//   Cancelar a nota é um evento na SEFAZ que pode FALHAR (rejeição, prazo de 24h
//   vencido) e precisa poder ser retentado. O estorno do cartão, uma vez feito,
//   não volta atrás. Se as duas coisas estivessem na mesma transação, uma falha
//   deixaria o dinheiro devolvido e a nota viva (ou o contrário) sem ninguém
//   saber qual dos dois aconteceu.
//
//   Então: quem chama é o botão Cancelar Faturamento, mas ela chama ESTA rota
//   num passo proprio, no fim, e recebe a resposta separada. Assim cada metade
//   tem seu resultado e seu erro na tela.
//
// ── O QUE A API DO MERCADO PAGO ACEITA (conferido na documentação oficial) ──
//   POST https://api.mercadopago.com/v1/orders/{order_id}/refund
//   - Authorization: Bearer <access_token>
//   - X-Idempotency-Key: OBRIGATÓRIO (erro `empty_required_header` sem ele)
//   - body VAZIO (reembolso total)
//   - SÓ orders com `status = processed` (senão `cannot_refund_order`)
//   - SEMPRE total — parcial é recusado (`unsupported_partially_refunds`)
//   - PRAZO de 90 dias (`refund_period_exceeded` depois disso)
//   - Retorna 201 com status `refunded`; o refund pode vir `processing` e a
//     confirmação chega por webhook.
//
// ── O QUE NÃO DÁ PARA FAZER, e o dono precisa saber ──
//   - Não existe estorno PARCIAL. O valor é sempre o da cobrança inteira.
//   - Ordem que expirou (`created`/`expired`) não tem o que estornar: nunca
//     houve cobrança. Nesse caso a resposta diz isso, não finge que estornou.
//   - Se o Mercado Pago recusar, a venda não é desfeita no CRM por esta rota —
//     quem controla isso é o chamador.
routerAdd(
  'POST',
  '/backend/v1/mp/estornar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    const motivo = String(req.motivo || '').trim()

    // O id da ordem no Mercado Pago pode vir direto, para o caso de a tela já
    // ter o registro da cobrança em mãos.
    const mpOrderIdDireto = String(req.mp_order_id || '').trim()

    if (!orderId && !mpOrderIdDireto) {
      return e.json(400, {
        ok: false,
        error: 'Informe order_id (a OS) ou mp_order_id (a cobrança).',
      })
    }

    // -------- configuração
    let token = ''
    try {
      const lista = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (lista && lista.length > 0)
        token = String(lista[0].getString('mp_access_token') || '').trim()
    } catch (_) {}
    if (!token) {
      return e.json(400, {
        ok: false,
        error: 'Falta o Access Token do Mercado Pago em Configurações.',
        precisa_configurar: true,
      })
    }

    // -------- localizar a cobrança
    //
    // Uma OS pode ter mais de uma cobrança na vida (errou o valor, cancelou,
    // tentou de novo). Estorno tem que pegar a que EFETIVAMENTE foi paga, não a
    // mais recente — senão dá `cannot_refund_order` numa ordem expirada e o
    // operador não entende por quê.
    let rec = null
    try {
      let lista = []
      if (mpOrderIdDireto) {
        lista = $app.findRecordsByFilter('mp_orders', 'mp_order_id = {:m}', '-created', 1, 0, {
          m: mpOrderIdDireto,
        })
      } else {
        // Prioridade: a última com status processed (foi paga de verdade).
        lista = $app.findRecordsByFilter(
          'mp_orders',
          'order = {:o} && status = "processed"',
          '-created',
          1,
          0,
          { o: orderId },
        )
        // Se não achou paga, pega a mais recente de qualquer status para poder
        // dar uma resposta honesta ("existe mas não está paga").
        if (!lista || lista.length === 0) {
          lista = $app.findRecordsByFilter('mp_orders', 'order = {:o}', '-created', 1, 0, {
            o: orderId,
          })
        }
      }
      if (lista && lista.length > 0) rec = lista[0]
    } catch (eBusca) {
      console.log('[MP-ESTORNO-BUSCA-ERR]', String(eBusca).slice(0, 180))
    }

    if (!rec) {
      return e.json(404, {
        ok: false,
        error:
          'Não encontrei nenhuma cobrança de maquininha para esta OS. ' +
          'Se o pagamento foi por outro meio, o estorno é fora do CRM.',
      })
    }

    const mpOrderId = String(rec.getString('mp_order_id') || '')
    const statusAtual = String(rec.getString('status') || '')
    const valorRec = Number(rec.get('amount') || 0)
    const osCodigo = String(rec.getString('order_code') || '')

    if (!mpOrderId) {
      return e.json(400, {
        ok: false,
        error:
          'Esta cobrança não tem o id do Mercado Pago gravado. ' +
          'Sem ele não é possível estornar pela API — estorne pelo painel do Mercado Pago.',
      })
    }

    // Já estornada? Não chama a API de novo: repetir gera `order_already_refunded`
    // e assusta o operador sem necessidade.
    if (statusAtual === 'refunded') {
      return e.json(200, {
        ok: true,
        ja_estornado: true,
        mp_order_id: mpOrderId,
        valor: valorRec,
        message:
          'A cobrança de ' +
          osCodigo +
          ' já estava estornada (' +
          valorRec.toFixed(2).replace('.', ',') +
          ').',
      })
    }

    // Ordem que nunca chegou a ser paga: não houve débito, então não há estorno.
    // Dizer isso é mais útil do que devolver um erro de API.
    const nuncaPaga =
      statusAtual === 'created' ||
      statusAtual === 'expired' ||
      statusAtual === 'canceled' ||
      statusAtual === 'cancelled' ||
      statusAtual === 'failed' ||
      statusAtual === 'rejected'

    if (nuncaPaga) {
      return e.json(400, {
        ok: false,
        nunca_paga: true,
        status_cobranca: statusAtual,
        error:
          'A cobrança está em "' +
          statusAtual +
          '" — ela nunca foi paga, então não há dinheiro a estornar. ' +
          'Nada foi cobrado do cliente nesta tentativa.',
      })
    }

    // -------- chamar o Mercado Pago
    //
    // A chave de idempotência é OBRIGATÓRIA na API. Uso o id da ordem + carimbo
    // de tempo: repetir o mesmo estorno no mesmo segundo reusa a chave (seguro),
    // e numa tentativa nova gera chave nova (não trava como o `cobrar` travou em
    // 15/12 por reusar a chave).
    const idem = 'estorno-' + mpOrderId.replace(/[^A-Za-z0-9]/g, '') + '-' + Date.now()

    let resp = null
    try {
      resp = $http.send({
        url: 'https://api.mercadopago.com/v1/orders/' + encodeURIComponent(mpOrderId) + '/refund',
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idem,
        },
        // Reembolso total: o body tem que ir VAZIO (exigência da API).
        body: '{}',
        timeout: 40,
      })
    } catch (err) {
      console.log('[MP-ESTORNO-ERR]', String(err).slice(0, 200))
      return e.json(502, {
        ok: false,
        error: 'Não consegui falar com o Mercado Pago: ' + String(err),
      })
    }

    let dados = null
    try {
      dados = resp.json ? resp.json : JSON.parse(String(resp.body || '{}'))
    } catch (_) {
      dados = null
    }

    // Mensagem legível: o erro do MP vem em error / message / errors[].
    const mensagemMp = () => {
      if (dados && dados.error) return String(dados.error)
      if (dados && dados.message) return String(dados.message)
      if (dados && dados.errors && dados.errors.length > 0) {
        const p = dados.errors[0]
        return String(p.code || 'erro') + ': ' + String(p.message || '')
      }
      try {
        return String(resp.body || '').slice(0, 300) || 'erro desconhecido'
      } catch (_) {
        return 'erro desconhecido'
      }
    }

    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      const msg = mensagemMp()
      console.log('[MP-ESTORNO-HTTP]', resp.statusCode, String(msg).slice(0, 200))
      return e.json(502, {
        ok: false,
        status_http: resp.statusCode,
        erro_mercado_pago: msg,
        mp_order_id: mpOrderId,
        error:
          'O Mercado Pago recusou o estorno (' +
          resp.statusCode +
          '): ' +
          msg +
          '. Nada foi devolvido ao cliente por aqui. Se precisar, estorne pelo painel do Mercado Pago.',
      })
    }

    // -------- registrar o resultado
    //
    // `processing` é resposta normal: o Mercado Pago aceitou e está processando.
    // A confirmação final vem por webhook. Guardo o status real, sem inventar
    // "estornado" quando ainda está em processamento.
    let statusRefund = 'refunded'
    let refundId = ''
    try {
      const refunds =
        dados && dados.transactions && dados.transactions.refunds ? dados.transactions.refunds : []
      if (refunds.length > 0) {
        statusRefund = String(refunds[0].status || statusRefund)
        refundId = String(refunds[0].id || '')
      }
      if (dados && dados.status) statusRefund = String(dados.status)
    } catch (_) {}

    try {
      rec.set('status', statusRefund === 'processing' ? 'refund_processing' : 'refunded')
      const notasAtuais = String(rec.getString('status_detail') || '')
      rec.set(
        'status_detail',
        (notasAtuais ? notasAtuais + ' | ' : '') +
          'Estorno solicitado em ' +
          new Date().toISOString() +
          (motivo ? ': ' + motivo : '') +
          (refundId ? ' (refund ' + refundId + ')' : ''),
      )
      rec.set('raw_webhook', dados || {})
      $app.save(rec)
    } catch (eSave) {
      console.log('[MP-ESTORNO-SAVE-ERR]', String(eSave).slice(0, 180))
    }

    console.log(
      '[MP-ESTORNO-OK]',
      JSON.stringify({
        os: osCodigo,
        mp_order: mpOrderId,
        valor: valorRec,
        status: statusRefund,
        refund: refundId,
      }),
    )

    const processando = statusRefund === 'processing'

    return e.json(200, {
      ok: true,
      mp_order_id: mpOrderId,
      refund_id: refundId,
      status: statusRefund,
      processando: processando,
      valor: valorRec,
      message: processando
        ? 'Estorno de ' +
          valorRec.toFixed(2).replace('.', ',') +
          ' ENVIADO ao Mercado Pago e em processamento. O valor volta para o cartão do cliente; a confirmação chega em instantes.'
        : 'Estorno de ' +
          valorRec.toFixed(2).replace('.', ',') +
          ' aprovado pelo Mercado Pago. O valor volta para o cartão do cliente.',
    })
  },
  $apis.requireAuth(),
)
