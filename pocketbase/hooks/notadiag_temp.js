// TEMPORARIO — prova de entrega do E-MAIL DA NOTA como o cliente recebe (28/12)
// Rota: /backend/v1/notadiag?chave=...&os=PED-0013[&enviar=1][&para=...]
//
// POR QUE EXISTE: o dono confirmou que o e-mail chegou as 11:42 SEM anexo.
// Isso bate com o que eu medi: este ambiente (binding do JSVM) nao consegue
// entregar arquivo ao mailer — as tres formas de `attachments` recusam com
// "could not convert ... to io.Reader". Logo:
//   - Anexar PDF no e-mail: IMPOSSIVEL aqui (medido, nao suposto).
//   - WhatsApp: o PDF vai ANEXADO e a Z-API confirmou entrega.
//   - E-mail: leva um LINK assinado que abre o PDF no celular, sem login.
//
// Este diagnostico monta a mensagem COM O MESMO CORPO do envio real (texto,
// chave e link) e dispara por par&acirc;metro, para o dono ver com os proprios
// olhos o que o cliente recebe. Com enviar=0 so relata o estado.
//
// Vira stub 404 quando o ciclo fechar.

routerAdd('GET', '/backend/v1/notadiag', (e) => {
  const q = e.request.url.query()
  const chave = String(q.get('chave') || '').trim()
  if (chave !== 'k7f3a91b2c') return e.json(404, { ok: false, error: 'nao encontrado' })

  const codigo = String(q.get('os') || 'PED-0013').trim()
  const paraParam = String(q.get('para') || '').trim()
  const enviar = String(q.get('enviar') || '0') === '1'

  let order = null
  try {
    order = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: codigo })
  } catch (_) {
    order = null
  }
  if (!order) return e.json(404, { ok: false, error: 'OS nao encontrada: ' + codigo })

  let cli = {}
  try {
    const cid = order.getString('customer_id')
    if (cid) {
      const c = $app.findRecordById('customers', cid)
      cli = {
        nome: c.getString('name') || '',
        email: c.getString('email') || '',
        telefone: String(c.getString('whatsapp_phone') || '') || String(c.getString('phone') || ''),
      }
    }
  } catch (_) {}

  // notas autorizadas (mesma consulta do envio real)
  let autorizadas = []
  try {
    autorizadas = $app.findRecordsByFilter(
      'fiscal_queue',
      'order = {:o} && status = "autorizada"',
      '-created',
      10,
      0,
      { o: order.id },
    )
  } catch (_) {
    autorizadas = []
  }

  let s = null
  try {
    s = $app.settings()
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  const de = String((s.meta && s.meta.senderAddress) || '')
  const nomeDe = String((s.meta && s.meta.senderName) || '')

  // ---- PDF e link (mesma logica de orders/enviar-nota) ----
  let pdfB64 = ''
  let parametro = ''
  try {
    const arqs = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-nota' && parametro ~ {:o}",
      '',
      1,
      0,
      { o: codigo },
    )
    if (arqs && arqs.length > 0) {
      pdfB64 = String(arqs[0].getString('saida') || '')
      parametro = String(arqs[0].getString('parametro') || '')
    }
  } catch (_) {}

  let pdfLink = ''
  if (pdfB64 && parametro) {
    try {
      const segredo = String(s.getString ? s.getString('dfe_worker_token') || '' : '').trim()
      let seg = segredo
      if (!seg) {
        const st = $app.findFirstRecordByFilter('settings', "id != ''")
        seg = String(st.getString('dfe_worker_token') || '').trim()
      }
      const tk = $security.sha256(codigo + '|' + parametro + '|' + seg).slice(0, 32)
      pdfLink =
        'https://crm-whatsapp-integracao-aee3e.shrd00.internal.goskip.dev' +
        '/backend/v1/nota_pdf?os=' +
        encodeURIComponent(codigo) +
        '&t=' +
        tk
    } catch (_) {}
  }

  // ---- corpo igual ao do envio real ----
  const linhas = []
  linhas.push('*' + (cli.nome || 'Cliente') + '*, segue a nota da OS ' + codigo + '.')
  linhas.push('')
  for (let i = 0; i < autorizadas.length; i++) {
    const n = autorizadas[i]
    const tipo = n.getString('document_type') === 'nfe' ? 'NF-e' : 'NFS-e'
    linhas.push(
      tipo +
        ' n ' +
        String(Number(n.get('number') || 0)) +
        '/' +
        String(n.getString('series') || '') +
        (n.getString('access_key') ? '\nChave: ' + n.getString('access_key') : ''),
    )
    linhas.push('')
  }
  if (pdfLink) {
    linhas.push('*Baixe o PDF da nota aqui:*')
    linhas.push(pdfLink)
    linhas.push('')
  }
  linhas.push('Qualquer duvida e so chamar.')
  const texto = linhas.join('\n')

  const out = {
    ok: true,
    os: codigo,
    cliente: cli,
    notas_autorizadas: autorizadas.length,
    tem_pdf: !!pdfB64,
    bytes_b64: pdfB64.length,
    parametro: parametro,
    link_pdf: pdfLink,
    smtp_host: String(s.smtp.host || ''),
    smtp_port: Number(s.smtp.port || 0),
    remetente: de,
    nome_remetente: nomeDe,
    tem_senha: !!String(s.smtp.password || ''),
    corpo: texto,
    enviou: false,
  }

  if (!enviar) return e.json(200, out)

  const para = paraParam || cli.email || ''
  out.para = para
  if (!para) return e.json(400, { ok: false, error: 'sem destinatario', dados: out })

  try {
    const mailer = $app.newMailClient()
    const msg = new MailerMessage()
    msg.from = { address: de, name: nomeDe || 'RPA Auto Parts' }
    msg.to = [{ address: para }]
    msg.subject = 'Nota da OS ' + codigo + ' — RPA Auto Parts'
    msg.text = texto.replace(/\*+/g, '')

    let htmlTexto = texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    if (pdfLink) {
      htmlTexto = htmlTexto.replace(
        pdfLink,
        '<a href="' +
          pdfLink +
          '" style="color:#1d4ed8;font-weight:bold">' +
          'Clique aqui para abrir o PDF da nota</a>',
      )
    }
    msg.html =
      '<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">' +
      htmlTexto.replace(/\*(.+?)\*/g, '<b>$1</b>').replace(/\n/g, '<br>') +
      '</div>'

    mailer.send(msg)
    out.enviou = true
  } catch (err) {
    out.enviou = false
    out.erro = String(err && err.message ? err.message : err).slice(0, 400)
  }
  return e.json(200, out)
})
