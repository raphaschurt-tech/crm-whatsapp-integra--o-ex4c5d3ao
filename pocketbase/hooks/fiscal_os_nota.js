// pocketbase/hooks/fiscal_os_nota.js
//
// CONFERÊNCIA OS × NOTA DO FORNECEDOR (pedido do Raphael, 24/12/2026).
//
// O problema real que isto resolve: existem fornecedores que só mandam a nota
// no fechamento. A mercadoria já entrou pela OS (com foto da OS e itens
// bipados, estoque já lançado). Quando a nota chega, não se pode lançar estoque
// de novo — mas é preciso CONFERIR o que a OS trouxe contra o que a nota cobrou,
// e manifestar a nota.
//
// As duas entradas não se reconheciam: na sessão por OS o campo 'reference'
// guarda o número da OS (ex. 3255) e na entrada por nota guardaria a chave da
// NF-e. A trava de duplicidade de stock_entrada_duplicidade.js compara
// 'reference' — logo ela nunca pega o caso OS x nota. É exatamente por isso que
// a entrada automática de estoque pela nota está DESLIGADA
// (settings.stock_auto_entry_enabled = false): se ligar antes deste elo,
// o estoque entra duas vezes.
//
// DIVISÃO DE RESPONSABILIDADE (levantada com a Harmonia em 24/12):
//   - esta rota NÃO escreve em estoque, NÃO escreve em conta a pagar e NÃO
//     emite nada. Só lê, compara e, quando o usuário confirma, grava o vínculo
//     (sessao.nfe) e um resumo da conferência em sessao.conferencia.
//   - a manifestação é feita pela rota do painel (fiscal_manifestacao_painel.js),
//     que tem a trava de prazo.
//
// JSVM: tudo inline, uma rota por arquivo (este arquivo tem as duas rotas e
// cada uma é auto-contida).

// ------------------------------------------------------------- 1. OPÇÕES
// Lista, para um fornecedor e um período, as OS já entradas que ainda não têm
// nota vinculada e as notas recebidas que ainda não foram casadas com OS.
routerAdd(
  'POST',
  '/backend/v1/fiscal/os-nota/opcoes',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }
    const cnpj = String(req.fornecedor_cnpj || '').replace(/\D/g, '')
    const nome = String(req.fornecedor || '')
      .trim()
      .toUpperCase()

    try {
      // -------- OS já entradas (sessões finalizadas) sem nota
      let sessoes = []
      try {
        sessoes = $app.findRecordsByFilter(
          'stock_entry_sessions',
          'origin = "os" && status = "finalizada"',
          '-created',
          200,
          0,
        )
      } catch (err) {
        return e.json(500, { ok: false, error: 'Falha ao ler as sessões: ' + String(err) })
      }

      const os = []
      for (let i = 0; i < sessoes.length; i++) {
        const s = sessoes[i]
        const ref = String(s.getString('reference') || '')
        const jaTemNota = String(s.getString('nfe') || '') !== ''
        const forn = String(s.getString('supplier') || '')
        if (nome && forn.toUpperCase().indexOf(nome) === -1) continue
        os.push({
          id: s.id,
          code: s.getString('code'),
          os_numero: ref,
          fornecedor: forn,
          itens: Number(s.get('items_count') || 0),
          quantidade: Number(s.get('total_quantity') || 0),
          finalizada_em: s.getString('finished_at'),
          tem_nota: jaTemNota,
          nfe_id: s.getString('nfe'),
        })
      }

      // -------- notas recebidas
      let notasRec = []
      try {
        notasRec = $app.findRecordsByFilter('nfe_processed', 'id != ""', '-issue_date', 300, 0)
      } catch (_) {
        notasRec = []
      }
      const notas = []
      for (let i = 0; i < notasRec.length; i++) {
        const n = notasRec[i]
        const cn = String(n.getString('supplier_cnpj') || '').replace(/\D/g, '')
        const nn = String(n.getString('supplier_name') || '').toUpperCase()
        if (cnpj && cn !== cnpj) continue
        if (!cnpj && nome && nn.indexOf(nome) === -1) continue

        // já está vinculada a alguma sessão?
        let vinculada = 0
        try {
          vinculada = $app.findRecordsByFilter('stock_entry_sessions', 'nfe = {:n}', '', 50, 0, {
            n: n.id,
          }).length
        } catch (_) {}

        notas.push({
          id: n.id,
          nfe_number: n.getString('nfe_number'),
          series: n.getString('series'),
          fornecedor: n.getString('supplier_name'),
          fornecedor_cnpj: n.getString('supplier_cnpj'),
          issue_date: n.getString('issue_date'),
          valor: Number(Number(n.get('total_amount') || 0).toFixed(2)),
          itens: Number(n.get('items_count') || 0),
          status: n.getString('status'),
          manifestacao_status: n.getString('manifestacao_status'),
          manifestacao_evento: n.getString('manifestacao_evento'),
          ja_vinculada_a: vinculada,
        })
      }

      return e.json(200, { ok: true, os: os, notas: notas })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)

