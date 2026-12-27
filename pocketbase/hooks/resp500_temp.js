// TEMPORARIO — leitura da resposta HTTP 500 da Sefin. Removido depois do uso.
// Somente leitura. Sem a chave, 404.
routerAdd('GET', '/backend/v1/resp500', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'twZPAaXa2AuWICGwRn04Q7FOYeCd3enpx8n7V7RZ') {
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
      tipo: r.getString('document_type'),
      serie: r.getString('series'),
      numero: Number(r.get('number') || 0),
      os: r.getString('order_code'),
      status: r.getString('status'),
      tentativas: Number(r.get('attempts') || 0),
      erro: String(r.getString('error_message') || ''),
      resposta: String(r.getString('response') || ''),
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
    })
  }
  return e.json(200, { ok: true, itens: itens })
})
