// STUB — rota `resp400` desativada em 27/12/2026, logo apos o uso.
//
// Leu a resposta HTTP 400 da Sefin, que trazia o codigo do erro:
//   E0166 — "E obrigatorio o preenchimento do campo de regime de apuracao dos
//   tributos do SN para o optante do Simples Nacional ME/EPP."
// Causa: o XML mandava opSimpNac=3 (ME/EPP) sem o campo regApTribSN, que e
// obrigatorio nesse caso. Corrigido na 0.0.999 (regApTribSN=1).
//
// Apagar o arquivo NAO remove a rota; por isso o stub 404.
routerAdd('GET', '/backend/v1/resp400', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
