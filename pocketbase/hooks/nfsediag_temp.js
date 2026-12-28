// TEMPORARIO — estado do worker na VPS + fila fiscal, para eu conferir sozinho.
// Rota: /backend/v1/nfsediag?chave=...&os=PED-0013
//
// POR QUE EXISTE: preciso saber se a VPS ja instalou a versao com CANCELAMENTO
// antes de o dono clicar em "cancelar faturamento". Sem isso eu so saberia
// depois — e cancelamento de nota nao e lugar para supor.
//
// Devolve: os ultimos comandos da fila com a saida que o AGENTE da VPS gravou
// (que inclui a versao instalada), e o estado da fila fiscal da OS.
//
// Vira stub 404 quando o ciclo fechar.

routerAdd('GET', '/backend/v1/nfsediag', (e) => {
  const q = e.request.url.query()
  if (String(q.get('chave') || '').trim() !== 'k7f3a91b2c') {
    return e.json(404, { ok: false, error: 'nao encontrado' })
  }

  const codigo = String(q.get('os') || 'PED-0013').trim()

  // ultimos comandos: a saida do `status` diz a versao instalada na VPS
  let cmds = []
  try {
    const rs = $app.findRecordsByFilter('server_commands', "solicitante = 'sistemas'", '', 30, 0)
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i]
      const st = String(r.getString('status') || '')
      if (st === 'pendente' || st === 'executando') continue
      cmds.push({
        id: r.id,
        acao: r.getString('acao'),
        status: st,
        saida: String(r.getString('saida') || '').slice(0, 1500),
      })
      if (cmds.length >= 3) break
    }
  } catch (_) {
    cmds = []
  }

  // estado da fila fiscal da OS
  let notas = []
  try {
    const order = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: codigo })
    const fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '', 10, 0, {
      o: order.id,
    })
    for (let i = 0; i < fila.length; i++) {
      const f = fila[i]
      notas.push({
        tipo: f.getString('document_type'),
        numero: Number(f.get('number') || 0),
        serie: f.getString('series'),
        status: f.getString('status'),
        chave: String(f.getString('access_key') || '').slice(-12),
        protocolo: f.getString('protocol'),
        erro: String(f.getString('error_message') || '').slice(0, 300),
      })
    }
  } catch (_) {
    notas = []
  }

  return e.json(200, { ok: true, os: codigo, comandos: cmds, notas: notas })
})
