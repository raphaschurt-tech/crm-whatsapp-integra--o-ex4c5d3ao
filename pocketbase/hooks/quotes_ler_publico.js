// Alias antigo mantido apenas para o pod nao quebrar o boot.
// A rota de leitura de verdade fica em quotes_public_read.js
// (/backend/v1/quotes/public/{token}). Este caminho e distinto de proposito:
// Go nao aceita dois padroes que se sobrepoem no mesmo ponto.
routerAdd('GET', '/backend/v1/quotes/alias/{token}', (e) => {
  return e.json(410, {
    ok: false,
    error: 'Caminho antigo. Use /backend/v1/quotes/public/{token}.',
  })
})
