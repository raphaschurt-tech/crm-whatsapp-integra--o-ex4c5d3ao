/// <reference path="../pb_data/types.d.ts" />
// 0214 — Fila fiscal do worker + controle de numeração (virada do SOU.IS)
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "Hoje eu tô emitindo ainda pela SOU.IS, aí tem a numeração das notas. Não pode
//    perder a ordem da nota, senão não emite mais. Deixa o caminho pronto, pra
//    quando migrar: migra e começa tudo na sequência de onde parou na SOU.IS."
//
// O desenho:
//   • O CRM NÃO assina nem transmite nada. Ele monta o pedido e põe numa FILA.
//   • O worker fiscal (na máquina dele, com o certificado que já existe) pega da
//     fila, assina e transmite, e devolve o resultado.
//   • A NUMERAÇÃO é do CRM e é contínua: por modelo (NFS-e / NF-e) e por série.
//     Um "buraco" de número impede a emissão seguinte, então a reserva do número
//     é feita ANTES do envio e só se avança quando a nota é autorizada — se for
//     rejeitada, o número volta.
migrate(
  (app) => {
    // ------------------------------------------------------- fila fiscal
    try {
      const col = new Collection({
        name: 'fiscal_queue',
        type: 'base',
        listRule: "@request.auth.id != ''",
        viewRule: "@request.auth.id != ''",
        createRule: "@request.auth.id != ''",
        updateRule: "@request.auth.id != ''",
        deleteRule: "@request.auth.id != '' && @request.auth.role = 'admin'",
      })

      col.fields.add(new TextField({ name: 'order_code', required: false, max: 40 }))
      col.fields.add(
        new RelationField({
          name: 'order',
          required: false,
          collectionId: app.findCollectionByNameOrId('orders').id,
          maxSelect: 1,
          cascadeDelete: false,
        }),
      )
      col.fields.add(
        new SelectField({
          name: 'document_type',
          required: true,
          maxSelect: 1,
          values: ['nfse', 'nfe'],
        }),
      )
      col.fields.add(new TextField({ name: 'series', required: false, max: 5 }))
      col.fields.add(new NumberField({ name: 'number', required: false, min: 0, onlyInt: true }))
      col.fields.add(
        new SelectField({
          name: 'status',
          required: true,
          maxSelect: 1,
          values: ['pendente', 'processando', 'autorizada', 'rejeitada', 'cancelada'],
        }),
      )
      // Payload pronto para o worker (JSON da nota/DPS).
      col.fields.add(new TextField({ name: 'payload', required: false, max: 200000 }))
      // O que voltou da SEFAZ/prefeitura.
      col.fields.add(new TextField({ name: 'response', required: false, max: 20000 }))
      col.fields.add(new TextField({ name: 'access_key', required: false, max: 60 }))
      col.fields.add(new TextField({ name: 'protocol', required: false, max: 60 }))
      col.fields.add(new TextField({ name: 'error_message', required: false, max: 1000 }))
      col.fields.add(new NumberField({ name: 'attempts', required: false, min: 0, onlyInt: true }))
      col.fields.add(new DateField({ name: 'sent_at', required: false }))
      col.fields.add(new DateField({ name: 'finished_at', required: false }))

      col.indexes = [
        'CREATE INDEX idx_fq_status ON fiscal_queue (status)',
        'CREATE INDEX idx_fq_order ON fiscal_queue (order)',
        'CREATE UNIQUE INDEX idx_fq_doc_number ON fiscal_queue (document_type, series, number)',
      ]

      app.save(col)
      console.log('[0214] colecao fiscal_queue criada')
    } catch (e) {
      console.log('[0214] fiscal_queue ERRO: ' + String(e))
    }

    // ------------------------------------------------- numeração: travas
    try {
      const st = app.findCollectionByNameOrId('settings')
      // Marca até qual número a SOU.IS já emitiu — o CRM começa depois dele.
      if (!st.fields.getByName('fiscal_nfse_last_souis')) {
        st.fields.add(
          new NumberField({
            name: 'fiscal_nfse_last_souis',
            required: false,
            min: 0,
            onlyInt: true,
          }),
        )
      }
      if (!st.fields.getByName('fiscal_nfe_last_souis')) {
        st.fields.add(
          new NumberField({
            name: 'fiscal_nfe_last_souis',
            required: false,
            min: 0,
            onlyInt: true,
          }),
        )
      }
      // Ambiente: 2 = produção restrita (teste, sem valor fiscal), 1 = produção.
      if (!st.fields.getByName('fiscal_environment')) {
        st.fields.add(
          new SelectField({
            name: 'fiscal_environment',
            required: false,
            maxSelect: 1,
            values: ['producao_restrita', 'producao'],
          }),
        )
      }
      // Trava de segurança: exige confirmação explícita para emitir de verdade.
      if (!st.fields.getByName('fiscal_live_enabled')) {
        st.fields.add(new BoolField({ name: 'fiscal_live_enabled', required: false }))
      }
      app.save(st)
      console.log('[0214] settings: numeracao SOU.IS + ambiente fiscal')
    } catch (e) {
      console.log('[0214] settings ERRO: ' + String(e))
    }
  },
  (app) => {},
)
