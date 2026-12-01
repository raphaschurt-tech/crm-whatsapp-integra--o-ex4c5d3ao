// Diagnóstico TEMPORÁRIO do anexo. Desligar em 2026-12-10.
// Objetivo: descobrir a estrutura COMPLETA do retorno de GMAIL_GET_ATTACHMENT,
// sem adivinhar. Os arquivos guardados estão saindo como HTML de login do
// Google, então preciso ver o que o conector realmente entrega.
// Uso: GET /backend/v1/zz_att_diag?token=diag7f3a91
routerAdd('GET', '/backend/v1/zz_att_diag', (e) => {
  if (e.requestInfo().query.token !== 'diag7f3a91') return e.json(403, { erro: 'token' })

  function resumo(objeto, prof) {
    if (objeto === null || objeto === undefined) return String(objeto)
    if (typeof objeto !== 'object') {
      const s = String(objeto)
      return s.length > 120 ? 'STRING(' + s.length + '): ' + s.slice(0, 120) : s
    }
    if (prof > 3) return '[profundo]'
    const saida = {}
    const chaves = Object.keys(objeto)
    for (let i = 0; i < chaves.length && i < 20; i++) {
      saida[chaves[i]] = resumo(objeto[chaves[i]], prof + 1)
    }
    return saida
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

    let alvo = null
    for (let i = 0; i < msgs.length; i++) {
      const al = msgs[i].attachmentList || []
      if (al.length > 0) {
        alvo = { msg: msgs[i], att: al[0] }
        break
      }
    }
    if (!alvo) return e.json(404, { erro: 'sem anexo' })

    const msgId = alvo.msg.messageId || alvo.msg.id || ''
    const attId = alvo.att.attachmentId || ''

    // Tentativa 1: com message_id + attachment_id
    let r1 = null
    try {
      r1 = $connectors.executeAsOwner('GMAIL_GET_ATTACHMENT', {
        message_id: msgId,
        attachment_id: attId,
        file_name: alvo.att.filename || 'x.pdf',
      })
    } catch (e1) {
      r1 = { erroChamada: String(e1).slice(0, 200) }
    }

    return e.json(200, {
      arquivo: alvo.att.filename,
      msgId: String(msgId).slice(0, 30),
      attId: String(attId).slice(0, 30),
      respostaCompleta: resumo(r1, 0),
    })
  } catch (err) {
    return e.json(500, { erro: String(err).slice(0, 300) })
  }
})
