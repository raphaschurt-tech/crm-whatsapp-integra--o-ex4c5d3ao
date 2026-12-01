// Endpoint autenticado para envio direto de mensagens via WhatsApp (Z-API) pelo atendente
// Rota: POST /backend/v1/whatsapp/send-message
// Body: {
//   phone: string,
//   message?: string,
//   document?: string,       // base64 ou URL (data:application/...;base64,... ou link)
//   fileName?: string,
//   isImage?: boolean,       // quando true, usa /send-image
//   image?: string,          // base64 ou URL de imagem (se passado separadamente ou via document)
//   caption?: string         // legenda
// }
routerAdd(
  'POST',
  '/backend/v1/whatsapp/send-message',
  (e) => {
    const reqInfo = e.requestInfo()
    const rawBody = reqInfo.body || {}

    const rawPhone = String(rawBody.phone || '')
    const message = String(rawBody.message || rawBody.caption || '').trim()
    const documentBase64 = String(rawBody.document || rawBody.image || '').trim()
    const documentFileName = String(rawBody.fileName || '').trim()
    const audioBase64 = String(rawBody.audioBase64 || rawBody.audio || '').trim()
    const audioMimeType = String(rawBody.audioMimeType || '').trim()
    const isAudio = Boolean(audioBase64)
    const isImage = Boolean(
      !isAudio &&
      (rawBody.isImage ||
        documentBase64.startsWith('data:image/') ||
        /\.(jpg|jpeg|png|webp|gif)$/i.test(documentFileName)),
    )

    if (!rawPhone) {
      return e.json(400, {
        ok: false,
        error: 'Telefone é obrigatório',
      })
    }

    if (!message && !documentBase64 && !audioBase64) {
      return e.json(400, {
        ok: false,
        error: 'Mensagem ou arquivo anexo é obrigatório',
      })
    }

    // Verificar se é LID ou inválido
    if (rawPhone.toLowerCase().includes('@lid') || rawPhone.toLowerCase().includes('@g.us')) {
      return e.json(400, {
        ok: false,
        error: 'Não é permitido enviar mensagem direta para @lid ou grupos',
      })
    }

    // Normalizar telefone (apenas números)
    let cleanPhone = rawPhone.replace(/\D/g, '')
    if (cleanPhone.length >= 14 || cleanPhone.length < 10) {
      return e.json(400, {
        ok: false,
        error: 'Número de telefone inválido (deve ser um número de telefone real com DDD)',
      })
    }

    if (cleanPhone.length === 10 || cleanPhone.length === 11) {
      cleanPhone = '55' + cleanPhone
    }

    let maskedPhone = '****'
    if (cleanPhone.length > 6) {
      maskedPhone = cleanPhone.slice(0, 4) + '****' + cleanPhone.slice(-2)
    }

    // 1. Obter configurações ativas da Z-API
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
      } else {
        validConfigRec = validConfigs[0]
      }
    } catch (err) {
      configError = 'Erro ao consultar configurações: ' + (err.message || String(err))
    }

    let zapiSuccess = false
    let zapiErrorDetail = ''
    let zapiHttpStatus = 0
    let zapiDocSuccess = false
    let zapiDocErrorDetail = ''

    if (validConfigRec && !configError) {
      const zapiInstance = String(validConfigRec.get('zapi_instance_id') || '')
      const zapiToken = String(validConfigRec.get('zapi_token') || '')
      const zapiClientToken = String(validConfigRec.get('zapi_client_token') || '')

      const zapiHeaders = {
        'Content-Type': 'application/json',
        'Client-Token': zapiClientToken,
      }

      // Se for envio de ÁUDIO (gravação de voz)
      if (isAudio) {
        try {
          const zapiAudioUrl =
            'https://api.z-api.io/instances/' +
            encodeURIComponent(zapiInstance) +
            '/token/' +
            encodeURIComponent(zapiToken) +
            '/send-audio'

          const audioPayload = {
            phone: cleanPhone,
            audio: audioBase64,
          }

          const audioRes = $http.send({
            url: zapiAudioUrl,
            method: 'POST',
            headers: zapiHeaders,
            body: JSON.stringify(audioPayload),
            timeout: 35,
          })

          zapiHttpStatus = audioRes.statusCode
          if (audioRes.statusCode >= 200 && audioRes.statusCode < 300) {
            zapiSuccess = true
            zapiDocSuccess = true
          } else {
            const respData = audioRes.json || audioRes.body || {}
            zapiErrorDetail =
              'Z-API audio status ' +
              audioRes.statusCode +
              ': ' +
              (respData.message || respData.error || String(audioRes.body || ''))
            zapiDocErrorDetail = zapiErrorDetail
          }
        } catch (audioErr) {
          zapiErrorDetail = audioErr.message || String(audioErr)
          zapiDocErrorDetail = zapiErrorDetail
        }
      } else if (documentBase64) {
        if (isImage) {
          // ENVIO DE IMAGEM via /send-image
          try {
            const zapiImgUrl =
              'https://api.z-api.io/instances/' +
              encodeURIComponent(zapiInstance) +
              '/token/' +
              encodeURIComponent(zapiToken) +
              '/send-image'

            const imgPayload = {
              phone: cleanPhone,
              image: documentBase64,
            }
            if (message) {
              imgPayload.caption = message
            }

            const imgRes = $http.send({
              url: zapiImgUrl,
              method: 'POST',
              headers: zapiHeaders,
              body: JSON.stringify(imgPayload),
              timeout: 30,
            })

            zapiHttpStatus = imgRes.statusCode
            if (imgRes.statusCode >= 200 && imgRes.statusCode < 300) {
              zapiSuccess = true
              zapiDocSuccess = true
            } else {
              const respData = imgRes.json || imgRes.body || {}
              zapiErrorDetail =
                'Z-API image status ' +
                imgRes.statusCode +
                ': ' +
                (respData.message || respData.error || String(imgRes.body || ''))
              zapiDocErrorDetail = zapiErrorDetail
            }
          } catch (imgErr) {
            zapiErrorDetail = imgErr.message || String(imgErr)
            zapiDocErrorDetail = zapiErrorDetail
          }
        } else {
          // ENVIO DE DOCUMENTO (PDF ou outro) via /send-document/{extension}
          let ext = 'pdf'
          if (documentFileName && documentFileName.includes('.')) {
            const parts = documentFileName.split('.')
            const lastPart = parts[parts.length - 1].toLowerCase().replace(/[^a-z0-9]/g, '')
            if (lastPart) {
              ext = lastPart
            }
          } else if (documentBase64.startsWith('data:')) {
            const mimeMatch = documentBase64.match(/^data:([^;]+);/)
            if (mimeMatch && mimeMatch[1]) {
              const mime = mimeMatch[1].toLowerCase()
              if (mime.includes('pdf')) ext = 'pdf'
              else if (mime.includes('word') || mime.includes('docx')) ext = 'docx'
              else if (mime.includes('excel') || mime.includes('sheet') || mime.includes('xlsx'))
                ext = 'xlsx'
              else if (mime.includes('csv')) ext = 'csv'
              else if (mime.includes('text') || mime.includes('plain')) ext = 'txt'
            }
          }

          try {
            const zapiDocUrl =
              'https://api.z-api.io/instances/' +
              encodeURIComponent(zapiInstance) +
              '/token/' +
              encodeURIComponent(zapiToken) +
              '/send-document/' +
              encodeURIComponent(ext)

            // A Z-API ACRESCENTA a extensão sozinha: a rota já é
            // /send-document/<ext>, e ela repete o que vier no fileName.
            // Mandando "Folha de Adiantamento 08.2026.pdf" o arquivo chegava
            // como "...08.2026.pdf.pdf" (provado no eco de 01/12). Aqui o nome
            // vai SEM extensão e a Z-API devolve com uma só.
            const nomeSemExtensao = documentFileName
              ? documentFileName.replace(/\.(pdf|docx?|xlsx?|csv|txt)$/i, '')
              : 'documento'
            const docPayload = {
              phone: cleanPhone,
              document: documentBase64,
              fileName: nomeSemExtensao,
            }
            if (message) {
              docPayload.caption = message
            }

            const docRes = $http.send({
              url: zapiDocUrl,
              method: 'POST',
              headers: zapiHeaders,
              body: JSON.stringify(docPayload),
              timeout: 35,
            })

            zapiHttpStatus = docRes.statusCode
            if (docRes.statusCode >= 200 && docRes.statusCode < 300) {
              zapiSuccess = true
              zapiDocSuccess = true
            } else {
              const docRespData = docRes.json || docRes.body || {}
              zapiDocErrorDetail =
                'Z-API doc status ' +
                docRes.statusCode +
                ': ' +
                (docRespData.message || docRespData.error || String(docRes.body || ''))
              zapiErrorDetail = zapiDocErrorDetail
            }
          } catch (docErr) {
            zapiDocErrorDetail = docErr.message || String(docErr)
            zapiErrorDetail = zapiDocErrorDetail
          }

          // Se for orçamento clássico (tinha mensagem longa E documento PDF e não aceitou caption ou precisamos garantir envio do texto se falhou):
          // Se o documento falhou mas havia texto, ou se o usuário mandou texto puro separado sem caption
          // No caso de send-document da Z-API, se foi enviado com caption, o WhatsApp entrega o documento com o texto.
        }
      } else {
        // ENVIO DE MENSAGEM PURA DE TEXTO via /send-text
        try {
          const zapiSendUrl =
            'https://api.z-api.io/instances/' +
            encodeURIComponent(zapiInstance) +
            '/token/' +
            encodeURIComponent(zapiToken) +
            '/send-text'

          const zapiRes = $http.send({
            url: zapiSendUrl,
            method: 'POST',
            headers: zapiHeaders,
            body: JSON.stringify({
              phone: cleanPhone,
              message: message,
            }),
            timeout: 15,
          })

          zapiHttpStatus = zapiRes.statusCode
          if (zapiRes.statusCode >= 200 && zapiRes.statusCode < 300) {
            zapiSuccess = true
          } else {
            const respData = zapiRes.json || zapiRes.body || {}
            zapiErrorDetail =
              'Z-API status ' +
              zapiRes.statusCode +
              ': ' +
              (respData.message || respData.error || String(zapiRes.body || ''))
          }
        } catch (httpErr) {
          zapiErrorDetail = httpErr.message || String(httpErr)
        }
      }
    } else {
      zapiErrorDetail = configError || 'Credenciais Z-API não configuradas'
    }

    // Função auxiliar para horário de Brasília (UTC-3) conforme regra permanente
    const getBrasiliaTimestampSend = () => {
      try {
        const d = new Date()
        const spTime = new Date(d.getTime() - 3 * 3600 * 1000)
        return spTime.toISOString().replace('Z', '-03:00')
      } catch (_) {
        return new Date().toISOString()
      }
    }

    // Gravar no webhook_received com fromMe=true para que apareça de imediato no histórico do chat
    const messageId = 'agent_' + Date.now() + '_' + $security.randomString(6)
    const nowIsoAgent = new Date().toISOString()
    let savedRecord = null
    try {
      const colWebhook = $app.findCollectionByNameOrId('webhook_received')
      const rec = new Record(colWebhook)
      rec.set('type', 'AgentSentMessage')
      rec.set('phone', { phone: cleanPhone })
      rec.set('fromMe', true)
      rec.set('text', {
        message: message || (isAudio ? '' : documentFileName ? 'Arquivo: ' + documentFileName : ''),
      })
      rec.set('chat', { phone: cleanPhone })
      rec.set('sender', { role: 'agent' })
      rec.set('status', zapiSuccess ? 'SENT' : 'RECORDED_LOCAL')
      rec.set('messageId', messageId)
      rec.set('instanceId', validConfigRec ? validConfigRec.getString('zapi_instance_id') : '')
      rec.set('moment', Math.floor(Date.now() / 1000))

      if (isAudio) {
        if (audioBase64.length > 5000) {
          rec.set('attachment_data', audioBase64)
          // Mantém attachment_url seguro sem estourar os 5000 chars
          rec.set('attachment_url', '')
          rec.set('audio_url', '')
        } else {
          rec.set('attachment_url', audioBase64)
          rec.set('audio_url', audioBase64)
        }
        rec.set('attachment_name', 'Mensagem de voz')
        rec.set('attachment_type', 'audio')
        rec.set('is_audio', true)
      } else if (documentBase64) {
        if (documentBase64.length > 5000) {
          rec.set('attachment_data', documentBase64)
          rec.set('attachment_url', '')
        } else {
          rec.set('attachment_url', documentBase64)
        }
        rec.set('attachment_name', documentFileName || (isImage ? 'imagem.png' : 'documento.pdf'))
        rec.set('attachment_type', isImage ? 'image' : 'document')
      }

      $app.save(rec)
      savedRecord = rec

      // Atualizar last_interaction_at do customer
      try {
        let withoutDdiAgent = cleanPhone
        if (withoutDdiAgent.startsWith('55') && withoutDdiAgent.length >= 12) {
          withoutDdiAgent = withoutDdiAgent.slice(2)
        }
        const custMatches = $app.findRecordsByFilter(
          'customers',
          'phone ~ {:p1} || phone ~ {:p2}',
          '-created',
          1,
          0,
          { p1: cleanPhone, p2: withoutDdiAgent },
        )
        if (custMatches && custMatches.length > 0) {
          const cRec = custMatches[0]
          cRec.set('last_interaction_at', nowIsoAgent)
          if (!cRec.getString('first_message_at')) {
            cRec.set('first_message_at', nowIsoAgent)
          }
          $app.save(cRec)
        }
      } catch (_) {}
    } catch (dbErr) {
      console.log('[AGENT-SEND-PERSIST-ERR]', dbErr.message || String(dbErr))
    }

    // TRANSCRIÇÃO DE ÁUDIO OUTBOUND (GUARD FAIL-SOFT):
    // Roda APÓS o envio e persistência inicial; NUNCA bloqueia nem derruba o envio.
    // Em falha, grava text vazio ({ message: '' }), loga erro em horário de Brasília (UTC-3) e segue.
    if (isAudio && audioBase64 && savedRecord) {
      try {
        const openaiKey = validConfigRec ? String(validConfigRec.get('openai_api_key') || '') : ''
        if (!openaiKey) {
          console.log(
            '[AUDIO-TRANSCRIPTION-OUTBOUND-FAIL-SOFT]',
            JSON.stringify({
              timestampBrasilia: getBrasiliaTimestampSend(),
              messageId: messageId,
              phone: maskedPhone,
              error: 'OpenAI API key não configurada para transcrição de áudio outbound',
            }),
          )
        } else {
          // Extrair bytes do data URI base64
          let base64Data = audioBase64
          let mime = 'audio/ogg'
          if (audioBase64.startsWith('data:')) {
            const match = audioBase64.match(/^data:([^;]+);base64,(.*)$/)
            if (match) {
              mime = match[1] || 'audio/ogg'
              base64Data = match[2]
            }
          }

          let ext = 'ogg'
          if (mime.includes('mp3') || mime.includes('mpeg')) ext = 'mp3'
          else if (mime.includes('wav')) ext = 'wav'
          else if (mime.includes('m4a')) ext = 'm4a'
          else if (mime.includes('webm')) ext = 'webm'

          // Decodificar base64 usando $security.parseBase64
          let audioBytes = null
          try {
            audioBytes = $security.parseBase64(base64Data)
          } catch (decErr) {
            console.log(
              '[AUDIO-TRANSCRIPTION-OUTBOUND-FAIL-SOFT]',
              JSON.stringify({
                timestampBrasilia: getBrasiliaTimestampSend(),
                messageId: messageId,
                phone: maskedPhone,
                error:
                  'Falha ao decodificar base64 do áudio: ' + (decErr.message || String(decErr)),
              }),
            )
          }

          if (audioBytes) {
            const audioFile = $filesystem.fileFromBytes(audioBytes, 'audio_outbound.' + ext)
            const formData = new FormData()
            formData.append('model', 'whisper-1')
            formData.append('language', 'pt')
            formData.append('file', audioFile)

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
                savedRecord.set('text', { message: transcribedText })
                $app.save(savedRecord)
                console.log(
                  '[AUDIO-TRANSCRIPTION-OUTBOUND-SUCCESS]',
                  JSON.stringify({
                    timestampBrasilia: getBrasiliaTimestampSend(),
                    messageId: messageId,
                    phone: maskedPhone,
                    textLength: transcribedText.length,
                  }),
                )
              }
            } else {
              const errBody = whisperRes.json || whisperRes.body || {}
              console.log(
                '[AUDIO-TRANSCRIPTION-OUTBOUND-FAIL-SOFT]',
                JSON.stringify({
                  timestampBrasilia: getBrasiliaTimestampSend(),
                  messageId: messageId,
                  phone: maskedPhone,
                  error:
                    'Whisper HTTP ' +
                    whisperRes.statusCode +
                    ': ' +
                    (errBody.error
                      ? errBody.error.message || JSON.stringify(errBody.error)
                      : String(whisperRes.body || '')),
                }),
              )
            }
          }
        }
      } catch (whisperOutEx) {
        console.log(
          '[AUDIO-TRANSCRIPTION-OUTBOUND-FAIL-SOFT]',
          JSON.stringify({
            timestampBrasilia: getBrasiliaTimestampSend(),
            messageId: messageId,
            phone: maskedPhone,
            error:
              'Exceção na transcrição outbound: ' + (whisperOutEx.message || String(whisperOutEx)),
          }),
        )
      }
    }

    console.log(
      '[AGENT-MESSAGE-SENT]',
      JSON.stringify({
        timestamp: new Date().toISOString(),
        timestampBrasilia: getBrasiliaTimestampSend(),
        phone: maskedPhone,
        zapiSuccess: zapiSuccess,
        zapiHttpStatus: zapiHttpStatus,
        docSent: zapiDocSuccess,
        isAudio: isAudio,
        isImage: isImage,
        fileName: isAudio ? 'Mensagem de voz' : documentFileName || null,
        error: zapiErrorDetail || null,
        docError: zapiDocErrorDetail || null,
      }),
    )

    return e.json(200, {
      ok: true,
      zapiSuccess: zapiSuccess,
      zapiHttpStatus: zapiHttpStatus,
      zapiError: zapiSuccess ? null : zapiErrorDetail,
      docSent: zapiDocSuccess,
      docError: zapiDocErrorDetail || null,
      messageId: messageId,
      phone: cleanPhone,
    })
  },
  $apis.requireAuth(),
)
