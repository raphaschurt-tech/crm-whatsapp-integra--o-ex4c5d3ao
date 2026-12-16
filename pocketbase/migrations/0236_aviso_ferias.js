/// <reference path="../pb_data/types.d.ts" />
// 0236 — Imagem do aviso de recesso, enviada a todo cliente que entra em contato
//
// PEDIDO DO RAPHAEL (15/12/2026, voz, repetido duas vezes):
//   "todas as pessoas que entrarem em contato você envia a imagem das férias.
//    Com exceção ao meu número. O atendimento permanece e acrescenta a imagem."
//
// O que muda:
//   settings.aviso_ferias_imagem  arquivo (jpg) enviado pelo WhatsApp
//   settings.aviso_ferias_legenda texto que acompanha a imagem
//   settings.aviso_ferias_ate    data em que o aviso deixa de ser enviado

migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('settings')
    let mudou = false

    if (!col.fields.getByName('aviso_ferias_imagem')) {
      col.fields.add(
        new FileField({
          name: 'aviso_ferias_imagem',
          maxSelect: 1,
          maxSize: 5242880,
          mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
        }),
      )
      mudou = true
    }
    if (!col.fields.getByName('aviso_ferias_legenda')) {
      col.fields.add(new TextField({ name: 'aviso_ferias_legenda', max: 500 }))
      mudou = true
    }
    if (!col.fields.getByName('aviso_ferias_ate')) {
      col.fields.add(new DateField({ name: 'aviso_ferias_ate' }))
      mudou = true
    }

    if (mudou) app.save(col)
  },
  (app) => {
    try {
      const col = app.findCollectionByNameOrId('settings')
      const rem = ['aviso_ferias_imagem', 'aviso_ferias_legenda', 'aviso_ferias_ate']
      for (let i = 0; i < rem.length; i++) {
        if (col.fields.getByName(rem[i])) col.fields.removeByName(rem[i])
      }
      app.save(col)
    } catch (_) {}
  },
)
