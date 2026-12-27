// TEMPORARIO — entrega de arquivo do CRM para a VPS.
// Criado 27/12 12:30 porque o WinSCP ja causou erro duas vezes (o dono subiu a
// versao velha e eu diagnostiquei o erro que ja estava corrigido). Em vez de
// arquivo manual, o CRM guarda o arquivo e a VPS baixa por HTTPS com curl.
//
// op=put  (POST, corpo = conteudo)  -> guarda e devolve { id }
// op=get  (GET, id=<id>)            -> devolve o conteudo puro (text/plain)
// op=lista                          -> mostra o que esta guardado
//
// Guarda na colecao server_commands como status 'concluido' e acao 'ver_log':
// o agente so pega 'pendente', entao isso nunca vira comando executavel.
//
// Vira stub 404 quando a VPS estiver na versao final.
//
// JSVM: nada no topo do arquivo.
routerAdd('GET', '/backend/v1/dlw1', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'k7f3a91b2c') {
    return e.json(404, { ok: false, error: 'nao encontrado' })
  }
  const q = e.request.url.query()
  const op = String(q.get('op') || 'get')

  if (op === 'get') {
    const id = String(q.get('id') || '').trim()
    if (!id) return e.json(400, { ok: false, error: 'id obrigatorio' })
    let rec = null
    try {
      rec = $app.findRecordById('server_commands', id)
    } catch (_) {
      return e.json(404, { ok: false, error: 'arquivo nao encontrado' })
    }
    if (rec.getString('solicitante') !== 'sistemas-file') {
      return e.json(403, { ok: false, error: 'registro nao e arquivo' })
    }
    const conteudo = rec.getString('saida')
    if (!conteudo) return e.json(404, { ok: false, error: 'arquivo vazio' })
    e.response.header().set('Content-Type', 'text/plain; charset=utf-8')
    return e.string(200, conteudo)
  }

  if (op === 'lista') {
    let ms = []
    try {
      ms = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas-file'", '', 50, 0)
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
    const out = []
    for (let i = 0; i < ms.length; i++) {
      const r = ms[i]
      out.push({
        id: r.id,
        nome: r.getString('parametro'),
        bytes: r.getString('saida').length,
      })
    }
    return e.json(200, { ok: true, total: out.length, arquivos: out })
  }

  return e.json(400, { ok: false, error: 'op invalida' })
})

routerAdd('POST', '/backend/v1/dlw1', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'k7f3a91b2c') {
    return e.json(404, { ok: false, error: 'nao encontrado' })
  }
  const q = e.request.url.query()
  const op = String(q.get('op') || 'put')
  if (op !== 'put') return e.json(400, { ok: false, error: 'op invalida' })

  const nome = String(q.get('nome') || 'arquivo.js')
  let conteudo = ''
  try {
    const info = e.requestInfo()
    conteudo = String((info.body && info.body.conteudo) || '')
  } catch (_) {
    conteudo = ''
  }
  if (!conteudo) return e.json(400, { ok: false, error: 'corpo vazio: envie {"conteudo":"..."}' })
  if (conteudo.length > 90000) return e.json(413, { ok: false, error: 'arquivo grande demais' })

  const col = $app.findCollectionByNameOrId('server_commands')
  const rec = new Record(col)
  rec.set('acao', 'ver_log')
  rec.set('parametro', nome.slice(0, 190))
  rec.set('status', 'concluido')
  rec.set('solicitante', 'sistemas-file')
  rec.set('saida', conteudo)
  try {
    $app.save(rec)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }
  return e.json(200, { ok: true, id: rec.id, nome: nome, bytes: conteudo.length })
})
