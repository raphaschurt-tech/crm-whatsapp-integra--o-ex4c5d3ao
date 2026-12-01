// Diagnóstico TEMPORÁRIO — testa download binário nativo. Desligar em 2026-12-10.
//
// O PROBLEMA: baixar o s3url com $http.send e converter para bytes na mão
// destruiu 45% do arquivo (o binário virou texto). Todo PDF guardado está
// ilegível por dentro, mesmo começando com "%PDF-".
//
// A TENTATIVA AQUI: `$filesystem.fileFromURL` faz o download dentro do Go, sem
// passar os bytes pelo JavaScript. Se funcionar, é o caminho certo e não precisa
// de conversão nenhuma.
//
// Uso: GET /backend/v1/zz_bytes_diag?token=diag7f3a91
routerAdd('GET', '/backend/v1/zz_bytes_diag', (e) => {
  if (e.requestInfo().query.token !== 'diag7f3a91') return e.json(403, { erro: 'token' })

  try {
    const res = $connectors.executeAsOwner('GMAIL_FETCH_EMAILS', {
      query: 'has:attachment filename:pdf from:genesecontabil.com.br',
      max_results: 2,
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
    const meta = $connectors.executeAsOwner('GMAIL_GET_ATTACHMENT', {
      message_id: msgId,
      attachment_id: attId,
      file_name: alvo.att.filename || 'x.pdf',
    })
    const s3url = (meta && meta.data && meta.data.file && meta.data.file.s3url) || ''
    if (!s3url) return e.json(500, { erro: 'sem s3url', meta: Boolean(meta) })

    // ---- CAMINHO NOVO: download nativo, bytes nunca passam pelo JS ----
    let arquivoNativo = null
    let erroNativo = ''
    try {
      arquivoNativo = $filesystem.fileFromURL(s3url, 60)
    } catch (eN) {
      erroNativo = String(eN).slice(0, 200)
    }

    if (!arquivoNativo) {
      return e.json(500, { erro: 'fileFromURL falhou', detalhe: erroNativo })
    }

    // grava para conferir o resultado real pelo download da API
    const col = $app.findCollectionByNameOrId('rh_documentos')
    const rec = new Record(col)
    rec.set('title', 'ZZ TESTE BYTES ' + new Date().toISOString().slice(11, 19))
    rec.set('kind', 'outro')
    rec.set('status', 'arquivo')
    rec.set('document_role', 'arquivo')
    rec.set('gmail_message_id', 'zzteste' + new Date().getTime())
    rec.set('files', [arquivoNativo])
    $app.save(rec)

    return e.json(200, {
      ok: true,
      arquivo: alvo.att.filename,
      recordId: rec.id,
      nomeGuardado: rec.getString('files'),
      tamanho: arquivoNativo.size || 0,
      erroNativo: erroNativo,
    })
  } catch (err) {
    return e.json(500, { erro: String(err).slice(0, 300) })
  }
})
