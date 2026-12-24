// TEMPORARIO — o que existe hoje de emissao: numero, serie, fila e settings.
onBootstrap((e) => {
  e.next()
  try {
    let st = null
    try {
      st = $app.findFirstRecordByFilter('settings', "id != ''")
    } catch (_) {}
    if (st) {
      const campos = [
        'fiscal_nfe_serie',
        'fiscal_next_nfe',
        'fiscal_nfe_last_souis',
        'fiscal_nfse_serie',
        'fiscal_next_nfse',
        'fiscal_nfse_last_souis',
        'fiscal_environment',
        'fiscal_live_enabled',
        'fiscal_cfop_venda',
        'fiscal_csosn',
        'fiscal_cfop_interno',
        'inscricao_municipal',
        'regime_tributario',
        'company_crt',
        'municipio_codigo',
        'company_cnpj',
      ]
      const out = {}
      for (let i = 0; i < campos.length; i++) {
        let v = null
        try {
          v = st.get(campos[i])
        } catch (_) {
          v = 'AUSENTE'
        }
        out[campos[i]] = v === null || v === undefined || String(v) === '' ? 'VAZIO' : v
      }
      console.log('[EMISSAO] settings=' + JSON.stringify(out))
    } else {
      console.log('[EMISSAO] settings nao encontrado')
    }

    // fila fiscal
    try {
      const f = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 100, 0)
      const por = {}
      for (let i = 0; i < f.length; i++) {
        const k = (f[i].getString('document_type') || '?') + '/' + (f[i].getString('status') || '?')
        por[k] = (por[k] || 0) + 1
      }
      console.log('[EMISSAO] fila=' + JSON.stringify(por) + ' total=' + f.length)
    } catch (err) {
      console.log('[EMISSAO] fila ERR ' + String(err).slice(0, 120))
    }

    // OS com documento fiscal escolhido
    try {
      const o = $app.findRecordsByFilter('orders', 'id != ""', '-created', 500, 0)
      const fiscal = {}
      let comCliente = 0
      let comDoc = 0
      for (let i = 0; i < o.length; i++) {
        const fd = String(o[i].getString('fiscal_document') || '(vazio)')
        fiscal[fd] = (fiscal[fd] || 0) + 1
        if (o[i].getString('customer_id')) comCliente++
      }
      console.log(
        '[EMISSAO] os=' +
          o.length +
          ' com_cliente=' +
          comCliente +
          ' fiscal_document=' +
          JSON.stringify(fiscal),
      )
    } catch (err) {
      console.log('[EMISSAO] os ERR ' + String(err).slice(0, 120))
    }

    // servicos com codigo de tributacao nacional (NFS-e)
    try {
      const s = $app.findRecordsByFilter('services', 'id != ""', '', 500, 0)
      let comCtrib = 0
      for (let i = 0; i < s.length; i++) {
        if (String(s[i].getString('ctrib_nac') || '').trim()) comCtrib++
      }
      console.log('[EMISSAO] servicos=' + s.length + ' com_ctrib_nac=' + comCtrib)
    } catch (err) {
      console.log('[EMISSAO] servicos ERR ' + String(err).slice(0, 120))
    }

    // produtos: NCM e CSOSN para a NF-e de saida
    try {
      const p = $app.findRecordsByFilter('products', 'is_active = true', '', 20000, 0)
      let ncm = 0
      let csosn = 0
      let cest = 0
      let st = 0
      for (let i = 0; i < p.length; i++) {
        if (String(p[i].getString('ncm') || '').trim().length === 8) ncm++
        if (String(p[i].getString('tax_code') || '').trim()) csosn++
        if (String(p[i].getString('cest') || '').trim()) cest++
        if (p[i].getBool('has_st')) st++
      }
      console.log(
        '[EMISSAO] produtos_ativos=' +
          p.length +
          ' com_ncm=' +
          ncm +
          ' com_csosn=' +
          csosn +
          ' com_cest=' +
          cest +
          ' com_st=' +
          st,
      )
    } catch (err) {
      console.log('[EMISSAO] produtos ERR ' + String(err).slice(0, 120))
    }
  } catch (err) {
    console.log('[EMISSAO-FATAL] ' + String(err).slice(0, 200))
  }
})
