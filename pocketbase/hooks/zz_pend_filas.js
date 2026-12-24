// TEMPORARIO — detalhe das filas que estao com erro/pendencia. Removida logo depois.
routerAdd('GET', '/backend/v1/pend/filas', (e) => {
  const tok = String(e.request.url.query().get('t') || '')
  let esperado = ''
  try {
    esperado = String($secrets.get('PEND_MEDICAO_TOKEN') || '')
  } catch (_) {
    esperado = ''
  }
  if (!esperado || tok !== esperado) return e.json(404, { ok: false })

  const listar = (col, filtro, sort, lim) => {
    try {
      return $app.findRecordsByFilter(col, filtro || 'id != ""', sort || '-created', lim || 200, 0)
    } catch (_) {
      return []
    }
  }
  const out = {}

  out.dfe_erro = listar('dfe_command_queue', 'status = "erro"', '-created', 20).map((r) => ({
    tipo: r.getString('command_type') || r.getString('type'),
    criado: String(r.getString('created') || '').slice(0, 19),
    erro: String(
      r.getString('error') || r.getString('last_error') || r.getString('result') || '',
    ).slice(0, 220),
  }))

  out.ingest_erro = listar('nfe_ingest_queue', 'status = "erro"', '-created', 20).map((r) => ({
    chave: String(r.getString('access_key') || '').slice(0, 12),
    criado: String(r.getString('created') || '').slice(0, 19),
    erro: String(r.getString('error') || r.getString('notes') || '').slice(0, 220),
  }))

  const pq = listar('nfe_price_queue', 'status = "pendente"', '-created', 500)
  const t = {}
  for (let i = 0; i < pq.length; i++) {
    const k = pq[i].getString('item_type') || '(vazio)'
    t[k] = (t[k] || 0) + 1
  }
  out.price_queue = {
    total: pq.length,
    por_tipo: t,
    amostra: pq
      .slice(0, 5)
      .map((r) => ({
        d: r.getString('description').slice(0, 60),
        tipo: r.getString('item_type'),
        st: r.getString('status'),
      })),
  }

  const inbox = listar('nfe_email_inbox', 'status = "erro"', '-created', 50)
  out.inbox_erro = {
    total: inbox.length,
    amostra: inbox
      .slice(0, 5)
      .map((r) => ({
        assunto: String(r.getString('subject') || '').slice(0, 60),
        tent: Number(r.get('retry_count') || 0),
      })),
  }
  const inboxSem = listar('nfe_email_inbox', 'status = "sem_xml"', '-created', 500)
  out.inbox_sem_xml = { total: inboxSem.length }

  return e.json(200, out)
})
