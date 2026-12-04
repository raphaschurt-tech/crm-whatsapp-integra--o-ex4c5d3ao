/// <reference path="../pb_data/types.d.ts" />
// 0207 — Corrige o índice de order_items que travaria linha de serviço
//
// MEDIDO (04/12, ao ler o esquema depois da 0206): `order_items` tem
//   CREATE UNIQUE INDEX idx_order_items_order_product ON order_items (order_id, product_id)
//
// Agora que a OS aceita SERVIÇO (0206), a linha de serviço não tem produto.
// No PocketBase, relação vazia é gravada como string vazia, não NULL — então
// DUAS linhas de serviço na mesma OS colidiriam no índice único
// (order_id, '') e a segunda daria erro 400 na cara do Raphael.
//
// Mesmo para produto, o único por (OS, produto) impede uma segunda linha do
// mesmo SKU — o que pode acontecer legítimo numa OS (ex.: peça trocada em
// serviços diferentes). Quem controla duplicata é a tela, não o banco.
migrate(
  (app) => {
    let col = null
    try {
      col = app.findCollectionByNameOrId('order_items')
    } catch (_) {
      return
    }

    const atual = col.indexes || []
    const novo = []
    let tinhaUnico = false
    for (let i = 0; i < atual.length; i++) {
      const sql = String(atual[i] || '')
      if (sql.indexOf('idx_order_items_order_product') !== -1) {
        tinhaUnico = true
        // mantém o índice, mas NÃO único: serve para busca e não bloqueia nada
        novo.push(
          'CREATE INDEX idx_order_items_order_product ON order_items (order_id, product_id)',
        )
      } else {
        novo.push(sql)
      }
    }
    if (!tinhaUnico) {
      novo.push('CREATE INDEX idx_order_items_order_product ON order_items (order_id, product_id)')
    }
    // índice por tipo, para a OS separar produto de serviço rápido
    let temTipo = false
    for (let j = 0; j < novo.length; j++) {
      if (novo[j].indexOf('idx_order_items_type') !== -1) temTipo = true
    }
    if (!temTipo) {
      novo.push('CREATE INDEX idx_order_items_type ON order_items (order_id, item_type)')
    }

    col.indexes = novo
    app.save(col)
    console.log('[0207] indice unico de order_items removido (servico pode repetir)')
  },
  (app) => {},
)
