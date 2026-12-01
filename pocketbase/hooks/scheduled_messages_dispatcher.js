// Disparo programado de mensagens no WhatsApp, feito pelo próprio CRM.
//
// PEDIDO (30/11): "não dá para criar uma automação no CRM para disparos
// programados?" — sim, e aqui está. Antes disso, um disparo marcado para daqui
// a três semanas dependia de um agente externo acordar naquele dia; se ele
// falhasse, ninguém ficava sabendo. Agora o CRM guarda a mensagem, dispara
// sozinho e registra o resultado na tela.
//
// COMO FUNCIONA
// - A cada 5 minutos procura em `scheduled_messages` o que está `pendente` com
//   `send_at` já vencido e manda pela Z-API (mesmas credenciais e mesmo padrão
//   de telefone do /backend/v1/whatsapp/send-message).
// - Ao enviar, grava `webhook_received` com fromMe=true, igual ao envio normal,
//   para a mensagem aparecer no histórico da conversa do cliente.
// - Falhou? Volta para `pendente`, soma uma tentativa e guarda o erro. Na 3ª
//   tentativa vira `erro` e PARA — nada de laço tentando para sempre.
// - NUNCA reenvia o que já foi marcado `enviado`.
//
// ⚠️ O agendamento é gravado em BRASÍLIA e o `send_at` é comparado já convertido.
// Ou seja: se ele marcar 10:00 no CRM, sai 10:00 daqui — não 10:00 UTC (que
// seria 07:00 daqui). Foi exatamente o erro do lembrete de 31/12.
//
// COMO O CÁLCULO DO VALE TRANSPORTE SE LIGA A ISTO
// O vale transporte não precisa de uma regra própria aqui: basta criar uma
// scheduled_messages com kind='vale_transporte' e o texto já montado. O hook
// que calcula o vale (financial_module.js) pode gravar essa linha no mesmo
// momento em que gera os lançamentos. Assim, "calcular" e "avisar quem paga"
// passam a ser o mesmo evento, sem ninguém no meio.

