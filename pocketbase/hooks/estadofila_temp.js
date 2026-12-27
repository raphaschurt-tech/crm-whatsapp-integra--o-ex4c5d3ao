// STUB — rotas temporarias desativadas em 26/12/2026, logo apos o uso.
//
// `estadofila` conferia o estado da fila e `reenf3` devolveu o PED-0011 a fila
// para o ciclo com a versao 0.0.992 do worker. Ambas fizeram o que deviam.
//
// Rotas que leem ou mexem na fila fiscal NAO ficam abertas no repositorio. Se
// precisar de novo, escreva outra, com chave nova e autorizacao do dono.
//
// Apagar o arquivo NAO remove a rota (o roteador do Skip reconstroi o registro
// que ja subiu). Por isso o stub respondendo 404.
routerAdd('GET', '/backend/v1/estadofila', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})

routerAdd('GET', '/backend/v1/reenf3', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
