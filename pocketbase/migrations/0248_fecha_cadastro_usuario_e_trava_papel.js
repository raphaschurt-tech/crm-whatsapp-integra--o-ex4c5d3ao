migrate(
  (app) => {
    // 0248 — FECHA O CADASTRO PUBLICO DE USUARIO E TRAVA A TROCA DE PAPEL.
    //
    // Achado no diagnostico de 22/12/2026 (Financeiro), confirmado pela Harmonia
    // e aprovado pelo Raphael:
    //
    //   1) users.createRule = "@request.auth.role = 'admin' || @request.auth.id = ''"
    //      O trecho "@request.auth.id = ''" deixava QUALQUER PESSOA, sem login,
    //      criar um usuario. Testado: POST anonimo passava pela regra (voltava 400
    //      de validacao de senha, nunca 401). Como as outras colecoes liberam
    //      leitura para "@request.auth.id != ''", o usuario criado assim ja
    //      enxergava clientes, orcamentos, conversas e pagamentos.
    //
    //   2) users.updateRule = "id = @request.auth.id || @request.auth.role = 'admin'"
    //      O proprio usuario podia editar o campo `role` do seu registro e virar
    //      admin — e com isso ver settings (chave OpenAI, token Z-API, chave Pix)
    //      e o financeiro inteiro.
    //
    // O que passa a valer:
    //   - createRule: so admin cria usuario.
    //   - updateRule: o proprio usuario continua editando nome/telefone, mas o
    //     campo `role` NAO pode mudar (`@request.body.role:changed = false` —
    //     falso tambem quando o cliente reenvia o registro inteiro, o que a tela
    //     UserList faz; so bloqueia se o papel mudar de verdade).
    //
    // Nada disputa com a Harmonia (ela nao tem nada em voo; migrations ate 0247).
    // Nenhum campo, dado ou tela muda. So a permissao.
    const users = app.findCollectionByNameOrId('_pb_users_auth_')
    users.createRule = "@request.auth.role = 'admin'"
    users.updateRule =
      "(id = @request.auth.id && @request.body.role:changed = false) || @request.auth.role = 'admin'"
    app.save(users)
  },
  (app) => {
    // Volta a regra exatamente como estava antes da 0248.
    const users = app.findCollectionByNameOrId('_pb_users_auth_')
    users.createRule = "@request.auth.role = 'admin' || @request.auth.id = ''"
    users.updateRule = "id = @request.auth.id || @request.auth.role = 'admin'"
    app.save(users)
  },
)
