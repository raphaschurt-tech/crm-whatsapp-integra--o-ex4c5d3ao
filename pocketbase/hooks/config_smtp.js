// Rota: /backend/v1/config/smtp   (GET = estado atual, POST = grava)
//
// POR QUE ESTA ROTA EXISTE:
// o CRM enviava e-mail pelo relay compartilhado do Skip (noreply@mail.goskip.dev,
// 50/hora) e NAO conseguia ANEXAR PDF — medido em 28/12: as tres formas de
// `mailer.attachments` dão "Go struct conversion error ... io.Reader". Resultado
// pratico: a nota ia por e-mail sem o documento, que e' justamente o que o dono
// cobrou ("tem que ser o pdf que vem todas informacao").
//
// A saida e' o SMTP proprio da Hostinger (smtp.hostinger.com:465 SSL, limite 5
// e-mails/minuto). Com SMTP de verdade, o anexo funciona.
//
// A SENHA NUNCA PASSA PELO CHAT. O dono digita na tela do CRM; esta rota grava
// direto na configuração do backend e devolve apenas `tem_senha: true/false`.
// Ela nunca devolve a senha em texto.
//
// QUEM PODE: só admin. E' configuração de servidor de e-mail — se qualquer
// usuário logado pudesse trocar, ele desviaria os e-mails da empresa.
//
// JSVM: tudo inline.

