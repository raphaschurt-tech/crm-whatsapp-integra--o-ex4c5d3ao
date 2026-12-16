/// <reference path="../pb_data/types.d.ts" />
// 0237 — Miniatura de produto que NAO corta a peca
//
// PEDIDO DO RAPHAEL (16/12/2026, foto do SKU 9366 na tela):
//   "o sku 9366 esta com a imagem desenquadrada e tem outra que estao tambem"
//
// CAUSA PROVADA: o campo products.images so tinha a miniatura "400x400".
// No PocketBase, um thumb quadrado SEM sufixo e gerado com imaging.Fill —
// ele RECORTA a imagem no centro para caber no quadrado. A foto do 9366 e
// 1045x447 (deitada), entao as laterais da peca eram ceifadas.
// Conferido comparando o thumb servido com um crop central feito a mao:
// diferenca media 0.3 (identico). O mesmo teste com "ajustar sem cortar"
// deu 35.3, provando que o servido era o recortado.
//
// CORRECAO: acrescentar as miniaturas com sufixo "f" (fit inside viewbox,
// without cropping) — formato documentado do PocketBase. A tela passa a
// pedir 600x600f / 400x400f em vez de 400x400.
//
// Os thumbs antigos ficam: nada que ja aponta para 400x400 quebra.

migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('products')
    const campo = col.fields.getByName('images')
    if (!campo) return
    campo.thumbs = ['400x400', '400x400f', '600x600f']
    app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('products')
      const campo = col.fields.getByName('images')
      if (!campo) return
      campo.thumbs = ['400x400']
      app.save(col)
    } catch (_) {}
  },
)
