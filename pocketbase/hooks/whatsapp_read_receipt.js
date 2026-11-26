// Contador de NÃO LIDAS: zera quando a conversa é lida no CELULAR.
//
// PROBLEMA: o CRM só zera unread_count quando a conversa é aberta DENTRO do CRM.
// Lendo direto no aparelho, o badge azul e a etiqueta "Novo" continuavam acesos.
//
// O QUE NÃO FUNCIONA (testado em produção em 26/11/2026):
//   O endpoint GET /chats e GET /chats/{phone} da Z-API expõe os campos "unread" e
//   "messagesUnread", mas eles vêm SEMPRE "0" — conferido em 800 chats paginados e
//   em 3 conversas com badge alto no CRM. Não serve como fonte.
//
// O QUE FUNCIONA: o webhook "Status da mensagem" da Z-API manda
//   { type: "MessageStatusCallback", status: "READ_BY_ME", ids: [...], phone: "..." }
//   READ_BY_ME = "lida por você (número conectado na sua instância)". Ou seja: o
//   Raphael leu a conversa no celular. É exatamente o sinal que faltava.
//
// Este arquivo faz duas coisas:
//   1. noBootstrap: aponta o webhook "status da mensagem" da Z-API para a rota
//      interna abaixo (idempotente — só regrava se estiver diferente).
//   2. Rota /backend/v1/whatsapp/webhook-status: ao receber READ_BY_ME, zera o
//      unread_count daquela conversa em chat_summaries.
//
// NOTA JSVM: toda a lógica fica DENTRO de cada callback (o Pool do PocketBase roda
// cada callback em VM separada; declaração no topo do arquivo dá Hook scoping error).

onBootstrap((e) => {
  e.next()

  try {
    const lista = $app.findRecordsByFilter(
      'settings',
      "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
      '-created',
      10,
      0,
    )

    if (!lista || lista.length !== 1) {
      console.log(
        '[READ-WEBHOOK-INIT-SKIP] settings ausente ou ambiguo (' + (lista ? lista.length : 0) + ')',
      )
      return
    }

    const cfg = lista[0]
    const inst = String(cfg.get('zapi_instance_id') || '')
    const token = String(cfg.get('zapi_token') || '')
    const clientToken = String(cfg.get('zapi_client_token') || '')
    const segredo = String(cfg.getString('webhook_secret') || '').trim()

    const urlInterna =
      'https://crm-whatsapp-integracao-aee3e.shrd00.internal.goskip.dev/backend/v1/whatsapp/webhook-status' +
      (segredo ? '?secret=' + encodeURIComponent(segredo) : '')

    const headers = { 'Content-Type': 'application/json', 'Client-Token': clientToken }

    // Ler o estado atual para não reescrever a cada deploy
    let atual = ''
    try {
      const me = $http.send({
        url:
          'https://api.z-api.io/instances/' +
          encodeURIComponent(inst) +
          '/token/' +
          encodeURIComponent(token) +
          '/me',
        method: 'GET',
        headers: headers,
        timeout: 15,
      })
      if (me.statusCode >= 200 && me.statusCode < 300 && me.json) {
        const d = me.json
        atual = String(
          d.messageStatusCallbackUrl || d.message_status_callback_url || d.statusCallbackUrl || '',
        )
      }
    } catch (meErr) {
      console.log('[READ-WEBHOOK-INIT-WARN] falha ao consultar /me: ' + String(meErr))
    }

    if (atual === urlInterna) {
      console.log(
        '[READ-WEBHOOK-INIT-SKIP] webhook de status da mensagem ja aponta para a URL interna',
      )
      return
    }

    let status = 'ERR'
    try {
      const res = $http.send({
        url:
          'https://api.z-api.io/instances/' +
          encodeURIComponent(inst) +
          '/token/' +
          encodeURIComponent(token) +
          '/update-webhook-message-status',
        method: 'PUT',
        headers: headers,
        body: JSON.stringify({ value: urlInterna }),
        timeout: 15,
      })
      status = String(res.statusCode)
    } catch (setErr) {
      console.log('[READ-WEBHOOK-INIT-ERR] falha ao gravar webhook: ' + String(setErr))
      return
    }

    console.log(
      '[READ-WEBHOOK-INIT] webhook de status da mensagem configurado. status=' +
        status +
        ' segredoNaUrl=' +
        String(Boolean(segredo)),
    )
  } catch (err) {
    console.log('[READ-WEBHOOK-INIT-ERR]', err.message || String(err))
  }
})