// ----------------------------------------------------------- 2. CONFERIR
// Compara os itens das OS escolhidas com os itens da nota. Casa item por item
// pelo código do fornecedor (cProd da nota x products.supplier_code /
// original_code / reduced_code / sku). Devolve o que bate, o que falta e o que
// veio a mais — sem tocar em estoque.
routerAdd(
  'POST',
  '/backend/v1/fiscal/os-nota/conferir',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }

    const nfeId = String(req.nfe_id || '').trim()
    const sessaoIds = Array.isArray(req.session_ids) ? req.session_ids : []
    if (!nfeId) return e.json(400, { ok: false, error: 'nfe_id obrigatório' })
    if (sessaoIds.length === 0) {
      return e.json(400, { ok: false, error: 'Escolha pelo menos uma OS para conferir.' })
    }

    function num(v) {
      const n = Number(v)
      return isNaN(n) ? 0 : n
    }

    // lê raw_items em qualquer um dos formatos que o pipeline grava
    function lerItensNota(rec) {
      let raw = null
      try {
        raw = rec.get('raw_items')
      } catch (_) {}
      let arr = []
      try {
        if (Array.isArray(raw)) {
          if (raw.length > 0 && typeof raw[0] === 'number') {
            arr = JSON.parse(String.fromCharCode.apply(null, raw))
          } else arr = raw
        } else if (typeof raw === 'string' && raw.trim()) {
          arr = JSON.parse(raw)
        }
      } catch (_) {
        arr = []
      }
      return Array.isArray(arr) ? arr : []
    }

    try {
      let nfe = null
      try {
        nfe = $app.findRecordById('nfe_processed', nfeId)
      } catch (_) {
        return e.json(404, { ok: false, error: 'Nota não encontrada.' })
      }

      const itensNota = lerItensNota(nfe)
      if (itensNota.length === 0) {
        return e.json(422, {
          ok: false,
          error:
            'Esta nota não tem os itens guardados (só o resumo). Sem os itens não há como conferir ' +
            'nem usar o custo. Se ela chegou pela distribuição, registre a Ciência da Emissão para liberar o XML completo.',
        })
      }

      // agrega por produto: uma linha por produto, com quantidade e valor da nota
      const porProduto = {}
      const codigosNota = []
      for (let i = 0; i < itensNota.length; i++) {
        const it = itensNota[i]
        const cProd = String(it.cProd || '').trim()
        const q = num(it.qCom)
        const unit = num(it.unit_cost) || (q > 0 ? num(it.vProd) / q : 0)
        const chave = cProd || 'sem-codigo-' + i
        if (!porProduto[chave]) {
          porProduto[chave] = {
            cProd: cProd,
            descricao: String(it.xProd || ''),
            quantidade: 0,
            valor_total: 0,
            valor_unitario: unit,
            ncm: String(it.ncm || ''),
            cfop: String(it.cfop || ''),
            tax_code: String(it.tax_code || ''),
            product_id: '',
            sku: '',
            casou_como: '',
          }
          if (cProd) codigosNota.push(cProd)
        }
        porProduto[chave].quantidade += q
        porProduto[chave].valor_total += q * unit
      }

      // resolve o produto de cada item da nota
      const naoEncontrados = []
      const chaves = Object.keys(porProduto)
      for (let i = 0; i < chaves.length; i++) {
        const linha = porProduto[chaves[i]]
        const c = linha.cProd
        if (!c) {
          naoEncontrados.push(linha.descricao || '(sem código)')
          continue
        }
        let achou = null
        let como = ''
        // 1) DE-PARA DO FORNECEDOR (tabela nfe_product_mappings, por CNPJ + codigo)
        //    É o caminho que o proprio pipeline de entrada usa; os campos de codigo
        //    no produto cobrem minoria (medido em 24/12: 1 de 3 codigos casavam).
        try {
          const cnpjNota = String(nfe.getString('supplier_cnpj') || '').replace(/\D/g, '')
          if (cnpjNota && c) {
            const map = $app.findRecordsByFilter(
              'nfe_product_mappings',
              'supplier_cnpj = {:c} && supplier_code = {:cc}',
              '',
              2,
              0,
              { c: cnpjNota, cc: c },
            )
            if (map.length === 1) {
              const pidMap = map[0].getString('product')
              if (pidMap) {
                achou = $app.findRecordById('products', pidMap)
                como = 'de-para do fornecedor'
              }
            }
          }
        } catch (_) {}

        // 2) campos de codigo do produto
        const tentativas = [
          ['supplier_code = {:c}', 'codigo do fornecedor'],
          ['original_code = {:c}', 'codigo original'],
          ['reduced_code = {:c}', 'codigo reduzido'],
          ['sku = {:c}', 'sku'],
        ]
        for (let t = 0; t < tentativas.length; t++) {
          try {
            const r = $app.findRecordsByFilter('products', tentativas[t][0], '', 2, 0, { c: c })
            if (r.length === 1) {
              achou = r[0]
              como = tentativas[t][1]
              break
            }
          } catch (_) {}
        }
        if (achou) {
          linha.product_id = achou.id
          linha.sku = achou.getString('sku')
          linha.casou_como = como
        } else {
          naoEncontrados.push((linha.descricao || c) + ' (' + c + ')')
        }
      }

      // soma o que as OS trouxeram, por produto
      const porProdutoOs = {}
      const osLidas = []
      for (let s = 0; s < sessaoIds.length; s++) {
        const sid = String(sessaoIds[s] || '').trim()
        if (!sid) continue
        let sessao = null
        try {
          sessao = $app.findRecordById('stock_entry_sessions', sid)
        } catch (_) {
          continue
        }
        let itens = []
        try {
          itens = $app.findRecordsByFilter(
            'stock_entry_items',
            'session = {:s}',
            'created',
            500,
            0,
            { s: sid },
          )
        } catch (_) {
          itens = []
        }
        let qtdOs = 0
        for (let i = 0; i < itens.length; i++) {
          const it = itens[i]
          const pid = it.getString('product')
          const q = num(it.get('quantity'))
          qtdOs += q
          if (!pid) continue
          if (!porProdutoOs[pid]) {
            porProdutoOs[pid] = {
              quantidade: 0,
              sku: it.getString('sku'),
              nome: it.getString('product_name'),
              os: [],
            }
          }
          porProdutoOs[pid].quantidade += q
          porProdutoOs[pid].os.push(
            String(sessao.getString('reference') || sessao.getString('code')),
          )
        }
        osLidas.push({
          id: sessao.id,
          code: sessao.getString('code'),
          os_numero: sessao.getString('reference'),
          fornecedor: sessao.getString('supplier'),
          itens: itens.length,
          quantidade: qtdOs,
        })
      }

      // ---- compara linha a linha
      const linhas = []
      const produtosNaNota = {}
      let valorNotaCoberto = 0
      let divergencias = 0

      for (let i = 0; i < chaves.length; i++) {
        const linha = porProduto[chaves[i]]
        const pid = linha.product_id
        const osQtd = pid && porProdutoOs[pid] ? porProdutoOs[pid].quantidade : 0
        if (pid) produtosNaNota[pid] = true

        let situacao = 'ok'
        if (!pid) situacao = 'produto_nao_encontrado'
        else if (osQtd === 0) situacao = 'veio_na_nota_sem_os'
        else if (osQtd < linha.quantidade) situacao = 'nota_cobrou_a_mais'
        else if (osQtd > linha.quantidade) situacao = 'os_trouxe_a_mais'

        if (situacao !== 'ok') divergencias++
        if (pid) valorNotaCoberto += linha.valor_total

        linhas.push({
          cProd: linha.cProd,
          descricao: linha.descricao,
          sku: linha.sku,
          casou_como: linha.casou_como,
          produto_id: linha.product_id,
          qtd_nota: Number(linha.quantidade.toFixed(4)),
          qtd_os: Number(osQtd.toFixed(4)),
          diferenca: Number((osQtd - linha.quantidade).toFixed(4)),
          valor_unitario: Number(linha.valor_unitario.toFixed(4)),
          valor_total: Number(linha.valor_total.toFixed(2)),
          ncm: linha.ncm,
          cfop: linha.cfop,
          tax_code: linha.tax_code,
          situacao: situacao,
          os: pid && porProdutoOs[pid] ? porProdutoOs[pid].os : [],
        })
      }

      // o que a OS trouxe e a nota não cobrou
      const osSemNota = []
      const pidsOs = Object.keys(porProdutoOs)
      for (let i = 0; i < pidsOs.length; i++) {
        const pid = pidsOs[i]
        if (produtosNaNota[pid]) continue
        const o = porProdutoOs[pid]
        osSemNota.push({
          produto_id: pid,
          sku: o.sku,
          nome: o.nome,
          qtd_os: Number(o.quantidade.toFixed(4)),
          os: o.os,
        })
      }

      const valorNota = num(nfe.get('total_amount'))
      const resumo = {
        os: osLidas.length,
        itens_nota: chaves.length,
        itens_os: pidsOs.length,
        divergencias: divergencias,
        produtos_nao_encontrados: naoEncontrados.length,
        os_sem_cobranca_na_nota: osSemNota.length,
        valor_nota: Number(valorNota.toFixed(2)),
        valor_nota_com_produto_reconhecido: Number(valorNotaCoberto.toFixed(2)),
        valor_nota_sem_produto: Number((valorNota - valorNotaCoberto).toFixed(2)),
      }

      return e.json(200, {
        ok: true,
        nota: {
          id: nfe.id,
          numero: nfe.getString('nfe_number'),
          serie: nfe.getString('series'),
          fornecedor: nfe.getString('supplier_name'),
          emissao: nfe.getString('issue_date'),
          manifestacao_status: nfe.getString('manifestacao_status'),
        },
        resumo: resumo,
        linhas: linhas,
        os_sem_nota: osSemNota,
        produtos_nao_encontrados: naoEncontrados,
        aviso:
          'Esta conferência não altera estoque nenhum: a mercadoria já entrou pela OS. ' +
          'Serve para provar o que veio e liberar a manifestação da nota.',
      })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)

