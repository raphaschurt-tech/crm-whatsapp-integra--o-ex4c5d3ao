// TEMPORARIO — leitura completa da ultima resposta da Sefin. Removido depois.
// Somente leitura. Sem a chave, 404.
routerAdd('GET', '/backend/v1/ultima', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== '2qA2eOAMUufBhLC3YMBw3Z1Opsf1R03cutkIk00') {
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
      chave_acesso: r.getString('access_key') || '',
      protocolo: r.getString('protocol') || '',
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
      // Campos da OS que dizem se a nota saiu.
      os_fiscal_status: '',
      os_fiscal_key: '',
    })
    // Le a OS para ver se a Sefin gravou algo (autorizacao parcial).
    try {
      const oid = r.getString('order')
      if (oid) {
        const o = $app.findRecordById('orders', oid)
        itens[itens.length - 1].os_fiscal_status = String(o.getString('fiscal_status') || '')
        itens[itens.length - 1].os_fiscal_key = String(o.getString('fiscal_key') || '')
      }
    } catch (_) {}
  }
  return e.json(200, { ok: true, itens: itens })
})
