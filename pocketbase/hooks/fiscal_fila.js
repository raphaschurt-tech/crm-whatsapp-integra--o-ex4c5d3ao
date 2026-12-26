// Rota: POST /backend/v1/fiscal/fila
//
// POR QUE EXISTE (26/12/2026): o PED-0011 foi processado na VPS as 17:30 e
// voltou `rejeitada` — mas o MOTIVO da rejeicao ficou gravado dentro do banco
// (fiscal_queue.error_message / .response) sem nenhuma tela ou rota que o
// devolvesse. Sem isso nao se conserta nada: rejeicao de nota fiscal so se
// resolve lendo o codigo do erro (ex.: E0714 assinatura, E0011 schema).
//
// E somente LEITURA: nao altera status, nao reprocessa, nao apaga. Serve para
// diagnostico e para o painel.
//
// AUTENTICACAO: mesmo token do worker de captura/fiscal
// (`settings.dfe_worker_token`), aceito em cabecalho, corpo JSON ou query —
// igual as rotas /fiscal/proximo e /fiscal/resultado, para nao repetir o erro
// de 25/12, quando /fiscal/estado so lia o cabecalho.
//
// JSVM: tudo inline no callback (cada callback roda em pool de VM separado).
routerAdd('POST', '/backend/v1/fiscal/fila', (e) => {
  // ---- 1) cabecalho
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }

  // ---- 2) corpo JSON
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }
  if (!token && corpo && corpo.token) token = String(corpo.token).trim()

  // ---- 3) query string
  if (!token) {
    try {
      token = String(e.request.url.query().get('dfe_token') || '').trim()
    } catch (_) {
      token = ''
    }
  }

  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {
    st = null
  }
  if (!st) return e.json(500, { ok: false, error: 'settings vazio' })

  const esperado = String(st.getString('dfe_worker_token') || '').trim()
  if (!esperado || token !== esperado) {
    return e.json(401, { ok: false, error: 'token invalido' })
  }

  // Quantas linhas devolver (padrao 10, teto 50).
  let limite = Number(corpo.limite || 10)
  if (!limite || limite < 1) limite = 10
  if (limite > 50) limite = 50

  let fila = []
  try {
    fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-updated', limite, 0)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  const itens = []
  for (let i = 0; i < fila.length; i++) {
    const r = fila[i]
    itens.push({
      id: r.id,
      tipo: r.getString('document_type'),
      serie: r.getString('series'),
      numero: Number(r.get('number') || 0),
      os: r.getString('order_code'),
      status: r.getString('status'),
      tentativas: Number(r.get('attempts') || 0),
      erro: String(r.getString('error_message') || '').slice(0, 990),
      resposta: String(r.getString('response') || '').slice(0, 3000),
      chave: r.getString('access_key') || '',
      protocolo: r.getString('protocol') || '',
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
      atualizado: r.getString('updated') || '',
    })
  }

  // Log de proposito: o motivo da rejeicao precisa ficar no log do backend,
  // nao so no registro, para aparecer ao lado do resto do ciclo fiscal.
  try {
    for (let i = 0; i < itens.length; i++) {
      if (itens[i].status === 'rejeitada') {
        console.log(
          '[FISCAL-REJEICAO]',
          JSON.stringify({
            tipo: itens[i].tipo,
            numero: itens[i].numero,
            erro: itens[i].erro.slice(0, 300),
          }),
        )
      }
    }
  } catch (_) {}

  return e.json(200, { ok: true, itens: itens })
})
