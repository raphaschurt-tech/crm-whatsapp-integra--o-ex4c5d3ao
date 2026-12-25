// TEMPORARIO — so mede e escreve no log. Remover depois (delete + apply + publish).
onBootstrap((e) => {
  e.next()
  try {
    const cfg = $app.findRecordsByFilter('settings', "id != ''", '-created', 1, 0)
    const st = cfg && cfg.length > 0 ? cfg[0] : null
    if (!st) {
      console.log('[EST-FISCAL] settings vazio')
      return
    }
    const campos = [
      'fiscal_environment',
      'fiscal_live_enabled',
      'fiscal_serie_teste',
      'fiscal_nfse_serie',
      'fiscal_nfse_last_souis',
      'fiscal_next_nfse',
      'fiscal_nfe_serie',
      'fiscal_nfe_last_souis',
      'fiscal_next_nfe',
      'fiscal_ctrib_nac',
      'fiscal_nbs',
      'fiscal_cst',
      'fiscal_cclass_trib',
      'fiscal_cind_op',
      'fiscal_csosn',
      'fiscal_cfop_venda',
      'fiscal_cfop_interno',
      'inscricao_municipal',
      'municipio_codigo',
      'company_cnpj',
      'company_name',
    ]
    const o = {}
    for (let i = 0; i < campos.length; i++) {
      o[campos[i]] = st.get(campos[i])
    }
    console.log('[EST-FISCAL-SETTINGS] ' + JSON.stringify(o))

    let fila = []
    try {
      fila = $app.findRecordsByFilter('fiscal_queue', "id != ''", '-created', 5, 0)
    } catch (errF) {
      console.log('[EST-FISCAL-FILA-ERR] ' + String(errF).slice(0, 160))
    }
    for (let i = 0; i < fila.length; i++) {
      const r = fila[i]
      console.log(
        '[EST-FISCAL-FILA] ' +
          JSON.stringify({
            id: r.id,
            doc: String(r.getString('document_type')),
            serie: String(r.getString('series')),
            numero: Number(r.get('number') || 0),
            status: String(r.getString('status')),
            attempts: Number(r.get('attempts') || 0),
            enviado: String(r.getString('sent_at')),
            chave: String(r.getString('access_key')),
            erro: String(r.getString('error_message')).slice(0, 200),
            payload: String(r.getString('payload')),
          }),
      )
    }

    try {
      const servs = $app.findRecordsByFilter('services', "id != ''", 'name', 200, 0)
      let semMunicipal = 0
      let semCtrib = 0
      let semNbs = 0
      for (let i = 0; i < servs.length; i++) {
        if (!String(servs[i].getString('municipal_service_code') || '').trim()) semMunicipal++
        if (!String(servs[i].getString('ctrib_nac') || '').trim()) semCtrib++
        if (!String(servs[i].getString('nbs_code') || '').trim()) semNbs++
      }
      console.log(
        '[EST-FISCAL-SERVICOS] ' +
          JSON.stringify({
            total: servs.length,
            sem_municipal: semMunicipal,
            sem_ctrib: semCtrib,
            sem_nbs: semNbs,
          }),
      )
    } catch (errS) {
      console.log('[EST-FISCAL-SERVICOS-ERR] ' + String(errS).slice(0, 160))
    }

    try {
      const total = $app.findRecordsByFilter('customers', 'deleted != true', '', 1, 0).length
      const boleto = $app.findRecordsByFilter(
        'customers',
        'deleted != true && allows_boleto = true',
        '',
        1,
        0,
      ).length
      const semEmail = $app.findRecordsByFilter(
        'customers',
        'deleted != true && email = ""',
        '',
        1,
        0,
      ).length
      const hp = $app.findRecordsByFilter('customers', 'name ~ "1000HP"', '', 5, 0)
      const lista = []
      for (let i = 0; i < hp.length; i++) {
        lista.push({
          nome: String(hp[i].getString('name')),
          cpf: String(hp[i].getString('cpf')),
          cnpj: String(hp[i].getString('cnpj')),
          email: String(hp[i].getString('email')),
          fone: String(hp[i].getString('phone')),
          boleto: Boolean(hp[i].getBool('allows_boleto')),
        })
      }
      console.log(
        '[EST-FISCAL-CLIENTES] ' +
          JSON.stringify({
            total: total,
            boleto_liberado: boleto,
            sem_email: semEmail,
            mil: lista,
          }),
      )
    } catch (errC) {
      console.log('[EST-FISCAL-CLIENTES-ERR] ' + String(errC).slice(0, 160))
    }
  } catch (err) {
    console.log('[EST-FISCAL-ERR] ' + String(err).slice(0, 200))
  }
})
