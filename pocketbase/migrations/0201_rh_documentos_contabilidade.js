/// <reference path="../pb_data/types.d.ts" />
// 0201 — Documentos da contabilidade (folha, recibos, guias)
//
// PEDIDO (30/11): "quando a contabilidade enviar os recibos de adiantamento e
// pagamento e décimo terceiro etc, no e-mail já lançar e imprimir, pode ficar
// no RH"
//
// O QUE JÁ ACONTECIA: os e-mails da contabilidade JÁ chegavam em
// `nfe_email_inbox` (16 mensagens: folha de adiantamento, folha de pagamento,
// 13º, férias do Flávio/Caetano/Kennedy, encargos, guias de ISS). Mas TODOS
// caíam como `sem_xml` com `xml_count = 0`: o poller tenta ler o PDF como DANFE
// de nota fiscal, não consegue (é folha de pagamento, não nota), e o PDF era
// descartado. O arquivo chegava e era jogado fora.
//
// Esta coleção guarda o DOCUMENTO em si, com o PDF anexado, separado da nota
// fiscal — que tem regra própria e não deve ser misturada com folha.
migrate(
  (app) => {
    let existe = false
    try {
      app.findCollectionByNameOrId('rh_documentos')
      existe = true
    } catch (_) {
      existe = false
    }

    if (!existe) {
      const col = new Collection({
        name: 'rh_documentos',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != ''",
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != ''",
        fields: [
          // Título legível: o assunto do e-mail, limpo
          { name: 'title', type: 'text', max: 300 },
          // adiantamento | pagamento | decimo_terceiro | ferias | encargos | guia | folha | outro
          { name: 'kind', type: 'text', max: 30 },
          // AAAA-MM a que o documento se refere (extraído do assunto)
          { name: 'competencia', type: 'text', max: 10 },
          // Nome(s) de funcionário citados no assunto, quando houver
          { name: 'employee_names', type: 'text', max: 300 },

          { name: 'gmail_message_id', type: 'text', max: 100 },
          { name: 'sender_email', type: 'text', max: 200 },
          { name: 'sender_name', type: 'text', max: 200 },
          { name: 'subject', type: 'text', max: 500 },
          { name: 'email_date', type: 'text', max: 100 },

          // O PDF que veio no e-mail. É o que se imprime.
          { name: 'files', type: 'file', maxSelect: 20, maxSize: 20000000 },

          // pendente | arquivado | sem_anexo | erro
          { name: 'status', type: 'text', max: 20 },
          { name: 'notes', type: 'text', max: 1000 },

          { name: 'created', type: 'autodate', onCreate: true },
          { name: 'updated', type: 'autodate', onCreate: true, onUpdate: true },
        ],
        indexes: [
          'CREATE UNIQUE INDEX idx_rh_doc_msg ON rh_documentos (gmail_message_id)',
          'CREATE INDEX idx_rh_doc_kind ON rh_documentos (kind)',
          'CREATE INDEX idx_rh_doc_comp ON rh_documentos (competencia)',
        ],
      })
      app.save(col)
      console.log('[0201] colecao rh_documentos criada')
    }
  },
  (app) => {
    try {
      const c = app.findCollectionByNameOrId('rh_documentos')
      if (c) app.delete(c)
    } catch (_) {}
  },
)
