// 0272 — Recupera o NCM e o CEST de cada item das notas JA guardadas.
//
// NOTA DE NUMERACAO (25/12): escrito originalmente como 0271 na arvore, mas o
// banco registrou como 0272 — o 0271 ja estava ocupado por outra migration.
// Renomeado para casar com o banco; sem isso o deploy reexecutaria a cada
// publish. Ver o comentario no topo de 0274 para a explicacao completa.
//
// O QUE ACONTECEU (medido em 24/12/2026):
//   nfe_processed tem 41 notas e 108 itens gravados em raw_items. Desses,
//   apenas 90 tinham NCM na versao antiga do leitor. O XML esta guardado em
//   xml_payload e traz o <NCM> de cada <det>. O dado nunca faltou — a versao
//   antiga do pipeline simplesmente nao copiava o NCM para o item.
//
// O QUE ESTA MIGRATION FAZ:
//   Le o xml_payload de cada nota, extrai por item o NCM, o CEST, o CFOP e o
//   codigo tributario (CSOSN/CST) e reescreve o raw_items da nota com esses
//   campos preenchidos. Mantem o que ja existia (quantidade, custo, descricao,
//   agregacao de itens repetidos) e so completa o que estava vazio.
//
//   Nao mexe em estoque, nao mexe em conta a pagar, nao mexe em preco.
//
// O QUE ELA NAO FAZ (e por que):
//   Nao preenche o cadastro do produto. O de-para item da nota -> produto passa
//   por nfe_product_mappings e pelo codigo reduzido, e o Raphael esta revisando
//   isso a mao na planilha dele. Escrever NCM no produto por conta propria
//   arriscaria trocar o NCM de um produto por outro parecido.
migrate(
  (app) => {
    const resumo = {
      notas: 0,
      notas_com_xml: 0,
      itens_antes: 0,
      itens_depois: 0,
      com_ncm_antes: 0,
      com_ncm_depois: 0,
      com_cest_depois: 0,
      notas_sem_xml: 0,
      notas_xml_truncado: 0,
    }

    function limpa(s) {
      return String(s === null || s === undefined ? '' : s).trim()
    }
    function digitos(s) {
      return String(s || '').replace(/\D/g, '')
    }
    // valor da primeira ocorrencia de <tag>...</tag> dentro do trecho
    function tag(trecho, nome) {
      if (!trecho) return ''
      const re = new RegExp('<' + nome + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + nome + '>', 'i')
      const m = trecho.match(re)
      return m && m[1] ? limpa(m[1]) : ''
    }
    // todos os blocos <tag ...>...</tag>
    function blocos(trecho, nome) {
      const out = []
      if (!trecho) return out
      const re = new RegExp('<' + nome + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + nome + '>', 'gi')
      let m
      while ((m = re.exec(trecho)) !== null) out.push(m[1])
      return out
    }

    // ---- raw_items pode vir como texto, array de bytes ou objeto de bytes
    function textoRaw(v) {
      if (typeof v === 'string') return v
      if (Array.isArray(v)) {
        let s = ''
        for (let i = 0; i < v.length; i++) s += String.fromCharCode(Number(v[i]) || 0)
        return s
      }
      if (v && typeof v === 'object') {
        const chaves = Object.keys(v)
        if (chaves.length && /^\d+$/.test(chaves[0])) {
          let s = ''
          for (let i = 0; i < chaves.length; i++)
            s += String.fromCharCode(Number(v[String(i)]) || 0)
          return s
        }
      }
      return ''
    }

    function lerItens(rec) {
      const txt = textoRaw(rec.get('raw_items'))
      if (!txt) return []
      try {
        const v = JSON.parse(txt)
        if (Array.isArray(v)) return v.filter((x) => x && typeof x === 'object')
      } catch (_) {}
      return []
    }

    let notas = []
    try {
      notas = app.findRecordsByFilter('nfe_processed', 'id != ""', 'created', 500, 0)
    } catch (err) {
      console.log('[0272-ERR] listar notas: ' + String(err).slice(0, 160))
    }
    resumo.notas = notas.length

    for (let i = 0; i < notas.length; i++) {
      const rec = notas[i]
      const xml = String(rec.getString('xml_payload') || '')
      const itensAtuais = lerItens(rec)

      let antesComNcm = 0
      for (let j = 0; j < itensAtuais.length; j++) {
        if (digitos(itensAtuais[j].ncm).length === 8) antesComNcm++
      }
      resumo.itens_antes += itensAtuais.length
      resumo.com_ncm_antes += antesComNcm

      if (!xml) {
        resumo.notas_sem_xml++
        resumo.itens_depois += itensAtuais.length
        resumo.com_ncm_depois += antesComNcm
        continue
      }
      resumo.notas_com_xml++

      const dets = blocos(xml, 'det')
      if (!dets.length) {
        resumo.notas_xml_truncado++
        resumo.itens_depois += itensAtuais.length
        resumo.com_ncm_depois += antesComNcm
        continue
      }

      // mapa por cProd||cfop, igual ao agrupamento que o pipeline usa
      const doXml = {}
      for (let d = 0; d < dets.length; d++) {
        const det = dets[d]
        const prod = tag(det, 'prod')
        const cProd = limpa(tag(prod, 'cProd'))
        const xProd = limpa(tag(prod, 'xProd'))
        const ncm = digitos(tag(prod, 'NCM')).slice(0, 8)
        const cfop = limpa(tag(prod, 'CFOP'))
        const cest = digitos(tag(det, 'CEST')).slice(0, 7)
        const uCom = limpa(tag(prod, 'uCom'))
        const qCom = Number(tag(prod, 'qCom') || 0)
        const vUnCom = Number(tag(prod, 'vUnCom') || 0)
        const vProd = Number(tag(prod, 'vProd') || 0)

        // CSOSN (Simples) ou CST (regime normal)
        let taxCode = ''
        const icms = tag(det, 'ICMS')
        if (icms) {
          const mCsosn = icms.match(/<CSOSN>\s*(\d{3})\s*<\/CSOSN>/)
          const mCst = icms.match(/<CST>\s*(\d{2,3})\s*<\/CST>/)
          if (mCsosn) taxCode = mCsosn[1]
          else if (mCst) taxCode = mCst[1]
        }

        const chave = cProd + '||' + cfop
        if (!doXml[chave]) {
          doXml[chave] = {
            cProd: cProd,
            xProd: xProd,
            cfop: cfop,
            ncm: ncm,
            cest: cest,
            uCom: uCom,
            qCom: 0,
            total_item: 0,
            vProd: 0,
            occurrences: 0,
            tax_code: taxCode,
          }
        }
        const novo = doXml[chave]
        novo.qCom = Number((novo.qCom + qCom).toFixed(4))
        novo.total_item = Number((novo.total_item + vProd).toFixed(2))
        novo.vProd = Number((novo.vProd + vProd).toFixed(2))
        novo.occurrences = novo.occurrences + 1
        if (!novo.ncm && ncm) novo.ncm = ncm
        if (!novo.cest && cest) novo.cest = cest
        if (!novo.tax_code && taxCode) novo.tax_code = taxCode
        if (!novo.xProd && xProd) novo.xProd = xProd
        void vUnCom
      }

      // ---- reescreve: parte do que ja existe (preserva custo e descricao) e
      // completa o que estava vazio com o que veio do XML.
      const novaLista = []
      const usados = {}

      for (let j = 0; j < itensAtuais.length; j++) {
        const it = itensAtuais[j]
        const chave = limpa(it.cProd) + '||' + limpa(it.cfop)
        const fonte = doXml[chave]
        if (fonte) usados[chave] = true

        const item = {
          cProd: limpa(it.cProd),
          cfop: limpa(it.cfop) || (fonte ? fonte.cfop : ''),
          ncm: digitos(it.ncm).length === 8 ? digitos(it.ncm) : fonte ? fonte.ncm : '',
          xProd: limpa(it.xProd) || (fonte ? fonte.xProd : ''),
          occurrences: it.occurrences || (fonte ? fonte.occurrences : 1),
          qCom: it.qCom !== undefined ? it.qCom : fonte ? fonte.qCom : 0,
          total_item: it.total_item !== undefined ? it.total_item : fonte ? fonte.total_item : 0,
          unit_cost: it.unit_cost !== undefined ? it.unit_cost : 0,
          vProd: it.vProd !== undefined ? it.vProd : fonte ? fonte.vProd : 0,
        }
        if (fonte && fonte.cest) item.cest = fonte.cest
        else if (it.cest) item.cest = it.cest
        if (fonte && fonte.tax_code) item.tax_code = fonte.tax_code
        else if (it.tax_code) item.tax_code = it.tax_code
        if (fonte) {
          const q = Number(item.qCom) || 0
          const t = Number(item.total_item) || 0
          if (q > 0 && t > 0) item.unit_cost = Number((t / q).toFixed(4))
        }
        novaLista.push(item)
      }

      // item que esta no XML e nao estava gravado: entra (dado que faltava)
      const chavesXml = Object.keys(doXml)
      for (let k = 0; k < chavesXml.length; k++) {
        const chave = chavesXml[k]
        if (usados[chave]) continue
        const f = doXml[chave]
        const q = Number(f.qCom) || 0
        const t = Number(f.total_item) || 0
        novaLista.push({
          cProd: f.cProd,
          cfop: f.cfop,
          ncm: f.ncm,
          cest: f.cest || '',
          xProd: f.xProd,
          occurrences: f.occurrences,
          qCom: f.qCom,
          total_item: f.total_item,
          unit_cost: q > 0 ? Number((t / q).toFixed(4)) : 0,
          vProd: f.vProd,
          tax_code: f.tax_code || '',
        })
      }

      let depoisComNcm = 0
      let depoisComCest = 0
      for (let j = 0; j < novaLista.length; j++) {
        if (digitos(novaLista[j].ncm).length === 8) depoisComNcm++
        if (digitos(novaLista[j].cest).length === 7) depoisComCest++
      }

      resumo.itens_depois += novaLista.length
      resumo.com_ncm_depois += depoisComNcm
      resumo.com_cest_depois += depoisComCest

      const ganho = depoisComNcm - antesComNcm
      if (ganho > 0 || novaLista.length !== itensAtuais.length) {
        try {
          rec.set('raw_items', novaLista)
          app.save(rec)
          console.log(
            '[0272-NCM] nota ' +
              rec.getString('nfe_number') +
              ': itens ' +
              itensAtuais.length +
              '->' +
              novaLista.length +
              ', com NCM ' +
              antesComNcm +
              '->' +
              depoisComNcm,
          )
        } catch (err) {
          console.log(
            '[0272-ERR] nota ' + rec.getString('nfe_number') + ': ' + String(err).slice(0, 160),
          )
        }
      }
    }

    console.log('[0272-RESUMO] ' + JSON.stringify(resumo))
  },
  (app) => {
    // Nao desfaz: o NCM veio do proprio XML da nota, e' dado factual.
    void app
  },
)
