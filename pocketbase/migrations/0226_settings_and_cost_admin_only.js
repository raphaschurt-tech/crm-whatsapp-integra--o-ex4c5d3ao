// Migracao 0226 (07/12/2026) — settings e custo do produto so para o ADMIN.
//
// PEDIDO DELE: "a chave OpenAI, o token... isso ja tava configurado, somente o
// ADM podia enxergar essas coisas. Entao eu acredito que esteja errado isso, ta?
// Custo de produto deixa so ADM tambem."
//
// ⚠️ Ele esta certo: hoje a colecao `settings` abre para QUALQUER usuario logado
// (a regra e '@request.auth.id != ""'), e nela vivem:
//   openai_api_key, zapi_token, zapi_client_token, stock_api_token,
//   dfe_worker_token, webhook_secret, pix_key, vehicle_api_token
// Ou seja: o colaborador 'lucas' (role=colaborador) le a chave da OpenAI e o
// token do WhatsApp da empresa. `products.cost` (e as tabelas de preco) tambem.
//
// O que muda:
//   - settings: so admin le e escreve.
//   - products: 'cost', 'price_110' e 'price_130' ficam FORA da API publica
//     (hidden) — a API nao devolve o campo para ninguem, nem logado; quem
//     precisar do custo usa a rota /backend/v1/settings/publico e as rotas de
//     relatorio do proprio CRM, que rodam com superusuario.
//
// As telas NAO quebram: o front passa a ler a configuracao nao sensivel pela
// rota /backend/v1/settings/publico (passa a existir no mesmo publish).
migrate((app) => {
  const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

  // 1) settings: chave/token/segredo so para o dono
  const st = app.findCollectionByNameOrId('settings')
  st.listRule = soAdmin
  st.viewRule = soAdmin
  st.createRule = soAdmin
  st.updateRule = soAdmin
  st.deleteRule = soAdmin
  app.save(st)

  // 2) products: custo e tabelas de preco fora da API
  const pr = app.findCollectionByNameOrId('products')
  for (const nome of ['cost', 'price_110', 'price_130']) {
    try {
      const campo = pr.fields.getByName(nome)
      if (campo) {
        campo.hidden = true
        pr.fields.add(campo)
      }
    } catch (_) {
      // campo inexistente: ignora
    }
  }
  app.save(pr)
})
