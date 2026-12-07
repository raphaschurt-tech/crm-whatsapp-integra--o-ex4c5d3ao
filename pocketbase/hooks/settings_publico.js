// Rota: POST /backend/v1/settings/publico
//
// Por que existe (07/12/2026): a colecao `settings` passou a ser somente do
// admin (tem chave da OpenAI, token da Z-API, chave Pix). Mas as TELAS precisam
// de uma parte dela para funcionar: formas de pagamento, tabela de taxas do
// cartao, limites de boleto, horario, endereco, mensagens prontas da IA.
//
// Esta rota devolve SO esses campos, com lista branca explicita — nunca
// openai_api_key, zapi_token, zapi_client_token, stock_api_token,
// dfe_worker_token, webhook_secret, pix_key nem vehicle_api_token.
routerAdd('POST', '/backend/v1/settings/publico', (e) => {
  let st = null
  try {
    const r = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    if (r && r.length > 0) st = r[0]
  } catch (_) {
    st = null
  }
  if (!st) return e.json(200, { ok: true, settings: {} })

  // lista branca: o que a tela usa e NAO e segredo
  const permitidos = [
    'company_name',
    'company_cnpj',
    'company_address',
    'company_phone',
    'company_email',
    'business_hours',
    'payment_methods',
    'ai_payment_methods',
    'card_fee_table',
    'boleto_terms',
    'boleto_limit_7d',
    'boleto_limit_14d',
    'ai_open_to_all',
    'ai_model',
    'ai_excluded_skus',
    'allowed_families',
    'payment_link_template',
    'inscricao_municipal',
    'codigo_servico',
    'stock_auto_entry_enabled',
    'welcome_message',
    'off_hours_message',
    'lunch_message',
    'address',
    'hours',
  ]

  const saida = {}
  for (let i = 0; i < permitidos.length; i++) {
    const k = permitidos[i]
    try {
      const v = st.get(k)
      if (v !== undefined && v !== null && String(v) !== '') saida[k] = v
    } catch (_) {}
  }

  // nunca devolver nada sensivel, mesmo se estiver na lista por engano
  const proibidos = [
    'openai_api_key',
    'zapi_token',
    'zapi_client_token',
    'zapi_instance_id',
    'stock_api_token',
    'dfe_worker_token',
    'webhook_secret',
    'pix_key',
    'vehicle_api_token',
  ]
  for (let i = 0; i < proibidos.length; i++) {
    if (saida[proibidos[i]] !== undefined) delete saida[proibidos[i]]
  }

  // ADMIN: a tela de Configuracoes precisa da tabela inteira (inclusive chave e
  // token). Ele decide o que mostrar; o colaborador NAO entra. Por isso: para
  // admin, devolve todos os campos; para qualquer outro, so a lista branca.
  const auth = e.auth
  const ehAdmin = Boolean(auth && String(auth.getString('role') || '') === 'admin')
  if (ehAdmin) {
    const completo = {}
    try {
      const campos = st.collection().fields
      for (let i = 0; i < campos.length; i++) {
        const nome = campos[i].name
        if (nome === 'id' || nome === 'created' || nome === 'updated') continue
        try {
          const v = st.get(nome)
          if (v !== undefined) completo[nome] = v
        } catch (_) {}
      }
    } catch (_) {}
    completo.id = st.id
    return e.json(200, { ok: true, admin: true, settings: completo })
  }

  return e.json(200, { ok: true, admin: false, settings: saida })
})
