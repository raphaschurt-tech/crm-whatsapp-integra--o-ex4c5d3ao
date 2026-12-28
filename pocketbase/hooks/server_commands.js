// Fila de comandos da VPS — transporte entre mim e o agente da VPS.
//
// Autorizada pelo dono em 27/12/2026, depois de eu provar que nao tenho outro
// caminho: nao ha ssh no meu ambiente, a porta 22 esta bloqueada daqui para
// fora, e o hPanel da Hostinger fica atras do Cloudflare. O unico canal que os
// dois lados alcancam e este backend, por HTTPS.
//
// POR QUE OS NOMES NAO TEM SUBPASTA: tentei `/backend/v1/cmd/proximo` e o
// roteador do Skip devolvia 404 sem registrar a rota (testado em 27/12: uma
// rota simples `/cmdping` funcionou no mesmo build, a com subpasta nao). Por
// isso os caminhos aqui sao planos: `cmdp_proximo`, `cmdp_resultado`,
// `cmdp_enfileirar`.
//
// TRES ROTAS:
//   POST /backend/v1/cmdp_proximo     -> a VPS pede o proximo comando pendente
//   POST /backend/v1/cmdp_resultado   -> a VPS devolve a saida
//   POST /backend/v1/cmdp_enfileirar  -> eu crio um pedido
//
// AUTENTICACAO: token do worker (`settings.dfe_worker_token`), aceito no corpo,
// no cabecalho ou na query — igual as rotas fiscais.
//
// A SEGURANCA DE VERDADE NAO ESTA AQUI. Esta no agente da VPS, que valida a
// acao contra a lista fechada e monta o comando sozinho, sem shell livre. Estas
// rotas sao transporte: nao executam nada.
//
// JSVM: tudo inline (cada callback roda em pool de VM separado).
routerAdd('POST', '/backend/v1/cmdp_proximo', (e) => {
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }
  if (!token && corpo && corpo.token) token = String(corpo.token).trim()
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

  // Marca como executando ANTES de devolver: dois pedidos nunca pegam o mesmo.
  let fila = []
  try {
    fila = $app.findRecordsByFilter('server_commands', 'status = "pendente"', '', 1, 0)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  if (!fila || fila.length === 0) return e.json(200, { ok: true, vazio: true })

  const rec = fila[0]
  rec.set('status', 'executando')
  rec.set('executado_em', new Date().toISOString())
  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: 'nao consegui reservar: ' + String(err) })
  }

  console.log(
    '[CMD-PEGO]',
    JSON.stringify({ id: rec.id, acao: rec.getString('acao'), param: rec.getString('parametro') }),
  )

  return e.json(200, {
    ok: true,
    comando: {
      id: rec.id,
      acao: rec.getString('acao'),
      parametro: rec.getString('parametro'),
    },
  })
})

routerAdd('POST', '/backend/v1/cmdp_resultado', (e) => {
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }
  if (!token && corpo && corpo.token) token = String(corpo.token).trim()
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

  const id = String(corpo.id || '').trim()
  if (!id) return e.json(400, { ok: false, error: 'id e obrigatorio' })

  const permitidos = ['concluido', 'recusado', 'erro']
  const status = String(corpo.status || '').trim()
  if (permitidos.indexOf(status) === -1) {
    return e.json(400, { ok: false, error: 'status deve ser concluido, recusado ou erro' })
  }

  let rec = null
  try {
    rec = $app.findRecordById('server_commands', id)
  } catch (_) {
    return e.json(404, { ok: false, error: 'comando nao encontrado' })
  }

  rec.set('status', status)
  rec.set('saida', String(corpo.saida || '').slice(0, 99000))
  if (corpo.duracao_ms) rec.set('duracao_ms', Number(corpo.duracao_ms) || 0)
  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  console.log(
    '[CMD-RESULTADO]',
    JSON.stringify({
      id: id,
      acao: rec.getString('acao'),
      status: status,
      bytes: String(corpo.saida || '').length,
    }),
  )
  return e.json(200, { ok: true })
})

// Minha entrada: eu enfileiro o que quero que a VPS faca. Mesmo token, sem
// rota aberta. A acao TEM que estar na lista — recusar aqui e a primeira
// barreira; a segunda e o proprio agente na VPS.
routerAdd('POST', '/backend/v1/cmdp_enfileirar', (e) => {
  let token = ''
  try {
    const h = e.requestInfo().headers || {}
    token = String(h['x-dfe-token'] || h['authorization'] || h['x-api-key'] || '').trim()
    if (token.toLowerCase().startsWith('bearer ')) token = token.slice(7).trim()
  } catch (_) {
    token = ''
  }
  let corpo = {}
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }
  if (!token && corpo && corpo.token) token = String(corpo.token).trim()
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

  const acoes = [
    'status',
    'atualizar_worker',
    'rodar_ciclo',
    'rodar_dry',
    'ver_log',
    'reiniciar_pm2',
    'listar_pm2',
    'atualizar_agente',
    // ACOES DO AGENTE 1.4 (28/12). Sem elas aqui, a fila recusava antes mesmo
    // de chegar na VPS e eu nao conseguia rodar `pm2 save` — foi o que
    // aconteceu no primeiro pedido, que voltou
    // "acao fora da lista permitida".
    //
    // `salvar_pm2` resolve um buraco real: sem `pm2 save` a VPS nao sobe
    // `rpa-fiscal` nem `agente-crm` sozinha depois de reiniciar.
    // `iniciar_pm2` e idempotente (confere com `pm2 describe` e faz start ou
    // restart), porque em 28/12 eu mandei restart num processo que nunca
    // tinha sido criado.
    'salvar_pm2',
    'iniciar_pm2',
    // LOG DO PM2 (28/12): o worker de captura (index.js) NAO escreve em
    // /var/log — ele so fala pelo stdout, que o pm2 captura. Sem esta acao eu
    // nao conseguia ler o que ele viu na SEFAZ, e o `ver_log` so enxerga
    // /var/log. Nome do processo continua validado por lista fechada no agente.
    'log_pm2',
    // LER O DIAG 656 (28/12): o xMotivo do 656 tem DUAS variantes com causas
    // opostas (NT 2014.002, 3.11.4.1) — "deve ser aguardado 1 hora" (consultou
    // cedo demais) e "deve ser utilizado o ultNSU" (consulta FORA DE SEQUENCIA,
    // outro sistema avancou o ponteiro). O worker grava o corpo cru da rejeicao
    // em diag-656-<ts>.xml, e ali vem o ultNSU que a SEFAZ espera — a
    // biblioteca nfewizard descarta esse campo, por isso o worker loga
    // "[DFE-656-ADOTA-NSU] Sem adocao. nsuSefaz=''" e fica travado.
    'ler_diag',
  ]
  const acao = String(corpo.acao || '').trim()
  if (acoes.indexOf(acao) === -1) {
    return e.json(400, { ok: false, error: 'acao fora da lista permitida', permitidas: acoes })
  }

  const col = $app.findCollectionByNameOrId('server_commands')
  const rec = new Record(col)
  rec.set('acao', acao)
  rec.set('parametro', String(corpo.parametro || '').slice(0, 190))
  rec.set('status', 'pendente')
  rec.set('solicitante', String(corpo.solicitante || 'sistemas').slice(0, 59))
  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  console.log('[CMD-ENFILEIRADO]', JSON.stringify({ id: rec.id, acao: acao }))
  return e.json(200, { ok: true, id: rec.id, acao: acao })
})
