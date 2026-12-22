// pocketbase/hooks/nfe_ingest_queue_worker.js
// Processa a fila de ingestão de NF-e em SEGUNDO PLANO, UMA nota por minuto.
//
// ⚠️ CORREÇÃO 08/12/2026 — O INGEST AUTOMÁTICO DA SEFAZ NUNCA FUNCIONOU.
//
// Sintoma provado no log de produção (08/12 21:10 BRT):
//   [NFE-QUEUE-RETRY] {"tentativa":1,"statusHttp":405,"erro":"{\"raw\":\"\"}"}
// e depois, na 3ª tentativa, [NFE-QUEUE-ERRO-FINAL] com status "erro".
// A fila nunca concluía → o ponteiro do DF-e ficou parado em NSU 9417 de 9433.
//
// Causa: este cron chamava
//     $http.send({ url: SITE_URL + '/backend/v1/nfe/upload' })
// e SITE_URL é o domínio PÚBLICO do projeto, que serve o FRONTEND. O frontend não
// tem a rota POST /backend/v1/nfe/upload e responde 405 Method Not Allowed. Não
// era token, não era permissão: o pedido nunca chegava no PocketBase.
//
// Correção: a chamada passa a ir pelo HOST INTERNO — o mesmo
// crm-whatsapp-integracao-aee3e.shrd03.internal.goskip.dev que o worker da SEFAZ
// já usa a cada 30 s e que responde o PocketBase corretamente. Se por algum motivo
// a variável não estiver certa, a rota de diagnóstico /backend/v1/nfe/queue/status
// mostra o erro exato em last_error.
//
// Regra do JSVM do Skip Cloud: cada callback roda num pool de VM separado, então
// toda a lógica fica INLINE aqui dentro (nada de função de topo).

