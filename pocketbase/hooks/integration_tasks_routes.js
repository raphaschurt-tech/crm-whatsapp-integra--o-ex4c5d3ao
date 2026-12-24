// pocketbase/hooks/integration_tasks_routes.js
//
// FILA DE PENDÊNCIAS DE INTEGRAÇÃO (pedido do Raphael, 24/12/2026).
//
// Nasceu de um caso real: o Rodrigo, do Sicredi, pediu o processo da API Pix e
// disse que libera a senha provisória depois. Pedido de banco não pode morar no
// WhatsApp — precisa de dono, estado e próximo passo.
//
// Rotas (admin):
//   POST /backend/v1/integration-tasks/list  -> lista com contadores
//   POST /backend/v1/integration-tasks/save  -> cria ou atualiza um item
//
// JSVM: tudo inline dentro de cada callback.

routerAdd(
  'POST',
  '/backend/v1/integration-tasks/list',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    try {
      const soAbertas = req.somente_abertas !== false
      let lista = []
      try {
        lista = $app.findRecordsByFilter('integration_tasks', 'id != ""', '-created', 200, 0)
      } catch (err) {
        return e.json(500, { ok: false, error: 'Falha ao ler a fila: ' + String(err) })
      }

      const itens = []
      const resumo = { pendente: 0, em_andamento: 0, aguardando_terceiro: 0, concluido: 0 }
      for (let i = 0; i < lista.length; i++) {
        const r = lista[i]
        const st = String(r.getString('state') || 'pendente')
        if (resumo[st] !== undefined) resumo[st]++
        if (soAbertas && (st === 'concluido' || st === 'cancelado')) continue

        let feito = []
        try {
          const f = r.get('steps_done')
          if (Array.isArray(f)) feito = f
          else if (typeof f === 'string' && f.trim()) feito = JSON.parse(f)
        } catch (_) {}

        itens.push({
          id: r.id,
          title: r.getString('title'),
          area: r.getString('area'),
          state: st,
          contact_name: r.getString('contact_name'),
          contact_channel: r.getString('contact_channel'),
          source_note: r.getString('source_note'),
          next_step: r.getString('next_step'),
          owner_name: r.getString('owner_name'),
          due_date: r.getString('due_date'),
          priority: r.getString('priority'),
          docs_url: r.getString('docs_url'),
          blocked_by: r.getString('blocked_by'),
          steps_done: feito,
          created: r.getString('created'),
        })
      }

      return e.json(200, { ok: true, resumo: resumo, itens: itens })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)

routerAdd(
  'POST',
  '/backend/v1/integration-tasks/save',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    try {
      const col = $app.findCollectionByNameOrId('integration_tasks')
      let rec = null
      const id = String(req.id || '').trim()
      if (id) {
        try {
          rec = $app.findRecordById('integration_tasks', id)
        } catch (_) {
          return e.json(404, { ok: false, error: 'Item não encontrado.' })
        }
      } else {
        rec = new Record(col)
      }

      if (req.title !== undefined) rec.set('title', String(req.title).slice(0, 200))
      if (req.area !== undefined) rec.set('area', String(req.area))
      if (req.state !== undefined) rec.set('state', String(req.state))
      if (req.contact_name !== undefined)
        rec.set('contact_name', String(req.contact_name).slice(0, 120))
      if (req.contact_channel !== undefined)
        rec.set('contact_channel', String(req.contact_channel).slice(0, 200))
      if (req.source_note !== undefined)
        rec.set('source_note', String(req.source_note).slice(0, 4000))
      if (req.next_step !== undefined) rec.set('next_step', String(req.next_step).slice(0, 1000))
      if (req.owner_name !== undefined) rec.set('owner_name', String(req.owner_name).slice(0, 120))
      if (req.due_date !== undefined) rec.set('due_date', String(req.due_date))
      if (req.priority !== undefined) rec.set('priority', String(req.priority))
      if (req.docs_url !== undefined) rec.set('docs_url', String(req.docs_url).slice(0, 500))
      if (req.blocked_by !== undefined) rec.set('blocked_by', String(req.blocked_by).slice(0, 300))
      if (req.steps_done !== undefined) rec.set('steps_done', req.steps_done)

      if (!rec.getString('title')) {
        return e.json(400, { ok: false, error: 'O título é obrigatório.' })
      }
      if (!rec.getString('state')) rec.set('state', 'pendente')
      if (!rec.getString('priority')) rec.set('priority', 'media')

      $app.save(rec)
      console.log(
        '[INTEGRATION-TASK]',
        JSON.stringify({
          id: rec.id,
          title: rec.getString('title'),
          state: rec.getString('state'),
        }),
      )
      return e.json(200, { ok: true, id: rec.id })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)
