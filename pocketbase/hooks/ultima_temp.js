// STUB — rota `ultima` desativada em 27/12/2026, logo apos o uso.
//
// Leu a ultima resposta da Sefin e confirmou que a nota NAO foi gerada:
//   HTTP 500, E999 "Erro nao catalogado", sem chave de acesso, OS em
//   fiscal_status "rejeitado". Ou seja: reenviar era seguro.
// A causa real foi achada validando o XML contra o XSD oficial de 24/11/2026:
// faltava o grupo <trib> dentro de <valores> — o schema responde
// "Missing child element(s). Expected is one of (vDescCondIncond, vAjusteBC,
// trib)". Corrigido na 0.0.1001.
//
// Apagar o arquivo NAO remove a rota; por isso o stub 404.
routerAdd('GET', '/backend/v1/ultima', (e) => {
  return e.json(404, { ok: false, error: 'not found' })
})