cronAdd('nfe-ingest-queue-worker', '* * * * *', () => {
  const MAX_TENTATIVAS = 3
  const TAMANHO_LOTE = 1 // o pipeline é pesado: uma nota por minuto

  const agoraBrasilia = () => {
    try {
      return new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
    } catch (_) {
      return new Date().toISOString()
    }
  }

  // BASE DA CHAMADA INTERNA.
  // O host interno é o que fala com o PocketBase. O domínio público (.goskip.app)
  // serve o frontend e devolve 405 nesta rota — foi exatamente esse o defeito.
  const INTERNO = 'https://crm-whatsapp-integracao-aee3e.shrd03.internal.goskip.dev'
  const tentativasDeUrl = [INTERNO]
  // Rede de segurança: se a SITE_URL for um host interno (sem .goskip.app),
  // tenta ela também. O domínio público NUNCA entra como fallback, porque é
  // justamente ele que devolve 405 nesta rota.
  const publico = String($os.getenv('SITE_URL') || '').replace(/\/+$/, '')
  if (publico && publico.indexOf('goskip.app') < 0 && publico !== INTERNO) {
    tentativasDeUrl.push(publico)
  }

  let pendentes = []
  try {
    pendentes = $app.findRecordsByFilter(
      'nfe_ingest_queue',
      "status = 'pendente'",
      'created',
      TAMANHO_LOTE,
      0,
    )
  } catch (e) {
    return // coleção ainda não migrada
  }
  if (!pendentes || pendentes.length === 0) return

  for (let i = 0; i < pendentes.length; i++) {
    const item = pendentes[i]

    try {
      item.set('status', 'processando')
      $app.save(item)
    } catch (_) {}

    const tentativas = (Number(item.get('attempts')) || 0) + 1
    const xml = String(item.getString('xml_payload') || '')

    if (!xml) {
      try {
        item.set('status', 'erro')
        item.set('attempts', tentativas)
        item.set('last_error', 'XML vazio na fila')
        $app.save(item)
      } catch (_) {}
      continue
    }

    let resposta = null
    let erroTransporte = ''
    let urlUsada = ''
    for (let u = 0; u < tentativasDeUrl.length; u++) {
      urlUsada = tentativasDeUrl[u]
      try {
        resposta = $http.send({
          url: urlUsada + '/backend/v1/nfe/upload',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            xml: xml,
            source_channel: item.getString('source_channel') || 'dfe',
            nsu: item.getString('nsu') || '',
          }),
          timeout: 120,
        })
        erroTransporte = ''
        if (resposta && Number(resposta.statusCode) !== 405) break
      } catch (transpErr) {
        erroTransporte = String((transpErr && transpErr.message) || transpErr)
        resposta = null
      }
    }

    let corpo = {}
    if (resposta) {
      try {
        corpo = JSON.parse(resposta.rawText)
      } catch (_) {
        corpo = { raw: String(resposta.rawText || '').slice(0, 500) }
      }
    }

    const statusHttp = resposta ? Number(resposta.statusCode) : 0
    const sucesso = statusHttp >= 200 && statusHttp < 300 && !erroTransporte

    try {
      if (sucesso) {
        item.set('status', 'concluido')
        item.set('attempts', tentativas)
        item.set('processed_at', agoraBrasilia())
        item.set('last_error', '')
        $app.save(item)
        console.log(
          '[NFE-QUEUE-OK]',
          JSON.stringify({
            id: item.id,
            accessKey: item.getString('access_key'),
            tentativa: tentativas,
            url: urlUsada,
            resultado: corpo,
          }),
        )
      } else {
        const msgErro =
          erroTransporte ||
          (statusHttp === 405
            ? '405 Method Not Allowed em ' +
              urlUsada +
              ' — esta URL serve o frontend, não o PocketBase.'
            : JSON.stringify(corpo).slice(0, 900))

        // Nota que já tinha sido processada antes (dedupe por chave) NÃO é erro.
        if (corpo && corpo.duplicate === true) {
          item.set('status', 'concluido')
          item.set('attempts', tentativas)
          item.set('processed_at', agoraBrasilia())
          item.set('last_error', 'Já processada antes (dedupe por chave de acesso)')
          $app.save(item)
          console.log(
            '[NFE-QUEUE-DEDUPE]',
            JSON.stringify({ id: item.id, accessKey: item.getString('access_key') }),
          )
          continue
        }

        item.set('attempts', tentativas)
        item.set('last_error', msgErro)
        if (tentativas >= MAX_TENTATIVAS) {
          item.set('status', 'erro')
          console.log(
            '[NFE-QUEUE-ERRO-FINAL]',
            JSON.stringify({
              id: item.id,
              accessKey: item.getString('access_key'),
              tentativas: tentativas,
              statusHttp: statusHttp,
              url: urlUsada,
              erro: msgErro.slice(0, 400),
            }),
          )
        } else {
          item.set('status', 'pendente')
          console.log(
            '[NFE-QUEUE-RETRY]',
            JSON.stringify({
              id: item.id,
              accessKey: item.getString('access_key'),
              tentativa: tentativas,
              statusHttp: statusHttp,
              url: urlUsada,
              erro: msgErro.slice(0, 300),
            }),
          )
        }
        $app.save(item)
      }
    } catch (saveErr) {
      console.log('[NFE-QUEUE-SAVE-ERR]', String(saveErr))
    }
  }
})

// Diagnóstico: tamanho da fila e os últimos erros, sem mexer em nada.
routerAdd(
  'GET',
  '/backend/v1/nfe/queue/status',
  (e) => {
    // Somente administradores (ou superusers) podem ver o status da fila.
    const papelAdmin =
      e.auth &&
      (e.auth.collection().name === '_superusers' ||
        String(e.auth.getString('role') || '') === 'admin')
    if (!papelAdmin) {
      return e.json(403, { success: false, error: 'forbidden' })
    }
    try {
      const contar = (filtro) => {
        try {
          return $app.findRecordsByFilter('nfe_ingest_queue', filtro, '-created', 0, 0).length
        } catch (_) {
          return -1
        }
      }
      let ultimoErro = ''
      let ultimoId = ''
      try {
        const comErro = $app.findRecordsByFilter(
          'nfe_ingest_queue',
          "last_error != ''",
          '-updated',
          1,
          0,
        )
        if (comErro && comErro.length > 0) {
          ultimoErro = String(comErro[0].getString('last_error') || '').slice(0, 300)
          ultimoId = String(comErro[0].getString('access_key') || '')
        }
      } catch (_) {}
      return e.json(200, {
        success: true,
        total: contar("id != ''"),
        pendentes: contar("status = 'pendente'"),
        processando: contar("status = 'processando'"),
        concluidos: contar("status = 'concluido'"),
        erros: contar("status = 'erro'"),
        ultimo_erro: ultimoErro,
        ultimo_erro_chave: ultimoId,
      })
    } catch (err) {
      return e.json(500, { success: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)
