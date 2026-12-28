// TEMPORARIO — inspecao da NFS-e da OS, para montar o documento dela (28/12)
// Rota: /backend/v1/nfsediag?chave=...&os=PED-0013
//
// POR QUE EXISTE: o dono viu que o e-mail leva DUAS notas no texto (NF-e e
// NFS-e) mas o PDF que vai e SO o DANFE do produto. A OS tem servico e produto,
// entao o cliente precisa dos dois documentos. Antes de montar o PDF da NFS-e
// (nao existe "DANFSe" do produto — e outro leiaute), preciso ver quais campos
// a fila fiscal realmente guarda: chave, numero, serie, payload.
//
// Nao altera nada. Vira stub 404 quando o ciclo fechar.

routerAdd('GET', '/backend/v1/nfsediag', (e) => {
  const q = e.request.url.query()
  if (String(q.get('chave') || '').trim() !== 'k7f3a91b2c') {
    return e.json(404, { ok: false, error: 'nao encontrado' })
  }

  const codigo = String(q.get('os') || 'PED-0013').trim()
  let order = null
  try {
    order = $app.findFirstRecordByFilter('orders', 'code = {:c}', { c: codigo })
  } catch (_) {
    order = null
  }
  if (!order) return e.json(404, { ok: false, error: 'OS nao encontrada' })

  let fila = []
  try {
    fila = $app.findRecordsByFilter('fiscal_queue', 'order = {:o}', '', 10, 0, { o: order.id })
  } catch (_) {
    fila = []
  }

  const notas = []
  for (let i = 0; i < fila.length; i++) {
    const r = fila[i]
    let payload = {}
    try {
      payload = JSON.parse(r.getString('payload') || '{}')
    } catch (_) {
      payload = {}
    }
    notas.push({
      id: r.id,
      tipo: r.getString('document_type'),
      numero: Number(r.get('number') || 0),
      serie: r.getString('series'),
      status: r.getString('status'),
      chave: r.getString('access_key') || '',
      protocolo: r.getString('protocol') || '',
      // quais campos do payload existem — preciso saber se da para montar o
      // documento sem pedir nada ao dono
      payload_chaves: Object.keys(payload),
      payload_tamanho: r.getString('payload').length,
      // amostra dos valores que importam para o documento fiscal
      amostra: {
        tomador_nome: payload.tomador_nome || '',
        tomador_documento: payload.tomador_documento || '',
        valor: payload.valor || 0,
        descricao: String(payload.descricao || '').slice(0, 120),
        competencia: payload.competencia || '',
        municipio: payload.municipio || payload.municipio_codigo || '',
        servico_codigo: payload.servico_codigo || payload.ctrib_nac || '',
      },
    })
  }

  return e.json(200, {
    ok: true,
    os: codigo,
    order_id: order.id,
    fiscal_document: order.getString('fiscal_document'),
    fiscal_status: order.getString('fiscal_status'),
    notas: notas,
  })
})
