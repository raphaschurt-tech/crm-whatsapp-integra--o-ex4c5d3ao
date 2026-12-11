// pocketbase/hooks/dfe_worker_routes.js
// Rotas Customizadas dedicadas ao Worker DFe (Fase 2 - CF-1b, CF-1c, CF-2, CF-3, D1-D12)
// O worker Node.js externo acessa o CRM APENAS por estas rotas customizadas autenticadas por Token DFe dedicado.
// Todas as funções são estritamente auto-contidas dentro de cada callback (Goja JSVM isolation).

// 0. Rota: POST /backend/v1/dfe/ingest (Worker empurra XML capturado no DFe para o MESMO pipeline de ingestão - D1, CF-3b)
routerAdd('POST', '/backend/v1/dfe/ingest', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  try {
    const headerNames = Object.keys(headersObj)
    console.log(
      '[DFE-AUTH-DEBUG] Rota: POST /backend/v1/dfe/ingest | Headers recebidos (' +
        headerNames.length +
        '): ' +
        JSON.stringify(headerNames) +
        ' | Query keys: ' +
        JSON.stringify(Object.keys(queryObj)),
    )
  } catch (logErr) {
    console.log('[DFE-AUTH-DEBUG] Falha ao logar headers:', String(logErr))
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }

  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, { success: false, error: 'Token DFe não fornecido.' })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    const xmlContent = body.xml || body.xml_content || ''
    if (!xmlContent || typeof xmlContent !== 'string') {
      return e.json(400, { success: false, error: 'Campo xml obrigatório.' })
    }

    // Encaminhar para o pipeline de NF-e via chamada HTTP interna (porta 8090)
    // CF-3b: Aceita XML bruto no MESMO formato do upload manual, marcando origem "dfe" e repassando NSU se fornecido
    // FIX 27/11 — FILA: antes esta rota chamava /backend/v1/nfe/upload de forma
    // SINCRONA. O pipeline inteiro rodava dentro deste pedido HTTP e estourava o
    // tempo limite (500), fazendo o worker parar o lote inteiro.
    // Agora so ENFILEIRA e responde imediatamente. O processamento pesado roda no
    // cron 'nfe-ingest-queue-worker' (1 nota por minuto, cada uma em seu pedido).
    let accessKeyFila = ''
    try {
      const mCh = String(xmlContent).match(/Id\s*=\s*["']NFe([0-9]{44})["']/i)
      if (mCh && mCh[1]) accessKeyFila = mCh[1]
      else {
        const mCh2 = String(xmlContent).match(/<chNFe>\s*([0-9]{44})\s*<\/chNFe>/i)
        if (mCh2 && mCh2[1]) accessKeyFila = mCh2[1]
      }
    } catch (_) {}

    let jaNaFila = false
    try {
      if (accessKeyFila) {
        const jaEntrou = $app.findRecordsByFilter(
          'nfe_ingest_queue',
          "access_key = {:k} && status != 'erro'",
          '-created',
          1,
          0,
          { k: accessKeyFila },
        )
        if (jaEntrou && jaEntrou.length > 0) jaNaFila = true
      }
    } catch (_) {}

    if (jaNaFila) {
      return e.json(200, {
        success: true,
        queued: false,
        duplicate: true,
        access_key: accessKeyFila,
        message: 'Documento já está na fila de processamento.',
      })
    }

    try {
      const filaCol = $app.findCollectionByNameOrId('nfe_ingest_queue')
      const fila = new Record(filaCol)
      fila.set('access_key', accessKeyFila)
      fila.set('nsu', String(body.nsu || ''))
      fila.set('source_channel', 'dfe')
      fila.set('status', 'pendente')
      fila.set('attempts', 0)
      fila.set('xml_payload', xmlContent)
      $app.save(fila)

      // marca no ponteiro que o ultimo lote foi aceito na fila
      try {
        const ptrRec = $app.findFirstRecordByFilter('dfe_pointer_state', "id != ''")
        if (ptrRec) {
          ptrRec.set(
            'last_queue_at',
            new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00'),
          )
          const qtd = Number(ptrRec.get('queued_last')) || 0
          ptrRec.set('queued_last', qtd + 1)
          $app.save(ptrRec)
        }
      } catch (_) {}

      console.log(
        '[DFE-INGEST-QUEUED]',
        JSON.stringify({
          accessKey: accessKeyFila,
          nsu: String(body.nsu || ''),
          filaId: fila.id,
          tamanhoXml: String(xmlContent).length,
        }),
      )

      return e.json(200, {
        success: true,
        queued: true,
        access_key: accessKeyFila,
        queue_id: fila.id,
        message: 'Documento enfileirado. O processamento ocorre em segundo plano.',
      })
    } catch (filaErr) {
      return e.json(500, {
        success: false,
        error: 'Falha ao enfileirar: ' + (filaErr.message || String(filaErr)),
      })
    }
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 1. Rota: GET /backend/v1/dfe/status (Worker lê estado do ponteiro e configurações DFe)
routerAdd('GET', '/backend/v1/dfe/status', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  try {
    const headerNames = Object.keys(headersObj)
    console.log(
      '[DFE-AUTH-DEBUG] Rota: GET /backend/v1/dfe/status | Headers recebidos (' +
        headerNames.length +
        '): ' +
        JSON.stringify(headerNames) +
        ' | Query keys: ' +
        JSON.stringify(Object.keys(queryObj)),
    )
  } catch (logErr) {
    console.log('[DFE-AUTH-DEBUG] Falha ao logar headers:', String(logErr))
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }

  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, {
      success: false,
      error: 'Token DFe não fornecido.',
    })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    const dfeEnabled = settingsRec.getBool('dfe_enabled')
    const pollInterval = Number(settingsRec.get('dfe_poll_interval_hours')) || 1
    const companyCnpj = String(settingsRec.getString('company_cnpj') || '').replace(/\D/g, '')

    let pointerRec = null
    try {
      pointerRec = $app.findFirstRecordByFilter('dfe_pointer_state', "id != ''")
    } catch (_) {}

    return e.json(200, {
      success: true,
      dfe_enabled: dfeEnabled,
      poll_interval_hours: pollInterval,
      company_cnpj: companyCnpj,
      pointer: pointerRec
        ? {
            id: pointerRec.id,
            ult_nsu: pointerRec.getString('ult_nsu') || '0',
            max_nsu: pointerRec.getString('max_nsu') || '0',
            is_initialized: pointerRec.getBool('is_initialized'),
            last_poll_at: pointerRec.getString('last_poll_at'),
            last_success_at: pointerRec.getString('last_success_at'),
            last_error: pointerRec.getString('last_error'),
            consecutive_failures: Number(pointerRec.get('consecutive_failures')) || 0,
            cert_cnpj: pointerRec.getString('cert_cnpj'),
            cert_valid_until: pointerRec.getString('cert_valid_until'),
            cert_days_remaining: Number(pointerRec.get('cert_days_remaining')) || 0,
            worker_status: pointerRec.getString('worker_status') || 'offline',
            cstat_last: pointerRec.getString('cstat_last'),
            is_running: pointerRec.getBool('is_running'),
          }
        : null,
    })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 2. Rota: POST /backend/v1/dfe/pointer (Worker atualiza ponteiro e status)
routerAdd('POST', '/backend/v1/dfe/pointer', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  try {
    const headerNames = Object.keys(headersObj)
    console.log(
      '[DFE-AUTH-DEBUG] Rota: POST /backend/v1/dfe/pointer | Headers recebidos (' +
        headerNames.length +
        '): ' +
        JSON.stringify(headerNames) +
        ' | Query keys: ' +
        JSON.stringify(Object.keys(queryObj)),
    )
  } catch (logErr) {
    console.log('[DFE-AUTH-DEBUG] Falha ao logar headers:', String(logErr))
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }

  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, { success: false, error: 'Token DFe não fornecido.' })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    let pointerRec = null
    try {
      pointerRec = $app.findFirstRecordByFilter('dfe_pointer_state', "id != ''")
    } catch (_) {}

    if (!pointerRec) {
      const col = $app.findCollectionByNameOrId('dfe_pointer_state')
      pointerRec = new Record(col)
    }

    // Helper fuso Brasília inline
    let bIso = ''
    try {
      bIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
    } catch (_) {
      bIso = new Date().toISOString()
    }

    if (body.ult_nsu !== undefined) pointerRec.set('ult_nsu', String(body.ult_nsu))
    if (body.max_nsu !== undefined) pointerRec.set('max_nsu', String(body.max_nsu))
    if (body.is_initialized !== undefined)
      pointerRec.set('is_initialized', Boolean(body.is_initialized))
    if (body.is_running !== undefined) pointerRec.set('is_running', Boolean(body.is_running))
    if (body.cstat_last !== undefined) pointerRec.set('cstat_last', String(body.cstat_last))
    if (body.worker_mode !== undefined) pointerRec.set('worker_mode', String(body.worker_mode))

    if (body.consecutive_failures !== undefined) {
      pointerRec.set('consecutive_failures', Number(body.consecutive_failures) || 0)
    }

    if (body.worker_status !== undefined) {
      pointerRec.set('worker_status', String(body.worker_status))
    }

    if (body.last_error !== undefined) {
      pointerRec.set('last_error', String(body.last_error))
    }

    // GUARD: sucesso com cStat 656/496 NAO e sucesso — e bloqueio da SEFAZ.
    // Sem isso, um worker de versao antiga (que ainda manda success:true no 656)
    // fazia o CRM mostrar "saudavel" e esconder que nada foi capturado.
    const cstatNow = String(body.cstat_last || pointerRec.getString('cstat_last') || '')
    const bloqueioSefaz = cstatNow === '656' || cstatNow === '496'
    const sucessoReal = Boolean(body.success) && !bloqueioSefaz

    if (sucessoReal) {
      pointerRec.set('last_success_at', bIso)
      if (body.consecutive_failures === undefined) {
        pointerRec.set('consecutive_failures', 0)
      }
      if (body.last_error === undefined) {
        pointerRec.set('last_error', '')
      }
      if (body.worker_status === undefined) {
        // Se cstat_last for 656 ou 496, status explícito de backoff
        if (String(body.cstat_last || '') === '656' || String(body.cstat_last || '') === '496') {
          pointerRec.set('worker_status', 'backoff_656')
        } else {
          pointerRec.set('worker_status', 'online')
        }
      }
    } else if (body.error) {
      pointerRec.set('last_error', String(body.error))
      if (body.consecutive_failures === undefined) {
        const currentFails = Number(pointerRec.get('consecutive_failures')) || 0
        pointerRec.set('consecutive_failures', currentFails + 1)
        if (currentFails + 1 >= 3 && body.worker_status === undefined) {
          pointerRec.set('worker_status', 'error')
        }
      }
      if (
        body.worker_status === undefined &&
        (Number(pointerRec.get('consecutive_failures')) || 0) >= 1
      ) {
        pointerRec.set('worker_status', 'error')
      }
    }

    pointerRec.set('last_poll_at', bIso)

    if (body.cert_cnpj !== undefined) pointerRec.set('cert_cnpj', String(body.cert_cnpj))
    if (body.cert_valid_until !== undefined)
      pointerRec.set('cert_valid_until', String(body.cert_valid_until))
    if (body.cert_days_remaining !== undefined)
      pointerRec.set('cert_days_remaining', Number(body.cert_days_remaining))

    $app.save(pointerRec)

    return e.json(200, {
      success: true,
      ult_nsu: pointerRec.getString('ult_nsu'),
      max_nsu: pointerRec.getString('max_nsu'),
      is_initialized: pointerRec.getBool('is_initialized'),
      consecutive_failures: Number(pointerRec.get('consecutive_failures')) || 0,
    })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 3. Rota: GET /backend/v1/dfe/commands (Worker lê comandos pendentes - CF-1b)
routerAdd('GET', '/backend/v1/dfe/commands', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  try {
    const headerNames = Object.keys(headersObj)
    console.log(
      '[DFE-AUTH-DEBUG] Rota: GET /backend/v1/dfe/commands | Headers recebidos (' +
        headerNames.length +
        '): ' +
        JSON.stringify(headerNames) +
        ' | Query keys: ' +
        JSON.stringify(Object.keys(queryObj)),
    )
  } catch (logErr) {
    console.log('[DFE-AUTH-DEBUG] Falha ao logar headers:', String(logErr))
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }

  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, { success: false, error: 'Token DFe não fornecido.' })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    const pendingCmds = $app.findRecordsByFilter(
      'dfe_command_queue',
      "status = 'pendente'",
      'created',
      5,
      0,
    )

    const list = []
    for (let i = 0; i < pendingCmds.length; i++) {
      const c = pendingCmds[i]
      list.push({
        id: c.id,
        command: c.getString('command'),
        params: c.get('params') || {},
        created: c.getString('created'),
      })
    }

    return e.json(200, { success: true, commands: list })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 4. Rota: POST /backend/v1/dfe/commands/{id}/ack (Worker atualiza status de comando)
routerAdd('POST', '/backend/v1/dfe/commands/{id}/ack', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  try {
    const headerNames = Object.keys(headersObj)
    console.log(
      '[DFE-AUTH-DEBUG] Rota: POST /backend/v1/dfe/commands/{id}/ack | Headers recebidos (' +
        headerNames.length +
        '): ' +
        JSON.stringify(headerNames) +
        ' | Query keys: ' +
        JSON.stringify(Object.keys(queryObj)),
    )
  } catch (logErr) {
    console.log('[DFE-AUTH-DEBUG] Falha ao logar headers:', String(logErr))
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }

  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, { success: false, error: 'Token DFe não fornecido.' })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    const cmdId = e.request.pathValue('id')
    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    const cmdRec = $app.findRecordById('dfe_command_queue', cmdId)
    if (body.status) {
      cmdRec.set('status', body.status)
    }
    if (body.result_summary) {
      cmdRec.set('result_summary', String(body.result_summary))
    }

    let bIso = ''
    try {
      bIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
    } catch (_) {
      bIso = new Date().toISOString()
    }

    cmdRec.set('executed_at', bIso)
    $app.save(cmdRec)

    return e.json(200, { success: true, id: cmdRec.id, status: cmdRec.getString('status') })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 5. Rota: POST /backend/v1/dfe/history (Registrar backlog zero-impacto ou histórico DFe - D2)
routerAdd('POST', '/backend/v1/dfe/history', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  try {
    const headerNames = Object.keys(headersObj)
    console.log(
      '[DFE-AUTH-DEBUG] Rota: POST /backend/v1/dfe/history | Headers recebidos (' +
        headerNames.length +
        '): ' +
        JSON.stringify(headerNames) +
        ' | Query keys: ' +
        JSON.stringify(Object.keys(queryObj)),
    )
  } catch (logErr) {
    console.log('[DFE-AUTH-DEBUG] Falha ao logar headers:', String(logErr))
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }

  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, { success: false, error: 'Token DFe não fornecido.' })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    const accessKey = String(body.access_key || '').replace(/\D/g, '')
    if (!accessKey || accessKey.length !== 44) {
      return e.json(400, { success: false, error: 'access_key (44 dígitos) obrigatória.' })
    }

    let existingHist = null
    try {
      existingHist = $app.findFirstRecordByFilter('dfe_history', 'access_key = {:key}', {
        key: accessKey,
      })
    } catch (_) {}

    const col = $app.findCollectionByNameOrId('dfe_history')
    const histRec = existingHist || new Record(col)

    histRec.set('access_key', accessKey)
    // Se NSU ausente ou vazio, usa sentinela '0' para consistência e prevenção de erros
    const sanitizedNsu =
      body.nsu !== undefined && body.nsu !== null && String(body.nsu).trim() !== ''
        ? String(body.nsu).trim()
        : '0'
    histRec.set('nsu', sanitizedNsu)
    if (body.schema) histRec.set('schema', String(body.schema))
    if (body.model) histRec.set('model', String(body.model))
    if (body.emitter_cnpj) histRec.set('emitter_cnpj', String(body.emitter_cnpj).replace(/\D/g, ''))
    if (body.emitter_name) histRec.set('emitter_name', String(body.emitter_name))
    if (body.issue_date) histRec.set('issue_date', String(body.issue_date))
    if (body.total_amount !== undefined) histRec.set('total_amount', Number(body.total_amount) || 0)
    if (body.nfe_number) histRec.set('nfe_number', String(body.nfe_number))
    if (body.document_type) histRec.set('document_type', String(body.document_type))
    if (body.is_backlog !== undefined) histRec.set('is_backlog', Boolean(body.is_backlog))
    // Mesmo limite de 5.000 chars do campo (PROVADO em producao, 10/12/2026).
    // Sem truncar, a rota recusa com 400, o worker para o lote ANTES de gravar
    // o evento e o ponteiro NUNCA anda. Era esta a rota que travava o ciclo
    // depois que a rota de evento ja tinha sido corrigida.
    if (body.raw_xml) {
      const cruHist = String(body.raw_xml)
      const LIMITE_HIST = 4800
      if (cruHist.length > LIMITE_HIST) {
        console.log(
          '[DFE-HIST-TRUNC] ' +
            accessKey +
            ': raw_xml ' +
            cruHist.length +
            ' -> ' +
            LIMITE_HIST +
            ' chars',
        )
        histRec.set('raw_xml', cruHist.slice(0, LIMITE_HIST) + '...[TRUNCADO]')
      } else {
        histRec.set('raw_xml', cruHist)
      }
    }

    $app.save(histRec)

    return e.json(200, { success: true, id: histRec.id, access_key: accessKey })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 6. Rota: POST /backend/v1/dfe/event (Worker empurra eventos da SEFAZ: cancelamento, CC-e - D5)
routerAdd('POST', '/backend/v1/dfe/event', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  try {
    const headerNames = Object.keys(headersObj)
    console.log(
      '[DFE-AUTH-DEBUG] Rota: POST /backend/v1/dfe/event | Headers recebidos (' +
        headerNames.length +
        '): ' +
        JSON.stringify(headerNames) +
        ' | Query keys: ' +
        JSON.stringify(Object.keys(queryObj)),
    )
  } catch (logErr) {
    console.log('[DFE-AUTH-DEBUG] Falha ao logar headers:', String(logErr))
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }

  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, { success: false, error: 'Token DFe não fornecido.' })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    const accessKey = String(body.access_key || '').replace(/\D/g, '')
    const eventType = String(body.event_type || '').trim() // '110111' = Cancelamento, '110110' = CC-e

    if (!accessKey || accessKey.length !== 44 || !eventType) {
      return e.json(400, {
        success: false,
        error: 'access_key (44 dígitos) e event_type são obrigatórios.',
      })
    }

    let bIso = ''
    try {
      bIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
    } catch (_) {
      bIso = new Date().toISOString()
    }

    const eventSeq = Number(body.event_seq) || 1

    // ==========================================================
    // EVENTO INFORMATIVO (10/12/2026 — regra do dono)
    // ----------------------------------------------------------
    // Manifestacao do CLIENTE sobre uma nota que NOS emitimos (210200
    // Confirmacao, 210210 Ciencia, 210220 Desconhecimento, 210240 Operacao
    // nao Realizada). Nao e' entrada de mercadoria: o produto ja saiu na
    // venda e o financeiro ja foi gerado. Portanto so registra e sai.
    // ==========================================================
    const tipoInformativo =
      eventType === '210200' ||
      eventType === '210210' ||
      eventType === '210220' ||
      eventType === '210240'
    const ehInformativo = tipoInformativo || body.informativo === true

    const NOMES_EVENTO = {
      110111: 'Cancelamento de NF-e',
      110110: 'Carta de Correção',
      210200: 'Confirmação da Operação (cliente)',
      210210: 'Ciência da Operação (cliente)',
      210220: 'Desconhecimento da Operação (cliente)',
      210240: 'Operação não Realizada (cliente)',
    }
    // G6 — Idempotência do evento: verificar se o evento já existe (access_key + event_type + event_seq)
    let existingEvent = null
    try {
      existingEvent = $app.findFirstRecordByFilter(
        'dfe_events',
        'access_key = {:key} && event_type = {:type} && event_seq = {:seq}',
        { key: accessKey, type: eventType, seq: eventSeq },
      )
    } catch (_) {}

    if (existingEvent) {
      console.log(
        '[DFE-EVENT-DEDUPE]',
        JSON.stringify({
          accessKey: accessKey,
          eventType: eventType,
          eventSeq: eventSeq,
          horarioBrasilia: bIso,
          duplicate: true,
          eventId: existingEvent.id,
        }),
      )
      return e.json(200, {
        success: true,
        duplicate: true,
        event_id: existingEvent.id,
        nfe_found: existingEvent.getBool('nfe_found_in_crm'),
        accounts_payable_marked: existingEvent.getBool('accounts_payable_marked'),
        message: 'Evento SEFAZ já registrado anteriormente. Deduplicação idempotente mantida (G6).',
      })
    }

    // 1. Gravar registro em dfe_events
    const eventCol = $app.findCollectionByNameOrId('dfe_events')
    const eventRec = new Record(eventCol)
    eventRec.set('access_key', accessKey)
    if (body.nsu) eventRec.set('nsu', String(body.nsu))
    eventRec.set('event_type', eventType)
    eventRec.set('event_desc', String(body.event_desc || NOMES_EVENTO[eventType] || 'Evento'))
    eventRec.set('event_seq', eventSeq)
    eventRec.set('event_date', String(body.event_date || bIso))
    if (body.protocol) eventRec.set('protocol', String(body.protocol))
    if (body.justification) eventRec.set('justification', String(body.justification))
    if (body.correction_text) eventRec.set('correction_text', String(body.correction_text))
    // PROVADO em producao em 10/12/2026: POST /api/collections/dfe_events/records com
    // raw_xml de 16.000 chars responde 400 (validation_max_text_constraint, max 5000).
    // Sem truncar, o CRM recusa o evento, o worker para o lote e o ponteiro NUNCA
    // anda — foi o que travou o ciclo por 11 dias. A migration 0231 declarou
    // aplicada mas o limite continua no banco, entao a trava fica aqui.
    const LIMITE_RAW_XML = 4800
    if (body.raw_xml) {
      const cru = String(body.raw_xml)
      if (cru.length > LIMITE_RAW_XML) {
        console.log(
          '[DFE-XML-TRUNC] evento ' +
            accessKey +
            ': raw_xml ' +
            cru.length +
            ' -> ' +
            LIMITE_RAW_XML +
            ' chars',
        )
        eventRec.set('raw_xml', cru.slice(0, LIMITE_RAW_XML) + '...[TRUNCADO]')
      } else {
        eventRec.set('raw_xml', cru)
      }
    }

    // 2. Verificar se a NF-e já foi processada no CRM (D5)
    let processedNfe = null
    try {
      processedNfe = $app.findFirstRecordByFilter('nfe_processed', 'access_key = {:key}', {
        key: accessKey,
      })
    } catch (_) {}

    eventRec.set('nfe_found_in_crm', Boolean(processedNfe))

    let apMarked = false
    let actionSummary = ''

    if (ehInformativo) {
      // Manifestacao de cliente: SO informacao. Nao toca contas a pagar,
      // nao mexe em estoque, nao reclassifica nfe_processed.
      actionSummary =
        'Manifestação do cliente registrada (informativo). Sem efeito em estoque ou financeiro.'
      console.log(
        '[DFE-EVENT-MANIFESTACAO]',
        JSON.stringify({
          accessKey: accessKey,
          eventType: eventType,
          desc: NOMES_EVENTO[eventType] || '',
          horarioBrasilia: bIso,
          efeito: 'informativo',
        }),
      )
    } else if (processedNfe) {
      if (eventType === '110111') {
        // D5 — EVENTO-CANCEL: NF-e já processada cancelada!
        // Marcar contas a pagar correspondente como "cancelado" com observação explícita
        // NUNCA apagar o lançamento; NUNCA tocar estoque!
        processedNfe.set('status', 'cancelada')
        processedNfe.set(
          'exception_reason',
          'NF-e CANCELADA NA SEFAZ (Evento 110111 recebido via DFe). Protocolo: ' +
            (body.protocol || 'N/A') +
            '. Justificativa: ' +
            (body.justification || 'Não informada'),
        )
        $app.save(processedNfe)

        // Buscar e marcar contas a pagar vinculadas a esta chave
        try {
          const payables = $app.findRecordsByFilter(
            'accounts_payable',
            'nfe_access_key = {:key}',
            'created',
            50,
            0,
            { key: accessKey },
          )
          for (let p = 0; p < payables.length; p++) {
            const ap = payables[p]
            ap.set('status', 'cancelado')
            const existingNotes = ap.getString('notes') || ''
            ap.set(
              'notes',
              existingNotes +
                ' [D5: NF cancelada na SEFAZ — NÃO PAGAR. Evento DFe em ' +
                bIso +
                ']',
            )
            $app.save(ap)
            apMarked = true
          }
        } catch (apErr) {
          console.log('[DFE-EVENT-AP-ERR]', String(apErr))
        }

        // Criar registro de alerta no painel de exceções (nfe_price_queue) para destaque visual (D5)
        try {
          const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')
          const alertRec = new Record(queueCol)
          alertRec.set('nfe', processedNfe.id)
          alertRec.set('access_key', accessKey)
          alertRec.set(
            'description',
            'ALERTA: NF-e CANCELADA NA SEFAZ — Contas a pagar bloqueadas (NÃO PAGAR)',
          )
          alertRec.set('status', 'pendente')
          alertRec.set('item_type', 'excecao')
          alertRec.set(
            'resolution_notes',
            'Cancelamento oficial SEFAZ via DFe. Justificativa: ' + (body.justification || 'N/A'),
          )
          $app.save(alertRec)
        } catch (_) {}

        actionSummary =
          'Cancelamento aplicado: NF marcada como cancelada e contas a pagar bloqueadas (não pagar).'
        console.log(
          '[DFE-EVENT-CANCEL]',
          JSON.stringify({
            accessKey: accessKey,
            action: 'contas_a_pagar_canceladas_nao_pagar',
            horarioBrasilia: bIso,
          }),
        )
      } else if (eventType === '110110') {
        // CC-e: Carta de correção anexada às notas da NF
        const currentNotes = processedNfe.getString('notes') || ''
        processedNfe.set(
          'notes',
          currentNotes +
            '\n[CC-e ' +
            bIso +
            ']: ' +
            (body.correction_text || 'Carta de correção registrada via DFe'),
        )
        $app.save(processedNfe)
        actionSummary = 'CC-e anexada às notas da NF-e com sucesso.'
      } else {
        actionSummary = 'Evento recebido e anexado à NF-e processada.'
      }
    } else {
      actionSummary =
        'Evento de NF-e nunca processada no CRM. Gravado apenas no log/dfe_events (D5).'
      console.log(
        '[DFE-EVENT-UNMATCHED-LOG]',
        JSON.stringify({ accessKey: accessKey, eventType: eventType, action: 'log_only' }),
      )
    }

    eventRec.set('accounts_payable_marked', apMarked)
    $app.save(eventRec)

    return e.json(200, {
      success: true,
      event_id: eventRec.id,
      nfe_found: Boolean(processedNfe),
      accounts_payable_marked: apMarked,
      action: actionSummary,
    })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 7. Rota Administrativa: Gerar / Revogar Token DFe Dedicado (Frontend / Settings)
routerAdd('POST', '/backend/v1/dfe/token/manage', (e) => {
  const authUser = e.auth
  if (!authUser || authUser.getString('role') !== 'admin') {
    return e.json(403, { success: false, error: 'Acesso restrito a administradores.' })
  }

  let body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {
    body = {}
  }

  const action = body.action || 'generate' // 'generate' | 'revoke'

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações não encontradas.' })
    }

    if (action === 'generate') {
      const newToken = $security.randomString(48)
      settingsRec.set('dfe_worker_token', newToken)
      settingsRec.set('dfe_token_active', true)
      $app.save(settingsRec)

      return e.json(200, {
        success: true,
        action: 'generate',
        token: newToken,
        message: 'Novo Token DFe gerado com sucesso. Copie e configure no worker Node.js.',
      })
    } else if (action === 'revoke') {
      settingsRec.set('dfe_worker_token', '')
      settingsRec.set('dfe_token_active', false)
      $app.save(settingsRec)

      return e.json(200, {
        success: true,
        action: 'revoke',
        message: 'Token DFe revogado com sucesso. O worker perderá o acesso no próximo ciclo.',
      })
    } else {
      return e.json(400, { success: false, error: 'Ação inválida. Use generate ou revoke.' })
    }
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 8. Rota Administrativa: Enfileirar Comando "Consultar Agora" ou "Importação Retroativa" (CF-1b)
routerAdd('POST', '/backend/v1/dfe/commands/enqueue', (e) => {
  const authUser = e.auth
  if (!authUser || authUser.getString('role') !== 'admin') {
    return e.json(403, { success: false, error: 'Acesso restrito a administradores.' })
  }

  let body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {
    body = {}
  }

  const command = body.command || 'consultar_agora'
  const params = body.params || {}

  try {
    const col = $app.findCollectionByNameOrId('dfe_command_queue')
    const cmdRec = new Record(col)
    cmdRec.set('command', command)
    cmdRec.set('params', params)
    cmdRec.set('status', 'pendente')
    cmdRec.set('created_by', authUser.id)
    $app.save(cmdRec)

    return e.json(200, {
      success: true,
      id: cmdRec.id,
      command: command,
      message: 'comando enfileirado — executa no próximo ciclo do worker',
    })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})

// 9. Rota DFe: POST /backend/v1/dfe/key-download (Download / Entrega de XML da SEFAZ por chave)
// Chamado pelo Worker DFe (autenticado por Token DFe) para entregar o XML baixado por chave OU
// para reportar erro caso a SEFAZ não devolva o XML da chave de 44 dígitos.
// O XML oficial recebido entra diretamente no pipeline normal via POST /backend/v1/nfe/upload,
// preservando auditoria do rastro (auditTrail: arquivo PDF, remetente, origem).
routerAdd('POST', '/backend/v1/dfe/key-download', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }
  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  if (!token) {
    return e.json(401, { success: false, error: 'Token DFe não fornecido.' })
  }

  try {
    const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
    if (!settingsRec) {
      return e.json(500, { success: false, error: 'Configurações do sistema não encontradas.' })
    }

    const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
    const tokenActive = settingsRec.getBool('dfe_token_active')

    if (!dfeToken || !tokenActive || token !== dfeToken) {
      return e.json(403, { success: false, error: 'Token DFe inválido, inativo ou revogado.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {
      body = {}
    }

    const accessKey = String(body.access_key || '').replace(/\D/g, '')
    const xmlContent = body.xml || body.xml_content || ''
    const commandId = body.command_id || ''
    const downloadFailed = Boolean(body.failed || !xmlContent)
    const failureReason =
      body.error || body.reason || 'SEFAZ não retornou o XML oficial para a chave.'
    const auditTrail = body.audit_trail || body.audit || {}

    // Fuso Brasília
    let bIso = ''
    try {
      bIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
    } catch (_) {
      bIso = new Date().toISOString()
    }

    // Se o worker informou falha no download da SEFAZ
    if (downloadFailed || !xmlContent) {
      console.log(
        '[DFE-KEY-DOWNLOAD-FAILED]',
        JSON.stringify({
          accessKey: accessKey,
          horarioBrasilia: bIso,
          error: failureReason,
          auditTrail: auditTrail,
        }),
      )

      // Encaminhar para a Fila de Revisão com alerta claro
      try {
        const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')
        const qRec = new Record(queueCol)
        qRec.set('access_key', accessKey)
        qRec.set('supplier_code', '')
        qRec.set(
          'description',
          'DANFE em PDF: XML não retornado pela SEFAZ para a chave ' +
            accessKey +
            ' — motivo: ' +
            failureReason,
        )
        qRec.set('status', 'pendente')
        qRec.set('item_type', 'excecao')
        qRec.set(
          'resolution_notes',
          'Origem DANFE PDF: ' + JSON.stringify(auditTrail) + ' | Erro SEFAZ: ' + failureReason,
        )
        $app.save(qRec)
      } catch (qErr) {
        console.log('[DFE-KEY-DOWNLOAD-QUEUE-ERR]', String(qErr))
      }

      // Se havia um comando na fila associado, marcar como erro
      if (commandId) {
        try {
          const cmdRec = $app.findRecordById('dfe_command_queue', commandId)
          cmdRec.set('status', 'erro')
          cmdRec.set('result_summary', 'Falha no download SEFAZ: ' + failureReason)
          cmdRec.set('executed_at', bIso)
          $app.save(cmdRec)
        } catch (_) {}
      }

      return e.json(200, {
        success: false,
        status: 'fila_revisao',
        access_key: accessKey,
        error: failureReason,
        message: 'XML não veio da SEFAZ. Encaminhado para a Fila de Revisão com alerta claro.',
      })
    }

    // Se veio o XML da SEFAZ: Ingestão normal no pipeline com rastro de auditoria
    // FIX 27/11: mesmo defeito do /dfe/ingest — APP_URL nao existe, caia no 127.0.0.1:8090.
    const appUrl = String(
      $os.getenv('APP_URL') ||
        $os.getenv('SITE_URL') ||
        'https://crm-whatsapp-integracao-aee3e.goskip.app',
    ).replace(/\/+$/, '')
    const uploadRes = $http.send({
      url: appUrl + '/backend/v1/nfe/upload',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        xml: xmlContent,
        source_channel: auditTrail.origin || 'danfe_pdf',
        pdf_audit_trail: auditTrail,
      }),
      timeout: 60,
    })

    let respData = {}
    try {
      respData = JSON.parse(uploadRes.rawText)
    } catch (_) {
      respData = { status: uploadRes.statusCode, raw: uploadRes.rawText }
    }

    // Se havia um comando na fila, marcar como concluído
    if (commandId) {
      try {
        const cmdRec = $app.findRecordById('dfe_command_queue', commandId)
        cmdRec.set('status', 'concluido')
        cmdRec.set(
          'result_summary',
          'XML baixado da SEFAZ com sucesso e processado no pipeline. Chave: ' + accessKey,
        )
        cmdRec.set('executed_at', bIso)
        $app.save(cmdRec)
      } catch (_) {}
    }

    console.log(
      '[DFE-KEY-DOWNLOAD-SUCCESS]',
      JSON.stringify({
        accessKey: accessKey,
        horarioBrasilia: bIso,
        uploadStatusCode: uploadRes.statusCode,
        auditTrail: auditTrail,
      }),
    )

    return e.json(uploadRes.statusCode, {
      success: true,
      access_key: accessKey,
      pipeline_result: respData,
      audit_trail: auditTrail,
    })
  } catch (err) {
    return e.json(500, { success: false, error: err.message || String(err) })
  }
})
