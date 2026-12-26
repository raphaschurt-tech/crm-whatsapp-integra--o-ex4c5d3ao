// Rota: POST /backend/v1/fiscal/diagnostico
//
// POR QUE EXISTE (26/12/2026): o PED-0011 foi processado na VPS as 17:30 e
// voltou `rejeitada` — mas o MOTIVO da rejeicao ficou gravado dentro do banco
// (fiscal_queue.error_message / .response) sem nenhuma rota que o devolvesse
// ao worker nem aos scripts da VPS. A rota /fiscal/fila que existe e outra
// coisa: e a que a TELA usa, exige login de usuario e devolve os itens sem o
// corpo da resposta da Sefin.
//
// Rejeicao de nota fiscal so se resolve lendo o codigo do erro: E0714 e
// assinatura, E0011 e schema, E0014 e numeracao. Sem o texto, o item fica
// parado e ninguem sabe por que.
//
// CAMINHO: /fiscal/diagnostico, e nao /fiscal/fila, porque '/fiscal/fila' ja
// existe em fiscal_enfileirar_completo.js e o roteador do Skip recusa duas
// rotas que se sobrepoem (o backend nem sobe).
//
// E SOMENTE LEITURA: nao altera status, nao reprocessa, nao apaga nada.
//
// AUTENTICACAO: mesmo token do worker (`settings.dfe_worker_token`), aceito em
// cabecalho, corpo JSON ou query — igual /fiscal/proximo e /fiscal/resultado.
// (Em 25/12 /fiscal/estado lia so o cabecalho e recusava o worker, que manda no
// corpo; nao repetir isso.)
//
// JSVM: tudo inline no callback (cada callback roda em pool de VM separado).
routerAdd('POST', '/backend/v1/fiscal/diagnostico', (e) => {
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

  let limite = Number(corpo.limite || 10)
  if (!limite || limite < 1) limite = 10
  if (limite > 50) limite = 50

  let fila = []
  try {
    fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-updated', limite, 0)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  const resumo = { pendente: 0, processando: 0, autorizada: 0, rejeitada: 0, total: 0 }
  const itens = []
  for (let i = 0; i < fila.length; i++) {
    const r = fila[i]
    const s = String(r.getString('status') || '')
    if (resumo[s] !== undefined) resumo[s]++
    resumo.total++
    itens.push({
      id: r.id,
      tipo: r.getString('document_type'),
      serie: r.getString('series'),
      numero: Number(r.get('number') || 0),
      os: r.getString('order_code'),
      status: s,
      tentativas: Number(r.get('attempts') || 0),
      erro: String(r.getString('error_message') || '').slice(0, 990),
      // O corpo da resposta da Sefin e o que diz o codigo do erro.
      resposta: String(r.getString('response') || '').slice(0, 4000),
      chave: r.getString('access_key') || '',
      protocolo: r.getString('protocol') || '',
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
      atualizado: r.getString('updated') || '',
    })
  }

  // O motivo da rejeicao precisa aparecer tambem no log do backend, ao lado do
  // resto do ciclo fiscal — senao so existe dentro do registro.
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

  return e.json(200, { ok: true, resumo: resumo, itens: itens })
})
