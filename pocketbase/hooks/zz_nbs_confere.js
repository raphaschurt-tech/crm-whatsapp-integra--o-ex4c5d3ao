// TEMPORARIO — confere o NBS aplicado nos servicos.
routerAdd('GET', '/backend/v1/zz/nbs-confere', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = { servicos: [], por_nbs: {} }
  try {
    const recs = $app.findRecordsByFilter('services', 'id != ""', 'name', 500, 0)
    for (let i = 0; i < recs.length; i++) {
      const s = recs[i]
      const nbs = s.getString('nbs_code')
      out.servicos.push({ nome: s.getString('name'), nbs: nbs, ctrib: s.getString('ctrib_nac') })
      out.por_nbs[nbs] = (out.por_nbs[nbs] || 0) + 1
    }
  } catch (err) {
    out.erro = String(err).slice(0, 140)
  }
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    out.global = {
      nbs: st.getString('fiscal_nbs'),
      ctrib: st.getString('fiscal_ctrib_nac'),
      cst: st.getString('fiscal_cst'),
      cclass: st.getString('fiscal_cclass_trib'),
      cindop: st.getString('fiscal_cind_op'),
    }
  } catch (_) {}
  return e.json(200, out)
})
