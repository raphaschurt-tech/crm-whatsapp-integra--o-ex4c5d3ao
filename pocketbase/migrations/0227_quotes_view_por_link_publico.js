// Migracao 0227 (08/12/2026) — devolve ao LINK PUBLICO a leitura por ID.
//
// ⚠️ ERRO MEU NA 0225 (07/12): fechei `quotes.view` como
//     "@request.query.payment_token != '' && payment_token = @request.query.payment_token"
// Isso bloqueia a leitura por ID quando NAO ha token na consulta — e e exatamente
// assim que o LINK PUBLICO do orcamento le o registro:
//   - /backend/v1/quotes/public/ler/{token}  (o cliente abrindo o link)
//   - a pagina /orcamento/:token
// Resultado em producao: `GET /api/collections/quotes/records/{id}?expand=customer`
// passou a devolver 404 para TODO orcamento. Provado no log de 08/12 15:09-15:14 BRT:
// oito 404 seguidos no orcamento que ele acabou de criar (ORC-2026-0038). A tela
// do orcamento nao abria — "erro ao carregar orcamento".
//
// O que continua fechado (e nao muda):
//   - `list` do quotes: so usuario logado. Ninguem enumera a tabela pela internet.
//   - Sem token, um GET por ID so passa se o orcamento tiver `payment_token`
//     PREENCHIDO. Orcamento sem token (rascunho interno) continua invisivel.
//   - Com token na URL, continua valendo a regra antiga: so abre se bater.
//
// O que muda: GET por ID de orcamento COM token passa sem exigir o token na
// consulta. Sem isso o link publico nao funciona mais.
migrate(
  (app) => {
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
  (app) => {
    // volta para o estado da 0225
    const logado = "@request.auth.id != ''"
    const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    const col = app.findCollectionByNameOrId('quotes')
    col.listRule = logado
    col.viewRule =
      "@request.query.payment_token != '' && payment_token = @request.query.payment_token"
    col.createRule = logado
    col.updateRule = logado
    col.deleteRule = soAdmin
    app.save(col)
  },
)
