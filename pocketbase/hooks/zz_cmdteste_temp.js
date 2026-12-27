// TEMPORARIO — teste ponta a ponta da fila de comandos, sem depender do token
// real do worker (que so existe na VPS). Prova as tres operacoes que as rotas
// cmdp_* fazem: enfileirar, reservar (pendente -> executando) e concluir.
// Removido logo apos o teste.
routerAdd('GET', '/backend/v1/cmdteste', (e) => {
  let chave = ''
  let acao = ''
  let param = ''
  let fase = ''
  try {
    const q = e.request.url.query()
    chave = String(q.get('k') || '').trim()
    acao = String(q.get('acao') || 'status')
    param = String(q.get('param') || '')
    fase = String(q.get('fase') || 'enfileirar')
  } catch (_) {}
  if (chave !== 'TESTECMD279') {
    return e.json(404, { ok: false, error: 'not found' })
  }

  const col = $app.findCollectionByNameOrId('server_commands')
  const resultado = { fase: fase }

  try {
    if (fase === 'enfileirar') {
      const rec = new Record(col)
      rec.set('acao', acao)
      rec.set('parametro', param)
      rec.set('status', 'pendente')
      rec.set('solicitante', 'teste-e2e')
      $app.save(rec)
      resultado.id = rec.id
    } else if (fase === 'reservar') {
      // Igual a cmdp_proximo: pega o mais antigo pendente e marca executando.
      const fila = $app.findRecordsByFilter(
        'server_commands',
        'status = "pendente"',
        'created',
        1,
        0,
      )
      if (!fila || fila.length === 0) {
        resultado.vazio = true
      } else {
        const rec = fila[0]
        rec.set('status', 'executando')
        rec.set('executado_em', new Date().toISOString())
        $app.save(rec)
        resultado.id = rec.id
        resultado.acao_reservada = rec.getString('acao')
        resultado.parametro = rec.getString('parametro')
      }
    } else if (fase === 'concluir') {
      const alvo = String(param || '')
      if (!alvo) return e.json(400, { ok: false, error: 'param deve ser o id' })
      const rec = $app.findRecordById('server_commands', alvo)
      rec.set('status', 'concluido')
      rec.set('saida', 'saida de teste do ciclo completo')
      rec.set('duracao_ms', 1234)
      $app.save(rec)
      resultado.id = alvo
    }
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  let lista = []
  try {
    lista = $app.findRecordsByFilter('server_commands', 'id != ""', '-created', 8, 0)
  } catch (_) {}
  const itens = []
  for (let i = 0; i < lista.length; i++) {
    const r = lista[i]
    itens.push({
      id: r.id,
      acao: r.getString('acao'),
      parametro: r.getString('parametro'),
      status: r.getString('status'),
      saida: String(r.getString('saida') || '').slice(0, 300),
    })
  }
  resultado.fila = itens
  return e.json(200, Object.assign({ ok: true }, resultado))
})
