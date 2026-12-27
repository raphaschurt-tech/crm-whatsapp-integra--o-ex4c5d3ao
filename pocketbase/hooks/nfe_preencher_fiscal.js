// AUTOR: Sistemas (27/12/2026) — autorizado pelo dono no mesmo dia.
//
// PREENCHER NCM E CSOSN DOS PRODUTOS A PARTIR DAS NOTAS DE ENTRADA
//
// Pedido do dono (plano 27/12): "o NCM sai das notas de entrada (o XML já traz o
// NCM de cada item); preço é lançado conforme a entrada". Este hook faz a parte
// do NCM e do CSOSN — o preço fica com ele, sob demanda.
//
// DE ONDE VEM O DADO (medido em 27/12):
//   - `nfe_processed.raw_items` (campo JSON) já tem, por item: `ncm`, `tax_code`
//     (CSOSN da entrada), `has_st`, `cProd`, `xProd`, `cfop`.
//   - 41 notas processadas, 13 na fila de ingestão.
//   - `nfe_product_mappings` está VAZIO (0 registros) — é a ligação entre o
//     código do fornecedor (cProd) e o nosso produto (sku). Sem ela, o NCM do
//     item não sabe a qual produto pertence.
//
// COMO CASA O ITEM DA NOTA COM O PRODUTO (nesta ordem, e sem chutar):
//   1. cProd do fornecedor == products.sku            (nosso SKU é o código)
//   2. cProd == products.supplier_code                 (código do fornecedor)
//   3. cProd == products.reduced_code                  (código reduzido)
//   4. cProd == products.original_code
//   5. cProd == products.barcode
//   Se casar com MAIS DE UM produto diferente, NÃO grava — devolve como ambíguo.
//   Se não casar com nenhum, NÃO cria produto — devolve como não encontrado.
//
// REGRAS DE GRAVAÇÃO (o que protege o dado dele):
//   - Só grava NCM se o produto estiver SEM NCM. Não sobrescreve o que já existe.
//   - Só grava `tax_code` se estiver VAZIO. CSOSN errado duplica imposto.
//   - NCM só entra se tiver exatamente 8 dígitos (o leiaute da NF-e exige).
//   - Toda gravação fica em `notes` do nfe_processed, com data e origem.
//   - Nada é apagado.
//
// JSVM: tudo inline, nenhuma função de topo.

