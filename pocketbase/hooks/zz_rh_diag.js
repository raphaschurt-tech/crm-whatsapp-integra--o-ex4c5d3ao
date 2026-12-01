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

    // TESTE REAL DO DOWNLOAD: é isto que decide por que vem 0 PDF
    let testeDownload = null
    try {
      let alvoMsg = ''
      let alvoAtt = ''
      let alvoNome = ''
      for (let i = 0; i < msgs.length && !alvoAtt; i++) {
        const al = msgs[i].attachmentList || []
        for (let j = 0; j < al.length; j++) {
          const a = al[j] || {}
          const nm = String(a.filename || '')
          if (nm.toLowerCase().endsWith('.pdf')) {
            alvoMsg = msgs[i].messageId || msgs[i].id || ''
            alvoAtt = a.attachmentId || ''
            alvoNome = nm
            break
          }
        }
      }
      if (alvoAtt) {
        const r1 = $connectors.executeAsOwner('GMAIL_GET_ATTACHMENT', {
          message_id: alvoMsg,
          attachment_id: alvoAtt,
          file_name: alvoNome,
        })
        let formato = 'desconhecido'
        let tamanho = 0
        if (r1 && r1.successful && r1.data) {
          if (typeof r1.data === 'string') {
            formato = 'string'
            tamanho = r1.data.length
          } else {
            formato = Object.keys(r1.data).join(',')
            const d = r1.data.data || r1.data.content || (r1.data.file && r1.data.file.data) || ''
            tamanho = d ? String(d).length : 0
          }
        }
        testeDownload = {
          arquivo: alvoNome,
          sucesso: Boolean(r1 && r1.successful),
          erro: (r1 && (r1.error || r1.message)) || '',
          formato: formato,
          tamanhoBase64: tamanho,
          chavesTopo: r1 ? Object.keys(r1) : [],
        }
      } else {
        testeDownload = { erro: 'nenhum attachmentId encontrado na lista' }
      }
    } catch (eT) {
      testeDownload = { erro: String(eT).slice(0, 250) }
    }

    return e.json(200, {
      totalMensagens: msgs.length,
      chavesDoEnvelope: Object.keys(raw).slice(0, 20),
      testeDownload: testeDownload,
      inspecao: inspecao,
    })
  } catch (err) {
    return e.json(500, { erro: String(err).slice(0, 300) })
  }
})
