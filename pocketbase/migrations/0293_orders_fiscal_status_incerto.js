// AUTOR: Sistemas (29/12/2026)
//
// STATUS "INCERTO" NA OS — par da migration 0292 (que fez o mesmo na fila).
//
// O QUE ACONTECEU: o envio da NF-e 4084 estourou o timeout de 30s. O worker
// gravou 'rejeitada', o CRM aceitou e a OS mostrou "rejeitado" — e rejeitado
// LIBERA O BOTAO FATURAR. Se a SEFAZ tiver autorizado aquela nota, faturar de
// novo cria duplicidade (539) ou uma segunda nota para a mesma venda.
//
// Sem este valor no campo, o `o.set('fiscal_status', 'incerto')` da rota
// /fiscal/resultado NAO GRAVA: o PocketBase ignora em silencio um valor fora
// da lista (mesma armadilha do `error_message` e do `meta`, medidas em 27/12).
// Ou seja, a correcao no hook so vale com esta migration aplicada.
migrate(
  (app) => {
    const col = app.findCollectionByNameOrId('orders')
    const campo = col.fields.getByName('fiscal_status')
    if (!campo) throw new Error('campo fiscal_status nao encontrado em orders')

    const valores = (campo.values || []).slice()
    if (valores.indexOf('incerto') === -1) valores.push('incerto')
    campo.values = valores
    app.save(col)
  },
  (app) => {
    const col = app.findCollectionByNameOrId('orders')
    const campo = col.fields.getByName('fiscal_status')
    if (!campo) return

    // Devolve as OS que estao em 'incerto' para 'rejeitado', que era o
    // comportamento antigo, antes de tirar o valor da lista.
    try {
      const incertas = app.findRecordsByFilter('orders', 'fiscal_status = "incerto"', '', 500, 0)
      for (let i = 0; i < incertas.length; i++) {
        incertas[i].set('fiscal_status', 'rejeitado')
        app.save(incertas[i])
      }
    } catch (_) {}

    const campo2 = col.fields.getByName('fiscal_status')
    campo2.values = (campo2.values || []).filter(function (v) {
      return v !== 'incerto'
    })
    app.save(col)
  },
)
