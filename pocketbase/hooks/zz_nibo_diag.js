// TEMPORARIO — registro completo da conta bancaria existente no CRM.
onBootstrap((e) => {
  e.next()
  try {
    const ba = $app.findRecordsByFilter('bank_accounts', 'id != ""', '', 50, 0)
    const out = []
    for (let i = 0; i < ba.length; i++) {
      const r = ba[i]
      out.push({
        id: r.id,
        nick: r.getString('nickname'),
        bank_code: r.getString('bank_code'),
        bank_name: r.getString('bank_name'),
        agency: r.getString('agency'),
        account_number: r.getString('account_number'),
        account_type: r.getString('account_type'),
        entity_name: r.getString('entity_name'),
        initial_balance: r.get('initial_balance'),
        initial_balance_date: r.getString('initial_balance_date'),
        is_active: r.get('is_active'),
        notes: r.getString('notes'),
      })
    }
    console.log('[NBK3] ' + JSON.stringify(out))
  } catch (err) {
    console.log('[NBK3-ERR] ' + String(err).slice(0, 200))
  }
})
