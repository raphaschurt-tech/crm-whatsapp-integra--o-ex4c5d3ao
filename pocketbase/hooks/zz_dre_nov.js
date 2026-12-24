// TEMPORARIO — checagens finais: sync do Nibo, link de telefonia e itens pagos sem baixa.
onBootstrap((e) => {
  e.next()
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    console.log(
      '[DRE4] sync=' +
        JSON.stringify({
          at: st.getString('nibo_last_sync_at'),
          status: st.getString('nibo_last_sync_status'),
          msg: st.getString('nibo_last_sync_message'),
          paused: st.get('nibo_sync_paused'),
        }),
    )
  } catch (err) {
    console.log('[DRE4-ERR-SETTINGS] ' + String(err).slice(0, 150))
  }

  // ligacoes existentes que mencionam telefone
  try {
    const links = $app.findRecordsByFilter('nibo_links', 'tipo = "categoria"', '', 5000, 0)
    const tel = []
    for (let i = 0; i < links.length; i++) {
      if (String(links[i].getString('nome_nibo')).toLowerCase().indexOf('telefon') >= 0) {
        tel.push({
          nibo_id: links[i].getString('nibo_id'),
          nome_nibo: links[i].getString('nome_nibo'),
          crm: links[i].getString('crm_id'),
        })
      }
    }
    console.log('[DRE4] LINKS_TEL ' + JSON.stringify(tel))
  } catch (err) {
    console.log('[DRE4-ERR-LINKS] ' + String(err).slice(0, 150))
  }

  // nomes exatos das categorias do Nibo com telefone (codigo de caractere incluido)
  try {
    const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
    const res = $http.send({
      url: 'https://api.nibo.com.br/empresas/v1/categories?$top=500&$orderby=name',
      method: 'GET',
      headers: { ApiToken: token },
      timeout: 40,
    })
    const itens = (res.json && res.json.items) || []
    const tel = []
    for (let i = 0; i < itens.length; i++) {
      const n = String(itens[i].name || '')
      if (n.toLowerCase().indexOf('telefon') >= 0 || n.toLowerCase().indexOf('internet') >= 0) {
        tel.push({
          id: String(itens[i].id),
          nome: n,
          codigos: n
            .split('')
            .map((c) => c.charCodeAt(0))
            .join(','),
        })
      }
    }
    console.log('[DRE4] NIBO_TEL ' + JSON.stringify(tel))
  } catch (err) {
    console.log('[DRE4-ERR-NIBO] ' + String(err).slice(0, 150))
  }

  // itens do Nibo marcados como pagos sem data de baixa (base inteira)
  try {
    const cols = ['accounts_payable', 'accounts_receivable']
    for (let c = 0; c < cols.length; c++) {
      const recs = $app.findRecordsByFilter(
        cols[c],
        'origin = "nibo" && status = "pago"',
        '',
        20000,
        0,
      )
      const semBaixa = []
      let total = 0
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (String(r.getString('paid_at') || '') !== '') continue
        total += Number(r.get('amount') || 0)
        semBaixa.push({
          v: Math.round(Number(r.get('amount') || 0) * 100) / 100,
          venc: String(r.getString('due_date') || '').slice(0, 10),
          d: String(r.getString('description') || '').slice(0, 35),
        })
      }
      console.log(
        '[DRE4] SEM_BAIXA ' +
          cols[c] +
          ' qtd=' +
          semBaixa.length +
          ' total=' +
          Math.round(total * 100) / 100 +
          ' ' +
          JSON.stringify(semBaixa.slice(0, 12)),
      )
    }
  } catch (err) {
    console.log('[DRE4-ERR-BAIXA] ' + String(err).slice(0, 150))
  }
})
