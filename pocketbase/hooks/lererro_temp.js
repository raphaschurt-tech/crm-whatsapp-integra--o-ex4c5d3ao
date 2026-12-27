// TEMPORARIO — leitura unica: o que o worker gravou ao tentar enviar a DPS.
// Removido logo apos o uso.
//
// Por que: o ciclo de 26/12 22:59 chegou a Sefin
// (sefin.producaorestrita.nfse.gov.br) e parou com "[FISCAL-FIM] erro" SEM
// mensagem. A causa esta gravada em fiscal_queue.error_message / .response, e
// essas duas colunas so sao legiveis por aqui.
//
// PROTEÇÃO: chave na query string. Sem ela, 404.
// SOMENTE LEITURA.
routerAdd('GET', '/backend/v1/lererro', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'iPFcdN1SgHXFrPpMW90iuud8zwl9qGF8Hp5t6Fx9') {
    return e.json(404, { ok: false, error: 'not found' })
  }

  let fila = []
  try {
    fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-updated', 3, 0)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  const itens = []
  for (let i = 0; i < fila.length; i++) {
    const r = fila[i]
    itens.push({
      id: r.id,
      tipo: r.getString('document_type'),
      serie: r.getString('series'),
      numero: Number(r.get('number') || 0),
      os: r.getString('order_code'),
      status: r.getString('status'),
      tentativas: Number(r.get('attempts') || 0),
      erro: String(r.getString('error_message') || ''),
      resposta: String(r.getString('response') || '').slice(0, 4000),
      chave: r.getString('access_key') || '',
      protocolo: r.getString('protocol') || '',
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
      atualizado: r.getString('updated') || '',
    })
  }

  return e.json(200, { ok: true, itens: itens })
})
