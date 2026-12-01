// Diagnóstico temporário: mostra a estrutura real dos anexos que o conector
// Gmail devolve. NASCE COM DATA DE DESLIGAMENTO: 2026-12-15.
// Uso: GET /backend/v1/zz_rh_diag?token=diag7f3a91
routerAdd('GET', '/backend/v1/zz_rh_diag', (e) => {
  if (e.requestInfo().query.token !== 'diag7f3a91') {
    return e.json(403, { erro: 'token' })
  }
  try {
    const res = $connectors.executeAsOwner('GMAIL_FETCH_EMAILS', {
      query: 'has:attachment filename:pdf from:genesecontabil.com.br',
      max_results: 3,
      include_payload: true,
      verbose: true,
    })

    const raw = (res && res.data) || {}
    let msgs = []
    if (Array.isArray(raw)) msgs = raw
    else if (Array.isArray(raw.messages)) msgs = raw.messages
    else if (Array.isArray(raw.emails)) msgs = raw.emails
    else if (raw.data && Array.isArray(raw.data.messages)) msgs = raw.data.messages

    const inspecao = []
    for (let i = 0; i < Math.min(msgs.length, 2); i++) {
      const m = msgs[i]
      const partes = []
      function varrer(arr, nivel) {
        if (!Array.isArray(arr)) return
        for (let p = 0; p < arr.length; p++) {
          const pt = arr[p] || {}
          partes.push({
            nivel: nivel,
            filename: pt.filename || pt.file_name || '',
            mimeType: pt.mimeType || pt.mime_type || '',
            temData: Boolean(pt.body && pt.body.data),
            tamanhoData: (pt.body && pt.body.data && String(pt.body.data).length) || 0,
            attachId: (pt.body && pt.body.attachmentId) || pt.attachment_id || '',
            temParts: Array.isArray(pt.parts) && pt.parts.length > 0,
          })
          if (Array.isArray(pt.parts)) varrer(pt.parts, nivel + 1)
        }
      }
      if (m.payload) varrer(m.payload.parts, 0)

      inspecao.push({
        id: m.id || m.message_id || m.messageId || '',
        attachmentList: (function () {
          try {
            const al = m.attachmentList || m.attachments || []
            const saida = []
            for (let x = 0; x < al.length; x++) {
              const a = al[x] || {}
              saida.push({
                chaves: Object.keys(a),
                fileName: a.fileName || a.file_name || a.filename || '',
                mimeType: a.mimeType || a.mime_type || '',
                attachmentId: String(a.attachmentId || a.attachment_id || a.id || '').slice(0, 40),
                size: a.size || a.fileSize || 0,
              })
            }
            return saida
          } catch (_) {
            return 'erro'
          }
        })(),
        assunto:
          m.subject ||
          (m.payload && m.payload.headers
            ? (m.payload.headers.find((h) => (h.name || '').toLowerCase() === 'subject') || {})
                .value
            : ''),
        temPayload: Boolean(m.payload),
        chavesDoObjeto: Object.keys(m).slice(0, 25),
        temAttachmentsNoObjeto: Array.isArray(m.attachments) ? m.attachments.length : 'nao',
        partes: partes,
      })
    }

    return e.json(200, {
      totalMensagens: msgs.length,
      chavesDoEnvelope: Object.keys(raw).slice(0, 20),
      inspecao: inspecao,
    })
  } catch (err) {
    return e.json(500, { erro: String(err).slice(0, 300) })
  }
})
