// TEMPORARIO — leitura dos codigos fiscais atuais. Remover depois.
routerAdd('GET', '/backend/v1/zz/fiscal-codigos', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    const campos = [
      'fiscal_ctrib_nac',
      'fiscal_nbs',
      'fiscal_cst',
      'fiscal_cclass_trib',
      'fiscal_cind_op',
      'fiscal_environment',
      'fiscal_live_enabled',
      'inscricao_municipal',
      'municipio_codigo',
      'fiscal_nfse_serie',
      'fiscal_next_nfse',
      'fiscal_cfop_venda',
      'fiscal_csosn',
      'fiscal_cfop_interno',
      'fiscal_cfop_interestadual',
      'fiscal_op_simples',
    ]
    out.settings = {}
    for (let i = 0; i < campos.length; i++) {
      const c = campos[i]
      let v = ''
      try {
        v = st.get(c)
      } catch (_) {
        v = '(campo nao existe)'
      }
      out.settings[c] = v === '' || v === null || v === undefined ? 'VAZIO' : v
    }
  } catch (err) {
    out.settings = { erro: String(err).slice(0, 150) }
  }

  out.services = []
  try {
    const sv = $app.findRecordsByFilter('services', 'id != ""', 'name', 200, 0)
    for (let i = 0; i < sv.length; i++) {
      out.services.push({
        n: sv[i].getString('name').slice(0, 40),
        ctrib: sv[i].getString('ctrib_nac'),
        nbs: sv[i].getString('nbs_code'),
        mun: sv[i].getString('municipal_service_code'),
        iss: sv[i].get('iss_percent'),
      })
    }
  } catch (_) {}

  return e.json(200, out)
})
