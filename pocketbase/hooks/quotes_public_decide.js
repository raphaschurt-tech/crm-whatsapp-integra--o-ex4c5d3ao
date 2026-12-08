// Rota PUBLICA: POST /backend/v1/quotes/aprovar/{token}
//
// PEDIDO DO RAPHAEL (06/12/2026, voz):
//   "o cliente aprovou... ai manda sozinho a OS, que a OS imprime."
//   "ele coloca a forma de pagamento no orcamento e no final la o botao aprovar."
//   "botao dizendo 'definir depois e aprovar', porque as vezes o cliente nao sabe
//    como vai pagar naquele momento."
//   "nao e todos os clientes que e boleto" e "dependendo do valor, disponibiliza
//    quantidades de boleto separado".
//
// SEM LOGIN: o token do orcamento e a credencial.
// Esta rota grava APENAS a decisao do cliente. Ela NAO marca nada como pago.
routerAdd('POST', '/backend/v1/quotes/aprovar/{token}', (e) => {
  let body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {
    body = {}
  }

  const token = String(e.request.pathValue('token') || '').trim()
  if (!token || token.length < 8) {
    return e.json(400, { ok: false, error: 'Link invalido.' })
  }

  let quote = null
  try {
    const found = $app.findRecordsByFilter('quotes', 'payment_token = {:t}', '-created', 1, 0, {
      t: token,
    })
    if (found && found.length > 0) quote = found[0]
  } catch (err) {
    return e.json(500, { ok: false, error: 'Falha ao localizar o orcamento.' })
  }
  if (!quote) {
    return e.json(404, { ok: false, error: 'Orcamento nao encontrado. Peca um link novo.' })
  }

  const acao = String(body.acao || '')
    .toLowerCase()
    .trim()
  if (acao !== 'aprovar' && acao !== 'recusar') {
    return e.json(400, { ok: false, error: 'Informe acao aprovar ou recusar.' })
  }

  const statusAtual = String(quote.getString('status') || '')
    .toLowerCase()
    .trim()
  const jaAprovado = String(quote.getString('approved_at') || '').length > 0
  const jaPago = statusAtual === 'pago'

  if (acao === 'aprovar' && (jaAprovado || jaPago)) {
    return e.json(200, {
      ok: true,
      ja_estava: true,
      status: statusAtual,
      message: 'Este orcamento ja estava aprovado.',
      quote_number: quote.getString('number'),
    })
  }
  if (acao === 'recusar' && statusAtual === 'rejeitado') {
    return e.json(200, { ok: true, ja_estava: true, status: 'rejeitado' })
  }
  if (jaPago) {
    return e.json(400, {
      ok: false,
      error: 'Este orcamento ja esta pago - fale com a RPA para qualquer alteracao.',
    })
  }

  const customerId = quote.getString('customer')
  const numero = quote.getString('number') || ''
  const valorTotal = Number(quote.get('total') || 0)

  let nomeCliente = 'Cliente'
  if (customerId) {
    try {
      const c = $app.findRecordById('customers', customerId)
      nomeCliente = c.getString('name') || c.getString('nome_fantasia') || 'Cliente'
    } catch (_) {}
  }

  // ⛔ TRAVA (07/12/2026) — orcamento SEM ITEM nao aprova.
  // Caso do Pedro (ORC-2026-0035): o orcamento foi salvo sem item, o cliente
  // aprovou "nada" e a OS nao abriu. Aqui a aprovacao e recusada na porta, com
  // aviso imediato no WhatsApp do Raphael — ele descobre na hora, nao no fim.
  let qtdItens = 0
  try {
    const itensDoOrcamento = $app.findRecordsByFilter('quote_items', 'quote = {:q}', '', 1, 0, {
      q: quote.id,
    })
    qtdItens = itensDoOrcamento ? itensDoOrcamento.length : 0
  } catch (_) {
    qtdItens = 0
  }
  if (acao === 'aprovar' && qtdItens === 0) {
    try {
      let inst = ''
      let tk = ''
      let ct = ''
      const cfgs = $app.findRecordsByFilter(
        'settings',
        "zapi_instance_id != '' && zapi_token != ''",
        '-created',
        1,
        0,
      )
      if (cfgs && cfgs.length > 0) {
        inst = String(cfgs[0].getString('zapi_instance_id') || '')
        tk = String(cfgs[0].getString('zapi_token') || '')
        ct = String(cfgs[0].getString('zapi_client_token') || '')
      }
      if (inst && tk) {
        const texto =
          'APROVACAO BLOQUEADA - orcamento sem item\n\n' +
          'Cliente: ' +
          nomeCliente +
          '\n' +
          'Orcamento: ' +
          numero +
          '\n' +
          'Valor: R$ ' +
          valorTotal.toFixed(2).replace('.', ',') +
          '\n\n' +
          'O cliente clicou em APROVAR, mas este orcamento nao tem nenhum item.\n' +
          'A OS NAO foi aberta. Monte o orcamento de novo com os itens e mande o link.'
        $http.send({
          url: 'https://api.z-api.io/instances/' + inst + '/token/' + tk + '/send-text',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Client-Token': ct },
          body: JSON.stringify({ phone: '5511947518805', message: texto }),
          timeout: 20,
        })
      }
    } catch (_) {}
    console.log(
      '[QUOTE-APROVADO-SEM-ITEM]',
      JSON.stringify({ orcamento: numero, cliente: nomeCliente }),
    )
    return e.json(400, {
      ok: false,
      error:
        'Este orçamento está sem itens — a RPA já foi avisada e vai montar de novo com você. Nada foi cobrado e nenhuma OS foi aberta.',
    })
  }

  // ------------------------------------------------------------- RECUSAR
  if (acao === 'recusar') {
    quote.set('status', 'rejeitado')
    quote.set('rejected_at', new Date().toISOString())
    quote.set('rejection_reason', String(body.motivo || '').slice(0, 500))
    $app.save(quote)

    try {
      let inst = ''
      let tk = ''
      let ct = ''
      const cfgs = $app.findRecordsByFilter(
        'settings',
        "zapi_instance_id != '' && zapi_token != ''",
        '-created',
        1,
        0,
      )
      if (cfgs && cfgs.length > 0) {
        inst = String(cfgs[0].getString('zapi_instance_id') || '')
        tk = String(cfgs[0].getString('zapi_token') || '')
        ct = String(cfgs[0].getString('zapi_client_token') || '')
      }
      if (inst && tk) {
        const motivo = String(body.motivo || '').trim()
        let texto = 'ORCAMENTO RECUSADO pelo link\n\n'
        texto += 'Cliente: ' + nomeCliente + '\n'
        texto += 'Orcamento: ' + numero + '\n'
        texto += 'Valor: R$ ' + valorTotal.toFixed(2).replace('.', ',')
        if (motivo) texto += '\n\nMotivo que ele escreveu: ' + motivo
        $http.send({
          url: 'https://api.z-api.io/instances/' + inst + '/token/' + tk + '/send-text',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Client-Token': ct },
          body: JSON.stringify({ phone: '5511947518805', message: texto }),
          timeout: 20,
        })
      }
    } catch (_) {}

    console.log('[QUOTE-RECUSADO-LINK]', JSON.stringify({ orcamento: numero }))
    return e.json(200, {
      ok: true,
      status: 'rejeitado',
      message: 'Registramos a recusa. Obrigado pelo retorno.',
    })
  }

  // ------------------------------------------------------------- APROVAR
  const definirDepois = Boolean(body.definir_depois)
  let forma = String(body.forma_pagamento || '')
    .toLowerCase()
    .trim()
  let parcelas = parseInt(body.parcelas || 0, 10)
  if (!parcelas || parcelas < 1) parcelas = 1

  const permitidas = ['pix', 'dinheiro', 'debito', 'credito', 'credito_parcelado', 'boleto']
  if (!definirDepois && permitidas.indexOf(forma) < 0) {
    return e.json(400, {
      ok: false,
      error: 'Escolha a forma de pagamento ou marque definir depois.',
    })
  }
  if (forma !== 'credito_parcelado' && forma !== 'boleto') parcelas = 1

  // boleto: os prazos vem da faixa escolhida na tela (ex.: [7] ou [14,28])
  const prazosBoleto = []
  if (forma === 'boleto' && body.boleto_prazos && body.boleto_prazos.length) {
    for (let i = 0; i < body.boleto_prazos.length; i++) {
      const n = parseInt(body.boleto_prazos[i], 10)
      if (!isNaN(n) && n > 0 && n <= 120) prazosBoleto.push(n)
    }
  }
  if (forma === 'boleto') parcelas = prazosBoleto.length > 0 ? prazosBoleto.length : 1

  quote.set('status', 'aprovado')
  quote.set('approved_at', new Date().toISOString())
  quote.set('approved_how', 'link')
  quote.set('define_later', definirDepois)
  if (!definirDepois) {
    quote.set('payment_method', forma)
    quote.set('installments', parcelas)
  }
  quote.set('rejected_at', null)
  quote.set('rejection_reason', '')
  $app.save(quote)

  console.log(
    '[QUOTE-APROVADO-LINK]',
    JSON.stringify({
      orcamento: numero,
      forma: definirDepois ? 'definir_depois' : forma,
      parcelas: parcelas,
      prazos: prazosBoleto,
    }),
  )

  // -------- abrir (ou atualizar) a OS agora --------
  let orderCode = ''
  let jaExistia = false
  try {
    $app.runInTransaction((txApp) => {
      const existentes = txApp.findRecordsByFilter(
        'orders',
        "quote_id = {:qid} && commercial_status != 'cancelado'",
        '-created',
        1,
        0,
        { qid: quote.id },
      )
      if (existentes && existentes.length > 0) {
        // A OS ja existe: a forma escolhida agora precisa entrar nela, senao o
        // "avisar pronto" nao sabe o que cobrar.
        const ja = existentes[0]
        orderCode = ja.getString('code')
        jaExistia = true
        if (!definirDepois && forma) {
          ja.set('payment_method', forma)
          ja.set('installments', parcelas > 1 ? parcelas : 0)
          if (forma === 'boleto' && prazosBoleto.length > 0) {
            ja.set('boleto_terms', prazosBoleto.join('/'))
            ja.set('boleto_term_days', prazosBoleto[0])
          }
          txApp.save(ja)
        }
        return
      }

      const quoteItems = txApp.findRecordsByFilter(
        'quote_items',
        'quote = {:qid}',
        'created',
        200,
        0,
        { qid: quote.id },
      )
      if (!quoteItems || quoteItems.length === 0) return

      let proximo = 1
      try {
        const ultima = txApp.findRecordsByFilter('orders', "code != ''", '-created', 1, 0)
        if (ultima && ultima.length > 0) {
          const m = ultima[0].getString('code').match(/PED-(\d+)/i)
          if (m && m[1]) proximo = parseInt(m[1], 10) + 1
        }
      } catch (_) {}
      const orderCodeNovo = 'PED-' + ('0000' + proximo).slice(-4)

      const ordersCol = txApp.findCollectionByNameOrId('orders')
      const order = new Record(ordersCol)
      order.set('code', orderCodeNovo)
      order.set('quote_id', quote.id)
      order.set('client_name', nomeCliente)
      order.set('total', valorTotal)
      order.set('financial_status', 'pendente')
      order.set('commercial_status', 'aberto')
      order.set('print_token', Date.now().toString(36) + Math.random().toString(36).slice(2, 8))
      if (customerId) order.set('customer_id', customerId)

      const obs = String(quote.getString('notes') || '')
      if (obs) order.set('notes', obs)
      if (!definirDepois && forma) order.set('payment_method', forma)
      if (!definirDepois && parcelas > 1) order.set('installments', parcelas)
      if (forma === 'boleto' && prazosBoleto.length > 0) {
        order.set('boleto_terms', prazosBoleto.join('/'))
        order.set('boleto_term_days', prazosBoleto[0])
      }

      const veiculo = String(quote.getString('vehicle') || '')
      const placa = String(quote.getString('vehicle_plate') || '')
      const km = Number(quote.get('vehicle_km') || 0)
      if (veiculo) order.set('vehicle', veiculo.slice(0, 200))
      if (placa) order.set('vehicle_plate', placa.slice(0, 10))
      if (km > 0) order.set('vehicle_km', km)
      txApp.save(order)

      const itensCol = txApp.findCollectionByNameOrId('order_items')
      for (let i = 0; i < quoteItems.length; i++) {
        const qi = quoteItems[i]
        const tipo = String(qi.getString('item_type') || 'produto') || 'produto'
        const qtd = Number(qi.get('quantity') || 1)
        const unitario = Number(qi.get('unit_price') || 0)
        const totalLinha = Number(qi.get('total') || qtd * unitario)

        if (tipo === 'servico') {
          let nomeSrv = String(qi.getString('service_description') || '')
          const sid = qi.getString('service')
          if (!nomeSrv && sid) {
            try {
              nomeSrv = txApp.findRecordById('services', sid).getString('name') || ''
            } catch (_) {}
          }
          if (!nomeSrv) nomeSrv = 'Servico'
          const oiS = new Record(itensCol)
          oiS.set('order_id', order.id)
          oiS.set('item_type', 'servico')
          oiS.set('name', nomeSrv)
          oiS.set('service_description', nomeSrv)
          oiS.set('unit_price', unitario)
          oiS.set('quantity_ordered', qtd)
          oiS.set('quantity_reserved', 0)
          oiS.set('line_total', totalLinha)
          if (sid) oiS.set('service', sid)
          txApp.save(oiS)
          continue
        }

        const pid = qi.getString('product')
        let sku = ''
        let nomeProd = 'Produto'
        let reservado = 0
        if (pid) {
          try {
            const pr = txApp.findRecordById('products', pid)
            sku = pr.getString('sku') || ''
            nomeProd = pr.getString('name') || 'Produto'
            // ⭐ REGRA DO RAPHAEL (08/12): reserva a quantidade CHEIA, mesmo com
            // estoque zero. Antes Math.min(qtd, disponivel) deixava a OS sem
            // reserva nenhuma quando faltava peca, e outro cliente levava.
            const reserv = Number(pr.get('reserved_quantity') || 0)
            reservado = qtd
            if (reservado > 0) {
              pr.set('reserved_quantity', reserv + reservado)
              txApp.save(pr)
              try {
                const smCol = txApp.findCollectionByNameOrId('stock_movements')
                const mov = new Record(smCol)
                mov.set('product_id', pid)
                mov.set('type', 'reserva')
                mov.set('quantity', reservado)
                mov.set('sku', sku)
                mov.set('product_name', nomeProd)
                mov.set('origin', 'os')
                mov.set('reference', orderCodeNovo)
                mov.set('order_code', orderCodeNovo)
                mov.set('balance_after', reserv + reservado)
                txApp.save(mov)
              } catch (_) {}
            }
          } catch (_) {}
        }

        const oi = new Record(itensCol)
        oi.set('order_id', order.id)
        oi.set('item_type', 'produto')
        oi.set('sku', sku)
        oi.set('name', nomeProd)
        oi.set('unit_price', unitario)
        oi.set('quantity_ordered', qtd)
        oi.set('quantity_reserved', reservado)
        oi.set('line_total', totalLinha)
        if (pid) oi.set('product_id', pid)
        txApp.save(oi)
      }

      orderCode = orderCodeNovo
    })
  } catch (txErr) {
    console.log('[QUOTE-APROVADO-OS-ERR]', String(txErr).slice(0, 200))
  }

  // -------- avisa o Raphael no WhatsApp do numero da empresa --------
  try {
    let inst = ''
    let tk = ''
    let ct = ''
    const cfgs = $app.findRecordsByFilter(
      'settings',
      "zapi_instance_id != '' && zapi_token != ''",
      '-created',
      1,
      0,
    )
    if (cfgs && cfgs.length > 0) {
      inst = String(cfgs[0].getString('zapi_instance_id') || '')
      tk = String(cfgs[0].getString('zapi_token') || '')
      ct = String(cfgs[0].getString('zapi_client_token') || '')
    }

    let rotuloForma = 'definir na retirada'
    if (!definirDepois) {
      if (forma === 'credito_parcelado') rotuloForma = 'credito ' + parcelas + 'x'
      else if (forma === 'boleto')
        rotuloForma =
          'boleto ' + (prazosBoleto.length ? prazosBoleto.join('/') + ' dias' : parcelas + 'x')
      else rotuloForma = forma
    }

    if (inst && tk) {
      let texto = 'ORCAMENTO APROVADO pelo link\n\n'
      texto += 'Cliente: ' + nomeCliente + '\n'
      texto += 'Orcamento: ' + numero + '\n'
      texto += 'Valor: R$ ' + valorTotal.toFixed(2).replace('.', ',') + '\n'
      texto += 'Pagamento: ' + rotuloForma + '\n'
      texto += 'OS: ' + (orderCode || '(nao abriu - veja o log)') + '\n\n'
      texto += orderCode ? 'A OS esta aberta e pronta para imprimir.' : 'A OS NAO abriu.'
      $http.send({
        url: 'https://api.z-api.io/instances/' + inst + '/token/' + tk + '/send-text',
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Client-Token': ct },
        body: JSON.stringify({ phone: '5511947518805', message: texto }),
        timeout: 20,
      })
    }
  } catch (_) {}

  return e.json(200, {
    ok: true,
    status: 'aprovado',
    os: orderCode,
    os_ja_existia: jaExistia,
    define_later: definirDepois,
    message: orderCode
      ? 'Aprovado! A OS ' + orderCode + ' ja foi aberta na RPA.'
      : 'Aprovado! A RPA vai abrir a OS e te chama no WhatsApp.',
  })
})
