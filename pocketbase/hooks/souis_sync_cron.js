// Job agendado de sincronização da View SOU.IS
// ATENÇÃO: TODOS os agendamentos cronAdd do PocketBase são interpretados estritamente em UTC.
//
// Horários solicitados pelo cliente no Horário de Brasília (UTC-3):
//   - 12:00 Brasília (segunda a sexta) -> 15:00 UTC
//   - 15:00 Brasília (segunda a sexta) -> 18:00 UTC
//   - 21:00 Brasília (segunda a sexta) -> 00:00 UTC do dia seguinte
//   (Obs: a rodada das 18:00 Brasília / 21:00 UTC foi removida a pedido do cliente)
//
// Análise de dias da semana e virada de dia/semana (UTC-3 -> UTC):
//   • Segunda 12:00, 15:00 BRT = Segunda (1) 15:00, 18:00 UTC
//   • Segunda 21:00 BRT        = Terça   (2) 00:00 UTC
//   • Terça   12:00, 15:00 BRT = Terça   (2) 15:00, 18:00 UTC
//   • Terça   21:00 BRT        = Quarta  (3) 00:00 UTC
//   • Quarta  12:00, 15:00 BRT = Quarta  (3) 15:00, 18:00 UTC
//   • Quarta  21:00 BRT        = Quinta  (4) 00:00 UTC
//   • Quinta  12:00, 15:00 BRT = Quinta  (4) 15:00, 18:00 UTC
//   • Quinta  21:00 BRT        = Sexta   (5) 00:00 UTC
//   • Sexta   12:00, 15:00 BRT = Sexta   (5) 15:00, 18:00 UTC
//   • Sexta   21:00 BRT        = Sábado  (6) 00:00 UTC
//   • Sábado / Domingo: nenhuma execução desejada.
//
// Portanto, para garantir 100% de exatidão sem dias extras no fim de semana e sem perder a segunda-feira:
// Mantemos o job 'souis-view-sync-scheduled' para as horas 15 e 18 UTC de seg a sex (1-5),
// cobrindo 12:00 e 15:00 de Brasília.
// E mantemos o agendamento complementar 'souis-view-sync-nightly-scheduled' caso configurado
// às 00:00 UTC de ter a sáb (2-6), correspondendo a 21:00 BRT de segunda a sexta.

