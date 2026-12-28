// TEMPORARIO — diagnostico de ANEXO no e-mail (28/12)
// Rota: /backend/v1/anexodiag?chave=...&para=...
//
// POR QUE EXISTE: ate hoje eu sabia que anexar PDF no e-mail NAO funcionava pelo
// relay do Skip (as tres formas de `attachments` davam
// "Go struct conversion error ... io.Reader"). Agora o CRM usa SMTP proprio
// (Gmail), e a duvida e' se o defeito era do RELAY ou do BINDING do JSVM.
// Isso se mede, nao se supoe: esta rota tenta as formas plausiveis, manda um
// e-mail de verdade em cada uma e devolve o resultado de cada tentativa.
//
// Vira stub 404 quando o ciclo fechar.

routerAdd('GET', '/backend/v1/anexodiag', (e) => {
  const q = e.request.url.query()
  const chave = String(q.get('chave') || '').trim()
  if (chave !== 'k7f3a91b2c') return e.json(404, { ok: false, error: 'nao encontrado' })

  const para = String(q.get('para') || '').trim()
  if (!para) return e.json(400, { ok: false, error: 'para obrigatorio' })

  let s = null
  try {
    s = $app.settings()
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  const host = String(s.smtp.host || '')
  const remetente = String((s.meta && s.meta.senderAddress) || '')

  // Um PDF minimo VALIDO (nao um texto com extensao .pdf): se o anexo chegar
  // quebrado, o teste nao prova nada.
  const pdfTxt =
    '%PDF-1.4\n' +
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\n' +
    'trailer<</Root 1 0 R>>\n' +
    '%%EOF\n'

  const b64 = btoa(pdfTxt)

  function bytesDe(b64s) {
    const bin = atob(b64s)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }

  const tentativas = []

  function disparar(nome, montarAnexo) {
    const r = { forma: nome, ok: false, erro: '' }
    try {
      const mailer = $app.newMailClient()
      const msg = new MailerMessage()
      msg.from = { address: remetente, name: 'RPA Auto Parts' }
      msg.to = [{ address: para }]
      msg.subject = 'Teste de anexo — ' + nome
      msg.text = 'Teste da forma: ' + nome
      msg.html = '<p>Teste da forma: <b>' + nome + '</b></p>'
      const anexo = montarAnexo()
      if (anexo === null) {
        r.erro = 'nao consegui montar o anexo'
      } else {
        msg.attachments = anexo
        mailer.send(msg)
        r.ok = true
      }
    } catch (err) {
      r.erro = String(err && err.message ? err.message : err).slice(0, 300)
    }
    tentativas.push(r)
    return r
  }

  // FORMA A: $filesystem.fileFromBytes — o objeto File do PocketBase, que
  // implementa io.Reader de verdade. Se o binding converte, esta e' a boa.
  disparar('A_fileFromBytes', function () {
    try {
      const f = $filesystem.fileFromBytes(bytesDe(b64), 'teste-a.pdf')
      const m = {}
      m['teste-a.pdf'] = f
      return m
    } catch (err) {
      return { __erro: String(err) }
    }
  })

  // FORMA B: array de objetos (o que a documentacao do PocketBase JS mostra).
  disparar('B_array_objeto', function () {
    try {
      return [{ filename: 'teste-b.pdf', content: bytesDe(b64) }]
    } catch (err) {
      return { __erro: String(err) }
    }
  })

  // FORMA C: string base64 pura (o que eu tentei antes e falhou no relay).
  disparar('C_string_base64', function () {
    const m = {}
    m['teste-c.pdf'] = b64
    return m
  })

  return e.json(200, {
    ok: true,
    smtp_host: host,
    remetente: remetente,
    para: para,
    tem_arquivo: !!(s.smtp && s.smtp.password),
    tentativas: tentativas,
  })
})
