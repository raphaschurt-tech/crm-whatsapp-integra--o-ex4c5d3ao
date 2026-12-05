// Auditoria de localizacao por bipe — rotas do CRM.
//
// PEDIDO DO RAPHAEL (05/12, voz):
//   "vou digitando os codigos da localizacao especifica para saber se esta
//    sobrando produto, ou faltando, ou fora da localizacao. Coleciono a
//    localizacao e bipo todos os codigos de barras do fornecedor ou SKU RPA, mudo
//    para a proxima localizacao e segue. No final imprime relatorio onde esta
//    fora, ou nao tem localizacao, ou falta ou sobra."
//
// O codigo bipado pode ser QUALQUER um destes, e a busca tenta todos em ordem:
//   1. SKU RPA              (products.sku)
//   2. codigo de barras     (products.barcode)
//   3. codigo do fornecedor (products.reduced_code) e nfe_product_mappings.supplier_code
//   4. codigo original OEM  (products.original_code)
//
// JSVM: tudo inline, um alvo por rota, sem helper de topo.

// -------------------------------------------------- abre uma sessao
routerAdd(
  'POST',
  '/backend/v1/stock/auditoria/iniciar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const notas = String(req.notes || '').slice(0, 2000)
    const agora = new Date(Date.now() - 3 * 3600 * 1000)
    const code =
      'AUD-' +
      agora.toISOString().slice(0, 10).replace(/-/g, '') +
      '-' +
      String(Date.now()).slice(-5)

    try {
      const col = $app.findCollectionByNameOrId('stock_audit_sessions')
      const rec = new Record(col)
      rec.set('code', code)
      rec.set('status', 'aberta')
      rec.set('started_at', new Date().toISOString())
      rec.set('notes', notas)
      rec.set('locations_count', 0)
      rec.set('scans_count', 0)
      rec.set('items_count', 0)
      if (e.auth) rec.set('created_by', e.auth.id)
      $app.save(rec)
      console.log('[AUDIT-START]', JSON.stringify({ code: code, id: rec.id }))
      return e.json(200, { ok: true, id: rec.id, code: code })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------- bipa um codigo numa localizacao
routerAdd(
  'POST',
  '/backend/v1/stock/auditoria/bipar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const sessionId = String(req.session_id || '').trim()
    const local = String(req.location || '')
      .trim()
      .toUpperCase()
    const codigoBruto = String(req.code || '').trim()
    const qtd = Number(req.quantity || 1)
    // Quando o codigo serve para mais de um produto, a tela pergunta qual e e
    // manda o id aqui. Com o id, nao ha o que adivinhar.
    const produtoEscolhido = String(req.product_id || '').trim()

    if (!sessionId) return e.json(400, { ok: false, error: 'session_id obrigatorio' })
    if (!local)
      return e.json(400, {
        ok: false,
        error: 'location obrigatoria: digite a localizacao antes de bipar',
      })
    if (!codigoBruto && !produtoEscolhido)
      return e.json(400, { ok: false, error: 'code obrigatorio' })

    function soDigitos(s) {
      return String(s == null ? '' : s).replace(/[^0-9]/g, '')
    }
    // O leitor as vezes manda o codigo com espaco ou quebra de linha no fim.
    const codigo = codigoBruto.replace(/\s+/g, '').toUpperCase()
    const semZeros = codigo.replace(/^0+/, '')

    try {
      $app.findRecordById('stock_audit_sessions', sessionId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Sessao de auditoria nao encontrada' })
    }

    // ---- procura o produto
    // ATENCAO: 2.882 codigos na base sao, ao mesmo tempo, SKU de um produto e
    // codigo reduzido de OUTRO (medido em 05/12). Escolher "o primeiro que
    // achou" apontaria para a peca errada. Por isso TODAS as pistas sao
    // juntadas e:
    //   - se sobrou UM produto -> e ele;
    //   - se a localizacao bipada decide (so um deles se declara ali) -> e ele;
    //   - se continuar empatado -> NAO escolhe: devolve 'ambiguo' com a lista.
    const pistas = []
    function junta(filtro, params, rotulo) {
      try {
        const achou = $app.findRecordsByFilter('products', filtro, 'created', 8, 0, params)
        for (let i = 0; i < achou.length; i++) {
          pistas.push({ prod: achou[i], como: rotulo })
        }
      } catch (_) {}
    }

    junta('sku = {:c} && is_active = true', { c: codigo }, 'sku')
    junta('barcode = {:c} && is_active = true', { c: codigo }, 'barcode')
    junta('reduced_code = {:c} && is_active = true', { c: codigo }, 'fornecedor')
    junta('original_code = {:c} && is_active = true', { c: codigo }, 'original')
    if (semZeros !== codigo) {
      junta('barcode = {:c} && is_active = true', { c: semZeros }, 'barcode')
      junta('reduced_code = {:c} && is_active = true', { c: semZeros }, 'fornecedor')
    }
    // Codigo de barras do fornecedor pode ser EAN de 13 e chegar com 12.
    if (soDigitos(codigo).length >= 8 && soDigitos(codigo) !== codigo) {
      junta('barcode = {:c} && is_active = true', { c: soDigitos(codigo) }, 'barcode')
    }

    // Deduplica mantendo a primeira pista de cada produto.
    const candidatos = []
    const vistos = {}
    for (let i = 0; i < pistas.length; i++) {
      if (!vistos[pistas[i].prod.id]) {
        vistos[pistas[i].prod.id] = true
        candidatos.push(pistas[i])
      }
    }

    function normLocC(s) {
      return String(s == null ? '' : s)
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '')
    }
    const alvoBip = normLocC(local)

    let prod = null
    let tipoCodigo = 'manual'
    let ambiguos = []

    // Ele pode ter escolhido o produto na tela, quando o codigo servia para mais
    // de um. Com o id, nao ha o que procurar nem adivinhar.
    if (produtoEscolhido) {
      try {
        prod = $app.findRecordById('products', produtoEscolhido)
        tipoCodigo = 'manual'
      } catch (_) {
        prod = null
      }
    }

    if (prod) {
      // ja resolvido pela escolha dele
    } else if (candidatos.length === 1) {
      prod = candidatos[0].prod
      tipoCodigo = candidatos[0].como
    } else if (candidatos.length > 1) {
      // A localizacao bipada desempata: so fica quem se declara ali.
      const doLocal = []
      for (let i = 0; i < candidatos.length; i++) {
        const p = candidatos[i].prod
        const mont = normLocC(
          String(p.getString('location_1') || '') +
            String(p.getString('location_2') || '') +
            String(p.getString('location_3') || ''),
        )
        if (mont && mont === alvoBip) doLocal.push(candidatos[i])
      }
      if (doLocal.length === 1) {
        prod = doLocal[0].prod
        tipoCodigo = doLocal[0].como
        console.log(
          '[AUDIT-DESEMPATE]',
          JSON.stringify({ codigo: codigo, local: local, sku: prod.getString('sku') }),
        )
      } else {
        // Nao da para escolher sem chutar. Devolve a lista para ele decidir.
        ambiguos = candidatos.map(function (c) {
          const p = c.prod
          return {
            sku: p.getString('sku'),
            nome: p.getString('name'),
            local: (
              String(p.getString('location_1') || '') +
              '-' +
              String(p.getString('location_2') || '') +
              '-' +
              String(p.getString('location_3') || '')
            )
              .replace(/-+$/, '')
              .replace(/^-/, ''),
            como: c.como,
            id: p.id,
          }
        })
        console.log('[AUDIT-AMBIGUO]', JSON.stringify({ codigo: codigo, quantos: ambiguos.length }))

        // Grava o bipe como ambiguo (sem produto), para nao perder o registro.
        try {
          const colA = $app.findCollectionByNameOrId('stock_audit_scans')
          const recA = new Record(colA)
          recA.set('session', sessionId)
          recA.set('location', local)
          recA.set('scanned_code', codigo.slice(0, 60))
          recA.set('code_kind', 'manual')
          recA.set('quantity', qtd > 0 ? qtd : 1)
          recA.set('found', false)
          recA.set('situation', 'nao_encontrado')
          recA.set('notes', 'AMBIGUO: ' + ambiguos.length + ' produtos usam esse codigo')
          if (e.auth) recA.set('created_by', e.auth.id)
          $app.save(recA)
        } catch (_) {}

        return e.json(200, {
          ok: true,
          encontrado: false,
          situacao: 'ambiguo',
          ambiguos: ambiguos,
          mensagem:
            'ATENCAO: o codigo ' +
            codigo +
            ' serve para ' +
            ambiguos.length +
            ' produtos diferentes e nenhum deles esta declarado em ' +
            local +
            '. Escolha qual e (o SKU RPA nao tem duvida).',
        })
      }
    }

    // ---- localizacoes que o cadastro diz para esse produto
    let locaisCadastro = ''
    let situacao = 'nao_encontrado'
    let nomeProd = ''
    let skuProd = ''

    // A localizacao no cadastro sao TRES campos (ex.: location_1='2',
    // location_2='A', location_3='7' = 2-A-7). A comparacao e pela MONTAGEM dos
    // tres, ignorando hifen, espaco e barra, para ele poder digitar 2A7, 2-A-7
    // ou 2 A 7 e dar no mesmo.
    function normalizaLoc(s) {
      return String(s == null ? '' : s)
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '')
    }

    if (prod) {
      skuProd = prod.getString('sku')
      nomeProd = prod.getString('name')
      const l1 = String(prod.getString('location_1') || '').trim()
      const l2 = String(prod.getString('location_2') || '').trim()
      const l3 = String(prod.getString('location_3') || '').trim()
      const partes = []
      if (l1) partes.push(l1.toUpperCase())
      if (l2) partes.push(l2.toUpperCase())
      if (l3) partes.push(l3.toUpperCase())
      locaisCadastro = partes.join('-')

      const montada = normalizaLoc(l1 + l2 + l3)
      const digitada = normalizaLoc(local)

      if (!montada) situacao = 'sem_local'
      else if (montada === digitada) situacao = 'ok'
      else situacao = 'fora'
    }

    try {
      const col = $app.findCollectionByNameOrId('stock_audit_scans')
      const rec = new Record(col)
      rec.set('session', sessionId)
      rec.set('location', local)
      rec.set('scanned_code', codigo.slice(0, 60))
      rec.set('code_kind', tipoCodigo)
      rec.set('quantity', qtd > 0 ? qtd : 1)
      rec.set('found', Boolean(prod))
      rec.set('situation', situacao)
      if (prod) {
        rec.set('product', prod.id)
        rec.set('sku', skuProd)
        rec.set('product_name', nomeProd.slice(0, 300))
        rec.set('product_locations', locaisCadastro)
      }
      if (e.auth) rec.set('created_by', e.auth.id)
      $app.save(rec)

      console.log(
        '[AUDIT-SCAN]',
        JSON.stringify({
          sessao: sessionId,
          local: local,
          codigo: codigo,
          achou: Boolean(prod),
          sku: skuProd,
          situacao: situacao,
          cadastro: locaisCadastro,
          caminho: tipoCodigo,
        }),
      )

      return e.json(200, {
        ok: true,
        scan_id: rec.id,
        encontrado: Boolean(prod),
        sku: skuProd,
        nome: nomeProd,
        localizacao_cadastrada: locaisCadastro,
        situacao: situacao,
        como_achou: tipoCodigo,
        candidatos: candidatos.length,
        mensagem: !prod
          ? 'Codigo ' + codigo + ' nao esta em nenhum cadastro de produto.'
          : situacao === 'ok'
            ? 'Confere: ' + skuProd + ' e desta localizacao.'
            : situacao === 'sem_local'
              ? skuProd + ' nao tem localizacao cadastrada.'
              : 'ATENCAO: ' +
                skuProd +
                ' esta cadastrado em ' +
                locaisCadastro +
                ', nao em ' +
                local +
                '.',
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------- fecha e gera o relatorio
routerAdd(
  'POST',
  '/backend/v1/stock/auditoria/fechar',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {}
    const sessionId = String(req.session_id || '').trim()
    if (!sessionId) return e.json(400, { ok: false, error: 'session_id obrigatorio' })

    let sess = null
    try {
      sess = $app.findRecordById('stock_audit_sessions', sessionId)
    } catch (_) {
      return e.json(404, { ok: false, error: 'Sessao nao encontrada' })
    }

    let scans = []
    try {
      scans = $app.findRecordsByFilter('stock_audit_scans', 'session = {:s}', 'created', 20000, 0, {
        s: sessionId,
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    // ---- agrupa por PRODUTO x LOCALIZACAO (bipar 3x o mesmo item = qtd 3)
    const porProdutoLocal = {}
    const locaisVistas = {}
    const naoEncontrados = []
    let totalBipes = 0

    for (let i = 0; i < scans.length; i++) {
      const s = scans[i]
      totalBipes++
      const loc = s.getString('location')
      locaisVistas[loc] = loc
      const prodId = s.getString('product')
      if (!prodId) {
        naoEncontrados.push({
          codigo: s.getString('scanned_code'),
          local: loc,
          quando: String(s.getString('created') || '')
            .slice(0, 16)
            .replace('T', ' '),
        })
        continue
      }
      const chave = prodId + '||' + loc
      if (!porProdutoLocal[chave]) {
        porProdutoLocal[chave] = {
          produto_id: prodId,
          sku: s.getString('sku'),
          nome: s.getString('product_name'),
          local_bipada: loc,
          local_cadastro: s.getString('product_locations') || '',
          qtd_bipada: 0,
          situacao: s.getString('situation'),
        }
      }
      porProdutoLocal[chave].qtd_bipada += Number(s.get('quantity') || 1)
    }

    // ---- o que o cadastro DIZ que deveria estar em cada localizacao
    // (so entra no "falta" o produto que tem localizacao cadastrada e nao foi bipado)
    const itens = []
    const chaves = Object.keys(porProdutoLocal)
    let falta = 0
    let sobra = 0
    let fora = 0
    let semLocal = 0

    for (let i = 0; i < chaves.length; i++) {
      const it = porProdutoLocal[chaves[i]]
      let sit = it.situacao
      let motivo = ''

      if (sit === 'ok') {
        // Confere a quantidade: o cadastro tem stock_quantity. Se bipou menos,
        // pode ser falta; se bipou mais, sobra.
        let cadastrado = 0
        try {
          const p = $app.findRecordById('products', it.produto_id)
          cadastrado = Number(p.get('stock_quantity') || 0)
          it.estoque_cadastro = cadastrado
        } catch (_) {}
        if (cadastrado > 0 && it.qtd_bipada < cadastrado) {
          sit = 'falta'
          motivo = 'Cadastro tem ' + cadastrado + ', bipado ' + it.qtd_bipada
          falta++
        } else if (cadastrado >= 0 && it.qtd_bipada > cadastrado && cadastrado > 0) {
          sit = 'sobra'
          motivo = 'Cadastro tem ' + cadastrado + ', bipado ' + it.qtd_bipada
          sobra++
        } else if (cadastrado <= 0) {
          motivo = 'Sem saldo no cadastro (estoque zero) — conferir'
        }
      } else if (sit === 'fora') {
        motivo = 'Estava em ' + it.local_bipada + ', cadastro diz ' + it.local_cadastro
        fora++
      } else if (sit === 'sem_local') {
        motivo = 'Produto sem localizacao cadastrada'
        semLocal++
      }

      it.situacao = sit
      it.motivo = motivo
      itens.push(it)
    }

    // ---- produtos do cadastro que TEM a localizacao e NAO foram bipados
    // A localizacao sao tres campos montados. Para saber quem DEVERIA estar na
    // localizacao digitada, compara-se a montagem normalizada dos tres.
    const naoBipados = []
    const locaisArr = Object.keys(locaisVistas)

    function normLoc2(s) {
      return String(s == null ? '' : s)
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '')
    }

    if (locaisArr.length > 0) {
      const primeiro = normLoc2(locaisArr[0])
      try {
        // Traz so os que tem localizacao preenchida; a montagem decide o resto.
        const candidatos = $app.findRecordsByFilter(
          'products',
          'is_active = true && location_1 != ""',
          'sku',
          6000,
          0,
        )
        for (let k = 0; k < candidatos.length; k++) {
          const p = candidatos[k]
          const mont = normLoc2(
            String(p.getString('location_1') || '') +
              String(p.getString('location_2') || '') +
              String(p.getString('location_3') || ''),
          )
          if (!mont) continue
          // Uma localizacao so: a que estiver no cadastro deste produto.
          let digitouAqui = false
          const chavesLoc = Object.keys(locaisVistas)
          for (let z = 0; z < chavesLoc.length; z++) {
            if (normLoc2(chavesLoc[z]) === mont) {
              digitouAqui = true
              break
            }
          }
          if (!digitouAqui) continue
          // Bipado conta por PRODUTO naquela localizacao. A chave do bipe foi
          // gravada com o texto DIGITADO, entao procura-se por qualquer chave
          // deste produto cuja localizacao normalize para a mesma prateleira.
          let foiBipado = false
          const chavesBipadas = Object.keys(porProdutoLocal)
          for (let z = 0; z < chavesBipadas.length; z++) {
            const partes = chavesBipadas[z].split('||')
            if (partes[0] === p.id && normLoc2(partes[1]) === mont) {
              foiBipado = true
              break
            }
          }
          if (!foiBipado) {
            naoBipados.push({
              sku: p.getString('sku'),
              nome: p.getString('name'),
              local: mont,
              estoque: Number(p.get('stock_quantity') || 0),
            })
          }
        }
        console.log(
          '[AUDIT-NAO-BIPADOS]',
          JSON.stringify({ achou: naoBipados.length, ref: primeiro }),
        )
      } catch (err) {
        console.log('[AUDIT-NAO-BIPADOS-ERR]', String(err))
      }
    }

    itens.sort(function (a, b) {
      const ordem = { fora: 1, falta: 2, sem_local: 3, sobra: 4, ok: 5 }
      return (ordem[a.situacao] || 9) - (ordem[b.situacao] || 9)
    })

    try {
      sess.set('status', 'fechada')
      sess.set('closed_at', new Date().toISOString())
      sess.set('locations_count', locaisArr.length)
      sess.set('scans_count', totalBipes)
      sess.set('items_count', itens.length)
      sess.set('falta_count', falta)
      sess.set('sobra_count', sobra)
      sess.set('fora_count', fora)
      sess.set('sem_local_count', semLocal)
      $app.save(sess)
    } catch (_) {}

    console.log(
      '[AUDIT-CLOSE]',
      JSON.stringify({
        sessao: sess.getString('code'),
        locais: locaisArr.length,
        bipes: totalBipes,
        itens: itens.length,
        fora: fora,
        falta: falta,
        sobra: sobra,
        semLocal: semLocal,
        naoBipados: naoBipados.length,
      }),
    )

    return e.json(200, {
      ok: true,
      sessao: { id: sess.id, codigo: sess.getString('code') },
      resumo: {
        localizacoes: locaisArr.length,
        bipes: totalBipes,
        produtos: itens.length,
        fora: fora,
        falta: falta,
        sobra: sobra,
        sem_localizacao: semLocal,
        codigos_desconhecidos: naoEncontrados.length,
        cadastro_nao_bipado: naoBipados.length,
      },
      localizacoes: locaisArr.sort(),
      fora: itens.filter(function (x) {
        return x.situacao === 'fora'
      }),
      falta: itens.filter(function (x) {
        return x.situacao === 'falta'
      }),
      sobra: itens.filter(function (x) {
        return x.situacao === 'sobra'
      }),
      sem_localizacao: itens.filter(function (x) {
        return x.situacao === 'sem_local'
      }),
      conferem: itens.filter(function (x) {
        return x.situacao === 'ok'
      }),
      codigos_desconhecidos: naoEncontrados,
      cadastro_nao_bipado: naoBipados,
    })
  },
  $apis.requireAuth(),
)

// ------------------------------------------ consulta enquanto audita
routerAdd(
  'GET',
  '/backend/v1/stock/auditoria/andamento',
  (e) => {
    let id = ''
    try {
      id = String(e.request.url.query().get('session_id') || '')
    } catch (_) {}
    if (!id) return e.json(400, { ok: false, error: 'session_id obrigatorio' })

    let scans = []
    try {
      scans = $app.findRecordsByFilter('stock_audit_scans', 'session = {:s}', '-created', 5000, 0, {
        s: id,
      })
    } catch (err) {
      return e.json(500, { ok: false, error: String(err) })
    }

    const porLocal = {}
    const ultimos = []
    for (let i = 0; i < scans.length; i++) {
      const s = scans[i]
      const loc = s.getString('location')
      if (!porLocal[loc]) porLocal[loc] = { bipes: 0, ok: 0, fora: 0, sem_local: 0, nao_achado: 0 }
      porLocal[loc].bipes++
      const sit = s.getString('situation')
      if (sit === 'ok') porLocal[loc].ok++
      else if (sit === 'fora') porLocal[loc].fora++
      else if (sit === 'sem_local') porLocal[loc].sem_local++
      else porLocal[loc].nao_achado++
      if (i < 15) {
        ultimos.push({
          codigo: s.getString('scanned_code'),
          local: loc,
          sku: s.getString('sku'),
          nome: s.getString('product_name'),
          situacao: sit,
          achou: s.getBool('found'),
        })
      }
    }

    return e.json(200, {
      ok: true,
      total_bipes: scans.length,
      por_localizacao: porLocal,
      ultimos: ultimos,
    })
  },
  $apis.requireAuth(),
)
