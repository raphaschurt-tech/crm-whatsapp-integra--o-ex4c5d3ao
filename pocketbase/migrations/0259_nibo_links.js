// 0259 — cria a colecao nibo_links (de-para CRM <-> Nibo).
//
// A 0258 ja aplicou o resto (campos nas colecoes e em settings), mas a parte
// da colecao caiu no catch: `app.findCollectionByNameOrId` LANCA quando o nome
// nao existe, entao o "if (!app.findCollectionByNameOrId('nibo_links'))" nunca
// chegava a criar. Aqui a checagem e por try/catch.
migrate(
  (app) => {
    let existe = false
    try {
      app.findCollectionByNameOrId('nibo_links')
      existe = true
    } catch (_) {
      existe = false
    }
    if (existe) {
      console.log('[0259] nibo_links ja existe')
      return
    }
    const admin = "@request.auth.id != '' && @request.auth.role = 'admin'"
    const col = new Collection({
      name: 'nibo_links',
      type: 'base',
      listRule: admin,
      viewRule: admin,
      createRule: admin,
      updateRule: admin,
      deleteRule: admin,
      fields: [
        {
          name: 'tipo',
          type: 'select',
          maxSelect: 1,
          required: true,
          values: ['categoria', 'fornecedor', 'cliente', 'conta'],
        },
        { name: 'crm_id', type: 'text', max: 60 },
        { name: 'nibo_id', type: 'text', required: true, max: 80 },
        { name: 'nome_crm', type: 'text', max: 200 },
        { name: 'nome_nibo', type: 'text', max: 200 },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
        { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
      ],
      indexes: [
        'CREATE UNIQUE INDEX idx_nibo_links_tipo_crm ON nibo_links (tipo, crm_id)',
        'CREATE INDEX idx_nibo_links_nibo ON nibo_links (tipo, nibo_id)',
      ],
    })
    app.save(col)
    console.log('[0259] nibo_links criada')
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('nibo_links'))
    } catch (_) {}
  },
)