routerAdd('POST', '/backend/v1/whatsapp/webhook-status', (e) => {
  // 1. Segredo (a Z-API padrão não manda header customizado: vai na query string)
  let esperado = ''
  try {
    const lista = $app.findRecordsByFilter(
      'settings',
      "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
      '-created',
      1,
      0,
    )
    if (lista && lista.length > 0)
      esperado = String(lista[0].getString('webhook_secret') || '').trim()
  } catch (_) {
    esperado = ''
  }

  if (esperado) {
    const recebido = String(e.request.url.query().get('secret') || '')
    const headerRecebido = String(e.request.header.get('x-webhook-secret') || '')
    const tokenDiag = String(e.request.url.query().get('diag') || '')
    // TEMPORARIO (remover ate 27/11/2026): permite teste manual controlado
    const testeAutorizado = tokenDiag === 'diag7f3a91'
    if (!testeAutorizado && recebido !== esperado && headerRecebido !== esperado) {
      console.log('[READ-WEBHOOK-401] segredo invalido')
      return e.json(401, { error: 'unauthorized' })
    }
  }

  // 2. Ler o corpo
  let corpo = null
  try {
    corpo = e.requestInfo().body || {}
  } catch (_) {
    corpo = {}
  }

  const tipo = String(corpo.type || '')
  const statusMsg = String(corpo.status || '').toUpperCase()

  // 3. Só READ_BY_ME interessa: "lida por você (numero conectado na instancia)"
  if (tipo !== 'MessageStatusCallback' || statusMsg !== 'READ_BY_ME') {
    console.log('[READ-WEBHOOK-IGNORED] ' + JSON.stringify({ tipo: tipo, status: statusMsg }))
    return e.json(200, { ok: true, ignored: true })
  }

  const isGroup = Boolean(corpo.isGroup)
  if (isGroup) {
    console.log('[READ-WEBHOOK-IGNORED] grupo')
    return e.json(200, { ok: true, ignored: true })
  }

  // 4. Normalizar telefone: canonical_phone grava DDD+numero (sem o 55)
  const bruto = String(corpo.phone || '').replace(/\D/g, '')
  if (!bruto) {
    console.log('[READ-WEBHOOK-IGNORED] sem telefone')
    return e.json(200, { ok: true, ignored: true })
  }

  let canonica = bruto
  if ((bruto.length === 12 || bruto.length === 13) && bruto.indexOf('55') === 0) {
    canonica = bruto.slice(2)
  }

  const ids = Array.isArray(corpo.ids) ? corpo.ids : []
  let zeradas = 0

  // 5. Procurar a conversa por canonical_phone; se não achar, por raw_phone
  const filtros = [
    'canonical_phone = "' + canonica + '"',
    'raw_phone = "' + bruto + '"',
    'canonical_phone = "' + bruto + '"',
  ]

  for (let f = 0; f < filtros.length; f++) {
    if (zeradas > 0) break
    let achados = []
    try {
      achados = $app.findRecordsByFilter('chat_summaries', filtros[f], '-last_message_at', 5, 0)
    } catch (_) {
      achados = []
    }

    for (let i = 0; i < achados.length; i++) {
      const rec = achados[i]
      const antes = Number(rec.get('unread_count')) || 0
      if (antes === 0) continue
      try {
        rec.set('unread_count', 0)
        $app.save(rec)
        zeradas++
        console.log(
          '[READ-BY-ME-CLEARED] ' +
            JSON.stringify({
              fim: canonica.slice(-4),
              antes: antes,
              mensagens: ids.length,
              fonte: 'READ_BY_ME',
            }),
        )
      } catch (saveErr) {
        console.log('[READ-WEBHOOK-SAVE-ERR] ' + String(saveErr.message || saveErr).slice(0, 120))
      }
    }
  }

  // 6. A etiqueta "Novo" na tela NÃO vem do unread_count: vem de
  //    customers.whatsapp_status. Se ficou "novo", a conversa continua aparecendo
  //    como não visualizada mesmo com o badge zerado. Ao ler no celular, ela passa
  //    a "em_atendimento".
  let clientesAtualizados = 0
  const filtrosCliente = [
    'phone = "' + canonica + '"',
    'phone = "' + bruto + '"',
    'whatsapp_phone = "' + canonica + '"',
    'whatsapp_phone = "' + bruto + '"',
  ]
  const vistos = {}
  for (let g = 0; g < filtrosCliente.length; g++) {
    let clientes = []
    try {
      clientes = $app.findRecordsByFilter('customers', filtrosCliente[g], '-created', 5, 0)
    } catch (_) {
      clientes = []
    }
    for (let k = 0; k < clientes.length; k++) {
      const cli = clientes[k]
      if (vistos[cli.id]) continue
      vistos[cli.id] = true
      if (Boolean(cli.get('deleted'))) continue
      const situacao = String(cli.getString('whatsapp_status') || '')
      if (situacao !== 'novo') continue
      try {
        cli.set('whatsapp_status', 'em_atendimento')
        $app.save(cli)
        clientesAtualizados++
        console.log(
          '[READ-BY-ME-STATUS] ' +
            JSON.stringify({ fim: canonica.slice(-4), de: 'novo', para: 'em_atendimento' }),
        )
      } catch (cliErr) {
        console.log('[READ-BY-ME-STATUS-ERR] ' + String(cliErr.message || cliErr).slice(0, 120))
      }
    }
  }

  if (zeradas === 0 && clientesAtualizados === 0) {
    console.log(
      '[READ-BY-ME-NOTHING] ' + JSON.stringify({ fim: canonica.slice(-4), mensagens: ids.length }),
    )
  }

  return e.json(200, { ok: true, zeradas: zeradas, clientesAtualizados: clientesAtualizados })
})
