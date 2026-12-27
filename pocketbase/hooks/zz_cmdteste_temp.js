// STUB — rota `cmdteste` desativada em 27/12/2026, logo apos o teste.
//
// Provou o ciclo completo da fila de comandos: enfileirar -> reservar
// (pendente vira executando) -> concluir com saida. Tambem revelou duas coisas
// que foram corrigidas:
//   1. `/backend/v1/cmd/<algo>` nao registra no roteador do Skip (404 sem erro
//      de build) — as rotas viraram planas: cmdp_proximo, cmdp_resultado,
//      cmdp_enfileirar.
//   2. ordenar por 'created' da erro nesta colecao ("invalid sort field") —
//      a reserva usa ordem padrao.
//
// Apagar o arquivo NAO remove a rota. Por isso o stub 404.
routerAdd('GET', '/backend/v1/cmdteste', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
