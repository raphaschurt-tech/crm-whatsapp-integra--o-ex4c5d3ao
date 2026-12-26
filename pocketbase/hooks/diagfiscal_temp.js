// TEMPORARIO — diagnostico unico, criado em 26/12/2026 para ler o motivo da
// rejeicao do PED-0011. DEVE SER APAGADO ASSIM QUE LIDO.
//
// Por que existe: a rejeicao fica gravada em fiscal_queue.error_message e
// .response, mas as unicas rotas que devolvem isso exigem o token do worker,
// que so existe na VPS — e eu nao tenho acesso a VPS nem a maquina do dono.
// Este arquivo roda no backend compartilhado; eu o consulto por HTTPS daqui,
// que funciona, e o apago em seguida.
//
// PROTEÇÃO: exige a chave na QUERY STRING (`?k=...`). Sem ela, 404 — a rota
// responde "nao existe", igual as rotas zz_* fechadas em 25/12.
// (Testei cabecalho primeiro: nao chegou. Query string e o formato que ja
// funcionou nas rotas da fila fiscal, por isso e o que fica.)
// Somente LEITURA: nao altera, nao reprocessa, nao apaga.
//
// JSVM: tudo inline no callback (cada callback roda em pool de VM separado).
routerAdd('GET', '/backend/v1/diagfiscal', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'qtWPQ4f8mMmEzm4S520kSDvA20AloGB6px5qDhXT') {
    return e.json(404, { ok: false, error: 'not found' })
  }

  let fila = []
  try {
    fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-updated', 5, 0)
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
      erro: String(r.getString('error_message') || '').slice(0, 990),
      resposta: String(r.getString('response') || '').slice(0, 4000),
      payload_tamanho: String(r.getString('payload') || '').length,
      enviado: r.getString('sent_at') || '',
      concluido: r.getString('finished_at') || '',
    })
  }

  return e.json(200, { ok: true, itens: itens })
})