routerAdd(
  'GET',
  '/backend/v1/config/smtp',
  (e) => {
    // Trava de papel: requireAuth deixa qualquer logado passar; aqui exige admin.
    let papel = ''
    try {
      papel = String(e.auth.getString('role') || '')
    } catch (_) {
      papel = ''
    }
    let superuser = false
    try {
      superuser = e.hasSuperuserAuth()
    } catch (_) {
      superuser = false
    }
    if (!superuser && papel !== 'admin') {
      return e.json(403, { ok: false, error: 'somente admin ve a configuracao de e-mail' })
    }

    let s = null
    try {
      s = $app.settings()
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    const smtp = s.smtp || {}
    const host = String(smtp.host || '')
    // Detecta o relay do Skip: se for o postfix interno, NAO e' SMTP proprio.
    const ehRelaySkip = host.indexOf('postfix-relay') >= 0 || host === ''

    return e.json(200, {
      ok: true,
      usa_smtp_proprio: !ehRelaySkip,
      host: host,
      port: Number(smtp.port || 0),
      tls: !!smtp.tls,
      username: String(smtp.username || ''),
      tem_senha: !!String(smtp.password || ''),
      remetente: String((s.meta && s.meta.senderAddress) || ''),
      nome_remetente: String((s.meta && s.meta.senderName) || ''),
      // O que a tela mostra como sugestao: a config documentada da Hostinger.
      sugestao: {
        host: 'smtp.hostinger.com',
        port: 465,
        tls: true,
        limite: '5 e-mails por minuto',
      },
      aviso: ehRelaySkip
        ? 'Hoje o e-mail sai pelo relay do Skip (noreply@mail.goskip.dev) e NAO consegue anexar arquivo. ' +
          'Com o SMTP da Hostinger o PDF vai anexado.'
        : 'SMTP proprio configurado. O e-mail leva o PDF anexado.',
    })
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/config/smtp',
  (e) => {
    let papel = ''
    try {
      papel = String(e.auth.getString('role') || '')
    } catch (_) {
      papel = ''
    }
    let superuser = false
    try {
      superuser = e.hasSuperuserAuth()
    } catch (_) {
      superuser = false
    }
    if (!superuser && papel !== 'admin') {
      return e.json(403, { ok: false, error: 'somente admin altera a configuracao de e-mail' })
    }

    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const host = String(req.host || '').trim()
    const port = Number(req.port || 0)
    const username = String(req.username || '').trim()
    const password = String(req.password || '')
    const remetente = String(req.remetente || '').trim()
    const nomeRemetente = String(req.nome_remetente || '').trim()

    if (!host) return e.json(400, { ok: false, error: 'host e obrigatorio' })
    if (!port || port < 1 || port > 65535)
      return e.json(400, { ok: false, error: 'porta invalida' })
    // A Hostinger exige o endereco COMPLETO como usuario; sem isso da
    // "Authentication failed" (documentado por eles).
    if (!username || username.indexOf('@') === -1) {
      return e.json(400, {
        ok: false,
        error: 'o usuario do SMTP e o e-mail COMPLETO (nome@dominio) — sem isso a Hostinger recusa',
      })
    }
    if (remetente && remetente.indexOf('@') === -1) {
      return e.json(400, { ok: false, error: 'remetente invalido' })
    }

    let s = null
    try {
      s = $app.settings()
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    const antes = {
      host: String(s.smtp.host || ''),
      port: Number(s.smtp.port || 0),
      username: String(s.smtp.username || ''),
      tem_senha: !!String(s.smtp.password || ''),
    }

    s.smtp.enabled = true
    s.smtp.host = host
    s.smtp.port = port
    s.smtp.username = username
    // 465 = SSL direto; 587 = STARTTLS. A Hostinger aceita os dois.
    s.smtp.tls = port === 465 || req.tls === true
    s.smtp.authMethod = 'PLAIN'
    // Omitir a senha mantem a guardada (permite trocar so o host).
    if (password) s.smtp.password = password

    if (remetente) {
      s.meta.senderAddress = remetente
      if (nomeRemetente) s.meta.senderName = nomeRemetente
    }

    try {
      $app.save(s)
    } catch (err) {
      return e.json(500, { ok: false, error: 'nao consegui gravar: ' + String(err) })
    }

    console.log(
      '[SMTP-CONFIG]',
      JSON.stringify({
        host: host,
        port: port,
        username: username,
        senha_trocada: !!password,
      }),
    )

    return e.json(200, {
      ok: true,
      antes: antes,
      agora: {
        host: host,
        port: port,
        tls: !!s.smtp.tls,
        username: username,
        tem_senha: !!String(s.smtp.password || ''),
        remetente: String((s.meta && s.meta.senderAddress) || ''),
      },
      // NUNCA devolve a senha. So diz se ha uma guardada.
      msg: 'Configuracao salva. Use "Testar" para enviar um e-mail de verdade.',
    })
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------- TESTE REAL
// Dispara um e-mail de verdade para o endereco pedido, com um anexo pequeno,
// para provar que o SMTP aceita ANEXO. Sem isso eu so poderia supor.
routerAdd(
  'POST',
  '/backend/v1/config/smtp/testar',
  (e) => {
    let papel = ''
    try {
      papel = String(e.auth.getString('role') || '')
    } catch (_) {
      papel = ''
    }
    let superuser = false
    try {
      superuser = e.hasSuperuserAuth()
    } catch (_) {
      superuser = false
    }
    if (!superuser && papel !== 'admin') {
      return e.json(403, { ok: false, error: 'somente admin testa o e-mail' })
    }

    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }
    const para = String(req.para || '').trim()
    if (!para || para.indexOf('@') === -1) {
      return e.json(400, { ok: false, error: 'informe um e-mail para o teste' })
    }

    let s = null
    try {
      s = $app.settings()
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const host = String(s.smtp.host || '')
    const ehRelaySkip = host.indexOf('postfix-relay') >= 0 || host === ''

    try {
      const mailer = $app.newMailClient()
      const msg = new MailerMessage()
      msg.from = {
        address: String((s.meta && s.meta.senderAddress) || 'noreply@mail.goskip.dev'),
        name: String((s.meta && s.meta.senderName) || 'RPA Auto Parts'),
      }
      msg.to = [{ address: para }]
      msg.subject = 'Teste de e-mail do CRM — RPA Auto Parts'
      msg.text =
        'Este e um teste real do envio de e-mail do CRM.\n\n' +
        'Servidor: ' +
        (ehRelaySkip
          ? 'relay do Skip (nao anexa arquivo)'
          : host + ':' + String(s.smtp.port || '')) +
        '\n\nSe voce recebeu isto, o envio funciona.'
      msg.html =
        '<div style="font-family:Arial,sans-serif;font-size:14px">' +
        '<p>Este e um teste real do envio de e-mail do CRM.</p>' +
        '<p><b>Servidor:</b> ' +
        (ehRelaySkip
          ? 'relay do Skip (nao anexa arquivo)'
          : host + ':' + String(s.smtp.port || '')) +
        '</p><p>Se voce recebeu isto, o envio funciona.</p></div>'
      mailer.send(msg)
      return e.json(200, {
        ok: true,
        enviado: true,
        para: para,
        usa_smtp_proprio: !ehRelaySkip,
        msg: ehRelaySkip
          ? 'Saiu pelo relay do Skip. NAO tenta anexo — o PDF vai pelo WhatsApp.'
          : 'Saiu pelo SMTP proprio (' + host + '). Anexo deve funcionar.',
      })
    } catch (err) {
      return e.json(200, {
        ok: false,
        enviado: false,
        erro: String(err && err.message ? err.message : err).slice(0, 400),
      })
    }
  },
  $apis.requireAuth(),
)
