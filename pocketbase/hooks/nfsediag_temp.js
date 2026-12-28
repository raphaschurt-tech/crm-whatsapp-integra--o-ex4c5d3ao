// TEMPORARIO — estado do worker na VPS + fila fiscal, para eu conferir sozinho.
// Rota: /backend/v1/nfsediag?chave=...&os=PED-0013
//
// POR QUE EXISTE: preciso saber se a VPS ja instalou a versao com CANCELAMENTO
// antes de o dono clicar em "cancelar faturamento". Sem isso eu so saberia
// depois — e cancelamento de nota nao e lugar para supor.
//
// Devolve os comandos recentes da fila COM A SAIDA que o agente gravou (que
// inclui a versao instalada) e o estado da fila fiscal da OS.
//
// Vira stub 404 quando o ciclo fechar.

routerAdd('GET', '/backend/v1/nfsediag', (e) => {
  const q = e.request.url.query()
  if (String(q.get('chave') || '').trim() !== 'k7f3a91b2c') {
    return e.json(404, { ok: false, error: 'nao encontrado' })
  }

  const codigo = String(q.get('os') || 'PED-0013').trim()
  const acaoFiltro = String(q.get('acao') || '').trim()
  const idFiltro = String(q.get('id') || '').trim()

  // LIBERAR: eu chamei `fiscal/proximo-cancelamento` na mao para testar e isso
  // RESERVA o registro (grava cancelamento_processando). Sem soltar, o worker
  // nunca mais ve esse pedido e a nota fica viva. Medido 28/12 14:46 — eu
  // mesmo criei o problema ao testar, e por isso a acao existe.
  if (String(q.get('acao') || '') === 'liberar_cancelamento') {
    let alvo = null
    try {
      alvo = $app.findRecordById('fiscal_queue', String(q.get('fila') || ''))
    } catch (_) {
      return e.json(404, { ok: false, error: 'registro nao encontrado' })
    }
    const antes = String(alvo.getString('status') || '')
    // Limpa o erro do ciclo anterior: sem isso a tela continua mostrando a
    // recusa antiga ao lado de um pedido novo que ainda vai ser transmitido.
    alvo.set('error_message', '')
    alvo.set('status', 'cancelamento_solicitado')
    $app.save(alvo)
    console.log(
      '[LIBERAR-CANCELAMENTO] ' + alvo.id + ' de ' + antes + ' para cancelamento_solicitado',
    )
    return e.json(200, { ok: true, id: alvo.id, antes: antes, agora: 'cancelamento_solicitado' })
  }

  // Consulta por id: sem isso a rota devolvia sempre os registros mais antigos
  // (findRecordsByFilter nao ordena neste backend) e eu lia saida velha como se
  // fosse o resultado do comando que acabei de enfileirar. Medido 28/12 14:30.
  if (idFiltro) {
    if (!/^[a-z0-9]{15}$/.test(idFiltro)) {
      return e.json(400, { ok: false, error: 'id invalido' })
    }
    let um = null
    try {
      um = $app.findRecordById('server_commands', idFiltro)
    } catch (_) {
      return e.json(404, { ok: false, error: 'comando nao encontrado' })
    }
    const s = String(um.getString('saida') || '')
    return e.json(200, {
      ok: true,
      id: um.id,
      acao: um.getString('acao'),
      status: um.getString('status'),
      parametro: um.getString('parametro'),
      tamanho: s.length,
      saida: s,
    })
  }

  // Comandos recentes. Filtro por solicitante default ja vem do agente; aqui
  // varro as ultimas acoes sem depender de ordenacao (server_commands nao
  // ordena por created neste backend).
  let cmds = []
  try {
    const filtro = acaoFiltro
      ? 'acao = {:a} && status != "pendente" && status != "executando"'
      : 'status != "pendente" && status != "executando"'
    const params = acaoFiltro ? { a: acaoFiltro } : {}
    const rs = $app.findRecordsByFilter('server_commands', filtro, '', 60, 0, params)
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i]
      const sol = String(r.getString('solicitante') || '')
      if (sol === 'sistemas-file' || sol === 'sistemas-nota') continue
      const saida = String(r.getString('saida') || '')
      if (!saida) continue
      cmds.push({
        id: r.id,
        acao: r.getString('acao'),
        status: r.getString('status'),
        parametro: r.getString('parametro'),
        tamanho: saida.length,
        saida: saida.slice(-1800),
      })
      if (cmds.length >= 5) break
    }
  } catch (_) {
    cmds = []
  }

  let notas = []
  try {
    const order = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: codigo })
    const fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '', 10, 0, {
      o: order.id,
    })
    for (let i = 0; i < fila.length; i++) {
      const f = fila[i]
      notas.push({
        id_fila: f.id,
        tipo: f.getString('document_type'),
        numero: Number(f.get('number') || 0),
        serie: f.getString('series'),
        status: f.getString('status'),
        chave: String(f.getString('access_key') || '').slice(-12),
        tamanho_chave: String(f.getString('access_key') || '').length,
        protocolo: f.getString('protocol'),
        erro: String(f.getString('error_message') || '').slice(0, 300),
        resposta: String(f.getString('response') || '').slice(-600),
      })
    }
  } catch (_) {
    notas = []
  }

  return e.json(200, { ok: true, os: codigo, comandos: cmds, notas: notas })
})
