// Rota: POST /backend/v1/customers/tipo
//
// Problema que apareceu em 07/12/2026: o cadastro rapido ("Novo cliente" dentro
// do orcamento) criava o cliente SEM `customer_type`. O formulario de orcamento
// so lista `customer_type = 'Cliente'` ou `'Ambos'` — entao o cliente nascia e
// nao aparecia para escolher, e ele tentava criar de novo, e de novo.
//
// O servidor agora garante o tipo: ao criar um cliente sem tipo, grava 'Cliente'.
// (Campo vazio nao pode ser preenchido por hook em todo caminho, entao esta rota
// tambem serve para corrigir os que ja existem.)
//
//   { acao: 'corrigir' } -> poe customer_type='Cliente' em quem esta vazio
routerAdd('POST', '/backend/v1/customers/tipo', (e) => {
  const auth = e.auth
  if (!auth) return e.json(401, { ok: false, error: 'Entre no sistema.' })

  let body = {}
  try {
    body = e.requestInfo().body || {}
  } catch (_) {
    body = {}
  }
  const acao = String(body.acao || '').trim()

  if (acao === 'corrigir') {
    if (String(auth.getString('role') || '') !== 'admin') {
      return e.json(403, { ok: false, error: 'Apenas o administrador.' })
    }
    let corrigidos = 0
    let restantes = []
    try {
      restantes = $app.findRecordsByFilter(
        'customers',
        'deleted != true && (customer_type = "" || customer_type = null)',
        'name',
        300,
        0,
      )
    } catch (err) {
      console.log('[CUSTOMERS-TIPO-LISTA-ERR]', String(err).slice(0, 200))
      return e.json(500, { ok: false, error: 'Falha ao listar os clientes sem tipo.' })
    }
    for (let i = 0; i < restantes.length; i++) {
      try {
        const r = restantes[i]
        r.set('customer_type', 'Cliente')
        $app.save(r)
        corrigidos++
      } catch (_) {}
    }
    console.log('[CUSTOMERS-TIPO-CORRIGIDO]', JSON.stringify({ corrigidos: corrigidos }))
    return e.json(200, { ok: true, corrigidos: corrigidos })
  }

  if (acao === 'checar') {
    let sem = 0
    try {
      const l = $app.findRecordsByFilter(
        'customers',
        'deleted != true && (customer_type = "" || customer_type = null)',
        '',
        1,
        0,
      )
      sem = l ? l.length : 0
    } catch (_) {}
    return e.json(200, { ok: true, sem_tipo: sem })
  }

  return e.json(400, { ok: false, error: 'Acao invalida.' })
})
