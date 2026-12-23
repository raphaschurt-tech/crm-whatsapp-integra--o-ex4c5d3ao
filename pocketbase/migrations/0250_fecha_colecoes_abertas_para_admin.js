migrate(
  (app) => {
    // 0250 — FECHA AS COLECOES QUE AINDA ACEITAVAM "QUALQUER USUARIO LOGADO".
    // Aprovado pelo Raphael em 22/12/2026 ("Prepara a migration 0250 fechando
    // as colecoes abertas a qualquer logado para admin-only").
    //
    // Contexto: a 0248 fechou o cadastro de usuario e a troca de papel; a 0249
    // fechou conversa do WhatsApp, pagamento, cliente, orcamento e as tres
    // colecoes que estavam abertas ao publico. O que sobrou sao as colecoes
    // com a regra "@request.auth.id != ''" (qualquer usuario logado le e, quase
    // sempre, cria/edita). Hoje o unico login e o do dono (admin), entao o
    // buraco so abre no dia em que existir outro usuario logado.
    //
    // VARREDURA COMPLETA das 51 colecoes em 22/12/2026 deu 23 abertas
    // (na primeira contagem eu tinha dito 16 — faltavam 7 de estoque/pecas):
    //
    //   vendas ....... orders, order_items, mp_orders, fee_audits
    //   pessoas ...... rh_documentos, customer_documents
    //   fiscal ....... fiscal_queue
    //   estoque ...... products, stock_movements, purchase_requests,
    //                  production_orders, stock_audit_sessions,
    //                  stock_audit_scans, item_families, product_compositions,
    //                  stock_entry_sessions, stock_entry_items,
    //                  stock_shelf_columns, holidays, mp_terminals
    //   whatsapp ..... chat_control, scheduled_messages, escalation_outbox
    //
    // O que passa a valer nestas 23: so ADMIN le e escreve.
    //
    // O que NAO quebra (conferido antes de escrever):
    //   - o link publico do orcamento (/orcamento/{token}) le pelo backend
    //     /backend/v1/quotes/public/ler/{token} (quotes_public_read.js), que
    //     roda como superusuario e nao usa a regra de colecao;
    //   - todo hook ($app.*) e os agentes hospedados (act_as: admin) rodam
    //     como superusuario;
    //   - o dono e admin, entao a tela do CRM continua igual para ele.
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

    // 1) vendas e pagamentos
    fechar('orders')
    fechar('order_items')
    fechar('mp_orders')
    fechar('fee_audits')

    // 2) pessoal e documentos
    fechar('rh_documentos')
    fechar('customer_documents')

    // 3) fiscal
    fechar('fiscal_queue')

    // 4) estoque, compras, producao e catalogo (products tem preco e custo)
    fechar('products')
    fechar('stock_movements')
    fechar('purchase_requests')
    fechar('production_orders')
    fechar('stock_audit_sessions')
    fechar('stock_audit_scans')
    fechar('item_families')
    fechar('product_compositions')
    fechar('stock_entry_sessions')
    fechar('stock_entry_items')
    fechar('stock_shelf_columns')
    fechar('holidays')
    fechar('mp_terminals')

    // 5) automacao do WhatsApp
    fechar('chat_control')
    fechar('scheduled_messages')
    fechar('escalation_outbox')
  },
  (app) => {
    // Volta exatamente ao estado anterior a 0250 (regra por regra, como estava
    // em producao em 22/12/2026). "logado" = "@request.auth.id != ''".
    const logado = "@request.auth.id != ''"
    const logadoAspasDuplas = '@request.auth.id != ""'
    const soAdmin = "@request.auth.id != '' && @request.auth.role = 'admin'"

    const restaurar = (nome, list, view, create, update, del) => {
      const col = app.findCollectionByNameOrId(nome)
      col.listRule = list
      col.viewRule = view
      col.createRule = create
      col.updateRule = update
      col.deleteRule = del
      app.save(col)
    }

    // regra "logado" nas cinco
    restaurar('orders', logado, logado, logado, logado, logado)
    restaurar('order_items', logado, logado, logado, logado, logado)
    restaurar('rh_documentos', logado, logado, logado, logado, logado)
    restaurar('purchase_requests', logado, logado, logado, logado, logado)
    restaurar('production_orders', logado, logado, logado, logado, logado)
    restaurar('escalation_outbox', logado, logado, logado, logado, logado)
    restaurar('item_families', logado, logado, logado, logado, logado)
    restaurar('product_compositions', logado, logado, logado, logado, logado)
    restaurar('holidays', logado, logado, logado, logado, logado)
    restaurar('stock_entry_items', logado, logado, logado, logado, logado)

    // "logado" em quatro e admin no delete
    restaurar('customer_documents', logado, logado, logado, logado, soAdmin)
    restaurar('fiscal_queue', logado, logado, logado, logado, soAdmin)
    restaurar('mp_orders', logado, logado, logado, logado, soAdmin)
    restaurar('stock_movements', logado, logado, logado, logado, soAdmin)
    restaurar('products', logado, logado, logado, logado, soAdmin)
    restaurar('stock_audit_sessions', logado, logado, logado, logado, soAdmin)
    restaurar('stock_audit_scans', logado, logado, logado, logado, soAdmin)
    restaurar('stock_entry_sessions', logado, logado, logado, logado, soAdmin)

    // fee_audits: so o create era "logado"; o resto ja era admin
    restaurar('fee_audits', soAdmin, soAdmin, logado, soAdmin, soAdmin)

    // mp_terminals: create e delete ja eram admin
    restaurar('mp_terminals', logado, logado, soAdmin, logado, soAdmin)

    // stock_shelf_columns: create, update e delete ja eram admin
    restaurar('stock_shelf_columns', logado, logado, soAdmin, soAdmin, soAdmin)

    // chat_control: as cinco usavam aspas duplas
    restaurar(
      'chat_control',
      logadoAspasDuplas,
      logadoAspasDuplas,
      logadoAspasDuplas,
      logadoAspasDuplas,
      logadoAspasDuplas,
    )

    // scheduled_messages: o create usava aspas duplas
    restaurar('scheduled_messages', logado, logado, logadoAspasDuplas, logado, logado)
  },
)
