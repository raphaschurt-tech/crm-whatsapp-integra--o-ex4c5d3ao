// POST /backend/v1/nibo/estado
//
// Estado da integracao com o Nibo para a tela: se o token esta salvo, ultimo
// sync, quantos lancamentos ja foram enviados e o que falta de de-para.
// Tambem devolve as listas do Nibo (categorias, fornecedores, clientes, contas)
// para a tela montar o de-para.
//
// REGRA DO JSVM: tudo inline dentro do callback.
routerAdd(
  'POST',
  '/backend/v1/nibo/estado',
  (e) => {
    const auth = e.auth
    if (!auth || String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }

    let body = {}
    try {
      body = e.requestInfo().body || {}
    } catch (_) {}
    const buscarListas = body.listar === true

    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {}
    // A chave mora no segredo de ambiente: aqui so dizemos se existe.
    // O valor nunca e devolvido por esta rota.
    const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()

    const saida = {
      ok: true,
      chave_configurada: Boolean(token),
      enviar_liberado: String($secrets.get('NIBO_ESCRITA_LIBERADA') || '').trim() === 'sim',
      ativo: st ? st.get('nibo_enabled') === true : false,
      pausado: st ? st.get('nibo_sync_paused') === true : false,
      ultimo_sync: st ? String(st.getString('nibo_last_sync_at') || '') : '',
      ultimo_status: st ? String(st.getString('nibo_last_sync_status') || '') : '',
      ultima_mensagem: st ? String(st.getString('nibo_last_sync_message') || '') : '',
      contagem: {},
      links: {},
      nibo: {},
      pendencias: [],
    }

    try {
      saida.contagem.pagar = $app.findRecordsByFilter(
        'accounts_payable',
        'id != ""',
        '',
        20000,
        0,
      ).length
      saida.contagem.receber = $app.findRecordsByFilter(
        'accounts_receivable',
        'id != ""',
        '',
        20000,
        0,
      ).length
      saida.contagem.pagar_nibo = $app.findRecordsByFilter(
        'accounts_payable',
        'nibo_schedule_id != ""',
        '',
        20000,
        0,
      ).length
      saida.contagem.receber_nibo = $app.findRecordsByFilter(
        'accounts_receivable',
        'nibo_schedule_id != ""',
        '',
        20000,
        0,
      ).length
      saida.contagem.pagar_nibo_erro = $app.findRecordsByFilter(
        'accounts_payable',
        'nibo_sync_status = "erro"',
        '',
        20000,
        0,
      ).length
      saida.contagem.receber_nibo_erro = $app.findRecordsByFilter(
        'accounts_receivable',
        'nibo_sync_status = "erro"',
        '',
        20000,
        0,
      ).length
    } catch (_) {}

    let links = []
    try {
      links = $app.findRecordsByFilter('nibo_links', 'id != ""', '', 3000, 0)
    } catch (_) {}
    const porTipo = { categoria: [], fornecedor: [], cliente: [], conta: [] }
    for (let i = 0; i < links.length; i++) {
      const l = links[i]
      const t = l.getString('tipo') || ''
      if (!porTipo[t]) porTipo[t] = []
      porTipo[t].push({
        id: l.id,
        crm_id: l.getString('crm_id') || '',
        nibo_id: l.getString('nibo_id') || '',
        nome_crm: l.getString('nome_crm') || '',
        nome_nibo: l.getString('nome_nibo') || '',
      })
    }
    saida.links = porTipo

    // categorias e contas do CRM (para a tela oferecer no de-para)
    const catCrm = []
    try {
      const cs = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 500, 0)
      for (let i = 0; i < cs.length; i++) {
        catCrm.push({
          id: cs[i].id,
          nome: cs[i].getString('name') || '',
          grupo: cs[i].getString('dre_group') || '',
        })
      }
    } catch (_) {}
    saida.crm_categorias = catCrm

    const contasCrm = []
    try {
      const bs = $app.findRecordsByFilter('bank_accounts', 'id != ""', 'nickname', 200, 0)
      for (let i = 0; i < bs.length; i++) {
        contasCrm.push({
          id: bs[i].id,
          nome: bs[i].getString('nickname') || '',
          nibo_account_id: bs[i].getString('nibo_account_id') || '',
        })
      }
    } catch (_) {}
    saida.crm_contas = contasCrm

    // listas do Nibo (so quando pedido e com token)
    if (buscarListas && token) {
      const base = 'https://api.nibo.com.br/empresas/v1'
      const headers = { ApiToken: token, 'Content-Type': 'application/json' }
      function listar(rota, campo) {
        const out = []
        let skip = 0
        try {
          for (let p = 0; p < 20; p++) {
            const res = $http.send({
              url:
                base + rota + '?$top=500&$skip=' + skip + '&$orderby=' + encodeURIComponent(campo),
              method: 'GET',
              headers: headers,
              timeout: 45,
            })
            if (res.statusCode !== 200) return { erro: 'HTTP ' + res.statusCode, itens: out }
            const itens = (res.json && res.json.items) || []
            for (let i = 0; i < itens.length; i++) out.push(itens[i])
            if (itens.length < 500) break
            skip += 500
          }
          return { erro: '', itens: out }
        } catch (err) {
          return { erro: String(err).slice(0, 150), itens: out }
        }
      }

      const c = listar('/categories', 'name')
      saida.nibo.categorias = c.itens.map((x) => ({
        id: String(x.id || ''),
        nome: String(x.name || ''),
      }))
      if (c.erro) saida.nibo.erro_categorias = c.erro

      const f = listar('/suppliers', 'name')
      saida.nibo.fornecedores = f.itens.map((x) => ({
        id: String(x.id || ''),
        nome: String(x.name || ''),
      }))
      if (f.erro) saida.nibo.erro_fornecedores = f.erro

      const cl = listar('/customers', 'name')
      saida.nibo.clientes = cl.itens.map((x) => ({
        id: String(x.id || ''),
        nome: String(x.name || ''),
      }))
      if (cl.erro) saida.nibo.erro_clientes = cl.erro

      const a = listar('/accounts', 'name')
      saida.nibo.contas = a.itens.map((x) => ({
        id: String(x.id || ''),
        nome: String(x.name || ''),
        saldo: Number(x.openBalance || 0),
      }))
      if (a.erro) saida.nibo.erro_contas = a.erro
    }

    // importados: os lancamentos mais recentes que vieram do Nibo (somente leitura)
    try {
      const ap = $app.findRecordsByFilter('accounts_payable', 'origin = "nibo"', '-due_date', 30, 0)
      const ar = $app.findRecordsByFilter(
        'accounts_receivable',
        'origin = "nibo"',
        '-due_date',
        30,
        0,
      )
      for (let i = 0; i < ap.length; i++) {
        saida.pendencias.push({
          colecao: 'accounts_payable',
          id: ap[i].id,
          descricao: ap[i].getString('description') || '',
          valor: Number(ap[i].get('amount') || 0),
          venc: String(ap[i].getString('due_date') || '').slice(0, 10),
          status: ap[i].getString('status') || '',
          category: ap[i].getString('category') || '',
          supplier: ap[i].getString('supplier') || '',
          bank_account_id: ap[i].getString('bank_account_id') || '',
          nibo_sync_status: ap[i].getString('nibo_sync_status') || '',
          nibo_sync_error: ap[i].getString('nibo_sync_error') || '',
        })
      }
      for (let i = 0; i < ar.length; i++) {
        saida.pendencias.push({
          colecao: 'accounts_receivable',
          id: ar[i].id,
          descricao: ar[i].getString('description') || '',
          valor: Number(ar[i].get('amount') || 0),
          venc: String(ar[i].getString('due_date') || '').slice(0, 10),
          status: ar[i].getString('status') || '',
          category: ar[i].getString('category') || '',
          supplier: ar[i].getString('customer') || '',
          bank_account_id: ar[i].getString('bank_account_id') || '',
          nibo_sync_status: ar[i].getString('nibo_sync_status') || '',
          nibo_sync_error: ar[i].getString('nibo_sync_error') || '',
        })
      }
    } catch (_) {}

    return e.json(200, saida)
  },
  $apis.requireAuth(),
)