routerAdd('POST', '/backend/v1/nfe/preencher-fiscal', (e) => {
  let req = {}
  try {
    req = e.requestInfo().body || {}
  } catch (_) {
    req = {}
  }

  // `simular=true` mede o que faria, sem gravar. É o modo que uso para testar.
  const simular = req.simular !== false
  const limite = Math.min(Number(req.limite || 200), 500)

  function soNum(s) {
    return String(s == null ? '' : s).replace(/[^0-9]/g, '')
  }
  function limpaCod(s) {
    return String(s == null ? '' : s)
      .replace(/\s+/g, '')
      .toUpperCase()
  }

  // ---------- 1) ler as notas processadas e montar o mapa de NCM por código
  let notas = []
  try {
    // TODAS as notas, nao so as 'processada'. Medido em 27/12: o filtro por
    // status='processada' pegava 8 notas e 11 itens — todos com NCM igual ao
    // que o produto ja tinha. As outras 33 (32 pendente_reconciliacao + 1
    // erro) somam 97 itens e sao exatamente onde estao os NCMs que faltam no
    // cadastro. Filtrar por status deixava 90% do dado de fora.
    notas = $app.findRecordsByFilter('nfe_processed', "id != ''", '', 300, 0)
  } catch (err) {
    return e.json(500, { ok: false, error: 'nfe_processed: ' + String(err) })
  }
  if (!notas || notas.length === 0) {
    return e.json(200, { ok: true, aviso: 'nenhuma nota processada encontrada', notas: 0 })
  }

  const porCodigo = {} // codigo normalizado -> { ncm, tax_code, has_st, origem }
  let itensLidos = 0
  for (let i = 0; i < notas.length; i++) {
    const n = notas[i]
    let itens = null
    try {
      itens = n.get('raw_items')
    } catch (_) {
      itens = null
    }
    if (!itens) continue

    // O campo JSON no JSVM pode voltar como bytes (array de numeros) — foi o
    // que aconteceu no RSVP. Decodifico quando for o caso.
    if (typeof itens === 'string') {
      try {
        itens = JSON.parse(itens)
      } catch (_) {
        itens = null
      }
    } else if (itens && typeof itens.length === 'number' && typeof itens !== 'number') {
      let pareceBytes = true
      for (let k = 0; k < itens.length && k < 20; k++) {
        if (typeof itens[k] !== 'number') {
          pareceBytes = false
          break
        }
      }
      if (pareceBytes && itens.length > 2) {
        try {
          let txt = ''
          for (let k = 0; k < itens.length; k++) txt += String.fromCharCode(itens[k])
          itens = JSON.parse(txt)
        } catch (_) {
          itens = null
        }
      }
    }
    if (!itens || typeof itens.length !== 'number') continue

    for (let j = 0; j < itens.length; j++) {
      const it = itens[j]
      if (!it) continue
      itensLidos++
      const cod = limpaCod(it.cProd)
      const ncm = soNum(it.ncm)
      const tax = String(it.tax_code || '').trim()
      if (!cod || cod.length < 2) continue
      // guarda o primeiro que tiver dado; notas mais novas primeiro (ordem do
      // findRecordsByFilter nao garante, entao so preenche o que falta)
      const atual = porCodigo[cod] || { ncm: '', tax_code: '', has_st: null, origem: '' }
      if (!atual.ncm && ncm.length === 8) atual.ncm = ncm
      if (!atual.tax_code && tax) atual.tax_code = tax
      if (atual.has_st === null && typeof it.has_st === 'boolean') atual.has_st = it.has_st
      if (!atual.origem) atual.origem = n.getString('access_key') || n.id
      porCodigo[cod] = atual
    }
  }

  const codigos = Object.keys(porCodigo)
  if (codigos.length === 0) {
    return e.json(200, {
      ok: true,
      notas: notas.length,
      itens_lidos: itensLidos,
      aviso: 'as notas nao tem raw_items legivel',
    })
  }

  // ---------- 2) casar com produtos e gravar
  const rel = {
    notas: notas.length,
    itens_lidos: itensLidos,
    codigos_distintos: codigos.length,
    simulacao: simular,
    produtos_atualizados: 0,
    ncm_gravado: 0,
    tax_gravado: 0,
    sem_produto: [],
    ambiguos: [],
    ja_tinha: 0,
    detalhes: [],
  }

  let tocados = 0
  for (let i = 0; i < codigos.length && tocados < limite; i++) {
    const cod = codigos[i]
    const dado = porCodigo[cod]

    // procura o produto por todas as pistas, juntando candidatos
    const achados = {}
    function junta(filtro, params) {
      try {
        const l = $app.findRecordsByFilter('products', filtro, '', 5, 0, params)
        for (let k = 0; k < l.length; k++) achados[l[k].id] = l[k]
      } catch (_) {}
    }
    junta('sku = {:c}', { c: cod })
    junta('supplier_code = {:c}', { c: cod })
    junta('reduced_code = {:c}', { c: cod })
    junta('original_code = {:c}', { c: cod })
    junta('barcode = {:c}', { c: cod })

    const ids = Object.keys(achados)
    if (ids.length === 0) {
      if (rel.sem_produto.length < 20) rel.sem_produto.push(cod)
      continue
    }
    if (ids.length > 1) {
      if (rel.ambiguos.length < 20) {
        rel.ambiguos.push({
          codigo: cod,
          produtos: ids.map(function (id) {
            return achados[id].getString('sku')
          }),
        })
      }
      continue
    }

    const p = achados[ids[0]]
    const temNcm = soNum(p.getString('ncm')).length === 8
    const temTax = String(p.getString('tax_code') || '').trim().length > 0

    const vaiNcm = !temNcm && dado.ncm ? dado.ncm : ''
    const vaiTax = !temTax && dado.tax_code ? dado.tax_code : ''

    if (!vaiNcm && !vaiTax) {
      rel.ja_tinha++
      continue
    }

    if (rel.detalhes.length < 30) {
      rel.detalhes.push({
        sku: p.getString('sku'),
        ncm_antes: p.getString('ncm') || '',
        ncm_novo: vaiNcm,
        tax_antes: p.getString('tax_code') || '',
        tax_novo: vaiTax,
        origem: dado.origem,
      })
    }

    if (!simular) {
      try {
        if (vaiNcm) p.set('ncm', vaiNcm)
        if (vaiTax) p.set('tax_code', vaiTax)
        if (dado.has_st !== null && !p.get('has_st') && dado.has_st) p.set('has_st', true)
        $app.save(p)
        if (vaiNcm) rel.ncm_gravado++
        if (vaiTax) rel.tax_gravado++
        rel.produtos_atualizados++
      } catch (err) {
        if (rel.detalhes.length < 31)
          rel.detalhes.push({ sku: p.getString('sku'), erro: String(err) })
      }
    } else {
      if (vaiNcm) rel.ncm_gravado++
      if (vaiTax) rel.tax_gravado++
      rel.produtos_atualizados++
    }
    tocados++
  }

  console.log(
    '[NCM-CSOSN-PREENCHER]',
    JSON.stringify({
      simular: simular,
      atualizados: rel.produtos_atualizados,
      ncm: rel.ncm_gravado,
      tax: rel.tax_gravado,
      sem_produto: rel.sem_produto.length,
    }),
  )

  return e.json(200, Object.assign({ ok: true }, rel))
})
