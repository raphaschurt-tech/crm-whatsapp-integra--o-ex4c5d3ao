// TEMPORARIO — roda a logica do extrato direto (sem HTTP) e grava de verdade.
onBootstrap((e) => {
  e.next()
  try {
    const token = $secrets.get('NIBO_API_TOKEN') || ''
    const conta = $app.findRecordsByFilter(
      'bank_accounts',
      'account_number = "23144-0"',
      '',
      1,
      0,
    )[0]
    if (!conta) {
      console.log('[NEXTST2] conta nao achada')
      return
    }
    const de = '2026-12-01'
    const ate = '2026-12-31'
    const res = $http.send({
      url:
        'https://api.nibo.com.br/empresas/v1/accounts/' +
        encodeURIComponent(conta.getString('nibo_account_id')) +
        '/views/statement?startDate=' +
        de +
        '&endDate=' +
        ate,
      method: 'GET',
      headers: { ApiToken: token },
      timeout: 60,
    })
    const itens = (res.json && res.json.items) || []
    let imp = 0
    let dup = 0
    const col = $app.findCollectionByNameOrId('bank_statement_lines')
    for (let i = 0; i < itens.length; i++) {
      const it = itens[i]
      if (String(it.type) !== 'Entry') continue
      const v = Number(it.value || 0)
      if (v === 0) continue
      const dia = String(it.date || '').slice(0, 10)
      const dedupe = 'nibo_' + String(it.entryId)
      let existe = false
      try {
        existe =
          $app.findRecordsByFilter(
            'bank_statement_lines',
            'bank_account = {:b} && dedupe_hash = {:h}',
            '',
            1,
            0,
            { b: conta.id, h: dedupe },
          ).length > 0
      } catch (_) {}
      if (existe) {
        dup++
        continue
      }
      try {
        const rec = new Record(col)
        rec.set('bank_account', conta.id)
        rec.set('date', dia + ' 12:00:00.000Z')
        rec.set('amount', v)
        rec.set('type', v > 0 ? 'credito' : 'debito')
        rec.set('description', String(it.description || it.stakeholderName || 'Nibo').slice(0, 300))
        rec.set('fitid', String(it.entryId || '').slice(0, 100))
        rec.set('dedupe_hash', dedupe)
        rec.set('status', 'pendente')
        rec.set('import_batch_id', 'nibo-teste')
        rec.set('source_file_name', 'Nibo extrato ' + de + ' a ' + ate)
        $app.save(rec)
        imp++
      } catch (err) {
        console.log('[NEXTST2] erro gravar: ' + String(err).slice(0, 200))
      }
    }
    console.log('[NEXTST2] itens=' + itens.length + ' importados=' + imp + ' duplicados=' + dup)
  } catch (err) {
    console.log('[NEXTST2-ERR] ' + String(err).slice(0, 300))
  }
})
