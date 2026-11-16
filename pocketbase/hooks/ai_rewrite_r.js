// ============================================
// /r — o dono responde pelo aviso de escalada e a IA reformula antes de enviar
// ============================================
// Por que em arquivo separado e como model hook:
//   O webhook principal (whatsapp_webhook.js) roda síncrono e descarta mensagens
//   fromMe antes de qualquer coisa assíncrona. Um model hook em `webhook_received`
//   roda DEPOIS do registro ter sido gravado, então aqui a mensagem do dono já existe.
//
// Fluxo:
//  1) Escalada grava o vínculo em `escalation_outbox` (owner_phone -> client_phone).
//  2) Dono responde NA CONVERSA DO AVISO -> chega como fromMe com sender.role = agent.
//  3) Este hook reconhece, reformula com a IA (só tom, nunca conteúdo) e envia ao cliente.
//  4) O texto do dono NUNCA vai cru: só a versão reformulada. Se a IA falhar, nada é enviado.
//
// Regra do JSVM: lógica 100% INLINE, constantes declaradas DENTRO do callback.

onRecordAfterCreateSuccess((e) => {
  try {
    const OWNER_PHONE = '5511947518805'
    const rec = e.record

    const fromMe = Boolean(rec.get('fromMe'))
    if (!fromMe) return

    // Telefone vindo do campo JSON `phone` ou `chat` (pode chegar como objeto ou bytes)
    const lerPhoneDe = (val) => {
      try {
        if (!val) return ''
        if (typeof val === 'string') {
          const t = val.trim()
          if (t.indexOf('{') === 0) {
            const p = JSON.parse(t)
            return String(p.phone || p.number || '')
          }
          return t
        }
        if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'number') {
          let pct = ''
          for (let bi = 0; bi < val.length; bi++) {
            const b = Number(val[bi]) & 0xff
            pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
          }
          const s = decodeURIComponent(pct)
          const p = JSON.parse(s)
          return String(p.phone || p.number || '')
        }
        if (typeof val === 'object') return String(val.phone || val.number || '')
      } catch (_) {}
      return ''
    }

    let origem = String(lerPhoneDe(rec.get('phone')) || lerPhoneDe(rec.get('chat')) || '').replace(
      /\D/g,
      '',
    )
    if (origem.startsWith('55') && origem.length >= 12) {
      // mantém como está: comparamos com OWNER_PHONE que já tem DDI
    }
    if (origem !== OWNER_PHONE) return

    // Só mensagens realmente enviadas pelo app (não as que o próprio CRM enviou)
    let senderRole = ''
    try {
      const snd = rec.get('sender')
      let sndObj = snd
      if (typeof snd === 'string' && snd.trim().indexOf('{') === 0) sndObj = JSON.parse(snd)
      if (Array.isArray(snd) && snd.length > 0 && typeof snd[0] === 'number') {
        let pct = ''
        for (let bi = 0; bi < snd.length; bi++) {
          const b = Number(snd[bi]) & 0xff
          pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
        }
        sndObj = JSON.parse(decodeURIComponent(pct))
      }
      if (sndObj && typeof sndObj === 'object') senderRole = String(sndObj.role || '')
    } catch (_) {}
    if (senderRole && senderRole !== 'agent') return

    // Texto da mensagem
    const lerTexto = (val) => {
      try {
        if (!val) return ''
        if (typeof val === 'string') {
          const t = val.trim()
          if (t.indexOf('{') === 0) {
            try {
              const p = JSON.parse(t)
              if (p && typeof p === 'object') return String(p.message || p.text || '')
            } catch (_) {
              const m = t.match(/['"]?message['"]?\s*:\s*['"]([^'"]*)['"]/i)
              if (m && m[1]) return m[1]
            }
          }
          return t
        }
        if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'number') {
          let pct = ''
          for (let bi = 0; bi < val.length; bi++) {
            const b = Number(val[bi]) & 0xff
            pct += '%' + (b < 16 ? '0' : '') + b.toString(16)
          }
          const s = decodeURIComponent(pct)
          try {
            const p = JSON.parse(s)
            if (p && typeof p === 'object') return String(p.message || p.text || '')
          } catch (_) {}
          return s
        }
        if (typeof val === 'object') return String(val.message || val.text || '')
      } catch (_) {}
      return ''
    }

    let texto = String(lerTexto(rec.get('text')) || '').trim()
    if (!texto) return

    // Ignora avisos do próprio sistema e comandos
    const lower = texto.toLowerCase()
    if (
      texto.indexOf('ESCALADA') !== -1 ||
      texto.indexOf('🔔') !== -1 ||
      lower.indexOf('/a') === 0 ||
      lower.indexOf('/ia') === 0 ||
      lower.indexOf('/atendente') === 0 ||
      lower.indexOf('/r') === 0
    ) {
      return
    }

    // Precisa existir vínculo aberto
    let destino = null
    try {
      const outs = $app.findRecordsByFilter(
        'escalation_outbox',
        'owner_phone = {:o} && status = {:s}',
        '-created',
        1,
        0,
        { o: OWNER_PHONE, s: 'aguardando' },
      )
      if (outs && outs.length > 0) destino = outs[0]
    } catch (outboxErr) {
      console.log('[R-OUTBOX-LOOKUP-ERR]', String(outboxErr).slice(0, 200))
    }
    if (!destino) return

    const clientePhone = String(destino.getString('client_phone') || '').trim()
    const clienteNome = String(destino.getString('cliente_nome') || '').trim()
    if (!clientePhone) return

    // Credenciais
    let openaiKey = ''
    let zapiInst = ''
    let zapiTok = ''
    let zapiClTok = ''
    try {
      const setRecs = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
      if (setRecs && setRecs.length > 0) {
        const s = setRecs[0]
        openaiKey = String(s.getString('openai_api_key') || '')
        zapiInst = String(s.getString('zapi_instance_id') || '')
        zapiTok = String(s.getString('zapi_token') || '')
        zapiClTok = String(s.getString('zapi_client_token') || '')
      }
    } catch (_) {}

    // ---------- Reformulação ----------
    let reformulado = ''
    if (openaiKey) {
      const instrucao = [
        'Você reescreve a mensagem de um atendente da RPA AUTO PARTS antes de ela ir para o cliente no WhatsApp.',
        '',
        'REGRA DE OURO: você pode mudar o TOM, nunca o CONTEÚDO.',
        '',
        'PROIBIDO acrescentar informação que não esteja no texto original: preço, prazo, data, desconto, produto, estoque, quantidade.',
        'PROIBIDO acrescentar AÇÃO ou COMPROMISSO que o atendente não assumiu. Exemplos de erro grave:',
        '  - original "não sei ainda" -> ERRADO escrever "vou verificar e te falo".',
        '  - original "vou ver com o chefe" -> ERRADO escrever "já te retorno hoje".',
        '  - original "essa peça acabou" -> ERRADO escrever "posso encomendar para você".',
        'PROIBIDO acrescentar palavra solta no fim ("por favor", "ok", "combinado") se não estiver no original.',
        'PROIBIDO usar emoji.',
        '',
        'O QUE VOCÊ DEVE FAZER: deixar a mensagem CORDIAL e acolhedora usando apenas palavras de cortesia — "claro", "sem problema", "com certeza", "desculpe", "fico feliz em ajudar". Cortesia é forma, não é fato.',
        '',
        'Se o original já é cordial, mexa o mínimo possível. Se o original é seco, aqueça só o tratamento.',
        'Se o original não responde a pergunta do cliente, sua versão também não responde — não invente resposta.',
        '',
        'Nunca use: "Como posso ajudar?", "estou à disposição", "é só avisar", "prezado cliente", "informamos que".',
        '',
        'Responda SOMENTE com a mensagem final. Sem aspas, sem explicação, sem rótulo.',
      ].join('\n')
      try {
        const resR = $http.send({
          url: 'https://api.openai.com/v1/chat/completions',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + openaiKey,
          },
          body: JSON.stringify({
            model: 'gpt-6.1-terra',
            messages: [
              { role: 'system', content: instrucao },
              { role: 'user', content: texto },
            ],
            max_completion_tokens: 300,
            reasoning_effort: 'none',
          }),
          timeout: 30,
        })
        if (resR.statusCode >= 200 && resR.statusCode < 300) {
          const out =
            resR.json && resR.json.choices && resR.json.choices[0] && resR.json.choices[0].message
              ? String(resR.json.choices[0].message.content || '').trim()
              : ''
          if (out) reformulado = out
        } else {
          console.log(
            '[R-REWRITE-ERR]',
            JSON.stringify({
              status: resR.statusCode,
              body: String(resR.body || '').slice(0, 200),
            }),
          )
        }
      } catch (rwErr) {
        console.log('[R-REWRITE-EXC]', String(rwErr).slice(0, 200))
      }
    }

    if (!reformulado) {
      // Não envia nada: o texto do dono NUNCA vai cru. Avisa o dono.
      try {
        if (zapiInst && zapiTok && zapiClTok) {
          $http.send({
            url:
              'https://api.z-api.io/instances/' +
              encodeURIComponent(zapiInst) +
              '/token/' +
              encodeURIComponent(zapiTok) +
              '/send-text',
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Client-Token': zapiClTok },
            body: JSON.stringify({
              phone: OWNER_PHONE,
              message:
                '⚠️ Não consegui reformular sua resposta, então NÃO enviei ao cliente. Tente de novo em instantes.',
            }),
            timeout: 20,
          })
        }
      } catch (_) {}
      console.log('[R-REWRITE-FAILED]', JSON.stringify({ enviado: false, cliente: clientePhone }))
      return
    }

    // ---------- Envio ao cliente ----------
    let enviou = false
    let zapiStatus = 0
    try {
      if (zapiInst && zapiTok && zapiClTok) {
        const resSend = $http.send({
          url:
            'https://api.z-api.io/instances/' +
            encodeURIComponent(zapiInst) +
            '/token/' +
            encodeURIComponent(zapiTok) +
            '/send-text',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Client-Token': zapiClTok },
          body: JSON.stringify({ phone: clientePhone, message: reformulado }),
          timeout: 20,
        })
        zapiStatus = resSend.statusCode
        enviou = zapiStatus >= 200 && zapiStatus < 300
      }
    } catch (sendErr) {
      console.log('[R-SEND-ERR]', String(sendErr).slice(0, 200))
    }

    // Fecha o vínculo
    try {
      destino.set('status', enviou ? 'respondido' : 'falha_envio')
      $app.save(destino)
    } catch (_) {}

    console.log(
      '[AI-REWRITE-SENT]',
      JSON.stringify({
        original: texto.slice(0, 200),
        reformulado: reformulado.slice(0, 200),
        cliente: clientePhone.slice(0, 4) + '****' + clientePhone.slice(-2),
        clienteNome: clienteNome,
        enviado: enviou,
        zapiStatus: zapiStatus,
      }),
    )
  } catch (fatal) {
    console.log('[R-FATAL-ERR]', String(fatal).slice(0, 300))
  } finally {
    e.next()
  }
}, 'webhook_received')
