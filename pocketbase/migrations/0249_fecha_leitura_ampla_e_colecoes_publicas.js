migrate(
  (app) => {
    // 0249 — FECHA A LEITURA/ESCRITA AMPLA DE DADOS SENSIVEIS. Aprovado pelo
    // Raphael em 22/12/2026 ("Pode aplicar a 0249").
    //
    // Contexto: depois da 0248 (que fechou o cadastro de usuario e a troca de
    // papel), o que sobra e o que qualquer usuario LOGADO ainda conseguia:
    //
    //   - ler as conversas do WhatsApp (chat_summaries, webhook_received,
    //     message_processing)
    //   - ler e CRIAR pagamento (payments) — qualquer logado criava um payment e
    //     o orcamento virava "pago" sozinho (QuoteDetail)
    //   - ler/editar cliente e orcamento (customers, quotes, quote_items)
    //
    // E, varrendo TODAS as colecoes por HTTP sem login em 22/12, apareceram TRES
    // que estavam ABERTAS AO PUBLICO (regras vazias = todo mundo):
    //
    //   - whatsapp_read_states (485 registros: telefone + data da ultima leitura)
    //   - whatsapp_lid_maps    (618 registros: lid do WhatsApp + telefone)
    //   - services             (12 servicos, com preco e custo)
    //
    // O que passa a valer: so ADMIN le e escreve nessas colecoes.
    //
    // O que NAO quebra (conferido antes de escrever):
    //   - o link publico do orcamento (/orcamento/{token}) NAO usa a colecao
    //     `quotes` — usa a rota do backend /backend/v1/quotes/public/ler/{token}
    //     (quotes_public_read.js), que roda como superusuario. Foi provado na
    //     migration 0228 (a 0225 tentou fechar quotes.view e derrubou a TELA do
    //     CRM, que le por ID; a 0228 voltou ao logado e o link continuou vivo).
    //   - os agentes hospedados Almoxarifado e Financeiro rodam com
    //     act_as: admin (conferido em skip_cloud_describe_agent) — nao dependem
    //     dessas regras.
    //   - todos os hooks ($app.*) rodam como superusuario.
    //
    // Nenhum campo, dado ou tela muda. So a permissao.
    const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    const fechar = (nome) => {
      const col = app.findCollectionByNameOrId(nome)
      col.listRule = soAdmin
      col.viewRule = soAdmin
      col.createRule = soAdmin
      col.updateRule = soAdmin
      col.deleteRule = soAdmin
      app.save(col)
    }

    // 1) conversa do WhatsApp
    fechar('chat_summaries')
    fechar('webhook_received')
    fechar('message_processing')

    // 2) pagamento: nao da mais para qualquer logado criar "pago"
    fechar('payments')

    // 3) cadastro e orcamento (o link publico continua pela rota, nao pela colecao)
    fechar('customers')
    fechar('quotes')
    fechar('quote_items')

    // 4) as tres que estavam abertas ao publico sem login nenhum
    fechar('whatsapp_read_states')
    fechar('whatsapp_lid_maps')
    fechar('services')
  },
  (app) => {
    // Volta exatamente ao estado anterior a 0249.
    const logado = "@request.auth.id != ''"
    const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"
    const apagar = "@request.auth.id != '' && @request.auth.role = 'admin'"

    const restaurar = (nome, list, view, create, update) => {
      const col = app.findCollectionByNameOrId(nome)
      col.listRule = list
      col.viewRule = view
      col.createRule = create
      col.updateRule = update
      col.deleteRule = apagar
      app.save(col)
    }

    restaurar('chat_summaries', logado, logado, logado, logado)
    restaurar('webhook_received', logado, logado, logado, logado)
    // message_processing tinha createRule = null (nula de proposito)
    const mp = app.findCollectionByNameOrId('message_processing')
    mp.listRule = logado
    mp.viewRule = logado
    mp.createRule = null
    mp.updateRule = logado
    mp.deleteRule = apagar
    app.save(mp)

    restaurar('payments', logado, logado, logado, logado)
    restaurar('customers', logado, logado, logado, logado)
    restaurar('quotes', logado, logado, logado, logado)
    restaurar('quote_items', logado, logado, logado, logado)

    // as tres que estavam publicas: regras vazias
    const vazias = (nome) => {
      const col = app.findCollectionByNameOrId(nome)
      col.listRule = ''
      col.viewRule = ''
      col.createRule = ''
      col.updateRule = ''
      col.deleteRule = ''
      app.save(col)
    }
    vazias('whatsapp_read_states')
    vazias('whatsapp_lid_maps')
    vazias('services')
  },
)
