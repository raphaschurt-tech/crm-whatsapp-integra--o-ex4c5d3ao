// TEMPORARIO — conferencia da DRE de novembro (2026-11) do CRM contra o onzset.
// Loga: (A) categorias do Nibo com lancamento em novembro e sem de-para;
// (B) DRE de novembro por dre_group nas duas pontas (pagar/receber);
// (C) o que esta sem categoria em novembro, por descricao.
// Apagar depois de ler.
onBootstrap((e) => {
  e.next()
  try {
    const ALVO = '2026-11'
    const catalogo = {}
    try {
      const cats = $app.findRecordsByFilter('financial_categories', 'id != ""', 'name', 1000, 0)
      for (let i = 0; i < cats.length; i++) {
        catalogo[cats[i].id] = {
          nome: cats[i].getString('name'),
          grupo: cats[i].getString('dre_group') || '',
        }
      }
    } catch (_) {}
    console.log('[DRENOV] categorias_catalogo=' + Object.keys(catalogo).length)

    // ---------- B/C: o que o CRM tem em novembro
    function medir(col) {
      const recs = $app.findRecordsByFilter(col, 'origin = "nibo"', '', 20000, 0)
      const porGrupo = {}
      const semCat = {}
      let total = 0
      let qtd = 0
      let semQtd = 0
      let semValor = 0
      let transfValor = 0
      let transfQtd = 0
      for (let i = 0; i < recs.length; i++) {
        const r = recs[i]
        if (String(r.getString('due_date') || '').slice(0, 7) !== ALVO) continue
        qtd++
        const v = Number(r.get('amount') || 0)
        total += v
        const desc = String(r.getString('description') || '')
        const descL = desc.toLowerCase()
        const ehTransf = descL.indexOf('transfer') >= 0 || descL.indexOf('entre contas') >= 0
        if (ehTransf) {
          transfValor += v
          transfQtd++
        }
        const catId = r.getString('category') || ''
        const cat = catId ? catalogo[catId] : null
        const g = cat && cat.grupo ? cat.grupo : ''
        if (!g) {
          semQtd++
          semValor += v
          const k = desc.slice(0, 45) || '(sem descricao)'
          if (!semCat[k]) semCat[k] = { q: 0, v: 0, catNome: cat ? cat.nome : '' }
          semCat[k].q++
          semCat[k].v += v
        } else {
          if (!porGrupo[g]) porGrupo[g] = 0
          porGrupo[g] += v
        }
      }
      const grupos = {}
      const gks = Object.keys(porGrupo)
      for (let i = 0; i < gks.length; i++) grupos[gks[i]] = Math.round(porGrupo[gks[i]] * 100) / 100
      const sem = Object.keys(semCat)
        .map((k) => ({
          d: k,
          q: semCat[k].q,
          v: Math.round(semCat[k].v * 100) / 100,
          cat: semCat[k].catNome,
        }))
        .sort((a, b) => b.v - a.v)
      return {
        qtd,
        total: Math.round(total * 100) / 100,
        grupos,
        semQtd,
        semValor: Math.round(semValor * 100) / 100,
        transfValor: Math.round(transfValor * 100) / 100,
        transfQtd,
        sem: sem.slice(0, 20),
      }
    }
    console.log('[DRENOV] PAGAR ' + JSON.stringify(medir('accounts_payable')))
    console.log('[DRENOV] RECEBER ' + JSON.stringify(medir('accounts_receivable')))

    // categorias usadas em novembro, por nome e grupo (para ver o que ja entrou)
    try {
      const ap = $app.findRecordsByFilter('accounts_payable', 'origin = "nibo"', '', 20000, 0)
      const ar = $app.findRecordsByFilter('accounts_receivable', 'origin = "nibo"', '', 20000, 0)
      const porCat = {}
      function soma(recs, tipo) {
        for (let i = 0; i < recs.length; i++) {
          const r = recs[i]
          if (String(r.getString('due_date') || '').slice(0, 7) !== ALVO) continue
          const catId = r.getString('category') || ''
          const c = catId ? catalogo[catId] : null
          const k = tipo + '|' + (c ? c.nome : '(sem categoria)')
          if (!porCat[k])
            porCat[k] = {
              t: tipo,
              nome: c ? c.nome : '(sem categoria)',
              g: c ? c.grupo : '',
              v: 0,
              q: 0,
            }
          porCat[k].v += Number(r.get('amount') || 0)
          porCat[k].q++
        }
      }
      soma(ap, 'pagar')
      soma(ar, 'receber')
      const lista = Object.keys(porCat)
        .map((k) => ({
          t: porCat[k].t,
          n: porCat[k].nome,
          g: porCat[k].g,
          v: Math.round(porCat[k].v * 100) / 100,
          q: porCat[k].q,
        }))
        .sort((a, b) => b.v - a.v)
      console.log('[DRENOV] PORCAT ' + JSON.stringify(lista))
    } catch (err) {
      console.log('[DRENOV-ERR-PORCAT] ' + String(err).slice(0, 200))
    }

    // ---------- A: categorias do Nibo com lancamento em novembro sem de-para
    try {
      const token = String($secrets.get('NIBO_API_TOKEN') || '').trim()
      if (!token) {
        console.log('[DRENOV] sem NIBO_API_TOKEN')
        return
      }
      const base = 'https://api.nibo.com.br/empresas/v1'
      const headers = { ApiToken: token, 'Content-Type': 'application/json' }
      function chamar(rota, filtro, orderby) {
        let out = []
        let skip = 0
        for (let p = 0; p < 20; p++) {
          let url =
            base + rota + '?$top=500&$skip=' + skip + '&$orderby=' + encodeURIComponent(orderby)
          if (filtro) url += '&$filter=' + encodeURIComponent(filtro)
          const res = $http.send({ url: url, method: 'GET', headers: headers, timeout: 45 })
          if (res.statusCode !== 200) {
            return { erro: 'HTTP ' + res.statusCode, itens: out }
          }
          const itens = (res.json && res.json.items) || []
          for (let i = 0; i < itens.length; i++) out.push(itens[i])
          if (itens.length < 500) break
          skip += 500
        }
        return { erro: '', itens: out }
      }
      const linkCat = {}
      try {
        const links = $app.findRecordsByFilter('nibo_links', 'tipo = "categoria"', '', 5000, 0)
        for (let i = 0; i < links.length; i++)
          linkCat[links[i].getString('nibo_id')] = links[i].getString('crm_id')
      } catch (_) {}
      console.log('[DRENOV] links_categoria=' + Object.keys(linkCat).length)

      const filtro = 'year(dueDate) eq 2026 AND month(dueDate) eq 11'
      const resumoNibo = {}
      function coleta(rota, tipo) {
        const r = chamar(rota, filtro, 'dueDate')
        if (r.erro) {
          console.log('[DRENOV] erro ' + rota + ' ' + r.erro)
          return
        }
        for (let i = 0; i < r.itens.length; i++) {
          const it = r.itens[i]
          const cid = it.category && it.category.id ? String(it.category.id) : ''
          const cnome =
            it.category && it.category.name ? String(it.category.name) : '(sem categoria no Nibo)'
          const k = tipo + '|' + (cid || 'vazio')
          if (!resumoNibo[k]) {
            resumoNibo[k] = { t: tipo, cid: cid, nome: cnome, link: !!linkCat[cid], v: 0, q: 0 }
          }
          resumoNibo[k].v += Number(it.value || 0)
          resumoNibo[k].q++
        }
      }
      coleta('/schedules/debit', 'pagar')
      coleta('/schedules/credit', 'receber')
      const semLink = Object.keys(resumoNibo)
        .map((k) => ({
          t: resumoNibo[k].t,
          nome: resumoNibo[k].nome,
          v: Math.round(resumoNibo[k].v * 100) / 100,
          q: resumoNibo[k].q,
          link: resumoNibo[k].link,
        }))
        .filter((x) => !x.link)
        .sort((a, b) => b.v - a.v)
      console.log('[DRENOV] NIBO_SEM_LINK ' + JSON.stringify(semLink.slice(0, 40)))
      const comLink = Object.keys(resumoNibo)
        .map((k) => resumoNibo[k])
        .filter((x) => x.link)
        .map((x) => ({ t: x.t, nome: x.nome, v: Math.round(x.v * 100) / 100, q: x.q }))
        .sort((a, b) => b.v - a.v)
      console.log('[DRENOV] NIBO_COM_LINK ' + JSON.stringify(comLink.slice(0, 40)))
    } catch (err) {
      console.log('[DRENOV-ERR-NIBO] ' + String(err).slice(0, 250))
    }
  } catch (err) {
    console.log('[DRENOV-ERR] ' + String(err).slice(0, 250))
  }
})
