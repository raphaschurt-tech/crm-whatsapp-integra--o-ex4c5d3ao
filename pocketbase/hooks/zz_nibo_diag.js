// TEMPORARIO — diagnostico do primeiro sync do Nibo (parte 2).
// Lista as categorias do Nibo que ainda nao tem de-para, com a quantidade de
// lancamentos e o valor que estao parados em "sem categoria".
onBootstrap((e) => {
  e.next()
  try {
    const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
    if (!token) {
      console.log('[NIBODIAG2] sem token')
      return
    }
    const base = 'https://api.nibo.com.br/empresas/v1'
    const headers = { ApiToken: token, 'Content-Type': 'application/json' }

    function listar(rota) {
      const out = []
      let skip = 0
      for (let p = 0; p < 10; p++) {
        const res = $http.send({
          url: base + rota + '?$top=500&$skip=' + skip + '&$orderby=' + encodeURIComponent('name'),
          method: 'GET',
          headers: headers,
          timeout: 45,
        })
        if (res.statusCode !== 200) break
        const itens = (res.json && res.json.items) || []
        for (let i = 0; i < itens.length; i++) out.push(itens[i])
        if (itens.length < 500) break
        skip += 500
      }
      return out
    }

    const cats = listar('/categories')
    const links = $app.findRecordsByFilter('nibo_links', 'tipo = "categoria"', '', 2000, 0)
    const porNibo = {}
    for (let i = 0; i < links.length; i++) porNibo[links[i].getString('nibo_id')] = 1

    const semLink = []
    for (let i = 0; i < cats.length; i++) {
      const c = cats[i]
      if (!porNibo[String(c.id || '')]) semLink.push(String(c.name || ''))
    }
    console.log('[NIBODIAG2] categoriasNibo=' + cats.length + ' comLink=' + links.length)
    console.log('[NIBODIAG2] semLink ' + JSON.stringify(semLink.slice(0, 120)))

    // descricoes repetidas entre os sem categoria (para ver o que sao)
    const ap = $app.findRecordsByFilter(
      'accounts_payable',
      'origin = "nibo" && category = ""',
      '',
      5000,
      0,
    )
    const ar = $app.findRecordsByFilter(
      'accounts_receivable',
      'origin = "nibo" && category = ""',
      '',
      5000,
      0,
    )
    const cont = {}
    function conta(recs) {
      for (let i = 0; i < recs.length; i++) {
        const d = String(recs[i].getString('description') || '').slice(0, 40)
        if (!cont[d]) cont[d] = { qtd: 0, valor: 0 }
        cont[d].qtd++
        cont[d].valor += Number(recs[i].get('amount') || 0)
      }
    }
    conta(ap)
    conta(ar)
    const top = Object.keys(cont)
      .map((k) => ({ d: k, q: cont[k].qtd, v: Math.round(cont[k].valor) }))
      .sort((a, b) => b.v - a.v)
      .slice(0, 25)
    console.log('[NIBODIAG2] topSemCategoria ' + JSON.stringify(top))
  } catch (err) {
    console.log('[NIBODIAG2-ERR] ' + String(err).slice(0, 200))
  }
})
