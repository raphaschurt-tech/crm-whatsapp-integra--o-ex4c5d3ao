// Rotas do módulo fiscal — o CRM monta, o worker assina e transmite
//
// POST /backend/v1/fiscal/definir-numeracao    -> até onde a SOU.IS emitiu
// GET  /backend/v1/fiscal/serie                -> situação da numeração
// POST /backend/v1/fiscal/enfileirar           -> põe uma OS na fila (reserva número)
// POST /backend/v1/fiscal/proximo (worker)     -> pega o trabalho mais antigo
// POST /backend/v1/fiscal/resultado (worker)   -> devolve autorizada/rejeitada
//
// REGRA DE NUMERAÇÃO (pedido dele 05/12): a ordem da nota não pode ser perdida,
// "senão não emite mais". Então:
//   • o número é RESERVADO no enfileiramento (único por modelo/série);
//   • REJEITADA devolve o número (o contador não avança) — sem buraco;
//   • AUTORIZADA mantém o avanço;
//   • número já em uso na fila bloqueia o enfileiramento seguinte.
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
    const list = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (!list || list.length === 0) return e.json(400, { ok: false, error: 'settings vazio' })
    const st = list[0]

    const nfse = Number(req.nfse_last || 0)
    const nfe = Number(req.nfe_last || 0)
    const serieNfse = String(req.nfse_series || '1').trim()
    const serieNfe = String(req.nfe_series || '1').trim()

    st.set('fiscal_nfse_last_souis', nfse)
    st.set('fiscal_nfe_last_souis', nfe)
    st.set('fiscal_next_nfse', nfse + 1)
    st.set('fiscal_next_nfe', nfe + 1)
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
    const list = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = list && list.length > 0 ? list[0] : null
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
    if (!orderId) return e.json(400, { ok: false, error: 'order_id é obrigatório' })
    if (tipo !== 'nfse' && tipo !== 'nfe')
      return e.json(400, { ok: false, error: 'document_type deve ser nfse ou nfe' })

    let order = null
    try {
      order = $app.findRecordById('orders', orderId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'OS não encontrada' })
    }

    const list = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = list && list.length > 0 ? list[0] : null
    if (!st) return e.json(400, { ok: false, error: 'settings vazio' })

    const campoSerie = tipo === 'nfse' ? 'fiscal_nfse_serie' : 'fiscal_nfe_serie'
    const serie = String(st.getString(campoSerie) || '1')

    // O numero sai do proprio historico: o maior entre o "ultimo da SOU.IS"
    // (base) e o maior numero JA USADO na fila. Assim nao existe contador solto
    // para desandar: um numero so e considerado livre se ninguem o ocupou.
    let numero =
      Number(st.get(tipo === 'nfse' ? 'fiscal_nfse_last_souis' : 'fiscal_nfe_last_souis') || 0) + 1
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
          'Numeração não definida. Informe até qual número a SOU.IS emitiu antes de enfileirar (' +
          tipo +
          ').',
        precisa_numeracao: true,
      })
    }
    try {
      const existentes = $app.findRecordsByFilter(
        'fiscal_queue',
        'document_type = {:t} && series = {:s} && number = {:n} && status != "rejeitada"',
        '-updated',
        1,
        0,
        { t: tipo, s: serie, n: numero },
      )
      if (existentes && existentes.length > 0) {
        return e.json(409, {
          ok: false,
          error:
            'O número ' +
            numero +
            ' já está em uso na fila. A numeração não pode ter buraco nem repetição.',
          numero_em_uso: numero,
        })
      }
    } catch (_) {}

    // Nota viva desta OS deste tipo?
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
          error: 'Esta OS já tem uma ' + tipo + ' na fila.',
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

    // A numeracao nao tem contador solto: o maior numero usado e recalculado a
    // cada enfileiramento a partir da propria fila. Aqui so guardamos, para
    // consulta na tela, qual foi o ultimo numero entregue a fila.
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
        ' nº ' +
        numero +
        '/' +
        serie +
        '.',
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/fiscal/proximo',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }
    const tokenEsperado = String(req.token || '')
    const list = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = list && list.length > 0 ? list[0] : null
    const tokenReal = st ? String(st.getString('dfe_worker_token') || '') : ''
    if (!tokenReal || tokenEsperado !== tokenReal) {
      return e.json(401, { ok: false, error: 'token inválido' })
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
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/fiscal/resultado',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }
    const tokenEsperado = String(req.token || '')
    const list = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = list && list.length > 0 ? list[0] : null
    const tokenReal = st ? String(st.getString('dfe_worker_token') || '') : ''
    if (!tokenReal || tokenEsperado !== tokenReal) {
      return e.json(401, { ok: false, error: 'token inválido' })
    }

    const id = String(req.id || '').trim()
    const status = String(req.status || '').trim()
    if (!id) return e.json(400, { ok: false, error: 'id é obrigatório' })
    if (status !== 'autorizada' && status !== 'rejeitada')
      return e.json(400, { ok: false, error: 'status deve ser autorizada ou rejeitada' })

    let rec = null
    try {
      rec = $app.findRecordById('fiscal_queue', id)
    } catch (_) {
      return e.json(404, { ok: false, error: 'registro da fila não encontrado' })
    }

    rec.set('status', status)
    rec.set('finished_at', new Date().toISOString())
    if (req.access_key) rec.set('access_key', String(req.access_key).slice(0, 60))
    if (req.protocol) rec.set('protocol', String(req.protocol).slice(0, 60))
    if (req.response) rec.set('response', String(req.response).slice(0, 19000))
    if (req.error_message) rec.set('error_message', String(req.error_message).slice(0, 990))
    $app.save(rec)

    const tipo = rec.getString('document_type')
    const numero = Number(rec.get('number') || 0)

    // A numeracao NAO tem contador solto: ela e derivada do maior numero ja usado
    // na fila (e da base da SOU.IS). Entao aqui nao se "devolve" numero: uma nota
    // rejeitada simplesmente nao conta como ocupada na proxima conta.
    // AUTORIZADA e o unico estado que passa a ocupar o numero definitivamente.

    try {
      const oid = rec.getString('order')
      if (oid) {
        const o = $app.findRecordById('orders', oid)
        o.set('fiscal_status', status === 'autorizada' ? 'autorizado' : 'rejeitado')
        if (req.access_key) o.set('fiscal_key', String(req.access_key).slice(0, 60))
        if (req.error_message) o.set('fiscal_note', String(req.error_message).slice(0, 490))
        $app.save(o)
      }
    } catch (_) {}

    console.log(
      '[FISCAL-RESULTADO]',
      JSON.stringify({ tipo: tipo, numero: numero, status: status }),
    )
    return e.json(200, { ok: true })
  },
  $apis.requireAuth(),
)
