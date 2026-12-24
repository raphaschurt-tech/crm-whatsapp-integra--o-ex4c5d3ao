// TEMPORARIO — valida as consultas usadas pelas rotas do painel e da conferencia.
onBootstrap((e) => {
  e.next()
  try {
    // 1. filtro das OS finalizadas (rota opcoes)
    try {
      const os = $app.findRecordsByFilter(
        'stock_entry_sessions',
        'origin = "os" && status = "finalizada"',
        '-created',
        200,
        0,
      )
      console.log('[TESTE] os_finalizadas=' + os.length)
    } catch (err) {
      console.log('[TESTE-FALHA] os_finalizadas: ' + String(err).slice(0, 150))
    }

    // 2. filtro de sessao por nfe (relation)
    try {
      const l = $app.findRecordsByFilter('stock_entry_sessions', 'nfe != ""', '', 10, 0)
      console.log('[TESTE] sessoes_com_nfe=' + l.length)
    } catch (err) {
      console.log('[TESTE-FALHA] sessoes_com_nfe: ' + String(err).slice(0, 150))
    }

    // 3. filtro de comando pendente (rota enfileirar)
    try {
      const p = $app.findRecordsByFilter(
        'dfe_command_queue',
        'command = {:c} && status = {:s}',
        '-created',
        50,
        0,
        { c: 'manifestar_nota', s: 'pendente' },
      )
      console.log('[TESTE] manifestar_pendente=' + p.length)
    } catch (err) {
      console.log('[TESTE-FALHA] manifestar_pendente: ' + String(err).slice(0, 150))
    }

    // 4. novos campos existem?
    try {
      const l = $app.findRecordsByFilter('nfe_processed', 'id != ""', '', 1, 0)
      if (l.length > 0) {
        const r = l[0]
        r.set('manifestacao_evento', '210200')
        r.set('manifestacao_tentativas', Number(r.get('manifestacao_tentativas') || 0))
        console.log('[TESTE] campos_novos ok evento=' + r.getString('manifestacao_evento'))
      }
    } catch (err) {
      console.log('[TESTE-FALHA] campos_novos: ' + String(err).slice(0, 200))
    }

    // 5. a busca de produto por codigo do fornecedor (rota conferir)
    try {
      const l = $app.findRecordsByFilter('products', 'supplier_code = {:c}', '', 2, 0, {
        c: '509582',
      })
      console.log('[TESTE] produto_por_supplier_code=' + l.length)
    } catch (err) {
      console.log('[TESTE-FALHA] produto_por_supplier_code: ' + String(err).slice(0, 150))
    }

    // 6. dados reais para o painel: quantas notas e faixas
    try {
      const l = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 500, 0)
      let fora = 0
      let ok = 0
      const hoje = new Date()
      const h = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate()))
      for (let i = 0; i < l.length; i++) {
        const d = String(l[i].getString('issue_date') || '').slice(0, 10)
        if (!d) continue
        const dias = Math.floor((h.getTime() - new Date(d + 'T00:00:00Z').getTime()) / 86400000)
        if (dias > 90) fora++
        else ok++
      }
      console.log('[TESTE] painel_fora=' + fora + ' painel_manifestavel=' + ok)
    } catch (err) {
      console.log('[TESTE-FALHA] painel_contagem: ' + String(err).slice(0, 150))
    }
  } catch (err) {
    console.log('[TESTE-FATAL] ' + String(err).slice(0, 200))
  }
})
