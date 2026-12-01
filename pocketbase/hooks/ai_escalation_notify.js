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
// Horário: Brasília (UTC-3). Nunca quebra a escalada: try/finally com e.next().
// ============================================

// ⚠️ HISTÓRICO (01/12): este arquivo foi reconstruído a partir do original depois
// que uma sequência de patches deixou blocos duplicados dentro dele. As mudanças
// de hoje são só a MONTAGEM DO TEXTO do aviso (conversa + o que responder) e a
// trava de repetição. Nada de envio, vínculo ou credencial foi alterado.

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

    // ---------- ELE MESMO ESCREVEU PRIMEIRO: NÃO AVISAR ----------
    // PEDIDO (01/12, por voz): "quando eu entro em contato, não precisa me
    // mandar nada, senão fica enchendo muito minha caixa". Quando o PRIMEIRO
    // contato é dele, o registro de chat_control NASCE já em modo humano com
    // paused_by='atendente' — e o aviso saía por este gatilho de criação
    // (casos McLan 14:48 e 14:40, ambos com o registro criado em 17:40Z).
    // A trava existia só no gatilho de update; por isso não segurou.
    if (pausedBy === 'atendente' || pausedReason === 'atendente_respondeu') {
      console.log(
        '[ESCALATION-NOTIFY-SKIP]',
        JSON.stringify({ reason: 'dono_escreveu_primeiro', phone: phone, transition: 'create' }),
      )
      return
    }

    console.log(
      '[ESCALATION-NOTIFY-START]',
      JSON.stringify({ chatControlId: chatControlId, phone: phone, transition: 'create' }),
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

    // ---------- Rótulo do motivo ----------
    // O motivo tem de ser o da IA (preco, aplicacao, servico...), nunca o rótulo
    // interno do sistema: "atendente_respondeu" saiu impresso como "o atendente
    // assumiu a conversa" em conversa que o dono jamais assumiu (01/12).
    let reasonKey = pausedReason || pausedBy || 'atendimento_humano'
    if (reasonKey === 'atendente_respondeu' || reasonKey === 'sistema')
      reasonKey = 'atendimento_humano'
    let reasonLabel = reasonKey
    if (reasonKey === 'reclamacao') reasonLabel = 'Reclamação'
    else if (reasonKey === 'nota') reasonLabel = 'Nota Fiscal'
    else if (reasonKey === 'cobranca') reasonLabel = 'Cobrança'
    else if (reasonKey === 'interesse_compra') reasonLabel = 'Interesse de Compra'
    else if (reasonKey === 'aplicacao') reasonLabel = 'Aplicação de Peça'
    else if (reasonKey === 'servico') reasonLabel = 'Serviço / mão de obra'
    else if (reasonKey === 'prazo') reasonLabel = 'Prazo'
    else if (reasonKey === 'preco') reasonLabel = 'Pedido de preço'
    else if (reasonKey === 'estoque') reasonLabel = 'Consulta de estoque'
    else if (reasonKey === 'comando_atendente') reasonLabel = 'Solicitado pelo Cliente'
    else if (reasonKey === 'ia_transfer') reasonLabel = 'Transferência da IA'
    else if (reasonKey === 'atendimento_humano') reasonLabel = 'Atendimento humano'

    // ---------- Assunto de reserva (quando não há conversa lida) ----------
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

    // ---------- Nota da transferência ----------
    let notaTransf = ''
    try {
      notaTransf = String(rec.get('transfer_note') || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
    } catch (_) {}
    if (notaTransf.length > 90) notaTransf = notaTransf.slice(0, 87) + '...'

    // ---------- A CONVERSA, para ele responder sem sair do WhatsApp ----------
    // PEDIDO (01/12, por voz): "não vem a conversa ao ponto onde consigo ver o
    // que responder". O aviso era um resumo de uma linha e ele tinha de abrir o
    // CRM para descobrir o que o cliente perguntou. Agora o aviso CARREGA a
    // conversa (quem falou, o que falou e a hora) e destaca o que responder.
    let conversa = ''
    try {
      // ⭐ DECODIFICADOR DO TEXTO (01/12): o campo `text` chega como ARRAY DE
      // BYTES (ex.: [123,34,109,...] = {"message":"..."). String() devolve
      // "123,34,109..." e nada casa: por isso o aviso saía sempre com
      // "(sem mensagens registradas)". Medido no log: tipo=object, val=[123,...].
      const lerCampo = (valor) => {
        try {
          if (valor === null || valor === undefined) return ''
          if (Array.isArray(valor)) {
            let texto = ''
            for (let i = 0; i < valor.length; i++)
              texto += String.fromCharCode(Number(valor[i]) & 0xff)
            return texto
          }
          if (typeof valor === 'string') return valor
          return JSON.stringify(valor)
        } catch (_) {
          return ''
        }
      }
      // Busca AMPLA de proposito (01/12): filtrar o campo JSON `phone` com
      // placeholder NAO casava e o aviso saia sempre "(sem mensagens
      // registradas)". Pegamos as ultimas e comparamos o final do numero aqui.
      const digitosCliente = phone.replace(/\D/g, '').slice(-8)
      const recentes = $app.findRecordsByFilter('webhook_received', 'id != ""', '-created', 60, 0)
      const hist = []
      for (let ri = 0; ri < recentes.length; ri++) {
        // `phone` é campo JSON: pode vir objeto, string ou BYTES. Sem decodificar
        // a comparação nunca casa e o aviso sai sem conversa (medido 01/12).
        let pdig = ''
        try {
          const rawP = recentes[ri].get('phone')
          let sP = ''
          if (typeof rawP === 'string') sP = rawP
          else if (Array.isArray(rawP) && rawP.length > 0 && typeof rawP[0] === 'number') {
            let pct = ''
            for (let bi = 0; bi < rawP.length; bi++) {
              const b = Number(rawP[bi]) & 0xff
              pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
            }
            sP = decodeURIComponent(pct)
          } else if (rawP && typeof rawP === 'object') {
            sP = String(rawP.phone || rawP.number || '')
          }
          try {
            const pj = JSON.parse(sP)
            if (pj && typeof pj === 'object') sP = String(pj.phone || pj.number || '')
          } catch (_) {}
          pdig = sP.replace(/\D/g, '')
        } catch (_) {}
        if (pdig.indexOf(digitosCliente) !== -1) hist.push(recentes[ri])
        if (hist.length >= 8) break
      }
      console.log(
        '[ESCALATION-CONVERSA-DEBUG]',
        JSON.stringify({
          precisa: digitosCliente,
          lidos: recentes.length,
          achados: hist.length,
          amostra: recentes.slice(0, 3).map((r) => {
            try {
              const rp = r.get('phone')
              return typeof rp === 'object'
                ? JSON.stringify(rp).slice(0, 40)
                : String(rp).slice(0, 40)
            } catch (e) {
              return 'ERR:' + String(e).slice(0, 30)
            }
          }),
        }),
      )
      const linhasConversa = []
      for (let hi = hist.length - 1; hi >= 0; hi--) {
        const h = hist[hi]
        let txt = ''
        try {
          const s = lerCampo(h.get('text'))
          let bruto = ''
          try {
            const pp = JSON.parse(s)
            bruto = String(pp.message || pp.text || '')
          } catch (_) {
            const mm2 = s.match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
            bruto = mm2 ? mm2[1] : s
          }
          txt = bruto
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        } catch (_) {}
        if (!txt) continue
        if (txt.length > 180) txt = txt.slice(0, 177) + '...'
        const deMim = Boolean(h.get('fromMe'))
        let hora = ''
        try {
          const cri = String(h.getString('created') || '')
          const mh = cri.match(/T(\d{2}):(\d{2})/)
          if (mh) {
            const hhBr = (Number(mh[1]) - 3 + 24) % 24
            hora = String(hhBr).padStart(2, '0') + ':' + mh[2]
          }
        } catch (_) {}
        linhasConversa.push(
          (deMim ? 'Rafael' : 'Cliente') + (hora ? ' (' + hora + ')' : '') + ': ' + txt,
        )
      }
      conversa = linhasConversa.join('\n')
    } catch (eConv) {
      console.log('[ESCALATION-CONVERSA-ERR]', String(eConv).slice(0, 150))
    }

    // Última fala do CLIENTE: é o que ele precisa responder
    let perguntaCliente = ''
    try {
      const digitosUlt = phone.replace(/\D/g, '').slice(-8)
      const recentesUlt = $app.findRecordsByFilter(
        'webhook_received',
        'fromMe = false',
        '-created',
        60,
        0,
      )
      const ult = []
      for (let ui = 0; ui < recentesUlt.length; ui++) {
        let pdigU = ''
        try {
          const rawPU = recentesUlt[ui].get('phone')
          let sPU = ''
          if (typeof rawPU === 'string') sPU = rawPU
          else if (Array.isArray(rawPU) && rawPU.length > 0 && typeof rawPU[0] === 'number') {
            let pctU = ''
            for (let bi = 0; bi < rawPU.length; bi++) {
              const b = Number(rawPU[bi]) & 0xff
              pctU += '%' + (b < 16 ? '0' : '') + b.toString(16)
            }
            sPU = decodeURIComponent(pctU)
          } else if (rawPU && typeof rawPU === 'object') {
            sPU = String(rawPU.phone || rawPU.number || '')
          }
          try {
            const pjU = JSON.parse(sPU)
            if (pjU && typeof pjU === 'object') sPU = String(pjU.phone || pjU.number || '')
          } catch (_) {}
          pdigU = sPU.replace(/\D/g, '')
        } catch (_) {}
        if (pdigU.indexOf(digitosUlt) !== -1) {
          ult.push(recentesUlt[ui])
          break
        }
      }
      if (ult && ult.length > 0) {
        const s = lerCampo(ult[0].get('text'))
        let bruto = ''
        try {
          const pp = JSON.parse(s)
          bruto = String(pp.message || pp.text || '')
        } catch (_) {
          const mm3 = s.match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
          bruto = mm3 ? mm3[1] : s
        }
        perguntaCliente = bruto
          .replace(/[\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
        if (perguntaCliente.length > 240) {
          perguntaCliente = perguntaCliente.slice(0, 237) + '...'
        }
      }
    } catch (_) {}

    // ---------- Mensagem final ----------
    const clientPart = customerName ? customerName + ' (' + phoneDisplay + ')' : phoneDisplay
    const finalMessage =
      '🔔 *ESCALADA* — ' +
      clientPart +
      '\nMotivo: ' +
      reasonLabel +
      (notaTransf ? ' | Peça: ' + notaTransf : '') +
      ' · ' +
      timeStr +
      '\n\n*CONVERSA*\n' +
      (conversa || '(sem mensagens registradas)') +
      '\n\n*O QUE ELE QUER*\n' +
      (perguntaCliente || subject) +
      '\n\n_Para responder: segure ESTA mensagem, escolha Responder e escreva. ' +
      'A IA arruma o texto e envia a ele._'

    console.log(
      '[ESCALATION-NOTIFY-PREPARED]',
      JSON.stringify({
        target: '5511947518805',
        message: finalMessage,
        motivo: reasonLabel,
      }),
    )

    // ---------- Vínculo para o comando /r ----------
    // Um vínculo NOVO por aviso. O dono responde citando ESTA mensagem; a trava
    // do whatsapp_webhook compara o referenceMessageId com o notice_message_id.
    // Antes de gravar, fecha os antigos (status substituido).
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
        JSON.stringify({ clientId: novoOut.id, motivo: reasonKey }),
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
        // Guarda o ID da mensagem do aviso: a trava do /r compara o
        // referenceMessageId do dono com este ID, sem adivinhar.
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
          JSON.stringify({ target: '5511947518805', status: status, noticeMessageId: idAviso }),
        )
      } else {
        console.log(
          '[ESCALATION-NOTIFY-FAILED]',
          JSON.stringify({ status: status, body: String(res.body || '').slice(0, 200) }),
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
// Rota de teste: cria/atualiza um chat_control de teste para provar o ciclo
// create/update/skip SEM esperar uma escalada real. Phone default é fictício.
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

    let prevHumanMode = false
    try {
      prevHumanMode = Boolean(rec.original().get('human_mode'))
    } catch (origErr) {
      console.log('[ESCALATION-NOTIFY-ORIG-ERR]', String(origErr))
      prevHumanMode = humanMode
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

    // ---------- ELE MESMO ASSUMIU: NÃO AVISAR ----------
    // PEDIDO (01/12, por voz): "quando eu assumi a conversa e enviar pro meu
    // WhatsApp, senão fica enchendo muito meu WhatsApp". Quando QUEM respondeu
    // foi ele (paused_by = atendente), o aviso é ruído: ele já está na conversa.
    // Além disso o motivo saía errado ("o atendente assumiu a conversa") para
    // conversas que ele nunca assumiu — a etiqueta vem do próprio sistema.
    if (pausedBy === 'atendente' || pausedReason === 'atendente_respondeu') {
      console.log(
        '[ESCALATION-NOTIFY-SKIP]',
        JSON.stringify({ reason: 'dono_ja_respondeu', phone: phone }),
      )
      return
    }

    console.log(
      '[ESCALATION-NOTIFY-START]',
      JSON.stringify({ chatControlId: chatControlId, phone: phone, transition: 'update' }),
    )

    // ---------- REPETIÇÃO: já avisamos este cliente agora há pouco? ----------
    // PEDIDO (01/12, por voz): "algumas vezes repete". Uma conversa que sai e
    // volta do modo humano gerava um aviso novo a cada volta. Se o último aviso
    // para este cliente saiu há menos de 10 minutos e ainda está aberto, não
    // manda outro: o que ele precisa (a conversa) já está no anterior.
    try {
      const repetido = $app.findRecordsByFilter(
        'escalation_outbox',
        'client_phone = {:c}',
        '-created',
        1,
        0,
        { c: phone },
      )
      if (repetido && repetido.length > 0) {
        const r0 = repetido[0]
        const statusAnt = String(r0.getString('status') || '')
        const criStr = String(r0.getString('created') || '')
        let minutos = 999
        try {
          const dt = new Date(criStr.replace(' ', 'T'))
          minutos = (Date.now() - dt.getTime()) / 60000
        } catch (_) {}
        if (statusAnt === 'aguardando' && minutos < 10) {
          console.log(
            '[ESCALATION-NOTIFY-SKIP]',
            JSON.stringify({
              reason: 'aviso_recente',
              cliente: phone,
              minutos: Math.round(minutos),
            }),
          )
          return
        }
      }
    } catch (_) {}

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

    let phoneDisplay = phone
    if (canonPhone.length === 11) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 7) + '-' + canonPhone.slice(7)
    } else if (canonPhone.length === 10) {
      phoneDisplay =
        '(' + canonPhone.slice(0, 2) + ') ' + canonPhone.slice(2, 6) + '-' + canonPhone.slice(6)
    }

    let reasonKey = pausedReason || pausedBy || 'atendimento_humano'
    let reasonLabel = reasonKey
    if (reasonKey === 'reclamacao') reasonLabel = 'Reclamação'
    else if (reasonKey === 'nota') reasonLabel = 'Nota Fiscal'
    else if (reasonKey === 'cobranca') reasonLabel = 'Cobrança'
    else if (reasonKey === 'interesse_compra') reasonLabel = 'Interesse de Compra'
    else if (reasonKey === 'aplicacao') reasonLabel = 'Aplicação de Peça'
    else if (reasonKey === 'servico') reasonLabel = 'Serviço / mão de obra'
    else if (reasonKey === 'prazo') reasonLabel = 'Prazo'
    else if (reasonKey === 'comando_atendente') reasonLabel = 'Solicitado pelo Cliente'
    else if (reasonKey === 'ia_transfer') reasonLabel = 'Transferência da IA'
    else if (reasonKey === 'atendente_respondeu') reasonLabel = 'O atendente assumiu a conversa'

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
      if (reasonKey === 'reclamacao') subject = 'Reclamação ou insatisfação com atendimento/peça'
      else if (reasonKey === 'nota') subject = 'Problema ou dúvida sobre nota fiscal / DANFE'
      else if (reasonKey === 'cobranca') subject = 'Dúvida ou solicitação sobre cobrança/financeiro'
      else if (reasonKey === 'interesse_compra') subject = 'Interesse de compra / cotação formal'
      else if (reasonKey === 'aplicacao') subject = 'Dúvida de aplicação de peça (requer atendente)'
      else if (reasonKey === 'comando_atendente') subject = 'Cliente solicitou atendente humano'
      else if (reasonKey === 'ia_transfer') subject = 'Transferência automática da IA'
      else subject = 'Solicitação de atendimento humano'
    }

    let timeStr = '00:00'
    try {
      const spDate = new Date(Date.now() - 3 * 3600 * 1000)
      const hh = String(spDate.getUTCHours()).padStart(2, '0')
      const mm = String(spDate.getUTCMinutes()).padStart(2, '0')
      timeStr = hh + ':' + mm
    } catch (_) {}

    let notaTransf = ''
    try {
      notaTransf = String(rec.get('transfer_note') || '')
        .replace(/[\r\n]+/g, ' ')
        .trim()
    } catch (_) {}
    if (notaTransf.length > 90) notaTransf = notaTransf.slice(0, 87) + '...'

    // ---------- A CONVERSA ----------
    let conversa = ''
    try {
      // ⭐ DECODIFICADOR DO TEXTO (01/12): o campo `text` chega como ARRAY DE
      // BYTES (ex.: [123,34,109,...] = {"message":"..."). Ler com String() dá
      // "123,34,109..." e a comparação nunca casa: era por isso que o aviso saía
      // sempre com "(sem mensagens registradas)". Medido no log: tipo=object,
      // val=[123,34,109,101,...]. Vale para `text` e para `phone`.
      const lerCampo = (valor) => {
        try {
          if (valor === null || valor === undefined) return ''
          if (Array.isArray(valor)) {
            let texto = ''
            for (let i = 0; i < valor.length; i++)
              texto += String.fromCharCode(Number(valor[i]) & 0xff)
            return texto
          }
          if (typeof valor === 'string') return valor
          return JSON.stringify(valor)
        } catch (_) {
          return ''
        }
      }
      const digitosCliente = phone.replace(/\D/g, '').slice(-8)
      const recentes = $app.findRecordsByFilter('webhook_received', 'id != ""', '-created', 60, 0)
      const hist = []
      for (let ri = 0; ri < recentes.length; ri++) {
        let pdig = ''
        try {
          const rawP = recentes[ri].get('phone')
          let sP = ''
          if (typeof rawP === 'string') sP = rawP
          else if (Array.isArray(rawP) && rawP.length > 0 && typeof rawP[0] === 'number') {
            let pct = ''
            for (let bi = 0; bi < rawP.length; bi++) {
              const b = Number(rawP[bi]) & 0xff
              pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
            }
            sP = decodeURIComponent(pct)
          } else if (rawP && typeof rawP === 'object') {
            sP = String(rawP.phone || rawP.number || '')
          }
          try {
            const pj = JSON.parse(sP)
            if (pj && typeof pj === 'object') sP = String(pj.phone || pj.number || '')
          } catch (_) {}
          pdig = sP.replace(/\D/g, '')
        } catch (_) {}
        if (pdig.indexOf(digitosCliente) !== -1) hist.push(recentes[ri])
        if (hist.length >= 8) break
      }
      const linhasConversa = []
      for (let hi = hist.length - 1; hi >= 0; hi--) {
        const h = hist[hi]
        let txt = ''
        try {
          const s = lerCampo(h.get('text'))
          let bruto = ''
          try {
            const pp = JSON.parse(s)
            bruto = String(pp.message || pp.text || '')
          } catch (_) {
            const mm2 = s.match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
            bruto = mm2 ? mm2[1] : s
          }
          txt = bruto
            .replace(/[\r\n]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        } catch (_) {}
        if (!txt) continue
        if (txt.length > 180) txt = txt.slice(0, 177) + '...'
        const deMim = Boolean(h.get('fromMe'))
        let hora = ''
        try {
          const cri = String(h.getString('created') || '')
          const mh = cri.match(/T(\d{2}):(\d{2})/)
          if (mh) {
            const hhBr = (Number(mh[1]) - 3 + 24) % 24
            hora = String(hhBr).padStart(2, '0') + ':' + mh[2]
          }
        } catch (_) {}
        linhasConversa.push(
          (deMim ? 'Rafael' : 'Cliente') + (hora ? ' (' + hora + ')' : '') + ': ' + txt,
        )
      }
      conversa = linhasConversa.join('\n')
      console.log(
        '[ESCALATION-CONVERSA-DEBUG]',
        JSON.stringify({
          precisa: digitosCliente,
          lidos: recentes.length,
          achados: hist.length,
          linhas: linhasConversa.length,
          tamanho: conversa.length,
          textoAmostra: hist.length
            ? (() => {
                try {
                  const t = hist[0].get('text')
                  return 'tipo=' + typeof t + ' val=' + JSON.stringify(t).slice(0, 120)
                } catch (e) {
                  return 'ERR ' + String(e).slice(0, 60)
                }
              })()
            : '',
        }),
      )
    } catch (eConv) {
      console.log('[ESCALATION-CONVERSA-ERR]', String(eConv).slice(0, 300))
    }

    let perguntaCliente = ''
    try {
      const digitosUlt = phone.replace(/\D/g, '').slice(-8)
      const recentesUlt = $app.findRecordsByFilter(
        'webhook_received',
        'fromMe = false',
        '-created',
        60,
        0,
      )
      const ult = []
      for (let ui = 0; ui < recentesUlt.length; ui++) {
        let pdigU = ''
        try {
          const rawPU = recentesUlt[ui].get('phone')
          pdigU = String(
            rawPU && typeof rawPU === 'object' ? rawPU.phone || rawPU.number || '' : rawPU || '',
          ).replace(/\D/g, '')
          try {
            const pjU = JSON.parse(pdigU)
            if (pjU && typeof pjU === 'object') pdigU = String(pjU.phone || pjU.number || '')
          } catch (_) {}
          pdigU = pdigU.replace(/\D/g, '')
        } catch (_) {}
        if (pdigU.indexOf(digitosUlt) !== -1) {
          ult.push(recentesUlt[ui])
          break
        }
      }
      if (ult && ult.length > 0) {
        const raw = ult[0].get('text')
        let bruto = ''
        if (raw && typeof raw === 'object') bruto = String(raw.message || raw.text || '')
        else {
          const s = String(raw || '')
          try {
            const pp = JSON.parse(s)
            bruto = String(pp.message || pp.text || '')
          } catch (_) {
            const mm3 = s.match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
            bruto = mm3 ? mm3[1] : s
          }
        }
        perguntaCliente = bruto
          .replace(/[\r\n]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
        if (perguntaCliente.length > 240) {
          perguntaCliente = perguntaCliente.slice(0, 237) + '...'
        }
      }
    } catch (_) {}

    // ---------- Mensagem final ----------
    const clientPart = customerName ? customerName + ' (' + phoneDisplay + ')' : phoneDisplay
    const finalMessage =
      '🔔 *ESCALADA* — ' +
      clientPart +
      '\nMotivo: ' +
      reasonLabel +
      (notaTransf ? ' | Peça: ' + notaTransf : '') +
      ' · ' +
      timeStr +
      '\n\n*CONVERSA*\n' +
      (conversa || '(sem mensagens registradas)') +
      '\n\n*O QUE ELE QUER*\n' +
      (perguntaCliente || subject) +
      '\n\n_Para responder: segure ESTA mensagem, escolha Responder e escreva. ' +
      'A IA arruma o texto e envia a ele._'

    console.log(
      '[ESCALATION-NOTIFY-PREPARED]',
      JSON.stringify({ target: '5511947518805', message: finalMessage, motivo: reasonLabel }),
    )

    try {
      const antigosUpd = $app.findRecordsByFilter(
        'escalation_outbox',
        'owner_phone = {:o} && status = {:s}',
        '-created',
        50,
        0,
        { o: '5511947518805', s: 'aguardando' },
      )
      for (let oi = 0; oi < antigosUpd.length; oi++) {
        try {
          antigosUpd[oi].set('status', 'substituido')
          $app.save(antigosUpd[oi])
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
    } catch (outboxErr) {
      console.log('[ESCALATION-OUTBOX-ERR]', String(outboxErr).slice(0, 200))
    }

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

    try {
      const zapiSendUrlU =
        'https://api.z-api.io/instances/' +
        encodeURIComponent(zapiCfg.instance) +
        '/token/' +
        encodeURIComponent(zapiCfg.token) +
        '/send-text'
      const resU = $http.send({
        url: zapiSendUrlU,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Client-Token': zapiCfg.clientToken,
        },
        body: JSON.stringify({ phone: '5511947518805', message: finalMessage }),
        timeout: 10,
      })
      const statusU = resU.statusCode
      if (statusU >= 200 && statusU < 300) {
        let idAvisoU = ''
        try {
          const corpoU = resU.json || {}
          idAvisoU = String(corpoU.messageId || corpoU.id || '').trim()
        } catch (_) {}
        if (idAvisoU) {
          try {
            const outsAvisoU = $app.findRecordsByFilter(
              'escalation_outbox',
              'owner_phone = {:o} && status = {:s}',
              '-created',
              1,
              0,
              { o: '5511947518805', s: 'aguardando' },
            )
            if (outsAvisoU && outsAvisoU.length > 0) {
              outsAvisoU[0].set('notice_message_id', idAvisoU)
              $app.save(outsAvisoU[0])
            }
          } catch (_) {}
        }
        console.log(
          '[ESCALATION-NOTIFY-SENT]',
          JSON.stringify({ target: '5511947518805', status: statusU, noticeMessageId: idAvisoU }),
        )
      } else {
        console.log(
          '[ESCALATION-NOTIFY-FAILED]',
          JSON.stringify({ status: statusU, body: String(resU.body || '').slice(0, 200) }),
        )
      }
    } catch (httpErrU) {
      console.log(
        '[ESCALATION-NOTIFY-FAILED]',
        JSON.stringify({ status: 0, body: String(httpErrU).slice(0, 200) }),
      )
    }
  } catch (fatalErrU) {
    console.log('[ESCALATION-NOTIFY-FATAL-ERR]', String(fatalErrU))
  } finally {
    e.next()
  }
}, 'chat_control')
