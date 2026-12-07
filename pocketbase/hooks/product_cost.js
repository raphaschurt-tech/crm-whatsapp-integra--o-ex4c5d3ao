// Rotas de custo do produto — POST /backend/v1/products/custo
//
// Por que existem (07/12/2026): pedido dele, "custo de produto deixa só ADM
// também". O campo `cost` (e price_110/price_130) saiu da API publica para
// ninguem comum ver. Mas a TELA do produto (Stock > Produto) mostra e grava o
// custo — se o campo sumir sem mais nada, a tela quebra e o custo do produto
// novo se perde em silencio.
//
// Entao: o administrador le e grava o custo por aqui. A rota exige usuario
// logado com role = 'admin' e devolve 403 para qualquer outro.
//
//   { acao: 'ver',   id: '<produto>' }              -> { cost, price_110, price_130 }
//   { acao: 'gravar', id: '<produto>', cost, ... }  -> grava so esses campos
routerAdd('POST', '/backend/v1/products/custo', (e) => {
  const auth = e.auth
  if (!auth || String(auth.getString('role') || '') !== 'admin') {
    return e.json(403, { ok: false, error: 'Apenas o administrador acessa o custo do produto.' })
  }

  let body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {
    body = {}
  }

  const acao = String(body.acao || '').trim()
  const id = String(body.id || '').trim()
  if (!id) return e.json(400, { ok: false, error: 'Informe o produto.' })

  let rec = null
  try {
    rec = $app.findRecordById('products', id)
  } catch (_) {
    return e.json(404, { ok: false, error: 'Produto nao encontrado.' })
  }

  if (acao === 'ver') {
    return e.json(200, {
      ok: true,
      cost: Number(rec.get('cost') || 0),
      price_110: Number(rec.get('price_110') || 0),
      price_130: Number(rec.get('price_130') || 0),
    })
  }

  if (acao === 'gravar') {
    const campos = ['cost', 'price_110', 'price_130']
    for (let i = 0; i < campos.length; i++) {
      const k = campos[i]
      if (body[k] !== undefined && body[k] !== null && body[k] !== '') {
        const n = Number(body[k])
        if (!isNaN(n) && n >= 0) rec.set(k, n)
      }
    }
    try {
      $app.save(rec)
    } catch (err) {
      console.log('[PRODUTO-CUSTO-ERR]', String(err).slice(0, 200))
      return e.json(500, { ok: false, error: 'Nao foi possivel gravar o custo.' })
    }
    console.log('[PRODUTO-CUSTO-GRAVADO]', JSON.stringify({ sku: rec.getString('sku') }))
    return e.json(200, { ok: true })
  }

  return e.json(400, { ok: false, error: 'Acao invalida.' })
})
