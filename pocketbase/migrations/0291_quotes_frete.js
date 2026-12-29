// AUTOR: Sistemas (29/12/2026)
//
// FRETE NO ORÇAMENTO — pedido do dono em 29/12/2026, por escrito:
//   "o frete tem que inserido valor na OS antes de faturar e até no orçamento
//    podemos lançar o frete para OS já vir com frete"
//
// POR QUE AQUI E NÃO SÓ NA OS: hoje o frete só existe na OS. Ele monta o
// orçamento, o cliente aprova e o valor do frete tem de ser digitado de novo na
// OS — quando ele lembra. Se o frete nasce no orçamento, a OS chega pronta.
//
// OS CAMPOS SÃO OS MESMOS DA OS (migration 0285), com o mesmo vocabulário, para
// a conversão orçamento -> OS ser cópia direta, sem tradução de nome:
//   frete_modo            sem_frete | cif | fob
//   frete_valor           valor cobrado do cliente (CIF) — vai em vFrete
//   frete_transportadora  nome, para o quadro do transportador
//
// O QUE ESTA MIGRATION NÃO FAZ:
//   - não soma o frete em `quotes.total`: o total do orçamento é o que o cliente
//     aprova e o que o link público mostra. Somar o frete lá mudaria o valor
//     aprovado sem o cliente ver a linha. O frete é informado na OS (e na nota)
//     e vira título próprio no faturamento, como já acontece desde a 0.0.1136.
//   - não toca em orçamento já convertido em OS.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('quotes')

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

    app.save(col)

    // BACKFILL: orçamento antigo passa a declarar explicitamente "sem frete",
    // pela mesma razão da 0285 — distinguir "não decidido" de "decidido sem
    // frete" é o que permite a OS avisar quando o frete ficou em branco.
    const todos = app.findRecordsByFilter('quotes', "id != ''", '', 5000, 0)
    for (let i = 0; i < todos.length; i++) {
      const r = todos[i]
      if (!r.getString('frete_modo')) {
        r.set('frete_modo', 'sem_frete')
        r.set('frete_valor', 0)
        app.save(r)
      }
    }
  },
  (app) => {
    const col = app.findCollectionByNameOrId('quotes')
    col.fields.removeByName('frete_modo')
    col.fields.removeByName('frete_valor')
    col.fields.removeByName('frete_transportadora')
    app.save(col)
  },
)
