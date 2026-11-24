// ============================================
// pocketbase/hooks/ai_escalation_notify.js
// AVISO DE ESCALADA NO WHATSAPP DO DONO — via model hooks em chat_control
// ============================================
// Regra do JSVM (guia Skip Cloud): callbacks de hook/rota rodam em VM separada.
// NADA de globalThis compartilhado nem funções de topo: toda a lógica fica INLINE
// dentro dos callbacks. Sem migration, sem campo novo — dedupe é a transição
// false/vazio -> true de human_mode no próprio registro.
//
// Gatilho: onRecordAfterCreateSuccess + onRecordAfterUpdateSuccess na coleção chat_control.
// Isso cobre a transferência feita pela IA (ai_message_worker.js) e o comando
// /atendente (whatsapp_webhook.js), e qualquer caminho futuro, sem tocar neles.
//
// Destino: 5511947518805 via Z-API /send-text (credenciais em settings).
// Formato: 🔔 ESCALADA — Cliente <Nome> (<telefone>) | Motivo: <motivo> | Assunto: <assunto> | <HH:mm>
// Horário: Brasília (UTC-3). Nunca quebra a escalada: try/finally com e.next().
// ============================================

onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    const humanMode = Boolean(rec.get('human_mode'))
    const phone = String(rec.get('phone') || '').trim()
    const chatControlId = String(rec.id || '')

    if (!phone) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'missing_phone' }))
      return
    }
    if (!humanMode) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'human_mode_off' }))
      return
    }

    const pausedBy = String(rec.get('paused_by') || '').trim()
    const pausedReason = String(rec.get('paused_reason') || '').trim()
    const transition = 'create'

    console.log(
      '[ESCALATION-NOTIFY-START]',
      JSON.stringify({ chatControlId: chatControlId, phone: phone, transition: transition }),
    )

    // ---------- Resolução de nome em customers (tolera com/sem DDI 55) ----------
    let canonPhone = phone.replace(/\D/g, '')
    if (canonPhone.startsWith('55') && canonPhone.length >= 12) {
      canonPhone = canonPhone.slice(2)
    }
    let customerName = ''
    try {
      const rawDigits = phone.replace(/\D/g, '')
      const foundCusts = $app.findRecordsByFilter(
        'customers',
        'phone ~ {:p1} || phone ~ {:p2}',
        '-created',
        1,
        0,
        { p1: rawDigits, p2: canonPhone },
      )
      if (foundCusts && foundCusts.length > 0) {
        const rawName = String(
          foundCusts[0].getString('name') || foundCusts[0].getString('contact_name') || '',
        ).trim()
        const isDigits = /^[0-9+\s()-]+$/.test(rawName) || rawName === phone
        if (rawName && !isDigits) {
          customerName = rawName
        }
      }
    } catch (nameErr) {
      console.log('[ESCALATION-NOTIFY-NAME-ERR]', String(nameErr))
    }

    // ---------- Telefone formatado ----------
    let phoneDisplay = phone
    if (canonPhone.length === 11) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 7) + '-' + canonPhone.slice(7)
    } else if (canonPhone.length === 10) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 6) + '-' + canonPhone.slice(6)
    }

    // ---------- Rótulo do motivo (paused_by / paused_reason) ----------
    let reasonKey = pausedReason || pausedBy || 'atendimento_humano'
    let reasonLabel = reasonKey
    if (reasonKey === 'reclamacao') reasonLabel = 'Reclamação'
    else if (reasonKey === 'nota') reasonLabel = 'Nota Fiscal'
    else if (reasonKey === 'cobranca') reasonLabel = 'Cobrança'
    else if (reasonKey === 'interesse_compra') reasonLabel = 'Interesse de Compra'
    else if (reasonKey === 'aplicacao') reasonLabel = 'Aplicação de Peça'
    else if (reasonKey === 'comando_atendente') reasonLabel = 'Solicitado pelo Cliente'
    else if (reasonKey === 'ia_transfer') reasonLabel = 'Transferência da IA'

    // ---------- Assunto: última mensagem do cliente ----------
    let subject = ''
    try {
      const sums = $app.findRecordsByFilter(
        'chat_summaries',
        'canonical_phone = {:cp}',
        '-created',
        1,
        0,
        { cp: canonPhone },
      )
      if (sums && sums.length > 0) {
        const preview = String(sums[0].getString('last_message_preview') || '').trim()
        if (preview) {
          const clean = preview.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ')
          subject = clean.length > 80 ? clean.slice(0, 77) + '...' : clean
        }
      }
    } catch (_) {}
    if (!subject) {
      try {
        const lastMsgs = $app.findRecordsByFilter(
          'webhook_received',
          'phone ~ {:p} && fromMe = false',
          '-created',
          1,
          0,
          { p: canonPhone },
        )
        if (lastMsgs && lastMsgs.length > 0) {
          // Campo JSON 'text' pode chegar como []byte no Goja: decodifica byte a byte
          // (percent-encode + decodeURIComponent) ou faz parse de JSON objeto.
          let txt = ''
          try {
            const rawVal = lastMsgs[0].get('text')
            if (rawVal === null || rawVal === undefined) {
              txt = ''
            } else if (typeof rawVal === 'string') {
              txt = rawVal
            } else if (
              Array.isArray(rawVal) &&
              rawVal.length > 0 &&
              typeof rawVal[0] === 'number'
            ) {
              let pct = ''
              for (let bi = 0; bi < rawVal.length; bi++) {
                const b = Number(rawVal[bi]) & 0xff
                pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
              }
              try {
                txt = decodeURIComponent(pct)
              } catch (_) {
                txt = ''
              }
            } else if (typeof rawVal === 'object') {
              txt = JSON.stringify(rawVal)
            } else {
              txt = String(rawVal || '')
            }
          } catch (_) {
            txt = ''
          }
          // O campo text é JSON: extrai sempre o conteúdo de .message
          let txtFinal = txt
          try {
            const parsed = JSON.parse(String(txt))
            if (parsed && typeof parsed === 'object') {
              txtFinal = String(parsed.message || parsed.text || parsed.body || '')
            }
          } catch (_) {
            // JSON com aspas SIMPLES ({'message': 'As 2'}) — JSON.parse rejeita.
            // Extrai o valor à mão antes de desistir.
            const mMsg = String(txt).match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
            if (mMsg && mMsg[1]) {
              txtFinal = mMsg[1]
            }
          }
          // Remove restos de JSON que tenham escapado
          txtFinal = String(txtFinal)
            .replace(/^\s*\{\s*"?message"?\s*:\s*/i, '')
            .replace(/\}\s*$/, '')
            .replace(/^["']|["']$/g, '')
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
          txt = txtFinal
          if (txt) {
            subject = txt.length > 80 ? txt.slice(0, 77) + '...' : txt
          }
        }
      } catch (_) {}
    }
    if (!subject) {
      if (reasonKey === 'reclamacao') subject = 'Reclamação ou insatisfação com atendimento/peça'
      else if (reasonKey === 'nota') subject = 'Problema ou dúvida sobre nota fiscal / DANFE'
      else if (reasonKey === 'cobranca') subject = 'Dúvida ou solicitação sobre cobrança/financeiro'
      else if (reasonKey === 'interesse_compra') subject = 'Interesse de compra / cotação formal'
      else if (reasonKey === 'aplicacao') subject = 'Dúvida de aplicação de peça (requer atendente)'
      else if (reasonKey === 'comando_atendente') subject = 'Cliente solicitou atendente humano'
      else if (reasonKey === 'ia_transfer') subject = 'Transferência automática da IA'
      else subject = 'Solicitação de atendimento humano'
    }

    // ---------- Horário Brasília (UTC-3) ----------
    let timeStr = '00:00'
    try {
      const spDate = new Date(Date.now() - 3 * 3600 * 1000)
      const hh = String(spDate.getUTCHours()).padStart(2, '0')
      const mm = String(spDate.getUTCMinutes()).padStart(2, '0')
      timeStr = hh + ':' + mm
    } catch (_) {}

    // ---------- Nota da transferência (qual peça ele precisa resolver) ----------
    // Vem do ai_message_worker no momento em que a IA transferiu. Sem isso o dono
    // tinha que abrir a conversa para descobrir o que o cliente queria.
    let notaTransf = ''
    try {
      notaTransf = String(rec.get('transfer_note') || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
    } catch (_) {}
    if (notaTransf.length > 90) notaTransf = notaTransf.slice(0, 87) + '...'

    // ---------- Mensagem final ----------
    const clientPart = customerName ? customerName + ' (' + phoneDisplay + ')' : phoneDisplay
    const finalMessage =
      '🔔 ESCALADA — Cliente ' +
      clientPart +
      ' | Motivo: ' +
      reasonLabel +
      (notaTransf ? ' | Peça: ' + notaTransf : '') +
      ' | Assunto: ' +
      subject +
      ' | ' +
      timeStr

    console.log(
      '[ESCALATION-NOTIFY-PREPARED]',
      JSON.stringify({
        target: '5511947518805',
        message: finalMessage,
        motivo: reasonLabel,
        assunto: subject,
      }),
    )

    // ---------- Vínculo para o comando /r (dono responde -> IA reformula -> cliente) ----------
    // Marca vínculos anteriores do dono como fechados e grava o atual.
    try {
      const antigos = $app.findRecordsByFilter(
        'escalation_outbox',
        'owner_phone = {:o} && status = {:s}',
        '-created',
        50,
        0,
        { o: '5511947518805', s: 'aguardando' },
      )
      for (let oi = 0; oi < antigos.length; oi++) {
        try {
          antigos[oi].set('status', 'substituido')
          $app.save(antigos[oi])
        } catch (_) {}
      }
      const outCol = $app.findCollectionByNameOrId('escalation_outbox')
      const novoOut = new Record(outCol)
      novoOut.set('owner_phone', '5511947518805')
      novoOut.set('client_phone', phone)
      novoOut.set('cliente_nome', customerName || '')
      novoOut.set('motivo', reasonKey)
      novoOut.set('assunto', subject)
      novoOut.set('status', 'aguardando')
      $app.save(novoOut)
      console.log(
        '[ESCALATION-OUTBOX-SAVED]',
        JSON.stringify({
          clientId: novoOut.id,
          cliente: phone.replace(/\d(?=\d{2})/g, '*'),
          motivo: reasonKey,
        }),
      )
    } catch (outboxErr) {
      console.log('[ESCALATION-OUTBOX-ERR]', String(outboxErr).slice(0, 200))
    }

    // ---------- Z-API: credenciais de settings ----------
    let zapiCfg = null
    try {
      const setRecs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (setRecs && setRecs.length > 0) {
        const s = setRecs[0]
        const inst = String(s.getString('zapi_instance_id') || '').trim()
        const tok = String(s.getString('zapi_token') || '').trim()
        const clTok = String(s.getString('zapi_client_token') || '').trim()
        if (inst && tok && clTok) {
          zapiCfg = { instance: inst, token: tok, clientToken: clTok }
        }
      }
    } catch (setErr) {
      console.log('[ESCALATION-NOTIFY-SETTINGS-ERR]', String(setErr))
    }

    if (!zapiCfg) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: 'zapi_not_configured' }),
      )
      return
    }

    // ---------- Envio ----------
    try {
      const zapiSendUrl =
        'https://api.z-api.io/instances/' +
        encodeURIComponent(zapiCfg.instance) +
        '/token/' +
        encodeURIComponent(zapiCfg.token) +
        '/send-text'
      const res = $http.send({
        url: zapiSendUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Client-Token': zapiCfg.clientToken,
        },
        body: JSON.stringify({ phone: '5511947518805', message: finalMessage }),
        timeout: 10,
      })
      const status = res.statusCode
      if (status >= 200 && status < 300) {
        // Guarda o ID da mensagem do aviso. O /r usa esse ID para saber, sem
        // adivinhar, se o texto do dono é resposta àquele aviso (referenceMessageId).
        let idAviso = ''
        try {
          const corpo = res.json || {}
          idAviso = String(corpo.messageId || corpo.id || '').trim()
        } catch (_) {}
        if (idAviso) {
          try {
            const outsAviso = $app.findRecordsByFilter(
              'escalation_outbox',
              'owner_phone = {:o} && status = {:s}',
              '-created',
              1,
              0,
              { o: '5511947518805', s: 'aguardando' },
            )
            if (outsAviso && outsAviso.length > 0) {
              outsAviso[0].set('notice_message_id', idAviso)
              $app.save(outsAviso[0])
            }
          } catch (_) {}
        }
        console.log(
          '[ESCALATION-NOTIFY-SENT]',
          JSON.stringify({
            target: '5511947518805',
            status: status,
            chatControlId: chatControlId,
            noticeMessageId: idAviso,
          }),
        )
      } else {
        const bodyStr = String(res.body || '')
        console.log(
          '[ESCALATION-NOTIFY-FAILED]',
          JSON.stringify({ status: status, body: bodyStr.slice(0, 200) }),
        )
      }
    } catch (httpErr) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: String(httpErr).slice(0, 200) }),
      )
    }
  } catch (fatalErr) {
    console.log('[ESCALATION-NOTIFY-FATAL-ERR]', String(fatalErr))
  } finally {
    e.next()
  }
}, 'chat_control')

