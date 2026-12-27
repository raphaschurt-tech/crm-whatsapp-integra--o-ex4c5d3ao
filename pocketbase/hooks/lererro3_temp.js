// TEMPORARIO — leitura unica do erro da 2a tentativa de envio. Removido depois.
// Somente leitura. Sem a chave, 404.
routerAdd('GET', '/backend/v1/lererro3', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'hjoCkK8PvUR5aFuafCEmsVO3AH91FE8czNmQo9tF') {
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
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
    })
  }
  return e.json(200, { ok: true, itens: itens })
})
