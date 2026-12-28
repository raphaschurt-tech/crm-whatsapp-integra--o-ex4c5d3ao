// Rota: /backend/v1/config/smtp   (GET = estado atual, POST = grava)
//
// POR QUE ESTA ROTA EXISTE:
// o CRM enviava e-mail pelo relay compartilhado do Skip (noreply@mail.goskip.dev,
// 50/hora) e NAO conseguia ANEXAR PDF — medido em 28/12: as tres formas de
// `mailer.attachments` dao "Go struct conversion error ... io.Reader". Resultado
// pratico: a nota ia por e-mail sem o documento, que e' justamente o que o dono
// cobrou ("tem que ser o pdf que vem todas informacao").
//
// COM SMTP PROPRIO O ANEXO FUNCIONA. Dois provedores aceitos:
//   - Gmail  : smtp.gmail.com:465, senha de APLICATIVO (16 letras, exige 2FA)
//   - Hostinger: smtp.hostinger.com:465, senha da caixa
//
// A SENHA NUNCA PASSA PELO CHAT. O dono digita na tela do CRM; esta rota grava
// direto na configuracao do backend e devolve apenas `tem_senha: true/false`.
//
// QUEM PODE: so admin. E' configuracao de servidor de e-mail.
//
// REGRAS QUE A ROTA EXIGE (medido na documentacao de cada provedor):
//   1) porta NAO e' 25. E' 465 (SSL) ou 587 (STARTTLS).
//   2) o login e o ENDERECO COMPLETO, nao so o nome antes do @.
//   3) o REMETENTE tem que ser a MESMA caixa do login:
//      - Hostinger: recusa com "553 Sender address rejected: not owned by user".
//      - Gmail: tambem recusa From diferente da conta autenticada.
//   4) Gmail com 2FA NAO aceita a senha normal — so a senha de aplicativo.
//
// JSVM: tudo inline.

routerAdd(
  'GET',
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
    const ehRelaySkip = host.indexOf('postfix-relay') >= 0 || host === ''

    // O provedor sai do host configurado: a tela usa isso para pedir a senha
    // certa (senha de aplicativo no Gmail, senha da caixa na Hostinger).
    const provedor =
      host.indexOf('gmail') >= 0 ? 'gmail' : host.indexOf('hostinger') >= 0 ? 'hostinger' : 'outro'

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
      provedor: provedor,
      sugestao:
        provedor === 'hostinger'
          ? {
              host: 'smtp.hostinger.com',
              port: 465,
              tls: true,
              limite: '5 e-mails por minuto na VPS',
            }
          : {
              host: 'smtp.gmail.com',
              port: 465,
              tls: true,
              limite: 'cerca de 500 e-mails por dia',
            },
      aviso: ehRelaySkip
        ? 'Hoje o e-mail sai pelo relay do Skip (noreply@mail.goskip.dev) e NAO consegue anexar arquivo. ' +
          'Com SMTP proprio o PDF vai anexado.'
        : 'SMTP proprio configurado (' + provedor + '). O e-mail leva o PDF anexado.',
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

    const host = String(req.host || '')
      .trim()
      .toLowerCase()
    const port = Number(req.port || 0)
    const username = String(req.username || '')
      .trim()
      .toLowerCase()
    // A senha de aplicativo do Google aparece na tela em 4 grupos de 4 letras
    // ("abcd efgh ijkl mnop"). Ela e' valida SEM os espacos — entao limpo.
    const password = String(req.password || '').replace(/\s+/g, '')
    let remetente = String(req.remetente || '')
      .trim()
      .toLowerCase()
    const nomeRemetente = String(req.nome_remetente || '').trim()

    const ehGmail = host.indexOf('gmail') >= 0

    if (!host) return e.json(400, { ok: false, error: 'host e obrigatorio' })
    if (!port || port < 1 || port > 65535) {
      return e.json(400, { ok: false, error: 'porta invalida' })
    }

    // (1) PORTA 25 NAO FUNCIONA PARA ENVIO AUTENTICADO.
    if (port === 25) {
      return e.json(400, {
        ok: false,
        error:
          'Porta 25 nao serve para enviar com login. Use 465 (SSL) ou 587 (STARTTLS). ' +
          'Porta 25 e a do relay interno do Skip, que e justamente o que NAO anexa arquivo.',
      })
    }

    // (2) LOGIN E O ENDERECO COMPLETO.
    if (!username || username.indexOf('@') === -1) {
      return e.json(400, {
        ok: false,
        error: 'o usuario do SMTP e o e-mail COMPLETO (nome@dominio)',
      })
    }

    // (3) REMETENTE = MESMA CAIXA DO LOGIN. Vale para Gmail e Hostinger.
    if (!remetente) remetente = username
    if (remetente !== username) {
      return e.json(400, {
        ok: false,
        error:
          'O remetente tem que ser a MESMA caixa de e-mail do login (' +
          username +
          '). ' +
          (ehGmail
            ? 'O Gmail recusa enviar de outro endereco por essa conexao.'
            : 'A Hostinger recusa com "553 Sender address rejected".') +
          ' Para o cliente ver outro endereco, ele entra como "Responder a".',
        remetente_sugerido: username,
      })
    }

    // (4) A SENHA DE APLICATIVO DO GOOGLE TEM 16 LETRAS.
    // Se o dono colar a senha normal da conta Google (com 2FA ligado), o envio
    // falha com "535 Username and Password not accepted". Barra aqui e explica,
    // em vez de deixar ele descobrir pelo erro.
    if (ehGmail && password && password.length !== 16) {
      return e.json(400, {
        ok: false,
        error:
          'A senha do Gmail com verificacao em duas etapas NAO e a senha normal da conta: ' +
          'sao 16 letras geradas em myaccount.google.com/apppasswords. ' +
          'A senha que veio tem ' +
          password.length +
          ' caracteres.',
        dica: 'Gere em https://myaccount.google.com/apppasswords e cole aqui.',
      })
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
    // 465 = SSL direto; 587 = STARTTLS.
    s.smtp.tls = port === 465 || port === 587 || req.tls === true
    s.smtp.authMethod = 'PLAIN'
    if (password) s.smtp.password = password

    s.meta.senderAddress = remetente
    if (nomeRemetente) s.meta.senderName = nomeRemetente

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
        remetente: remetente,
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
      msg: 'Configuracao salva. Use "Enviar teste" para provar que funciona.',
    })
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------- TESTE REAL
// Dispara um e-mail de verdade para o endereco pedido. Sem isso eu so poderia
// supor que funciona — e supor nao serve.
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
      msg.subject = 'Teste de e-mail do CRM - RPA Auto Parts'
      msg.text =
        'Este e um teste real do envio de e-mail do CRM.\n\n' +
        'Servidor: ' +
        (ehRelaySkip
          ? 'relay do Skip (nao anexa arquivo)'
          : host + ':' + String(s.smtp.port || '')) +
        '\nRemetente: ' +
        String((s.meta && s.meta.senderAddress) || '') +
        '\n\nSe voce recebeu isto, o envio funciona.'
      msg.html =
        '<div style="font-family:Arial,sans-serif;font-size:14px">' +
        '<p>Este e um teste real do envio de e-mail do CRM.</p>' +
        '<p><b>Servidor:</b> ' +
        (ehRelaySkip
          ? 'relay do Skip (nao anexa arquivo)'
          : host + ':' + String(s.smtp.port || '')) +
        '<br><b>Remetente:</b> ' +
        String((s.meta && s.meta.senderAddress) || '') +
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
