// TEMPORARIO — prova de entrega do PDF (28/12)
// Rota: /backend/v1/anexolink?chave=...&os=PED-XXXX
//
// POR QUE EXISTE: o e-mail nao consegue anexar arquivo neste ambiente (medido:
// as tres formas de `attachments` recusam com "Go struct conversion error ...
// to io.Reader" — o defeito e o binding do JSVM, nao o servidor de e-mail).
// Entao o e-mail leva um LINK do PDF. Esta rota calcula o MESMO link que o
// envio calcula, para eu chama-lo e conferir que volta %PDF — antes de mandar
// ao cliente um link que eu nao testei.
//
// Vira stub 404 quando o ciclo fechar.

routerAdd('GET', '/backend/v1/anexolink', (e) => {
  const q = e.request.url.query()
  const chave = String(q.get('chave') || '').trim()
  if (chave !== 'k7f3a91b2c') return e.json(404, { ok: false, error: 'nao encontrado' })

  const osCodigo = String(q.get('os') || '').trim()
  if (!osCodigo) return e.json(400, { ok: false, error: 'os obrigatorio' })

  let st = null
  try {
    st = $app.findFirstRecordByFilter('settings', "id != ''")
  } catch (_) {
    st = null
  }
  if (!st) return e.json(500, { ok: false, error: 'settings vazio' })
  const segredo = String(st.getString('dfe_worker_token') || '').trim()
  if (!segredo) return e.json(500, { ok: false, error: 'sem segredo' })

  let arqs = []
  try {
    arqs = $app.findRecordsByFilter(
      'server_commands',
      "solicitante = 'sistemas-nota' && parametro ~ {:o}",
      '',
      3,
      0,
      { o: osCodigo },
    )
  } catch (_) {
    arqs = []
  }
  if (!arqs || arqs.length === 0) return e.json(404, { ok: false, error: 'PDF nao encontrado' })

  const rec = arqs[0]
  const parametro = String(rec.getString('parametro') || '')
  const b64 = String(rec.getString('saida') || '')
  const tk = $security.sha256(osCodigo + '|' + parametro + '|' + segredo).slice(0, 32)

  const url =
    'https://crm-whatsapp-integracao-aee3e.shrd00.internal.goskip.dev' +
    '/backend/v1/nota_pdf?os=' +
    encodeURIComponent(osCodigo) +
    '&t=' +
    tk

  return e.json(200, {
    ok: true,
    os: osCodigo,
    parametro: parametro,
    bytes_b64: b64.length,
    url: url,
  })
})
