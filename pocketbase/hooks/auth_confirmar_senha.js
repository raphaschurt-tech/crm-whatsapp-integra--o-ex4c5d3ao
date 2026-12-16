// Rota: POST /backend/v1/auth/confirmar-senha
//
// PARA QUÊ (pedido do Raphael, 15/12, voz):
//   "libera com senha do ADM faturar sem registrar pagamento"
//
// O fluxo normal é: cobra na máquina → o pagamento fatura a OS. Mas se a
// máquina falhar e o cliente pagar por fora (dinheiro, transferência, outra
// máquina), é preciso um caminho de exceção — e ele quer que esse caminho
// exija a senha de um administrador, para ninguém faturar sem receber por
// engano.
//
// Como confere: chama o próprio login do PocketBase pelo host interno com o
// e-mail do usuário LOGADO e a senha digitada. Se o login passar, a senha é
// dele. Não guarda senha em lugar nenhum.
//
// Devolve também se o usuário é admin: só admin pode usar o atalho.

routerAdd(
  'POST',
  '/backend/v1/auth/confirmar-senha',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const senha = String(req.senha || req.password || '')
    if (!senha) return e.json(400, { ok: false, error: 'Digite a senha.' })

    // quem está pedindo? (auth já validado pelo middleware abaixo)
    let usuario = null
    try {
      usuario = e.requestInfo().auth
    } catch (_) {
      usuario = null
    }
    if (!usuario || !usuario.id) {
      return e.json(401, { ok: false, error: 'Faça login de novo.' })
    }

    const email = String(usuario.getString('email') || '').trim()
    if (!email) return e.json(400, { ok: false, error: 'Usuário sem e-mail no cadastro.' })

    // confere a senha no próprio login do PocketBase (host interno)
    const base =
      String($secrets.get('SITE_URL_INTERNAL') || '').trim() ||
      'https://crm-whatsapp-integracao-aee3e.shrd00.internal.goskip.dev'
    let confere = false
    try {
      const resp = $http.send({
        url: base + '/api/collections/users/auth-with-password',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: email, password: senha }),
        timeout: 25,
      })
      confere = resp.statusCode >= 200 && resp.statusCode < 300
    } catch (err) {
      console.log('[CONFIRMAR-SENHA-ERR]', String(err).slice(0, 160))
      return e.json(502, { ok: false, error: 'Não consegui conferir a senha agora.' })
    }

    if (!confere) {
      console.log('[CONFIRMAR-SENHA-RECUSA]', JSON.stringify({ email: email.slice(0, 3) + '***' }))
      return e.json(403, { ok: false, error: 'Senha incorreta.' })
    }

    const papel = String(usuario.getString('role') || '')
    const ehAdmin = papel === 'admin'

    console.log(
      '[CONFIRMAR-SENHA-OK]',
      JSON.stringify({ email: email.slice(0, 3) + '***', admin: ehAdmin }),
    )

    return e.json(200, {
      ok: true,
      admin: ehAdmin,
      message: ehAdmin
        ? 'Senha confirmada. Liberado faturar sem recebimento.'
        : 'Senha confirmada, mas só um administrador pode faturar sem recebimento.',
    })
  },
  $apis.requireAuth(),
)
