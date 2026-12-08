// Migracao 0228 (08/12/2026) — fecha de novo a leitura publica da coleção `quotes`,
// agora SEM quebrar o link do orcamento.
//
// HISTORICO (importante para nao repetir):
//   0225 (07/12) fechou quotes.view como
//     "@request.query.payment_token != '' && payment_token = @request.query.payment_token"
//   e isso derrubou a TELA DO ORCAMENTO no CRM: ela lê por ID
//     GET /api/collections/quotes/records/{id}?expand=customer
//   que passou a devolver 404 (provado no log: oito 404 seguidos em 08/12 15:09 BRT,
//   no ORC-2026-0038 que ele tinha acabado de criar). 0227 abriu demais —
//   `payment_token != ''` liberou leitura por ID de QUALQUER orcamento a quem
//   souber o ID (provado: GET sem login devolveu o registro inteiro).
//
// O QUE É VERDADE: o cliente NUNCA lê a coleção. O link publico usa uma ROTA do
// backend — `/backend/v1/quotes/public/ler/{token}` (`quotes_public_read.js`) — e
// essa rota roda no servidor, sem depender de regra de coleção. Ou seja: quotes.view
// pode ser 100% fechado para não-autenticado e o link continua funcionando.
migrate(
  (app) => {
    const logado = "@request.auth.id != ''"
    const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    const col = app.findCollectionByNameOrId('quotes')
    col.listRule = logado
    col.viewRule = logado
    col.createRule = logado
    col.updateRule = logado
    col.deleteRule = soAdmin
    app.save(col)
  },
  (app) => {
    // volta ao estado da 0227
    const logado = "@request.auth.id != ''"
    const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    const col = app.findCollectionByNameOrId('quotes')
    col.listRule = logado
    col.viewRule = "@request.auth.id != '' || payment_token != ''"
    col.createRule = logado
    col.updateRule = logado
    col.deleteRule = soAdmin
    app.save(col)
  },
)
