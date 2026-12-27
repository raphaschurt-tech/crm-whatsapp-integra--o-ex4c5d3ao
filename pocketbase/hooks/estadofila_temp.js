// TEMPORARIO — conferir se o PED-0011 esta pendente antes do ciclo real.
// Somente leitura. Sem a chave, 404. Vira stub depois do uso.
routerAdd('GET', '/backend/v1/estadofila', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'wDTgcSXb3Q1I8r9oGII8BaPoM6N4JJCi4dXURxrE') {
    return e.json(404, { ok: false, error: 'not found' })
  }

  const resumo = { pendente: 0, processando: 0, autorizada: 0, rejeitada: 0 }
  const itens = []
  try {
    const fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-updated', 10, 0)
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      const s = String(r.getString('status') || '')
      if (resumo[s] !== undefined) resumo[s]++
      itens.push({
        tipo: r.getString('document_type'),
        serie: r.getString('series'),
        numero: Number(r.get('number') || 0),
        os: r.getString('order_code'),
        status: s,
        tentativas: Number(r.get('attempts') || 0),
        erro: String(r.getString('error_message') || '').slice(0, 200),
      })
    }
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  return e.json(200, { ok: true, resumo: resumo, itens: itens })
})
