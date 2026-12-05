/// <reference path="../pb_data/types.d.ts" />
// 0222 — Auditoria de localizacao por leitura de codigo de barras
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "vou precisar que crie um campo de auditoria dos produtos, onde vou digitando
//    os codigos da localizacao especifica para saber se esta sobrando produto, ou
//    faltando, ou fora da localizacao. Coleciono a localizacao e bipo todos os
//    codigos de barras do fornecedor ou SKU RPA, mudo para a proxima localizacao
//    e segue. No final imprime relatorio onde esta fora, ou nao tem localizacao,
//    ou falta ou sobra."
//
// Como funciona:
//   1. Abre uma sessao de auditoria (uma por rodada de conferencia).
//   2. Digita/bipa a LOCALIZACAO (ex.: A-01-2). O sistema passa a contar tudo que
//      for bipado como pertencente aquela localizacao.
//   3. Bipa o codigo de barras (do fornecedor, do SKU RPA, ou o codigo original).
//      Cada bipe e um registro; produto repetido soma quantidade.
//   4. Muda para a proxima localizacao e continua.
//   5. Fecha a sessao -> relatorio compara o que foi encontrado com o que o
//      cadastro diz que deveria estar em cada localizacao.
//
// O relatorio responde exatamente as quatro perguntas dele:
//   FORA      — bipado numa localizacao diferente da cadastrada no produto
//   SEM LOCAL — produto que nao tem location_1/2/3 preenchido no cadastro
//   FALTA     — o cadastro diz que tem N ali, e foram bipados menos que N
//   SOBRA     — foram bipados mais que o cadastro diz
//
// E deixa pronta a entrada de estoque automatica pela nota, PAUSADA: a chave
// settings.stock_auto_entry_enabled nasce false, e so liga quando ele migrar
// 100% do SOU.IS (pedido dele de 05/12: "por enquanto, vamos manter como ta").
migrate(
  (app) => {
    // ------------------------------------------- 1. sessao de auditoria
    try {
      const existente = app.findCollectionByNameOrId('stock_audit_sessions')
      if (existente) {
        console.log('[0222] stock_audit_sessions ja existe')
      }
    } catch (_) {
      try {
        const col = new Collection({
          name: 'stock_audit_sessions',
          type: 'base',
          fields: [
            { name: 'code', type: 'text', required: true, max: 40 },
            {
              name: 'status',
              type: 'select',
              required: true,
              maxSelect: 1,
              values: ['aberta', 'fechada', 'cancelada'],
            },
            { name: 'started_at', type: 'date', required: false },
            { name: 'closed_at', type: 'date', required: false },
            { name: 'notes', type: 'text', required: false, max: 2000 },
            { name: 'locations_count', type: 'number', required: false, min: 0 },
            { name: 'scans_count', type: 'number', required: false, min: 0 },
            { name: 'items_count', type: 'number', required: false, min: 0 },
            { name: 'falta_count', type: 'number', required: false, min: 0 },
            { name: 'sobra_count', type: 'number', required: false, min: 0 },
            { name: 'fora_count', type: 'number', required: false, min: 0 },
            { name: 'sem_local_count', type: 'number', required: false, min: 0 },
            {
              name: 'created_by',
              type: 'relation',
              required: false,
              maxSelect: 1,
              collectionId: '_pb_users_auth_',
            },
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
            { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
          ],
          listRule: "@request.auth.id != ''",
          viewRule: "@request.auth.id != ''",
          createRule: "@request.auth.id != ''",
          updateRule: "@request.auth.id != ''",
          deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
          indexes: ['CREATE UNIQUE INDEX idx_audit_code ON stock_audit_sessions (code)'],
        })
        app.save(col)
        console.log('[0222] stock_audit_sessions criada')
      } catch (e) {
        console.log('[0222] stock_audit_sessions ERRO: ' + String(e))
      }
    }

    // ------------------------------------------- 2. cada bipe
    try {
      app.findCollectionByNameOrId('stock_audit_scans')
      console.log('[0222] stock_audit_scans ja existe')
    } catch (_) {
      try {
        const col = new Collection({
          name: 'stock_audit_scans',
          type: 'base',
          fields: [
            { name: 'session', type: 'relation', required: true, maxSelect: 1, collectionId: '' },
            { name: 'location', type: 'text', required: true, max: 40 },
            { name: 'scanned_code', type: 'text', required: true, max: 60 },
            {
              name: 'code_kind',
              type: 'select',
              required: false,
              maxSelect: 1,
              values: ['sku', 'barcode', 'fornecedor', 'original', 'manual'],
            },
            { name: 'product', type: 'relation', required: false, maxSelect: 1, collectionId: '' },
            { name: 'sku', type: 'text', required: false, max: 40 },
            { name: 'product_name', type: 'text', required: false, max: 300 },
            { name: 'quantity', type: 'number', required: false, min: 0 },
            { name: 'product_locations', type: 'text', required: false, max: 200 },
            {
              name: 'situation',
              type: 'select',
              required: false,
              maxSelect: 1,
              values: ['ok', 'fora', 'sem_local', 'nao_encontrado'],
            },
            { name: 'found', type: 'bool', required: false },
            { name: 'notes', type: 'text', required: false, max: 500 },
            {
              name: 'created_by',
              type: 'relation',
              required: false,
              maxSelect: 1,
              collectionId: '_pb_users_auth_',
            },
            { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          ],
          listRule: "@request.auth.id != ''",
          viewRule: "@request.auth.id != ''",
          createRule: "@request.auth.id != ''",
          updateRule: "@request.auth.id != ''",
          deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
          indexes: [
            'CREATE INDEX idx_scan_session ON stock_audit_scans (session)',
            'CREATE INDEX idx_scan_session_loc ON stock_audit_scans (session, location)',
            'CREATE INDEX idx_scan_code ON stock_audit_scans (scanned_code)',
          ],
        })
        // As relacoes so podem ser ligadas depois que a colecao existe.
        try {
          const sess = app.findCollectionByNameOrId('stock_audit_sessions')
          const prods = app.findCollectionByNameOrId('products')
          const fSess = col.fields.getByName('session')
          if (fSess) fSess.collectionId = sess.id
          const fProd = col.fields.getByName('product')
          if (fProd) fProd.collectionId = prods.id
        } catch (_) {}
        app.save(col)
        console.log('[0222] stock_audit_scans criada')
      } catch (e) {
        console.log('[0222] stock_audit_scans ERRO: ' + String(e))
      }
    }

    // ------------------------------------------- 3. chave da entrada de estoque
    try {
      const st = app.findCollectionByNameOrId('settings')
      if (!st.fields.getByName('stock_auto_entry_enabled')) {
        st.fields.add(new BoolField({ name: 'stock_auto_entry_enabled', required: false }))
      }
      app.save(st)
      const cfg = app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
      if (cfg && cfg.length > 0) {
        // Nasce DESLIGADA: ele ainda movimenta o SOU.IS.
        cfg[0].set('stock_auto_entry_enabled', false)
        app.save(cfg[0])
      }
      console.log('[0222] settings.stock_auto_entry_enabled = false (pausada)')
    } catch (e) {
      console.log('[0222] settings ERRO: ' + String(e))
    }
  },
  (app) => {
    try {
      app.delete(app.findCollectionByNameOrId('stock_audit_scans'))
    } catch (e) {}
    try {
      app.delete(app.findCollectionByNameOrId('stock_audit_sessions'))
    } catch (e) {}
  },
)
