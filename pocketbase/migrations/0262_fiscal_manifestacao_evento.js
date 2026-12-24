/// <reference path="../pb_data/types.d.ts" />
// 0262 — PAINEL DE MANIFESTAÇÃO (pedido do Raphael 24/12/2026: "deixar o sistema
// pronto para manifestar a nota do fornecedor").
//
// O que já existia (0254): comando 'manifestar_nota', manifestacao_status/em/
// protocolo/detalhe. Faltava saber QUAL evento foi pedido — hoje o worker só
// implementa 210200 (confirmação). Sem isso, o painel não consegue registrar
// que a nota foi confirmada em vez de desconhecida.
//
// Acrescenta em nfe_processed:
//   - manifestacao_evento: qual evento foi enfileirado (210210/210200/210220/210240)
//   - manifestacao_tentativas: quantas vezes já foi enfileirado (trava de laço)
//
// NÃO mexe em nada existente e não desativa campo nenhum.
migrate(
  (app) => {
    const nfe = app.findCollectionByNameOrId('nfe_processed')

    if (!nfe.fields.getByName('manifestacao_evento')) {
      nfe.fields.add(
        new SelectField({
          name: 'manifestacao_evento',
          maxSelect: 1,
          values: ['210210', '210200', '210220', '210240'],
        }),
      )
    }
    if (!nfe.fields.getByName('manifestacao_tentativas')) {
      nfe.fields.add(new NumberField({ name: 'manifestacao_tentativas', min: 0 }))
    }

    app.save(nfe)
    console.log('[0262] campos de evento da manifestacao prontos')
  },
  (app) => {
    try {
      const nfe = app.findCollectionByNameOrId('nfe_processed')
      if (nfe.fields.getByName('manifestacao_evento')) {
        nfe.fields.removeByName('manifestacao_evento')
      }
      if (nfe.fields.getByName('manifestacao_tentativas')) {
        nfe.fields.removeByName('manifestacao_tentativas')
      }
      app.save(nfe)
    } catch (_) {}
  },
)
