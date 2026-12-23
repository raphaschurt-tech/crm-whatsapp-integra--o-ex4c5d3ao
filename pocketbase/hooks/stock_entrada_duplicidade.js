// pocketbase/hooks/stock_entrada_duplicidade.js
//
// TRAVA DE DUPLICIDADE da entrada por OS/nota (pedido 22/12/2026: "pode: B —
// entrada pela foto da OS, com a trava de duplicidade").
//
// Antes de abrir uma sessao por OS, pergunta: essa OS (reference) ja teve uma
// sessao finalizada? Se sim, devolve a sessao anterior para ele decidir se
// ainda quer abrir (confirmar=true grava duplicata_de na nova sessao).
//
// JSVM: tudo inline.
routerAdd(
  'POST',
  '/backend/v1/stock/entrada/duplicidade',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}

    const reference = String(req.reference || '').trim()
    const origin = String(req.origin || '').trim()
    if (!reference) return e.json(200, { ok: true, duplicado: false })

    try {
      const achadas = $app.findRecordsByFilter(
        'stock_entry_sessions',
        'reference = {:r} && status = "finalizada"',
        '-created',
        5,
        0,
        { r: reference },
      )
      const lista = []
      for (let i = 0; i < achadas.length; i++) {
        const s = achadas[i]
        lista.push({
          id: s.id,
          code: s.getString('code'),
          origin: s.getString('origin'),
          reference: s.getString('reference'),
          items_count: Number(s.get('items_count') || 0),
          total_quantity: Number(s.get('total_quantity') || 0),
          finished_at: s.getString('finished_at'),
        })
      }
      return e.json(200, {
        ok: true,
        duplicado: lista.length > 0,
        sessoes: lista,
        mensagem:
          lista.length > 0
            ? 'A referencia ' + reference + ' ja foi lancada na entrada ' + lista[0].code + '.'
            : '',
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)
