// STUB — rota `resp500` desativada em 27/12/2026, logo apos o uso.
//
// Leu a resposta HTTP 500 da Sefin: {"Codigo":"E999","Descricao":"Erro nao
// catalogado"}. Nao e codigo do Anexo I — e o retorno que a Sefin da quando nao
// consegue classificar o problema. Provavel causa: o grupo <IBSCBS> enviado
// antes da obrigatoriedade (para ME/EPP so vale em 01/01/2027). Corrigido na
// 0.0.1000, que omite o grupo.
//
// Apagar o arquivo NAO remove a rota; por isso o stub 404.
routerAdd('GET', '/backend/v1/resp500', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
