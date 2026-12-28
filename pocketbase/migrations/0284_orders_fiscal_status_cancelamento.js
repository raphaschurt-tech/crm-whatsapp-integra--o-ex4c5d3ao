// 0284 — `orders.fiscal_status` precisa aceitar os estados do cancelamento
//
// AUTOR: Sistemas (28/12/2026), autorizado pelo dono no mesmo dia.
//
// DEFEITO QUE ISTO CORRIGE (pedido do dono: "não voltar o botão disponível para
// faturar novamente até que receba retorno que foi cancelado de fato"):
//
// `orders.fiscal_status` é um select com CINCO valores:
//     nao_emitido, pendente_dados, processando, autorizado, rejeitado
//
// Mas DUAS rotas gravam valores que não existem nessa lista:
//   - orders_cancelar_faturamento.js  -> 'cancelamento_solicitado'
//   - fiscal_cancelamento.js          -> 'cancelado' e 'cancelamento_parcial'
//
// O PocketBase recusa o valor inválido, e nas duas rotas a gravação está dentro
// de `try { } catch (_) {}` — o erro era engolido em silêncio. Resultado real,
// medido em 28/12 às 14:42: o dono clicou em "cancelar faturamento", a OS voltou
// para aberta (a parte de estoque/títulos rodou) e o campo fiscal ficou como
// estava. Sem marca nenhuma na OS, a tela não tinha como saber que havia um
// cancelamento em andamento — e o botão "Faturar" voltou na hora.
//
// Consequência prática se ele tivesse clicado em Faturar: nova nota emitida com
// a anterior ainda viva na SEFAZ (naquele momento o cancelamento ainda não
// tinha sido transmitido).
//
// POR QUE NÃO BASTA TIRAR A GRAVAÇÃO: é esse campo que permite a tela bloquear
// o botão e mostrar "cancelamento pendente na SEFAZ". Sem ele, o CRM não tem
// memória de que existe um pedido de cancelamento em voo.
//
// SEGURO PARA O QUE JÁ FUNCIONA: só acrescenta valores à lista. Nenhum registro
// muda de estado por causa disso (o backfill abaixo é explícito e conferido).

migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('orders')
    const campo = col.fields.getByName('fiscal_status')
    if (!campo) throw new Error('campo orders.fiscal_status nao encontrado')

    // A lista SUBSTITUI a anterior: repetir os cinco antigos é obrigatório,
    // senão registros com esses valores ficariam inválidos na próxima gravação.
    campo.values = [
      'nao_emitido',
      'pendente_dados',
      'processando',
      'autorizado',
      'rejeitado',
      'cancelamento_solicitado',
      'cancelamento_processando',
      'cancelamento_parcial',
      'cancelado',
    ]
    app.save(col)

    // Prova de que gravou, no log da migration.
    const conf = app.findCollectionByNameOrId('orders')
    console.log(
      '[0284] orders.fiscal_status agora aceita:',
      conf.fields.getByName('fiscal_status').values.join(', '),
    )

    // ---- BACKFILL do que já aconteceu antes desta migration ----
    // As notas do PED-0013 foram canceladas e homologadas na SEFAZ em 28/12
    // (NF-e cStat 135, NFS-e evento 101101), mas a OS ficou sem marca porque a
    // gravação falhava. Aqui o estado da OS passa a refletir a realidade: todas
    // as notas da fila fiscal em `cancelada` => OS com fiscal_status `cancelado`.
    // Não invento nada: leio o estado real da fila fiscal de cada OS.
    let os = []
    try {
      os = app.findRecordsByFilter('orders', 'id != ""', '', 2000, 0)
    } catch (_) {
      os = []
    }
    let marcadas = 0
    for (const o of os) {
      let fila = []
      try {
        fila = app.findRecordsByFilter(
          'fiscal_queue',
          'order = {:o} && document_type != "romaneio"',
          '',
          20,
          0,
          {
            o: o.id,
          },
        )
      } catch (_) {
        fila = []
      }
      if (fila.length === 0) continue

      let canceladas = 0
      let vivas = 0
      for (const f of fila) {
        const st = String(f.getString('status') || '')
        if (st === 'cancelada') canceladas++
        else if (st !== 'rejeitada') vivas++
      }
      if (canceladas === 0) continue

      const alvo = vivas === 0 ? 'cancelado' : 'cancelamento_parcial'
      if (String(o.getString('fiscal_status') || '') === alvo) continue
      try {
        o.set('fiscal_status', alvo)
        app.save(o)
        marcadas++
        console.log(
          '[0284] OS ' +
            o.getString('code') +
            ' -> fiscal_status ' +
            alvo +
            ' (' +
            canceladas +
            ' cancelada(s), ' +
            vivas +
            ' viva(s))',
        )
      } catch (e) {
        console.log('[0284] nao marquei ' + o.getString('code') + ': ' + String(e))
      }
    }
    console.log('[0284] OS marcadas pelo backfill:', marcadas)
  },
  (app) => {
    // Reverter tira os valores novos. Antes, devolve qualquer OS presa num deles
    // para 'autorizado' — senão o registro fica inválido e o PocketBase recusa
    // salvá-lo depois.
    const novos = [
      'cancelamento_solicitado',
      'cancelamento_processando',
      'cancelamento_parcial',
      'cancelado',
    ]
    let presas = []
    try {
      presas = app.findRecordsByFilter(
        'orders',
        'fiscal_status = "cancelamento_solicitado" || fiscal_status = "cancelamento_processando" || fiscal_status = "cancelamento_parcial" || fiscal_status = "cancelado"',
        '',
        2000,
        0,
      )
    } catch (_) {
      presas = []
    }
    for (const o of presas) {
      o.set('fiscal_status', 'autorizado')
      app.save(o)
    }

    const col = app.findCollectionByNameOrId('orders')
    const campo = col.fields.getByName('fiscal_status')
    campo.values = ['nao_emitido', 'pendente_dados', 'processando', 'autorizado', 'rejeitado']
    app.save(col)
  },
)
