// Rotas do FRETE na OS — CIF (cobramos e repassamos a transportadora)
//
// AUTOR: Sistemas (28/12/2026). Decisao do dono no mesmo dia: "o frete CIF
// cobramos e repassamos para transportadora".
//
// Isso e o modo CIF do leiaute da NF-e: modFrete = 0 (frete por conta do
// remetente). O valor vai em vFrete, soma no total da nota e entra na base do
// ICMS — e pacifico em Sao Paulo (RC 33777/2026 e RC 23297/2021: frete cobrado
// em separado, realizado pelo remetente ou por sua conta e ordem, integra a
// base).
//
// O QUE ESTA ROTA NAO FAZ: nao emite, nao altera nota ja autorizada. Ela so
// grava a INTENCAO de frete na OS, para o faturamento levar `vFrete` e
// `modFrete` ao worker. Alterar frete de nota autorizada exige cancelamento
// (o leiaute nao permite), e e por isso que a rota recusa nesse caso.
//
// JSVM: tudo inline, uma rota por bloco.

routerAdd(
  'POST',
  '/backend/v1/orders/frete',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    if (!orderId) return e.json(400, { ok: false, error: 'order_id e obrigatorio' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (err) {
      return e.json(404, { ok: false, error: 'OS nao encontrada: ' + String(err) })
    }

    // Nota autorizada nao aceita frete novo: o XML esta fechado na SEFAZ.
    // Recusar aqui evita a mentira de "gravei" e a nota sair sem o frete.
    let autorizada = false
    try {
      const fila = $app.findRecordsByFilter(
        'fiscal_queue',
        'order = {:o} && status = "autorizada"',
        '',
        1,
        0,
        { o: orderId },
      )
      autorizada = !!fila && fila.length > 0
    } catch (_) {}
    if (autorizada) {
      return e.json(400, {
        ok: false,
        error:
          'Esta OS ja tem nota autorizada. Frete so entra em nota nova: cancele o faturamento ' +
          'e fature de novo com o frete.',
      })
    }

    const modo = String(req.modo || 'sem_frete').trim()
    if (['sem_frete', 'cif', 'fob'].indexOf(modo) === -1) {
      return e.json(400, { ok: false, error: 'modo invalido: sem_frete, cif ou fob' })
    }

    let valor = Number(req.valor || 0)
    if (isNaN(valor) || valor < 0) valor = 0
    valor = Math.round(valor * 100) / 100
    if (modo !== 'sem_frete' && valor <= 0) {
      return e.json(400, { ok: false, error: 'informe o valor do frete (maior que zero)' })
    }

    const transportadora = String(req.transportadora || '')
      .trim()
      .slice(0, 120)
    const observacao = String(req.observacao || '')
      .trim()
      .slice(0, 300)

    try {
      order.set('frete_modo', modo)
      order.set('frete_valor', modo === 'sem_frete' ? 0 : valor)
      order.set('frete_transportadora', modo === 'sem_frete' ? '' : transportadora)
      order.set('frete_observacao', observacao)
      $app.save(order)
    } catch (err) {
      return e.json(500, { ok: false, error: 'nao consegui gravar: ' + String(err) })
    }

    // O que o faturamento vai escrever no XML, dito em portugues claro para a
    // tela poder mostrar antes de faturar.
    let explica = 'Sem frete nesta OS.'
    if (modo === 'cif') {
      explica =
        'CIF: o frete de R$ ' +
        valor.toFixed(2).replace('.', ',') +
        ' e cobrado do cliente e soma no total da nota. modFrete 0, vFrete no item e no total.'
    } else if (modo === 'fob') {
      explica =
        'FOB: o cliente contrata e paga a transportadora. modFrete 1 e vFrete 0,00 — ' +
        'este valor nao entra na nota nem no total.'
    }

    console.log(
      '[OS-FRETE]',
      JSON.stringify({ os: order.getString('code'), modo: modo, valor: valor }),
    )
    return e.json(200, {
      ok: true,
      os: order.getString('code'),
      modo: modo,
      valor: modo === 'sem_frete' ? 0 : valor,
      transportadora: transportadora,
      explicacao: explica,
    })
  },
  $apis.requireAuth(),
)
