/// <reference path="../pb_data/types.d.ts" />
// 0243 — ENTRADA DE ESTOQUE: sessão + itens bipados
//
// PEDIDO (voz 22/12/2026): "aí eu acho que tinha que abrir uma aba de entrada
// de estoque, né? Eu acho que não existe isso lá." E o fluxo que ele descreveu:
//
//   "eu seleciono nota recebida ou OS sem nota. Ou eu bipo, ou eu digito o
//    código do fornecedor e quantidade. E se eu bipar duas vezes o mesmo, soma
//    a quantidade. E se eu bipar um outro, abre um próximo produto. Conforme eu
//    vou pegando, eu vou bipando e vou pondo do lado. (...) No final eu clico
//    salvar. Aí grava. E aí acrescenta agora da etiqueta."
//
// Ele também quer, no fim: relatório com quantidade e LOCALIZAÇÃO (onde guardar),
// aviso do que já está reservado por OS (não vai para prateleira, vai para
// entrega), e impressão de etiqueta com quantidade por SKU.
//
// Nada de lançamento automático: quem manda é ele, clicando em salvar.
migrate(
  (app) => {
    let existe = null
    try {
      existe = app.findCollectionByNameOrId('stock_entry_sessions')
    } catch (_) {
      existe = null
    }
    if (!existe) {
      const prod = app.findCollectionByNameOrId('products')
      const col = new Collection({
        name: 'stock_entry_sessions',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != ''",
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
        fields: [
          { name: 'code', type: 'text', required: false },
          // de onde vem a entrada: nota recebida ou OS sem nota
          {
            name: 'origin',
            type: 'select',
            required: false,
            maxSelect: 1,
            values: ['nota', 'os'],
          },
          // referência livre: número da nota, número da OS, fornecedor
          { name: 'reference', type: 'text', required: false, max: 120 },
          { name: 'supplier', type: 'text', required: false, max: 160 },
          {
            name: 'status',
            type: 'select',
            required: false,
            maxSelect: 1,
            values: ['aberta', 'finalizada', 'cancelada'],
          },
          { name: 'items_count', type: 'number', required: false },
          { name: 'total_quantity', type: 'number', required: false },
          { name: 'notes', type: 'text', required: false, max: 2000 },
          { name: 'created_by', type: 'text', required: false },
          { name: 'finished_at', type: 'date', required: false },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE INDEX idx_ses_code ON stock_entry_sessions (code)',
          'CREATE INDEX idx_ses_status ON stock_entry_sessions (status)',
        ],
      })
      app.save(col)
      console.log('[0243] colecao stock_entry_sessions criada')
    }

    let existeItens = null
    try {
      existeItens = app.findCollectionByNameOrId('stock_entry_items')
    } catch (_) {
      existeItens = null
    }
    if (!existeItens) {
      const prod = app.findCollectionByNameOrId('products')
      const sess = app.findCollectionByNameOrId('stock_entry_sessions')
      const colIt = new Collection({
        name: 'stock_entry_items',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != ''",
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != ''",
        fields: [
          {
            name: 'session',
            type: 'relation',
            required: true,
            collectionId: sess.id,
            cascadeDelete: false,
            maxSelect: 1,
          },
          {
            name: 'product',
            type: 'relation',
            required: false,
            collectionId: prod.id,
            cascadeDelete: false,
            maxSelect: 1,
          },
          { name: 'sku', type: 'text', required: false },
          { name: 'product_name', type: 'text', required: false, max: 300 },
          // o código que ele bipou/digitou (pode ser SKU, código do fornecedor,
          // código de barras ou original) — guardar para auditar depois
          { name: 'code_read', type: 'text', required: false, max: 120 },
          { name: 'quantity', type: 'number', required: true, min: 0 },
          { name: 'unit_cost', type: 'number', required: false },
          { name: 'location', type: 'text', required: false, max: 60 },
          // quantas etiquetas ele quer imprimir deste SKU (ele digita)
          { name: 'labels', type: 'number', required: false },
          { name: 'reserved_for', type: 'text', required: false, max: 200 },
          { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE INDEX idx_it_session ON stock_entry_items (session)',
          'CREATE INDEX idx_it_product ON stock_entry_items (product)',
        ],
      })
      app.save(colIt)
      console.log('[0243] colecao stock_entry_items criada')
    }
  },
  (app) => {
    // não desfaz: é dado de trabalho
  },
)
