/// <reference path="../pb_data/types.d.ts" />
// 0254 — MANIFESTAÇÃO DA NOTA DO FORNECEDOR na entrada (pedido do Raphael 23/12/2026):
//   "quando fazemos entrada com nota tem que manifestar a nota do fornecedor"
//
// Manifestação do destinatário (NT 2020.001): o destinatário confirma a operação
// (evento 210200) para a SEFAZ. É o worker DF-e, na máquina da empresa, que fala
// com a SEFAZ (tem o certificado). O CRM enfileira o comando e mostra o estado.
//
// Acrescenta:
//   - dfe_command_queue.command: valor 'manifestar_nota'
//   - nfe_processed: manifestacao_status / manifestacao_em / manifestacao_protocolo /
//     manifestacao_detalhe
migrate(
  (app) => {
    const q = app.findCollectionByNameOrId('dfe_command_queue')
    const f = q.fields.getByName('command')
    if (f) {
      let tem = false
      for (let i = 0; i < f.values.length; i++) {
        if (f.values[i] === 'manifestar_nota') tem = true
      }
      if (!tem) {
        f.values.push('manifestar_nota')
        app.save(q)
        console.log('[0254] comando manifestar_nota adicionado')
      }
    }

    const nfe = app.findCollectionByNameOrId('nfe_processed')
    let mudou = false
    if (!nfe.fields.getByName('manifestacao_status')) {
      nfe.fields.add(
        new SelectField({
          name: 'manifestacao_status',
          maxSelect: 1,
          values: ['pendente', 'enviada', 'erro'],
        }),
      )
      mudou = true
    }
    if (!nfe.fields.getByName('manifestacao_em')) {
      nfe.fields.add(new TextField({ name: 'manifestacao_em' }))
      mudou = true
    }
    if (!nfe.fields.getByName('manifestacao_protocolo')) {
      nfe.fields.add(new TextField({ name: 'manifestacao_protocolo' }))
      mudou = true
    }
    if (!nfe.fields.getByName('manifestacao_detalhe')) {
      nfe.fields.add(new TextField({ name: 'manifestacao_detalhe' }))
      mudou = true
    }
    if (mudou) app.save(nfe)
  },
  (app) => {
    try {
      const nfe = app.findCollectionByNameOrId('nfe_processed')
      for (const n of [
        'manifestacao_status',
        'manifestacao_em',
        'manifestacao_protocolo',
        'manifestacao_detalhe',
      ]) {
        if (nfe.fields.getByName(n)) nfe.fields.removeByName(n)
      }
      app.save(nfe)
    } catch (_) {}
  },
)
