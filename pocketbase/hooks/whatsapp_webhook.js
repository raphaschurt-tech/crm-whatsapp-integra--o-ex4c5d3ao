// Rota POST explícita no caminho principal do webhook do WhatsApp (Z-API)
routerAdd('POST', '/backend/v1/whatsapp/webhook', (e) => {
  // Telefone do dono: destino dos avisos de escalada e origem do comando /r.
  // Precisa ser declarado DENTRO do callback: o JSVM do Skip roda cada callback
  // em pool de VM separado e não enxerga declaração de topo (daria ReferenceError).
  const OWNER_PHONE = '5511947518805'

  // ==========================================
  // SEGURANÇA: só a Z-API pode chamar este endpoint
  // ==========================================
  // Antes desta checagem, qualquer pessoa que descobrisse a URL conseguia gravar
  // mensagem falsa no histórico do CRM (comprovado em 16/11). A Z-API permite
  // enviar um header fixo em todos os callbacks; o valor vive em settings.
  // Se `webhook_secret` estiver vazio, a rota aceita (compatibilidade) mas avisa no log.
  let segredoEsperado = ''
  try {
    const setRecsSec = $app.findRecordsByFilter('settings', 'id != ""', '-created', 1, 0)
    if (setRecsSec && setRecsSec.length > 0) {
      segredoEsperado = String(setRecsSec[0].getString('webhook_secret') || '').trim()
    }
  } catch (_) {}

  if (!segredoEsperado) {
    console.log(
      '[WEBHOOK-SECURITY-WARN] webhook_secret vazio em settings: endpoint aceita qualquer origem',
    )
  } else {
    let recebidoSec = ''
    try {
      const infoSec = e.requestInfo()
      const hsSec = infoSec.headers || {}
      recebidoSec = String(
        hsSec['x-webhook-secret'] || hsSec['X-Webhook-Secret'] || hsSec['x-zapi-secret'] || '',
      ).trim()
      // A Z-API padrão NÃO envia header customizado nos webhooks (isso só existe no
      // Omni Z-API, outro produto). Sem esta segunda via o segredo nunca chegaria e
      // toda mensagem recebida viraria 401 — a IA ficaria muda. O segredo também é
      // aceito na query string da própria URL do webhook (?secret=...), que o
      // configure-webhook grava na Z-API.
      if (!recebidoSec) {
        const qSec = infoSec.query || {}
        let qv = qSec['secret'] || qSec['s'] || ''
        if (Array.isArray(qv)) {
          const arr = qv
          if (arr.length > 0 && typeof arr[0] === 'number') {
            // campo json/bytes: decodifica os bytes como UTF-8
            try {
              recebidoSec = decodeURIComponent(
                arr.map((b) => '%' + ('0' + (b & 0xff).toString(16)).slice(-2)).join(''),
              ).trim()
            } catch (_) {
              recebidoSec = ''
            }
          } else {
            qv = arr[0] || ''
          }
        }
        if (!recebidoSec) recebidoSec = String(qv).trim()
      }
    } catch (_) {}
    if (recebidoSec !== segredoEsperado) {
      console.log(
        '[WEBHOOK-UNAUTHORIZED]',
        JSON.stringify({
          timestamp: new Date().toISOString(),
          motivo: 'secret_invalido_ou_ausente',
          temHeader: Boolean(recebidoSec),
        }),
      )
      return e.json(401, { status: 'unauthorized' })
    }
  }

  let rawBody = e.requestInfo().body
  let body = {}

  if (typeof rawBody === 'string') {
    try {
      body = JSON.parse(rawBody)
    } catch (_) {
      body = {}
    }
  } else if (rawBody && typeof rawBody === 'object') {
    body = rawBody
  }

  // ADIÇÃO E: Verificação NO INÍCIO do processamento contra grupos (@g.us)
  // Se o remetente (from) contiver "@g.us", retornar resposta "ignored_group" com status 200, sem processar pela IA.
  // IMPORTANTE: NÃO bloquear "@lid" — JIDs com @lid seguem o fluxo normal existente de resolução via whatsapp_lid_maps.
  const earlyCheckCandidates = [
    body.from,
    body.sender,
    body.chatId,
    body.phone,
    body.data && body.data.key && body.data.key.remoteJid,
    body.data && body.data.key && body.data.key.participant,
  ]
  for (let c = 0; c < earlyCheckCandidates.length; c++) {
    const cand = earlyCheckCandidates[c]
    if (cand) {
      const candStr = String(
        typeof cand === 'object' ? cand.phone || cand.id || '' : cand,
      ).toLowerCase()
      if (candStr.includes('@g.us')) {
        console.log('[WEBHOOK-IGNORED-GROUP-EARLY]', JSON.stringify({ source: candStr }))
        return e.json(200, { status: 'ignored_group' })
      }
    }
  }

  // 1. Extrair campos do payload Z-API de forma segura e resiliente a diferentes formatos
  const eventType =
    body.type ||
    body.event ||
    body.eventType ||
    (body.data && body.data.message ? 'message' : '') ||
    'ReceivedCallback'

  const rawInstanceId = String(body.instanceId || body.instance_id || '')
  let maskedInstanceId = ''
  if (rawInstanceId) {
    if (rawInstanceId.length > 8) {
      maskedInstanceId = rawInstanceId.slice(0, 4) + '****' + rawInstanceId.slice(-4)
    } else {
      maskedInstanceId = '****'
    }
  }

  // Função auxiliar interna para verificar se uma string/JID é @lid ou número interno inválido
  const isLidString = (val) => {
    if (!val) return false
    const s = String(val).trim()
    if (s.toLowerCase().includes('@lid')) return true
    const digits = s.replace(/\D/g, '')
    // WhatsApp LIDs têm normalmente 14 ou 15 dígitos sem código DDI/DDD válido
    if (digits.length >= 14) return true
    return false
  }

  // Função auxiliar interna para extrair o LID limpo (apenas dígitos)
  const extractLidDigits = (val) => {
    if (!val) return ''
    const s = String(val).trim()
    if (!isLidString(s)) return ''
    let clean = s
    if (clean.includes('@')) {
      clean = clean.split('@')[0]
    }
    return clean.replace(/\D/g, '')
  }

  // Função auxiliar interna para verificar se é grupo do WhatsApp
  const isGroupString = (val) => {
    if (!val) return false
    const s = String(val).trim().toLowerCase()
    return s.includes('@g.us') || s.includes('-group')
  }

  const isFromMe = Boolean(
    body.fromMe === true ||
    body.fromMe === 'true' ||
    (body.data &&
      body.data.key &&
      (body.data.key.fromMe === true || body.data.key.fromMe === 'true')),
  )

  // Extração resiliente de telefone e detecção de LID/Grupo.
  // Quando isFromMe = true (mensagem enviada pelo celular ou número conectado),
  // o destinatário real da conversa deve ter PRECEDÊNCIA sobre o próprio número conectado:
  // - data.key.remoteJid (Baileys / Z-API data)
  // - body.to, body.recipient, body.recipientPhone, body.destPhone, body.chatId, body.chat
  // - se ainda for o connectedPhone, buscar conversa mais recente no banco antes de cair em si mesmo
  const candidatePhones = isFromMe
    ? [
        body.data && body.data.key && body.data.key.remoteJid,
        body.recipientPhone,
        body.recipient,
        body.to,
        body.destPhone,
        body.chatId,
        body.chat && typeof body.chat === 'object'
          ? body.chat.phone || body.chat.chatId || body.chat.id
          : body.chat,
        body.data && body.data.key && body.data.key.participant,
        body.phone && typeof body.phone === 'object'
          ? body.phone.phone || body.phone.number
          : body.phone,
        body.senderPhone,
        body.participantPhone,
      ]
    : [
        body.phone && typeof body.phone === 'object'
          ? body.phone.phone || body.phone.number
          : body.phone,
        body.senderPhone,
        body.participantPhone,
        body.userPhone,
        body.chat && typeof body.chat === 'object'
          ? body.chat.phone || body.chat.chatId || body.chat.id
          : body.chat,
        body.sender && typeof body.sender === 'object'
          ? body.sender.phone || body.sender.id
          : body.sender,
        body.data && body.data.key && body.data.key.remoteJid,
        body.data && body.data.key && body.data.key.participant,
      ]

  let resolvedPhone = ''
  let hasLid = false
  let detectedLid = ''
  let isGroup = false

  for (let i = 0; i < candidatePhones.length; i++) {
    const candidate = candidatePhones[i]
    if (!candidate) continue
    const candStr = String(candidate).trim()

    if (isGroupString(candStr)) {
      isGroup = true
    }
    if (isLidString(candStr)) {
      hasLid = true
      if (!detectedLid) {
        detectedLid = extractLidDigits(candStr)
      }
    }

    // Se contiver @s.whatsapp.net ou @c.us, extrair o prefixo
    let cleanCandidate = candStr
    if (cleanCandidate.includes('@')) {
      cleanCandidate = cleanCandidate.split('@')[0]
    }

    const digits = cleanCandidate.replace(/\D/g, '')
    // Se não é grupo, não contém @lid e tem comprimento típico de telefone (10 a 13 dígitos)
    if (!candStr.toLowerCase().includes('@lid') && !candStr.toLowerCase().includes('@g.us')) {
      if (digits.length >= 10 && digits.length <= 13) {
        resolvedPhone = digits
        break
      }
    }
  }

  // Também verificar campos explícitos de LID no payload caso não tenha sido pego nos candidatePhones
  if (!detectedLid) {
    const lidCandidates = [
      body.lid,
      body.chatLid,
      body.authorLid,
      body.senderLid,
      body.recipientLid,
      body.data && body.data.key && body.data.key.remoteJid && isLidString(body.data.key.remoteJid)
        ? body.data.key.remoteJid
        : '',
      body.data &&
      body.data.key &&
      body.data.key.participant &&
      isLidString(body.data.key.participant)
        ? body.data.key.participant
        : '',
      body.chat && typeof body.chat === 'object' ? body.chat.lid || body.chat.chatLid : '',
      body.sender && typeof body.sender === 'object' ? body.sender.lid : '',
    ]
    for (let l = 0; l < lidCandidates.length; l++) {
      const c = lidCandidates[l]
      if (c && isLidString(c)) {
        detectedLid = extractLidDigits(c)
        hasLid = true
        break
      }
    }
  }

  // Se é grupo, ignorar imediatamente (não processar nem poluir chat/IA)
  if (isGroup) {
    console.log('[WEBHOOK-IGNORED-GROUP]', JSON.stringify({ instanceId: maskedInstanceId }))
    return e.json(200, { status: 'ignored_group' })
  }

  // Normalização preliminar de telefone
  let normalizedPhone = resolvedPhone
  if (normalizedPhone.length === 10 || normalizedPhone.length === 11) {
    normalizedPhone = '55' + normalizedPhone
  }

  // ==========================================
  // MAPA PERSISTIDO LID -> TELEFONE REAL
  // ==========================================
  // 1. ALIMENTAÇÃO: se for mensagem de cliente (!isFromMe) e tivermos tanto LID quanto telefone real válido,
  // gravamos ou atualizamos na coleção whatsapp_lid_maps
  if (
    !isFromMe &&
    detectedLid &&
    normalizedPhone &&
    normalizedPhone.length >= 10 &&
    normalizedPhone.length <= 13
  ) {
    try {
      let existingLidRec = null
      try {
        const foundMaps = $app.findRecordsByFilter(
          'whatsapp_lid_maps',
          'lid = {:lid}',
          '-created',
          1,
          0,
          { lid: detectedLid },
        )
        if (foundMaps && foundMaps.length > 0) {
          existingLidRec = foundMaps[0]
        }
      } catch (_) {}

      if (existingLidRec) {
        if (existingLidRec.getString('phone') !== normalizedPhone) {
          existingLidRec.set('phone', normalizedPhone)
          $app.save(existingLidRec)
          console.log(
            '[LID-MAP-UPDATED]',
            JSON.stringify({
              lid: detectedLid,
              phone: normalizedPhone.slice(0, 4) + '****' + normalizedPhone.slice(-2),
            }),
          )
        }
      } else {
        const lidCol = $app.findCollectionByNameOrId('whatsapp_lid_maps')
        const newLidRec = new Record(lidCol)
        newLidRec.set('lid', detectedLid)
        newLidRec.set('phone', normalizedPhone)
        $app.save(newLidRec)
        console.log(
          '[LID-MAP-CREATED]',
          JSON.stringify({
            lid: detectedLid,
            phone: normalizedPhone.slice(0, 4) + '****' + normalizedPhone.slice(-2),
          }),
        )
      }
    } catch (lidMapSaveErr) {
      console.log('[LID-MAP-SAVE-ERR]', lidMapSaveErr.message || String(lidMapSaveErr))
    }
  }

  // ==========================================
  // 1b. REPARO: religar no cadastro as mensagens antigas que ficaram presas no LID
  // ==========================================
  // BUG CORRIGIDO (caso Gildo, 25/11): o Raphael escreveu "Bom dia" e "ficou pronta a
  // caixa" pelo celular. Essas mensagens chegaram com isLid=true e SEM telefone. Como
  // ele é o dono, a mensagem não passa pelo cadastro de LID e ficava gravada como
  // {"isLid":true,"phone":"252793235456163"} — fora da conversa do cliente. A IA não
  // via que ele já tinha falado, não sabia de qual peça se tratava e cumprimentava de
  // novo. Provado no log: o mapa LID->telefone do Gildo só nasceu às 13:49:39Z, DEPOIS
  // das duas mensagens do dono (13:49:11Z e 13:49:18Z).
  // Agora, sempre que um LID é mapeado para um telefone, as mensagens daquele LID que
  // já estavam no banco sem telefone são religadas — o histórico passa a ser contínuo.
  if (!isFromMe && detectedLid && normalizedPhone && normalizedPhone.length >= 10) {
    try {
      const lidLimpo = String(detectedLid).replace(/'/g, "\\'")
      const presas = $app.findRecordsByFilter(
        'webhook_received',
        "chat.phone = '" + lidLimpo + "'",
        '-created',
        300,
        0,
      )
      let religadas = 0
      for (let i = 0; i < (presas || []).length; i++) {
        const recP = presas[i]
        try {
          recP.set('phone', { phone: normalizedPhone })
          recP.set('chat', { phone: normalizedPhone })
          $app.save(recP)
          religadas++
        } catch (_) {}
      }
      if (religadas > 0) {
        console.log(
          '[LID-HISTORICO-RELIGADO]',
          JSON.stringify({
            lid: detectedLid,
            telefone: normalizedPhone.slice(0, 4) + '****' + normalizedPhone.slice(-2),
            mensagensReligadas: religadas,
          }),
        )
      }
    } catch (reparoErr) {
      console.log('[LID-HISTORICO-ERR]', String(reparoErr).slice(0, 150))
    }
  }

  // 2. RESOLUÇÃO: se for fromMe=true e NÃO tiver telefone resolvido, mas tiver detectedLid (ou hasLid),
  // consultamos whatsapp_lid_maps para encontrar o telefone real correspondente!
  if (isFromMe && !normalizedPhone && detectedLid) {
    try {
      const foundLidRecords = $app.findRecordsByFilter(
        'whatsapp_lid_maps',
        'lid = {:lid}',
        '-created',
        1,
        0,
        { lid: detectedLid },
      )
      if (foundLidRecords && foundLidRecords.length > 0) {
        const mappedPhone = foundLidRecords[0].getString('phone')
        if (mappedPhone) {
          const cleanMapped = mappedPhone.replace(/\D/g, '')
          if (cleanMapped.length >= 10 && cleanMapped.length <= 13) {
            normalizedPhone =
              cleanMapped.length === 10 || cleanMapped.length === 11
                ? '55' + cleanMapped
                : cleanMapped
            console.log(
              '[WEBHOOK-LID-RESOLVED-FROM-MAP]',
              JSON.stringify({
                lid: detectedLid,
                resolvedPhone: normalizedPhone.slice(0, 4) + '****' + normalizedPhone.slice(-2),
              }),
            )
          }
        }
      }
    } catch (lidLookupErr) {
      console.log('[LID-LOOKUP-ERR]', lidLookupErr.message || String(lidLookupErr))
    }
  }

  // Se a mensagem foi enviada por nós (fromMe=true) e o número resolvido ainda coincidir com o
  // número conectado configurado em settings (ou body.connectedPhone), precisamos resolver o cliente real!
  if (isFromMe) {
    let connectedNumberDigits = ''
    if (body.connectedPhone) {
      connectedNumberDigits = String(body.connectedPhone).replace(/\D/g, '')
      if (connectedNumberDigits.length === 10 || connectedNumberDigits.length === 11) {
        connectedNumberDigits = '55' + connectedNumberDigits
      }
    }
    if (!connectedNumberDigits) {
      try {
        const setRec = $app.findRecordsByFilter(
          'settings',
          "whatsapp_number != ''",
          '-created',
          1,
          0,
        )
        if (setRec && setRec.length > 0) {
          connectedNumberDigits = String(setRec[0].get('whatsapp_number') || '').replace(/\D/g, '')
          if (connectedNumberDigits.length === 10 || connectedNumberDigits.length === 11) {
            connectedNumberDigits = '55' + connectedNumberDigits
          }
        }
      } catch (_) {}
    }

    // Se o número resolvido é exatamente o número conectado, o webhook da Z-API não informou o cliente diretamente
    // nos campos primários. Nesse caso, buscamos o cliente ativo mais recente que nos enviou mensagem nos últimos 30 minutos!
    if (normalizedPhone && connectedNumberDigits && normalizedPhone === connectedNumberDigits) {
      try {
        const recentIncoming = $app.findRecordsByFilter(
          'webhook_received',
          "fromMe = false && phone != ''",
          '-created',
          1,
          0,
        )
        if (recentIncoming && recentIncoming.length > 0) {
          const incRec = recentIncoming[0]
          let incPhone = ''
          const pVal = incRec.get('phone')
          if (typeof pVal === 'string') incPhone = pVal
          else if (pVal && typeof pVal === 'object' && pVal.phone) incPhone = String(pVal.phone)
          const cleanInc = incPhone.replace(/\D/g, '')
          if (
            cleanInc &&
            cleanInc !== connectedNumberDigits &&
            cleanInc.length >= 10 &&
            cleanInc.length <= 13
          ) {
            normalizedPhone =
              cleanInc.length === 10 || cleanInc.length === 11 ? '55' + cleanInc : cleanInc
            console.log(
              '[WEBHOOK-FROM-ME-RESOLVED-FROM-RECENT-CHAT]',
              JSON.stringify({
                original: connectedNumberDigits,
                resolvedToClient: normalizedPhone.slice(0, 4) + '****' + normalizedPhone.slice(-2),
              }),
            )
          }
        }
      } catch (errRec) {
        console.log('[WEBHOOK-RESOLVE-CLIENT-ERR]', errRec.message || String(errRec))
      }
    }
  }

  let maskedSenderPhone = ''
  if (normalizedPhone) {
    if (normalizedPhone.length > 6) {
      maskedSenderPhone = normalizedPhone.slice(0, 4) + '****' + normalizedPhone.slice(-2)
    } else {
      maskedSenderPhone = '****'
    }
  }

  // Extrair messageId
  let messageId = ''
  if (body.messageId) {
    messageId = String(body.messageId)
  } else if (body.id) {
    messageId = String(body.id)
  } else if (body.data && body.data.key && body.data.key.id) {
    messageId = String(body.data.key.id)
  }

  // ==========================================
  // DETECÇÃO DE MENSAGEM DE ÁUDIO
  // ==========================================
  let isAudio = false
  let rawAudioUrl = ''

  // 1. Verificar objeto body.audio (formato padrão Z-API: { audioUrl: '...', mimeType: '...', ptt: true })
  if (body.audio) {
    isAudio = true
    if (typeof body.audio === 'object' && body.audio !== null) {
      rawAudioUrl = String(
        body.audio.audioUrl || body.audio.url || body.audio.fileUrl || body.audio.link || '',
      )
    } else if (typeof body.audio === 'string') {
      rawAudioUrl = body.audio
    }
  }

  // 2. Verificar body.audioMessage
  if (!rawAudioUrl && body.audioMessage) {
    isAudio = true
    if (typeof body.audioMessage === 'object' && body.audioMessage !== null) {
      rawAudioUrl = String(
        body.audioMessage.audioUrl || body.audioMessage.url || body.audioMessage.fileUrl || '',
      )
    } else if (typeof body.audioMessage === 'string') {
      rawAudioUrl = body.audioMessage
    }
  }

  // 3. Verificar body.audioUrl direto
  if (!rawAudioUrl && body.audioUrl) {
    isAudio = true
    rawAudioUrl = String(body.audioUrl)
  }

  // 4. Verificar outros campos (type/messageType = 'audio' ou 'ptt' ou 'voice')
  const msgType = String(body.type || body.messageType || body.mediaType || '').toLowerCase()
  if (
    msgType === 'audio' ||
    msgType === 'ptt' ||
    msgType === 'voice' ||
    msgType === 'audiomessage'
  ) {
    isAudio = true
    if (!rawAudioUrl) {
      rawAudioUrl = String(body.fileUrl || body.mediaUrl || body.url || '')
    }
  }

  // 5. Verificar em body.data se veio aninhado (ex: body.data.message.audioMessage)
  if (body.data && typeof body.data === 'object') {
    const dataMsg = body.data.message || body.data
    if (dataMsg.audioMessage) {
      isAudio = true
      if (typeof dataMsg.audioMessage === 'object') {
        rawAudioUrl =
          rawAudioUrl || String(dataMsg.audioMessage.audioUrl || dataMsg.audioMessage.url || '')
      }
    }
  }

  // ==========================================
  // DETECÇÃO DE CONTATO COMPARTILHADO (vCard)
  // ==========================================
  // PEDIDO (04/12): o Raphael mandou o contato do guincho ao Alex e o sistema
  // não guardou NADA — texto vazio, sem anexo. A IA então perguntou de novo se
  // ele precisava do guincho. O WhatsApp manda contato como cartão (vCard) e o
  // webhook não tinha nenhum tratamento para isso.
  // Aqui o contato é extraído e guardado como texto legível, para a IA ver.
  let lookedLikeContact = false
  let contactNameOut = ''
  let contactPhoneOut = ''
  let contactCountOut = 0

  const _extraiContatos = (fonte, profundidade) => {
    if (!fonte || typeof fonte !== 'object' || profundidade > 3) return
    const arr = fonte.contactsArrayMessage || fonte.contacts || fonte.vcard
    if (Array.isArray(arr)) {
      for (let i = 0; i < arr.length && i < 20; i++) {
        const um = arr[i] || {}
        const nome = String(um.displayName || um.name || um.fullName || '').trim()
        const vcard = String(um.vcard || um.vCard || '')
        let fone = String(um.phone || um.phoneNumber || '').replace(/\D/g, '')
        if (!fone && vcard) {
          // procura TEL;...:5511... no vCard
          const mTel = vcard.match(/TEL[^:\n]*:\s*([+\d\s().-]{8,})/i)
          if (mTel) fone = String(mTel[1]).replace(/\D/g, '')
        }
        if (fone && fone.length >= 10) {
          contactCountOut++
          if (nome) contactNameOut = contactNameOut ? contactNameOut + ', ' + nome : nome
          if (!contactPhoneOut) contactPhoneOut = fone
        }
      }
      if (contactCountOut > 0) lookedLikeContact = true
      return
    }
    if (typeof arr === 'string' && arr.indexOf('BEGIN:VCARD') !== -1) {
      const blocos = arr.split('BEGIN:VCARD')
      for (let b = 1; b < blocos.length; b++) {
        const bloco = blocos[b]
        const mNome = bloco.match(/\nFN[^:\n]*:\s*([^\r\n]+)/i)
        const mTel = bloco.match(/TEL[^:\n]*:\s*([+\d\s().-]{8,})/i)
        const nome = mNome ? String(mNome[1]).trim() : ''
        const fone = mTel ? String(mTel[1]).replace(/\D/g, '') : ''
        if (fone && fone.length >= 10) {
          contactCountOut++
          if (nome) contactNameOut = contactNameOut ? contactNameOut + ', ' + nome : nome
          if (!contactPhoneOut) contactPhoneOut = fone
        }
      }
      if (contactCountOut > 0) lookedLikeContact = true
      return
    }
    // desce um nível nos padrões conhecidos
    const filhos = ['message', 'data', 'contactMessage', 'contact', 'messageBody']
    for (let f = 0; f < filhos.length; f++) {
      if (fonte[filhos[f]]) _extraiContatos(fonte[filhos[f]], profundidade + 1)
    }
  }

  try {
    _extraiContatos(body, 0)
  } catch (_) {}

  if (!lookedLikeContact) {
    const tipoBruto = String(body.type || body.messageType || body.mediaType || '').toLowerCase()
    if (
      tipoBruto === 'contact' ||
      tipoBruto === 'contacts' ||
      tipoBruto === 'vcard' ||
      tipoBruto === 'contactmessage'
    ) {
      lookedLikeContact = true
    }
  }

  if (lookedLikeContact) {
    console.log(
      '[WEBHOOK-CONTATO-RECEBIDO]',
      JSON.stringify({
        telefoneDaConversa: maskedSenderPhone,
        contatos: contactCountOut,
        nomes: contactNameOut,
        primeiroTelefone: contactPhoneOut,
      }),
    )
  }

  // ==========================================
  // DETECÇÃO DE MÍDIA (IMAGEM, VÍDEO, DOCUMENTO)
  // ==========================================
  let attachmentUrl = ''
  let attachmentType = '' // 'image' | 'video' | 'document'
  let attachmentName = ''
  let attachmentMimeType = ''
  let mediaCaption = ''

  // Função auxiliar para extrair mimeType de múltiplos formatos da Z-API
  const extractMimeType = (obj) => {
    if (!obj || typeof obj !== 'object') return ''
    return String(
      obj.mimeType || obj.mimetype || obj.mime_type || obj.contentType || obj['content-type'] || '',
    ).trim()
  }

  // Função auxiliar para extrair fileName/title de múltiplos formatos da Z-API
  const extractFileName = (obj) => {
    if (!obj || typeof obj !== 'object') return ''
    return String(
      obj.fileName || obj.filename || obj.name || obj.title || obj.documentName || '',
    ).trim()
  }

  // 1. Imagem
  if (body.image) {
    attachmentType = 'image'
    if (typeof body.image === 'object' && body.image !== null) {
      attachmentUrl = String(
        body.image.imageUrl || body.image.url || body.image.fileUrl || body.image.link || '',
      )
      if (body.image.caption) mediaCaption = String(body.image.caption)
      attachmentName = extractFileName(body.image)
      attachmentMimeType = extractMimeType(body.image)
    } else if (typeof body.image === 'string') {
      attachmentUrl = body.image
    }
  } else if (body.imageMessage) {
    attachmentType = 'image'
    if (typeof body.imageMessage === 'object' && body.imageMessage !== null) {
      attachmentUrl = String(
        body.imageMessage.imageUrl || body.imageMessage.url || body.imageMessage.fileUrl || '',
      )
      if (body.imageMessage.caption) mediaCaption = String(body.imageMessage.caption)
      attachmentName = extractFileName(body.imageMessage)
      attachmentMimeType = extractMimeType(body.imageMessage)
    } else if (typeof body.imageMessage === 'string') {
      attachmentUrl = body.imageMessage
    }
  } else if (body.imageUrl) {
    attachmentType = 'image'
    attachmentUrl = String(body.imageUrl)
    if (body.caption) mediaCaption = String(body.caption)
  }

  // 2. Vídeo
  if (!attachmentUrl) {
    if (body.video) {
      attachmentType = 'video'
      if (typeof body.video === 'object' && body.video !== null) {
        attachmentUrl = String(
          body.video.videoUrl || body.video.url || body.video.fileUrl || body.video.link || '',
        )
        if (body.video.caption) mediaCaption = String(body.video.caption)
        attachmentName = extractFileName(body.video)
        attachmentMimeType = extractMimeType(body.video)
      } else if (typeof body.video === 'string') {
        attachmentUrl = body.video
      }
    } else if (body.videoMessage) {
      attachmentType = 'video'
      if (typeof body.videoMessage === 'object' && body.videoMessage !== null) {
        attachmentUrl = String(
          body.videoMessage.videoUrl || body.videoMessage.url || body.videoMessage.fileUrl || '',
        )
        if (body.videoMessage.caption) mediaCaption = String(body.videoMessage.caption)
        attachmentName = extractFileName(body.videoMessage)
        attachmentMimeType = extractMimeType(body.videoMessage)
      } else if (typeof body.videoMessage === 'string') {
        attachmentUrl = body.videoMessage
      }
    } else if (body.videoUrl) {
      attachmentType = 'video'
      attachmentUrl = String(body.videoUrl)
      if (body.caption) mediaCaption = String(body.caption)
    }
  }

  // 3. Documento
  if (!attachmentUrl) {
    if (body.document) {
      attachmentType = 'document'
      if (typeof body.document === 'object' && body.document !== null) {
        attachmentUrl = String(
          body.document.documentUrl ||
            body.document.url ||
            body.document.fileUrl ||
            body.document.link ||
            '',
        )
        if (body.document.caption) mediaCaption = String(body.document.caption)
        attachmentName = extractFileName(body.document)
        attachmentMimeType = extractMimeType(body.document)
      } else if (typeof body.document === 'string') {
        attachmentUrl = body.document
      }
    } else if (body.documentMessage) {
      attachmentType = 'document'
      if (typeof body.documentMessage === 'object' && body.documentMessage !== null) {
        attachmentUrl = String(
          body.documentMessage.documentUrl ||
            body.documentMessage.url ||
            body.documentMessage.fileUrl ||
            '',
        )
        if (body.documentMessage.caption) mediaCaption = String(body.documentMessage.caption)
        attachmentName = extractFileName(body.documentMessage)
        attachmentMimeType = extractMimeType(body.documentMessage)
      } else if (typeof body.documentMessage === 'string') {
        attachmentUrl = body.documentMessage
      }
    } else if (body.documentUrl) {
      attachmentType = 'document'
      attachmentUrl = String(body.documentUrl)
      attachmentName = extractFileName(body)
      attachmentMimeType = extractMimeType(body)
      if (body.caption) mediaCaption = String(body.caption)
    }
  }

  // 4. Variantes de type / messageType / mediaType = image/photo/video/document com fileUrl/mediaUrl
  if (!attachmentUrl) {
    const rawMediaType = String(body.type || body.messageType || body.mediaType || '').toLowerCase()
    if (rawMediaType === 'image' || rawMediaType === 'photo') {
      attachmentType = 'image'
      attachmentUrl = String(body.fileUrl || body.mediaUrl || body.url || '')
      if (body.caption) mediaCaption = String(body.caption)
      attachmentName = extractFileName(body)
      attachmentMimeType = extractMimeType(body)
    } else if (rawMediaType === 'video') {
      attachmentType = 'video'
      attachmentUrl = String(body.fileUrl || body.mediaUrl || body.url || '')
      if (body.caption) mediaCaption = String(body.caption)
      attachmentName = extractFileName(body)
      attachmentMimeType = extractMimeType(body)
    } else if (rawMediaType === 'document') {
      attachmentType = 'document'
      attachmentUrl = String(body.fileUrl || body.mediaUrl || body.url || '')
      if (body.caption) mediaCaption = String(body.caption)
      attachmentName = extractFileName(body)
      attachmentMimeType = extractMimeType(body)
    }
  }

  // 5. Versões aninhadas em body.data (padrão Baileys / Z-API data.message)
  if (!attachmentUrl && body.data && typeof body.data === 'object') {
    const dataMsg = body.data.message || body.data
    if (dataMsg.imageMessage) {
      attachmentType = 'image'
      if (typeof dataMsg.imageMessage === 'object') {
        attachmentUrl = String(
          dataMsg.imageMessage.imageUrl ||
            dataMsg.imageMessage.url ||
            dataMsg.imageMessage.fileUrl ||
            '',
        )
        if (dataMsg.imageMessage.caption) mediaCaption = String(dataMsg.imageMessage.caption)
        attachmentName = extractFileName(dataMsg.imageMessage)
        attachmentMimeType = extractMimeType(dataMsg.imageMessage)
      } else if (typeof dataMsg.imageMessage === 'string') {
        attachmentUrl = dataMsg.imageMessage
      }
    } else if (dataMsg.videoMessage) {
      attachmentType = 'video'
      if (typeof dataMsg.videoMessage === 'object') {
        attachmentUrl = String(
          dataMsg.videoMessage.videoUrl ||
            dataMsg.videoMessage.url ||
            dataMsg.videoMessage.fileUrl ||
            '',
        )
        if (dataMsg.videoMessage.caption) mediaCaption = String(dataMsg.videoMessage.caption)
        attachmentName = extractFileName(dataMsg.videoMessage)
        attachmentMimeType = extractMimeType(dataMsg.videoMessage)
      } else if (typeof dataMsg.videoMessage === 'string') {
        attachmentUrl = dataMsg.videoMessage
      }
    } else if (dataMsg.documentMessage) {
      attachmentType = 'document'
      if (typeof dataMsg.documentMessage === 'object') {
        attachmentUrl = String(
          dataMsg.documentMessage.documentUrl ||
            dataMsg.documentMessage.url ||
            dataMsg.documentMessage.fileUrl ||
            '',
        )
        if (dataMsg.documentMessage.caption) mediaCaption = String(dataMsg.documentMessage.caption)
        attachmentName = extractFileName(dataMsg.documentMessage)
        attachmentMimeType = extractMimeType(dataMsg.documentMessage)
      } else if (typeof dataMsg.documentMessage === 'string') {
        attachmentUrl = dataMsg.documentMessage
      }
    }
  }

  // Fallbacks de mimeType e fileName na raiz do body ou data se ainda vazios
  if (!attachmentMimeType) {
    attachmentMimeType =
      extractMimeType(body) ||
      (body.data && typeof body.data === 'object' ? extractMimeType(body.data) : '')
  }
  if (!attachmentName) {
    attachmentName =
      extractFileName(body) ||
      (body.data && typeof body.data === 'object' ? extractFileName(body.data) : '')
  }

  // Se mimeType indicar documento ou pdf, garantir attachmentType = 'document'
  if (
    attachmentMimeType &&
    (attachmentMimeType.toLowerCase().includes('pdf') ||
      attachmentMimeType.toLowerCase().includes('document') ||
      attachmentMimeType.toLowerCase().includes('xml'))
  ) {
    if (!attachmentType) attachmentType = 'document'
  }

  // Definir nome padrão amigável caso não tenha vindo fileName
  if (attachmentUrl && !attachmentName) {
    if (attachmentType === 'image') attachmentName = 'Imagem'
    else if (attachmentType === 'video') attachmentName = 'Vídeo'
    else if (attachmentType === 'document') {
      attachmentName = attachmentMimeType.toLowerCase().includes('pdf')
        ? 'documento.pdf'
        : 'Documento'
    }
  }

  // Extrair texto da mensagem (caso venha preenchido ou seja mensagem de texto)
  let incomingText = ''
  if (body.text) {
    if (typeof body.text === 'object' && body.text !== null) {
      incomingText = String(body.text.message || body.text.text || '')
    } else {
      incomingText = String(body.text)
    }
  } else if (body.body) {
    incomingText = String(body.body)
  } else if (body.message) {
    if (typeof body.message === 'object' && body.message !== null) {
      incomingText = String(body.message.conversation || body.message.text || '')
    } else {
      incomingText = String(body.message)
    }
  }

  // Se veio mídia com caption e incomingText estiver vazio, usar caption como incomingText
  if (!incomingText && mediaCaption) {
    incomingText = mediaCaption
  }

  // ==========================================
  // S3 (CRÍTICA — DESVIO NO WHATSAPP PARA NF-E: XML E DANFE EM PDF)
  // ==========================================
  // Fornecedor mandando XML ou DANFE em PDF no chat:
  // Detectar se a mensagem é um arquivo XML OU um documento PDF candidato a DANFE.
  // Se for NF-e (XML ou PDF DANFE), desviar ANTES de criar lead, antes de chat_summaries,
  // antes de message_processing e antes da IA!
  // IA não responde o arquivo, conversa não é criada, badge não sobe.
  // Desvio é POR MENSAGEM: se mandar texto junto ou depois, segue normal.
  const isXmlFile = Boolean(
    (attachmentName && /\.xml$/i.test(attachmentName.trim())) ||
    (attachmentUrl && /\.xml(\?|$)/i.test(attachmentUrl.trim())) ||
    (attachmentType === 'document' &&
      (attachmentName.toLowerCase().includes('.xml') ||
        (attachmentUrl && attachmentUrl.toLowerCase().includes('.xml')))) ||
    (incomingText &&
      (incomingText.includes('<nfeProc') ||
        incomingText.includes('<NFe') ||
        incomingText.includes('<infNFe'))),
  )

  const isPdfFile = Boolean(
    (attachmentMimeType && attachmentMimeType.toLowerCase().includes('application/pdf')) ||
    (attachmentName && /\.pdf$/i.test(attachmentName.trim())) ||
    (attachmentUrl && /\.pdf(\?|$)/i.test(attachmentUrl.trim())) ||
    (attachmentType === 'document' &&
      (attachmentName.toLowerCase().includes('.pdf') ||
        (attachmentUrl && attachmentUrl.toLowerCase().includes('.pdf')) ||
        (attachmentMimeType && attachmentMimeType.toLowerCase().includes('pdf')))),
  )

  if (isXmlFile && !isFromMe) {
    console.log(
      '[NFE-WHATSAPP-DETECTED]',
      JSON.stringify({
        timestamp: new Date().toISOString(),
        messageId: messageId,
        senderPhone: maskedSenderPhone,
        attachmentName: attachmentName,
        hasUrl: Boolean(attachmentUrl),
        action: 'Desviado para pipeline NF-e (S3). Sem conversa de atendimento, sem badge, sem IA.',
      }),
    )

    try {
      let xmlContent = ''
      if (attachmentUrl) {
        try {
          const dlRes = $http.send({
            url: attachmentUrl,
            method: 'GET',
            timeout: 30,
          })
          if (dlRes.statusCode >= 200 && dlRes.statusCode < 300) {
            xmlContent = dlRes.body || ''
          }
        } catch (dlErr) {
          console.log('[NFE-WHATSAPP-DL-ERR]', String(dlErr))
        }
      } else if (
        incomingText &&
        (incomingText.includes('<nfeProc') ||
          incomingText.includes('<NFe') ||
          incomingText.includes('<infNFe'))
      ) {
        xmlContent = incomingText
      }

      if (xmlContent) {
        try {
          const appUrl =
            $os.getenv('PUBLIC_APP_URL') || $os.getenv('APP_URL') || 'http://127.0.0.1:8090'
          const resp = $http.send({
            url: appUrl + '/backend/v1/nfe/upload',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              xml: xmlContent,
              source_channel: 'whatsapp',
              sender_phone: normalizedPhone,
              message_id: messageId,
            }),
            timeout: 30,
          })
          console.log(
            '[NFE-WHATSAPP-PROCESSED]',
            JSON.stringify({ status: resp.statusCode, body: resp.body }),
          )
        } catch (callErr) {
          console.log('[NFE-WHATSAPP-CALL-ERR]', String(callErr))
        }
      }
    } catch (nfeHookErr) {
      console.log('[NFE-WHATSAPP-PROCESS-ERR]', String(nfeHookErr))
    }

    // Retornar 200 de imediato, NÃO chamando save de webhook_received, nem auto-criação de cliente, nem IA
    return e.json(200, { status: 'nfe_bypassed_from_chat' })
  }

  // DESVIO DE PDF NO WHATSAPP (S3 - DANFE EM PDF NÃO VIRA CONVERSA/LEAD)
  if (isPdfFile && !isFromMe && attachmentUrl) {
    const brasiliaIsoPdf = (() => {
      try {
        const d = new Date()
        const spTime = new Date(d.getTime() - 3 * 3600 * 1000)
        return spTime.toISOString().replace('Z', '-03:00')
      } catch (_) {
        return new Date().toISOString()
      }
    })()

    console.log(
      '[NFE-WHATSAPP-PDF-DETECTED]',
      JSON.stringify({
        timestampBrasilia: brasiliaIsoPdf,
        messageId: messageId,
        senderPhone: maskedSenderPhone,
        attachmentName: attachmentName,
        fileName: attachmentName,
        mimeType: attachmentMimeType,
        attachmentUrl: attachmentUrl,
        action:
          'Desviado para pipeline DANFE PDF (S3). Sem conversa de atendimento, sem badge, sem IA.',
      }),
    )

    const auditTrail = {
      origin: 'whatsapp',
      sender: normalizedPhone,
      sender_phone: normalizedPhone,
      fileName: attachmentName || 'documento.pdf',
      messageId: messageId,
      url: attachmentUrl,
    }

    // Processador de DANFE embutido diretamente no webhook (Goja VM pool-safe)
    // Extrai chave 44 do texto do PDF ($documents.toMarkdown), valida DV Módulo 11 SEFAZ,
    // deduplica contra nfe_processed e enfileira comando busca_por_chave no worker DF-e.
    // Se sem camada de texto ou sem chave, envia com segurança para nfe_price_queue com status='pendente' e item_type='excecao'.
    function getBrasiliaIsoDanfeWhatsapp() {
      try {
        return new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace('Z', '-03:00')
      } catch (_) {
        return new Date().toISOString()
      }
    }

    function validateNfeKeyDVWhatsapp(key44) {
      if (!key44 || typeof key44 !== 'string') return false
      const clean = key44.replace(/\D/g, '')
      if (clean.length !== 44) return false

      const base = clean.slice(0, 43)
      const expectedDv = parseInt(clean.slice(43), 10)

      let sum = 0
      let weight = 2
      for (let i = base.length - 1; i >= 0; i--) {
        sum += parseInt(base[i], 10) * weight
        weight++
        if (weight > 9) weight = 2
      }

      const remainder = sum % 11
      const calculatedDv = remainder === 0 || remainder === 1 ? 0 : 11 - remainder
      return calculatedDv === expectedDv
    }

    function extractNfeKeysFromTextWhatsapp(text) {
      if (!text || typeof text !== 'string') return []

      const foundKeys = {}

      const spacedRegex = /\b(?:\d{4}[\s-]?){10}\d{4}\b/g
      const spacedMatches = text.match(spacedRegex) || []
      for (let i = 0; i < spacedMatches.length; i++) {
        const raw = spacedMatches[i].replace(/\D/g, '')
        if (raw.length === 44) {
          foundKeys[raw] = true
        }
      }

      const directRegex = /\b\d{44}\b/g
      const directMatches = text.match(directRegex) || []
      for (let j = 0; j < directMatches.length; j++) {
        foundKeys[directMatches[j]] = true
      }

      const labelRegex = /CHAVE\s+(?:DE\s+)?ACESSO[^\d]{0,40}((?:\d[\s-]?){44})/gi
      let match
      while ((match = labelRegex.exec(text)) !== null) {
        if (match[1]) {
          const raw = match[1].replace(/\D/g, '')
          if (raw.length === 44) {
            foundKeys[raw] = true
          }
        }
      }

      return Object.keys(foundKeys)
    }

    function sendToDanfeReviewQueueWhatsapp(accessKey, reason, audit) {
      const bIso = getBrasiliaIsoDanfeWhatsapp()
      const cleanReason = (reason || 'DANFE em PDF pendente de revisão').trim()
      const cleanAccessKey = (accessKey || '').trim()
      const auditObj = audit || {}

      const rastro =
        'Origem: ' +
        (auditObj.origin || 'whatsapp') +
        ' | Remetente: ' +
        (auditObj.sender || auditObj.sender_phone || normalizedPhone || 'desconhecido') +
        ' | Arquivo: ' +
        (auditObj.fileName || attachmentName || 'documento.pdf') +
        ' | Horário: ' +
        bIso +
        (cleanAccessKey ? ' | Chave: ' + cleanAccessKey : '')

      try {
        const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')
        const qRec = new Record(queueCol)
        qRec.set('access_key', cleanAccessKey)
        qRec.set('supplier_code', '')
        qRec.set('description', cleanReason)
        qRec.set('status', 'pendente')
        qRec.set('item_type', 'excecao')
        qRec.set('resolution_notes', rastro)
        $app.save(qRec)

        console.log(
          '[DANFE-PDF-QUEUE-SENT]',
          JSON.stringify({
            queueId: qRec.id,
            reason: cleanReason,
            accessKey: cleanAccessKey || null,
            status: 'pendente',
            item_type: 'excecao',
            auditTrail: auditObj,
          }),
        )
        return { queued: true, queueId: qRec.id, recordId: qRec.id }
      } catch (err) {
        console.log('[DANFE-PDF-QUEUE-ERR]', String(err))
        return { queued: false, error: String(err) }
      }
    }

    function enqueueDfeKeyDownloadWhatsapp(accessKey, audit) {
      const bIso = getBrasiliaIsoDanfeWhatsapp()
      try {
        const cmdCol = $app.findCollectionByNameOrId('dfe_command_queue')
        const cmdRec = new Record(cmdCol)
        cmdRec.set('command', 'busca_por_chave')
        cmdRec.set('params', {
          access_key: accessKey,
          audit_trail: audit,
          requested_at: bIso,
        })
        cmdRec.set('status', 'pendente')
        cmdRec.set('created_by', '')
        $app.save(cmdRec)

        console.log(
          '[DANFE-PDF-COMMAND-ENQUEUED]',
          JSON.stringify({
            commandId: cmdRec.id,
            accessKey: accessKey,
            auditTrail: audit,
          }),
        )
        return { success: true, commandId: cmdRec.id }
      } catch (err) {
        console.log('[DANFE-PDF-COMMAND-ERR]', String(err))
        return { success: false, error: String(err) }
      }
    }

    function processDanfePdfInlineWhatsapp(url, audit) {
      const bIso = getBrasiliaIsoDanfeWhatsapp()
      let markdownText = ''

      try {
        const fileName = (audit && audit.fileName) || 'danfe.pdf'
        let docFile = null

        // 1. Tenta baixar direto via $filesystem.fileFromURL (retorna objeto filesystem.File com reader nativo)
        try {
          docFile = $filesystem.fileFromURL(url, 40)
        } catch (urlFileErr) {
          console.log('[DANFE-PDF-FS-URL-ERR]', String(urlFileErr))
          docFile = null
        }

        // 2. Se fileFromURL falhar, baixa via $http e monta filesystem.File via fileFromBytes
        if (!docFile) {
          const res = $http.send({
            url: url,
            method: 'GET',
            timeout: 40,
          })
          if (res.statusCode < 200 || res.statusCode >= 300) {
            throw new Error('Falha HTTP ao baixar PDF: ' + res.statusCode)
          }
          const bytes = res.body
          docFile = $filesystem.fileFromBytes(bytes, fileName)
        }

        if (!docFile) {
          throw new Error('Não foi possível obter objeto filesystem.File para o PDF')
        }

        // Chamada conforme contrato da API Skip Cloud: $documents.toMarkdown({ file: docFile })
        const convResult = $documents.toMarkdown({ file: docFile })
        markdownText = (convResult && convResult.markdown) || ''
      } catch (docErr) {
        console.log('[DANFE-PDF-DOC-CONVERT-ERR]', String(docErr), JSON.stringify(audit))
        const reason = 'PDF sem camada de texto — pedir XML ao fornecedor'
        const qRes = sendToDanfeReviewQueueWhatsapp('', reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          error: String(docErr),
          auditTrail: audit,
        }
      }

      const cleanText = (markdownText || '').trim()
      if (!cleanText || cleanText.length < 30) {
        const reason = 'PDF sem camada de texto — pedir XML ao fornecedor'
        console.log(
          '[DANFE-PDF-NO-TEXT]',
          JSON.stringify({ length: cleanText.length, audit: audit }),
        )
        const qRes = sendToDanfeReviewQueueWhatsapp('', reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          textLength: cleanText.length,
          auditTrail: audit,
        }
      }

      const candidateKeys = extractNfeKeysFromTextWhatsapp(cleanText)
      if (candidateKeys.length === 0) {
        const reason =
          'PDF possui texto, mas nenhuma chave de 44 dígitos da NF-e foi localizada — verificar documento'
        console.log(
          '[DANFE-PDF-NO-KEY-FOUND]',
          JSON.stringify({ textSample: cleanText.slice(0, 200), audit: audit }),
        )
        const qRes = sendToDanfeReviewQueueWhatsapp('', reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          auditTrail: audit,
        }
      }

      let validKey = null
      for (let k = 0; k < candidateKeys.length; k++) {
        if (validateNfeKeyDVWhatsapp(candidateKeys[k])) {
          validKey = candidateKeys[k]
          break
        }
      }

      if (!validKey) {
        const candidateSample = candidateKeys[0]
        const reason =
          'Chave extraída do PDF com formato/dígito verificador inválido pela SEFAZ: ' +
          candidateSample
        console.log(
          '[DANFE-PDF-INVALID-KEY]',
          JSON.stringify({ candidates: candidateKeys, audit: audit }),
        )
        const qRes = sendToDanfeReviewQueueWhatsapp(candidateSample, reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          candidates: candidateKeys,
          auditTrail: audit,
        }
      }

      console.log(
        '[DANFE-PDF-KEY-EXTRACTED]',
        JSON.stringify({ accessKey: validKey, audit: audit, horarioBrasilia: bIso }),
      )

      // Deduplicação 1: nfe_processed
      let existingProcessed = null
      try {
        existingProcessed = $app.findFirstRecordByFilter(
          'nfe_processed',
          "access_key = '" + validKey + "'",
        )
      } catch (_) {
        existingProcessed = null
      }

      if (existingProcessed) {
        const reason =
          'NF-e já processada anteriormente (ID: ' +
          existingProcessed.id +
          ', Chave: ' +
          validKey +
          ') — dedupe ativado'
        console.log(
          '[DANFE-PDF-DEDUPE-BLOCKED]',
          JSON.stringify({
            accessKey: validKey,
            existingId: existingProcessed.id,
            auditTrail: audit,
            horarioBrasilia: bIso,
          }),
        )
        return {
          status: 'barrado_dedupe',
          accessKey: validKey,
          existingId: existingProcessed.id,
          reason: reason,
          auditTrail: audit,
        }
      }

      // Deduplicação 2: dfe_command_queue
      let pendingCmd = null
      try {
        pendingCmd = $app.findFirstRecordByFilter(
          'dfe_command_queue',
          "command = 'busca_por_chave' && status = 'pendente' && params ~ '" + validKey + "'",
        )
      } catch (_) {
        pendingCmd = null
      }

      if (pendingCmd) {
        const reason =
          'Comando de busca por chave já está pendente na fila do worker DF-e (ID: ' +
          pendingCmd.id +
          ')'
        console.log(
          '[DANFE-PDF-DEDUPE-COMMAND-EXISTS]',
          JSON.stringify({ accessKey: validKey, cmdId: pendingCmd.id }),
        )
        return {
          status: 'barrado_dedupe',
          accessKey: validKey,
          commandId: pendingCmd.id,
          reason: reason,
          auditTrail: audit,
        }
      }

      const cmdResult = enqueueDfeKeyDownloadWhatsapp(validKey, audit)
      return {
        status: 'enfileirado_dfe',
        accessKey: validKey,
        commandId: cmdResult.commandId || null,
        auditTrail: audit,
        horarioBrasilia: bIso,
      }
    }

    try {
      let procResult = null

      // Executa processador direto embutido (100% resiliente a pool de VMs isoladas do Goja)
      try {
        procResult = processDanfePdfInlineWhatsapp(attachmentUrl, auditTrail)
      } catch (procEx) {
        console.log('[NFE-WHATSAPP-PDF-INLINE-EX]', String(procEx))
        procResult = null
      }

      // Fallback de blindagem: se procResult for nulo, encaminha para Fila de Revisão com schema estritamente preenchido
      if (!procResult) {
        console.log(
          '[NFE-WHATSAPP-PDF-FALLBACK-REVIEW] Processador indisponível ou falhou sem resultado. Enviando para Fila de Revisão.',
        )
        const fallbackReason =
          'Falha na extração de dados do PDF da DANFE (resultado nulo). Retido para revisão.'

        let reviewRecordId = null
        try {
          const qRes = sendToDanfeReviewQueueWhatsapp('', fallbackReason, auditTrail)
          reviewRecordId = qRes ? qRes.recordId : null

          procResult = {
            status: 'enviado_revisao',
            recordId: reviewRecordId,
            reason: fallbackReason,
            auditTrail: auditTrail,
          }
        } catch (queueErr) {
          console.log('[NFE-WHATSAPP-PDF-FALLBACK-REVIEW-ERR]', String(queueErr))
        }
      }

      console.log(
        '[NFE-WHATSAPP-PDF-PROCESSED]',
        JSON.stringify({
          messageId: messageId,
          result: procResult,
        }),
      )
    } catch (pdfHookErr) {
      console.log('[NFE-WHATSAPP-PDF-ERR]', String(pdfHookErr))
      // Blindagem em caso de exceção fatal no bloco do PDF
      try {
        const errReason =
          'Exceção fatal no processamento do PDF: ' + (pdfHookErr.message || String(pdfHookErr))
        const qRes = sendToDanfeReviewQueueWhatsapp('', errReason, auditTrail)
        console.log(
          '[NFE-WHATSAPP-PDF-PROCESSED]',
          JSON.stringify({
            messageId: messageId,
            result: {
              status: 'enviado_revisao',
              recordId: qRes ? qRes.recordId : null,
              reason: errReason,
              auditTrail: auditTrail,
            },
          }),
        )
      } catch (fatalQueueErr) {
        console.log('[NFE-WHATSAPP-PDF-FATAL-QUEUE-ERR]', String(fatalQueueErr))
      }
    }

    // Retornar 200 de imediato, garantindo que o PDF não vira conversa nem lead
    return e.json(200, { status: 'nfe_pdf_bypassed_from_chat' })
  }

  // Log sanitizado de recepção do webhook (sem expor credenciais nem telefones completos)
  console.log(
    '[WEBHOOK-RECEIVED]',
    JSON.stringify({
      timestamp: new Date().toISOString(),
      method: 'POST',
      path: '/backend/v1/whatsapp/webhook',
      eventType: eventType,
      instanceId: maskedInstanceId,
      senderPhone: maskedSenderPhone,
      isAudio: isAudio,
      hasAudioUrl: Boolean(rawAudioUrl),
    }),
  )

  // 4. Seleção e validação estrita da configuração ativa (necessária para OpenAI key se for áudio)
  let validConfigRec = null
  let configError = ''

  try {
    const validConfigs = $app.findRecordsByFilter(
      'settings',
      "zapi_instance_id != '' && zapi_token != '' && zapi_client_token != ''",
      '-created',
      10,
      0,
    )

    if (!validConfigs || validConfigs.length === 0) {
      configError = 'Nenhuma configuração válida encontrada (credenciais Z-API incompletas)'
    } else if (validConfigs.length > 1) {
      configError =
        'Múltiplas configurações válidas encontradas (' +
        validConfigs.length +
        '). É exigida configuração única'
    } else {
      validConfigRec = validConfigs[0]
    }
  } catch (err) {
    configError = 'Erro ao consultar configurações: ' + (err.message || String(err))
  }

  // ==========================================
  // TRANSCRIÇÃO DE ÁUDIO VIA WHISPER (INBOUND E OUTBOUND fromMe=true)
  // ==========================================
  // Função auxiliar para horário de Brasília (UTC-3) conforme regra permanente do projeto
  const getBrasiliaTimestampWebhook = () => {
    try {
      const d = new Date()
      const spTime = new Date(d.getTime() - 3 * 3600 * 1000)
      return spTime.toISOString().replace('Z', '-03:00')
    } catch (_) {
      return new Date().toISOString()
    }
  }

  let transcriptionFailed = false
  let transcriptionError = ''

  if (isAudio) {
    const openaiKey = validConfigRec ? String(validConfigRec.get('openai_api_key') || '') : ''

    if (!rawAudioUrl) {
      transcriptionFailed = true
      transcriptionError = 'URL do áudio não encontrada no payload do webhook'
      console.log(
        '[AUDIO-TRANSCRIPTION-ERROR]',
        JSON.stringify({
          timestampBrasilia: getBrasiliaTimestampWebhook(),
          messageId: messageId,
          fromMe: isFromMe,
          error: transcriptionError,
          senderPhone: maskedSenderPhone,
        }),
      )
    } else if (!openaiKey) {
      transcriptionFailed = true
      transcriptionError = 'API key da OpenAI não configurada em settings'
      console.log(
        '[AUDIO-TRANSCRIPTION-ERROR]',
        JSON.stringify({
          timestampBrasilia: getBrasiliaTimestampWebhook(),
          messageId: messageId,
          fromMe: isFromMe,
          error: transcriptionError,
          senderPhone: maskedSenderPhone,
        }),
      )
    } else {
      try {
        console.log(
          '[AUDIO-DOWNLOAD-START]',
          JSON.stringify({
            timestampBrasilia: getBrasiliaTimestampWebhook(),
            messageId: messageId,
            fromMe: isFromMe,
            senderPhone: maskedSenderPhone,
          }),
        )

        // Baixar arquivo de áudio com timeout de 30s
        let audioFile = null
        try {
          audioFile = $filesystem.fileFromURL(rawAudioUrl, 30)
        } catch (downloadErr) {
          transcriptionFailed = true
          transcriptionError =
            'Falha ao baixar áudio da URL: ' + (downloadErr.message || String(downloadErr))
        }

        if (audioFile) {
          const MAX_WHISPER_SIZE = 25 * 1024 * 1024 // 25 MB limite Whisper
          const fileSize = audioFile.size || 0

          if (fileSize > MAX_WHISPER_SIZE) {
            transcriptionFailed = true
            transcriptionError =
              'Arquivo de áudio excede o limite de 25 MB do Whisper (' + fileSize + ' bytes)'
            console.log(
              '[AUDIO-TRANSCRIPTION-REJECTED-SIZE]',
              JSON.stringify({
                timestampBrasilia: getBrasiliaTimestampWebhook(),
                messageId: messageId,
                fromMe: isFromMe,
                size: fileSize,
                limit: MAX_WHISPER_SIZE,
                senderPhone: maskedSenderPhone,
              }),
            )
          } else {
            // Garantir nome com extensão apropriada reconhecida pelo Whisper (.ogg, .mp3, etc.)
            let fileName = audioFile.name || 'audio.ogg'
            if (!fileName.includes('.')) {
              fileName = fileName + '.ogg'
            }

            // Preparar multipart form data
            const formData = new FormData()
            formData.append('model', 'whisper-1')
            formData.append('language', 'pt') // Otimizar para português
            formData.append('file', audioFile)

            console.log(
              '[AUDIO-WHISPER-CALL]',
              JSON.stringify({
                timestampBrasilia: getBrasiliaTimestampWebhook(),
                messageId: messageId,
                fromMe: isFromMe,
                fileName: fileName,
                fileSize: fileSize,
                senderPhone: maskedSenderPhone,
              }),
            )

            const whisperRes = $http.send({
              url: 'https://api.openai.com/v1/audio/transcriptions',
              method: 'POST',
              headers: {
                Authorization: 'Bearer ' + openaiKey,
              },
              body: formData,
              timeout: 45,
            })

            if (whisperRes.statusCode >= 200 && whisperRes.statusCode < 300) {
              const parsed = whisperRes.json || {}
              const transcribedText = String(parsed.text || '').trim()

              if (transcribedText) {
                incomingText = transcribedText
                console.log(
                  '[AUDIO-TRANSCRIPTION-SUCCESS]',
                  JSON.stringify({
                    timestampBrasilia: getBrasiliaTimestampWebhook(),
                    messageId: messageId,
                    fromMe: isFromMe,
                    senderPhone: maskedSenderPhone,
                    textLength: transcribedText.length,
                  }),
                )
              } else {
                transcriptionFailed = true
                transcriptionError = 'Whisper retornou texto vazio'
              }
            } else {
              transcriptionFailed = true
              const errBody = whisperRes.json || whisperRes.body || {}
              transcriptionError =
                'Whisper HTTP ' +
                whisperRes.statusCode +
                ': ' +
                (errBody.error
                  ? errBody.error.message || JSON.stringify(errBody.error)
                  : String(whisperRes.body || ''))
            }
          }
        }
      } catch (whisperEx) {
        transcriptionFailed = true
        transcriptionError =
          'Exceção na transcrição do áudio: ' + (whisperEx.message || String(whisperEx))
      }

      if (transcriptionFailed) {
        console.log(
          '[AUDIO-TRANSCRIPTION-FAILED]',
          JSON.stringify({
            timestampBrasilia: getBrasiliaTimestampWebhook(),
            messageId: messageId,
            fromMe: isFromMe,
            senderPhone: maskedSenderPhone,
            error: transcriptionError,
          }),
        )
      }
    }
  }

  // ==========================================
  // DEDUPLICAÇÃO DE ECOS (fromMe = true)
  // ==========================================
  // Quando uma mensagem é enviada (pelo atendente via send-message / AgentSentMessage
  // ou pela IA via Z-API no ai_message_worker), a Z-API devolve um eco assíncrono
  // "ReceivedCallback" com fromMe=true e messageId diferente do original.
  // Para evitar duplicar a mensagem no chat e evitar que respostas da IA recebam badge de "Atendente RPA",
  // verificamos se este eco já existe:
  // (a) um webhook_received recente do mesmo telefone, fromMe=true, com o mesmo texto (últimos ~10 minutos); OU
  // (b) um message_processing recente do mesmo telefone cujo aiReplyText seja igual ao texto do eco.
  // Se existir qualquer um dos dois, NÃO gravamos o eco (return early sem persistir nada).
  // NOTA TÉCNICA GOJA: os campos phone/text/chat são do tipo JSON em webhook_received.
  // item.get() retorna JSONRaw na runtime Goja do PocketBase v0.36.
  // Usar item.getString('phone') e item.getString('text') com JSON.parse para extrair
  // confiavelmente o telefone e o texto, conforme padrão da migration 0037.
  if (isFromMe && normalizedPhone) {
    const trimmedIncoming = incomingText ? incomingText.trim() : ''
    const tenMinutesAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString()

    // (a) Verificar se já existe webhook_received recente com mesmo telefone, fromMe=true e mesmo texto
    let isDuplicateWebhook = false
    try {
      const recentFromMeList = $app.findRecordsByFilter(
        'webhook_received',
        'fromMe = true && created >= {:cutoff}',
        '-created',
        30,
        0,
        { cutoff: tenMinutesAgoIso },
      )

      for (let i = 0; i < recentFromMeList.length; i++) {
        const item = recentFromMeList[i]
        // Se for o mesmíssimo messageId (já persistido), é duplicação direta
        if (messageId && item.getString('messageId') === messageId) {
          isDuplicateWebhook = true
          break
        }

        // Extrair telefone com getString + JSON.parse resiliente
        let itemPhone = ''
        const rawPhoneStr = item.getString('phone') || item.getString('chat') || ''
        if (rawPhoneStr) {
          try {
            const parsedP = JSON.parse(rawPhoneStr)
            if (parsedP && typeof parsedP === 'object') {
              itemPhone = String(parsedP.phone || parsedP.number || parsedP.id || '')
            } else if (typeof parsedP === 'string') {
              itemPhone = parsedP
            }
          } catch (_) {
            itemPhone = rawPhoneStr
          }
        }
        if (!itemPhone) {
          const pVal = item.get('phone')
          if (typeof pVal === 'string') itemPhone = pVal
          else if (pVal && typeof pVal === 'object')
            itemPhone = String(pVal.phone || pVal.number || '')
        }
        const itemDigits = itemPhone.replace(/\D/g, '')
        const normItemDigits =
          itemDigits.length === 10 || itemDigits.length === 11 ? '55' + itemDigits : itemDigits

        if (normItemDigits === normalizedPhone) {
          // Extrair texto com getString + JSON.parse resiliente
          let itemText = ''
          const rawTextStr = item.getString('text') || ''
          if (rawTextStr) {
            try {
              const parsedT = JSON.parse(rawTextStr)
              if (parsedT && typeof parsedT === 'object') {
                itemText = String(parsedT.message || parsedT.text || parsedT.conversation || '')
              } else if (typeof parsedT === 'string') {
                itemText = parsedT
              }
            } catch (_) {
              itemText = rawTextStr
            }
          }
          if (!itemText) {
            const tVal = item.get('text')
            if (typeof tVal === 'string') itemText = tVal
            else if (tVal && typeof tVal === 'object') {
              itemText = String(tVal.message || tVal.text || tVal.conversation || '')
            }
          }

          if (trimmedIncoming && itemText.trim() === trimmedIncoming) {
            isDuplicateWebhook = true
            break
          }
        }
      }
    } catch (checkWhErr) {
      console.log('[WEBHOOK-DEDUP-CHECK-WH-ERR]', checkWhErr.message || String(checkWhErr))
    }

    if (isDuplicateWebhook) {
      console.log(
        '[WEBHOOK-ECHO-DEDUPLICATED-AGENT]',
        JSON.stringify({
          timestamp: new Date().toISOString(),
          phone: maskedSenderPhone,
          messageId: messageId,
          textSample: trimmedIncoming.slice(0, 40),
          reason: 'Duplicate of recent fromMe webhook_received (e.g. AgentSentMessage)',
        }),
      )
      return e.json(200, { status: 'ignored_duplicate_echo' })
    }

    // (b) Verificar se já existe message_processing recente cujo aiReplyText seja igual ao texto do eco
    let isDuplicateAiReply = false
    try {
      const recentAiList = $app.findRecordsByFilter(
        'message_processing',
        'replySent = true && created >= {:cutoff}',
        '-created',
        20,
        0,
        { cutoff: tenMinutesAgoIso },
      )

      for (let j = 0; j < recentAiList.length; j++) {
        const aiItem = recentAiList[j]
        const aiPhoneDigits = String(aiItem.getString('phone') || '').replace(/\D/g, '')
        const normAiPhone =
          aiPhoneDigits.length === 10 || aiPhoneDigits.length === 11
            ? '55' + aiPhoneDigits
            : aiPhoneDigits

        if (normAiPhone === normalizedPhone) {
          const aiReply = String(aiItem.getString('aiReplyText') || '').trim()
          if (trimmedIncoming && aiReply === trimmedIncoming) {
            isDuplicateAiReply = true
            break
          }
        }
      }
    } catch (checkAiErr) {
      console.log('[WEBHOOK-DEDUP-CHECK-AI-ERR]', checkAiErr.message || String(checkAiErr))
    }

    if (isDuplicateAiReply) {
      console.log(
        '[WEBHOOK-ECHO-DEDUPLICATED-AI]',
        JSON.stringify({
          timestamp: new Date().toISOString(),
          phone: maskedSenderPhone,
          messageId: messageId,
          textSample: trimmedIncoming.slice(0, 40),
          reason: 'Duplicate of recent AI reply in message_processing',
        }),
      )
      return e.json(200, { status: 'ignored_duplicate_ai_echo' })
    }
  }

  // 2. Persistir na collection webhook_received (para rastreabilidade/auditoria)
  try {
    if (normalizedPhone) {
      const colWebhook = $app.findCollectionByNameOrId('webhook_received')
      const rec = new Record(colWebhook)
      rec.set('type', eventType || 'ReceivedCallback')
      rec.set('phone', { phone: normalizedPhone })
      rec.set('fromMe', isFromMe)
      // CONTATO COMPARTILHADO (vCard): o WhatsApp manda como cartão e não vem
      // texto nenhum. Sem isto o registro fica vazio e a IA não vê que o contato
      // foi enviado (caso do guincho do Alex, 03/12).
      let textoFinal = String(incomingText || '')
      if (lookedLikeContact) {
        const quantos = contactCountOut > 1 ? contactCountOut + ' contatos' : '1 contato'
        const descricao =
          '[CONTATO ENVIADO] ' +
          quantos +
          (contactNameOut ? ': ' + contactNameOut : '') +
          (contactPhoneOut ? ' — telefone ' + contactPhoneOut : '')
        textoFinal = textoFinal ? descricao + ' | ' + textoFinal : descricao
      } else if (!textoFinal && isAudio) {
        // ÁUDIO: registrar que existe, para a IA não fingir que entendeu
        textoFinal = '[ÁUDIO RECEBIDO] mensagem de voz — conteúdo não transcrito'
      } else if (!textoFinal && attachmentType === 'image') {
        // FOTO SEM LEGENDA (caso Daniel Sales, 09/12 10:53): o cliente MANDOU as
        // fotos que a IA pediu e o registro ia com texto vazio. A IA não sabia
        // que a foto chegou e pedia a foto de novo.
        textoFinal = '[FOTO RECEBIDA] o cliente enviou uma imagem'
      } else if (!textoFinal && attachmentType === 'video') {
        textoFinal = '[VÍDEO RECEBIDO] o cliente enviou um vídeo'
      }
      // O texto FINAL já resolve contato/áudio; body.text vem vazio nesses casos.
      const _temTextoNoBody = String((body.text && (body.text.message || body.text)) || '').trim()
      rec.set('text', _temTextoNoBody ? body.text : { message: textoFinal })
      rec.set('chat', { phone: normalizedPhone })
      // Se for fromMe vindo do celular do atendente, marcar explicitamente role: 'agent'
      if (isFromMe) {
        rec.set('sender', body.sender || { role: 'agent', source: 'mobile_whatsapp' })
      } else {
        rec.set('sender', body.sender || null)
      }
      rec.set('status', String(body.status || (isFromMe ? 'SENT' : 'RECEIVED')))
      rec.set('messageId', messageId)
      rec.set('instanceId', rawInstanceId)
      rec.set('moment', Number(body.moment) || Math.floor(Date.now() / 1000))
      rec.set('is_audio', isAudio)
      if (rawAudioUrl) {
        rec.set('audio_url', rawAudioUrl)
      }
      if (attachmentUrl) {
        if (attachmentUrl.length > 5000) {
          rec.set('attachment_data', attachmentUrl)
          rec.set('attachment_url', '')
        } else {
          rec.set('attachment_url', attachmentUrl)
        }
        rec.set('attachment_type', attachmentType)
        rec.set('attachment_name', attachmentName)
      }
      $app.save(rec)
    } else {
      // PLANO B: Se não foi possível resolver o telefone real (ex: LID ainda não mapeado),
      // persistir mesmo assim com o LID ou identificador para não perder a mensagem,
      // emitindo log de WARNING explícito para acompanhamento do operador/desenvolvedor.
      const fallbackTarget = detectedLid || 'unknown_lid'
      console.warn(
        '[WEBHOOK-LID-UNRESOLVED-FALLBACK-WARNING]',
        JSON.stringify({
          timestamp: new Date().toISOString(),
          eventType: eventType,
          messageId: messageId,
          fromMe: isFromMe,
          hasLid: hasLid,
          lid: detectedLid || null,
          warning:
            'LID não foi resolvido para telefone no mapa. Mensagem persistida no plano B (apenas LID, sem criar conversa de cliente).',
        }),
      )

      const colWebhook = $app.findCollectionByNameOrId('webhook_received')
      const rec = new Record(colWebhook)
      rec.set('type', eventType || 'ReceivedCallback')
      rec.set('phone', { phone: fallbackTarget, isLid: true })
      rec.set('fromMe', isFromMe)
      rec.set('text', body.text || { message: incomingText })
      rec.set('chat', { phone: fallbackTarget, isLid: true })
      if (isFromMe) {
        rec.set('sender', body.sender || { role: 'agent', source: 'mobile_whatsapp' })
      } else {
        rec.set('sender', body.sender || null)
      }
      rec.set('status', String(body.status || (isFromMe ? 'SENT' : 'RECEIVED')))
      rec.set('messageId', messageId)
      rec.set('instanceId', rawInstanceId)
      rec.set('moment', Number(body.moment) || Math.floor(Date.now() / 1000))
      rec.set('is_audio', isAudio)
      if (rawAudioUrl) {
        rec.set('audio_url', rawAudioUrl)
      }
      if (attachmentUrl) {
        if (attachmentUrl.length > 5000) {
          rec.set('attachment_data', attachmentUrl)
          rec.set('attachment_url', '')
        } else {
          rec.set('attachment_url', attachmentUrl)
        }
        rec.set('attachment_type', attachmentType)
        rec.set('attachment_name', attachmentName)
      }
      $app.save(rec)
    }
  } catch (err) {
    console.log('[WEBHOOK-PERSIST-ERR]', err.message || String(err))
  }

  // ==========================================
  // AUTO-CRIAÇÃO / PROMOÇÃO DE CLIENTE NO CRM (WHATSAPP LEAD)
  // ==========================================
  // Se o número de telefone de uma mensagem recebida de cliente (!isFromMe) ainda não tem cliente
  // cadastrado no banco, cria automaticamente o registro de cliente usando:
  // - Nome: o próprio número como nome provisório (a IA no worker tentará detectar se o cliente se apresentar)
  // - Telefone: o número normalizado
  // - Nota: 'Lead originado pelo WhatsApp'
  // - pipeline_status: 'novo_lead'
  // Se o cliente já existir:
  // - Se deleted=true, é ignorado (nunca recria nem reativa o mesmo telefone excluído)
  // - Se não tiver pipeline_status (vazio/limpo), ao receber mensagem define "novo_lead" (promove a lead real por interação)
  if (
    !isFromMe &&
    normalizedPhone &&
    normalizedPhone.length >= 10 &&
    normalizedPhone.length <= 13
  ) {
    try {
      const cleanDigits = normalizedPhone.replace(/\D/g, '')
      let withoutDdi = cleanDigits
      if (withoutDdi.startsWith('55') && withoutDdi.length >= 12) {
        withoutDdi = withoutDdi.slice(2)
      }

      let existingCustomer = null
      try {
        const matchingCustomers = $app.findRecordsByFilter(
          'customers',
          'phones_all ~ {:p1} || phones_all ~ {:p2} || phone ~ {:p1} || phone ~ {:p2}',
          '-created',
          1,
          0,
          { p1: cleanDigits, p2: withoutDdi },
        )
        if (matchingCustomers && matchingCustomers.length > 0) {
          existingCustomer = matchingCustomers[0]
        }
      } catch (_) {}

      const nowIsoString = new Date().toISOString()
      if (!existingCustomer) {
        const custCol = $app.findCollectionByNameOrId('customers')
        const newCust = new Record(custCol)
        newCust.set('name', normalizedPhone)
        newCust.set('phone', normalizedPhone)
        newCust.set('notes', 'Lead originado pelo WhatsApp')
        newCust.set('type', 'PF')
        newCust.set('pipeline_status', 'novo_lead')
        newCust.set('lead_source', 'whatsapp')
        newCust.set('first_message_at', nowIsoString)
        newCust.set('last_interaction_at', nowIsoString)
        $app.save(newCust)

        console.log(
          '[CUSTOMER-AUTO-CREATED-WEBHOOK]',
          JSON.stringify({
            timestamp: nowIsoString,
            customerId: newCust.id,
            phone: maskedSenderPhone,
            messageId: messageId,
          }),
        )
      } else {
        // Se o cliente foi excluído (deleted=true), não recriar nem alterar
        const isCustDeleted = Boolean(existingCustomer.get('deleted'))
        if (!isCustDeleted) {
          let custChanged = false
          const currentPipelineStatus = String(
            existingCustomer.getString('pipeline_status') || '',
          ).trim()
          // Se o cliente não tem pipeline_status (vazio), promove-o a lead real ("novo_lead") por interação
          if (!currentPipelineStatus) {
            existingCustomer.set('pipeline_status', 'novo_lead')
            custChanged = true
            console.log(
              '[CUSTOMER-PROMOTED-TO-NOVO-LEAD]',
              JSON.stringify({
                timestamp: nowIsoString,
                customerId: existingCustomer.id,
                phone: maskedSenderPhone,
                messageId: messageId,
              }),
            )
          }

          // Atualizar timestamp da primeira mensagem e última interação
          if (!existingCustomer.getString('first_message_at')) {
            existingCustomer.set('first_message_at', nowIsoString)
            custChanged = true
          }
          existingCustomer.set('last_interaction_at', nowIsoString)
          custChanged = true

          if (custChanged) {
            $app.save(existingCustomer)
          }
        }
      }
    } catch (autoCustErr) {
      console.log(
        '[CUSTOMER-AUTO-CREATE-ERROR]',
        JSON.stringify({
          timestamp: new Date().toISOString(),
          error: autoCustErr.message || String(autoCustErr),
          phone: maskedSenderPhone,
        }),
      )
    }
  }

  // ==========================================
  // COMANDOS DE CONTROLE HANDOFF NO FLUXO fromMe (/atendente, /ia)
  // ==========================================
  // Ponto exato de interceptação: APÓS a resolução de LID/destino (normalizedPhone do cliente resolvido)
  // e ANTES da validação de enfileiramento e do descarte ignored_from_me.
  const rawCmdText = (incomingText || '').trim()
  const lowerCmdText = rawCmdText.toLowerCase()

  // PEDIDO (02/12, por voz): "quando respondo a mensagem la na notificacao, nao
  // esta enviando pro cliente". Causa provada no banco: o aviso de escalada sai
  // do numero da empresa e cai no celular dele; quando ele responde ali, a Z-API
  // entrega como RECEBIDA no numero da empresa (fromMe=false), e o bloco do /r
  // so rodava dentro de `if (isFromMe)`. Agora ele tambem abre para mensagem
  // recebida no numero do dono. Todo o resto do fluxo continua igual.
  const ehRespostaDoDono = !isFromMe && normalizedPhone === OWNER_PHONE && rawCmdText.length > 0

  if (isFromMe || ehRespostaDoDono) {
    if (
      lowerCmdText === '/atendente' ||
      lowerCmdText.startsWith('/atendente ') ||
      lowerCmdText.startsWith('/atendente\n') ||
      lowerCmdText.startsWith('/atendente\t')
    ) {
      if (normalizedPhone) {
        try {
          let chatControlRec = null
          try {
            const foundControls = $app.findRecordsByFilter(
              'chat_control',
              'phone = {:phone}',
              '-created',
              1,
              0,
              { phone: normalizedPhone },
            )
            if (foundControls && foundControls.length > 0) {
              chatControlRec = foundControls[0]
            }
          } catch (_) {}

          if (chatControlRec) {
            chatControlRec.set('human_mode', true)
            chatControlRec.set('paused_by', 'comando_atendente')
            chatControlRec.set('paused_reason', 'comando_atendente')
            $app.save(chatControlRec)
          } else {
            const controlCol = $app.findCollectionByNameOrId('chat_control')
            const newCtrl = new Record(controlCol)
            newCtrl.set('phone', normalizedPhone)
            newCtrl.set('human_mode', true)
            newCtrl.set('paused_by', 'comando_atendente')
            newCtrl.set('paused_reason', 'comando_atendente')
            $app.save(newCtrl)
          }

          const handoffHelper = globalThis.__aiHandoffContext || globalThis.__aiHandoff || null
          let handoffPacket = null
          if (handoffHelper && typeof handoffHelper.buildHandoffPacket === 'function') {
            try {
              handoffPacket = handoffHelper.buildHandoffPacket($app, normalizedPhone, {
                motivo: 'comando_atendente',
                raw_command: rawCmdText,
              })
            } catch (hErr) {
              console.log('[AI-HANDOFF-PACKET-BUILD-ERR]', hErr.message || String(hErr))
            }
          }

          console.log(
            '[HUMAN-MODE-ON]',
            JSON.stringify({
              timestamp: new Date().toISOString(),
              phone: maskedSenderPhone,
              paused_by: 'comando_atendente',
              command: rawCmdText,
              handoff_packet: handoffPacket,
            }),
          )

          // NOTIFICAÇÃO ADICIONAL DE ESCALADA VIA WHATSAPP (11947518805)
          // Dispara quando o cliente digita o comando /atendente
          // Tolerante a erro: nunca bloqueia nem atrasa a escalada
          try {
            const fn =
              (typeof notifyEscalation === 'function' && notifyEscalation) ||
              (typeof globalThis !== 'undefined' &&
                globalThis.__aiEscalationNotifier &&
                typeof globalThis.__aiEscalationNotifier.notifyEscalation === 'function' &&
                globalThis.__aiEscalationNotifier.notifyEscalation) ||
              (typeof globalThis !== 'undefined' &&
                typeof globalThis.notifyEscalation === 'function' &&
                globalThis.notifyEscalation) ||
              null

            if (fn) {
              fn({
                $app: $app,
                phone: normalizedPhone,
                reason: 'comando_atendente',
                incomingText: rawCmdText,
                aiReply: '',
              })
            }
          } catch (notifErr) {
            console.log('[ESCALATION-NOTIF-HOOK-ERR]', notifErr.message || String(notifErr))
          }
        } catch (ctrlErr) {
          console.log('[CHAT-CONTROL-SAVE-ERR]', ctrlErr.message || String(ctrlErr))
        }
      }
      return e.json(200, { status: 'human_mode_activated' })
    }

    if (
      lowerCmdText === '/ia' ||
      lowerCmdText.startsWith('/ia ') ||
      lowerCmdText.startsWith('/ia\n') ||
      lowerCmdText.startsWith('/ia\t')
    ) {
      if (normalizedPhone) {
        try {
          let chatControlRec = null
          try {
            const foundControls = $app.findRecordsByFilter(
              'chat_control',
              'phone = {:phone}',
              '-created',
              1,
              0,
              { phone: normalizedPhone },
            )
            if (foundControls && foundControls.length > 0) {
              chatControlRec = foundControls[0]
            }
          } catch (_) {}

          if (chatControlRec) {
            chatControlRec.set('human_mode', false)
            $app.save(chatControlRec)
          } else {
            const controlCol = $app.findCollectionByNameOrId('chat_control')
            const newCtrl = new Record(controlCol)
            newCtrl.set('phone', normalizedPhone)
            newCtrl.set('human_mode', false)
            $app.save(newCtrl)
          }

          console.log(
            '[HUMAN-MODE-OFF]',
            JSON.stringify({
              timestamp: new Date().toISOString(),
              phone: maskedSenderPhone,
              command: rawCmdText,
            }),
          )
        } catch (ctrlErr) {
          console.log('[CHAT-CONTROL-SAVE-ERR]', ctrlErr.message || String(ctrlErr))
        }
      }
      return e.json(200, { status: 'human_mode_deactivated' })
    }

    // ==========================================
    // /r — RESPOSTA DO ATENDENTE PELO AVISO DE ESCALADA
    // ==========================================
    // O dono recebe o aviso "🔔 ESCALADA — Cliente X (...)" no WhatsApp dele.
    // Quando ele responde NA CONVERSA DO AVISO, esta mensagem chega aqui como fromMe=true
    // e normalizedPhone = telefone do próprio dono (não do cliente).
    // Regra: reformula com a IA (só o tom, nunca o conteúdo) e envia ao CLIENTE real.
    // A resposta do dono NUNCA vai crua: só a versão reformulada.
    if (normalizedPhone && normalizedPhone === OWNER_PHONE && rawCmdText.length > 0) {
      // Ignora avisos do próprio sistema e comandos
      const ehAvisoDoSistema =
        rawCmdText.indexOf('ESCALADA') !== -1 ||
        rawCmdText.indexOf('🔔') !== -1 ||
        lowerCmdText.indexOf('/a') === 0 ||
        lowerCmdText.indexOf('/ia') === 0 ||
        lowerCmdText.indexOf('/atendente') === 0 ||
        lowerCmdText.indexOf('/r') === 0

      // ==========================================================
      // TRAVA ANTI-ECO (24/11): só reformula o que é RESPOSTA AO CLIENTE.
      // ----------------------------------------------------------
      // O /r aceitava qualquer texto do dono e mandava para o cliente. Resultado
      // real: ele escreveu "Entendi, Roger é fornecedor. O que você gostaria de
      // informar a ele?" pensando em falar comigo, e isso foi enviado AO FORNECEDOR
      // ([AI-REWRITE-SENT] 13:44:16). Bloqueios:
      //   (a) pergunta de análise/dúvida -> é conversa com o assistente, não resposta;
      //   (b) texto dirigido a assistente/bot/IA/robô;
      //   (c) comandos e saúde do sistema (worker/fornecedor/sku preço etc.);
      //   (d) número que é FORNECEDOR puro: o /r nunca manda para fornecedor.
      let pareceConversaComAssistente = false
      const txtMin = rawCmdText.toLowerCase()
      // Cumprimento/agradecimento curto é resposta normal ao cliente ("Boa tarde, tudo bem?")
      const ehCumprimento =
        txtMin.length <= 40 &&
        (txtMin.indexOf('tudo bem') !== -1 ||
          txtMin.indexOf('bom dia') !== -1 ||
          txtMin.indexOf('boa tarde') !== -1 ||
          txtMin.indexOf('boa noite') !== -1 ||
          txtMin.indexOf('obrigad') !== -1 ||
          txtMin.indexOf('valeu') !== -1)
      if (txtMin.indexOf('?') !== -1 && !ehCumprimento) pareceConversaComAssistente = true
      const chamandoAssistente = [
        'assistente',
        'chatbot',
        ' robô',
        ' robo',
        'bot ',
        ' ia ',
        'você gostaria',
        'voce gostaria',
        'o que você',
        'o que voce',
        'você pode',
        'voce pode',
        'me diga',
        'me diz',
        'confirma',
        'verifica',
        'analisa',
        'como assim',
        'não entendi',
        'nao entendi',
      ]
      for (let ci = 0; ci < chamandoAssistente.length; ci++) {
        if ((' ' + txtMin + ' ').indexOf(chamandoAssistente[ci]) !== -1) {
          pareceConversaComAssistente = true
          break
        }
      }
      // Termos que NUNCA aparecem numa resposta ao cliente: são conversa interna.
      // "preço", "estoque" e "produto" NÃO entram aqui — ele fala isso com o cliente
      // ("o preço dessa peça é 160" precisa passar).
      const assuntoDoSistema = [
        'worker',
        ' sku',
        'sku ',
        'cadastro',
        'planilha',
        'relatório',
        'relatorio',
        'migração',
        'migracao',
        'é fornecedor',
        'e fornecedor',
        'atendimento automático',
        'atendimento automatico',
      ]
      let falandoDoSistema = false
      for (let si = 0; si < assuntoDoSistema.length; si++) {
        if (txtMin.indexOf(assuntoDoSistema[si]) !== -1) {
          falandoDoSistema = true
          break
        }
      }
      // número de destino é fornecedor puro? então nunca envia
      let destinoEhFornecedor = false
      try {
        const digitsCli = String(normalizedPhone || '').replace(/\D/g, '')
        let semDdiCli = digitsCli
        if (semDdiCli.startsWith('55') && semDdiCli.length >= 12) semDdiCli = semDdiCli.slice(2)
        const fornDoDestino = $app.findRecordsByFilter(
          'customers',
          'phone ~ {:p1} && customer_type = {:t} && deleted != true',
          '-created',
          1,
          0,
          { p1: digitsCli, t: 'Fornecedor' },
        )
        destinoEhFornecedor = Boolean(fornDoDestino && fornDoDestino.length > 0)
      } catch (_) {}

      // O /r NUNCA reformula/enviar mensagem QUE O SISTEMA MESMO GEROU (a "mensagem
      // automática do WhatsApp" caindo na conversa do dono). Sem esta trava, ela é
      // reformulada e mandada ao cliente/fornecedor como se fosse resposta dele.
      // Aconteceu 12:09 com o Henrique DPA.
      const ehMensagemAutomatica =
        txtMin.indexOf('não estamos disponíveis') !== -1 ||
        txtMin.indexOf('nao estamos disponiveis') !== -1 ||
        txtMin.indexOf('nosso horário de funcionamento') !== -1 ||
        txtMin.indexOf('nosso horario de funcionamento') !== -1 ||
        txtMin.indexOf('atendimento encerrado por inatividade') !== -1 ||
        txtMin.indexOf('mensagem automática') !== -1 ||
        txtMin.indexOf('mensagem automatica') !== -1
      if (!ehAvisoDoSistema && ehMensagemAutomatica) {
        console.log(
          '[R-BLOQUEADO-MENSAGEM-AUTOMATICA]',
          JSON.stringify({ textSample: rawCmdText.slice(0, 90) }),
        )
        return e.json(200, { status: 'r_blocked_auto_message' })
      }

      if (!ehAvisoDoSistema && (pareceConversaComAssistente || falandoDoSistema)) {
        console.log(
          '[R-BLOQUEADO-NAO-E-RESPOSTA-AO-CLIENTE]',
          JSON.stringify({
            timestamp: new Date().toISOString(),
            textSample: rawCmdText.slice(0, 90),
            pergunta: pareceConversaComAssistente,
            assuntoSistema: falandoDoSistema,
            reason: 'Texto parece conversa com o assistente; nao vai para cliente',
          }),
        )
        return e.json(200, { status: 'r_blocked_not_a_client_reply' })
      }

      if (!ehAvisoDoSistema) {
        // ==========================================================
        // TRAVA PRINCIPAL (24/11): SÓ ENVIA SE FOR RESPOSTA AO AVISO.
        // ----------------------------------------------------------
        // O vínculo só vale quando a mensagem do dono RESPONDE à mensagem do aviso
        // de escalada (a Z-API manda `referenceMessageId` nesse caso). Antes, um
        // vínculo "aguardando" antigo fazia QUALQUER texto do dono virar mensagem
        // ao cliente. Foi assim que "Roger é fornecedor" foi parar no fornecedor.
        const refId = String(body.referenceMessageId || '').trim()
        let destino = null
        try {
          if (refId) {
            // O texto do dono RESPONDE à mensagem do aviso? Compara o ID citado com o
            // `notice_message_id` que o ai_escalation_notify gravou ao enviar o aviso.
            // ORDENACAO: `escalation_outbox` foi criada por migracao e NAO tem a
            // coluna `updated` (so `created`). Ordenar por `-updated` estoura e o
            // catch abaixo engolia o erro em silencio: o /r nunca chegava a logar.
            const outs = $app.findRecordsByFilter(
              'escalation_outbox',
              'owner_phone = {:o} && status = {:s}',
              '-created',
              10,
              0,
              { o: OWNER_PHONE, s: 'aguardando' },
            )
            let achou = null
            for (let oi = 0; oi < outs.length; oi++) {
              let idAviso = ''
              try {
                idAviso = String(outs[oi].get('notice_message_id') || '').trim()
              } catch (_) {}
              if (
                idAviso &&
                (idAviso === refId ||
                  idAviso.indexOf(refId) !== -1 ||
                  refId.indexOf(idAviso) !== -1)
              ) {
                achou = outs[oi]
                break
              }
            }
            if (achou) {
              destino = achou
              console.log(
                '[R-REPLY-CONFIRMADO]',
                JSON.stringify({ referenceMessageId: refId, destino: achou.id }),
              )
            } else {
              console.log(
                '[R-BLOQUEADO-REFERENCIA-NAO-E-AVISO]',
                JSON.stringify({ referenceMessageId: refId, textSample: rawCmdText.slice(0, 70) }),
              )
              return e.json(200, { status: 'r_blocked_not_an_escalation_reply' })
            }
          } else {
            const outs = $app.findRecordsByFilter(
              'escalation_outbox',
              'owner_phone = {:o} && status = {:s}',
              '-created',
              1,
              0,
              { o: OWNER_PHONE, s: 'aguardando' },
            )
            const vinculo = outs && outs.length > 0 ? outs[0] : null

            // ============================================================
            // FIX 09/12 — VAZAMENTO PARA O LÚCIO.
            // ------------------------------------------------------------
            // O dono agendou "teste teste" para si mesmo. O disparo programado
            // entregou certo no número dele; o ECO dessa mensagem voltou ao
            // webhook e o /r usou o vínculo ABERTO do Lúcio (escalado 10 min
            // antes, motivo cobrança) para mandar "Teste, teste." AO CLIENTE.
            //
            // Duas causas somadas:
            //  (a) sem `referenceMessageId` o /r aceitava qualquer texto do dono
            //      desde que existisse vínculo "aguardando" — adivinhação;
            //  (b) o cálculo da idade do vínculo estava QUEBRADO:
            //      '2026-12-09 13:25:40.611Z'.replace(' ','T') + 'Z' gerava
            //      '...611ZZ', new Date() = NaN, idadeMin sempre 99999 — ou seja
            //      a janela de 30 min nunca valeu e TODO vínculo antigo passava.
            //
            // Agora, SEM referência ao aviso, não envia nada. A resposta citada
            // continua funcionando pelo caminho com `refId` acima, que confere o
            // `notice_message_id` e loga [R-REPLY-CONFIRMADO].
            // ============================================================
            const criadoEm = vinculo
              ? new Date(
                  String(vinculo.getString('created') || '')
                    .trim()
                    .replace(' ', 'T')
                    .replace(/Z+$/, '') + 'Z',
                ).getTime()
              : 0
            const idadeMin =
              criadoEm > 0 && !isNaN(criadoEm) ? (Date.now() - criadoEm) / 60000 : 99999

            console.log(
              '[R-BLOQUEADO-SEM-REFERENCIA]',
              JSON.stringify({
                textSample: rawCmdText.slice(0, 70),
                idadeMin: Math.round(idadeMin),
                tinhaVinculo: Boolean(vinculo),
                reason:
                  'Sem citacao do aviso de escalada nao ha como saber a quem o dono quis responder',
              }),
            )
            return e.json(200, { status: 'r_blocked_not_a_reply' })
          }
        } catch (refErr) {
          // NUNCA engolir: se a busca do vinculo falhar, o /r nao envia e ele
          // fica sem saber. Loga o motivo para diagnostico.
          console.log('[R-LOOKUP-ERR]', String(refErr).slice(0, 200))
        }

        if (!destino) {
          console.log(
            '[R-SEM-VINCULO]',
            JSON.stringify({ textSample: rawCmdText.slice(0, 70), refId: refId }),
          )
        }

        if (destino) {
          const clientePhone = String(destino.getString('client_phone') || '').trim()
          const clienteNome = String(destino.getString('cliente_nome') || '').trim()
          // Se o dono quiser responder ao próprio cliente de teste, o vínculo aponta para ele mesmo.
          if (clientePhone) {
            // Trava (24/11): o /r NUNCA envia para fornecedor. O fornecedor é parceiro,
            // não cliente; resposta reformulada ali só gera confusão e vazamento.
            let destinoForn = false
            try {
              const digitsDest = String(clientePhone || '').replace(/\\D/g, '')
              let semDdiDest = digitsDest
              if (semDdiDest.startsWith('55') && semDdiDest.length >= 12) {
                semDdiDest = semDdiDest.slice(2)
              }
              const fornDest = $app.findRecordsByFilter(
                'customers',
                '(phone ~ {:p1} || phone ~ {:p2} || whatsapp_phone ~ {:p1} || whatsapp_phone ~ {:p2}) && customer_type = {:t} && deleted != true',
                '-created',
                1,
                0,
                { p1: digitsDest, p2: semDdiDest, t: 'Fornecedor' },
              )
              destinoForn = Boolean(fornDest && fornDest.length > 0)
            } catch (_) {}
            if (destinoForn) {
              console.log(
                '[R-BLOQUEADO-DESTINO-FORNECEDOR]',
                JSON.stringify({
                  timestamp: new Date().toISOString(),
                  cliente: maskedSenderPhone,
                  textSample: rawCmdText.slice(0, 80),
                }),
              )
              return e.json(200, { status: 'r_blocked_supplier_destination' })
            }
            let reformulado = ''
            let usouIA = false
            try {
              const openaiKeyR = validConfigRec
                ? String(validConfigRec.get('openai_api_key') || '')
                : ''
              if (openaiKeyR) {
                const instrucaoR = [
                  'Você reescreve a mensagem de um atendente da RPA AUTO PARTS antes de ela ir para o cliente no WhatsApp.',
                  '',
                  'REGRA Nº 1 (a mais importante): se o texto NÃO é uma resposta a uma pergunta do cliente —',
                  'por exemplo pergunta interna, anotação, dúvida sobre o sistema, texto dirigido a um assistente,',
                  'ou uma mensagem automática de horário — NÃO reescreva: responda exatamente NAO_ENVIAR.',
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
                const resR = $http.send({
                  url: 'https://api.openai.com/v1/chat/completions',
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + openaiKeyR,
                  },
                  body: JSON.stringify({
                    model: 'gpt-6.1-terra',
                    messages: [
                      { role: 'system', content: instrucaoR },
                      { role: 'user', content: rawCmdText },
                    ],
                    max_completion_tokens: 300,
                    reasoning_effort: 'none',
                  }),
                  timeout: 30,
                })
                if (resR.statusCode >= 200 && resR.statusCode < 300) {
                  const outR =
                    resR.json &&
                    resR.json.choices &&
                    resR.json.choices[0] &&
                    resR.json.choices[0].message
                      ? String(resR.json.choices[0].message.content || '').trim()
                      : ''
                  if (outR) {
                    // A IA pode recusar: NAO_ENVIAR = não é resposta a cliente, não envia.
                    if (outR.toUpperCase().indexOf('NAO_ENVIAR') !== -1) {
                      console.log(
                        '[R-IA-RECUSOU-ENVIO]',
                        JSON.stringify({ original: rawCmdText.slice(0, 90) }),
                      )
                      return e.json(200, { status: 'r_ai_refused_not_a_reply' })
                    }
                    reformulado = outR
                    usouIA = true
                  }
                } else {
                  console.log(
                    '[AI-REWRITE-ERR]',
                    JSON.stringify({
                      status: resR.statusCode,
                      body: String(resR.body || '').slice(0, 200),
                    }),
                  )
                }
              }
            } catch (rewriteErr) {
              console.log('[AI-REWRITE-EXC]', String(rewriteErr).slice(0, 200))
            }

            if (reformulado) {
              // Envia ao cliente pelo Z-API
              let enviou = false
              let zapiStatus = 0
              try {
                const inst = String(validConfigRec.get('zapi_instance_id') || '')
                const tok = String(validConfigRec.get('zapi_token') || '')
                const clTok = String(validConfigRec.get('zapi_client_token') || '')
                if (inst && tok && clTok) {
                  const resSend = $http.send({
                    url:
                      'https://api.z-api.io/instances/' +
                      encodeURIComponent(inst) +
                      '/token/' +
                      encodeURIComponent(tok) +
                      '/send-text',
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Client-Token': clTok },
                    body: JSON.stringify({ phone: clientePhone, message: reformulado }),
                    timeout: 20,
                  })
                  zapiStatus = resSend.statusCode
                  enviou = zapiStatus >= 200 && zapiStatus < 300
                }
              } catch (sendErr) {
                console.log('[AI-REWRITE-SEND-ERR]', String(sendErr).slice(0, 200))
              }

              // Marca o vínculo como usado
              try {
                destino.set('status', enviou ? 'respondido' : 'falha_envio')
                $app.save(destino)
              } catch (_) {}

              console.log(
                '[AI-REWRITE-SENT]',
                JSON.stringify({
                  original: rawCmdText.slice(0, 200),
                  reformulado: reformulado.slice(0, 200),
                  cliente: clientePhone.slice(0, 4) + '****' + clientePhone.slice(-2),
                  clienteNome: clienteNome,
                  usouIA: usouIA,
                  enviado: enviou,
                  zapiStatus: zapiStatus,
                }),
              )
              return e.json(200, { status: enviou ? 'rewrite_sent' : 'rewrite_send_failed' })
            }

            // IA falhou: não envia o texto cru. Avisa o dono.
            try {
              const inst2 = String(validConfigRec.get('zapi_instance_id') || '')
              const tok2 = String(validConfigRec.get('zapi_token') || '')
              const clTok2 = String(validConfigRec.get('zapi_client_token') || '')
              if (inst2 && tok2 && clTok2) {
                $http.send({
                  url:
                    'https://api.z-api.io/instances/' +
                    encodeURIComponent(inst2) +
                    '/token/' +
                    encodeURIComponent(tok2) +
                    '/send-text',
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', 'Client-Token': clTok2 },
                  body: JSON.stringify({
                    phone: OWNER_PHONE,
                    message:
                      '⚠️ Não consegui reformular sua resposta agora, então NÃO enviei ao cliente. Tente de novo em instantes.',
                  }),
                  timeout: 20,
                })
              }
            } catch (_) {}
            return e.json(200, { status: 'rewrite_failed_not_sent' })
          }
        }
      }
    }

    // ==========================================
    // ATENDENTE RESPONDEU DO CELULAR -> IA SAI DA CONVERSA (regra do dono, 24/11)
    // ==========================================
    // Quando o Raphael (ou qualquer atendente) responde pelo celular, esta mensagem
    // chega como fromMe=true. Antes, a IA continuava e falava por cima ("Como posso
    // te ajudar?" depois de ele já ter respondido). Agora: liga human_mode e a IA
    // fica calada nessa conversa até o auto-close ou o comando /ia.
    // Não vale para as mensagens que o PRÓPRIO CRM envia (AgentSentMessage / agent_*),
    // senão a IA se desligaria sozinha a cada resposta dela.
    // Também vale para mensagem no PRÓPRIO número da empresa (OWNER_PHONE): ele só
    // consegue escrever ali pelo celular, então é o atendente falando.
    if (normalizedPhone) {
      const origemMsg = String(body.type || eventType || '')
      const mid = String(messageId || '')
      const enviadaPeloCrm =
        origemMsg === 'AgentSentMessage' ||
        mid.indexOf('agent_') === 0 ||
        mid.indexOf('autoclose_') === 0
      // fromApi distingue mensagem que saiu pela API de mensagem digitada no celular.
      // A Z-API manda fromApi=false quando foi digitada no aparelho.
      const digitadaNoTelefone = body.fromApi === false || body.fromApi === 'false'
      // BUG CORRIGIDO (caso Gildo, 25/11 10:49 BRT): a IA se pausava sozinha.
      // O texto que o PRÓPRIO worker da IA envia também volta como eco
      // fromMe=true / ReceivedCallback; sem esta checagem ele entrava na regra
      // "atendente respondeu" e ligava human_mode — com paused_by=atendente
      // logo depois de uma resposta da IA. Se o texto é igual a uma resposta
      // recente da IA para este telefone, não é o atendente: é a própria IA.
      let ehEcoDaPropriaIa = false
      if (!enviadaPeloCrm) {
        const textoEco = String(incomingText || '').trim()
        if (textoEco) {
          // (1) resposta registrada pelo worker da IA
          try {
            const corteEco = new Date(Date.now() - 15 * 60 * 1000).toISOString()
            const respostasIa = $app.findRecordsByFilter(
              'message_processing',
              'phone = {:phone} && replySent = true && created >= {:corte}',
              '-created',
              10,
              0,
              { phone: normalizedPhone, corte: corteEco },
            )
            for (let i = 0; i < (respostasIa || []).length; i++) {
              if (String(respostasIa[i].getString('aiReplyText') || '').trim() === textoEco) {
                ehEcoDaPropriaIa = true
                break
              }
            }
          } catch (ecoErr) {
            console.log('[IA-ECO-CHECK-ERR]', String(ecoErr).slice(0, 120))
          }

          // (2) saida recente IDENTICA pelo numero conectado. Só a IA/CRM escreve por
          // ele; se o texto acabou de sair igual, não é o atendente digitando no celular.
          if (!ehEcoDaPropriaIa) {
            try {
              const corteSaida = new Date(Date.now() - 2 * 60 * 1000).toISOString()
              const saidas = $app.findRecordsByFilter(
                'webhook_received',
                'fromMe = true && created >= {:corte}',
                '-created',
                25,
                0,
                { corte: corteSaida },
              )
              for (let i = 0; i < (saidas || []).length; i++) {
                const donoFone = String(saidas[i].getString('phone') || '')
                if (donoFone.indexOf(normalizedPhone) < 0) continue
                let textoOut = saidas[i].get('text')
                if (typeof textoOut === 'object' && textoOut !== null) {
                  textoOut = textoOut.message || textoOut.text || ''
                }
                if (String(textoOut || '').trim() === textoEco) {
                  ehEcoDaPropriaIa = true
                  break
                }
              }
            } catch (saidaErr) {
              console.log('[IA-ECO-SAIDA-ERR]', String(saidaErr).slice(0, 120))
            }
          }
        }
      }
      // BUG CORRIGIDO (26/11 18:33 BRT, caso DWS 5511991744145): a mensagem
      // AUTOMATICA de fora do horario do WhatsApp Business ("No momento nao estamos
      // disponiveis...") sai com fromMe=true e NAO vem do CRM. Ela entrava na regra
      // "o atendente respondeu" e PAUSAVA a IA naquela conversa — logo depois de o
      // Raphael ter respondido o cliente pelo celular ("ficaram prontas").
      // Provado no banco: chat_control atualizado as 21:33:03.528Z, 4 ms depois da
      // mensagem automatica das 21:33:03.524Z. Texto que NAO e do atendente nao pode
      // desligar a IA.
      const textoPausa = String(incomingText || '').toLowerCase()
      const padroesAutomaticos = [
        'no momento não estamos disponíveis',
        'no momento nao estamos disponiveis',
        'nosso horário de funcionamento é das',
        'nosso horario de funcionamento e das',
        'fora do horário de atendimento',
        'fora do horario de atendimento',
        'esta é uma mensagem automática',
        'esta e uma mensagem automatica',
      ]
      let ehMensagemAutomatica = false
      for (let i = 0; i < padroesAutomaticos.length; i++) {
        if (textoPausa.indexOf(padroesAutomaticos[i]) >= 0) {
          ehMensagemAutomatica = true
          break
        }
      }
      if (ehMensagemAutomatica) {
        console.log(
          '[IA-NAO-PAUSA-POR-MENSAGEM-AUTOMATICA]',
          JSON.stringify({ phone: maskedSenderPhone, messageId: messageId }),
        )
      }
      if (ehEcoDaPropriaIa) {
        console.log(
          '[IA-ECO-NAO-PAUSA-IA]',
          JSON.stringify({ phone: maskedSenderPhone, messageId: messageId }),
        )
      } else if (
        !ehMensagemAutomatica &&
        !enviadaPeloCrm &&
        (digitadaNoTelefone || origemMsg === 'ReceivedCallback')
      ) {
        try {
          let ctrlAt = null
          const achou = $app.findRecordsByFilter(
            'chat_control',
            'phone = {:phone}',
            '-created',
            1,
            0,
            { phone: normalizedPhone },
          )
          if (achou && achou.length > 0) ctrlAt = achou[0]
          // Já estava em modo humano (ex.: a IA transferiu e o Raphael assumiu)?
          // Então NÃO é uma pausa nova — não pode gerar aviso de escalada para ele mesmo.
          let jaEmModoHumano = false
          if (ctrlAt) {
            jaEmModoHumano = Boolean(ctrlAt.get('human_mode'))
            if (!jaEmModoHumano) {
              ctrlAt.set('human_mode', true)
              ctrlAt.set('paused_by', 'atendente')
              ctrlAt.set('paused_reason', 'atendente_respondeu')
              $app.save(ctrlAt)
            }
          } else {
            const colCtrl = $app.findCollectionByNameOrId('chat_control')
            const novoCtrl = new Record(colCtrl)
            novoCtrl.set('phone', normalizedPhone)
            novoCtrl.set('human_mode', true)
            novoCtrl.set('paused_by', 'atendente')
            novoCtrl.set('paused_reason', 'atendente_respondeu')
            $app.save(novoCtrl)
          }
          console.log(
            jaEmModoHumano
              ? '[IA-JA-EM-MODO-HUMANO-SEM-NOVA-PAUSA]'
              : '[IA-PAUSADA-ATENDENTE-RESPONDEU]',
            JSON.stringify({
              timestamp: new Date().toISOString(),
              phone: maskedSenderPhone,
              messageId: messageId,
              origem: origemMsg,
              jaEmModoHumano: jaEmModoHumano,
            }),
          )
        } catch (pauseErr) {
          console.log('[IA-PAUSADA-ERR]', String(pauseErr).slice(0, 200))
        }
      }
    }

    // Se a mensagem veio RECEBIDA no numero do dono (resposta ao aviso) e o /r
    // nao a tratou, ela para aqui: o dono nao pode ser atendido pela IA.
    if (ehRespostaDoDono) {
      console.log(
        '[OWNER-INBOUND-NAO-TRATADO]',
        JSON.stringify({ messageId: messageId, textSample: rawCmdText.slice(0, 60) }),
      )
      return e.json(200, { status: 'ignored_owner_inbound' })
    }

    return e.json(200, { status: 'ignored_from_me' })
  }

  // ==========================================
  // GATE DE MODO HUMANO ANTES DE QUALQUER ENFILEIRAMENTO/IA
  // ==========================================
  // Se a conversa estiver com human_mode = true na collection chat_control,
  // retornar ignored_human_mode com status 200, sem enfileirar e sem chamar OpenAI.
  if (normalizedPhone) {
    // ==========================================
    // BLOQUEIO DE FORNECEDORES (regra do dono, 24/11)
    // ==========================================
    // Se o número é fornecedor no cadastro, a IA NÃO entra na conversa:
    // não responde catálogo, não responde bom dia, não responde nada.
    // O dono negocia direto com o fornecedor; robô só atrapalha.
    // Também cobre quem está marcado como 'Ambos' (cliente + fornecedor).
    try {
      const digitsFor = String(normalizedPhone || '').replace(/\D/g, '')
      let semDdiFor = digitsFor
      if (semDdiFor.startsWith('55') && semDdiFor.length >= 12) semDdiFor = semDdiFor.slice(2)
      let listaForn = []
      // Só bloqueia FORNECEDOR puro. 'Ambos' (cliente que também é fornecedor) e
      // o próprio número do dono continuam atendidos: é cliente comprando.
      if (digitsFor && digitsFor !== OWNER_PHONE && semDdiFor !== '947518805') {
        try {
          listaForn = $app.findRecordsByFilter(
            'customers',
            // REGRA DO RAPHAEL (25/11): fornecedor EXCLUIDO continua bloqueado.
            // Por isso nao filtramos `deleted` — quem foi cadastrado como fornecedor
            // segue sendo fornecedor mesmo com o cadastro apagado (caso Walmar).
            '(phones_all ~ {:p1} || phones_all ~ {:p2} || phone ~ {:p1} || phone ~ {:p2} || whatsapp_phone ~ {:p1} || whatsapp_phone ~ {:p2} || phones_extra ~ {:p1} || phones_extra ~ {:p2}) && customer_type = {:tf}',
            '-created',
            1,
            0,
            { p1: digitsFor, p2: semDdiFor, tf: 'Fornecedor' },
          )
        } catch (_) {
          listaForn = []
        }
      }
      if (listaForn && listaForn.length > 0) {
        console.log(
          '[FORNECEDOR-IA-IGNORADO]',
          JSON.stringify({
            timestamp: new Date().toISOString(),
            phone: maskedSenderPhone,
            messageId: messageId,
            customer: String(listaForn[0].getString('name') || '').slice(0, 40),
            customer_type: String(listaForn[0].getString('customer_type') || ''),
            reason: 'Numero cadastrado como fornecedor: IA nao entra na conversa',
          }),
        )
        return e.json(200, { status: 'ignored_fornecedor' })
      }
    } catch (fornErr) {
      console.log('[FORNECEDOR-CHECK-ERR]', String(fornErr).slice(0, 200))
    }

    // ==========================================
    // FUNCIONARIO / NUMERO INTERNO -> IA NUNCA RESPONDE
    // ==========================================
    // Pedido do Raphael (26/11): "hoje os funcionarios que eu tenho aqui e o Flavio,
    // o Kennedy e o Caetano, pode desligar a IA para eles". A IA tratava funcionario
    // como cliente e cumprimentava ("Bom dia, Kennedy! Como posso ajudar?").
    // Vale para conversa interna tambem: 9% das mensagens eram o dono falando com eles.
    if (normalizedPhone) {
      try {
        const digitsInt = String(normalizedPhone).replace(/\D/g, '')
        let semDdiInt = digitsInt
        if (semDdiInt.startsWith('55') && semDdiInt.length >= 12) semDdiInt = semDdiInt.slice(2)
        const listaInterno = $app.findRecordsByFilter(
          'customers',
          '(phones_all ~ {:p1} || phones_all ~ {:p2} || phone ~ {:p1} || phone ~ {:p2}) && is_internal = true',
          '-created',
          1,
          0,
          { p1: digitsInt, p2: semDdiInt },
        )
        if (listaInterno && listaInterno.length > 0) {
          console.log(
            '[INTERNO-IA-IGNORADO]',
            JSON.stringify({
              phone: maskedSenderPhone,
              messageId: messageId,
              interno: String(listaInterno[0].getString('name') || '').slice(0, 40),
              role: String(listaInterno[0].getString('internal_role') || ''),
            }),
          )
          return e.json(200, { status: 'ignored_interno' })
        }
      } catch (intErr) {
        console.log('[INTERNO-CHECK-ERR]', String(intErr).slice(0, 160))
      }
    }

    try {
      const activeControls = $app.findRecordsByFilter(
        'chat_control',
        'phone = {:phone}',
        '-created',
        1,
        0,
        { phone: normalizedPhone },
      )
      if (activeControls && activeControls.length > 0) {
        const isHumanMode = Boolean(activeControls[0].get('human_mode'))
        if (isHumanMode) {
          console.log(
            '[IGNORED-HUMAN-MODE]',
            JSON.stringify({
              timestamp: new Date().toISOString(),
              phone: maskedSenderPhone,
              paused_by: activeControls[0].getString('paused_by') || 'unknown',
              messageId: messageId,
            }),
          )
          return e.json(200, { status: 'ignored_human_mode' })
        }
      }
    } catch (checkHumanErr) {
      console.log('[CHECK-HUMAN-MODE-ERR]', checkHumanErr.message || String(checkHumanErr))
    }
  }

  // Regra: Sem telefone real válido (não enfileirar @lid nem número fantasma para IA)
  if (!normalizedPhone || normalizedPhone.length < 10 || normalizedPhone.length > 13) {
    return e.json(200, { status: 'ignored_invalid_phone_or_lid' })
  }

  // Regra: Somente mensagens de texto (ou áudio com texto transcrito com sucesso)
  if (!incomingText || typeof incomingText !== 'string' || !incomingText.trim()) {
    if (isAudio && transcriptionFailed) {
      return e.json(200, {
        status: 'audio_transcription_failed',
        error: transcriptionError,
      })
    }
    return e.json(200, { status: 'ignored_non_text' })
  }

  // Regra: Ignorar mensagens sem messageId confiável
  if (!messageId || !messageId.trim()) {
    console.log(
      '[AI-PROCESSING-ERROR]',
      JSON.stringify({
        timestamp: new Date().toISOString(),
        error: 'Mensagem recebida sem messageId confiável',
        senderPhone: maskedSenderPhone,
      }),
    )
    return e.json(200, { status: 'ignored_missing_message_id' })
  }

  // Validação das configurações da Z-API
  if (configError || !validConfigRec) {
    console.log(
      '[SETTINGS-INVALID]',
      JSON.stringify({
        timestamp: new Date().toISOString(),
        error: configError,
      }),
    )
    return e.json(200, {
      status: 'settings_invalid',
      error: configError,
    })
  }

  const maskedInst = validConfigRec.getString('zapi_instance_id').slice(0, 4) + '****'
  console.log(
    '[SETTINGS-VALID]',
    JSON.stringify({
      timestamp: new Date().toISOString(),
      configId: validConfigRec.id,
      instanceId: maskedInst,
      aiEnabled: Boolean(validConfigRec.get('ai_enabled')),
    }),
  )

  const iaEnabled = Boolean(validConfigRec.get('ai_enabled'))
  const authorizedPhone = String(validConfigRec.get('authorized_test_phone') || '').replace(
    /\D/g,
    '',
  )
  const configuredAiModel = String(validConfigRec.get('ai_model') || 'gpt-4o-mini')

  // Verificação de IA Habilitada
  if (!iaEnabled) {
    if (authorizedPhone && normalizedPhone !== authorizedPhone) {
      console.log(
        '[UNAUTHORIZED-TEST-NUMBER]',
        JSON.stringify({
          timestamp: new Date().toISOString(),
          senderPhone: maskedSenderPhone,
          messageId: messageId,
        }),
      )
      return e.json(200, { status: 'ignored_unauthorized_number' })
    }

    console.log(
      '[AI-DISABLED]',
      JSON.stringify({
        timestamp: new Date().toISOString(),
        senderPhone: maskedSenderPhone,
        messageId: messageId,
      }),
    )
    return e.json(200, { status: 'ai_disabled' })
  }

  // 5. Idempotência e Enfileiramento seguro em message_processing
  try {
    const existing = $app.findRecordsByFilter(
      'message_processing',
      'messageId = {:mid}',
      '-created',
      1,
      0,
      { mid: messageId },
    )

    if (existing && existing.length > 0) {
      const existingStatus = existing[0].getString('status')
      const existingReplySent = Boolean(existing[0].get('replySent'))

      if (existingStatus === 'processing' || existingStatus === 'completed' || existingReplySent) {
        console.log(
          '[DUPLICATE-MESSAGE]',
          JSON.stringify({
            timestamp: new Date().toISOString(),
            messageId: messageId,
            status: existingStatus,
            replySent: existingReplySent,
            senderPhone: maskedSenderPhone,
          }),
        )
        return e.json(200, { status: 'already_processed_or_processing' })
      }

      // Se falhou anteriormente (failed), atualiza para received para permitir reprocessamento controlado
      const rec = existing[0]
      rec.set('status', 'received')
      rec.set('incomingText', incomingText.trim())
      rec.set('aiModel', configuredAiModel)
      rec.set('is_audio', isAudio)
      if (rawAudioUrl) {
        rec.set('audio_url', rawAudioUrl)
      }
      $app.save(rec)
    } else {
      // Criar novo registro de processamento no estado 'received'
      const colMsg = $app.findCollectionByNameOrId('message_processing')
      const rec = new Record(colMsg)
      rec.set('messageId', messageId)
      rec.set('phone', normalizedPhone)
      rec.set('status', 'received')
      rec.set('replySent', false)
      rec.set('incomingText', incomingText.trim())
      rec.set('aiModel', configuredAiModel)
      rec.set('retryCount', 0)
      rec.set('is_audio', isAudio)
      if (rawAudioUrl) {
        rec.set('audio_url', rawAudioUrl)
      }
      $app.save(rec)
    }
  } catch (dbErr) {
    console.log(
      '[AI-PROCESSING-ERROR]',
      JSON.stringify({
        timestamp: new Date().toISOString(),
        stage: 'idempotency_check',
        error: dbErr.message || String(dbErr),
        messageId: messageId,
      }),
    )
  }

  // Responde HTTP 200 rapidamente ao webhook da Z-API
  return e.json(200, {
    status: 'received',
    transcribed: isAudio,
  })
})