cronAdd('souis-view-sync-scheduled', '0 15,18 * * 1-5', () => {
  // ===== TRAVA DEFINITIVA DO SOU.IS (25/12/2026) =====
  // Este cron ESCREVE em products. Pedido do dono: as correcoes feitas a mao no
  // CRM nao podem ser sobrescritas quando os dados do SOU.IS chegarem — de
  // 01/01/2027 em diante ele aposenta o SOU.IS e o CRM passa a ser a verdade.
  //
  // A trava exige as DUAS condicoes para rodar: souis_escrita_liberada = true
  // E souis_sync_paused = false. Uma so nao basta, de proposito. E se nao
  // conseguir ler as configuracoes, NAO roda (falha fechada).
  try {
    const sT = $app.findFirstRecordByFilter('settings', "id != ''")
    const liberado = sT && sT.get('souis_escrita_liberada') === true
    const pausado = sT && sT.get('souis_sync_paused') === true
    if (!liberado || pausado) {
      console.log(
        '[SOUIS-TRAVA] sync do SOU.IS nao roda: escrita travada de proposito ' +
          '(souis_escrita_liberada=' +
          String(liberado) +
          ', souis_sync_paused=' +
          String(pausado) +
          ')',
      )
      return
    }
  } catch (err) {
    console.log(
      '[SOUIS-TRAVA-ERR] nao consegui ler as settings; sync nao roda: ' + String(err).slice(0, 120),
    )
    return
  }

  // Funções inline de mapeamento SOU.IS
  function extractPrice(row) {
    if (!row) return 0
    const val =
      row.PRECO !== undefined
        ? row.PRECO
        : row['preço'] !== undefined
          ? row['preço']
          : row.preco !== undefined
            ? row.preco
            : row.price
    if (val !== null && val !== undefined && val !== '') {
      const num = Number(val)
      if (!isNaN(num) && num > 0) {
        return num
      }
    }
    return 0
  }

  function mapRowsToProducts(rows) {
    const testWordRegexes = [
      /\bduplicidade\b/i,
      /\bn[ãa]o\s+usar\b/i,
      /\btabela\s+simula[çc][ãa]o\s+de\s+pre[çc]o\b/i,
      /\bsimula[çc][ãa]o\s+de\s+pre[çc]o\b/i,
      /\bteste\b/i,
    ]

    const productsMap = {}
    let ignoredRowsCount = 0

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      if (!r) {
        ignoredRowsCount++
        continue
      }

      const codProd = String(r.COD_PROD || r.cod_prod || r.sku || '').trim()
      const nomeProd = String(r.NOME_PROD || r.nome_prod || r.name || '').trim()
      const listaPreco = String(r.lista_preco || r.LISTA_PRECO || r.tabela || '').trim()
      const preco = extractPrice(r)

      const loc1Raw =
        r.LOCAL_1 !== undefined ? r.LOCAL_1 : r.local_1 !== undefined ? r.local_1 : r.location_1
      const loc2Raw =
        r.LOCAL_2 !== undefined ? r.LOCAL_2 : r.local_2 !== undefined ? r.local_2 : r.location_2
      const loc3Raw =
        r.LOCAL_3 !== undefined ? r.LOCAL_3 : r.local_3 !== undefined ? r.local_3 : r.location_3

      const loc1 = loc1Raw !== null && loc1Raw !== undefined ? String(loc1Raw).trim() : ''
      const loc2 = loc2Raw !== null && loc2Raw !== undefined ? String(loc2Raw).trim() : ''
      const loc3 = loc3Raw !== null && loc3Raw !== undefined ? String(loc3Raw).trim() : ''

      // Coluna de família na view SOU.IS: NMFAMILIA / nmfamilia / familia / etc.
      const familyRaw =
        r.NMFAMILIA !== undefined
          ? r.NMFAMILIA
          : r.nmfamilia !== undefined
            ? r.nmfamilia
            : r.FAMILIA !== undefined
              ? r.FAMILIA
              : r.familia !== undefined
                ? r.familia
                : r.NOME_FAMILIA !== undefined
                  ? r.NOME_FAMILIA
                  : r.nome_familia !== undefined
                    ? r.nome_familia
                    : r.sou_family
      const familyVal =
        familyRaw !== null && familyRaw !== undefined ? String(familyRaw).trim() : ''

      const brandRaw =
        r.MARCA !== undefined
          ? r.MARCA
          : r.marca !== undefined
            ? r.marca
            : r.brand !== undefined
              ? r.brand
              : r.BRAND
      const brandVal = brandRaw !== null && brandRaw !== undefined ? String(brandRaw).trim() : ''

      const barcodeRaw =
        r.CODIGOBARRAS !== undefined
          ? r.CODIGOBARRAS
          : r.codigobarras !== undefined
            ? r.codigobarras
            : r.codigo_barras !== undefined
              ? r.codigo_barras
              : r.CODIGO_BARRAS !== undefined
                ? r.CODIGO_BARRAS
                : r.barcode !== undefined
                  ? r.barcode
                  : r.BARCODE
      const barcodeVal =
        barcodeRaw !== null && barcodeRaw !== undefined ? String(barcodeRaw).trim() : ''

      const reducedCodeRaw =
        r.CODREDUZIDO !== undefined
          ? r.CODREDUZIDO
          : r.codreduzido !== undefined
            ? r.codreduzido
            : r.cod_reduzido !== undefined
              ? r.cod_reduzido
              : r.COD_REDUZIDO !== undefined
                ? r.COD_REDUZIDO
                : r.reduced_code !== undefined
                  ? r.reduced_code
                  : r.REDUCED_CODE
      const reducedCodeVal =
        reducedCodeRaw !== null && reducedCodeRaw !== undefined ? String(reducedCodeRaw).trim() : ''

      const saldoRaw =
        r.saldo_prod !== undefined
          ? r.saldo_prod
          : r.SALDO_PROD !== undefined
            ? r.SALDO_PROD
            : r.stock

      if (!codProd || !nomeProd) {
        ignoredRowsCount++
        continue
      }

      let isTest = false
      for (let k = 0; k < testWordRegexes.length; k++) {
        if (testWordRegexes[k].test(nomeProd) || testWordRegexes[k].test(listaPreco)) {
          isTest = true
          break
        }
      }

      if (isTest) {
        ignoredRowsCount++
        continue
      }

      let saldo = 0
      if (saldoRaw !== null && saldoRaw !== undefined && saldoRaw !== '') {
        const numSaldo = Number(saldoRaw)
        if (!isNaN(numSaldo) && numSaldo > 0) {
          saldo = numSaldo
        }
      }

      if (!productsMap[codProd]) {
        productsMap[codProd] = {
          cod_prod: codProd,
          nome_prod: nomeProd,
          saldo_prod: saldo,
          preco_110: null,
          preco_130: null,
          preco_outra: null,
          location_1: loc1,
          location_2: loc2,
          location_3: loc3,
          brand: brandVal,
          barcode: barcodeVal,
          reduced_code: reducedCodeVal,
          sou_family: familyVal,
        }
      }

      // Consolidação da família: primeira não vazia
      if (!productsMap[codProd].sou_family && familyVal) {
        productsMap[codProd].sou_family = familyVal
      }

      if (saldo > productsMap[codProd].saldo_prod) {
        productsMap[codProd].saldo_prod = saldo
      }

      // Consolidação da localização: manter a primeira não vazia
      if (!productsMap[codProd].location_1 && loc1) {
        productsMap[codProd].location_1 = loc1
      }
      if (!productsMap[codProd].location_2 && loc2) {
        productsMap[codProd].location_2 = loc2
      }
      if (!productsMap[codProd].location_3 && loc3) {
        productsMap[codProd].location_3 = loc3
      }

      // Consolidação de marca, código de barras e código reduzido: primeira não vazia
      if (!productsMap[codProd].brand && brandVal) {
        productsMap[codProd].brand = brandVal
      }
      if (!productsMap[codProd].barcode && barcodeVal) {
        productsMap[codProd].barcode = barcodeVal
      }
      if (!productsMap[codProd].reduced_code && reducedCodeVal) {
        productsMap[codProd].reduced_code = reducedCodeVal
      }

      if (listaPreco.indexOf('110') !== -1) {
        productsMap[codProd].preco_110 = preco
      } else if (listaPreco.indexOf('130') !== -1) {
        productsMap[codProd].preco_130 = preco
      } else {
        productsMap[codProd].preco_outra = preco
      }
    }

    const productCodes = Object.keys(productsMap)
    const mappedProducts = {}
    const noPriceSkus = []

    for (let j = 0; j < productCodes.length; j++) {
      const sku = productCodes[j]
      const p = productsMap[sku]

      let price110 = p.preco_110 !== null && p.preco_110 !== undefined ? p.preco_110 : 0
      let price130 = p.preco_130 !== null && p.preco_130 !== undefined ? p.preco_130 : 0
      let precoOutra = p.preco_outra !== null && p.preco_outra !== undefined ? p.preco_outra : 0
      let basePrice = 0

      if (price130 > 0 && price110 > 0) {
        basePrice = price130
      } else if (price130 > 0 && price110 <= 0) {
        basePrice = price130
        price110 = price130
      } else if (price110 > 0 && price130 <= 0) {
        basePrice = price110
        price130 = price110
      } else if (precoOutra > 0) {
        basePrice = precoOutra
        if (price130 <= 0) price130 = precoOutra
        if (price110 <= 0) price110 = precoOutra
      }

      if (basePrice <= 0) {
        noPriceSkus.push(sku)
        price110 = 0
        price130 = 0
        basePrice = 0
      }

      mappedProducts[sku] = {
        sku: sku,
        name: p.nome_prod,
        stockQty: p.saldo_prod,
        price: basePrice,
        price_110: price110,
        price_130: price130,
        cost: basePrice,
        location_1: p.location_1 || '',
        location_2: p.location_2 || '',
        location_3: p.location_3 || '',
        brand: p.brand || '',
        barcode: p.barcode || '',
        reduced_code: p.reduced_code || '',
        sou_family: p.sou_family || '',
      }
    }

    return {
      rawRowsCount: rows.length,
      ignoredRowsCount: ignoredRowsCount,
      distinctProductsCount: Object.keys(productsMap).length,
      mappedProducts: mappedProducts,
      noPriceSkus: noPriceSkus,
    }
  }

  let bridgeToken = $os.getenv('SOIS_BRIDGE_TOKEN') || ''
  let bridgeUrl = $os.getenv('SOIS_BRIDGE_URL') || ''

  try {
    const setting = $app.findFirstRecordByFilter('settings', "id != ''")
    if (setting) {
      if (!bridgeUrl) {
        const rawUrl = setting.getString('stock_api_url')
        if (
          rawUrl &&
          !rawUrl.trim().startsWith('{') &&
          (rawUrl.indexOf('sou.is') !== -1 || rawUrl.indexOf('bridge') !== -1)
        ) {
          bridgeUrl = rawUrl
        }
      }
      if (!bridgeToken) {
        const rawToken = setting.getString('stock_api_token')
        if (rawToken) {
          bridgeToken = rawToken
        }
      }
    }
  } catch (_) {}

  if (!bridgeToken) {
    console.log('[SOUIS-SYNC-SKIPPED] token ausente')
    return
  }

  if (!bridgeUrl) {
    console.log('[SOUIS-SYNC-SKIPPED] bridge_url ausente')
    return
  }

  let cleanUrl = bridgeUrl
  if (cleanUrl.endsWith('/')) {
    cleanUrl = cleanUrl.slice(0, -1)
  }
  let targetUrl = cleanUrl
  if (!targetUrl.includes('/produtos')) {
    targetUrl = targetUrl + '/produtos/all'
  }

  const headers = {
    'Content-Type': 'application/json',
    'X-Bridge-Token': bridgeToken,
  }

  const MAX_ATTEMPTS = 2
  let rows = []
  let lastBridgeError = null

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const bridgeRes = $http.send({
        url: targetUrl,
        method: 'GET',
        headers: headers,
        timeout: 65,
      })

      if (bridgeRes.statusCode === 200 && bridgeRes.json) {
        rows = Array.isArray(bridgeRes.json)
          ? bridgeRes.json
          : bridgeRes.json.rows || bridgeRes.json.data || []
        lastBridgeError = null
        break
      } else if (attempt < MAX_ATTEMPTS) {
        console.log(
          '[SOU.IS Cron Sync] Tentativa ' +
            attempt +
            ' retornou status ' +
            bridgeRes.statusCode +
            '. Realizando retry após cold start...',
        )
        continue
      } else {
        console.log(
          '[SOU.IS Cron Sync] Falha: bridge retornou status ' +
            bridgeRes.statusCode +
            ' após ' +
            attempt +
            ' tentativas.',
        )
        return
      }
    } catch (errBridge) {
      lastBridgeError = String(errBridge)
      console.log(
        '[SOU.IS Cron Sync] Tentativa ' +
          attempt +
          ' falhou com timeout/erro de rede: ' +
          lastBridgeError +
          (attempt < MAX_ATTEMPTS ? '. Realizando retry de cold start...' : ''),
      )
      if (attempt >= MAX_ATTEMPTS) {
        console.log('[SOU.IS Cron Sync] Abortando sync após falha de rede/timeout.')
        return
      }
    }
  }

  // Diagnóstico do sync: logar exatamente uma linha com a lista de nomes de colunas recebidas da view VW_PRODUTO_PRECO_ESTOQUE
  try {
    let receivedColumns = []
    if (rows && rows.length > 0 && typeof rows[0] === 'object' && rows[0] !== null) {
      receivedColumns = Object.keys(rows[0])
    }
    console.log('[SOUIS-SYNC-COLUMNS] ' + JSON.stringify(receivedColumns))
  } catch (colErr) {
    console.log('[SOUIS-SYNC-COLUMNS] erro ao extrair colunas: ' + String(colErr))
  }

  const mappedResult = mapRowsToProducts(rows)
  const mappedProducts = mappedResult.mappedProducts
  const productCodes = Object.keys(mappedProducts)

  // ADIÇÃO B (PROTEÇÃO SYNC): Whitelist estrita de campos gravados no sync.
  // souis_sync e qualquer sync NUNCA devem alterar products.reserved_quantity nem order_items.*.
  const ALLOWED_SYNC_FIELDS = [
    'name',
    'price',
    'cost',
    'stock_quantity',
    'price_110',
    'price_130',
    'supplier',
    'is_purchased',
    'product_type',
    'min_stock',
    'external_id',
    'description',
    'location_1',
    'location_2',
    'location_3',
    'brand',
    'barcode',
    'reduced_code',
    'sou_family',
    'is_active',
  ]

  // Leitura das configurações de guarda de integridade
  let syncIntegrityFloor = 0.8
  try {
    const liveSetting = $app.findFirstRecordByFilter('settings', "id != ''")
    if (liveSetting) {
      const fl = Number(liveSetting.get('sync_integrity_floor'))
      if (!isNaN(fl) && fl > 0 && fl <= 1.0) {
        syncIntegrityFloor = fl
      }
    }
  } catch (_) {}

  // Buscar todos os produtos com external_id existentes para desativação e guarda de integridade
  let currentActiveExternalProducts = []
  try {
    currentActiveExternalProducts = $app.findRecordsByFilter(
      'products',
      "external_id != '' && is_active = true",
      'created',
      10000,
      0,
    )
  } catch (actErr) {
    console.log('[SOU.IS Cron Sync] Erro ao buscar produtos ativos atuais:', String(actErr))
  }

  const totalActiveBefore = currentActiveExternalProducts.length
  const totalReceivedDistinct = productCodes.length

  // Helper para gerar timestamp no Horário de Brasília (UTC-3 formato -03:00)
  function getBrasiliaTimestamp() {
    try {
      const bDate = new Date(Date.now() - 3 * 3600 * 1000)
      return bDate.toISOString().replace('Z', '-03:00')
    } catch (_) {
      return new Date().toISOString()
    }
  }

  // GUARDA DE INTEGRIDADE:
  // Só inativar produtos ausentes se a sync for ÍNTEGRA:
  // a view deve retornar volume >= settings.sync_integrity_floor (ex: 80%) do total de produtos ativos atuais com external_id.
  // Se a sync falhar, retornar 0/vazio ou ficar abaixo do piso, NÃO inativar NADA e logar alerta [SYNC-INTEGRIDADE].
  let isSyncIntegrityValid = false
  if (totalActiveBefore === 0) {
    // Primeiro sync ou sem produtos ativos anteriores: consideramos íntegra se trouxe produtos
    isSyncIntegrityValid = totalReceivedDistinct > 0
  } else {
    const ratio = totalReceivedDistinct / totalActiveBefore
    if (ratio >= syncIntegrityFloor) {
      isSyncIntegrityValid = true
    } else {
      isSyncIntegrityValid = false
      console.log(
        '[SYNC-INTEGRIDADE] ALERTA: Retorno abaixo do piso de integridade!',
        JSON.stringify({
          horarioBrasilia: getBrasiliaTimestamp(),
          totalObtido: totalReceivedDistinct,
          totalAtivoAtual: totalActiveBefore,
          ratio: ratio,
          pisoRequerido: syncIntegrityFloor,
          acao: 'NENHUM produto sera inativado nesta rodada.',
        }),
      )
    }
  }

  const productsCol = $app.findCollectionByNameOrId('products')
  let createdCount = 0
  let updatedCount = 0
  let reactivatedCount = 0
  // Produtos com a trava manual (sync_locked) que o SOU.IS pulou nesta rodada.
  let skippedLockedCount = 0

  // Mapa de SKUs que vieram na sync para checagem rápida O(1)
  const receivedSkusMap = {}

  for (let j = 0; j < productCodes.length; j++) {
    const p = mappedProducts[productCodes[j]]
    const sku = p.sku
    const name = p.name
    const stockQty = p.stockQty
    const basePrice = p.price
    const price110 = p.price_110
    const price130 = p.price_130

    // S4-g / S4-g+: Guards de preservação de preço e custo quando a view manda 0/vazio
    // Preço vindo da SOU.IS (> 0) tem SEMPRE prioridade.
    // Mas ausência não é preço: quando basePrice <= 0, NUNCA sobrescrever o preço lançado pelo CRM/NF-e.
    // Idem para custo (S4-g+) se o valor for <= 0.
    const fieldsToSet = {
      name: name,
      stock_quantity: stockQty,
      supplier: 'SOU.IS',
      is_purchased: true,
      product_type: 'comprado',
      location_1: p.location_1 || '',
      location_2: p.location_2 || '',
      location_3: p.location_3 || '',
      brand: p.brand || '',
      barcode: p.barcode || '',
      reduced_code: p.reduced_code || '',
      sou_family: p.sou_family || '',
      is_active: true, // Se veio na sync, fica ativo (ou é reativado)
    }

    if (basePrice > 0) {
      fieldsToSet.price = basePrice
      fieldsToSet.cost = basePrice
      fieldsToSet.price_110 = price110
      fieldsToSet.price_130 = price130
    }

    receivedSkusMap[sku] = true

    try {
      const existing = $app.findFirstRecordByData('products', 'sku', sku)
      // [BLINDAGEM-SOUIS] Produto criado a partir do XML (rota create-product-from-item
      // grava supplier_code_source='xml' e sync_locked=true, SEM external_id) nunca é
      // tocado pela sync: nem cadastro (reduced_code/barcode/nome/marca/família já
      // protegidos pela trava), nem preço/custo/estoque. Se um COD_PROD do SOU.IS
      // colidir com o SKU sequencial do CRM, o produto do CRM tem prioridade e o
      // SOU.IS correspondente NÃO é criado nesta rodada (log abaixo).
      if (existing.getString('supplier_code_source') === 'xml') {
        console.log(
          '[BLINDAGEM-SOUIS] SKU ' +
            sku +
            ' pertence a produto criado do XML — sync do SOU.IS ignora este SKU.',
        )
        continue
      }
      // [BLINDAGEM-SOUIS] Produto criado a partir do XML (rota create-product-from-item
      // grava supplier_code_source='xml' e sync_locked=true, SEM external_id) nunca é
      // tocado pela sync — nem cadastro, nem preco/custo/estoque. Se um COD_PROD do
      // SOU.IS colidir com o SKU sequencial do CRM, o produto do CRM tem prioridade
      // e o SOU.IS correspondente NAO e' criado nesta rodada (log abaixo).
      if (existing.getString('supplier_code_source') === 'xml') {
        console.log(
          '[BLINDAGEM-SOUIS] SKU ' +
            sku +
            ' pertence a produto criado do XML — sync do SOU.IS ignora este SKU.',
        )
        continue
      }
      const wasInactive = existing.get('is_active') === false

      // TRAVA DO CADASTRO (24/12/2026): a trava e' o PADRAO para produto do
      // SOU.IS. Ela protege o que o Raphael corrige a mao no CRM: nome, marca,
      // codigo de barras, codigo reduzido, familia e local. Preco, custo e
      // estoque continuam vindo do SOU.IS — sao dado da fonte, nao cadastro, e
      // se ficassem parados o estoque e o preco de venda mentiriam.
      // NCM, CEST, CFOP, CSOSN e origem o sync nunca tocou e continua nao tocando.
      if (existing.get('sync_locked') === true) {
        skippedLockedCount++
        const soNumeros = {
          stock_quantity: stockQty,
          supplier: 'SOU.IS',
          is_purchased: true,
          product_type: 'comprado',
        }
        if (basePrice > 0) {
          soNumeros.price = basePrice
          soNumeros.cost = basePrice
          soNumeros.price_110 = price110
          soNumeros.price_130 = price130
        }
        const chaves = Object.keys(soNumeros)
        for (let f = 0; f < chaves.length; f++) {
          existing.set(chaves[f], soNumeros[chaves[f]])
        }
        try {
          $app.save(existing)
          updatedCount++
        } catch (errLock) {
          console.log('[TRAVA-ERR] SKU ' + sku + ': ' + String(errLock).slice(0, 120))
        }
        continue
      }
      for (let f = 0; f < ALLOWED_SYNC_FIELDS.length; f++) {
        const fieldName = ALLOWED_SYNC_FIELDS[f]
        if (fieldsToSet[fieldName] !== undefined) {
          existing.set(fieldName, fieldsToSet[fieldName])
        }
      }
      // Se a view mandou 0/vazio, logar preservação se o produto já tinha preço/custo
      if (basePrice <= 0) {
        const curPrice = Number(existing.get('price')) || 0
        const curCost = Number(existing.get('cost')) || 0
        if (curPrice > 0 || curCost > 0) {
          console.log(
            '[S4-G-PRESERVED] Preço/Custo preservado para SKU ' +
              sku +
              ' (view enviou 0/vazio): preco=' +
              curPrice +
              ' custo=' +
              curCost,
          )
        }
      }
      $app.save(existing)
      if (wasInactive) {
        reactivatedCount++
      }
      updatedCount++
    } catch (_) {
      const rec = new Record(productsCol)
      rec.set('sku', sku)
      rec.set('min_stock', 1)
      rec.set('external_id', 'SOU_' + sku)
      rec.set('description', 'Produto SOU.IS sincronizado via View VW_PRODUTO_PRECO_ESTOQUE')
      for (let f = 0; f < ALLOWED_SYNC_FIELDS.length; f++) {
        const fieldName = ALLOWED_SYNC_FIELDS[f]
        if (fieldsToSet[fieldName] !== undefined) {
          rec.set(fieldName, fieldsToSet[fieldName])
        }
      }
      if (basePrice > 0) {
        rec.set('price', basePrice)
        rec.set('cost', basePrice)
        rec.set('price_110', price110)
        rec.set('price_130', price130)
      } else {
        rec.set('price', 0)
        rec.set('cost', 0)
        rec.set('price_110', 0)
        rec.set('price_130', 0)
      }
      // Campos obrigatórios ou auxiliares com valores padrão
      rec.set('reserved_quantity', 0)
      rec.set('is_produced', false)
      rec.set('is_component', false)
      rec.set('is_active', true)
      $app.save(rec)
      createdCount++
    }
  }

  // DESATIVAÇÃO AUTOMÁTICA COM GUARDA DE INTEGRIDADE:
  // Produtos com external_id que NÃO vierem na sync são marcados is_active = false
  // Apenas se a sync foi íntegra! NUNCA apagar produto SOU.IS (regra permanente — hard delete proibido).
  let deactivatedCount = 0
  if (isSyncIntegrityValid) {
    try {
      // Buscar todos os produtos com external_id que estão ativos
      const allActiveExternal = $app.findRecordsByFilter(
        'products',
        "external_id != '' && is_active = true",
        'created',
        10000,
        0,
      )
      for (let aIdx = 0; aIdx < allActiveExternal.length; aIdx++) {
        const activeProd = allActiveExternal[aIdx]
        const prodSku = activeProd.getString('sku')
        // Produto com trava manual nunca e' inativado pela sync.
        if (activeProd.get('sync_locked') === true) continue
        // Se o SKU nao veio nesta sync integra, inativa
        if (!receivedSkusMap[prodSku]) {
          activeProd.set('is_active', false)
          $app.save(activeProd)
          deactivatedCount++
        }
      }
    } catch (deactErr) {
      console.log('[SOU.IS Cron Sync] Erro durante desativação de ausentes:', String(deactErr))
    }
  }

  console.log(
    '[SOUIS-SCHEDULED-SYNC-COMPLETE]',
    JSON.stringify({
      horarioBrasilia: getBrasiliaTimestamp(),
      rawRows: mappedResult.rawRowsCount,
      ignoredRows: mappedResult.ignoredRowsCount,
      distinctProducts: mappedResult.distinctProductsCount,
      created: createdCount,
      updated: updatedCount,
      reactivated: reactivatedCount,
      deactivated: deactivatedCount,
      integrityValid: isSyncIntegrityValid,
      totalActiveBefore: totalActiveBefore,
      noPriceSkus: mappedResult.noPriceSkus,
    }),
  )
})
