// TEMPORARIO — verificar se houve perda em raw_items.
routerAdd('GET', '/backend/v1/zz/raw-check', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}
  const nums = ['1197024', '23820', '1211605', '56184', '506904']
  out.notas = []
  for (let i = 0; i < nums.length; i++) {
    let rec = null
    try {
      rec = $app.findFirstRecordByFilter('nfe_processed', 'nfe_number = {:n}', { n: nums[i] })
    } catch (_) {}
    if (!rec) continue
    const bruto = rec.get('raw_items')
    const xml = String(rec.getString('xml_payload') || '')
    const info = {
      num: nums[i],
      items_count_campo: rec.get('items_count'),
      tipo_raw: typeof bruto,
      eh_array: Array.isArray(bruto),
      xml_len: xml.length,
      xml_dets: (xml.match(/<det\b/g) || []).length,
      xml_ncms: (xml.match(/<NCM>/g) || []).length,
      xml_cprods: (xml.match(/<cProd>/g) || []).length,
      xml_fim: xml.slice(-120),
    }
    if (Array.isArray(bruto)) {
      info.raw_len = bruto.length
      info.raw_primeiro_tipo = typeof bruto[0]
      if (bruto.length) info.raw_primeiro = bruto[0]
    }
    out.notas.push(info)
  }

  // tambem: existe algum backup/versao? procurar colecao de backups
  try {
    const cols = $app.collections
    out.colecoes = []
    void cols
  } catch (_) {}

  return e.json(200, out)
})
