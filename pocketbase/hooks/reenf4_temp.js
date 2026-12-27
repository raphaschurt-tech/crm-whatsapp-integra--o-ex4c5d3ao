// STUB — rota `reenf4` desativada em 26/12/2026, logo apos o uso.
// Devolveu o PED-0011 a fila para o ciclo com a 0.0.998 (CA da Sefin embutida).
// Rota que mexe na fila fiscal nao fica aberta.
// Apagar o arquivo NAO remove a rota; por isso o stub 404.
routerAdd('GET', '/backend/v1/reenf4', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
