// TEMPORARIO — leitura da resposta HTTP 400 da Sefin. Removido depois do uso.
// Somente leitura. Sem a chave, 404.
//
// A resposta da Sefin traz o codigo do erro (E0011, E0714, E0014...) e a
// descricao. Sem ela nao se corrige nada: o console do worker so mostra
// "HTTP 400" porque o corpo pode vir em formato que ele nao desmonta.
routerAdd('GET', '/backend/v1/resp400', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'ZSCz5bj6iVyHN7XLZvCUryLnqrnKHdW1BdemFJYz') {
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
      // O corpo inteiro da resposta, sem cortar: e aqui que vem o codigo.
      erro: String(r.getString('error_message') || ''),
      resposta: String(r.getString('response') || ''),
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
    })
  }
  return e.json(200, { ok: true, itens: itens })
})
