// TEMPORARIO — inventario fiscal para o alinhamento com a Harmonia.
onBootstrap((e) => {
  e.next()
  try {
    function cnt(col, filtro) {
      try {
        return $app.findRecordsByFilter(col, filtro || 'id != ""', '', 20000, 0).length
      } catch (err) {
        return 'ERR:' + String(err).slice(0, 40)
      }
    }
    console.log(
      '[INVFIS] nfe_total=' +
        cnt('nfe_processed') +
        ' entrada=' +
        cnt('nfe_processed', 'type = "entrada"') +
        ' saida=' +
        cnt('nfe_processed', 'type = "saida"') +
        ' manifest_pendente=' +
        cnt('nfe_processed', 'manifestacao_status = "pendente"') +
        ' manifest_enviada=' +
        cnt('nfe_processed', 'manifestacao_status = "enviada"') +
        ' manifest_erro=' +
        cnt('nfe_processed', 'manifestacao_status = "erro"'),
    )

    // status do pipeline
    const st = {}
    try {
      const l = $app.findRecordsByFilter('nfe_processed', 'id != ""', '', 3000, 0)
      for (let i = 0; i < l.length; i++) {
        const s = l[i].getString('status') || '(vazio)'
        st[s] = (st[s] || 0) + 1
      }
    } catch (_) {}
    console.log('[INVFIS] status_pipeline=' + JSON.stringify(st))

    console.log(
      '[INVFIS] fiscal_queue: nfe=' +
        cnt('fiscal_queue', 'document_type = "nfe"') +
        ' nfse=' +
        cnt('fiscal_queue', 'document_type = "nfse"') +
        ' autorizada=' +
        cnt('fiscal_queue', 'status = "autorizada"') +
        ' rejeitada=' +
        cnt('fiscal_queue', 'status = "rejeitada"') +
        ' cancelada=' +
        cnt('fiscal_queue', 'status = "cancelada"'),
    )
    console.log(
      '[INVFIS] dfe_command_queue=' +
        cnt('dfe_command_queue') +
        ' estoque_entradas=' +
        cnt('stock_entry_sessions') +
        ' movements=' +
        cnt('stock_movements'),
    )

    // campos de nfe_processed (para saber o que existe de devolucao/manifesto)
    const campos = []
    try {
      const col = $app.findCollectionByNameOrId('nfe_processed')
      const fs = col.fields
      for (let i = 0; i < fs.length; i++) campos.push(fs[i].name)
    } catch (_) {}
    console.log('[INVFIS] nfe_campos=' + JSON.stringify(campos))

    const campos2 = []
    try {
      const col = $app.findCollectionByNameOrId('products')
      const fs = col.fields
      for (let i = 0; i < fs.length; i++) {
        const n = fs[i].name
        if (
          n.indexOf('tax') === 0 ||
          n.indexOf('ncm') === 0 ||
          n.indexOf('cfop') === 0 ||
          n.indexOf('st') !== -1 ||
          n.indexOf('cest') === 0
        )
          campos2.push(n)
      }
    } catch (_) {}
    console.log('[INVFIS] product_fiscal_campos=' + JSON.stringify(campos2))

    // configuracoes fiscais da empresa (sem expor valores sensiveis)
    try {
      const s = $app.findFirstRecordByFilter('settings', "id != ''")
      const tem = {}
      const chaves = [
        'company_cnpj',
        'company_name',
        'company_ie',
        'company_crt',
        'municipio_codigo',
        'fiscal_cfop_interno',
        'nfe_serie',
        'nfe_proximo_numero',
        'nfse_serie',
        'nfse_proximo_numero',
        'dfe_auto_launch',
        'dfe_token_active',
        'nfe_email_auto_launch',
      ]
      for (let i = 0; i < chaves.length; i++) {
        const v = s.get(chaves[i])
        tem[chaves[i]] = v === undefined || v === null || String(v) === '' ? 0 : 1
      }
      console.log('[INVFIS] settings_fiscal=' + JSON.stringify(tem))
    } catch (err) {
      console.log('[INVFIS] settings ERR ' + String(err).slice(0, 100))
    }
  } catch (err) {
    console.log('[INVFIS-ERR] ' + String(err).slice(0, 200))
  }
})