// ============================================
// GATILHO DE TESTE (rota GET) — cria um registro de teste em chat_control
// com phone=<phone|11999990000> e human_mode=<humanMode|true>, para provar
// o ciclo create/update/skip/recomeço do hook acima SEM esperar uma escalada
// real. O registro é de teste (phone default 11999990000), não afeta clientes.
// Parâmetros: ?phone=...&humanMode=false (create) e depois ?humanMode=true (update).
// ============================================
routerAdd('GET', '/backend/v1/ai/test-escalation-hook', (e) => {
  try {
    const q = e.requestInfo().query || {}
    const testPhone = q.phone ? String(q.phone) : '11999990000'
    const humanMode = q.humanMode !== 'false'
    const existing = $app.findRecordsByFilter('chat_control', 'phone = {:p}', '-updated', 1, 0, {
      p: testPhone,
    })
    let rec = null
    let op = ''
    if (existing && existing.length > 0) {
      rec = existing[0]
      op = 'update'
    } else {
      rec = new Record($app.findCollectionByNameOrId('chat_control'))
      rec.set('phone', testPhone)
      op = 'create'
    }
    rec.set('human_mode', humanMode)
    $app.save(rec)
    return e.json(200, {
      ok: true,
      op: op,
      id: rec.id,
      phone: testPhone,
      human_mode: humanMode,
    })
  } catch (terr) {
    return e.json(500, { ok: false, error: String(terr).slice(0, 300) })
  }
})

