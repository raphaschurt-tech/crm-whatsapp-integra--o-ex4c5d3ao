// 0283 — `fiscal_queue.status` precisa aceitar `cancelamento_processando`
//
// AUTOR: Sistemas (28/12/2026), autorizado pelo dono no mesmo dia.
//
// DEFEITO QUE ISTO CORRIGE (medido 28/12/2026 14:42, com o dono esperando):
// a rota `/backend/v1/fiscal/proximo-cancelamento` (fiscal_cancelamento.js)
// grava `cancelamento_processando` no status para travar o registro enquanto o
// worker transmite o evento. Mas a lista de valores do campo select — criada na
// migration 0229 — tem só:
//     pendente, processando, autorizada, rejeitada,
//     cancelamento_solicitado, cancelada
// Resultado real, com as duas notas do PED-0013 em `cancelamento_solicitado`:
//     {"ok":false,"error":"nao consegui travar o registro:
//       GoError: status: Invalid value cancelamento_processando."}
// O worker chamava a rota a cada 60s e nunca conseguia pegar o trabalho. As
// notas ficaram vivas na SEFAZ com "cancelamento pedido" no CRM — exatamente o
// estado que eu disse que não ia deixar acontecer.
//
// POR QUE NÃO BASTOU TIRAR O `cancelamento_processando` DO CÓDIGO:
// sem esse estado intermediário, o registro continuaria em
// `cancelamento_solicitado` enquanto o worker transmite, e duas chamadas
// seguidas pegariam o MESMO trabalho — dois eventos de cancelamento para a
// mesma nota. O valor existe por um motivo; o campo é que estava incompleto.
//
// SEGURO PARA O QUE JÁ FUNCIONA: é só adicionar um valor à lista. Nenhum
// registro existente muda de status, a emissão não é tocada e nenhum índice
// depende disso. Reverter é remover o valor — mas aí o cancelamento quebra de
// novo, então não há por que reverter.

migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    if (!campo) {
      throw new Error('campo fiscal_queue.status nao encontrado')
    }

    // Lista completa: os seis que já existiam + o que a rota grava.
    // Repetir os antigos é obrigatório — `values` SUBSTITUI a lista inteira, e
    // omitir um deles faria registros existentes com esse status ficarem
    // inválidos (o PocketBase recusa o registro na próxima gravação).
    campo.values = [
      'pendente',
      'processando',
      'autorizada',
      'rejeitada',
      'cancelamento_solicitado',
      'cancelamento_processando',
      'cancelada',
    ]

    app.save(col)

    // Prova de que gravou, no log da migration: sem isso eu só saberia pelo
    // proximo erro do worker, e ja perdi tempo demais supondo.
    const conf = app.findCollectionByNameOrId('fiscal_queue')
    const confCampo = conf.fields.getByName('status')
    console.log('[0283] fiscal_queue.status agora aceita:', confCampo.values.join(', '))
  },
  (app) => {
    // Reverter remove o valor. Antes disso, devolve para `cancelamento_solicitado`
    // qualquer registro preso em `cancelamento_processando` — senão eles ficam
    // inválidos e o PocketBase recusa salvá-los.
    const presos = app.findRecordsByFilter(
      'fiscal_queue',
      'status = "cancelamento_processando"',
      '',
      500,
      0,
    )
    for (const r of presos) {
      r.set('status', 'cancelamento_solicitado')
      app.save(r)
    }

    const col = app.findCollectionByNameOrId('fiscal_queue')
    const campo = col.fields.getByName('status')
    campo.values = [
      'pendente',
      'processando',
      'autorizada',
      'rejeitada',
      'cancelamento_solicitado',
      'cancelada',
    ]
    app.save(col)
  },
)
