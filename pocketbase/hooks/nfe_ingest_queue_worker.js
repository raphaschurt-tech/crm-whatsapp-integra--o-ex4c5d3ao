// pocketbase/hooks/nfe_ingest_queue_worker.js
// Processa a fila de ingestão de NF-e em SEGUNDO PLANO.
//
// Por que existe: a rota /backend/v1/dfe/ingest antes chamava /backend/v1/nfe/upload
// de forma síncrona e estourava o tempo limite (500), derrubando o lote do worker.
// Agora a rota só enfileira, e este cron processa UMA nota por minuto — cada uma
// em seu próprio pedido HTTP, com retentativa e sem segurar nenhum cliente.
//
// Todas as funções são INLINE (VM pool do PocketBase não compartilha escopo).

cronAdd('nfe-ingest-queue-worker', '* * * * *', () => {
  const MAX_TENTATIVAS = 3
  const TAMANHO_LOTE = 1 // uma por minuto: o pipeline é pesado

  const agoraBrasilia = () => {
    try {
      return new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
    } catch (_) {
      return new Date().toISOString()
    }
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
    // coleção ainda não migrada: sai sem erro
    return
  }

  if (!pendentes || pendentes.length === 0) return

  // A chamada interna precisa de URL ABSOLUTA; SITE_URL existe neste projeto.
  const baseUrl = String(
    $os.getenv('SITE_URL') || 'https://crm-whatsapp-integracao-aee3e.goskip.app',
  ).replace(/\/+$/, '')

  for (let i = 0; i < pendentes.length; i++) {
    const item = pendentes[i]

    try {
      // trava o item para outro ciclo não pegar junto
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
      console.log('[NFE-QUEUE-SKIP]', JSON.stringify({ id: item.id, motivo: 'xml vazio' }))
      continue
    }

    let resposta = null
    let erroTransporte = ''
    try {
      resposta = $http.send({
        url: baseUrl + '/backend/v1/nfe/upload',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          xml: xml,
          source_channel: item.getString('source_channel') || 'dfe',
          nsu: item.getString('nsu') || '',
        }),
        timeout: 120,
      })
    } catch (transpErr) {
      erroTransporte = String((transpErr && transpErr.message) || transpErr)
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
            resultado: corpo,
          }),
        )
      } else {
        const msgErro = erroTransporte || JSON.stringify(corpo).slice(0, 900)
        item.set('attempts', tentativas)
        item.set('last_error', msgErro)
        // esgotou as tentativas? vai para erro definitivo
        if (tentativas >= MAX_TENTATIVAS) {
          item.set('status', 'erro')
          console.log(
            '[NFE-QUEUE-ERRO-FINAL]',
            JSON.stringify({
              id: item.id,
              accessKey: item.getString('access_key'),
              tentativas: tentativas,
              statusHttp: statusHttp,
              erro: msgErro.slice(0, 400),
            }),
          )
        } else {
          item.set('status', 'pendente') // volta para a fila
          console.log(
            '[NFE-QUEUE-RETRY]',
            JSON.stringify({
              id: item.id,
              accessKey: item.getString('access_key'),
              tentativa: tentativas,
              statusHttp: statusHttp,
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

// Rota de diagnóstico: mostra o tamanho da fila sem mexer em nada.
routerAdd('GET', '/backend/v1/nfe/queue/status', (e) => {
  try {
    const contar = (filtro) => {
      try {
        return $app.findRecordsByFilter('nfe_ingest_queue', filtro, '-created', 0, 0).length
      } catch (_) {
        return -1
      }
    }
    const total = contar("id != ''")
    return e.json(200, {
      success: true,
      total: total,
      pendentes: contar("status = 'pendente'"),
      processando: contar("status = 'processando'"),
      concluidos: contar("status = 'concluido'"),
      erros: contar("status = 'erro'"),
    })
  } catch (err) {
    return e.json(500, { success: false, error: String(err) })
  }
})
