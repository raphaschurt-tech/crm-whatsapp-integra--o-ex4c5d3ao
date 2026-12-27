// TEMPORARIO — leitura unica para conferir o payload do PED-0011 antes de
// reenfileirar. Removido logo apos o uso.
//
// Por que: a rejeicao de 26/12 foi falha local (senha do certificado), entao a
// Sefin nunca viu o payload. Antes de mandar de novo vale conferir dois campos
// que reprovam na hora: cTribNac ausente/vazio e tomador em branco.
//
// PROTEÇÃO: chave na query string. Sem ela, 404.
// SOMENTE LEITURA: nao altera, nao reenfileira, nao apaga.
routerAdd('GET', '/backend/v1/conferirpayload', (e) => {
  let chave = ''
  try {
    chave = String(e.request.url.query().get('k') || '').trim()
  } catch (_) {
    chave = ''
  }
  if (chave !== 'g0m2L1NPMdTR6KlShPGGOENlYvCUSJQgb6DqGnHM') {
    return e.json(404, { ok: false, error: 'not found' })
  }

  let fila = []
  try {
    fila = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-updated', 3, 0)
  } catch (err) {
    return e.json(500, { ok: false, error: String(err) })
  }

  const itens = []
  for (let i = 0; i < fila.length; i++) {
    const r = fila[i]
    itens.push({
      id: r.id,
      tipo: r.getString('document_type'),
      serie: r.getString('series'),
      numero: Number(r.get('number') || 0),
      os: r.getString('order_code'),
      status: r.getString('status'),
      payload: String(r.getString('payload') || '').slice(0, 2000),
    })
  }

  // Configuracao fiscal relevante, sem devolver segredo nenhum.
  let cfg = {}
  try {
    const st = $app.findFirstRecordByFilter('settings', "id != ''")
    cfg = {
      ctrib_nac_padrao: String(st.getString('fiscal_ctrib_nac') || ''),
      nbs_padrao: String(st.getString('fiscal_nbs') || ''),
      serie_teste: st.get('fiscal_serie_teste') === true,
      live: st.getBool('fiscal_live_enabled') === true,
      ambiente: String(st.getString('fiscal_environment') || ''),
      nfse_serie: String(st.getString('fiscal_nfse_serie') || ''),
      nfse_proximo: Number(st.get('fiscal_next_nfse') || 0),
    }
  } catch (_) {}

  return e.json(200, { ok: true, cfg: cfg, itens: itens })
})
