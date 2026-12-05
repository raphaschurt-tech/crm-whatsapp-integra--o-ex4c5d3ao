/// <reference path="../pb_data/types.d.ts" />
// 0209 — HISTÓRICO DE ESTOQUE (Passo 2 do plano)
//
// PEDIDO (voz 04/12 19:49): "quando for buscar o produto que tiver reservado,
// tem que aparecer que tem estoque, porém tá reservado para OS tal."
//
// O QUE FALTAVA: o CRM só tinha `products.stock_quantity` (quanto tem) e
// `products.reserved_quantity` (quanto está reservado) — dois números soltos.
// Não existia NENHUM histórico: não dava para saber quem reservou, quando,
// por qual OS, nem o que saiu e por quê. Sem isso, "reservado" é um número
// cego e não há como mostrar "reservado 2 un. (OS 1234)".
//
// Esta coleção é o livro-caixa do estoque. Cada linha é UM movimento:
//
//   entrada    +q   compra recebida, devolução de cliente, ajuste de entrada
//   saida      -q   venda faturada, perda, uso interno
//   reserva    (bloqueia)  OS aberta — não mexe em stock_quantity
//   liberacao  (desbloqueia) OS cancelada
//   baixa      (consome)  OS faturada — aqui sim diminui stock_quantity
//   ajuste     ±q   inventário/contagem
//
// O saldo de verdade continua em `products.stock_quantity` (é o que a tela e o
// SOU.IS usam); `products.reserved_quantity` continua sendo o total reservado
// para leitura rápida. O histórico é a fonte para explicar os dois.
migrate(
  (app) => {
    let existe = null
    try {
      existe = app.findCollectionByNameOrId('stock_movements')
    } catch (_) {
      existe = null
    }
    if (existe) return

    const prod = app.findCollectionByNameOrId('products')

    const col = new Collection({
      name: 'stock_movements',
      type: 'base',
      // só quem está logado lê e escreve; o robô e os hooks usam o superusuário
      listRule: "@request.auth.id != ''",
      viewRule: "@request.auth.id != ''",
      createRule: "@request.auth.id != ''",
      updateRule: "@request.auth.id != ''",
      deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
      fields: [
        {
          name: 'product_id',
          type: 'relation',
          required: true,
          collectionId: prod.id,
          cascadeDelete: false,
          maxSelect: 1,
        },
        // tipo do movimento
        {
          name: 'type',
          type: 'select',
          required: true,
          maxSelect: 1,
          values: ['entrada', 'saida', 'reserva', 'liberacao', 'baixa', 'ajuste'],
        },
        // quantidade SEMPRE positiva: o sinal vem do tipo, não do número.
        // Isso evita o clássico "-5 de saída" que vira +5 na soma.
        { name: 'quantity', type: 'number', required: true, min: 0 },
        { name: 'sku', type: 'text', required: false },
        { name: 'product_name', type: 'text', required: false },
        // de onde veio: os, compra, manual, nfe, inventario
        {
          name: 'origin',
          type: 'select',
          required: false,
          maxSelect: 1,
          values: ['os', 'compra', 'manual', 'nfe', 'inventario', 'devolucao'],
        },
        // referência livre (código da OS, número da nota, id da compra)
        { name: 'reference', type: 'text', required: false },
        { name: 'order_code', type: 'text', required: false },
        { name: 'notes', type: 'text', required: false, max: 1000 },
        // saldo depois do movimento — é o que torna o histórico auditável
        { name: 'balance_after', type: 'number', required: false },
        { name: 'created', type: 'autodate', onCreate: true, onUpdate: false },
      ],
      indexes: [
        'CREATE INDEX idx_sm_product ON stock_movements (product_id)',
        'CREATE INDEX idx_sm_type ON stock_movements (type)',
        'CREATE INDEX idx_sm_reference ON stock_movements (reference)',
        'CREATE INDEX idx_sm_created ON stock_movements (created DESC)',
      ],
    })
    app.save(col)
    console.log('[0209] colecao stock_movements criada')
  },
  (app) => {
    // não desfaz: o histórico é dado
  },
)