// ------------------------------------------------------------ 3. VINCULAR
// Grava o vínculo OS ↔ nota (sessao.nfe) DEPOIS que o usuário confirmou a
// conferência. É o que impede a mesma mercadoria de entrar duas vezes quando a
// entrada automática pela nota for ligada no futuro.
routerAdd(
  'POST',
  '/backend/v1/fiscal/os-nota/vincular',
  (e) => {
    let req = {}
    try {
      req = e.requestInfo().body || {}
    } catch (_) {
      req = {}
    }
    const nfeId = String(req.nfe_id || '').trim()
    const sessaoIds = Array.isArray(req.session_ids) ? req.session_ids : []
    const resumo = req.resumo || {}
    if (!nfeId) return e.json(400, { ok: false, error: 'nfe_id obrigatório' })
    if (sessaoIds.length === 0) {
      return e.json(400, { ok: false, error: 'Escolha pelo menos uma OS.' })
    }

    try {
      let nfe = null
      try {
        nfe = $app.findRecordById('nfe_processed', nfeId)
      } catch (_) {
        return e.json(404, { ok: false, error: 'Nota não encontrada.' })
      }

      const vinculadas = []
      const ignoradas = []
      for (let i = 0; i < sessaoIds.length; i++) {
        const sid = String(sessaoIds[i] || '').trim()
        if (!sid) continue
        let sessao = null
        try {
          sessao = $app.findRecordById('stock_entry_sessions', sid)
        } catch (_) {
          ignoradas.push({ id: sid, motivo: 'sessão não encontrada' })
          continue
        }
        const jaVinculada = String(sessao.getString('nfe') || '')
        if (jaVinculada && jaVinculada !== nfeId) {
          ignoradas.push({
            id: sid,
            code: sessao.getString('code'),
            motivo: 'já vinculada a outra nota',
          })
          continue
        }
        if (String(sessao.getString('origin') || '') !== 'os') {
          ignoradas.push({
            id: sid,
            code: sessao.getString('code'),
            motivo: 'não é entrada por OS',
          })
          continue
        }

        sessao.set('nfe', nfeId)
        try {
          sessao.set('conferencia', {
            nfe_id: nfeId,
            nfe_number: nfe.getString('nfe_number'),
            conferido_em: new Date().toISOString(),
            resumo: resumo,
            sem_baixa_de_estoque: true,
          })
        } catch (_) {}
        $app.save(sessao)
        vinculadas.push({ id: sessao.id, code: sessao.getString('code') })
      }

      console.log(
        '[OS-NOTA-VINCULO]',
        JSON.stringify({
          nfe: nfe.getString('nfe_number'),
          vinculadas: vinculadas.length,
          ignoradas: ignoradas.length,
        }),
      )

      return e.json(200, {
        ok: true,
        vinculadas: vinculadas,
        ignoradas: ignoradas,
        mensagem:
          vinculadas.length +
          ' OS vinculada(s) à nota ' +
          nfe.getString('nfe_number') +
          '. Estoque não foi alterado.',
      })
    } catch (err) {
      return e.json(500, { ok: false, error: err.message || String(err) })
    }
  },
  $apis.requireAuth(),
)