cronAdd('scheduled-messages-dispatcher', '*/5 * * * *', () => {
  console.log('[SCHED-MSG-CRON-START]', new Date().toISOString())

  // ---------- credenciais Z-API (mesma regra do envio normal) ----------
  let configRec = null
  try {
    const configs = $app.findRecordsByFilter(
      'settings',
      "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
      '-created',
      10,
      0,
    )
    if (configs && configs.length > 0) configRec = configs[0]
  } catch (errConf) {
    console.log('[SCHED-MSG-CRON-ABORT]', 'Erro ao ler settings: ' + String(errConf))
    return
  }

  if (!configRec) {
    console.log('[SCHED-MSG-CRON-ABORT]', 'Credenciais Z-API não configuradas')
    return
  }

  const zapiInstance = String(configRec.get('zapi_instance_id') || '')
  const zapiToken = String(configRec.get('zapi_token') || '')
  const zapiClientToken = String(configRec.get('zapi_client_token') || '')
  const zapiHeaders = {
    'Content-Type': 'application/json',
    'Client-Token': zapiClientToken,
  }

  // ---------- o que já venceu ----------
  // Compara em horário de Brasília: o send_at gravado já é local, então
  // o "agora" também precisa ser local para a conta fechar.
  const agoraBr = new Date(Date.now() - 3 * 3600 * 1000)
  const agoraIso = agoraBr.toISOString().replace('Z', '')

  let pendentes = []
  try {
    pendentes = $app.findRecordsByFilter(
      'scheduled_messages',
      "status = 'pendente' && send_at <= {:agora}",
      'send_at',
      50,
      0,
      { agora: agoraIso },
    )
  } catch (errBusca) {
    // Fallback: alguns filtros de data recusam string; busca simples e compara aqui
    try {
      const todos = $app.findRecordsByFilter(
        'scheduled_messages',
        "status = 'pendente'",
        'send_at',
        100,
        0,
      )
      pendentes = []
      for (let i = 0; i < todos.length; i++) {
        const raw = String(todos[i].getString('send_at') || '')
        const limpo = raw.replace('T', ' ').replace('Z', '').slice(0, 19)
        if (limpo && limpo <= agoraIso.slice(0, 19)) pendentes.push(todos[i])
      }
    } catch (errBusca2) {
      console.log('[SCHED-MSG-CRON-ABORT]', 'Falha ao buscar pendentes: ' + String(errBusca2))
      return
    }
  }

  if (!pendentes || pendentes.length === 0) {
    console.log('[SCHED-MSG-CRON] nada vencido')
    return
  }

  const webhookCol = $app.findCollectionByNameOrId('webhook_received')
  let enviados = 0
  let erros = 0

  for (let i = 0; i < pendentes.length; i++) {
    const msg = pendentes[i]
    const msgId = msg.id
    const texto = String(msg.getString('message') || '').trim()
    const nomeDestino = String(msg.getString('recipient_name') || '')

    // normaliza telefone: só dígitos, com DDI
    let phone = String(msg.getString('phone') || '').replace(/\D/g, '')
    if (phone.length === 10 || phone.length === 11) phone = '55' + phone

    if (!phone || phone.length < 12 || phone.length > 13) {
      msg.set('status', 'erro')
      msg.set('last_error', 'Telefone inválido: ' + String(msg.getString('phone') || ''))
      try {
        $app.save(msg)
      } catch (_) {}
      erros++
      continue
    }

    if (!texto) {
      msg.set('status', 'erro')
      msg.set('last_error', 'Mensagem vazia')
      try {
        $app.save(msg)
      } catch (_) {}
      erros++
      continue
    }

    // ⚠️ TRAVA DE TESTE (01/12): uma mensagem de teste foi para um CLIENTE real
    // (55 83 9855-5000), que estava conversando sobre bucha de bandeja, e ficou
    // como última mensagem da conversa dele. Teste só existe para o número do
    // dono: qualquer coisa marcada como teste vai para outro número → BLOCA.
    const ehTeste = String(msg.getString('kind') || '').indexOf('teste') === 0
    const NUMERO_DO_DONO = '5511947518805'
    if (ehTeste && phone !== NUMERO_DO_DONO) {
      msg.set('status', 'erro')
      msg.set('last_error', 'Teste bloqueado: destino diferente do numero do dono (' + phone + ')')
      try {
        $app.save(msg)
      } catch (_) {}
      erros++
      console.log('[SCHED-MSG-TESTE-BLOQUEADO]', JSON.stringify({ id: msgId, phone: phone }))
      continue
    }

    // marca como enviando para o cron não pegar de novo
    msg.set('status', 'enviando')
    try {
      $app.save(msg)
    } catch (_) {}

    let ok = false
    let detalhe = ''
    let httpStatus = 0

    try {
      const url =
        'https://api.z-api.io/instances/' +
        encodeURIComponent(zapiInstance) +
        '/token/' +
        encodeURIComponent(zapiToken) +
        '/send-text'

      const res = $http.send({
        url: url,
        method: 'POST',
        headers: zapiHeaders,
        body: JSON.stringify({ phone: phone, message: texto }),
        timeout: 20,
      })

      httpStatus = res.statusCode
      if (res.statusCode >= 200 && res.statusCode < 300) {
        ok = true
      } else {
        const corpo = res.json || res.body || {}
        detalhe =
          'Z-API ' +
          res.statusCode +
          ': ' +
          (corpo.message || corpo.error || String(res.body || ''))
      }
    } catch (errHttp) {
      detalhe = errHttp.message || String(errHttp)
    }

    if (ok) {
      const sentAtIso = new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
      const messageId = 'agent_' + Date.now() + '_' + $security.randomString(6)

      msg.set('status', 'enviado')
      msg.set('sent_at', sentAtIso)
      msg.set('zapi_message_id', messageId)
      msg.set('last_error', '')
      try {
        $app.save(msg)
      } catch (errSave) {
        console.log('[SCHED-MSG-CRON-SAVE-ERR]', String(errSave).slice(0, 200))
      }

      // aparece no histórico da conversa, como no envio manual.
      // Nomes conferidos no schema real de webhook_received: fromMe, text, messageId
      // (não from_me/message/message_id) — chutar aqui fazia a mensagem não aparecer.
      try {
        const w = new Record(webhookCol)
        w.set('phone', phone)
        w.set('text', texto)
        w.set('fromMe', true)
        w.set('status', 'agent_sent')
        w.set('messageId', messageId)
        w.set('type', 'text')
        $app.save(w)
      } catch (errW) {
        console.log('[SCHED-MSG-CRON-WEBHOOK-ERR]', String(errW).slice(0, 200))
      }

      enviados++
      console.log(
        '[SCHED-MSG-ENVIADO]',
        JSON.stringify({ id: msgId, destino: nomeDestino, http: httpStatus }),
      )
    } else {
      const tentativas = Number(msg.getInt('attempts') || 0) + 1
      msg.set('attempts', tentativas)
      msg.set('last_error', String(detalhe).slice(0, 900))
      // 3 tentativas e para: melhor avisar no painel do que insistir calado
      msg.set('status', tentativas >= 3 ? 'erro' : 'pendente')
      try {
        $app.save(msg)
      } catch (_) {}

      erros++
      console.log(
        '[SCHED-MSG-FALHOU]',
        JSON.stringify({ id: msgId, tentativa: tentativas, erro: String(detalhe).slice(0, 200) }),
      )
    }
  }

  console.log(
    '[SCHED-MSG-CRON-FIM]',
    JSON.stringify({ processados: pendentes.length, enviados: enviados, erros: erros }),
  )
})

// Rota de teste: cria uma mensagem para o próprio dono, daqui a N minutos.
// Serve para provar o caminho inteiro sem esperar um agendamento real.
// POST /backend/v1/scheduled/test  { minutes: 1, text: "..." }
routerAdd(
  'POST',
  '/backend/v1/scheduled/test',
  (e) => {
    const body = e.requestInfo().body || {}
    const minutos = Number(body.minutes || 1)
    const texto = String(
      body.text || 'Teste do disparo programado do CRM. Se você recebeu isto, funciona.',
    )

    const quando = new Date(Date.now() - 3 * 3600 * 1000 + minutos * 60 * 1000)
      .toISOString()
      .replace('Z', '-03:00')

    try {
      const col = $app.findCollectionByNameOrId('scheduled_messages')
      const novo = new Record(col)
      novo.set('phone', '5511947518805') // número de teste do dono (final 8805)
      novo.set('recipient_name', 'Raphael (teste)')
      novo.set('message', texto)
      novo.set('send_at', quando)
      novo.set('status', 'pendente')
      novo.set('kind', 'teste')
      novo.set('attempts', 0)
      $app.save(novo)

      return e.json(200, { ok: true, id: novo.id, send_at: quando, minutes: minutos })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)
