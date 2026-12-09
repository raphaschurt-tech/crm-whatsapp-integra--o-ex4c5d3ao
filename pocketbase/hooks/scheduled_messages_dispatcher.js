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
// ⚠️ ARMADILHA RESOLVIDA EM 09/12 — DISPARO ADIANTADO
// Uma mensagem marcada para 09:39 saiu às 09:35, na hora em que foi salva.
// Causa: a busca por data não devolvia o registro e o código caía num plano B
// que comparava TEXTO:
//     '2026-12-09 12:39:00' <= '2026-12-09T09:35:00'   -> VERDADEIRO
// (no 11º caractere, espaço 0x20 é MENOR que a letra 'T' 0x54). Ou seja:
// qualquer horário do mesmo dia passava, independente da hora.
// Agora o vencimento é comparado em DATA (milissegundos), nunca como texto.
//
// REPETIÇÃO E CONTAS (09/12)
// - repeat_rule semanal/mensal/anual: depois de enviar, o próprio cron cria a
//   próxima ocorrência (mesma hora do dia; dia 31 vira o último dia do mês).
// - due_date + lead_days: aviso de vencimento de conta (luz, telefone, o que
//   não vem no DDA). Depois de avisar, agenda o aviso do mês seguinte.
//
// COMO O CÁLCULO DO VALE TRANSPORTE SE LIGA A ISTO
// O vale transporte não precisa de uma regra própria aqui: basta criar uma
// scheduled_messages com kind='vale_transporte' e o texto já montado. O hook
// que calcula o vale (financial_module.js) pode gravar essa linha no mesmo
// momento em que gera os lançamentos.

