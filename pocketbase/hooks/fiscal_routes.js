// Rotas do módulo fiscal — o CRM monta, o worker assina e transmite
//
// REGRA DO JSVM DO SKIP CLOUD: callback roda em pool de VM separado e NAO
// enxerga funcao nem variavel de topo. Por isso tudo aqui e inline — sem helper
// compartilhado, um alvo por arquivo.
//
// NUMERACAO (pedido dele 05/12): a ordem da nota nao pode ser perdida. O numero
// e DERIVADO do historico: max(base da SOU.IS + 1, maior numero nao-rejeitado na
// fila). Rejeitada nao ocupa numero; autorizada fixa.
//
// 29/12/2026 — STATUS "INCERTO": o /fiscal/resultado passou a aceitar
// `incerto`, que o worker manda quando a transmissao estoura timeout. Nesse
// caso a SEFAZ PODE ter autorizado a nota e o CRM nao sabe. Tratar como
// `rejeitada` (comportamento antigo) liberava faturar de novo e podia criar
// segunda nota para a mesma venda — foi o caso da NF-e 4084.
routerAdd(
  'POST',
  '/backend/v1/fiscal/definir-numeracao',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    // Trava de papel: numeracao fiscal e do dono. requireAuth deixa qualquer
    // usuario logado passar; aqui exige admin.
    let papel = ''
    try {
      papel = String(e.auth.getString('role') || '')
    } catch (_) {
      papel = ''
    }
    if (!e.hasSuperuserAuth() && papel !== 'admin')
      return e.json(403, { ok: false, error: 'somente admin define a numeracao fiscal' })

    const listaCfg = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (!listaCfg || listaCfg.length === 0)
      return e.json(400, { ok: false, error: 'settings vazio' })
    const st = listaCfg[0]

    // Nunca puxa a numeracao para tras: numero ja emitido nao volta.
    // (o recado do Raphael em 24/12 fixou a semente: NF-e 4081, NFS-e 3)
    const nfse = Math.max(Number(req.nfse_last || 0), Number(st.get('fiscal_nfse_last_souis') || 0))
    const nfe = Math.max(Number(req.nfe_last || 0), Number(st.get('fiscal_nfe_last_souis') || 0))
    const serieNfse = String(req.nfse_series || st.getString('fiscal_nfse_serie') || '1').trim()
    const serieNfe = String(req.nfe_series || st.getString('fiscal_nfe_serie') || '1').trim()

    st.set('fiscal_nfse_last_souis', nfse)
    st.set('fiscal_nfe_last_souis', nfe)
    st.set('fiscal_next_nfse', Math.max(nfse + 1, Number(st.get('fiscal_next_nfse') || 0)))
    st.set('fiscal_next_nfe', Math.max(nfe + 1, Number(st.get('fiscal_next_nfe') || 0)))
    st.set('fiscal_nfse_serie', serieNfse)
    st.set('fiscal_nfe_serie', serieNfe)
    $app.save(st)

    console.log('[FISCAL-NUMERACAO-DEFINIDA]', JSON.stringify({ nfse: nfse, nfe: nfe }))
    return e.json(200, {
      ok: true,
      nfse: { ultimo_souis: nfse, proximo: nfse + 1, serie: serieNfse },
      nfe: { ultimo_souis: nfe, proximo: nfe + 1, serie: serieNfe },
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'GET',
  '/backend/v1/fiscal/serie',
  (e) => {
    const listaCfg = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = listaCfg && listaCfg.length > 0 ? listaCfg[0] : null

    let pendentes = 0
    try {
      pendentes = $app.findRecordsByFilter(
        'fiscal_queue',
        'status = "pendente"',
        '-updated',
        1,
        0,
      ).length
    } catch (_) {
      pendentes = 0
    }

    return e.json(200, {
      ok: true,
      nfse: {
        serie: st ? String(st.getString('fiscal_nfse_serie') || '') : '',
        ultimo_souis: st ? Number(st.get('fiscal_nfse_last_souis') || 0) : 0,
        proximo: st ? Number(st.get('fiscal_next_nfse') || 0) : 0,
      },
      nfe: {
        serie: st ? String(st.getString('fiscal_nfe_serie') || '') : '',
        ultimo_souis: st ? Number(st.get('fiscal_nfe_last_souis') || 0) : 0,
        proximo: st ? Number(st.get('fiscal_next_nfe') || 0) : 0,
      },
      romaneio: {
        // Romaneio nao e documento fiscal: nao tem chave, nao se manifesta e nao
        // entra na numeracao da NF-e. Fica aqui so para a virada do SOU.IS.
        ultimo: st ? Number(st.get('romaneio_last') || 0) : 0,
        proximo: st ? Number(st.get('romaneio_next') || 0) : 0,
        fiscal: false,
      },
      ambiente: st ? String(st.getString('fiscal_environment') || '') : '',
      emissao_liberada: st ? Boolean(st.getBool('fiscal_live_enabled')) : false,
      fila_pendente: pendentes,
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/fiscal/enfileirar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const orderId = String(req.order_id || '').trim()
    const tipo = String(req.document_type || '').trim()
    if (!orderId) return e.json(400, { ok: false, error: 'order_id e obrigatorio' })
    if (tipo !== 'nfse' && tipo !== 'nfe')
      return e.json(400, { ok: false, error: 'document_type deve ser nfse ou nfe' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'OS nao encontrada' })
    }

    const listaCfg = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (!listaCfg || listaCfg.length === 0)
      return e.json(400, { ok: false, error: 'settings vazio' })
    const st = listaCfg[0]

    const campoSerie = tipo === 'nfse' ? 'fiscal_nfse_serie' : 'fiscal_nfe_serie'
    const campoBase = tipo === 'nfse' ? 'fiscal_nfse_last_souis' : 'fiscal_nfe_last_souis'
    const serie = String(st.getString(campoSerie) || '1')

    // Numero derivado do historico — nunca de um contador que pode desandar.
    let numero = Number(st.get(campoBase) || 0) + 1
    try {
      const usados = $app.findRecordsByFilter(
        'fiscal_queue',
        'document_type = {:t} && series = {:s} && status != "rejeitada"',
        '-number',
        1,
        0,
        { t: tipo, s: serie },
      )
      if (usados && usados.length > 0) {
        const maior = Number(usados[0].get('number') || 0)
        if (maior + 1 > numero) numero = maior + 1
      }
    } catch (_) {}

    if (!numero || numero < 1) {
      return e.json(400, {
        ok: false,
        error:
          'Numeracao nao definida. Informe ate qual numero a SOU.IS emitiu antes de enfileirar (' +
          tipo +
          ').',
        precisa_numeracao: true,
      })
    }

    try {
      const vivas = $app.findRecordsByFilter(
        'fiscal_queue',
        'order = {:o} && document_type = {:t} && status != "rejeitada" && status != "cancelada"',
        '-updated',
        1,
        0,
        { o: orderId, t: tipo },
      )
      if (vivas && vivas.length > 0) {
        return e.json(409, {
          ok: false,
          error: 'Esta OS ja tem uma ' + tipo + ' na fila.',
          existente: vivas[0].id,
        })
      }
    } catch (_) {}

    const col = $app.findCollectionByNameOrId('fiscal_queue')
    const rec = new Record(col)
    rec.set('order', orderId)
    rec.set('order_code', order.getString('code') || '')
    rec.set('document_type', tipo)
    rec.set('series', serie)
    rec.set('number', numero)
    rec.set('status', 'pendente')
    rec.set('attempts', 0)
    if (req.payload) rec.set('payload', String(req.payload).slice(0, 199000))

    try {
      $app.save(rec)
    } catch (err) {
      return e.json(500, { ok: false, error: 'Falha ao enfileirar: ' + String(err) })
    }

    try {
      st.set(tipo === 'nfse' ? 'fiscal_next_nfse' : 'fiscal_next_nfe', numero + 1)
      $app.save(st)
    } catch (_) {}

    try {
      order.set('fiscal_document', tipo)
      order.set('fiscal_status', 'pendente_dados')
      order.set('fiscal_number', String(numero))
      order.set('fiscal_series', serie)
      $app.save(order)
    } catch (_) {}

    console.log(
      '[FISCAL-ENFILEIRADO]',
      JSON.stringify({ os: order.getString('code'), tipo: tipo, numero: numero }),
    )
    return e.json(200, {
      ok: true,
      id: rec.id,
      numero: numero,
      serie: serie,
      message:
        'OS ' +
        (order.getString('code') || '') +
        ' na fila como ' +
        tipo +
        ' n ' +
        numero +
        '/' +
        serie +
        '.',
    })
  },
  $apis.requireAuth(),
)

routerAdd('POST', '/backend/v1/fiscal/proximo', (e) => {
  let req = {}
  try {
    req = e.requestInfo().body || {}
  } catch (_) {
    req = {}
  }

  let tkPedido = String(req.token || '')
  if (!tkPedido) {
    try {
      tkPedido = String(e.request.header.get('X-DFe-Token') || '')
    } catch (_) {
      tkPedido = ''
    }
  }
  if (!tkPedido) {
    try {
      tkPedido = String(e.request.url.query().get('dfe_token') || '')
    } catch (_) {
      tkPedido = ''
    }
  }
  let tkReal = ''
  try {
    const cfgL = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    tkReal = cfgL && cfgL.length > 0 ? String(cfgL[0].getString('dfe_worker_token') || '') : ''
  } catch (_) {
    tkReal = ''
  }
  if (!tkReal || String(tkPedido).trim() !== tkReal) {
    return e.json(401, { ok: false, error: 'token invalido' })
  }

  let fila = []
  try {
    fila = $app.findRecordsByFilter('fiscal_queue', 'status = "pendente"', '-updated', 5, 0)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  if (!fila || fila.length === 0) return e.json(200, { ok: true, vazio: true })

  const rec = fila[0]
  rec.set('status', 'processando')
  rec.set('sent_at', new Date().toISOString())
  rec.set('attempts', Number(rec.get('attempts') || 0) + 1)
  $app.save(rec)

  return e.json(200, {
    ok: true,
    trabalho: {
      id: rec.id,
      document_type: rec.getString('document_type'),
      series: rec.getString('series'),
      number: Number(rec.get('number') || 0),
      order_code: rec.getString('order_code'),
      payload: rec.getString('payload') || '',
    },
  })
})

routerAdd('POST', '/backend/v1/fiscal/resultado', (e) => {
  let req = {}
  try {
    req = e.requestInfo().body || {}
  } catch (_) {
    req = {}
  }

  let tkPedido = String(req.token || '')
  if (!tkPedido) {
    try {
      tkPedido = String(e.request.header.get('X-DFe-Token') || '')
    } catch (_) {
      tkPedido = ''
    }
  }
  if (!tkPedido) {
    try {
      tkPedido = String(e.request.url.query().get('dfe_token') || '')
    } catch (_) {
      tkPedido = ''
    }
  }
  let tkReal = ''
  try {
    const cfgL = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    tkReal = cfgL && cfgL.length > 0 ? String(cfgL[0].getString('dfe_worker_token') || '') : ''
  } catch (_) {
    tkReal = ''
  }
  if (!tkReal || String(tkPedido).trim() !== tkReal) {
    return e.json(401, { ok: false, error: 'token invalido' })
  }

  const id = String(req.id || '').trim()
  const status = String(req.status || '').trim()
  if (!id) return e.json(400, { ok: false, error: 'id e obrigatorio' })
  if (status !== 'autorizada' && status !== 'rejeitada' && status !== 'incerto')
    return e.json(400, {
      ok: false,
      error: 'status deve ser autorizada, rejeitada ou incerto',
    })

  let rec = null
  try {
    rec = $app.findRecordById('fiscal_queue', id)
  } catch (_) {
    return e.json(404, { ok: false, error: 'registro da fila nao encontrado' })
  }

  rec.set('status', status)
  rec.set('finished_at', new Date().toISOString())
  if (req.access_key) rec.set('access_key', String(req.access_key).slice(0, 60))
  if (req.protocol) rec.set('protocol', String(req.protocol).slice(0, 60))
  if (req.response) rec.set('response', String(req.response).slice(0, 19000))
  if (req.error_message) rec.set('error_message', String(req.error_message).slice(0, 990))
  $app.save(rec)

  try {
    const oid = rec.getString('order')
    if (oid) {
      const o = $app.findRecordById('orders', oid)
      // 'incerto' NAO vira autorizado nem rejeitado na OS. Rejeitado libera
      // faturar de novo; se a SEFAZ autorizou a nota e o CRM nao viu, o segundo
      // faturamento vira duplicidade (539) ou nota dobrada.
      o.set(
        'fiscal_status',
        status === 'autorizada' ? 'autorizado' : status === 'incerto' ? 'incerto' : 'rejeitado',
      )
      // O NUMERO E A SERIE DA NOTA VINHAM VAZIOS NA OS (medido 28/12 02:34:
      // fiscal_status=autorizado, fiscal_number='' e fiscal_series='').
      // A OS tem esses dois campos, e o /fiscal/enfileirar grava neles — mas
      // esta rota de resultado nao os repetia, entao o valor se perdia. Quem
      // precisa do numero (tela de envio, DANFE, boleto) lia vazio.
      // Fonte da verdade: o registro da PROPRIA fila, nunca o corpo da req.
      const numFila = Number(rec.get('number') || 0)
      const serFila = String(rec.getString('series') || '')
      if (numFila > 0) o.set('fiscal_number', String(numFila))
      if (serFila) o.set('fiscal_series', serFila)
      // Qual documento autorizou: a OS pode ter as DUAS notas (nfse_nfe),
      // entao o campo tem que dizer qual e esta, senao a tela de envio nao
      // sabe o que mandar.
      const tipoFila = String(rec.getString('document_type') || '')
      if (tipoFila) o.set('fiscal_document', tipoFila)
      if (req.access_key) o.set('fiscal_key', String(req.access_key).slice(0, 60))
      if (req.error_message) o.set('fiscal_note', String(req.error_message).slice(0, 490))
      $app.save(o)
    }
  } catch (_) {}

  console.log(
    '[FISCAL-RESULTADO]',
    JSON.stringify({
      tipo: rec.getString('document_type'),
      numero: Number(rec.get('number') || 0),
      status: status,
    }),
  )
  return e.json(200, { ok: true })
})
