// TEMPORARIO — monta a DPS do PED-0011 em XML e devolve para o Raphael conferir.
routerAdd('GET', '/backend/v1/zz/previa', (e) => {
  if (String(e.request.url.query().get('k') || '') !== 'dgp-2026-12-24') {
    return e.json(403, { ok: false })
  }
  const out = {}

  let f = null
  try {
    const l = $app.findRecordsByFilter('fiscal_queue', 'id != ""', '-created', 1, 0)
    f = l && l.length ? l[0] : null
  } catch (err) {
    return e.json(200, { erro: String(err).slice(0, 150) })
  }
  if (!f) return e.json(200, { erro: 'fila vazia' })

  let p = null
  try {
    p = JSON.parse(String(f.getString('payload') || '{}'))
  } catch (_) {}
  out.fila = {
    os: f.getString('order_code'),
    tipo: f.getString('document_type'),
    numero: f.get('number'),
    serie: f.getString('series'),
    status: f.getString('status'),
  }
  out.payload = p

  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {}

  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  const dig = (s) => String(s == null ? '' : s).replace(/\D/g, '')
  const din = (v) => Number(v || 0).toFixed(2)

  const cnpj = dig(st ? st.getString('company_cnpj') : '')
  const im = st ? st.getString('inscricao_municipal') : ''
  const mun = st ? st.getString('municipio_codigo') : '3550308'
  const serie = String(p.serie || '2').padStart(5, '0')
  const numero = String(p.numero || 0).padStart(15, '0')
  const hoje = new Date().toISOString().slice(0, 10)
  const comp = p.competencia || hoje
  const idDps = 'DPS' + mun + '2' + '2' + cnpj.padStart(14, '0') + serie + numero

  const docToma = dig(p.tomador_documento)
  const tagToma = docToma.length > 11 ? 'CNPJ' : 'CPF'

  out.config = {
    cnpj: cnpj,
    im: im,
    municipio: mun,
    ctrib_nac: p.ctrib_nac,
    nbs: p.nbs,
    cst: p.cst,
    cclass_trib: p.cclass_trib,
    cind_op: p.cind_op,
    ambiente: st ? st.getString('fiscal_environment') : '',
    live: st ? st.get('fiscal_live_enabled') : null,
    serie_teste: st ? st.get('fiscal_serie_teste') : null,
  }

  // DPS simplificada, no leiaute 1.02 que o worker usa
  out.xml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.02">' +
    '<infDPS Id="' +
    esc(idDps) +
    '">' +
    '<tpAmb>2</tpAmb>' +
    '<dhEmi>' +
    hoje +
    'T00:00:00-03:00</dhEmi>' +
    '<verAplic>RPA-CRM-1.0</verAplic>' +
    '<serie>' +
    esc(String(p.serie)) +
    '</serie>' +
    '<nDPS>' +
    esc(String(p.numero)) +
    '</nDPS>' +
    '<dCompet>' +
    esc(comp) +
    '</dCompet>' +
    '<tpEmit>1</tpEmit>' +
    '<cLocEmi>' +
    esc(mun) +
    '</cLocEmi>' +
    '<prest>' +
    '<CNPJ>' +
    esc(cnpj) +
    '</CNPJ>' +
    (im ? '<IM>' + esc(im) + '</IM>' : '') +
    '<regTrib><opSimpNac>3</opSimpNac><regEspTrib>0</regEspTrib></regTrib>' +
    '</prest>' +
    '<toma><' +
    tagToma +
    '>' +
    esc(docToma) +
    '</' +
    tagToma +
    '><xNome>' +
    esc(p.tomador_nome) +
    '</xNome></toma>' +
    '<serv><locPrest><cLocPrestacao>' +
    esc(mun) +
    '</cLocPrestacao></locPrest>' +
    '<cServ><cTribNac>' +
    esc(p.ctrib_nac) +
    '</cTribNac>' +
    (p.nbs ? '<cNBS>' + esc(p.nbs) + '</cNBS>' : '') +
    '<xDescServ>' +
    esc(p.descricao) +
    '</xDescServ></cServ></serv>' +
    '<valores><vServPrest><vServ>' +
    din(p.valor) +
    '</vServ></vServPrest></valores>' +
    '<IBSCBS><indFinal>0</indFinal><cIndOp>' +
    esc(p.cind_op) +
    '</cIndOp><valores><trib><CST>' +
    esc(p.cst) +
    '</CST><cClassTrib>' +
    esc(p.cclass_trib) +
    '</cClassTrib></trib></valores></IBSCBS>' +
    '</infDPS></DPS>'

  return e.json(200, out)
})
