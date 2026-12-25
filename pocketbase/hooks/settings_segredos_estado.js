// Rota: POST /backend/v1/settings/segredos/estado
//
// POR QUE EXISTE (25/12/2026): a tela de Configuracoes precisa mostrar quais
// chaves estao configuradas, e hoje ela descobre isso recebendo o VALOR de
// cada uma (o /settings/publico devolve tudo para admin). Receber o valor para
// saber que ele existe e o que faz a chave viajar ate o navegador.
//
// Esta rota devolve SO booleano: "esta configurado?" — nunca o valor, nem
// pedaco do valor, nem tamanho. E o que a tela deve usar para os campos de
// segredo.
//
// NAO substitui a migracao para $secrets: o valor continua em settings para os
// hooks que ainda o leem. Ela existe para a TELA parar de transportar segredo,
// que e um risco independente (sessao capturada, print, extensao).
//
// Quem pode chamar: admin. JSVM: tudo inline.
routerAdd(
  'POST',
  '/backend/v1/settings/segredos/estado',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    // Lista explicita dos campos que sao SEGREDO. Se um dia entrar campo novo
    // com chave, ele entra aqui — e o nome tem que casar com o de settings.
    const campos = [
      'openai_api_key',
      'zapi_token',
      'zapi_client_token',
      'mp_access_token',
      'mp_webhook_secret',
      'webhook_secret',
      'dfe_worker_token',
      'stock_api_token',
      'vehicle_api_token',
      'pix_key',
    ]

    // Nomes das variaveis de ambiente que, se existirem, passam a mandar no
    // lugar do campo (transicao para $secrets). Serve para a tela avisar
    // "esta no cofre" e o dono saber que o campo pode ficar vazio.
    const cofre = {
      openai_api_key: 'OPENAI_API_KEY',
      zapi_token: 'ZAPI_TOKEN',
      zapi_client_token: 'ZAPI_CLIENT_TOKEN',
      mp_access_token: 'MP_ACCESS_TOKEN',
      mp_webhook_secret: 'MP_WEBHOOK_SECRET',
      webhook_secret: 'WHATSAPP_WEBHOOK_SECRET',
    }

    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {
      st = null
    }
    if (!st) return e.json(500, { ok: false, error: 'settings vazio' })

    const estado = {}
    for (let i = 0; i < campos.length; i++) {
      const k = campos[i]
      let noBanco = false
      try {
        noBanco = String(st.getString(k) || '').trim().length > 0
      } catch (_) {
        noBanco = false
      }
      let noCofre = false
      const envName = cofre[k]
      if (envName) {
        try {
          noCofre = String($secrets.get(envName) || '').trim().length > 0
        } catch (_) {
          noCofre = false
        }
      }
      estado[k] = {
        // "configurado" = o sistema consegue usar a chave hoje, de onde quer que ela venha
        configurado: noCofre || noBanco,
        no_cofre: noCofre,
        no_banco: noBanco,
        variavel: envName || '',
      }
    }

    return e.json(200, { ok: true, segredos: estado })
  },
  $apis.requireAuth(),
)
