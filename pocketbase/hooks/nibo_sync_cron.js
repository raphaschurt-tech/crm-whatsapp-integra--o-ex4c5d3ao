// Sync agendado do Nibo (Nibo -> CRM).
// Roda todo dia as 09:00 UTC = 06:00 de Brasilia, antes do pessoal abrir.
//
// A regra do JSVM nao deixa uma rota chamar a funcao de outra, entao a logica
// esta repetida aqui (como em souis_sync_cron). Se mudar uma, mude a outra.
// Pausa: settings.nibo_sync_paused = true. Sem token: nao roda.
cronAdd('nibo-sync-diario', '* * * * *', () => {
  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {}
  if (!st) return
  if (st.get('nibo_sync_paused') === true) {
    console.log('[NIBO-CRON] pausado')
    return
  }
  // Nao depende mais de settings.nibo_enabled: o que liga a integracao e a
  // chave estar no ambiente (NIBO_API_TOKEN). Para parar, nibo_sync_paused.
  // chave lida do segredo de ambiente (nunca do banco, nunca da tela)
  const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
  if (!token) {
    console.log('[NIBO-CRON] segredo NIBO_API_TOKEN ausente')
    return
  }

  const agoraBrt = new Date(Date.now() - 3 * 3600 * 1000)
  const mesesLista = []
  for (let i = 0; i < 2; i++) {
    const d = new Date(agoraBrt.getUTCFullYear(), agoraBrt.getUTCMonth() - i, 1)
    mesesLista.push({ ano: d.getUTCFullYear(), mes: d.getUTCMonth() + 1 })
  }

  const base = 'https://api.nibo.com.br/empresas/v1'
  const headers = { ApiToken: token, 'Content-Type': 'application/json' }

  function chamar(rota, filtro, orderby) {
    let out = []
    let skip = 0
    for (let p = 0; p < 20; p++) {
      let url = base + rota + '?$top=500&$skip=' + skip + '&$orderby=' + encodeURIComponent(orderby)
      if (filtro) url += '&$filter=' + encodeURIComponent(filtro)
      let res = null
      try {
        res = $http.send({ url: url, method: 'GET', headers: headers, timeout: 45 })
      } catch (err) {
        return { erro: String(err).slice(0, 150), itens: out }
      }
      if (res.statusCode !== 200) return { erro: 'HTTP ' + res.statusCode, itens: out }
      const itens = (res.json && res.json.items) || []
      for (let i = 0; i < itens.length; i++) out.push(itens[i])
      if (itens.length < 500) break
      skip += 500
    }
    return { erro: '', itens: out }
  }

  const norm = (s) =>
    String(s || '')
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')

  const catPorNome = {}
  try {
    const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
    for (let i = 0; i < cats.length; i++) catPorNome[norm(cats[i].getString('name'))] = cats[i].id
  } catch (_) {}

  const linkCat = {}
  try {
    const links = $app.findRecordsByFilter('nibo_links', 'id != ""', '', 2000, 0)
    for (let i = 0; i < links.length; i++) {
      if (links[i].getString('tipo') === 'categoria') {
        linkCat[links[i].getString('nibo_id')] = links[i].getString('crm_id')
      }
    }
  } catch (_) {}

  // nomes do Nibo equivalentes a uma categoria do CRM (igual ao nibo_sync.js)
  const apelidos = {
    'receita com vendas': 'Venda de Peças',
    fornecedores: 'Fornecedores de Peças (NF-e)',
    icms: 'ICMS (DARE)',
    inss: 'INSS Patronal',
    'juros pagos': 'Juros pagos',
    'consumo de agua': 'Água e Saneamento',
    'consumo de energia': 'Energia Elétrica',
    consultoria: 'Consultoria Empresarial',
    'servicos terceirizados': 'Serviços de Terceiros e Manutenção',
    'simples nacional': 'Simples Nacional (DAS)',
    telefone: 'Internet e Telefonia',
    'telefonia e internet': 'Internet e Telefonia',
    'seguro de vida itau': 'Seguros',
    'compra de equipamento': 'Investimentos',
  }
  function catDoNibo(nomeNibo) {
    const chave = norm(nomeNibo)
    if (catPorNome[chave]) return catPorNome[chave]
    const alvo = apelidos[chave]
    if (alvo) return catPorNome[norm(alvo)] || ''
    return ''
  }

  const catsNibo = {}
  try {
    const r = chamar('/categories', '', 'name')
    for (let i = 0; i < r.itens.length; i++) {
      const c = r.itens[i]
      catsNibo[String(c.id || '')] = String(c.name || '')
    }
    for (let i = 0; i < r.itens.length; i++) {
      const c = r.itens[i]
      const nid = String(c.id || '')
      if (linkCat[nid]) continue
      const cid = catDoNibo(c.name)
      if (!cid) continue
      const rec = new Record($app.findCollectionByNameOrId('nibo_links'))
      rec.set('tipo', 'categoria')
      rec.set('crm_id', cid)
      rec.set('nibo_id', nid)
      rec.set('nome_nibo', String(c.name || ''))
      try {
        $app.save(rec)
        linkCat[nid] = cid
      } catch (_) {}
    }
  } catch (_) {}

  let criados = 0
  let atualizados = 0
  let erros = 0
  let semCat = 0

  function upsert(col, item, baixas) {
    const sid = String(item.scheduleId || '')
    if (!sid) return
    const pago = item.isPaid === true
    const catNibo = item.category && item.category.id ? String(item.category.id) : ''
    const crmCat = catNibo
      ? linkCat[catNibo] || catPorNome[norm(item.category && item.category.name)] || ''
      : ''
    let existente = null
    try {
      const achou = $app.findRecordsByFilter(col, 'nibo_schedule_id = {:s}', '', 1, 0, { s: sid })
      if (achou.length > 0) existente = achou[0]
    } catch (_) {}
    const rec = existente || new Record($app.findCollectionByNameOrId(col))
    rec.set(
      'description',
      String(
        item.description || (item.category && item.category.name) || 'Lancamento do Nibo',
      ).slice(0, 200),
    )
    rec.set('amount', Number(item.value || 0))
    rec.set('due_date', String(item.dueDate || '').slice(0, 10) + ' 12:00:00.000Z')
    rec.set('status', pago ? 'pago' : 'pendente')
    rec.set(
      'supplier_name',
      String((item.stakeholder && item.stakeholder.name) || '').slice(0, 200),
    )
    if (crmCat) rec.set('category', crmCat)
    rec.set('origin', 'nibo')
    rec.set('nibo_schedule_id', sid)
    rec.set('nibo_sync_status', 'importado')
    rec.set('nibo_synced_at', new Date().toISOString().replace('T', ' ').slice(0, 19) + '.000Z')
    if (pago) {
      const b = baixas[sid]
      if (b && b.date) rec.set('paid_at', String(b.date).slice(0, 10) + ' 12:00:00.000Z')
    }
    try {
      $app.save(rec)
      if (existente) atualizados++
      else criados++
      if (!crmCat) semCat++
    } catch (err) {
      erros++
      console.log('[NIBO-CRON] erro ao gravar: ' + String(err).slice(0, 150))
    }
  }

  for (let mi = 0; mi < mesesLista.length; mi++) {
    const m = mesesLista[mi]
    const filtro = 'year(dueDate) eq ' + m.ano + ' AND month(dueDate) eq ' + m.mes

    const deb = chamar('/schedules/debit', filtro, 'dueDate')
    const pag = chamar(
      '/payments',
      'year(date) eq ' + m.ano + ' AND month(date) eq ' + m.mes,
      'date',
    )
    const baixasDeb = {}
    for (let i = 0; i < pag.itens.length; i++) {
      const s = String(pag.itens[i].scheduleId || '')
      if (s && !baixasDeb[s]) baixasDeb[s] = { date: pag.itens[i].date }
    }
    for (let i = 0; i < deb.itens.length; i++) upsert('accounts_payable', deb.itens[i], baixasDeb)

    const cre = chamar('/schedules/credit', filtro, 'dueDate')
    const rec = chamar(
      '/receipts',
      'year(date) eq ' + m.ano + ' AND month(date) eq ' + m.mes,
      'date',
    )
    const baixasCre = {}
    for (let i = 0; i < rec.itens.length; i++) {
      const s = String(rec.itens[i].scheduleId || '')
      if (s && !baixasCre[s]) baixasCre[s] = { date: rec.itens[i].date }
    }
    for (let i = 0; i < cre.itens.length; i++)
      upsert('accounts_receivable', cre.itens[i], baixasCre)
  }

  try {
    st.set('nibo_last_sync_at', new Date().toISOString().replace('T', ' ').slice(0, 19) + '.000Z')
    st.set('nibo_last_sync_status', erros > 0 ? 'parcial' : 'ok')
    st.set(
      'nibo_last_sync_message',
      'cron: ' +
        criados +
        ' novo(s), ' +
        atualizados +
        ' atualizado(s), ' +
        semCat +
        ' sem categoria, ' +
        erros +
        ' erro(s)',
    )
    $app.save(st)
  } catch (_) {}

  console.log(
    '[NIBO-CRON] criados=' +
      criados +
      ' atualizados=' +
      atualizados +
      ' semCategoria=' +
      semCat +
      ' erros=' +
      erros,
  )
})