cronAdd('scheduled-messages-dispatcher', '*/5 * * * *', () => {
  console.log('[SCHED-MSG-CRON-START]', new Date().toISOString())

  // ---------- auxiliares DENTRO do callback ----------
  // ⚠️ O JSVM do Skip roda cada callback em um pool de VM separado: função
  // declarada no topo do arquivo NÃO existe aqui dentro (Hook scoping error).
  // Tudo o que este ciclo usa tem de estar declarado aqui.

  // Converte a data do registro em milissegundos.
  // Aceita 'AAAA-MM-DD HH:MM:SS.sssZ' (UTC, como o PocketBase devolve)
  // e 'AAAA-MM-DDTHH:MM:SS-03:00' (como a tela grava).
  function schedParaMs(raw) {
    const s = String(raw || '').trim()
    if (!s) return null
    const iso = s.indexOf('T') >= 0 ? s : s.replace(' ', 'T')
    const ms = new Date(iso).getTime()
    return isNaN(ms) ? null : ms
  }

  // Último dia do mês (mes 0..11). Usado para vencimento dia 31 / 29-02:
  // o dia nunca "vaza" para o mês seguinte.
  function schedUltimoDia(ano, mes) {
    return new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate()
  }

  function sched2(n) {
    return n < 10 ? '0' + n : String(n)
  }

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

  // ---------- o que já venceu (comparado em DATA, nunca em texto) ----------
  const agoraMs = Date.now()

  let pendentes = []
  try {
    const todos = $app.findRecordsByFilter(
      'scheduled_messages',
      "status = 'pendente'",
      'send_at',
      200,
      0,
    )
    for (let i = 0; i < todos.length; i++) {
      const ms = schedParaMs(todos[i].getString('send_at'))
      if (ms === null) {
        // data ilegível: não dispara e avisa no painel em vez de mandar errado
        try {
          const m = todos[i]
          m.set('status', 'erro')
          m.set('last_error', 'Data de envio ilegível: ' + String(m.getString('send_at') || ''))
          $app.save(m)
        } catch (_) {}
        continue
      }
      if (ms <= agoraMs) pendentes.push(todos[i])
    }
  } catch (errBusca) {
    console.log('[SCHED-MSG-CRON-ABORT]', 'Falha ao buscar pendentes: ' + String(errBusca))
    return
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

      // ==============================================================
      // REPETIÇÃO (09/12): semanal / mensal / anual.
      // Gerar a PRÓXIMA ocorrência aqui, depois do envio confirmado, é o que
      // faz a repetição sobreviver sem ninguém reabrir a tela.
      // Falha aqui NUNCA desfaz o envio já feito — só loga.
      // ==============================================================
      try {
        const regra = String(msg.getString('repeat_rule') || '')
        if (regra === 'semanal' || regra === 'mensal' || regra === 'anual') {
          const feitas = Number(msg.getInt('repeat_done') || 0) + 1
          const limiteQtd = Number(msg.getInt('repeat_count') || 0)
          const podeGerar = limiteQtd <= 0 || feitas < limiteQtd

          // data base = o próprio envio desta ocorrência
          const baseRaw = String(msg.getString('send_at') || '')
          const baseIso = baseRaw.indexOf('T') >= 0 ? baseRaw : baseRaw.replace(' ', 'T')
          const baseMs = new Date(baseIso).getTime()

          let limitMs = 0
          const untilRaw = String(msg.getString('repeat_until') || '')
          if (untilRaw) {
            const ui = untilRaw.indexOf('T') >= 0 ? untilRaw : untilRaw.replace(' ', 'T')
            limitMs = new Date(ui).getTime() || 0
          }

          if (isNaN(baseMs)) {
            console.log('[SCHED-MSG-REPETICAO] data base ilegível, sem próxima:', baseRaw)
          } else if (!podeGerar) {
            console.log('[SCHED-MSG-REPETICAO] limite de repetições atingido:', feitas)
          } else {
            // Dia 31 no mês seguinte: somar mês em 31/01 cai em 03/03.
            // Regra do negócio: vencimento dia 31 repete no ÚLTIMO dia do mês
            // seguinte (28/29 de fevereiro, 30 de abril...), nunca "vaza".
            const baseAno = Number(baseIso.slice(0, 4))
            const baseMes = Number(baseIso.slice(5, 7)) - 1
            const baseDia = Number(baseIso.slice(8, 10))
            const horaHH = baseIso.slice(11, 16)

            let ano2 = baseAno
            let mes2 = baseMes
            let dia2 = baseDia

            if (regra === 'semanal') {
              const dSem = new Date(baseMs + 7 * 24 * 3600 * 1000)
              ano2 = dSem.getUTCFullYear()
              mes2 = dSem.getUTCMonth()
              dia2 = dSem.getUTCDate()
            } else if (regra === 'mensal') {
              mes2 = baseMes + 1
              if (mes2 > 11) {
                mes2 = 0
                ano2 = baseAno + 1
              }
              dia2 = Math.min(baseDia, schedUltimoDia(ano2, mes2))
            } else {
              ano2 = baseAno + 1
              dia2 = Math.min(baseDia, schedUltimoDia(ano2, mes2))
            }

            const proximaIso =
              String(ano2) +
              '-' +
              sched2(mes2 + 1) +
              '-' +
              sched2(dia2) +
              'T' +
              horaHH +
              ':00.000-03:00'

            const proximaMs = new Date(proximaIso).getTime()

            if (limitMs > 0 && proximaMs > limitMs) {
              console.log('[SCHED-MSG-REPETICAO] próxima passaria do limite, parando.')
            } else {
              const colSched = $app.findCollectionByNameOrId('scheduled_messages')
              const nova = new Record(colSched)
              nova.set('phone', phone)
              nova.set('recipient_name', msg.getString('recipient_name') || '')
              nova.set('message', texto)
              nova.set('send_at', proximaIso)
              nova.set('status', 'pendente')
              nova.set('attempts', 0)
              nova.set('kind', msg.getString('kind') || '')
              if (msg.getString('customer')) nova.set('customer', msg.getString('customer'))
              nova.set('repeat_rule', regra)
              if (msg.getString('repeat_until'))
                nova.set('repeat_until', msg.getString('repeat_until'))
              if (limiteQtd > 0) nova.set('repeat_count', limiteQtd)
              nova.set('repeat_done', feitas)
              nova.set('group_id', msg.getString('group_id') || msgId)
              $app.save(nova)
              console.log(
                '[SCHED-MSG-REPETICAO] próxima criada:',
                JSON.stringify({ regra: regra, id: nova.id, send_at: proximaIso }),
              )
            }
          }

          // marca quantas já foram feitas nesta ocorrência que acabou de sair
          msg.set('repeat_done', feitas)
          if (!msg.getString('group_id')) msg.set('group_id', msgId)
          try {
            $app.save(msg)
          } catch (_) {}
        }
      } catch (errRep) {
        console.log('[SCHED-MSG-REPETICAO-ERR]', String(errRep).slice(0, 200))
      }

      // ==============================================================
      // CONTA A PAGAR (09/12): aviso de vencimento.
      // Serve para o que NÃO vem no DDA e ninguém lembra — luz, telefone.
      // Depois de avisar, agenda o aviso do mês seguinte:
      //   vencimento seguinte = mesmo dia do mês (dia 31 cai no último dia),
      //   disparo = vencimento menos lead_days (a mesma antecedência).
      // ==============================================================
      try {
        const dueRaw = String(msg.getString('due_date') || '')
        const leadDias = Number(msg.getInt('lead_days') || 0)
        if (dueRaw && leadDias >= 0) {
          const dueIso = dueRaw.indexOf('T') >= 0 ? dueRaw : dueRaw.replace(' ', 'T')
          const dueMs = new Date(dueIso).getTime()
          if (!isNaN(dueMs)) {
            const dAno = Number(dueIso.slice(0, 4))
            const dMes = Number(dueIso.slice(5, 7)) - 1
            const dDia = Number(dueIso.slice(8, 10))
            let a2 = dAno
            let m2 = dMes + 1
            if (m2 > 11) {
              m2 = 0
              a2 = dAno + 1
            }
            const dia2 = Math.min(dDia, schedUltimoDia(a2, m2))
            const novoDue =
              String(a2) + '-' + sched2(m2 + 1) + '-' + sched2(dia2) + 'T12:00:00-03:00'
            const novoDueMs = new Date(novoDue).getTime()
            const novoEnvioMs = novoDueMs - leadDias * 24 * 3600 * 1000
            const envIso =
              new Date(novoEnvioMs - 3 * 3600 * 1000)
                .toISOString()
                .replace('T', ' ')
                .replace('Z', '')
                .slice(0, 19) + '-03:00'

            const colSched2 = $app.findCollectionByNameOrId('scheduled_messages')
            const prox = new Record(colSched2)
            prox.set('phone', phone)
            prox.set('recipient_name', msg.getString('recipient_name') || '')
            prox.set('message', texto)
            prox.set('send_at', envIso)
            prox.set('status', 'pendente')
            prox.set('attempts', 0)
            prox.set('kind', msg.getString('kind') || '')
            if (msg.getString('customer')) prox.set('customer', msg.getString('customer'))
            prox.set('due_date', novoDue)
            prox.set('lead_days', leadDias)
            prox.set('group_id', msg.getString('group_id') || msgId)
            $app.save(prox)
            msg.set('group_id', msg.getString('group_id') || msgId)
            try {
              $app.save(msg)
            } catch (_) {}
            console.log(
              '[SCHED-MSG-VENCIMENTO] próxima criada:',
              JSON.stringify({ id: prox.id, due_date: novoDue, send_at: envIso }),
            )
          }
        }
      } catch (errVenc) {
        console.log('[SCHED-MSG-VENCIMENTO-ERR]', String(errVenc).slice(0, 200))
      }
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
