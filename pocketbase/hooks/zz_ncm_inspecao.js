// TEMPORARIO — inspecao para o reparo de NCM. Remover depois.
routerAdd('GET', '/backend/v1/zz/ncm-inspecao', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  const notas = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-due_date', 100, 0)
  out.total_notas = notas.length

  // campos da colecao
  try {
    const col = $app.findCollectionByNameOrId('nfe_processed')
    out.campos = col.fields.map((f) => f.name)
  } catch (_) {}

  // uma nota de amostra com item e xml
  for (let i = 0; i < notas.length; i++) {
    const n = notas[i]
    let raw = n.get('raw_items')
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw)
      } catch (_) {
        raw = null
      }
    }
    if (!raw || !raw.length) continue
    out.amostra_numero = n.getString('nfe_number')
    out.amostra_raw_item = raw[0]
    out.amostra_qtd_itens = raw.length

    // xml
    let xml = n.getString('xml_content')
    if (!xml) xml = n.getString('xml')
    out.xml_len = String(xml || '').length
    out.xml_campo = n.getString('xml_content')
      ? 'xml_content'
      : n.getString('xml')
        ? 'xml'
        : 'NENHUM'

    // quantos <det> no xml e quantos NCM
    const dets = (String(xml || '').match(/<det\b/g) || []).length
    const ncms = (String(xml || '').match(/<NCM>/g) || []).length
    out.xml_dets = dets
    out.xml_ncms = ncms

    // como o raw item se relaciona: tem item_number? cProd?
    out.raw_item_chaves = Object.keys(raw[0] || {})
    break
  }

  // resumo: quantos itens tem ncm vazio, por nota
  const resumo = []
  for (let i = 0; i < notas.length; i++) {
    const n = notas[i]
    let raw = n.get('raw_items')
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw)
      } catch (_) {
        raw = null
      }
    }
    if (!raw || !raw.length) continue
    let sem = 0
    let com = 0
    for (let j = 0; j < raw.length; j++) {
      const v = String(raw[j].ncm || '').replace(/\D/g, '')
      if (v.length === 8) com++
      else sem++
    }
    if (sem > 0) {
      resumo.push({ num: n.getString('nfe_number'), itens: raw.length, com: com, sem: sem })
    }
  }
  out.notas_com_falta = resumo.length
  out.resumo = resumo.slice(0, 12)

  // produtos: campos de ncm/cest
  try {
    const p = $app.findFirstRecordByData('products', 'sku', '9587')
    out.produto_amostra = {
      sku: p.getString('sku'),
      ncm: p.getString('ncm'),
      cest: p.getString('cest'),
    }
  } catch (_) {}

  return e.json(200, out)
})