onRecordAfterUpdateSuccess((e) => {
  try {
    const rec = e.record
    const chatControlId = String(rec.id || '')
    const phone = String(rec.get('phone') || '').trim()
    const humanMode = Boolean(rec.get('human_mode'))

    // Valor ANTERIOR do registro (antes da mudança) — base do dedupe por transição.
    let prevHumanMode = false
    try {
      prevHumanMode = Boolean(rec.original().get('human_mode'))
    } catch (origErr) {
      console.log('[ESCALATION-NOTIFY-ORIG-ERR]', String(origErr))
      prevHumanMode = humanMode // conservador: se não der para ler, trata como já-true (não envia)
    }

    if (!phone) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'missing_phone' }))
      return
    }
    if (!humanMode) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'human_mode_off' }))
      return
    }
    if (prevHumanMode) {
      console.log('[ESCALATION-NOTIFY-SKIP]', JSON.stringify({ reason: 'already_human_mode' }))
      return
    }

    const pausedBy = String(rec.get('paused_by') || '').trim()
    const pausedReason = String(rec.get('paused_reason') || '').trim()
    const transition = 'update'

    // paused_by='atendente' = o próprio atendente respondeu pelo celular e a IA saiu.
    // Não é escalada de cliente pedindo humano: avisar o dono aqui é ruído
    // (ele recebia "ESCALADA — Cliente X" por uma resposta que ele mesmo deu).
    if (pausedBy === 'atendente') {
      console.log(
        '[ESCALATION-NOTIFY-SKIP]',
        JSON.stringify({ reason: 'atendente_respondeu_sem_aviso', phone: phone }),
      )
      return
    }

    console.log(
      '[ESCALATION-NOTIFY-START]',
      JSON.stringify({ chatControlId: chatControlId, phone: phone, transition: transition }),
    )

    // ---------- Resolução de nome em customers (tolera com/sem DDI 55) ----------
    let canonPhone = phone.replace(/\D/g, '')
    if (canonPhone.startsWith('55') && canonPhone.length >= 12) {
      canonPhone = canonPhone.slice(2)
    }
    let customerName = ''
    try {
      const rawDigits = phone.replace(/\D/g, '')
      const foundCusts = $app.findRecordsByFilter(
        'customers',
        'phone ~ {:p1} || phone ~ {:p2}',
        '-created',
        1,
        0,
        { p1: rawDigits, p2: canonPhone },
      )
      if (foundCusts && foundCusts.length > 0) {
        const rawName = String(
          foundCusts[0].getString('name') || foundCusts[0].getString('contact_name') || '',
        ).trim()
        const isDigits = /^[0-9+\s()-]+$/.test(rawName) || rawName === phone
        if (rawName && !isDigits) {
          customerName = rawName
        }
      }
    } catch (nameErr) {
      console.log('[ESCALATION-NOTIFY-NAME-ERR]', String(nameErr))
    }

    // ---------- Telefone formatado ----------
    let phoneDisplay = phone
    if (canonPhone.length === 11) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 7) + '-' + canonPhone.slice(7)
    } else if (canonPhone.length === 10) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 6) + '-' + canonPhone.slice(6)
    }

    // ---------- Rótulo do motivo (paused_by / paused_reason) ----------
    let reasonKey = pausedReason || pausedBy || 'atendimento_humano'
    let reasonLabel = reasonKey
    if (reasonKey === 'reclamacao') reasonLabel = 'Reclamação'
    else if (reasonKey === 'nota') reasonLabel = 'Nota Fiscal'
    else if (reasonKey === 'cobranca') reasonLabel = 'Cobrança'
    else if (reasonKey === 'interesse_compra') reasonLabel = 'Interesse de Compra'
    else if (reasonKey === 'aplicacao') reasonLabel = 'Aplicação de Peça'
    else if (reasonKey === 'comando_atendente') reasonLabel = 'Solicitado pelo Cliente'
    else if (reasonKey === 'ia_transfer') reasonLabel = 'Transferência da IA'

    // ---------- Assunto: última mensagem do cliente ----------
    let subject = ''
    try {
      const sums = $app.findRecordsByFilter(
        'chat_summaries',
        'canonical_phone = {:cp}',
        '-created',
        1,
        0,
        { cp: canonPhone },
      )
      if (sums && sums.length > 0) {
        const preview = String(sums[0].getString('last_message_preview') || '').trim()
        if (preview) {
          const clean = preview.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ')
          subject = clean.length > 80 ? clean.slice(0, 77) + '...' : clean
        }
      }
    } catch (_) {}
    if (!subject) {
      try {
        const lastMsgs = $app.findRecordsByFilter(
          'webhook_received',
          'phone ~ {:p} && fromMe = false',
          '-created',
          1,
          0,
          { p: canonPhone },
        )
        if (lastMsgs && lastMsgs.length > 0) {
          // Valor bruto de webhook_received: campo JSON 'text' pode chegar como
          // []byte ou objeto no Goja — String() direto destrói o JSON.
          let textoBruto = ''
          try {
            const rawVal = lastMsgs[0].get('text')
            if (rawVal === null || rawVal === undefined) {
              textoBruto = ''
            } else if (typeof rawVal === 'string') {
              textoBruto = rawVal
            } else if (
              Array.isArray(rawVal) &&
              rawVal.length > 0 &&
              typeof rawVal[0] === 'number'
            ) {
              let pct = ''
              for (let bi = 0; bi < rawVal.length; bi++) {
                const b = Number(rawVal[bi]) & 0xff
                pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
              }
              try {
                textoBruto = decodeURIComponent(pct)
              } catch (_) {
                textoBruto = ''
              }
            } else if (typeof rawVal === 'object') {
              textoBruto = JSON.stringify(rawVal)
            } else {
              textoBruto = String(rawVal || '')
            }
          } catch (_) {
            textoBruto = ''
          }
          // O campo text é JSON: extrai sempre o conteúdo de .message
          let txtFinal = textoBruto
          try {
            const parsed = JSON.parse(String(textoBruto))
            if (parsed && typeof parsed === 'object') {
              txtFinal = String(parsed.message || parsed.text || parsed.body || '')
            }
          } catch (_) {}
          // Remove restos de JSON que tenham escapado
          txtFinal = String(txtFinal)
            .replace(/^\s*\{\s*"?message"?\s*:\s*/i, '')
            .replace(/\}\s*$/, '')
            .replace(/^["']|["']$/g, '')
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
          if (txtFinal) {
            const clean = txtFinal
            subject = clean.length > 80 ? clean.slice(0, 77) + '...' : clean
          }
        }
      } catch (_) {}
    }
    if (!subject) {
      if (reasonKey === 'reclamacao') subject = 'Reclamação ou insatisfação com atendimento/peça'
      else if (reasonKey === 'nota') subject = 'Problema ou dúvida sobre nota fiscal / DANFE'
      else if (reasonKey === 'cobranca') subject = 'Dúvida ou solicitação sobre cobrança/financeiro'
      else if (reasonKey === 'interesse_compra') subject = 'Interesse de compra / cotação formal'
      else if (reasonKey === 'aplicacao') subject = 'Dúvida de aplicação de peça (requer atendente)'
      else if (reasonKey === 'comando_atendente') subject = 'Cliente solicitou atendente humano'
      else if (reasonKey === 'ia_transfer') subject = 'Transferência automática da IA'
      else subject = 'Solicitação de atendimento humano'
    }

    // ---------- Horário Brasília (UTC-3) ----------
    let timeStr = '00:00'
    try {
      const spDate = new Date(Date.now() - 3 * 3600 * 1000)
      const hh = String(spDate.getUTCHours()).padStart(2, '0')
      const mm = String(spDate.getUTCMinutes()).padStart(2, '0')
      timeStr = hh + ':' + mm
    } catch (_) {}

    // ---------- Mensagem final ----------
    const clientPart = customerName ? customerName + ' (' + phoneDisplay + ')' : phoneDisplay
    const finalMessage =
      '🔔 ESCALADA — Cliente ' +
      clientPart +
      ' | Motivo: ' +
      reasonLabel +
      ' | Assunto: ' +
      subject +
      ' | ' +
      timeStr

    console.log(
      '[ESCALATION-NOTIFY-PREPARED]',
      JSON.stringify({
        target: '5511947518805',
        message: finalMessage,
        motivo: reasonLabel,
        assunto: subject,
      }),
    )

    // ---------- Vínculo para o comando /r (dono responde -> IA reformula -> cliente) ----------
    try {
      const antigosUpd = $app.findRecordsByFilter(
        'escalation_outbox',
        'owner_phone = {:o} && status = {:s}',
        '-created',
        50,
        0,
        { o: '5511947518805', s: 'aguardando' },
      )
      for (let oi2 = 0; oi2 < antigosUpd.length; oi2++) {
        try {
          antigosUpd[oi2].set('status', 'substituido')
          $app.save(antigosUpd[oi2])
        } catch (_) {}
      }
      const outColU = $app.findCollectionByNameOrId('escalation_outbox')
      const novoOutU = new Record(outColU)
      novoOutU.set('owner_phone', '5511947518805')
      novoOutU.set('client_phone', phone)
      novoOutU.set('cliente_nome', customerName || '')
      novoOutU.set('motivo', reasonKey)
      novoOutU.set('assunto', subject)
      novoOutU.set('status', 'aguardando')
      $app.save(novoOutU)
      console.log(
        '[ESCALATION-OUTBOX-SAVED]',
        JSON.stringify({ clientId: novoOutU.id, motivo: reasonKey, origem: 'update' }),
      )
    } catch (outboxErrU) {
      console.log('[ESCALATION-OUTBOX-ERR]', String(outboxErrU).slice(0, 200))
    }

    // ---------- Z-API: credenciais de settings ----------
    let zapiCfg = null
    try {
      const setRecs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (setRecs && setRecs.length > 0) {
        const s = setRecs[0]
        const inst = String(s.getString('zapi_instance_id') || '').trim()
        const tok = String(s.getString('zapi_token') || '').trim()
        const clTok = String(s.getString('zapi_client_token') || '').trim()
        if (inst && tok && clTok) {
          zapiCfg = { instance: inst, token: tok, clientToken: clTok }
        }
      }
    } catch (setErr) {
      console.log('[ESCALATION-NOTIFY-SETTINGS-ERR]', String(setErr))
    }

    if (!zapiCfg) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: 'zapi_not_configured' }),
      )
      return
    }

    // ---------- Envio ----------
    try {
      const zapiSendUrl =
        'https://api.z-api.io/instances/' +
        encodeURIComponent(zapiCfg.instance) +
        '/token/' +
        encodeURIComponent(zapiCfg.token) +
        '/send-text'
      const res = $http.send({
        url: zapiSendUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Client-Token': zapiCfg.clientToken,
        },
        body: JSON.stringify({ phone: '5511947518805', message: finalMessage }),
        timeout: 10,
      })
      const status = res.statusCode
      if (status >= 200 && status < 300) {
        console.log(
          '[ESCALATION-NOTIFY-SENT]',
          JSON.stringify({ target: '5511947518805', status: status, chatControlId: chatControlId }),
        )
      } else {
        const bodyStr = String(res.body || '')
        console.log(
          '[ESCALATION-NOTIFY-FAILED]',
          JSON.stringify({ status: status, body: bodyStr.slice(0, 200) }),
        )
      }
    } catch (httpErr) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: String(httpErr).slice(0, 200) }),
      )
    }
  } catch (fatalErr) {
    console.log('[ESCALATION-NOTIFY-FATAL-ERR]', String(fatalErr))
  } finally {
    e.next()
  }
}, 'chat_control')
