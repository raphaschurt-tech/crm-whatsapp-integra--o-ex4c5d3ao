// AUTOR: Sistemas (28/12/2026)
//
// FRETE NA OS — decisao do dono no mesmo dia: "o frete CIF cobramos e
// repassamos para transportadora".
//
// POR QUE NA OS E NAO NO FATURAMENTO: o frete e combinado antes de fechar a
// venda, junto com o prazo de entrega. Se ficasse so no dialogo de faturar,
// ele teria de lembrar o valor na hora de faturar, e a nota sairia sem frete.
//
// O QUE CADA CAMPO GUARDA:
//   frete_modo         sem_frete | cif | fob  (o modo do leiaute)
//   frete_valor        valor cobrado do cliente (CIF) — vai em vFrete
//   frete_transportadora  nome, para o quadro do transportador
//   frete_observacao   texto livre
//
// `frete_modo` e obrigatorio ter default 'sem_frete': OS antiga (e a maioria,
// que e retirada no balcao) precisa continuar valendo sem frete.
//
// O QUE ESTA MIGRATION NAO FAZ: nao mexe em nota ja emitida, nao altera
// `total`, nao toca em `fiscal_queue`. O valor do frete so entra no XML quando
// o worker monta a nota — e por isso a rota de frete recusa OS com nota
// autorizada.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('orders')

    col.fields.add(
      new SelectField({
        name: 'frete_modo',
        required: false,
        maxSelect: 1,
        values: ['sem_frete', 'cif', 'fob'],
      }),
    )

    col.fields.add(
      new NumberField({
        name: 'frete_valor',
        required: false,
        min: 0,
      }),
    )

    col.fields.add(
      new TextField({
        name: 'frete_transportadora',
        required: false,
        max: 120,
      }),
    )

    col.fields.add(
      new TextField({
        name: 'frete_observacao',
        required: false,
        max: 300,
      }),
    )

    app.save(col)

    // BACKFILL: toda OS existente passa a declarar explicitamente "sem frete".
    // Sem isso o campo fica vazio e a tela nao sabe distinguir "nao decidido"
    // de "decidido sem frete" — e o faturamento precisa dessa diferenca para
    // avisar quando o frete nao foi definido.
    const todas = app.findRecordsByFilter('orders', "id != ''", '', 5000, 0)
    for (let i = 0; i < todas.length; i++) {
      const r = todas[i]
      if (!r.getString('frete_modo')) {
        r.set('frete_modo', 'sem_frete')
        r.set('frete_valor', 0)
        app.save(r)
      }
    }
  },
  (app) => {
    const col = app.findCollectionByNameOrId('orders')
    col.fields.removeByName('frete_modo')
    col.fields.removeByName('frete_valor')
    col.fields.removeByName('frete_transportadora')
    col.fields.removeByName('frete_observacao')
    app.save(col)
  },
)
