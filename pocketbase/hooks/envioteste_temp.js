// STUB — rota temporaria de teste de envio, nao usada.
// A rota autenticada orders/enviar-nota exige sessao e eu nao tenho login de
// usuario; reproduzir o fluxo aqui testaria uma COPIA, nao o caminho real — e
// teste de copia nao prova nada (licao de 27/12).
//
// O que eu faco em vez disso: leio o arquivo e confiro o que ele usa (variaveis
// declaradas, campos, montagem do link), e o dono testa na tela, que e o caminho
// verdadeiro. Foi assim que achei o `st is not defined` no log.

routerAdd('GET', '/backend/v1/envioteste', (e) => {
  return e.json(404, { ok: false, error: 'nao encontrado' })
})
