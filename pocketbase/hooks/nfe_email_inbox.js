// pocketbase/hooks/nfe_email_inbox.js
// Pipeline de Entrada de NF-e por Email (Gmail da empresa, modo OWNER)
// Cron periódico a cada 15 minutos e Rota POST manual (/backend/v1/nfe/email-inbox/sync)
// Regra permanente: Todos os registros e logs com horário de Brasília (UTC-3).
// Regra de Lançamento:
// - Flag nfe_email_auto_launch em settings controla o canal email (default = true).
// - Quando ligada e passar em TODAS as validações: lança direto em Contas a Pagar (origem: 'email', 1 lançamento por parcela com vencimento de cada uma ou 1 na emissão se sem duplicatas) e alimenta pauta de preços/reconciliação de produtos.
// - Quando desligada OU falhar em qualquer validação: encaminha para a Fila de Revisão com o motivo da exceção.
// Todos os helpers e lógica são estritamente INLINE dentro de cada callback para compatibilidade com o VM pool do PocketBase.

// 1. Cron Add: Executa a cada 15 minutos (temporariamente * * * * * para executar no próximo minuto)
cronAdd('nfe-email-inbox-poller', '* * * * *', () => {
  function getBrasiliaIsoDate() {
    try {
      const bDate = new Date(Date.now() - 3 * 3600 * 1000)
      return bDate.toISOString().replace('Z', '-03:00')
    } catch (_) {
      return new Date().toISOString()
    }
  }

  function cleanDigits(val) {
    if (!val) return ''
    return String(val).replace(/\D/g, '')
  }

  function extractXmlTag(xml, tag) {
    if (!xml) return ''
    const regex = new RegExp(
      '<(?:[a-zA-Z0-9]+:)?' + tag + '[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?' + tag + '>',
      'i',
    )
    const match = xml.match(regex)
    return match ? match[1].trim() : ''
  }

  function extractAllXmlTags(xml, tag) {
    if (!xml) return []
    const regex = new RegExp(
      '<(?:[a-zA-Z0-9]+:)?' + tag + '[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?' + tag + '>',
      'gi',
    )
    const results = []
    let match
    while ((match = regex.exec(xml)) !== null) {
      results.push(match[1])
    }
    return results
  }

  function parseNfeXml(xmlString) {
    if (!xmlString || typeof xmlString !== 'string') {
      return { valid: false, error: 'Conteúdo vazio ou inválido' }
    }

    if (
      !xmlString.includes('<nfeProc') &&
      !xmlString.includes('<NFe') &&
      !xmlString.includes('<infNFe')
    ) {
      if (
        xmlString.includes('<procEventoNFe') ||
        xmlString.includes('<retEnvEvento') ||
        xmlString.includes('<infEvento')
      ) {
        return {
          valid: false,
          isEvent: true,
          error: 'XML de evento (cancelamento, carta de correção) não é NF-e',
        }
      }
      return {
        valid: false,
        error: 'Schema inválido: não é um XML de NF-e válido (PDF/DANFE ou formato desconhecido)',
      }
    }

    const infNFeBlock = extractXmlTag(xmlString, 'infNFe')
    if (!infNFeBlock) {
      return { valid: false, error: 'Tag <infNFe> não encontrada' }
    }

    let accessKey = ''
    const idMatch =
      infNFeBlock.match(/Id\s*=\s*["']NFe([0-9]{44})["']/i) ||
      xmlString.match(/<infNFe[^>]+Id\s*=\s*["']NFe([0-9]{44})["']/i)
    if (idMatch && idMatch[1]) {
      accessKey = idMatch[1]
    } else {
      const chNFe = extractXmlTag(xmlString, 'chNFe')
      if (chNFe && cleanDigits(chNFe).length === 44) {
        accessKey = cleanDigits(chNFe)
      }
    }

    const ideBlock = extractXmlTag(infNFeBlock, 'ide')
    const nfeNumber = extractXmlTag(ideBlock, 'nNF')
    const series = extractXmlTag(ideBlock, 'serie')
    const dhEmi = extractXmlTag(ideBlock, 'dhEmi') || extractXmlTag(ideBlock, 'dEmi')

    const emitBlock = extractXmlTag(infNFeBlock, 'emit')
    const emitCnpj = cleanDigits(extractXmlTag(emitBlock, 'CNPJ'))
    const emitName = extractXmlTag(emitBlock, 'xNome')
    const emitFant = extractXmlTag(emitBlock, 'xFant')
    const enderEmitBlock = extractXmlTag(emitBlock, 'enderEmit')
    const emitPhone = cleanDigits(extractXmlTag(enderEmitBlock, 'fone'))

    const destBlock = extractXmlTag(infNFeBlock, 'dest')
    const destCnpj = cleanDigits(extractXmlTag(destBlock, 'CNPJ'))
    const destName = extractXmlTag(destBlock, 'xNome')

    const protBlock = extractXmlTag(xmlString, 'protNFe')
    const cStat = extractXmlTag(protBlock || xmlString, 'cStat')
    const nProt = extractXmlTag(protBlock || xmlString, 'nProt')
    const xMotivo = extractXmlTag(protBlock || xmlString, 'xMotivo')

    const totalBlock = extractXmlTag(infNFeBlock, 'total')
    const icmsTotBlock = extractXmlTag(totalBlock, 'ICMSTot')
    const vNF = Number(extractXmlTag(icmsTotBlock, 'vNF') || 0)
    const vProd = Number(extractXmlTag(icmsTotBlock, 'vProd') || 0)

    const cobrBlock = extractXmlTag(infNFeBlock, 'cobr')
    const dupBlocks = extractAllXmlTags(cobrBlock, 'dup')
    const installments = []

    for (let i = 0; i < dupBlocks.length; i++) {
      const dup = dupBlocks[i]
      const nDup = extractXmlTag(dup, 'nDup') || String(i + 1)
      const dVenc = extractXmlTag(dup, 'dVenc')
      const vDup = Number(extractXmlTag(dup, 'vDup') || 0)
      installments.push({
        number: nDup,
        installment_number: i + 1,
        total_installments: dupBlocks.length,
        due_date: dVenc,
        amount: vDup,
      })
    }

    if (installments.length === 0 && vNF > 0) {
      installments.push({
        number: '1',
        installment_number: 1,
        total_installments: 1,
        due_date: dhEmi ? dhEmi.slice(0, 10) : getBrasiliaIsoDate().slice(0, 10),
        amount: vNF,
      })
    }

    const detBlocks = extractAllXmlTags(infNFeBlock, 'det')
    const rawItems = []

    for (let d = 0; d < detBlocks.length; d++) {
      const det = detBlocks[d]
      const prodBlock = extractXmlTag(det, 'prod')
      const cProd = extractXmlTag(prodBlock, 'cProd')
      const xProd = extractXmlTag(prodBlock, 'xProd')
      const ncm = extractXmlTag(prodBlock, 'NCM')
      const cfop = extractXmlTag(prodBlock, 'CFOP')
      const qCom = Number(
        extractXmlTag(prodBlock, 'qCom') || extractXmlTag(prodBlock, 'qTrib') || 0,
      )
      const vUnCom = Number(
        extractXmlTag(prodBlock, 'vUnCom') || extractXmlTag(prodBlock, 'vUnTrib') || 0,
      )
      const vProdItem = Number(extractXmlTag(prodBlock, 'vProd') || 0)
      const vFrete = Number(extractXmlTag(prodBlock, 'vFrete') || 0)
      const vDesc = Number(extractXmlTag(prodBlock, 'vDesc') || 0)
      const vOutro = Number(extractXmlTag(prodBlock, 'vOutro') || 0)
      const vIPI = Number(extractXmlTag(det, 'vIPI') || 0)

      const totalItemReal = vProdItem + vFrete + vOutro + vIPI - vDesc
      const unitCostReal = qCom > 0 ? totalItemReal / qCom : vUnCom

      rawItems.push({
        item_number: d + 1,
        cProd: cProd,
        xProd: xProd,
        ncm: ncm,
        cfop: cfop,
        qCom: qCom,
        vUnCom: vUnCom,
        vProd: vProdItem,
        total_item: totalItemReal,
        unit_cost: unitCostReal,
      })
    }

    return {
      valid: true,
      accessKey: accessKey,
      nfeNumber: nfeNumber,
      series: series,
      dhEmi: dhEmi,
      emitCnpj: emitCnpj,
      emitName: emitName || emitFant,
      emitPhone: emitPhone,
      destCnpj: destCnpj,
      destName: destName,
      cStat: cStat,
      nProt: nProt,
      xMotivo: xMotivo,
      totalAmount: vNF,
      itemsTotal: vProd,
      installments: installments,
      items: rawItems,
    }
  }

  function aggregateRepetitiveItems(items) {
    const map = {}
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const key = (item.cProd || '').trim().toUpperCase() + '||' + (item.cfop || '').trim()
      if (!map[key]) {
        map[key] = {
          cProd: item.cProd,
          xProd: item.xProd,
          ncm: item.ncm,
          cfop: item.cfop,
          qCom: item.qCom,
          total_item: item.total_item,
          unit_cost: item.unit_cost,
          vProd: item.vProd,
          occurrences: 1,
        }
      } else {
        map[key].qCom += item.qCom
        map[key].total_item += item.total_item
        map[key].vProd += item.vProd
        map[key].occurrences += 1
        if (map[key].qCom > 0) {
          map[key].unit_cost = map[key].total_item / map[key].qCom
        }
      }
    }

    const aggregated = []
    const keys = Object.keys(map)
    for (let k = 0; k < keys.length; k++) {
      aggregated.push(map[keys[k]])
    }
    return aggregated
  }

  function ingestNfeXml(xmlContent, meta) {
    const metaObj = meta || {}
    const senderEmail = (metaObj.sender_email || '').trim().toLowerCase()
    const senderName = (metaObj.sender_name || '').trim()
    const subject = (metaObj.subject || '').trim()
    const emailDate = (metaObj.email_date || '').trim()
    const gmailMsgId = (metaObj.gmail_message_id || '').trim()
    const senderKnown = Boolean(metaObj.sender_known)
    const brasiliaNow = getBrasiliaIsoDate()

    const parsed = parseNfeXml(xmlContent)
    if (!parsed.valid) {
      console.log(
        '[NFE-EMAIL-INVALID-XML]',
        JSON.stringify({
          horarioBrasilia: brasiliaNow,
          messageId: gmailMsgId,
          sender: senderEmail,
          error: parsed.error,
          isEvent: Boolean(parsed.isEvent),
        }),
      )
      return {
        success: false,
        status: parsed.isEvent ? 'evento_ignorado' : 'erro_schema',
        error: parsed.error,
      }
    }

    const accessKey = parsed.accessKey
    if (!accessKey || accessKey.length !== 44) {
      return {
        success: false,
        status: 'erro_chave',
        error: 'Chave de acesso com tamanho diferente de 44 dígitos.',
      }
    }

    // Camada Anti-duplicação 1: Dedupe prévia por chave de acesso 44 dígitos
    let existingNfe = null
    try {
      existingNfe = $app.findFirstRecordByFilter('nfe_processed', 'access_key = {:k}', {
        k: accessKey,
      })
    } catch (_) {}

    if (existingNfe) {
      console.log(
        '[NFE-EMAIL-DEDUPLICATED]',
        JSON.stringify({
          horarioBrasilia: brasiliaNow,
          accessKey: accessKey,
          messageId: gmailMsgId,
          existingId: existingNfe.id,
        }),
      )
      return {
        success: true,
        duplicate: true,
        access_key: accessKey,
        status: existingNfe.getString('status'),
        record_id: existingNfe.id,
        message: 'Nota fiscal já processada anteriormente no CRM.',
      }
    }

    // F4 (0.0.266/0.0.294): Helpers de emitente e fornecedor inlinados no callback (regra do JSVM)
    function inlineCleanDigits(value) {
      if (!value) return ''
      return String(value).replace(/\D/g, '')
    }

    function inlineCanonicalPhoneCore(rawPhone) {
      if (!rawPhone) return ''
      const digits = inlineCleanDigits(rawPhone)
      if (digits.length >= 14 || digits.length < 8) return ''
      let withoutDdi = digits
      if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
        withoutDdi = digits.slice(2)
      }
      if (withoutDdi.length === 11 && withoutDdi[2] === '9') {
        return withoutDdi.slice(0, 2) + withoutDdi.slice(3)
      }
      return withoutDdi
    }

    function inlineEnsureSupplierDocument(supplierRec, emitCnpj, sourceLabel) {
      if (!supplierRec || !emitCnpj) return
      try {
        const existing = $app.findRecordsByFilter(
          'customer_documents',
          'document_number = {:num}',
          '-created',
          1,
          0,
          { num: emitCnpj },
        )
        if (existing && existing.length > 0) return
        const docsCol = $app.findCollectionByNameOrId('customer_documents')
        const docRec = new Record(docsCol)
        docRec.set('customer', supplierRec.id)
        docRec.set('document_type', 'CNPJ')
        docRec.set('document_number', emitCnpj)
        docRec.set('root_cnpj', emitCnpj.slice(0, 8))
        docRec.set(
          'label',
          'Unidade (auto via NF-e' + (sourceLabel ? ' — ' + sourceLabel : '') + ')',
        )
        docRec.set('is_primary', false)
        $app.save(docRec)
        console.log(
          '[NFE-SUPPLIER-DOC-LINKED]',
          JSON.stringify({ supplierId: supplierRec.id, document: emitCnpj }),
        )
      } catch (docErr) {
        console.log('[NFE-SUPPLIER-DOC-ERR]', String(docErr))
      }
    }

    function inlineExtractEmitDataFromXml(xmlString) {
      if (!xmlString || typeof xmlString !== 'string') return {}

      function extractTag(src, tagName) {
        if (!src) return ''
        const re = new RegExp('<' + tagName + '[^>]*>([\\s\\S]*?)<\\/' + tagName + '>', 'i')
        const m = src.match(re)
        return m && m[1] ? m[1].trim() : ''
      }

      const infNFeBlock = extractTag(xmlString, 'infNFe')
      const emitBlock = extractTag(infNFeBlock || xmlString, 'emit')
      if (!emitBlock) return {}

      const cnpj = inlineCleanDigits(extractTag(emitBlock, 'CNPJ'))
      const name = extractTag(emitBlock, 'xNome')
      const fant = extractTag(emitBlock, 'xFant')
      const ie = extractTag(emitBlock, 'IE')

      const enderEmitBlock = extractTag(emitBlock, 'enderEmit')
      const phone = inlineCleanDigits(extractTag(enderEmitBlock, 'fone'))
      const xLgr = extractTag(enderEmitBlock, 'xLgr')
      const nro = extractTag(enderEmitBlock, 'nro')
      const xBairro = extractTag(enderEmitBlock, 'xBairro')
      const xMun = extractTag(enderEmitBlock, 'xMun')
      const uf = extractTag(enderEmitBlock, 'UF')
      const cep = inlineCleanDigits(extractTag(enderEmitBlock, 'CEP'))

      const addressParts = []
      if (xLgr) addressParts.push(xLgr + (nro ? ', ' + nro : ''))
      if (xBairro) addressParts.push(xBairro)
      if (xMun) addressParts.push(xMun + (uf ? ' - ' + uf : ''))
      if (cep) addressParts.push('CEP ' + cep)
      const fullAddress = addressParts.join(' - ')

      return {
        cnpj: cnpj,
        name: name || fant,
        fantasia: fant,
        ie: ie,
        phone: phone,
        xLgr: xLgr,
        nro: nro,
        xBairro: xBairro,
        xMun: xMun,
        uf: uf,
        cep: cep,
        address: fullAddress,
      }
    }

    function inlineResolveOrCreateSupplier(emit, sourceChannel) {
      const emitCnpj = inlineCleanDigits(emit && emit.cnpj)
      const emitName = String((emit && emit.name) || '').trim()
      const emitPhone = inlineCleanDigits(emit && emit.phone)
      const emitEmail = String((emit && emit.email) || '').trim()
      const emitIe = String((emit && emit.ie) || '').trim()
      const emitAddress = String((emit && emit.address) || '').trim()
      const rootCnpj = emitCnpj ? emitCnpj.slice(0, 8) : ''
      const sourceLabel = String(sourceChannel || 'xml')

      let supplier = null
      let matchedBy = ''

      if (emitCnpj) {
        try {
          const found = $app.findRecordsByFilter(
            'customers',
            'cnpj = {:cnpj} && deleted = false',
            '-created',
            1,
            0,
            { cnpj: emitCnpj },
          )
          if (found && found.length > 0) {
            supplier = found[0]
            matchedBy = 'cnpj'
          }
        } catch (_) {}
      }

      if (!supplier && emitCnpj) {
        try {
          const docs = $app.findRecordsByFilter(
            'customer_documents',
            'document_number = {:num}',
            '-created',
            1,
            0,
            { num: emitCnpj },
          )
          if (docs && docs.length > 0) {
            const custId = docs[0].getString('customer')
            if (custId) {
              try {
                supplier = $app.findRecordById('customers', custId)
                if (supplier) matchedBy = 'customer_documents'
              } catch (_) {}
            }
          }
        } catch (_) {}
      }

      if (!supplier && rootCnpj) {
        try {
          const docs = $app.findRecordsByFilter(
            'customer_documents',
            'root_cnpj = {:root}',
            '-created',
            1,
            0,
            { root: rootCnpj },
          )
          if (docs && docs.length > 0) {
            const custId = docs[0].getString('customer')
            if (custId) {
              try {
                const cust = $app.findRecordById('customers', custId)
                if (cust && !cust.getBool('deleted')) {
                  supplier = cust
                  matchedBy = 'raiz_cnpj'
                }
              } catch (_) {}
            }
          }
        } catch (_) {}
      }

      if (!supplier && emitPhone) {
        const core = inlineCanonicalPhoneCore(emitPhone)
        if (core) {
          try {
            const found = $app.findRecordsByFilter(
              'customers',
              'phone ~ {:core} && deleted = false',
              '-created',
              10,
              0,
              { core: core },
            )
            for (let i = 0; i < found.length; i++) {
              if (inlineCanonicalPhoneCore(found[i].getString('phone')) === core) {
                supplier = found[i]
                matchedBy = 'telefone'
                break
              }
            }
          } catch (_) {}
        }
      }

      if (!supplier && emitEmail) {
        try {
          const found = $app.findRecordsByFilter(
            'customers',
            'email = {:email} && deleted = false',
            '-created',
            1,
            0,
            { email: emitEmail },
          )
          if (found && found.length > 0) {
            supplier = found[0]
            matchedBy = 'email'
          }
        } catch (_) {}
      }

      if (!supplier && emitName && emitName.length >= 5) {
        try {
          const byName = $app.findRecordsByFilter(
            'customers',
            "customer_type = 'Fornecedor' && deleted = false && name ~ {:nm}",
            '-created',
            1,
            0,
            { nm: emitName },
          )
          if (byName && byName.length > 0) {
            supplier = byName[0]
            matchedBy = 'nome'
          }
        } catch (_) {}
      }

      if (supplier) {
        try {
          let changed = false
          if (!supplier.getString('cnpj') && emitCnpj) {
            supplier.set('cnpj', emitCnpj)
            changed = true
          }
          if (!supplier.getString('company') && emitName) {
            supplier.set('company', emitName)
            changed = true
          }
          if (!supplier.getString('type')) {
            supplier.set('type', 'PJ')
            changed = true
          }
          if (emitCnpj && supplier.getString('customer_type') !== 'Fornecedor') {
            supplier.set('customer_type', 'Fornecedor')
            changed = true
          }
          if (changed) $app.save(supplier)
        } catch (_) {}
        inlineEnsureSupplierDocument(supplier, emitCnpj, sourceLabel)
        return {
          supplier: supplier,
          created: false,
          matchedBy: matchedBy,
          pendingRegistration: false,
        }
      }

      const phoneToSave = emitPhone || '0000000000'

      try {
        const custCol = $app.findCollectionByNameOrId('customers')
        const newSupp = new Record(custCol)
        newSupp.set('name', emitName || 'Fornecedor CNPJ ' + emitCnpj)
        newSupp.set('company', emitName || '')
        newSupp.set('cnpj', emitCnpj)
        newSupp.set('phone', phoneToSave)
        if (emitEmail) newSupp.set('email', emitEmail)
        newSupp.set('type', 'PJ')
        newSupp.set('customer_type', 'Fornecedor')
        newSupp.set('source', 'nfe_' + sourceLabel)

        const notesParts = [
          'Fornecedor cadastrado automaticamente via ingestão de NF-e (' + sourceLabel + ').',
        ]
        if (emitIe) notesParts.push('IE: ' + emitIe)
        if (emitAddress) notesParts.push('Endereço: ' + emitAddress)
        newSupp.set('notes', notesParts.join(' | '))

        $app.save(newSupp)
        inlineEnsureSupplierDocument(newSupp, emitCnpj, sourceLabel)
        console.log(
          '[NFE-SUPPLIER-AUTO-CREATED]',
          JSON.stringify({
            supplierId: newSupp.id,
            cnpj: emitCnpj,
            nome: emitName,
            origem: sourceLabel,
            hasPhone: Boolean(emitPhone),
            horarioBrasilia: new Date(Date.now() - 3 * 3600 * 1000)
              .toISOString()
              .replace('T', ' ')
              .slice(0, 19),
          }),
        )
        return { supplier: newSupp, created: true, matchedBy: '', pendingRegistration: false }
      } catch (suppErr) {
        console.log('[NFE-SUPPLIER-CREATE-ERR]', String(suppErr))
        return { supplier: null, created: false, matchedBy: '', pendingRegistration: true }
      }
    }

    // F4 (0.0.266): Auto-cadastro / Dedupe do fornecedor via XML
    const emitData = inlineExtractEmitDataFromXml(xmlContent)
    if (!emitData.cnpj && parsed.emitCnpj) emitData.cnpj = parsed.emitCnpj
    if (!emitData.name && parsed.emitName) emitData.name = parsed.emitName
    if (!emitData.phone && parsed.emitPhone) emitData.phone = parsed.emitPhone
    if (senderEmail) emitData.email = senderEmail

    const resolvedSupplier = inlineResolveOrCreateSupplier(emitData, 'email_inbox_cron')
    const supplierRec = resolvedSupplier ? resolvedSupplier.supplier : null

    // Leitura das configurações (CNPJ da empresa, flag de auto launch do email, margens de famílias)
    let companyCnpj = ''
    let nfeEmailAutoLaunchActive = true // Default LIGADO para o canal email
    let familyMargins = {}
    try {
      const s = $app.findFirstRecordByFilter('settings', "id != ''")
      if (s) {
        companyCnpj = cleanDigits(s.getString('company_cnpj') || '')
        // Se a coluna existir, respeita o valor dela; se não definida, default é true
        const valFlag = s.get('nfe_email_auto_launch')
        if (typeof valFlag === 'boolean') {
          nfeEmailAutoLaunchActive = valFlag
        }
        try {
          const rawM = s.get('family_margins')
          if (typeof rawM === 'object' && rawM !== null) familyMargins = rawM
          else if (typeof rawM === 'string' && rawM.trim()) familyMargins = JSON.parse(rawM)
        } catch (_) {}
      }
    } catch (_) {}

    // Validações fiscais rígidas
    const guardReasons = []

    // 1. Guarda de cegueira e destinatário = CNPJ da empresa
    if (!companyCnpj || companyCnpj.length !== 14) {
      guardReasons.push(
        'GUARDA DE CEGUEIRA: CNPJ da empresa não configurado no painel de Configurações.',
      )
    } else if (!parsed.destCnpj || parsed.destCnpj !== companyCnpj) {
      guardReasons.push(
        'Destinatário (' +
          (parsed.destCnpj || 'vazio') +
          ') não coincide com o CNPJ da empresa (' +
          companyCnpj +
          '). Nota de terceiro encaminhada para revisão.',
      )
    }

    // 2. F4: Fornecedor resolvido via motor de dedupe / auto-cadastro
    // Remetente desconhecido NÃO é mais retido se tiver fornecedor cadastrado ou resolvido.
    if (!supplierRec) {
      guardReasons.push(
        'Fornecedor não identificado: XML sem CNPJ do emitente legível para auto-cadastro no CRM.',
      )
    }

    // 3. Autorizada cStat 100 ou 150 com protocolo
    if (!parsed.cStat || !parsed.nProt) {
      guardReasons.push('NF-e sem protocolo de autorização (<protNFe> / <nProt> ausente).')
    } else if (parsed.cStat !== '100' && parsed.cStat !== '150') {
      guardReasons.push(
        'NF-e não autorizada (cStat=' +
          parsed.cStat +
          ' - ' +
          (parsed.xMotivo || 'Cancelada/Inutilizada/Denegada') +
          ').',
      )
    }

    // 4. CFOP de compra direta (Regra Contábil Validada)
    // 5102, 6102, 5405, 6403, 6405 aceitos junto a 1102/2102
    // F4: Natureza do fornecedor lida do atributo supplier_nature
    const ACCEPTED_ORIGIN_CFOPS = ['5102', '6102', '5405', '6403', '6405', '1102', '2102']
    const ST_CFOPS = ['5405', '6403', '6405']

    function computeSuggestedEntryCfop(originCfop, declaredDestiny) {
      const oCfop = String(originCfop || '').trim()
      const isInterstate = oCfop.startsWith('6') || oCfop.startsWith('2')
      const hasSt = ST_CFOPS.includes(oCfop)

      if (declaredDestiny === 'insumo_consumo') {
        return isInterstate ? '2556' : '1556'
      }
      if (declaredDestiny === 'insumo_producao') {
        return isInterstate ? '2101' : '1101'
      }
      if (declaredDestiny === 'revenda') {
        if (hasSt) {
          return isInterstate ? '2403' : '1403'
        }
        return isInterstate ? '2102' : '1102'
      }
      if (hasSt) {
        return isInterstate ? '2403' : '1403'
      }
      return isInterstate ? '2102' : '1102'
    }

    let hasStAlert = false
    const supplierNatureDefault =
      supplierRec && supplierRec.getString('supplier_nature')
        ? supplierRec.getString('supplier_nature')
        : ''

    for (let c = 0; c < parsed.items.length; c++) {
      const itCfop = String(parsed.items[c].cfop || '').trim()
      if (!ACCEPTED_ORIGIN_CFOPS.includes(itCfop)) {
        guardReasons.push(
          'CFOP não padrão para compra direta (' +
            itCfop +
            '). Devolução, ajuste ou transferência requer revisão manual.',
        )
        break
      }
      if (ST_CFOPS.includes(itCfop)) {
        hasStAlert = true
      }
    }

    for (let c = 0; c < parsed.items.length; c++) {
      const it = parsed.items[c]
      const originCfop = String(it.cfop || '').trim()
      const itemDestiny = supplierNatureDefault || 'classificacao_pendente'
      const suggestedEntryCfop = computeSuggestedEntryCfop(originCfop, itemDestiny)
      it.cfop_origem = originCfop
      it.cfop_entrada_sugerido = suggestedEntryCfop
      it.destino_declarado = itemDestiny
      it.has_st = ST_CFOPS.includes(originCfop)
    }

    // 5. Totais batendo
    let sumItems = 0
    for (let s = 0; s < parsed.items.length; s++) {
      sumItems += parsed.items[s].vProd
    }
    const diff = Math.abs(sumItems - parsed.itemsTotal)
    if (diff > 0.05 && parsed.itemsTotal > 0) {
      guardReasons.push(
        'Inconsistência de totais: soma dos itens (' +
          sumItems.toFixed(2) +
          ') difere do total de produtos da nota (' +
          parsed.itemsTotal.toFixed(2) +
          ').',
      )
    }

    // Decisão do destino:
    // Se a flag nfe_email_auto_launch estiver DESLIGADA -> Fila de Revisão
    // Se houver qualquer falha de validação -> Fila de Revisão com os motivos
    // Se flag LIGADA e passou em TUDO -> Lança direto em Contas a Pagar
    let isException = false
    let exceptionReason = ''

    if (guardReasons.length > 0) {
      isException = true
      exceptionReason = guardReasons.join(' | ')
    } else if (!nfeEmailAutoLaunchActive) {
      isException = true
      exceptionReason =
        'Lançamento automático de NF-e por email desativado (nfe_email_auto_launch = false).'
    }

    let emailTrail =
      'Origem: email | De: ' +
      (senderEmail || senderName || 'Desconhecido') +
      ' | Assunto: ' +
      (subject || 'Sem assunto') +
      ' | Data do email: ' +
      (emailDate || brasiliaNow)
    if (!senderKnown) {
      emailTrail +=
        ' | ALERTA: Remetente não consta como fornecedor/contato conhecido do CRM — verifique a origem do XML.'
    }

    const aggregatedItems = aggregateRepetitiveItems(parsed.items)

    const nfeCol = $app.findCollectionByNameOrId('nfe_processed')
    const nfeRec = new Record(nfeCol)
    nfeRec.set('access_key', accessKey)
    nfeRec.set('nfe_number', parsed.nfeNumber || '')
    nfeRec.set('series', parsed.series || '')
    if (parsed.dhEmi) {
      nfeRec.set('issue_date', parsed.dhEmi.slice(0, 10))
    }
    nfeRec.set('supplier_cnpj', parsed.emitCnpj || '')
    nfeRec.set('supplier_name', parsed.emitName || '')
    if (supplierRec) {
      nfeRec.set('supplier', supplierRec.id)
    }
    nfeRec.set('total_amount', parsed.totalAmount || 0)
    nfeRec.set('items_count', aggregatedItems.length)
    nfeRec.set('dest_cnpj', parsed.destCnpj || '')
    nfeRec.set('c_stat', parsed.cStat || '')
    nfeRec.set('prot_nfe', parsed.nProt || '')
    nfeRec.set('source_channel', 'email')
    nfeRec.set('raw_items', aggregatedItems)
    nfeRec.set('xml_payload', xmlContent || '')
    nfeRec.set('notes', emailTrail)

    if (isException) {
      // Caminho de Exceção: Retida na Fila de Revisão
      nfeRec.set('status', 'erro')
      nfeRec.set('exception_reason', exceptionReason)
      nfeRec.set('matched_items_count', 0)
      nfeRec.set('pending_items_count', aggregatedItems.length)
      nfeRec.set('souis_stock_status', 'nao_aplicavel')
      $app.save(nfeRec)

      const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')
      const qRec = new Record(queueCol)
      qRec.set('nfe', nfeRec.id)
      qRec.set('access_key', accessKey)
      qRec.set('supplier_code', '')
      qRec.set('description', 'Nota recebida por email retida em revisão: ' + exceptionReason)
      qRec.set('status', 'pendente')
      qRec.set('item_type', 'excecao')
      qRec.set('resolution_notes', emailTrail)
      $app.save(qRec)

      console.log(
        '[NFE-EMAIL-REVIEW-QUEUED]',
        JSON.stringify({
          horarioBrasilia: brasiliaNow,
          accessKey: accessKey,
          nfeNumber: parsed.nfeNumber,
          totalAmount: parsed.totalAmount,
          senderKnown: senderKnown,
          senderEmail: senderEmail,
          messageId: gmailMsgId,
          nfeId: nfeRec.id,
          reason: exceptionReason,
        }),
      )

      return {
        success: true,
        access_key: accessKey,
        nfe_number: parsed.nfeNumber,
        nfe_id: nfeRec.id,
        sender_known: senderKnown,
        status: 'fila_revisao',
        reason: exceptionReason,
      }
    }

    // Caminho de Lançamento Automático Direto em Contas a Pagar (G1–G7, canal email)
    let payablesCreated = 0
    try {
      const apCol = $app.findCollectionByNameOrId('accounts_payable')
      let catNfeId = ''
      try {
        const catNfe = $app.findFirstRecordByFilter(
          'financial_categories',
          "name ~ 'Fornecedores' && type = 'despesa'",
        )
        if (catNfe) catNfeId = catNfe.id
      } catch (_) {}

      for (let p = 0; p < parsed.installments.length; p++) {
        const inst = parsed.installments[p]
        const apRec = new Record(apCol)
        apRec.set(
          'description',
          'NF-e ' +
            (parsed.nfeNumber ? '#' + parsed.nfeNumber : '') +
            ' - ' +
            (parsed.emitName || 'Fornecedor') +
            ' (' +
            inst.installment_number +
            '/' +
            inst.total_installments +
            ')',
        )
        if (catNfeId) apRec.set('category', catNfeId)
        if (supplierRec) apRec.set('supplier', supplierRec.id)
        apRec.set('supplier_name', parsed.emitName || '')
        apRec.set('amount', inst.amount)
        apRec.set('due_date', inst.due_date ? inst.due_date.slice(0, 10) : brasiliaNow.slice(0, 10))
        apRec.set('status', 'pendente')
        apRec.set('origin', 'email')
        apRec.set('nfe_access_key', accessKey)
        apRec.set('nfe_record', nfeRec.id)
        apRec.set('installment_number', inst.installment_number)
        apRec.set('total_installments', inst.total_installments)
        apRec.set('payment_method', 'boleto')
        let apEmailNotes =
          'Gerado automaticamente via NF-e recebida por email. Chave: ' +
          accessKey +
          ' | Remetente: ' +
          (senderEmail || senderName || 'Desconhecido') +
          ' | Assunto: ' +
          (subject || 'Sem assunto') +
          ' | Data do email: ' +
          (emailDate || brasiliaNow) +
          ' | Emissão NF: ' +
          (parsed.dhEmi || 'N/A') +
          ' | Registro: ' +
          brasiliaNow
        if (hasStAlert) {
          apEmailNotes +=
            ' | ALERTA ICMS-ST: Nota com itens em Substituição Tributária (ST). Conferir destaque do ICMS-ST.'
        }
        apRec.set('notes', apEmailNotes)
        $app.save(apRec)
        payablesCreated++

        console.log(
          '[NFE-EMAIL-AUTO-LAUNCH]',
          JSON.stringify({
            accessKey: accessKey,
            horarioBrasilia: brasiliaNow,
            origem: 'email',
            payableId: apRec.id,
            parcela: inst.installment_number + '/' + inst.total_installments,
            valor: inst.amount,
            fornecedor: parsed.emitName,
            fornecedorCnpj: parsed.emitCnpj,
            vencimento: inst.due_date ? inst.due_date.slice(0, 10) : brasiliaNow.slice(0, 10),
          }),
        )
      }
    } catch (apErr) {
      console.log('[NFE-EMAIL-PAYABLES-ERR]', String(apErr))
    }

    // Matching de itens em camadas e Pauta de Preços (igual WhatsApp / DF-e)
    let matchedCount = 0
    let pendingCount = 0
    const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')

    for (let i = 0; i < aggregatedItems.length; i++) {
      const item = aggregatedItems[i]
      const supplierCode = String(item.cProd || '').trim()
      const desc = String(item.xProd || '').trim()
      let matchedProduct = null

      // Camada 1: Aprendizado (nfe_product_mappings)
      if (parsed.emitCnpj && supplierCode) {
        try {
          const learned = $app.findRecordsByFilter(
            'nfe_product_mappings',
            'supplier_cnpj = {:cnpj} && supplier_code = {:code}',
            '-created',
            1,
            0,
            { cnpj: parsed.emitCnpj, code: supplierCode },
          )
          if (learned && learned.length > 0) {
            const prodId = learned[0].getString('product')
            if (prodId) {
              matchedProduct = $app.findRecordById('products', prodId)
            }
          }
        } catch (_) {}
      }

      // Camada 2: reduced_code exato
      if (!matchedProduct && supplierCode) {
        try {
          const foundByReduced = $app.findRecordsByFilter(
            'products',
            'reduced_code = {:rcode} && is_active = true',
            'created',
            5,
            0,
            { rcode: supplierCode },
          )
          if (foundByReduced && foundByReduced.length === 1) {
            matchedProduct = foundByReduced[0]
          }
        } catch (_) {}
      }

      if (matchedProduct) {
        matchedCount++
        const sku = matchedProduct.getString('sku')
        const curProductPrice = Number(matchedProduct.get('price')) || 0
        const curProductCost = Number(matchedProduct.get('cost')) || 0
        const unitCost = Number(item.unit_cost) || 0
        const familyName = matchedProduct.getString('sou_family') || ''

        // Gravar CUSTO REAL no produto (log [STOCK-IN])
        if (unitCost > 0) {
          matchedProduct.set('cost', unitCost)
          $app.save(matchedProduct)
          console.log(
            '[STOCK-IN]',
            JSON.stringify({
              sku: sku,
              origem: 'email',
              custoAnterior: curProductCost,
              custoRealGravado: unitCost,
              nfAccessKey: accessKey,
              horarioBrasilia: brasiliaNow,
            }),
          )
        }

        const marginFactor = Number(familyMargins[familyName] || familyMargins['default'] || 0)
        let suggestedPrice = 0
        if (marginFactor > 0 && unitCost > 0) {
          suggestedPrice = Number((unitCost * marginFactor).toFixed(2))
          if (suggestedPrice < unitCost) suggestedPrice = unitCost
        }

        const isSouisPriceZero = curProductPrice <= 0

        const qRec = new Record(queueCol)
        qRec.set('nfe', nfeRec.id)
        qRec.set('access_key', accessKey)
        qRec.set('product', matchedProduct.id)
        qRec.set('sku', sku)
        qRec.set('supplier_code', supplierCode)
        qRec.set('description', desc)
        qRec.set('ncm', item.ncm || '')
        qRec.set('quantity', item.qCom || 0)
        qRec.set('unit_cost', unitCost)
        qRec.set('suggested_sell_price', suggestedPrice)
        qRec.set('family', familyName)
        qRec.set('margin_factor', marginFactor)
        qRec.set(
          'price_source_payload',
          isSouisPriceZero
            ? 'SOU.IS view preco=0/vazio (elegível para lançamento de preço CRM)'
            : 'SOU.IS tem preco existente: ' + curProductPrice,
        )
        qRec.set('status', 'pendente')
        qRec.set('item_type', isSouisPriceZero ? 'preco_sugerido' : 'ajuste_preco_existente')
        qRec.set('raw_item_data', item)
        $app.save(qRec)
      } else {
        pendingCount++
        const qRec = new Record(queueCol)
        qRec.set('nfe', nfeRec.id)
        qRec.set('access_key', accessKey)
        qRec.set('supplier_code', supplierCode)
        qRec.set('description', desc)
        qRec.set('ncm', item.ncm || '')
        qRec.set('quantity', item.qCom || 0)
        qRec.set('unit_cost', item.unit_cost || 0)
        qRec.set('suggested_sell_price', 0)
        qRec.set('status', 'pendente')
        qRec.set('item_type', 'reconciliacao_item')
        qRec.set('raw_item_data', item)
        $app.save(qRec)
      }
    }

    nfeRec.set('matched_items_count', matchedCount)
    nfeRec.set('pending_items_count', pendingCount)
    nfeRec.set('status', pendingCount > 0 ? 'pendente_reconciliacao' : 'processada')
    nfeRec.set('souis_stock_status', 'pendente')
    if (hasStAlert) {
      const prevNotes = nfeRec.getString('notes') || ''
      const stWarning =
        '[ALERTA ICMS-ST] Nota possui itens com CFOP de Substituição Tributária (ST). Conferir destaque do ICMS-ST.'
      nfeRec.set('notes', prevNotes ? prevNotes + ' | ' + stWarning : stWarning)
    }
    $app.save(nfeRec)

    console.log(
      '[NFE-EMAIL-AUTO-LAUNCHED-SUCCESS]',
      JSON.stringify({
        horarioBrasilia: brasiliaNow,
        accessKey: accessKey,
        nfeNumber: parsed.nfeNumber,
        totalAmount: parsed.totalAmount,
        payablesCreated: payablesCreated,
        matchedItems: matchedCount,
        pendingItems: pendingCount,
        status: nfeRec.getString('status'),
      }),
    )

    return {
      success: true,
      access_key: accessKey,
      nfe_number: parsed.nfeNumber,
      nfe_id: nfeRec.id,
      sender_known: senderKnown,
      status: nfeRec.getString('status'),
      payables_count: payablesCreated,
    }
  }

  function extractXmlsFromBody(text) {
    if (!text || typeof text !== 'string') return []
    const xmls = []
    const markers = ['<nfeProc', '<NFe', '<infNFe']
    for (let i = 0; i < markers.length; i++) {
      const marker = markers[i]
      const idx = text.indexOf(marker)
      if (idx !== -1) {
        const closeTag = marker === '<infNFe' ? '</infNFe>' : marker.replace('<', '</') + '>'
        const closeIdx = text.lastIndexOf(closeTag)
        if (closeIdx !== -1 && closeIdx > idx) {
          const potential = text.substring(idx, closeIdx + closeTag.length)
          if (potential.length > 100) {
            xmls.push(potential)
            break
          }
        } else {
          const potential = text.substring(idx)
          if (potential.includes('</') && potential.length > 100) {
            xmls.push(potential)
            break
          }
        }
      }
    }
    return xmls
  }

  function decodeBase64ToBytes(input) {
    if (!input || typeof input !== 'string') return new Uint8Array(0)
    let str = input.trim()
    if (str.startsWith('data:')) {
      const commaIdx = str.indexOf(',')
      if (commaIdx !== -1) str = str.substring(commaIdx + 1).trim()
    }
    let cleanB64 = str
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .replace(/[\r\n\s]/g, '')
    while (cleanB64.length % 4 !== 0) cleanB64 += '='

    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      try {
        const buf = Buffer.from(cleanB64, 'base64')
        return new Uint8Array(buf)
      } catch (_) {}
    }

    try {
      const b64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
      const stripped = cleanB64.replace(/=/g, '')
      const len = stripped.length
      const bytes = []
      let i = 0
      while (i < len) {
        const c0 = b64Chars.indexOf(stripped.charAt(i++))
        const c1 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : 0
        const c2 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : -1
        const c3 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : -1
        if (c0 === -1 || c1 === -1) break
        const b0 = (c0 << 2) | (c1 >> 4)
        bytes.push(b0)
        if (c2 !== -1) {
          const b1 = ((c1 & 15) << 4) | (c2 >> 2)
          bytes.push(b1)
          if (c3 !== -1) {
            const b2 = ((c2 & 3) << 6) | c3
            bytes.push(b2)
          }
        }
      }
      return new Uint8Array(bytes)
    } catch (_) {
      return new Uint8Array(0)
    }
  }

  function decodeBase64ToUtf8(input) {
    if (!input || typeof input !== 'string') return ''
    let str = input.trim()
    if (str.startsWith('data:')) {
      const commaIdx = str.indexOf(',')
      if (commaIdx !== -1) str = str.substring(commaIdx + 1).trim()
    }
    let cleanB64 = str
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .replace(/[\r\n\s]/g, '')
    while (cleanB64.length % 4 !== 0) cleanB64 += '='

    // Tentativa 1: Buffer se disponível no runtime
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      try {
        const buf = Buffer.from(cleanB64, 'base64')
        const txt = buf.toString('utf-8')
        if (txt) return txt
      } catch (_) {}
    }

    // Tentativa 2: atob nativo se disponível
    if (typeof atob === 'function') {
      try {
        const binary = atob(cleanB64)
        if (typeof decodeURIComponent === 'function') {
          try {
            const bytesArr = []
            for (let i = 0; i < binary.length; i++) {
              const hex = binary.charCodeAt(i).toString(16)
              bytesArr.push('%' + (hex.length === 1 ? '0' + hex : hex))
            }
            return decodeURIComponent(bytesArr.join(''))
          } catch (_) {
            return binary
          }
        }
        return binary
      } catch (_) {}
    }

    // Tentativa 3: Decodificador Base64 puro em JS compatível com Goja / ES5
    try {
      const b64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
      const stripped = cleanB64.replace(/=/g, '')
      const len = stripped.length
      const bytes = []
      let i = 0
      while (i < len) {
        const c0 = b64Chars.indexOf(stripped.charAt(i++))
        const c1 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : 0
        const c2 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : -1
        const c3 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : -1
        if (c0 === -1 || c1 === -1) break
        const b0 = (c0 << 2) | (c1 >> 4)
        bytes.push(b0)
        if (c2 !== -1) {
          const b1 = ((c1 & 15) << 4) | (c2 >> 2)
          bytes.push(b1)
          if (c3 !== -1) {
            const b2 = ((c2 & 3) << 6) | c3
            bytes.push(b2)
          }
        }
      }

      // Decodificar bytes UTF-8 para string JS
      let outStr = ''
      let bIdx = 0
      const totalBytes = bytes.length
      while (bIdx < totalBytes) {
        const b = bytes[bIdx++]
        if (b < 128) {
          outStr += String.fromCharCode(b)
        } else if (b > 191 && b < 224 && bIdx < totalBytes) {
          const b2 = bytes[bIdx++]
          outStr += String.fromCharCode(((b & 31) << 6) | (b2 & 63))
        } else if (b > 223 && b < 240 && bIdx + 1 < totalBytes) {
          const b2 = bytes[bIdx++]
          const b3 = bytes[bIdx++]
          outStr += String.fromCharCode(((b & 15) << 12) | ((b2 & 63) << 6) | (b3 & 63))
        } else if (b > 239 && b < 248 && bIdx + 2 < totalBytes) {
          const b2 = bytes[bIdx++]
          const b3 = bytes[bIdx++]
          const b4 = bytes[bIdx++]
          let codePoint = ((b & 7) << 18) | ((b2 & 63) << 12) | ((b3 & 63) << 6) | (b4 & 63)
          codePoint -= 0x10000
          outStr += String.fromCharCode(0xd800 + (codePoint >> 10), 0xdc00 + (codePoint & 0x3ff))
        } else {
          outStr += String.fromCharCode(b)
        }
      }
      return outStr
    } catch (_) {
      return ''
    }
  }

  const horarioBrasilia = getBrasiliaIsoDate()

  try {
    if (typeof $connectors === 'undefined' || typeof $connectors.executeAsOwner !== 'function') {
      console.log(
        '[NFE-EMAIL-INBOX-SKIPPED]',
        JSON.stringify({
          horarioBrasilia: horarioBrasilia,
          reason: '$connectors.executeAsOwner não disponível ou Conectores desabilitados.',
        }),
      )
      return
    }

    let fetchRes = null
    try {
      // AJUSTE 21/11: o filtro antigo era amplo demais ("xml" OR "nfe" OR "danfe" OR
      // "faturamento") e trazia só 20 e-mails. Qualquer mensagem que apenas MENCIONASSE
      // essas palavras (propaganda de fornecedor, assinatura) ocupava as 20 vagas e o
      // anexo real podia ficar de fora sem que o log indicasse nada.
      // Agora: prioriza e-mail COM ANEXO (has:attachment), em duas passadas —
      // primeiro o que interessa de verdade, depois um fallback mais largo.
      fetchRes = $connectors.executeAsOwner('GMAIL_FETCH_EMAILS', {
        query: 'has:attachment (filename:xml OR filename:pdf)',
        max_results: 50,
        include_payload: true,
        verbose: true,
      })

      // Fallback: se a passada por anexo não trouxe nada, tenta a busca antiga,
      // mas ainda com mais folga (50 em vez de 20) para não perder nota.
      let mensagensDaBuscaPrincipal = []
      try {
        const raw0 = (fetchRes && fetchRes.data) || {}
        if (Array.isArray(raw0)) mensagensDaBuscaPrincipal = raw0
        else if (Array.isArray(raw0.messages)) mensagensDaBuscaPrincipal = raw0.messages
        else if (Array.isArray(raw0.emails)) mensagensDaBuscaPrincipal = raw0.emails
        else if (raw0.data && Array.isArray(raw0.data.messages))
          mensagensDaBuscaPrincipal = raw0.data.messages
      } catch (_) {}

      if (mensagensDaBuscaPrincipal.length === 0) {
        try {
          fetchRes = $connectors.executeAsOwner('GMAIL_FETCH_EMAILS', {
            query: 'filename:xml OR "nfe" OR "danfe"',
            max_results: 50,
            include_payload: true,
            verbose: true,
          })
          console.log(
            '[NFE-EMAIL-FALLBACK-QUERY]',
            JSON.stringify({
              horarioBrasilia: horarioBrasilia,
              motivo: 'busca por anexo sem resultado',
            }),
          )
        } catch (_) {}
      }
    } catch (connErr) {
      // Correção 6: nunca engolir o erro do conector — log completo com contexto
      // e, se o erro for DEFINITIVO (caixa/conector não existe mais, ex.: SkipConnectorsError:
      // Not Found), marca TODOS os registros pendentes como erro_final para nunca mais reprocessar.
      const connErrStr = String(connErr)
      console.log(
        '[NFE-EMAIL-FETCH-ERR]',
        JSON.stringify({
          horarioBrasilia: horarioBrasilia,
          error: connErrStr,
          definitivo: /not found|não encontrado|invalid_grant|unauthorized|forbidden|404/i.test(
            connErrStr,
          ),
        }),
      )
      if (/not found|não encontrado|invalid_grant|unauthorized|forbidden|404/i.test(connErrStr)) {
        try {
          const inboxColErr = $app.findCollectionByNameOrId('nfe_email_inbox')
          const pending = $app.findRecordsByFilter(
            'nfe_email_inbox',
            "status = 'pendente'",
            '-created',
            500,
            0,
          )
          let markedFinal = 0
          for (let pi = 0; pi < pending.length; pi++) {
            const rec = pending[pi]
            try {
              rec.set('status', 'erro_final')
              rec.set('error_message', 'Erro definitivo do conector: ' + connErrStr)
              rec.set('processed_at', horarioBrasilia)
              $app.save(rec)
              markedFinal++
            } catch (_) {}
          }
          console.log(
            '[NFE-EMAIL-ERRO-FINAL-MARKED]',
            JSON.stringify({
              horarioBrasilia: horarioBrasilia,
              motivo: 'SkipConnectorsError definitivo (caixa/conector indisponível)',
              markedFinal: markedFinal,
              error: connErrStr,
            }),
          )
        } catch (markErr) {
          console.log('[NFE-EMAIL-ERRO-FINAL-MARK-ERR]', String(markErr))
        }
      }
      return
    }

    if (!fetchRes || !fetchRes.successful) {
      console.log(
        '[NFE-EMAIL-FETCH-UNSUCCESSFUL]',
        JSON.stringify({
          horarioBrasilia: horarioBrasilia,
          error: 'Falha ou resposta sem sucesso do conector Gmail em modo owner.',
        }),
      )
      return
    }

    const rawData = fetchRes.data || {}
    let messages = []
    if (Array.isArray(rawData)) {
      messages = rawData
    } else if (Array.isArray(rawData.messages)) {
      messages = rawData.messages
    } else if (Array.isArray(rawData.emails)) {
      messages = rawData.emails
    } else if (rawData.data && Array.isArray(rawData.data.messages)) {
      messages = rawData.data.messages
    }

    // Correção 6: pré-dedupe por messageId — mensagens já registradas com status terminal
    // ('processado', 'sem_xml', 'erro_final') são removidas do lote ANTES do processamento,
    // de modo que uma caixa já processada registra messagesFound: 0 e nada é reprocessado.
    // Status 'erro' NÃO é terminal: passa adiante para respeitar a lógica de retry (máx. 3).
    const fetchedTotal = messages.length
    let skippedDedupe = 0
    if (messages.length > 0) {
      let inboxColPre = null
      try {
        inboxColPre = $app.findCollectionByNameOrId('nfe_email_inbox')
      } catch (_) {}
      if (inboxColPre) {
        const freshMessages = []
        for (let p = 0; p < messages.length; p++) {
          const pMsg = messages[p] || {}
          const pId = String(pMsg.id || pMsg.message_id || pMsg.messageId || '').trim()
          if (!pId) continue
          let alreadyRec = null
          try {
            alreadyRec = $app.findFirstRecordByFilter(
              'nfe_email_inbox',
              'gmail_message_id = {:mid}',
              { mid: pId },
            )
          } catch (_) {}
          if (alreadyRec) {
            const preStatus = alreadyRec.getString('status')
            if (
              preStatus === 'processado' ||
              preStatus === 'sem_xml' ||
              preStatus === 'erro_final'
            ) {
              skippedDedupe++
              continue
            }
          }
          freshMessages.push(pMsg)
        }
        messages = freshMessages
      }
    }

    console.log(
      '[NFE-EMAIL-INBOX-POLL]',
      JSON.stringify({
        horarioBrasilia: horarioBrasilia,
        fetchedTotal: fetchedTotal,
        skippedDedupe: skippedDedupe,
        messagesFound: messages.length,
      }),
    )

    if (messages.length === 0) return

    const inboxCol = $app.findCollectionByNameOrId('nfe_email_inbox')

    for (let m = 0; m < messages.length; m++) {
      const msg = messages[m] || {}
      const msgId = String(msg.id || msg.message_id || msg.messageId || '').trim()
      const threadId = String(msg.thread_id || msg.threadId || '').trim()

      if (!msgId) continue

      let existingRecord = null
      try {
        existingRecord = $app.findFirstRecordByFilter(
          'nfe_email_inbox',
          'gmail_message_id = {:mid}',
          { mid: msgId },
        )
      } catch (_) {}

      // Regra de dedupe: pular mensagem já registrada em nfe_email_inbox com status 'processado', 'sem_xml' ou 'erro_final'
      // Para mensagens com status 'erro', permitir no máximo 3 tentativas (retry_count >= 3 marca 'erro_final' e nunca mais reprocessa)
      let currentRetry = 0
      if (existingRecord) {
        const existingStatus = existingRecord.getString('status')
        if (
          existingStatus === 'processado' ||
          existingStatus === 'sem_xml' ||
          existingStatus === 'erro_final'
        ) {
          continue
        }
        if (existingStatus === 'erro') {
          currentRetry = Number(existingRecord.get('retry_count')) || 1
          if (currentRetry >= 3) {
            try {
              existingRecord.set('status', 'erro_final')
              existingRecord.set('processed_at', horarioBrasilia)
              $app.save(existingRecord)
              console.log(
                '[NFE-EMAIL-ERRO-FINAL-MARKED]',
                JSON.stringify({
                  horarioBrasilia: horarioBrasilia,
                  messageId: msgId,
                  retryCount: currentRetry,
                }),
              )
            } catch (efErr) {
              console.log('[NFE-EMAIL-ERRO-FINAL-SAVE-ERR]', String(efErr))
            }
            continue
          }
        }
      }

      let senderRaw = ''
      let senderEmail = ''
      let senderName = ''
      let subject = ''
      let emailDate = ''

      if (msg.payload && Array.isArray(msg.payload.headers)) {
        const headers = msg.payload.headers
        for (let h = 0; h < headers.length; h++) {
          const name = (headers[h].name || '').toLowerCase()
          const val = headers[h].value || ''
          if (name === 'from') senderRaw = val
          else if (name === 'subject') subject = val
          else if (name === 'date') emailDate = val
        }
      } else {
        senderRaw = msg.sender || msg.from || ''
        subject = msg.subject || ''
        emailDate = msg.date || msg.internalDate || ''
      }

      if (senderRaw) {
        const match = senderRaw.match(/<([^>]+)>/)
        if (match) {
          senderEmail = match[1].toLowerCase().trim()
          senderName = senderRaw
            .replace(/<[^>]+>/, '')
            .replace(/["']/g, '')
            .trim()
        } else {
          senderEmail = senderRaw.toLowerCase().trim()
          senderName = senderRaw.trim()
        }
      }

      let senderKnown = false
      if (senderEmail) {
        try {
          const knownCusts = $app.findRecordsByFilter(
            'customers',
            'email = {:email} && deleted = false',
            '-created',
            1,
            0,
            { email: senderEmail },
          )
          if (knownCusts && knownCusts.length > 0) {
            senderKnown = true
          }
        } catch (_) {}
      }

      const xmlList = []
      const attachmentsToFetch = []
      const pdfAttachmentsToProcess = []

      function searchParts(parts) {
        if (!Array.isArray(parts)) return
        for (let p = 0; p < parts.length; p++) {
          const part = parts[p]
          if (!part || typeof part !== 'object') continue
          const rawFn = part.filename || part.file_name || ''
          const fn = rawFn.toLowerCase()
          const mime = (part.mimeType || part.mime_type || '').toLowerCase()
          const bodyObj = part.body || {}

          if (fn.endsWith('.xml') || mime.includes('xml')) {
            if (bodyObj.data && typeof bodyObj.data === 'string') {
              try {
                const textContent = decodeBase64ToUtf8(bodyObj.data)
                if (
                  textContent &&
                  (textContent.includes('<nfeProc') ||
                    textContent.includes('<NFe') ||
                    textContent.includes('<infNFe'))
                ) {
                  xmlList.push(textContent)
                }
              } catch (decErr) {
                console.log('[NFE-EMAIL-B64-DEC-ERR]', String(decErr))
              }
            } else if (bodyObj.attachmentId || part.attachment_id || part.attachmentId) {
              const attIdFound = bodyObj.attachmentId || part.attachment_id || part.attachmentId
              let alreadyInList = false
              for (let k = 0; k < attachmentsToFetch.length; k++) {
                if (attachmentsToFetch[k].attachment_id === attIdFound) {
                  alreadyInList = true
                  break
                }
              }
              if (!alreadyInList) {
                attachmentsToFetch.push({
                  attachment_id: attIdFound,
                  file_name: rawFn || 'nfe.xml',
                })
              }
            }
          } else if (fn.endsWith('.pdf') || mime.includes('pdf')) {
            if (bodyObj.data && typeof bodyObj.data === 'string') {
              try {
                const pdfBytes = decodeBase64ToBytes(bodyObj.data)
                if (pdfBytes && pdfBytes.length > 0) {
                  pdfAttachmentsToProcess.push({
                    bytes: pdfBytes,
                    file_name: rawFn || 'danfe.pdf',
                  })
                }
              } catch (bErr) {
                console.log('[NFE-EMAIL-PDF-B64-ERR]', String(bErr))
              }
            } else if (bodyObj.attachmentId || part.attachment_id || part.attachmentId) {
              const attIdFound = bodyObj.attachmentId || part.attachment_id || part.attachmentId
              let alreadyInList = false
              for (let k = 0; k < attachmentsToFetch.length; k++) {
                if (attachmentsToFetch[k].attachment_id === attIdFound) {
                  alreadyInList = true
                  break
                }
              }
              if (!alreadyInList) {
                attachmentsToFetch.push({
                  attachment_id: attIdFound,
                  file_name: rawFn || 'danfe.pdf',
                  is_pdf: true,
                })
              }
            }
          }

          if (part.parts && Array.isArray(part.parts)) {
            searchParts(part.parts)
          }
        }
      }

      if (msg.payload) {
        if (msg.payload.parts && Array.isArray(msg.payload.parts)) {
          searchParts(msg.payload.parts)
        }
        const topRawFn = msg.payload.filename || msg.payload.file_name || ''
        const topFn = topRawFn.toLowerCase()
        const topMime = (msg.payload.mimeType || msg.payload.mime_type || '').toLowerCase()
        if (topFn.endsWith('.xml') || topMime.includes('xml')) {
          const topBody = msg.payload.body || {}
          if (topBody.attachmentId) {
            attachmentsToFetch.push({
              attachment_id: topBody.attachmentId,
              file_name: topRawFn || 'nfe.xml',
            })
          }
        } else if (topFn.endsWith('.pdf') || topMime.includes('pdf')) {
          const topBody = msg.payload.body || {}
          if (topBody.attachmentId) {
            attachmentsToFetch.push({
              attachment_id: topBody.attachmentId,
              file_name: topRawFn || 'danfe.pdf',
              is_pdf: true,
            })
          }
        }
      }

      if (Array.isArray(msg.attachmentList)) {
        for (let al = 0; al < msg.attachmentList.length; al++) {
          const att = msg.attachmentList[al] || {}
          const rawFn = att.filename || att.file_name || att.name || ''
          const fn = rawFn.toLowerCase()
          const attId = att.attachmentId || att.attachment_id || att.id
          if (fn.endsWith('.xml') || fn.includes('xml')) {
            if (att.content || att.data) {
              try {
                const textContent = decodeBase64ToUtf8(att.content || att.data)
                if (
                  textContent &&
                  (textContent.includes('<nfeProc') ||
                    textContent.includes('<NFe') ||
                    textContent.includes('<infNFe'))
                ) {
                  xmlList.push(textContent)
                }
              } catch (_) {}
            } else if (attId) {
              let alreadyInList = false
              for (let k = 0; k < attachmentsToFetch.length; k++) {
                if (attachmentsToFetch[k].attachment_id === attId) {
                  alreadyInList = true
                  break
                }
              }
              if (!alreadyInList) {
                attachmentsToFetch.push({
                  attachment_id: attId,
                  file_name: rawFn || 'nfe.xml',
                })
              }
            }
          } else if (fn.endsWith('.pdf') || fn.includes('pdf')) {
            if (att.content || att.data) {
              try {
                const pdfBytes = decodeBase64ToBytes(att.content || att.data)
                if (pdfBytes && pdfBytes.length > 0) {
                  pdfAttachmentsToProcess.push({
                    bytes: pdfBytes,
                    file_name: rawFn || 'danfe.pdf',
                  })
                }
              } catch (_) {}
            } else if (attId) {
              let alreadyInList = false
              for (let k = 0; k < attachmentsToFetch.length; k++) {
                if (attachmentsToFetch[k].attachment_id === attId) {
                  alreadyInList = true
                  break
                }
              }
              if (!alreadyInList) {
                attachmentsToFetch.push({
                  attachment_id: attId,
                  file_name: rawFn || 'danfe.pdf',
                  is_pdf: true,
                })
              }
            }
          }
        }
      }

      if (Array.isArray(msg.attachments)) {
        for (let a = 0; a < msg.attachments.length; a++) {
          const att = msg.attachments[a] || {}
          const rawFn = att.filename || att.file_name || att.name || ''
          const fn = rawFn.toLowerCase()
          const attId = att.attachmentId || att.attachment_id || att.id
          if (fn.endsWith('.xml') || fn.includes('xml')) {
            if (att.content || att.data) {
              try {
                const textContent = decodeBase64ToUtf8(att.content || att.data)
                if (
                  textContent &&
                  (textContent.includes('<nfeProc') ||
                    textContent.includes('<NFe') ||
                    textContent.includes('<infNFe'))
                ) {
                  xmlList.push(textContent)
                }
              } catch (_) {}
            } else if (attId) {
              let alreadyInList = false
              for (let k = 0; k < attachmentsToFetch.length; k++) {
                if (attachmentsToFetch[k].attachment_id === attId) {
                  alreadyInList = true
                  break
                }
              }
              if (!alreadyInList) {
                attachmentsToFetch.push({
                  attachment_id: attId,
                  file_name: rawFn || 'nfe.xml',
                })
              }
            }
          } else if (fn.endsWith('.pdf') || fn.includes('pdf')) {
            if (att.content || att.data) {
              try {
                const pdfBytes = decodeBase64ToBytes(att.content || att.data)
                if (pdfBytes && pdfBytes.length > 0) {
                  pdfAttachmentsToProcess.push({
                    bytes: pdfBytes,
                    file_name: rawFn || 'danfe.pdf',
                  })
                }
              } catch (_) {}
            } else if (attId) {
              let alreadyInList = false
              for (let k = 0; k < attachmentsToFetch.length; k++) {
                if (attachmentsToFetch[k].attachment_id === attId) {
                  alreadyInList = true
                  break
                }
              }
              if (!alreadyInList) {
                attachmentsToFetch.push({
                  attachment_id: attId,
                  file_name: rawFn || 'danfe.pdf',
                  is_pdf: true,
                })
              }
            }
          }
        }
      }

      for (let f = 0; f < attachmentsToFetch.length; f++) {
        const attInfo = attachmentsToFetch[f]
        try {
          const attRes = $connectors.executeAsOwner('GMAIL_GET_ATTACHMENT', {
            message_id: msgId,
            attachment_id: attInfo.attachment_id,
            file_name: attInfo.file_name,
          })
          if (attRes && attRes.successful && attRes.data) {
            let rawAttData = ''
            let downloadUrl = ''

            if (typeof attRes.data === 'string') {
              rawAttData = attRes.data
            } else if (attRes.data && typeof attRes.data === 'object') {
              const fileObj = attRes.data.file || {}
              downloadUrl =
                fileObj.s3url ||
                fileObj.url ||
                fileObj.download_url ||
                attRes.data.s3url ||
                attRes.data.url ||
                attRes.data.download_url ||
                ''

              rawAttData =
                attRes.data.data ||
                attRes.data.content ||
                attRes.data.body ||
                (attRes.data.response &&
                  (attRes.data.response.data || attRes.data.response.content)) ||
                ''
            }

            if (!rawAttData && downloadUrl) {
              try {
                const dlHttp = $http.send({
                  url: downloadUrl,
                  method: 'GET',
                  timeout: 30,
                })
                if (dlHttp && dlHttp.statusCode >= 200 && dlHttp.statusCode < 300) {
                  rawAttData = dlHttp.raw || ''
                }
              } catch (dlErr) {
                console.log('[NFE-EMAIL-ATTACH-DOWNLOAD-ERR]', String(dlErr))
              }
            }

            if (rawAttData) {
              const rawStr = String(rawAttData).trim()
              if (attInfo.is_pdf) {
                const pdfBytes = decodeBase64ToBytes(rawStr)
                if (pdfBytes && pdfBytes.length > 0) {
                  pdfAttachmentsToProcess.push({
                    bytes: pdfBytes,
                    file_name: attInfo.file_name || 'danfe.pdf',
                  })
                }
              } else {
                let textContent = ''
                if (
                  rawStr.includes('<nfeProc') ||
                  rawStr.includes('<NFe') ||
                  rawStr.includes('<infNFe')
                ) {
                  textContent = rawStr
                } else {
                  textContent = decodeBase64ToUtf8(rawStr)
                }
                if (
                  textContent &&
                  (textContent.includes('<nfeProc') ||
                    textContent.includes('<NFe') ||
                    textContent.includes('<infNFe'))
                ) {
                  xmlList.push(textContent)
                }
              }
            }
          }
        } catch (attErr) {
          console.log('[NFE-EMAIL-ATTACH-FETCH-ERR]', String(attErr))
        }
      }
      const bodySnippet = msg.snippet || msg.body || msg.text || ''
      if (xmlList.length === 0 && bodySnippet) {
        const foundInBody = extractXmlsFromBody(bodySnippet)
        for (let b = 0; b < foundInBody.length; b++) {
          xmlList.push(foundInBody[b])
        }
      }

      const extractedKeys = []
      const ingestErrors = []
      const metaPayload = {
        sender_email: senderEmail,
        sender_name: senderName,
        subject: subject,
        email_date: emailDate,
        gmail_message_id: msgId,
        sender_known: senderKnown,
      }

      for (let x = 0; x < xmlList.length; x++) {
        try {
          const res = ingestNfeXml(xmlList[x], metaPayload)
          if (res.access_key) extractedKeys.push(res.access_key)
          if (res.sender_known) senderKnown = true
          if (!res.success && res.error) ingestErrors.push(res.error)
        } catch (inEx) {
          ingestErrors.push(String(inEx))
        }
      }

      // PROCESSAMENTO DE DANFES EM PDF ANEXADAS NO EMAIL
      let pdfProcessedCount = 0

      function validateNfeKeyDVEmailCron(key44) {
        if (!key44 || typeof key44 !== 'string') return false
        const clean = key44.replace(/\D/g, '')
        if (clean.length !== 44) return false
        const base = clean.slice(0, 43)
        const expectedDv = parseInt(clean.slice(43), 10)
        let sum = 0
        let weight = 2
        for (let i = base.length - 1; i >= 0; i--) {
          sum += parseInt(base[i], 10) * weight
          weight++
          if (weight > 9) weight = 2
        }
        const remainder = sum % 11
        const calculatedDv = remainder === 0 || remainder === 1 ? 0 : 11 - remainder
        return calculatedDv === expectedDv
      }

      function extractNfeKeysFromTextEmailCron(text) {
        if (!text || typeof text !== 'string') return []
        const foundKeys = {}
        const spacedRegex = /\b(?:\d{4}[\s-]?){10}\d{4}\b/g
        const spacedMatches = text.match(spacedRegex) || []
        for (let i = 0; i < spacedMatches.length; i++) {
          const raw = spacedMatches[i].replace(/\D/g, '')
          if (raw.length === 44) foundKeys[raw] = true
        }
        const directRegex = /\b\d{44}\b/g
        const directMatches = text.match(directRegex) || []
        for (let j = 0; j < directMatches.length; j++) {
          foundKeys[directMatches[j]] = true
        }
        const labelRegex = /CHAVE\s+(?:DE\s+)?ACESSO[^\d]{0,40}((?:\d[\s-]?){44})/gi
        let match
        while ((match = labelRegex.exec(text)) !== null) {
          if (match[1]) {
            const raw = match[1].replace(/\D/g, '')
            if (raw.length === 44) foundKeys[raw] = true
          }
        }
        return Object.keys(foundKeys)
      }

      function sendToDanfeReviewQueueEmailCron(accessKey, reason, audit) {
        const bIso = getBrasiliaIsoDate()
        const cleanReason = (reason || 'DANFE em PDF pendente de revisão').trim()
        const cleanAccessKey = (accessKey || '').trim()
        const auditObj = audit || {}

        const rastro =
          'Origem: ' +
          (auditObj.origin || 'email') +
          ' | Remetente: ' +
          (auditObj.sender || auditObj.remetente || senderEmail || 'desconhecido') +
          ' | Assunto: ' +
          (auditObj.subject || subject || 'sem_assunto') +
          ' | Arquivo: ' +
          (auditObj.fileName || 'danfe.pdf') +
          ' | Horário: ' +
          bIso +
          (cleanAccessKey ? ' | Chave: ' + cleanAccessKey : '')

        try {
          const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')
          const qRec = new Record(queueCol)
          qRec.set('access_key', cleanAccessKey)
          qRec.set('supplier_code', '')
          qRec.set('description', cleanReason)
          qRec.set('status', 'pendente')
          qRec.set('item_type', 'excecao')
          qRec.set('resolution_notes', rastro)
          $app.save(qRec)

          console.log(
            '[DANFE-PDF-QUEUE-SENT]',
            JSON.stringify({
              queueId: qRec.id,
              reason: cleanReason,
              accessKey: cleanAccessKey || null,
              status: 'pendente',
              item_type: 'excecao',
              auditTrail: auditObj,
            }),
          )
          return { queued: true, queueId: qRec.id, recordId: qRec.id }
        } catch (err) {
          console.log('[DANFE-PDF-QUEUE-ERR]', String(err))
          return { queued: false, error: String(err) }
        }
      }

      function enqueueDfeKeyDownloadEmailCron(accessKey, audit) {
        const bIso = getBrasiliaIsoDate()
        try {
          const cmdCol = $app.findCollectionByNameOrId('dfe_command_queue')
          const cmdRec = new Record(cmdCol)
          cmdRec.set('command', 'busca_por_chave')
          cmdRec.set('params', {
            access_key: accessKey,
            audit_trail: audit,
            requested_at: bIso,
          })
          cmdRec.set('status', 'pendente')
          cmdRec.set('created_by', '')
          $app.save(cmdRec)

          console.log(
            '[DANFE-PDF-COMMAND-ENQUEUED]',
            JSON.stringify({
              commandId: cmdRec.id,
              accessKey: accessKey,
              auditTrail: audit,
            }),
          )
          return { success: true, commandId: cmdRec.id }
        } catch (err) {
          console.log('[DANFE-PDF-COMMAND-ERR]', String(err))
          return { success: false, error: String(err) }
        }
      }

      function processDanfePdfInlineEmailCron(pdfBytesOrB64, audit) {
        const bIso = getBrasiliaIsoDate()
        let markdownText = ''

        try {
          const fileName = (audit && audit.fileName) || 'danfe.pdf'
          const docFile = $filesystem.fileFromBytes(pdfBytesOrB64, fileName)
          const convResult = $documents.toMarkdown({ file: docFile })
          markdownText = (convResult && convResult.markdown) || ''
        } catch (docErr) {
          console.log('[DANFE-PDF-DOC-CONVERT-ERR]', String(docErr), JSON.stringify(audit))
          const reason = 'PDF sem camada de texto — pedir XML ao fornecedor'
          const qRes = sendToDanfeReviewQueueEmailCron('', reason, audit)
          return {
            status: 'fila_revisao',
            reason: reason,
            recordId: qRes.recordId || null,
            error: String(docErr),
            auditTrail: audit,
          }
        }

        const cleanText = (markdownText || '').trim()
        if (!cleanText || cleanText.length < 30) {
          const reason = 'PDF sem camada de texto — pedir XML ao fornecedor'
          console.log(
            '[DANFE-PDF-NO-TEXT]',
            JSON.stringify({ length: cleanText.length, audit: audit }),
          )
          const qRes = sendToDanfeReviewQueueEmailCron('', reason, audit)
          return {
            status: 'fila_revisao',
            reason: reason,
            recordId: qRes.recordId || null,
            textLength: cleanText.length,
            auditTrail: audit,
          }
        }

        const candidateKeys = extractNfeKeysFromTextEmailCron(cleanText)
        if (candidateKeys.length === 0) {
          const reason =
            'PDF possui texto, mas nenhuma chave de 44 dígitos da NF-e foi localizada — verificar documento'
          console.log(
            '[DANFE-PDF-NO-KEY-FOUND]',
            JSON.stringify({ textSample: cleanText.slice(0, 200), audit: audit }),
          )
          const qRes = sendToDanfeReviewQueueEmailCron('', reason, audit)
          return {
            status: 'fila_revisao',
            reason: reason,
            recordId: qRes.recordId || null,
            auditTrail: audit,
          }
        }

        let validKey = null
        for (let k = 0; k < candidateKeys.length; k++) {
          if (validateNfeKeyDVEmailCron(candidateKeys[k])) {
            validKey = candidateKeys[k]
            break
          }
        }

        if (!validKey) {
          const candidateSample = candidateKeys[0]
          const reason =
            'Chave extraída do PDF com formato/dígito verificador inválido pela SEFAZ: ' +
            candidateSample
          console.log(
            '[DANFE-PDF-INVALID-KEY]',
            JSON.stringify({ candidates: candidateKeys, audit: audit }),
          )
          const qRes = sendToDanfeReviewQueueEmailCron(candidateSample, reason, audit)
          return {
            status: 'fila_revisao',
            reason: reason,
            recordId: qRes.recordId || null,
            candidates: candidateKeys,
            auditTrail: audit,
          }
        }

        console.log(
          '[DANFE-PDF-KEY-EXTRACTED]',
          JSON.stringify({ accessKey: validKey, audit: audit, horarioBrasilia: bIso }),
        )

        // Deduplicação 1: nfe_processed
        let existingProcessed = null
        try {
          existingProcessed = $app.findFirstRecordByFilter(
            'nfe_processed',
            "access_key = '" + validKey + "'",
          )
        } catch (_) {
          existingProcessed = null
        }

        if (existingProcessed) {
          const reason =
            'NF-e já processada anteriormente (ID: ' +
            existingProcessed.id +
            ', Chave: ' +
            validKey +
            ') — dedupe ativado'
          console.log(
            '[DANFE-PDF-DEDUPE-BLOCKED]',
            JSON.stringify({
              accessKey: validKey,
              existingId: existingProcessed.id,
              auditTrail: audit,
              horarioBrasilia: bIso,
            }),
          )
          return {
            status: 'barrado_dedupe',
            accessKey: validKey,
            existingId: existingProcessed.id,
            reason: reason,
            auditTrail: audit,
          }
        }

        // Deduplicação 2: dfe_command_queue
        let pendingCmd = null
        try {
          pendingCmd = $app.findFirstRecordByFilter(
            'dfe_command_queue',
            "command = 'busca_por_chave' && status = 'pendente' && params ~ '" + validKey + "'",
          )
        } catch (_) {
          pendingCmd = null
        }

        if (pendingCmd) {
          const reason =
            'Comando de busca por chave já está pendente na fila do worker DF-e (ID: ' +
            pendingCmd.id +
            ')'
          console.log(
            '[DANFE-PDF-DEDUPE-COMMAND-EXISTS]',
            JSON.stringify({ accessKey: validKey, cmdId: pendingCmd.id }),
          )
          return {
            status: 'barrado_dedupe',
            accessKey: validKey,
            commandId: pendingCmd.id,
            reason: reason,
            auditTrail: audit,
          }
        }

        const cmdResult = enqueueDfeKeyDownloadEmailCron(validKey, audit)
        return {
          status: 'enfileirado_dfe',
          accessKey: validKey,
          commandId: cmdResult.commandId || null,
          auditTrail: audit,
          horarioBrasilia: bIso,
        }
      }

      for (let p = 0; p < pdfAttachmentsToProcess.length; p++) {
        const pdfItem = pdfAttachmentsToProcess[p]
        const auditTrail = {
          origin: 'email',
          sender: senderEmail,
          remetente: senderName || senderEmail,
          fileName: pdfItem.file_name || 'danfe.pdf',
          gmail_message_id: msgId,
          subject: subject,
          email_date: emailDate,
        }

        try {
          let pdfRes = null
          try {
            pdfRes = processDanfePdfInlineEmailCron(pdfItem.bytes, auditTrail)
          } catch (inlineErr) {
            console.log('[NFE-EMAIL-PDF-INLINE-ERR]', String(inlineErr))
            pdfRes = null
          }

          // Blindagem: se o processador retornar nulo, o PDF NÃO pode ser descartado em silêncio.
          if (!pdfRes) {
            console.log(
              '[NFE-EMAIL-PDF-FALLBACK-REVIEW] Processador com resultado nulo para ' +
                pdfItem.file_name,
            )
            const fallbackReason =
              'Falha na extração de dados do PDF recebido por email (resultado nulo).'

            try {
              const qRes = sendToDanfeReviewQueueEmailCron('', fallbackReason, auditTrail)
              pdfRes = {
                status: 'enviado_revisao',
                recordId: qRes ? qRes.recordId : null,
                reason: fallbackReason,
                auditTrail: auditTrail,
              }
            } catch (fbqErr) {
              console.log('[NFE-EMAIL-PDF-FALLBACK-REVIEW-ERR]', String(fbqErr))
            }
          }

          console.log(
            '[NFE-EMAIL-PDF-PROCESSED]',
            JSON.stringify({
              messageId: msgId,
              fileName: pdfItem.file_name,
              result: pdfRes,
            }),
          )

          if (pdfRes && pdfRes.accessKey) {
            extractedKeys.push(pdfRes.accessKey)
          }

          pdfProcessedCount++
        } catch (pdfErr) {
          console.log('[NFE-EMAIL-PDF-PROC-ERR]', String(pdfErr))
          ingestErrors.push('Erro ao processar PDF ' + pdfItem.file_name + ': ' + String(pdfErr))

          // Blindagem em caso de erro fatal no PDF do email
          try {
            const errReason =
              'Exceção fatal no processamento do PDF de email: ' +
              (pdfErr.message || String(pdfErr))
            const qRes = sendToDanfeReviewQueueEmailCron('', errReason, auditTrail)
            pdfProcessedCount++
          } catch (fatalQueueErr) {
            console.log('[NFE-EMAIL-PDF-FATAL-QUEUE-ERR]', String(fatalQueueErr))
          }
        }
      }

      try {
        const inboxRec = existingRecord || new Record(inboxCol)
        inboxRec.set('gmail_message_id', msgId)
        inboxRec.set('gmail_thread_id', threadId)
        inboxRec.set('sender_email', senderEmail)
        inboxRec.set('sender_name', senderName)
        inboxRec.set('sender_known', senderKnown)
        inboxRec.set('subject', subject)
        inboxRec.set('email_date', emailDate)
        inboxRec.set('xml_count', xmlList.length + pdfProcessedCount)
        inboxRec.set('xml_keys', extractedKeys)
        inboxRec.set('processed_at', horarioBrasilia)

        // Correção 6: erro DEFINITIVO do conector (caixa removida, acesso revogado,
        // SkipConnectorsError: Not Found, 404) nunca vira retry — marca erro_final já na 1ª ocorrência
        const isDefinitiveIngestErr = ingestErrors.some((ie) =>
          /not found|não encontrado|invalid_grant|unauthorized|forbidden|404/i.test(ie),
        )
        if (xmlList.length > 0 || pdfProcessedCount > 0) {
          if (ingestErrors.length > 0) {
            const nextRetry = currentRetry + 1
            inboxRec.set('retry_count', nextRetry)
            inboxRec.set('status', isDefinitiveIngestErr || nextRetry >= 3 ? 'erro_final' : 'erro')
            inboxRec.set('error_detail', ingestErrors.join(' | '))
          } else {
            inboxRec.set('status', 'processado')
            inboxRec.set('error_detail', '')
          }
        } else {
          inboxRec.set('status', 'sem_xml')
        }

        $app.save(inboxRec)

        console.log(
          '[NFE-EMAIL-PROCESSED]',
          JSON.stringify({
            horarioBrasilia: horarioBrasilia,
            messageId: msgId,
            remetente: senderEmail,
            senderKnown: senderKnown,
            xmlCount: xmlList.length,
            chaves: extractedKeys,
            status: inboxRec.getString('status'),
          }),
        )
      } catch (saveInboxErr) {
        console.log('[NFE-EMAIL-INBOX-SAVE-ERR]', String(saveInboxErr))
      }
    }
  } catch (cronEx) {
    console.log(
      '[NFE-EMAIL-CRON-FAIL-ALOUD]',
      JSON.stringify({
        horarioBrasilia: horarioBrasilia,
        error: cronEx.message || String(cronEx),
      }),
    )
  }
})

// 2. Rota manual POST para disparo/teste do inbox por admins
routerAdd('POST', '/backend/v1/nfe/email-inbox/sync', (e) => {
  let headersObj = {}
  let queryObj = {}
  try {
    const reqInfo = e.requestInfo()
    headersObj = (reqInfo && reqInfo.headers) || {}
    queryObj = (reqInfo && reqInfo.query) || {}
  } catch (_) {
    headersObj = {}
    queryObj = {}
  }

  const authHeader =
    headersObj['x-dfe-token'] ||
    headersObj['X-DFe-Token'] ||
    headersObj['X-DFE-TOKEN'] ||
    headersObj['authorization'] ||
    headersObj['Authorization'] ||
    headersObj['x-api-key'] ||
    headersObj['X-Api-Key'] ||
    ''

  let token = String(authHeader).trim()
  if (token.toLowerCase().startsWith('bearer ')) {
    token = token.slice(7).trim()
  }
  if (!token) {
    const queryToken = queryObj['dfe_token'] || queryObj['dfeToken'] || queryObj['token'] || ''
    token = String(queryToken).trim()
  }

  let isAuthorized = false
  if (e.auth) {
    isAuthorized = true
  } else if (token) {
    try {
      const settingsRec = $app.findFirstRecordByFilter('settings', "id != ''")
      if (settingsRec) {
        const dfeToken = String(settingsRec.getString('dfe_worker_token') || '').trim()
        const tokenActive = settingsRec.getBool('dfe_token_active')
        if (dfeToken && tokenActive && token === dfeToken) {
          isAuthorized = true
        }
      }
    } catch (_) {}
  }

  if (!isAuthorized) {
    return e.json(401, {
      success: false,
      error: 'Autenticação necessária (login de usuário ou token de integração).',
    })
  }
  function getBrasiliaIsoDate() {
    try {
      const bDate = new Date(Date.now() - 3 * 3600 * 1000)
      return bDate.toISOString().replace('Z', '-03:00')
    } catch (_) {
      return new Date().toISOString()
    }
  }

  function cleanDigits(val) {
    if (!val) return ''
    return String(val).replace(/\D/g, '')
  }

  function extractXmlTag(xml, tag) {
    if (!xml) return ''
    const regex = new RegExp(
      '<(?:[a-zA-Z0-9]+:)?' + tag + '[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?' + tag + '>',
      'i',
    )
    const match = xml.match(regex)
    return match ? match[1].trim() : ''
  }

  function extractAllXmlTags(xml, tag) {
    if (!xml) return []
    const regex = new RegExp(
      '<(?:[a-zA-Z0-9]+:)?' + tag + '[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9]+:)?' + tag + '>',
      'gi',
    )
    const results = []
    let match
    while ((match = regex.exec(xml)) !== null) {
      results.push(match[1])
    }
    return results
  }

  function parseNfeXml(xmlString) {
    if (!xmlString || typeof xmlString !== 'string') {
      return { valid: false, error: 'Conteúdo vazio ou inválido' }
    }

    if (
      !xmlString.includes('<nfeProc') &&
      !xmlString.includes('<NFe') &&
      !xmlString.includes('<infNFe')
    ) {
      if (
        xmlString.includes('<procEventoNFe') ||
        xmlString.includes('<retEnvEvento') ||
        xmlString.includes('<infEvento')
      ) {
        return {
          valid: false,
          isEvent: true,
          error: 'XML de evento (cancelamento, carta de correção) não é NF-e',
        }
      }
      return {
        valid: false,
        error: 'Schema inválido: não é um XML de NF-e válido (PDF/DANFE ou formato desconhecido)',
      }
    }

    const infNFeBlock = extractXmlTag(xmlString, 'infNFe')
    if (!infNFeBlock) {
      return { valid: false, error: 'Tag <infNFe> não encontrada' }
    }

    let accessKey = ''
    const idMatch =
      infNFeBlock.match(/Id\s*=\s*["']NFe([0-9]{44})["']/i) ||
      xmlString.match(/<infNFe[^>]+Id\s*=\s*["']NFe([0-9]{44})["']/i)
    if (idMatch && idMatch[1]) {
      accessKey = idMatch[1]
    } else {
      const chNFe = extractXmlTag(xmlString, 'chNFe')
      if (chNFe && cleanDigits(chNFe).length === 44) {
        accessKey = cleanDigits(chNFe)
      }
    }

    const ideBlock = extractXmlTag(infNFeBlock, 'ide')
    const nfeNumber = extractXmlTag(ideBlock, 'nNF')
    const series = extractXmlTag(ideBlock, 'serie')
    const dhEmi = extractXmlTag(ideBlock, 'dhEmi') || extractXmlTag(ideBlock, 'dEmi')

    const emitBlock = extractXmlTag(infNFeBlock, 'emit')
    const emitCnpj = cleanDigits(extractXmlTag(emitBlock, 'CNPJ'))
    const emitName = extractXmlTag(emitBlock, 'xNome')
    const emitFant = extractXmlTag(emitBlock, 'xFant')
    const enderEmitBlock = extractXmlTag(emitBlock, 'enderEmit')
    const emitPhone = cleanDigits(extractXmlTag(enderEmitBlock, 'fone'))

    const destBlock = extractXmlTag(infNFeBlock, 'dest')
    const destCnpj = cleanDigits(extractXmlTag(destBlock, 'CNPJ'))
    const destName = extractXmlTag(destBlock, 'xNome')

    const protBlock = extractXmlTag(xmlString, 'protNFe')
    const cStat = extractXmlTag(protBlock || xmlString, 'cStat')
    const nProt = extractXmlTag(protBlock || xmlString, 'nProt')
    const xMotivo = extractXmlTag(protBlock || xmlString, 'xMotivo')

    const totalBlock = extractXmlTag(infNFeBlock, 'total')
    const icmsTotBlock = extractXmlTag(totalBlock, 'ICMSTot')
    const vNF = Number(extractXmlTag(icmsTotBlock, 'vNF') || 0)
    const vProd = Number(extractXmlTag(icmsTotBlock, 'vProd') || 0)

    const cobrBlock = extractXmlTag(infNFeBlock, 'cobr')
    const dupBlocks = extractAllXmlTags(cobrBlock, 'dup')
    const installments = []

    for (let i = 0; i < dupBlocks.length; i++) {
      const dup = dupBlocks[i]
      const nDup = extractXmlTag(dup, 'nDup') || String(i + 1)
      const dVenc = extractXmlTag(dup, 'dVenc')
      const vDup = Number(extractXmlTag(dup, 'vDup') || 0)
      installments.push({
        number: nDup,
        installment_number: i + 1,
        total_installments: dupBlocks.length,
        due_date: dVenc,
        amount: vDup,
      })
    }

    if (installments.length === 0 && vNF > 0) {
      installments.push({
        number: '1',
        installment_number: 1,
        total_installments: 1,
        due_date: dhEmi ? dhEmi.slice(0, 10) : getBrasiliaIsoDate().slice(0, 10),
        amount: vNF,
      })
    }

    const detBlocks = extractAllXmlTags(infNFeBlock, 'det')
    const rawItems = []

    for (let d = 0; d < detBlocks.length; d++) {
      const det = detBlocks[d]
      const prodBlock = extractXmlTag(det, 'prod')
      const cProd = extractXmlTag(prodBlock, 'cProd')
      const xProd = extractXmlTag(prodBlock, 'xProd')
      const ncm = extractXmlTag(prodBlock, 'NCM')
      const cfop = extractXmlTag(prodBlock, 'CFOP')
      const qCom = Number(
        extractXmlTag(prodBlock, 'qCom') || extractXmlTag(prodBlock, 'qTrib') || 0,
      )
      const vUnCom = Number(
        extractXmlTag(prodBlock, 'vUnCom') || extractXmlTag(prodBlock, 'vUnTrib') || 0,
      )
      const vProdItem = Number(extractXmlTag(prodBlock, 'vProd') || 0)
      const vFrete = Number(extractXmlTag(prodBlock, 'vFrete') || 0)
      const vDesc = Number(extractXmlTag(prodBlock, 'vDesc') || 0)
      const vOutro = Number(extractXmlTag(prodBlock, 'vOutro') || 0)
      const vIPI = Number(extractXmlTag(det, 'vIPI') || 0)

      const totalItemReal = vProdItem + vFrete + vOutro + vIPI - vDesc
      const unitCostReal = qCom > 0 ? totalItemReal / qCom : vUnCom

      rawItems.push({
        item_number: d + 1,
        cProd: cProd,
        xProd: xProd,
        ncm: ncm,
        cfop: cfop,
        qCom: qCom,
        vUnCom: vUnCom,
        vProd: vProdItem,
        total_item: totalItemReal,
        unit_cost: unitCostReal,
      })
    }

    return {
      valid: true,
      accessKey: accessKey,
      nfeNumber: nfeNumber,
      series: series,
      dhEmi: dhEmi,
      emitCnpj: emitCnpj,
      emitName: emitName || emitFant,
      emitPhone: emitPhone,
      destCnpj: destCnpj,
      destName: destName,
      cStat: cStat,
      nProt: nProt,
      xMotivo: xMotivo,
      totalAmount: vNF,
      itemsTotal: vProd,
      installments: installments,
      items: rawItems,
    }
  }

  function aggregateRepetitiveItems(items) {
    const map = {}
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const key = (item.cProd || '').trim().toUpperCase() + '||' + (item.cfop || '').trim()
      if (!map[key]) {
        map[key] = {
          cProd: item.cProd,
          xProd: item.xProd,
          ncm: item.ncm,
          cfop: item.cfop,
          qCom: item.qCom,
          total_item: item.total_item,
          unit_cost: item.unit_cost,
          vProd: item.vProd,
          occurrences: 1,
        }
      } else {
        map[key].qCom += item.qCom
        map[key].total_item += item.total_item
        map[key].vProd += item.vProd
        map[key].occurrences += 1
        if (map[key].qCom > 0) {
          map[key].unit_cost = map[key].total_item / map[key].qCom
        }
      }
    }

    const aggregated = []
    const keys = Object.keys(map)
    for (let k = 0; k < keys.length; k++) {
      aggregated.push(map[keys[k]])
    }
    return aggregated
  }

  function ingestNfeXml(xmlContent, meta) {
    const metaObj = meta || {}
    const senderEmail = (metaObj.sender_email || '').trim().toLowerCase()
    const senderName = (metaObj.sender_name || '').trim()
    const subject = (metaObj.subject || '').trim()
    const emailDate = (metaObj.email_date || '').trim()
    const gmailMsgId = (metaObj.gmail_message_id || '').trim()
    const senderKnown = Boolean(metaObj.sender_known)
    const brasiliaNow = getBrasiliaIsoDate()

    const parsed = parseNfeXml(xmlContent)
    if (!parsed.valid) {
      return {
        success: false,
        status: parsed.isEvent ? 'evento_ignorado' : 'erro_schema',
        error: parsed.error,
      }
    }

    const accessKey = parsed.accessKey
    if (!accessKey || accessKey.length !== 44) {
      return {
        success: false,
        status: 'erro_chave',
        error: 'Chave de acesso inválida.',
      }
    }

    // Camada Anti-duplicação 1: Dedupe prévia por chave de acesso 44 dígitos
    let existingNfe = null
    try {
      existingNfe = $app.findFirstRecordByFilter('nfe_processed', 'access_key = {:k}', {
        k: accessKey,
      })
    } catch (_) {}

    if (existingNfe) {
      return {
        success: true,
        duplicate: true,
        access_key: accessKey,
        status: existingNfe.getString('status'),
        record_id: existingNfe.id,
      }
    }

    // F4 (0.0.266/0.0.294): Helpers de emitente e fornecedor inlinados no callback (regra do JSVM)
    function inlineCleanDigitsSync(value) {
      if (!value) return ''
      return String(value).replace(/\D/g, '')
    }

    function inlineCanonicalPhoneCoreSync(rawPhone) {
      if (!rawPhone) return ''
      const digits = inlineCleanDigitsSync(rawPhone)
      if (digits.length >= 14 || digits.length < 8) return ''
      let withoutDdi = digits
      if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
        withoutDdi = digits.slice(2)
      }
      if (withoutDdi.length === 11 && withoutDdi[2] === '9') {
        return withoutDdi.slice(0, 2) + withoutDdi.slice(3)
      }
      return withoutDdi
    }

    function inlineEnsureSupplierDocumentSync(supplierRec, emitCnpj, sourceLabel) {
      if (!supplierRec || !emitCnpj) return
      try {
        const existing = $app.findRecordsByFilter(
          'customer_documents',
          'document_number = {:num}',
          '-created',
          1,
          0,
          { num: emitCnpj },
        )
        if (existing && existing.length > 0) return
        const docsCol = $app.findCollectionByNameOrId('customer_documents')
        const docRec = new Record(docsCol)
        docRec.set('customer', supplierRec.id)
        docRec.set('document_type', 'CNPJ')
        docRec.set('document_number', emitCnpj)
        docRec.set('root_cnpj', emitCnpj.slice(0, 8))
        docRec.set(
          'label',
          'Unidade (auto via NF-e' + (sourceLabel ? ' — ' + sourceLabel : '') + ')',
        )
        docRec.set('is_primary', false)
        $app.save(docRec)
        console.log(
          '[NFE-SUPPLIER-DOC-LINKED]',
          JSON.stringify({ supplierId: supplierRec.id, document: emitCnpj }),
        )
      } catch (docErr) {
        console.log('[NFE-SUPPLIER-DOC-ERR]', String(docErr))
      }
    }

    function inlineExtractEmitDataFromXmlSync(xmlString) {
      if (!xmlString || typeof xmlString !== 'string') return {}

      function extractTag(src, tagName) {
        if (!src) return ''
        const re = new RegExp('<' + tagName + '[^>]*>([\\s\\S]*?)<\\/' + tagName + '>', 'i')
        const m = src.match(re)
        return m && m[1] ? m[1].trim() : ''
      }

      const infNFeBlock = extractTag(xmlString, 'infNFe')
      const emitBlock = extractTag(infNFeBlock || xmlString, 'emit')
      if (!emitBlock) return {}

      const cnpj = inlineCleanDigitsSync(extractTag(emitBlock, 'CNPJ'))
      const name = extractTag(emitBlock, 'xNome')
      const fant = extractTag(emitBlock, 'xFant')
      const ie = extractTag(emitBlock, 'IE')

      const enderEmitBlock = extractTag(emitBlock, 'enderEmit')
      const phone = inlineCleanDigitsSync(extractTag(enderEmitBlock, 'fone'))
      const xLgr = extractTag(enderEmitBlock, 'xLgr')
      const nro = extractTag(enderEmitBlock, 'nro')
      const xBairro = extractTag(enderEmitBlock, 'xBairro')
      const xMun = extractTag(enderEmitBlock, 'xMun')
      const uf = extractTag(enderEmitBlock, 'UF')
      const cep = inlineCleanDigitsSync(extractTag(enderEmitBlock, 'CEP'))

      const addressParts = []
      if (xLgr) addressParts.push(xLgr + (nro ? ', ' + nro : ''))
      if (xBairro) addressParts.push(xBairro)
      if (xMun) addressParts.push(xMun + (uf ? ' - ' + uf : ''))
      if (cep) addressParts.push('CEP ' + cep)
      const fullAddress = addressParts.join(' - ')

      return {
        cnpj: cnpj,
        name: name || fant,
        fantasia: fant,
        ie: ie,
        phone: phone,
        xLgr: xLgr,
        nro: nro,
        xBairro: xBairro,
        xMun: xMun,
        uf: uf,
        cep: cep,
        address: fullAddress,
      }
    }

    function inlineResolveOrCreateSupplierSync(emit, sourceChannel) {
      const emitCnpj = inlineCleanDigitsSync(emit && emit.cnpj)
      const emitName = String((emit && emit.name) || '').trim()
      const emitPhone = inlineCleanDigitsSync(emit && emit.phone)
      const emitEmail = String((emit && emit.email) || '').trim()
      const emitIe = String((emit && emit.ie) || '').trim()
      const emitAddress = String((emit && emit.address) || '').trim()
      const rootCnpj = emitCnpj ? emitCnpj.slice(0, 8) : ''
      const sourceLabel = String(sourceChannel || 'xml')

      let supplier = null
      let matchedBy = ''

      if (emitCnpj) {
        try {
          const found = $app.findRecordsByFilter(
            'customers',
            'cnpj = {:cnpj} && deleted = false',
            '-created',
            1,
            0,
            { cnpj: emitCnpj },
          )
          if (found && found.length > 0) {
            supplier = found[0]
            matchedBy = 'cnpj'
          }
        } catch (_) {}
      }

      if (!supplier && emitCnpj) {
        try {
          const docs = $app.findRecordsByFilter(
            'customer_documents',
            'document_number = {:num}',
            '-created',
            1,
            0,
            { num: emitCnpj },
          )
          if (docs && docs.length > 0) {
            const custId = docs[0].getString('customer')
            if (custId) {
              try {
                supplier = $app.findRecordById('customers', custId)
                if (supplier) matchedBy = 'customer_documents'
              } catch (_) {}
            }
          }
        } catch (_) {}
      }

      if (!supplier && rootCnpj) {
        try {
          const docs = $app.findRecordsByFilter(
            'customer_documents',
            'root_cnpj = {:root}',
            '-created',
            1,
            0,
            { root: rootCnpj },
          )
          if (docs && docs.length > 0) {
            const custId = docs[0].getString('customer')
            if (custId) {
              try {
                const cust = $app.findRecordById('customers', custId)
                if (cust && !cust.getBool('deleted')) {
                  supplier = cust
                  matchedBy = 'raiz_cnpj'
                }
              } catch (_) {}
            }
          }
        } catch (_) {}
      }

      if (!supplier && emitPhone) {
        const core = inlineCanonicalPhoneCoreSync(emitPhone)
        if (core) {
          try {
            const found = $app.findRecordsByFilter(
              'customers',
              'phone ~ {:core} && deleted = false',
              '-created',
              10,
              0,
              { core: core },
            )
            for (let i = 0; i < found.length; i++) {
              if (inlineCanonicalPhoneCoreSync(found[i].getString('phone')) === core) {
                supplier = found[i]
                matchedBy = 'telefone'
                break
              }
            }
          } catch (_) {}
        }
      }

      if (!supplier && emitEmail) {
        try {
          const found = $app.findRecordsByFilter(
            'customers',
            'email = {:email} && deleted = false',
            '-created',
            1,
            0,
            { email: emitEmail },
          )
          if (found && found.length > 0) {
            supplier = found[0]
            matchedBy = 'email'
          }
        } catch (_) {}
      }

      if (!supplier && emitName && emitName.length >= 5) {
        try {
          const byName = $app.findRecordsByFilter(
            'customers',
            "customer_type = 'Fornecedor' && deleted = false && name ~ {:nm}",
            '-created',
            1,
            0,
            { nm: emitName },
          )
          if (byName && byName.length > 0) {
            supplier = byName[0]
            matchedBy = 'nome'
          }
        } catch (_) {}
      }

      if (supplier) {
        try {
          let changed = false
          if (!supplier.getString('cnpj') && emitCnpj) {
            supplier.set('cnpj', emitCnpj)
            changed = true
          }
          if (!supplier.getString('company') && emitName) {
            supplier.set('company', emitName)
            changed = true
          }
          if (!supplier.getString('type')) {
            supplier.set('type', 'PJ')
            changed = true
          }
          if (emitCnpj && supplier.getString('customer_type') !== 'Fornecedor') {
            supplier.set('customer_type', 'Fornecedor')
            changed = true
          }
          if (changed) $app.save(supplier)
        } catch (_) {}
        inlineEnsureSupplierDocumentSync(supplier, emitCnpj, sourceLabel)
        return {
          supplier: supplier,
          created: false,
          matchedBy: matchedBy,
          pendingRegistration: false,
        }
      }

      const phoneToSave = emitPhone || '0000000000'

      try {
        const custCol = $app.findCollectionByNameOrId('customers')
        const newSupp = new Record(custCol)
        newSupp.set('name', emitName || 'Fornecedor CNPJ ' + emitCnpj)
        newSupp.set('company', emitName || '')
        newSupp.set('cnpj', emitCnpj)
        newSupp.set('phone', phoneToSave)
        if (emitEmail) newSupp.set('email', emitEmail)
        newSupp.set('type', 'PJ')
        newSupp.set('customer_type', 'Fornecedor')
        newSupp.set('source', 'nfe_' + sourceLabel)

        const notesParts = [
          'Fornecedor cadastrado automaticamente via ingestão de NF-e (' + sourceLabel + ').',
        ]
        if (emitIe) notesParts.push('IE: ' + emitIe)
        if (emitAddress) notesParts.push('Endereço: ' + emitAddress)
        newSupp.set('notes', notesParts.join(' | '))

        $app.save(newSupp)
        inlineEnsureSupplierDocumentSync(newSupp, emitCnpj, sourceLabel)
        console.log(
          '[NFE-SUPPLIER-AUTO-CREATED]',
          JSON.stringify({
            supplierId: newSupp.id,
            cnpj: emitCnpj,
            nome: emitName,
            origem: sourceLabel,
            hasPhone: Boolean(emitPhone),
            horarioBrasilia: new Date(Date.now() - 3 * 3600 * 1000)
              .toISOString()
              .replace('T', ' ')
              .slice(0, 19),
          }),
        )
        return { supplier: newSupp, created: true, matchedBy: '', pendingRegistration: false }
      } catch (suppErr) {
        console.log('[NFE-SUPPLIER-CREATE-ERR]', String(suppErr))
        return { supplier: null, created: false, matchedBy: '', pendingRegistration: true }
      }
    }

    // F4 (0.0.266): Auto-cadastro / Dedupe do fornecedor via XML
    const emitData = inlineExtractEmitDataFromXmlSync(xmlContent)
    if (!emitData.cnpj && parsed.emitCnpj) emitData.cnpj = parsed.emitCnpj
    if (!emitData.name && parsed.emitName) emitData.name = parsed.emitName
    if (!emitData.phone && parsed.emitPhone) emitData.phone = parsed.emitPhone
    if (senderEmail) emitData.email = senderEmail

    const resolvedSupplier = inlineResolveOrCreateSupplierSync(emitData, 'email_inbox_sync')
    const supplierRec = resolvedSupplier ? resolvedSupplier.supplier : null

    // Leitura de configurações
    let companyCnpj = ''
    let nfeEmailAutoLaunchActive = true
    let familyMargins = {}
    try {
      const s = $app.findFirstRecordByFilter('settings', "id != ''")
      if (s) {
        companyCnpj = cleanDigits(s.getString('company_cnpj') || '')
        const valFlag = s.get('nfe_email_auto_launch')
        if (typeof valFlag === 'boolean') {
          nfeEmailAutoLaunchActive = valFlag
        }
        try {
          const rawM = s.get('family_margins')
          if (typeof rawM === 'object' && rawM !== null) familyMargins = rawM
          else if (typeof rawM === 'string' && rawM.trim()) familyMargins = JSON.parse(rawM)
        } catch (_) {}
      }
    } catch (_) {}

    const guardReasons = []

    // 1. Destinatário = CNPJ da empresa
    if (!companyCnpj || companyCnpj.length !== 14) {
      guardReasons.push(
        'GUARDA DE CEGUEIRA: CNPJ da empresa não configurado no painel de Configurações.',
      )
    } else if (!parsed.destCnpj || parsed.destCnpj !== companyCnpj) {
      guardReasons.push(
        'Destinatário (' +
          (parsed.destCnpj || 'vazio') +
          ') não coincide com o CNPJ da empresa (' +
          companyCnpj +
          '). Nota de terceiro encaminhada para revisão.',
      )
    }

    // 2. F4: Fornecedor resolvido via motor de dedupe / auto-cadastro
    // Remetente desconhecido NÃO é mais retido se tiver fornecedor cadastrado ou resolvido.
    if (!supplierRec) {
      guardReasons.push(
        'Fornecedor não identificado: XML sem CNPJ do emitente legível para auto-cadastro no CRM.',
      )
    }

    // 3. Status autorizada
    if (!parsed.cStat || !parsed.nProt) {
      guardReasons.push('NF-e sem protocolo de autorização (<protNFe> / <nProt> ausente).')
    } else if (parsed.cStat !== '100' && parsed.cStat !== '150') {
      guardReasons.push(
        'NF-e não autorizada (cStat=' +
          parsed.cStat +
          ' - ' +
          (parsed.xMotivo || 'Cancelada/Inutilizada/Denegada') +
          ').',
      )
    }

    // 4. CFOP compra direta (Regra Contábil Validada)
    // F4: Natureza do fornecedor lida do atributo supplier_nature
    const ACCEPTED_ORIGIN_CFOPS = ['5102', '6102', '5405', '6403', '6405', '1102', '2102']
    const ST_CFOPS = ['5405', '6403', '6405']

    function computeSuggestedEntryCfop(originCfop, declaredDestiny) {
      const oCfop = String(originCfop || '').trim()
      const isInterstate = oCfop.startsWith('6') || oCfop.startsWith('2')
      const hasSt = ST_CFOPS.includes(oCfop)

      if (declaredDestiny === 'insumo_consumo') {
        return isInterstate ? '2556' : '1556'
      }
      if (declaredDestiny === 'insumo_producao') {
        return isInterstate ? '2101' : '1101'
      }
      if (declaredDestiny === 'revenda') {
        if (hasSt) {
          return isInterstate ? '2403' : '1403'
        }
        return isInterstate ? '2102' : '1102'
      }
      if (hasSt) {
        return isInterstate ? '2403' : '1403'
      }
      return isInterstate ? '2102' : '1102'
    }

    let hasStAlert = false
    const supplierNatureDefault =
      supplierRec && supplierRec.getString('supplier_nature')
        ? supplierRec.getString('supplier_nature')
        : ''

    for (let c = 0; c < parsed.items.length; c++) {
      const itCfop = String(parsed.items[c].cfop || '').trim()
      if (!ACCEPTED_ORIGIN_CFOPS.includes(itCfop)) {
        guardReasons.push(
          'CFOP não padrão para compra direta (' +
            itCfop +
            '). Devolução, ajuste ou transferência requer revisão manual.',
        )
        break
      }
      if (ST_CFOPS.includes(itCfop)) {
        hasStAlert = true
      }
    }

    for (let c = 0; c < parsed.items.length; c++) {
      const it = parsed.items[c]
      const originCfop = String(it.cfop || '').trim()
      const itemDestiny = supplierNatureDefault || 'classificacao_pendente'
      const suggestedEntryCfop = computeSuggestedEntryCfop(originCfop, itemDestiny)
      it.cfop_origem = originCfop
      it.cfop_entrada_sugerido = suggestedEntryCfop
      it.destino_declarado = itemDestiny
      it.has_st = ST_CFOPS.includes(originCfop)
    }

    // 5. Totais batendo
    let sumItems = 0
    for (let s = 0; s < parsed.items.length; s++) {
      sumItems += parsed.items[s].vProd
    }
    const diff = Math.abs(sumItems - parsed.itemsTotal)
    if (diff > 0.05 && parsed.itemsTotal > 0) {
      guardReasons.push(
        'Inconsistência de totais: soma dos itens (' +
          sumItems.toFixed(2) +
          ') difere do total de produtos da nota (' +
          parsed.itemsTotal.toFixed(2) +
          ').',
      )
    }

    let isException = false
    let exceptionReason = ''

    if (guardReasons.length > 0) {
      isException = true
      exceptionReason = guardReasons.join(' | ')
    } else if (!nfeEmailAutoLaunchActive) {
      isException = true
      exceptionReason =
        'Lançamento automático de NF-e por email desativado (nfe_email_auto_launch = false).'
    }

    let emailTrail =
      'Origem: email | De: ' +
      (senderEmail || senderName || 'Desconhecido') +
      ' | Assunto: ' +
      (subject || 'Sem assunto') +
      ' | Data do email: ' +
      (emailDate || brasiliaNow)
    if (!senderKnown) {
      emailTrail +=
        ' | ALERTA: Remetente não consta como fornecedor/contato conhecido do CRM — verifique a origem do XML.'
    }

    const aggregatedItems = aggregateRepetitiveItems(parsed.items)

    const nfeCol = $app.findCollectionByNameOrId('nfe_processed')
    const nfeRec = new Record(nfeCol)
    nfeRec.set('access_key', accessKey)
    nfeRec.set('nfe_number', parsed.nfeNumber || '')
    nfeRec.set('series', parsed.series || '')
    if (parsed.dhEmi) {
      nfeRec.set('issue_date', parsed.dhEmi.slice(0, 10))
    }
    nfeRec.set('supplier_cnpj', parsed.emitCnpj || '')
    nfeRec.set('supplier_name', parsed.emitName || '')
    if (supplierRec) {
      nfeRec.set('supplier', supplierRec.id)
    }
    nfeRec.set('total_amount', parsed.totalAmount || 0)
    nfeRec.set('items_count', aggregatedItems.length)
    nfeRec.set('dest_cnpj', parsed.destCnpj || '')
    nfeRec.set('c_stat', parsed.cStat || '')
    nfeRec.set('prot_nfe', parsed.nProt || '')
    nfeRec.set('source_channel', 'email')
    nfeRec.set('raw_items', aggregatedItems)
    nfeRec.set('xml_payload', xmlContent || '')
    nfeRec.set('notes', emailTrail)

    if (isException) {
      nfeRec.set('status', 'erro')
      nfeRec.set('exception_reason', exceptionReason)
      nfeRec.set('matched_items_count', 0)
      nfeRec.set('pending_items_count', aggregatedItems.length)
      nfeRec.set('souis_stock_status', 'nao_aplicavel')
      $app.save(nfeRec)

      const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')
      const qRec = new Record(queueCol)
      qRec.set('nfe', nfeRec.id)
      qRec.set('access_key', accessKey)
      qRec.set('supplier_code', '')
      qRec.set('description', 'Nota recebida por email retida em revisão: ' + exceptionReason)
      qRec.set('status', 'pendente')
      qRec.set('item_type', 'excecao')
      qRec.set('resolution_notes', emailTrail)
      $app.save(qRec)

      console.log(
        '[NFE-EMAIL-REVIEW-QUEUED]',
        JSON.stringify({
          horarioBrasilia: brasiliaNow,
          accessKey: accessKey,
          nfeNumber: parsed.nfeNumber,
          totalAmount: parsed.totalAmount,
          senderKnown: senderKnown,
          senderEmail: senderEmail,
          messageId: gmailMsgId,
          nfeId: nfeRec.id,
          reason: exceptionReason,
        }),
      )

      return {
        success: true,
        access_key: accessKey,
        nfe_number: parsed.nfeNumber,
        nfe_id: nfeRec.id,
        sender_known: senderKnown,
        status: 'fila_revisao',
        reason: exceptionReason,
      }
    }

    // Lançamento Automático em Contas a Pagar
    let payablesCreated = 0
    try {
      const apCol = $app.findCollectionByNameOrId('accounts_payable')
      let catNfeId = ''
      try {
        const catNfe = $app.findFirstRecordByFilter(
          'financial_categories',
          "name ~ 'Fornecedores' && type = 'despesa'",
        )
        if (catNfe) catNfeId = catNfe.id
      } catch (_) {}

      for (let p = 0; p < parsed.installments.length; p++) {
        const inst = parsed.installments[p]
        const apRec = new Record(apCol)
        apRec.set(
          'description',
          'NF-e ' +
            (parsed.nfeNumber ? '#' + parsed.nfeNumber : '') +
            ' - ' +
            (parsed.emitName || 'Fornecedor') +
            ' (' +
            inst.installment_number +
            '/' +
            inst.total_installments +
            ')',
        )
        if (catNfeId) apRec.set('category', catNfeId)
        if (supplierRec) apRec.set('supplier', supplierRec.id)
        apRec.set('supplier_name', parsed.emitName || '')
        apRec.set('amount', inst.amount)
        apRec.set('due_date', inst.due_date ? inst.due_date.slice(0, 10) : brasiliaNow.slice(0, 10))
        apRec.set('status', 'pendente')
        apRec.set('origin', 'email')
        apRec.set('nfe_access_key', accessKey)
        apRec.set('nfe_record', nfeRec.id)
        apRec.set('installment_number', inst.installment_number)
        apRec.set('total_installments', inst.total_installments)
        apRec.set('payment_method', 'boleto')
        let apEmailNotesSync =
          'Gerado automaticamente via NF-e recebida por email. Chave: ' +
          accessKey +
          ' | Remetente: ' +
          (senderEmail || senderName || 'Desconhecido') +
          ' | Assunto: ' +
          (subject || 'Sem assunto') +
          ' | Data do email: ' +
          (emailDate || brasiliaNow) +
          ' | Emissão NF: ' +
          (parsed.dhEmi || 'N/A') +
          ' | Registro: ' +
          brasiliaNow
        if (hasStAlert) {
          apEmailNotesSync +=
            ' | ALERTA ICMS-ST: Nota com itens em Substituição Tributária (ST). Conferir destaque do ICMS-ST.'
        }
        apRec.set('notes', apEmailNotesSync)
        $app.save(apRec)
        payablesCreated++

        console.log(
          '[NFE-EMAIL-AUTO-LAUNCH]',
          JSON.stringify({
            accessKey: accessKey,
            horarioBrasilia: brasiliaNow,
            origem: 'email',
            payableId: apRec.id,
            parcela: inst.installment_number + '/' + inst.total_installments,
            valor: inst.amount,
            fornecedor: parsed.emitName,
            fornecedorCnpj: parsed.emitCnpj,
            vencimento: inst.due_date ? inst.due_date.slice(0, 10) : brasiliaNow.slice(0, 10),
          }),
        )
      }
    } catch (apErr) {
      console.log('[NFE-EMAIL-PAYABLES-ERR]', String(apErr))
    }

    // Matching em Camadas e Pauta de Preços
    let matchedCount = 0
    let pendingCount = 0
    const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')

    for (let i = 0; i < aggregatedItems.length; i++) {
      const item = aggregatedItems[i]
      const supplierCode = String(item.cProd || '').trim()
      const desc = String(item.xProd || '').trim()
      let matchedProduct = null

      if (parsed.emitCnpj && supplierCode) {
        try {
          const learned = $app.findRecordsByFilter(
            'nfe_product_mappings',
            'supplier_cnpj = {:cnpj} && supplier_code = {:code}',
            '-created',
            1,
            0,
            { cnpj: parsed.emitCnpj, code: supplierCode },
          )
          if (learned && learned.length > 0) {
            const prodId = learned[0].getString('product')
            if (prodId) {
              matchedProduct = $app.findRecordById('products', prodId)
            }
          }
        } catch (_) {}
      }

      if (!matchedProduct && supplierCode) {
        try {
          const foundByReduced = $app.findRecordsByFilter(
            'products',
            'reduced_code = {:rcode} && is_active = true',
            'created',
            5,
            0,
            { rcode: supplierCode },
          )
          if (foundByReduced && foundByReduced.length === 1) {
            matchedProduct = foundByReduced[0]
          }
        } catch (_) {}
      }

      if (matchedProduct) {
        matchedCount++
        const sku = matchedProduct.getString('sku')
        const curProductPrice = Number(matchedProduct.get('price')) || 0
        const curProductCost = Number(matchedProduct.get('cost')) || 0
        const unitCost = Number(item.unit_cost) || 0
        const familyName = matchedProduct.getString('sou_family') || ''

        if (unitCost > 0) {
          matchedProduct.set('cost', unitCost)
          $app.save(matchedProduct)
          console.log(
            '[STOCK-IN]',
            JSON.stringify({
              sku: sku,
              origem: 'email',
              custoAnterior: curProductCost,
              custoRealGravado: unitCost,
              nfAccessKey: accessKey,
              horarioBrasilia: brasiliaNow,
            }),
          )
        }

        const marginFactor = Number(familyMargins[familyName] || familyMargins['default'] || 0)
        let suggestedPrice = 0
        if (marginFactor > 0 && unitCost > 0) {
          suggestedPrice = Number((unitCost * marginFactor).toFixed(2))
          if (suggestedPrice < unitCost) suggestedPrice = unitCost
        }

        const isSouisPriceZero = curProductPrice <= 0

        const qRec = new Record(queueCol)
        qRec.set('nfe', nfeRec.id)
        qRec.set('access_key', accessKey)
        qRec.set('product', matchedProduct.id)
        qRec.set('sku', sku)
        qRec.set('supplier_code', supplierCode)
        qRec.set('description', desc)
        qRec.set('ncm', item.ncm || '')
        qRec.set('quantity', item.qCom || 0)
        qRec.set('unit_cost', unitCost)
        qRec.set('suggested_sell_price', suggestedPrice)
        qRec.set('family', familyName)
        qRec.set('margin_factor', marginFactor)
        qRec.set(
          'price_source_payload',
          isSouisPriceZero
            ? 'SOU.IS view preco=0/vazio (elegível para lançamento de preço CRM)'
            : 'SOU.IS tem preco existente: ' + curProductPrice,
        )
        qRec.set('status', 'pendente')
        qRec.set('item_type', isSouisPriceZero ? 'preco_sugerido' : 'ajuste_preco_existente')
        qRec.set('raw_item_data', item)
        $app.save(qRec)
      } else {
        pendingCount++
        const qRec = new Record(queueCol)
        qRec.set('nfe', nfeRec.id)
        qRec.set('access_key', accessKey)
        qRec.set('supplier_code', supplierCode)
        qRec.set('description', desc)
        qRec.set('ncm', item.ncm || '')
        qRec.set('quantity', item.qCom || 0)
        qRec.set('unit_cost', item.unit_cost || 0)
        qRec.set('suggested_sell_price', 0)
        qRec.set('status', 'pendente')
        qRec.set('item_type', 'reconciliacao_item')
        qRec.set('raw_item_data', item)
        $app.save(qRec)
      }
    }

    nfeRec.set('matched_items_count', matchedCount)
    nfeRec.set('pending_items_count', pendingCount)
    nfeRec.set('status', pendingCount > 0 ? 'pendente_reconciliacao' : 'processada')
    nfeRec.set('souis_stock_status', 'pendente')
    if (hasStAlert) {
      const prevNotesSync = nfeRec.getString('notes') || ''
      const stWarningSync =
        '[ALERTA ICMS-ST] Nota possui itens com CFOP de Substituição Tributária (ST). Conferir destaque do ICMS-ST.'
      nfeRec.set('notes', prevNotesSync ? prevNotesSync + ' | ' + stWarningSync : stWarningSync)
    }
    $app.save(nfeRec)

    console.log(
      '[NFE-EMAIL-AUTO-LAUNCHED-SUCCESS]',
      JSON.stringify({
        horarioBrasilia: brasiliaNow,
        accessKey: accessKey,
        nfeNumber: parsed.nfeNumber,
        totalAmount: parsed.totalAmount,
        payablesCreated: payablesCreated,
        matchedItems: matchedCount,
        pendingItems: pendingCount,
        status: nfeRec.getString('status'),
      }),
    )

    return {
      success: true,
      access_key: accessKey,
      nfe_number: parsed.nfeNumber,
      nfe_id: nfeRec.id,
      sender_known: senderKnown,
      status: nfeRec.getString('status'),
      payables_count: payablesCreated,
    }
  }

  function extractXmlsFromBody(text) {
    if (!text || typeof text !== 'string') return []
    const xmls = []
    const markers = ['<nfeProc', '<NFe', '<infNFe']
    for (let i = 0; i < markers.length; i++) {
      const marker = markers[i]
      const idx = text.indexOf(marker)
      if (idx !== -1) {
        const closeTag = marker === '<infNFe' ? '</infNFe>' : marker.replace('<', '</') + '>'
        const closeIdx = text.lastIndexOf(closeTag)
        if (closeIdx !== -1 && closeIdx > idx) {
          const potential = text.substring(idx, closeIdx + closeTag.length)
          if (potential.length > 100) {
            xmls.push(potential)
            break
          }
        } else {
          const potential = text.substring(idx)
          if (potential.includes('</') && potential.length > 100) {
            xmls.push(potential)
            break
          }
        }
      }
    }
    return xmls
  }

  function decodeBase64ToUtf8(input) {
    if (!input || typeof input !== 'string') return ''
    let str = input.trim()
    if (str.startsWith('data:')) {
      const commaIdx = str.indexOf(',')
      if (commaIdx !== -1) str = str.substring(commaIdx + 1).trim()
    }
    let cleanB64 = str
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .replace(/[\r\n\s]/g, '')
    while (cleanB64.length % 4 !== 0) cleanB64 += '='

    // Tentativa 1: Buffer se disponível no runtime
    if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
      try {
        const buf = Buffer.from(cleanB64, 'base64')
        const txt = buf.toString('utf-8')
        if (txt) return txt
      } catch (_) {}
    }

    // Tentativa 2: atob nativo se disponível
    if (typeof atob === 'function') {
      try {
        const binary = atob(cleanB64)
        if (typeof decodeURIComponent === 'function') {
          try {
            const bytesArr = []
            for (let i = 0; i < binary.length; i++) {
              const hex = binary.charCodeAt(i).toString(16)
              bytesArr.push('%' + (hex.length === 1 ? '0' + hex : hex))
            }
            return decodeURIComponent(bytesArr.join(''))
          } catch (_) {
            return binary
          }
        }
        return binary
      } catch (_) {}
    }

    // Tentativa 3: Decodificador Base64 puro em JS compatível com Goja / ES5
    try {
      const b64Chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
      const stripped = cleanB64.replace(/=/g, '')
      const len = stripped.length
      const bytes = []
      let i = 0
      while (i < len) {
        const c0 = b64Chars.indexOf(stripped.charAt(i++))
        const c1 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : 0
        const c2 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : -1
        const c3 = i < len ? b64Chars.indexOf(stripped.charAt(i++)) : -1
        if (c0 === -1 || c1 === -1) break
        const b0 = (c0 << 2) | (c1 >> 4)
        bytes.push(b0)
        if (c2 !== -1) {
          const b1 = ((c1 & 15) << 4) | (c2 >> 2)
          bytes.push(b1)
          if (c3 !== -1) {
            const b2 = ((c2 & 3) << 6) | c3
            bytes.push(b2)
          }
        }
      }

      // Decodificar bytes UTF-8 para string JS
      let outStr = ''
      let bIdx = 0
      const totalBytes = bytes.length
      while (bIdx < totalBytes) {
        const b = bytes[bIdx++]
        if (b < 128) {
          outStr += String.fromCharCode(b)
        } else if (b > 191 && b < 224 && bIdx < totalBytes) {
          const b2 = bytes[bIdx++]
          outStr += String.fromCharCode(((b & 31) << 6) | (b2 & 63))
        } else if (b > 223 && b < 240 && bIdx + 1 < totalBytes) {
          const b2 = bytes[bIdx++]
          const b3 = bytes[bIdx++]
          outStr += String.fromCharCode(((b & 15) << 12) | ((b2 & 63) << 6) | (b3 & 63))
        } else if (b > 239 && b < 248 && bIdx + 2 < totalBytes) {
          const b2 = bytes[bIdx++]
          const b3 = bytes[bIdx++]
          const b4 = bytes[bIdx++]
          let codePoint = ((b & 7) << 18) | ((b2 & 63) << 12) | ((b3 & 63) << 6) | (b4 & 63)
          codePoint -= 0x10000
          outStr += String.fromCharCode(0xd800 + (codePoint >> 10), 0xdc00 + (codePoint & 0x3ff))
        } else {
          outStr += String.fromCharCode(b)
        }
      }
      return outStr
    } catch (_) {
      return ''
    }
  }

  const horarioBrasilia = getBrasiliaIsoDate()

  if (typeof $connectors === 'undefined' || typeof $connectors.executeAsOwner !== 'function') {
    return e.json(503, {
      success: false,
      error: 'Conectores não disponíveis ou desabilitados.',
      horarioBrasilia: horarioBrasilia,
    })
  }

  let fetchRes = null
  try {
    fetchRes = $connectors.executeAsOwner('GMAIL_FETCH_EMAILS', {
      query: 'filename:xml OR "xml" OR "nfe" OR "danfe" OR "faturamento"',
      max_results: 20,
      include_payload: true,
      verbose: true,
    })
  } catch (connErr) {
    // Correção 6 (rota manual): nunca engolir o erro do conector — log completo antes de responder
    console.log(
      '[NFE-EMAIL-FETCH-ERR]',
      JSON.stringify({
        horarioBrasilia: horarioBrasilia,
        origem: 'rota_manual_sync',
        error: String(connErr),
        definitivo: /not found|não encontrado|invalid_grant|unauthorized|forbidden|404/i.test(
          String(connErr),
        ),
      }),
    )
    return e.json(502, {
      success: false,
      error: String(connErr),
      horarioBrasilia: horarioBrasilia,
    })
  }

  if (!fetchRes || !fetchRes.successful) {
    return e.json(502, {
      success: false,
      error: 'Falha ou resposta sem sucesso do conector Gmail em modo owner.',
      horarioBrasilia: horarioBrasilia,
    })
  }

  const rawData = fetchRes.data || {}
  let messages = []
  if (Array.isArray(rawData)) {
    messages = rawData
  } else if (Array.isArray(rawData.messages)) {
    messages = rawData.messages
  } else if (Array.isArray(rawData.emails)) {
    messages = rawData.emails
  } else if (rawData.data && Array.isArray(rawData.data.messages)) {
    messages = rawData.data.messages
  }

  let processedCount = 0
  const inboxCol = $app.findCollectionByNameOrId('nfe_email_inbox')

  for (let m = 0; m < messages.length; m++) {
    const msg = messages[m] || {}
    const msgId = String(msg.id || msg.message_id || msg.messageId || '').trim()
    const threadId = String(msg.thread_id || msg.threadId || '').trim()

    if (!msgId) continue

    let existingRecord = null
    try {
      existingRecord = $app.findFirstRecordByFilter(
        'nfe_email_inbox',
        'gmail_message_id = {:mid}',
        { mid: msgId },
      )
    } catch (_) {}

    // Regra de dedupe: pular mensagem já registrada em nfe_email_inbox com status 'processado', 'sem_xml' ou 'erro_final'
    // Para mensagens com status 'erro', permitir no máximo 3 tentativas (retry_count >= 3 marca 'erro_final' e nunca mais reprocessa)
    let syncCurrentRetry = 0
    if (existingRecord) {
      const recStatus = existingRecord.getString('status')
      if (recStatus === 'processado' || recStatus === 'sem_xml' || recStatus === 'erro_final') {
        continue
      }
      if (recStatus === 'erro') {
        syncCurrentRetry = Number(existingRecord.get('retry_count')) || 1
        if (syncCurrentRetry >= 3) {
          try {
            existingRecord.set('status', 'erro_final')
            existingRecord.set('processed_at', horarioBrasilia)
            $app.save(existingRecord)
          } catch (_) {}
          continue
        }
      }
    }

    let senderRaw = ''
    let senderEmail = ''
    let senderName = ''
    let subject = ''
    let emailDate = ''

    if (msg.payload && Array.isArray(msg.payload.headers)) {
      const headers = msg.payload.headers
      for (let h = 0; h < headers.length; h++) {
        const name = (headers[h].name || '').toLowerCase()
        const val = headers[h].value || ''
        if (name === 'from') senderRaw = val
        else if (name === 'subject') subject = val
        else if (name === 'date') emailDate = val
      }
    } else {
      senderRaw = msg.sender || msg.from || ''
      subject = msg.subject || ''
      emailDate = msg.date || msg.internalDate || ''
    }

    if (senderRaw) {
      const match = senderRaw.match(/<([^>]+)>/)
      if (match) {
        senderEmail = match[1].toLowerCase().trim()
        senderName = senderRaw
          .replace(/<[^>]+>/, '')
          .replace(/["']/g, '')
          .trim()
      } else {
        senderEmail = senderRaw.toLowerCase().trim()
        senderName = senderRaw.trim()
      }
    }

    let senderKnown = false
    if (senderEmail) {
      try {
        const knownCusts = $app.findRecordsByFilter(
          'customers',
          'email = {:email} && deleted = false',
          '-created',
          1,
          0,
          { email: senderEmail },
        )
        if (knownCusts && knownCusts.length > 0) {
          senderKnown = true
        }
      } catch (_) {}
    }

    const xmlList = []
    const attachmentsToFetch = []
    const pdfAttachmentsToProcess = []

    function searchParts(parts) {
      if (!Array.isArray(parts)) return
      for (let p = 0; p < parts.length; p++) {
        const part = parts[p]
        if (!part || typeof part !== 'object') continue
        const rawFn = part.filename || part.file_name || ''
        const fn = rawFn.toLowerCase()
        const mime = (part.mimeType || part.mime_type || '').toLowerCase()
        const bodyObj = part.body || {}

        if (fn.endsWith('.xml') || mime.includes('xml')) {
          if (bodyObj.data && typeof bodyObj.data === 'string') {
            try {
              const textContent = decodeBase64ToUtf8(bodyObj.data)
              if (
                textContent &&
                (textContent.includes('<nfeProc') ||
                  textContent.includes('<NFe') ||
                  textContent.includes('<infNFe'))
              ) {
                xmlList.push(textContent)
              }
            } catch (decErr) {
              console.log('[NFE-EMAIL-B64-DEC-ERR]', String(decErr))
            }
          } else if (bodyObj.attachmentId || part.attachment_id || part.attachmentId) {
            const attIdFound = bodyObj.attachmentId || part.attachment_id || part.attachmentId
            let alreadyInList = false
            for (let k = 0; k < attachmentsToFetch.length; k++) {
              if (attachmentsToFetch[k].attachment_id === attIdFound) {
                alreadyInList = true
                break
              }
            }
            if (!alreadyInList) {
              attachmentsToFetch.push({
                attachment_id: attIdFound,
                file_name: rawFn || 'nfe.xml',
              })
            }
          }
        } else if (fn.endsWith('.pdf') || mime.includes('pdf')) {
          if (bodyObj.data && typeof bodyObj.data === 'string') {
            try {
              const pdfBytes = decodeBase64ToBytes(bodyObj.data)
              if (pdfBytes && pdfBytes.length > 0) {
                pdfAttachmentsToProcess.push({
                  bytes: pdfBytes,
                  file_name: rawFn || 'danfe.pdf',
                })
              }
            } catch (bErr) {
              console.log('[NFE-EMAIL-PDF-B64-ERR]', String(bErr))
            }
          } else if (bodyObj.attachmentId || part.attachment_id || part.attachmentId) {
            const attIdFound = bodyObj.attachmentId || part.attachment_id || part.attachmentId
            let alreadyInList = false
            for (let k = 0; k < attachmentsToFetch.length; k++) {
              if (attachmentsToFetch[k].attachment_id === attIdFound) {
                alreadyInList = true
                break
              }
            }
            if (!alreadyInList) {
              attachmentsToFetch.push({
                attachment_id: attIdFound,
                file_name: rawFn || 'danfe.pdf',
                is_pdf: true,
              })
            }
          }
        }

        if (part.parts && Array.isArray(part.parts)) {
          searchParts(part.parts)
        }
      }
    }

    if (msg.payload) {
      if (msg.payload.parts && Array.isArray(msg.payload.parts)) {
        searchParts(msg.payload.parts)
      }
      const topRawFn = msg.payload.filename || msg.payload.file_name || ''
      const topFn = topRawFn.toLowerCase()
      const topMime = (msg.payload.mimeType || msg.payload.mime_type || '').toLowerCase()
      if (topFn.endsWith('.xml') || topMime.includes('xml')) {
        const topBody = msg.payload.body || {}
        if (topBody.attachmentId) {
          attachmentsToFetch.push({
            attachment_id: topBody.attachmentId,
            file_name: topRawFn || 'nfe.xml',
          })
        }
      } else if (topFn.endsWith('.pdf') || topMime.includes('pdf')) {
        const topBody = msg.payload.body || {}
        if (topBody.attachmentId) {
          attachmentsToFetch.push({
            attachment_id: topBody.attachmentId,
            file_name: topRawFn || 'danfe.pdf',
            is_pdf: true,
          })
        }
      }
    }

    if (Array.isArray(msg.attachmentList)) {
      for (let al = 0; al < msg.attachmentList.length; al++) {
        const att = msg.attachmentList[al] || {}
        const rawFn = att.filename || att.file_name || att.name || ''
        const fn = rawFn.toLowerCase()
        const attId = att.attachmentId || att.attachment_id || att.id
        if (fn.endsWith('.xml') || fn.includes('xml')) {
          if (att.content || att.data) {
            try {
              const textContent = decodeBase64ToUtf8(att.content || att.data)
              if (
                textContent &&
                (textContent.includes('<nfeProc') ||
                  textContent.includes('<NFe') ||
                  textContent.includes('<infNFe'))
              ) {
                xmlList.push(textContent)
              }
            } catch (_) {}
          } else if (attId) {
            let alreadyInList = false
            for (let k = 0; k < attachmentsToFetch.length; k++) {
              if (attachmentsToFetch[k].attachment_id === attId) {
                alreadyInList = true
                break
              }
            }
            if (!alreadyInList) {
              attachmentsToFetch.push({
                attachment_id: attId,
                file_name: rawFn || 'nfe.xml',
              })
            }
          }
        } else if (fn.endsWith('.pdf') || fn.includes('pdf')) {
          if (att.content || att.data) {
            try {
              const pdfBytes = decodeBase64ToBytes(att.content || att.data)
              if (pdfBytes && pdfBytes.length > 0) {
                pdfAttachmentsToProcess.push({
                  bytes: pdfBytes,
                  file_name: rawFn || 'danfe.pdf',
                })
              }
            } catch (_) {}
          } else if (attId) {
            let alreadyInList = false
            for (let k = 0; k < attachmentsToFetch.length; k++) {
              if (attachmentsToFetch[k].attachment_id === attId) {
                alreadyInList = true
                break
              }
            }
            if (!alreadyInList) {
              attachmentsToFetch.push({
                attachment_id: attId,
                file_name: rawFn || 'danfe.pdf',
                is_pdf: true,
              })
            }
          }
        }
      }
    }

    if (Array.isArray(msg.attachments)) {
      for (let a = 0; a < msg.attachments.length; a++) {
        const att = msg.attachments[a] || {}
        const rawFn = att.filename || att.file_name || att.name || ''
        const fn = rawFn.toLowerCase()
        const attId = att.attachmentId || att.attachment_id || att.id
        if (fn.endsWith('.xml') || fn.includes('xml')) {
          if (att.content || att.data) {
            try {
              const textContent = decodeBase64ToUtf8(att.content || att.data)
              if (
                textContent &&
                (textContent.includes('<nfeProc') ||
                  textContent.includes('<NFe') ||
                  textContent.includes('<infNFe'))
              ) {
                xmlList.push(textContent)
              }
            } catch (_) {}
          } else if (attId) {
            let alreadyInList = false
            for (let k = 0; k < attachmentsToFetch.length; k++) {
              if (attachmentsToFetch[k].attachment_id === attId) {
                alreadyInList = true
                break
              }
            }
            if (!alreadyInList) {
              attachmentsToFetch.push({
                attachment_id: attId,
                file_name: rawFn || 'nfe.xml',
              })
            }
          }
        } else if (fn.endsWith('.pdf') || fn.includes('pdf')) {
          if (att.content || att.data) {
            try {
              const pdfBytes = decodeBase64ToBytes(att.content || att.data)
              if (pdfBytes && pdfBytes.length > 0) {
                pdfAttachmentsToProcess.push({
                  bytes: pdfBytes,
                  file_name: rawFn || 'danfe.pdf',
                })
              }
            } catch (_) {}
          } else if (attId) {
            let alreadyInList = false
            for (let k = 0; k < attachmentsToFetch.length; k++) {
              if (attachmentsToFetch[k].attachment_id === attId) {
                alreadyInList = true
                break
              }
            }
            if (!alreadyInList) {
              attachmentsToFetch.push({
                attachment_id: attId,
                file_name: rawFn || 'danfe.pdf',
                is_pdf: true,
              })
            }
          }
        }
      }
    }

    for (let f = 0; f < attachmentsToFetch.length; f++) {
      const attInfo = attachmentsToFetch[f]
      try {
        const attRes = $connectors.executeAsOwner('GMAIL_GET_ATTACHMENT', {
          message_id: msgId,
          attachment_id: attInfo.attachment_id,
          file_name: attInfo.file_name,
        })
        if (attRes && attRes.successful && attRes.data) {
          let rawAttData = ''
          let downloadUrl = ''

          if (typeof attRes.data === 'string') {
            rawAttData = attRes.data
          } else if (attRes.data && typeof attRes.data === 'object') {
            const fileObj = attRes.data.file || {}
            downloadUrl =
              fileObj.s3url ||
              fileObj.url ||
              fileObj.download_url ||
              attRes.data.s3url ||
              attRes.data.url ||
              attRes.data.download_url ||
              ''

            rawAttData =
              attRes.data.data ||
              attRes.data.content ||
              attRes.data.body ||
              (attRes.data.response &&
                (attRes.data.response.data || attRes.data.response.content)) ||
              ''
          }

          if (!rawAttData && downloadUrl) {
            try {
              const dlHttp = $http.send({
                url: downloadUrl,
                method: 'GET',
                timeout: 30,
              })
              if (dlHttp && dlHttp.statusCode >= 200 && dlHttp.statusCode < 300) {
                rawAttData = dlHttp.raw || ''
              }
            } catch (dlErr) {
              console.log('[NFE-EMAIL-ATTACH-DOWNLOAD-ERR]', String(dlErr))
            }
          }

          if (rawAttData) {
            const rawStr = String(rawAttData).trim()
            if (attInfo.is_pdf) {
              const pdfBytes = decodeBase64ToBytes(rawStr)
              if (pdfBytes && pdfBytes.length > 0) {
                pdfAttachmentsToProcess.push({
                  bytes: pdfBytes,
                  file_name: attInfo.file_name || 'danfe.pdf',
                })
              }
            } else {
              let textContent = ''
              if (
                rawStr.includes('<nfeProc') ||
                rawStr.includes('<NFe') ||
                rawStr.includes('<infNFe')
              ) {
                textContent = rawStr
              } else {
                textContent = decodeBase64ToUtf8(rawStr)
              }
              if (
                textContent &&
                (textContent.includes('<nfeProc') ||
                  textContent.includes('<NFe') ||
                  textContent.includes('<infNFe'))
              ) {
                xmlList.push(textContent)
              }
            }
          }
        }
      } catch (attErr) {
        console.log('[NFE-EMAIL-ATTACH-FETCH-ERR]', String(attErr))
      }
    }

    const bodySnippet = msg.snippet || msg.body || msg.text || ''
    if (xmlList.length === 0 && bodySnippet) {
      const foundInBody = extractXmlsFromBody(bodySnippet)
      for (let b = 0; b < foundInBody.length; b++) {
        xmlList.push(foundInBody[b])
      }
    }

    const extractedKeys = []
    const ingestErrors = []
    const metaPayload = {
      sender_email: senderEmail,
      sender_name: senderName,
      subject: subject,
      email_date: emailDate,
      gmail_message_id: msgId,
      sender_known: senderKnown,
    }

    for (let x = 0; x < xmlList.length; x++) {
      try {
        const res = ingestNfeXml(xmlList[x], metaPayload)
        if (res.access_key) extractedKeys.push(res.access_key)
        if (res.sender_known) senderKnown = true
        if (!res.success && res.error) ingestErrors.push(res.error)
      } catch (inEx) {
        ingestErrors.push(String(inEx))
      }
    }

    // PROCESSAMENTO DE DANFES EM PDF ANEXADAS NO EMAIL
    let pdfProcessedCount = 0

    function validateNfeKeyDVEmailManual(key44) {
      if (!key44 || typeof key44 !== 'string') return false
      const clean = key44.replace(/\D/g, '')
      if (clean.length !== 44) return false
      const base = clean.slice(0, 43)
      const expectedDv = parseInt(clean.slice(43), 10)
      let sum = 0
      let weight = 2
      for (let i = base.length - 1; i >= 0; i--) {
        sum += parseInt(base[i], 10) * weight
        weight++
        if (weight > 9) weight = 2
      }
      const remainder = sum % 11
      const calculatedDv = remainder === 0 || remainder === 1 ? 0 : 11 - remainder
      return calculatedDv === expectedDv
    }

    function extractNfeKeysFromTextEmailManual(text) {
      if (!text || typeof text !== 'string') return []
      const foundKeys = {}
      const spacedRegex = /\b(?:\d{4}[\s-]?){10}\d{4}\b/g
      const spacedMatches = text.match(spacedRegex) || []
      for (let i = 0; i < spacedMatches.length; i++) {
        const raw = spacedMatches[i].replace(/\D/g, '')
        if (raw.length === 44) foundKeys[raw] = true
      }
      const directRegex = /\b\d{44}\b/g
      const directMatches = text.match(directRegex) || []
      for (let j = 0; j < directMatches.length; j++) {
        foundKeys[directMatches[j]] = true
      }
      const labelRegex = /CHAVE\s+(?:DE\s+)?ACESSO[^\d]{0,40}((?:\d[\s-]?){44})/gi
      let match
      while ((match = labelRegex.exec(text)) !== null) {
        if (match[1]) {
          const raw = match[1].replace(/\D/g, '')
          if (raw.length === 44) foundKeys[raw] = true
        }
      }
      return Object.keys(foundKeys)
    }

    function sendToDanfeReviewQueueEmailManual(accessKey, reason, audit) {
      const bIso = getBrasiliaIsoDate()
      const cleanReason = (reason || 'DANFE em PDF pendente de revisão').trim()
      const cleanAccessKey = (accessKey || '').trim()
      const auditObj = audit || {}

      const rastro =
        'Origem: ' +
        (auditObj.origin || 'email') +
        ' | Remetente: ' +
        (auditObj.sender || auditObj.remetente || senderEmail || 'desconhecido') +
        ' | Assunto: ' +
        (auditObj.subject || subject || 'sem_assunto') +
        ' | Arquivo: ' +
        (auditObj.fileName || 'danfe.pdf') +
        ' | Horário: ' +
        bIso +
        (cleanAccessKey ? ' | Chave: ' + cleanAccessKey : '')

      try {
        const queueCol = $app.findCollectionByNameOrId('nfe_price_queue')
        const qRec = new Record(queueCol)
        qRec.set('access_key', cleanAccessKey)
        qRec.set('supplier_code', '')
        qRec.set('description', cleanReason)
        qRec.set('status', 'pendente')
        qRec.set('item_type', 'excecao')
        qRec.set('resolution_notes', rastro)
        $app.save(qRec)

        console.log(
          '[DANFE-PDF-QUEUE-SENT]',
          JSON.stringify({
            queueId: qRec.id,
            reason: cleanReason,
            accessKey: cleanAccessKey || null,
            status: 'pendente',
            item_type: 'excecao',
            auditTrail: auditObj,
          }),
        )
        return { queued: true, queueId: qRec.id, recordId: qRec.id }
      } catch (err) {
        console.log('[DANFE-PDF-QUEUE-ERR]', String(err))
        return { queued: false, error: String(err) }
      }
    }

    function enqueueDfeKeyDownloadEmailManual(accessKey, audit) {
      const bIso = getBrasiliaIsoDate()
      try {
        const cmdCol = $app.findCollectionByNameOrId('dfe_command_queue')
        const cmdRec = new Record(cmdCol)
        cmdRec.set('command', 'busca_por_chave')
        cmdRec.set('params', {
          access_key: accessKey,
          audit_trail: audit,
          requested_at: bIso,
        })
        cmdRec.set('status', 'pendente')
        cmdRec.set('created_by', '')
        $app.save(cmdRec)

        console.log(
          '[DANFE-PDF-COMMAND-ENQUEUED]',
          JSON.stringify({
            commandId: cmdRec.id,
            accessKey: accessKey,
            auditTrail: audit,
          }),
        )
        return { success: true, commandId: cmdRec.id }
      } catch (err) {
        console.log('[DANFE-PDF-COMMAND-ERR]', String(err))
        return { success: false, error: String(err) }
      }
    }

    function processDanfePdfInlineEmailManual(pdfBytesOrB64, audit) {
      const bIso = getBrasiliaIsoDate()
      let markdownText = ''

      try {
        const fileName = (audit && audit.fileName) || 'danfe.pdf'
        const docFile = $filesystem.fileFromBytes(pdfBytesOrB64, fileName)
        const convResult = $documents.toMarkdown({ file: docFile })
        markdownText = (convResult && convResult.markdown) || ''
      } catch (docErr) {
        console.log('[DANFE-PDF-DOC-CONVERT-ERR]', String(docErr), JSON.stringify(audit))
        const reason = 'PDF sem camada de texto — pedir XML ao fornecedor'
        const qRes = sendToDanfeReviewQueueEmailManual('', reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          error: String(docErr),
          auditTrail: audit,
        }
      }

      const cleanText = (markdownText || '').trim()
      if (!cleanText || cleanText.length < 30) {
        const reason = 'PDF sem camada de texto — pedir XML ao fornecedor'
        console.log(
          '[DANFE-PDF-NO-TEXT]',
          JSON.stringify({ length: cleanText.length, audit: audit }),
        )
        const qRes = sendToDanfeReviewQueueEmailManual('', reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          textLength: cleanText.length,
          auditTrail: audit,
        }
      }

      const candidateKeys = extractNfeKeysFromTextEmailManual(cleanText)
      if (candidateKeys.length === 0) {
        const reason =
          'PDF possui texto, mas nenhuma chave de 44 dígitos da NF-e foi localizada — verificar documento'
        console.log(
          '[DANFE-PDF-NO-KEY-FOUND]',
          JSON.stringify({ textSample: cleanText.slice(0, 200), audit: audit }),
        )
        const qRes = sendToDanfeReviewQueueEmailManual('', reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          auditTrail: audit,
        }
      }

      let validKey = null
      for (let k = 0; k < candidateKeys.length; k++) {
        if (validateNfeKeyDVEmailManual(candidateKeys[k])) {
          validKey = candidateKeys[k]
          break
        }
      }

      if (!validKey) {
        const candidateSample = candidateKeys[0]
        const reason =
          'Chave extraída do PDF com formato/dígito verificador inválido pela SEFAZ: ' +
          candidateSample
        console.log(
          '[DANFE-PDF-INVALID-KEY]',
          JSON.stringify({ candidates: candidateKeys, audit: audit }),
        )
        const qRes = sendToDanfeReviewQueueEmailManual(candidateSample, reason, audit)
        return {
          status: 'fila_revisao',
          reason: reason,
          recordId: qRes.recordId || null,
          candidates: candidateKeys,
          auditTrail: audit,
        }
      }

      console.log(
        '[DANFE-PDF-KEY-EXTRACTED]',
        JSON.stringify({ accessKey: validKey, audit: audit, horarioBrasilia: bIso }),
      )

      // Deduplicação 1: nfe_processed
      let existingProcessed = null
      try {
        existingProcessed = $app.findFirstRecordByFilter(
          'nfe_processed',
          "access_key = '" + validKey + "'",
        )
      } catch (_) {
        existingProcessed = null
      }

      if (existingProcessed) {
        const reason =
          'NF-e já processada anteriormente (ID: ' +
          existingProcessed.id +
          ', Chave: ' +
          validKey +
          ') — dedupe ativado'
        console.log(
          '[DANFE-PDF-DEDUPE-BLOCKED]',
          JSON.stringify({
            accessKey: validKey,
            existingId: existingProcessed.id,
            auditTrail: audit,
            horarioBrasilia: bIso,
          }),
        )
        return {
          status: 'barrado_dedupe',
          accessKey: validKey,
          existingId: existingProcessed.id,
          reason: reason,
          auditTrail: audit,
        }
      }

      // Deduplicação 2: dfe_command_queue
      let pendingCmd = null
      try {
        pendingCmd = $app.findFirstRecordByFilter(
          'dfe_command_queue',
          "command = 'busca_por_chave' && status = 'pendente' && params ~ '" + validKey + "'",
        )
      } catch (_) {
        pendingCmd = null
      }

      if (pendingCmd) {
        const reason =
          'Comando de busca por chave já está pendente na fila do worker DF-e (ID: ' +
          pendingCmd.id +
          ')'
        console.log(
          '[DANFE-PDF-DEDUPE-COMMAND-EXISTS]',
          JSON.stringify({ accessKey: validKey, cmdId: pendingCmd.id }),
        )
        return {
          status: 'barrado_dedupe',
          accessKey: validKey,
          commandId: pendingCmd.id,
          reason: reason,
          auditTrail: audit,
        }
      }

      const cmdResult = enqueueDfeKeyDownloadEmailManual(validKey, audit)
      return {
        status: 'enfileirado_dfe',
        accessKey: validKey,
        commandId: cmdResult.commandId || null,
        auditTrail: audit,
        horarioBrasilia: bIso,
      }
    }

    for (let p = 0; p < pdfAttachmentsToProcess.length; p++) {
      const pdfItem = pdfAttachmentsToProcess[p]
      const auditTrail = {
        origin: 'email',
        sender: senderEmail,
        remetente: senderName || senderEmail,
        fileName: pdfItem.file_name || 'danfe.pdf',
        gmail_message_id: msgId,
        subject: subject,
        email_date: emailDate,
      }

      try {
        let pdfRes = null
        try {
          pdfRes = processDanfePdfInlineEmailManual(pdfItem.bytes, auditTrail)
        } catch (inlineErr) {
          console.log('[NFE-EMAIL-PDF-INLINE-ERR]', String(inlineErr))
          pdfRes = null
        }

        // Blindagem: se o processador retornar nulo, o PDF NÃO pode ser descartado em silêncio.
        if (!pdfRes) {
          console.log(
            '[NFE-EMAIL-PDF-FALLBACK-REVIEW] Processador com resultado nulo para ' +
              pdfItem.file_name,
          )
          const fallbackReason =
            'Falha na extração de dados do PDF recebido por email (resultado nulo).'

          try {
            const qRes = sendToDanfeReviewQueueEmailManual('', fallbackReason, auditTrail)
            pdfRes = {
              status: 'enviado_revisao',
              recordId: qRes ? qRes.recordId : null,
              reason: fallbackReason,
              auditTrail: auditTrail,
            }
          } catch (fbqErr) {
            console.log('[NFE-EMAIL-PDF-FALLBACK-REVIEW-ERR]', String(fbqErr))
          }
        }

        console.log(
          '[NFE-EMAIL-PDF-PROCESSED]',
          JSON.stringify({
            messageId: msgId,
            fileName: pdfItem.file_name,
            result: pdfRes,
          }),
        )

        if (pdfRes && pdfRes.accessKey) {
          extractedKeys.push(pdfRes.accessKey)
        }

        pdfProcessedCount++
      } catch (pdfErr) {
        console.log('[NFE-EMAIL-PDF-PROC-ERR]', String(pdfErr))
        ingestErrors.push('Erro ao processar PDF ' + pdfItem.file_name + ': ' + String(pdfErr))

        // Blindagem em caso de erro fatal no PDF do email
        try {
          const errReason =
            'Exceção fatal no processamento do PDF de email: ' + (pdfErr.message || String(pdfErr))
          const qRes = sendToDanfeReviewQueueEmailManual('', errReason, auditTrail)
          pdfProcessedCount++
        } catch (fatalQueueErr) {
          console.log('[NFE-EMAIL-PDF-FATAL-QUEUE-ERR]', String(fatalQueueErr))
        }
      }
    }

    try {
      const inboxRec = existingRecord || new Record(inboxCol)
      inboxRec.set('gmail_message_id', msgId)
      inboxRec.set('gmail_thread_id', threadId)
      inboxRec.set('sender_email', senderEmail)
      inboxRec.set('sender_name', senderName)
      inboxRec.set('sender_known', senderKnown)
      inboxRec.set('subject', subject)
      inboxRec.set('email_date', emailDate)
      inboxRec.set('xml_count', xmlList.length + pdfProcessedCount)
      inboxRec.set('xml_keys', extractedKeys)
      inboxRec.set('processed_at', horarioBrasilia)

      // Correção 6: erro DEFINITIVO do conector (caixa removida, acesso revogado,
      // SkipConnectorsError: Not Found, 404) nunca vira retry — marca erro_final já na 1ª ocorrência
      const isDefinitiveIngestErr = ingestErrors.some((ie) =>
        /not found|não encontrado|invalid_grant|unauthorized|forbidden|404/i.test(ie),
      )
      if (xmlList.length > 0 || pdfProcessedCount > 0) {
        if (ingestErrors.length > 0) {
          const nextRetry = currentRetry + 1
          inboxRec.set('retry_count', nextRetry)
          inboxRec.set('status', isDefinitiveIngestErr || nextRetry >= 3 ? 'erro_final' : 'erro')
          inboxRec.set('error_detail', ingestErrors.join(' | '))
        } else {
          inboxRec.set('status', 'processado')
          inboxRec.set('error_detail', '')
        }
      } else {
        inboxRec.set('status', 'sem_xml')
      }
      $app.save(inboxRec)
      processedCount++
    } catch (saveInboxErr) {
      console.log('[NFE-EMAIL-INBOX-SAVE-ERR]', String(saveInboxErr))
    }
  }

  return e.json(200, {
    success: true,
    horarioBrasilia: horarioBrasilia,
    messagesFound: messages.length,
    messagesProcessed: processedCount,
  })
})
