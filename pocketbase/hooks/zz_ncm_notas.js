// TEMPORARIO — NCM/CEST/tax_code disponiveis nas notas de entrada.
// Pergunta do Raphael (24/12): "tem muita nota de fornecedores no email e no
// worker que tem ncm e ..." — mede o quanto da base pode ser completada a
// partir das notas que ja chegaram.
onBootstrap((e) => {
  e.next()
  try {
    const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)

    // 1) itens das notas: quantos trazem NCM, CEST, tax_code
    let itensTotal = 0
    let comNcm = 0
    let comCest = 0
    let comTaxCode = 0
    const ncmPorCodigo = {}
    const cestPorNcm = {}
    const notaSemItens = []

    for (let n = 0; n < notas.length; n++) {
      const r = notas[n]
      let raw = null
      try {
        raw = r.get('raw_items')
      } catch (_) {}
      let arr = []
      try {
        if (Array.isArray(raw)) {
          if (raw.length > 0 && typeof raw[0] === 'number') {
            arr = JSON.parse(String.fromCharCode.apply(null, raw))
          } else arr = raw
        } else if (typeof raw === 'string' && raw.trim()) arr = JSON.parse(raw)
      } catch (_) {}
      if (!arr.length) {
        notaSemItens.push(String(r.getString('nfe_number') || '?'))
        continue
      }
      const cnpj = String(r.getString('supplier_cnpj') || '').replace(/\D/g, '')
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i]
        itensTotal++
        const ncm = String(it.ncm || '').replace(/\D/g, '')
        const cest = String(it.cest || '').replace(/\D/g, '')
        const tc = String(it.tax_code || '').trim()
        if (ncm.length === 8) comNcm++
        if (cest.length > 0) comCest++
        if (tc) comTaxCode++

        const cProd = String(it.cProd || '').trim()
        if (cProd) {
          const chave = cnpj + '|' + cProd
          if (!ncmPorCodigo[chave] && ncm.length === 8) {
            ncmPorCodigo[chave] = { ncm: ncm, cest: cest, tax_code: tc }
          }
        }
        if (ncm.length === 8 && cest.length > 0 && !cestPorNcm[ncm]) {
          cestPorNcm[ncm] = cest
        }
      }
    }

    console.log(
      '[NCM-NOTAS] notas=' +
        notas.length +
        ' sem_itens=' +
        notaSemItens.length +
        ' itens=' +
        itensTotal +
        ' com_ncm=' +
        comNcm +
        ' com_cest=' +
        comCest +
        ' com_tax_code=' +
        comTaxCode,
    )
    console.log(
      '[NCM-NOTAS] codigos_distintos_com_ncm=' +
        Object.keys(ncmPorCodigo).length +
        ' ncm_distintos_com_cest=' +
        Object.keys(cestPorNcm).length,
    )
    if (notaSemItens.length) {
      console.log('[NCM-NOTAS] sem_itens=' + JSON.stringify(notaSemItens.slice(0, 20)))
    }

    // 2) quanto isso completaria na base de produtos
    let atualizados = 0
    let cestPreenchido = 0
    let amostra = []
    const chaves = Object.keys(ncmPorCodigo)
    for (let k = 0; k < chaves.length; k++) {
      const chave = chaves[k]
      const partes = chave.split('|')
      const cnpj = partes[0]
      const cProd = partes[1]
      const dados = ncmPorCodigo[chave]

      let pid = ''
      // de-para do fornecedor
      try {
        const map = $app.findRecordsByFilter(
          'nfe_product_mappings',
          'supplier_cnpj = {:c} && supplier_code = {:cc}',
          '',
          2,
          0,
          { c: cnpj, cc: cProd },
        )
        if (map.length === 1) pid = map[0].getString('product')
      } catch (_) {}
      // codigos do produto
      if (!pid) {
        const campos = ['supplier_code', 'reduced_code', 'original_code', 'sku']
        for (let f = 0; f < campos.length; f++) {
          try {
            const r = $app.findRecordsByFilter('products', campos[f] + ' = {:c}', '', 2, 0, {
              c: cProd,
            })
            if (r.length === 1) {
              pid = r[0].id
              break
            }
          } catch (_) {}
        }
      }
      if (!pid) continue

      let prod = null
      try {
        prod = $app.findRecordById('products', pid)
      } catch (_) {
        continue
      }
      const ncmAtual = String(prod.getString('ncm') || '').replace(/\D/g, '')
      const cestAtual = String(prod.getString('cest') || '').replace(/\D/g, '')
      const taxAtual = String(prod.getString('tax_code') || '').trim()

      let mudou = false
      if (ncmAtual.length !== 8 && dados.ncm.length === 8) mudou = true
      if (!cestAtual && dados.cest) mudou = true
      if (!taxAtual && dados.tax_code) mudou = true

      if (mudou) {
        atualizados++
        if (!cestAtual && dados.cest) cestPreenchido++
        if (amostra.length < 5) {
          amostra.push(
            prod.getString('sku') +
              ' ncm:' +
              (ncmAtual || 'vazio') +
              '->' +
              dados.ncm +
              ' cest:' +
              (cestAtual || 'vazio') +
              '->' +
              (dados.cest || 'vazio'),
          )
        }
      }
    }

    console.log(
      '[NCM-NOTAS] produtos_completaveis=' +
        atualizados +
        ' cest_ganho=' +
        cestPreenchido +
        ' amostra=' +
        JSON.stringify(amostra),
    )

    // 3) estado atual da base (para comparar)
    const ativos = $app.findRecordsByFilter('products', 'is_active = true', '', 20000, 0)
    let semNcm = 0
    let semCestComSt = 0
    for (let i = 0; i < ativos.length; i++) {
      const p = ativos[i]
      if (String(p.getString('ncm') || '').replace(/\D/g, '').length !== 8) semNcm++
      if (p.getBool('has_st') && !String(p.getString('cest') || '').trim()) semCestComSt++
    }
    console.log(
      '[NCM-NOTAS] base ativos=' +
        ativos.length +
        ' sem_ncm=' +
        semNcm +
        ' st_sem_cest=' +
        semCestComSt,
    )
  } catch (err) {
    console.log('[NCM-NOTAS-FATAL] ' + String(err).slice(0, 250))
  }
})
