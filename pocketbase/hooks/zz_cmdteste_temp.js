// TEMPORARIO — testa a fila de comandos de ponta a ponta, do lado do CRM.
// Enfileira uma acao e mostra o estado. Removido logo apos o teste.
routerAdd('GET', '/backend/v1/cmdteste', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'TESTECMD279') {
    return e.json(404, { ok: false, error: 'not found' })
  }

  const acao = String(e.request.url.query().get('acao') || 'status')
  const param = String(e.request.url.query().get('param') || '')

  let criado = null
  try {
    const col = $app.findCollectionByNameOrId('server_commands')
    const rec = new Record(col)
    rec.set('acao', acao)
    rec.set('parametro', param)
    rec.set('status', 'pendente')
    rec.set('solicitante', 'teste-e2e')
    $app.save(rec)
    criado = rec.id
  } catch (err) {
    return e.json(500, { ok: false, error: 'enfileirar falhou: ' + String(err) })
  }

  // Le o estado atual da fila para conferir.
  let lista = []
  try {
    lista = $app.findRecordsByFilter('server_commands', 'id != ""', '-created', 10, 0)
  } catch (_) {}

  const itens = []
  for (let i = 0; i < lista.length; i++) {
    const r = lista[i]
    itens.push({
      id: r.id,
      acao: r.getString('acao'),
      parametro: r.getString('parametro'),
      status: r.getString('status'),
      solicitante: r.getString('solicitante'),
      saida: String(r.getString('saida') || '').slice(0, 1500),
      executado_em: r.getString('executado_em') || '',
    })
  }

  return e.json(200, { ok: true, enfileirado: criado, acao: acao, fila: itens })
})
