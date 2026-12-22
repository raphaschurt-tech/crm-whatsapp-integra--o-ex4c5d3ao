// Hook de bloqueio de duplicidade em customers (clientes e fornecedores)
// FASE 2: Unificado com o motor anti-duplicidade
// Regras:
// 1. Fornecedor e Cliente PJ: dedupe por CNPJ normalizado.
// 2. Cliente PF: dedupe por CPF se houver; senão por TELEFONE NORMALIZADO (DDI+DDD canônico).
// 3. Ao editar, o próprio registro não conta como duplicado.
// 4. Registros deleted = true são ignorados na validação de salvamento ativo.
// IMPORTANTE: Todas as funções auxiliares são declaradas inline dentro de cada callback (PocketBase JSVM scoping rule)

onRecordCreateRequest((e) => {
  const record = e.record
  if (record.getBool('deleted')) return e.next()
  // CORRECAO 21/11: CNPJ, CPF e telefone passam a ser unicos em TODA a base,
  // independente do tipo (cliente/fornecedor). Mesma entidade = um registro so,
  // com os dois papeis. Antes, o mesmo CNPJ entrava como cliente E fornecedor.

  function cleanDigits(val) {
    if (!val) return ''
    return String(val).replace(/\D/g, '')
  }

  function getCorePhoneKey(raw, defaultDdd) {
    if (!raw) return ''
    const ddd = defaultDdd || '11'
    const s = String(raw).trim()
    if (s.toLowerCase().indexOf('@lid') !== -1) return ''
    const digits = cleanDigits(s)
    if (!digits || digits.length < 8) return ''

    let canonical = digits
    if (canonical.length === 8) {
      canonical = '55' + ddd + canonical
    } else if (canonical.length === 10 && canonical.indexOf('55') !== 0) {
      canonical = '55' + canonical
    } else if (canonical.length === 9) {
      canonical = '55' + ddd + canonical
    } else if (canonical.length === 11 && canonical.indexOf('55') !== 0) {
      canonical = '55' + canonical
    }

    let withoutDdi = canonical
    if (canonical.indexOf('55') === 0 && canonical.length >= 12) {
      withoutDdi = canonical.slice(2)
    }

    if (withoutDdi.length === 11 && withoutDdi[2] === '9') {
      return withoutDdi.slice(0, 2) + withoutDdi.slice(3)
    }
    if (withoutDdi.length === 10) {
      return withoutDdi
    }
    return withoutDdi
  }

  function getGroupType(customerType) {
    const t = (customerType || '').toLowerCase()
    if (t === 'fornecedor' || t === 'ambos') return 'fornecedor'
    return 'cliente'
  }

  const rawPhone = record.getString('phone')
  const phoneCore = getCorePhoneKey(rawPhone)
  const cleanCpf = cleanDigits(record.getString('cpf'))
  const cleanCnpj = cleanDigits(record.getString('cnpj'))
  const targetGroupType = getGroupType(record.getString('customer_type'))
  const entityLabel = targetGroupType === 'fornecedor' ? 'fornecedor' : 'cliente'

  // Consulta direcionada (antes carregava todos os clientes ativos a cada save):
  // traz so os cadastros que podem colidir por CNPJ, CPF ou telefone. As regras
  // de comparacao exata continuam no loop abaixo, sem mudanca.
  const SEM_VALOR = '#sem-valor#'
  const extrasCore = String(record.getString('phones_extra') || '')
    .split(';')
    .map(function (x) {
      return getCorePhoneKey(x)
    })
    .filter(function (x) {
      return Boolean(x)
    })
  // Os 8 ultimos digitos do nucleo do telefone aparecem em qualquer variacao
  // (com/sem DDI 55, com/sem o 9 do celular), entao casam com phones_all.
  const cauda = function (core) {
    return core ? core.slice(-8) : SEM_VALOR
  }
  const cnpjBusca = cleanCnpj.length === 14 ? cleanCnpj : SEM_VALOR
  const cnpjFmt =
    cleanCnpj.length === 14
      ? cleanCnpj.slice(0, 2) +
        '.' +
        cleanCnpj.slice(2, 5) +
        '.' +
        cleanCnpj.slice(5, 8) +
        '/' +
        cleanCnpj.slice(8, 12) +
        '-' +
        cleanCnpj.slice(12)
      : SEM_VALOR
  const cpfBusca = cleanCpf.length === 11 ? cleanCpf : SEM_VALOR
  const cpfFmt =
    cleanCpf.length === 11
      ? cleanCpf.slice(0, 3) +
        '.' +
        cleanCpf.slice(3, 6) +
        '.' +
        cleanCpf.slice(6, 9) +
        '-' +
        cleanCpf.slice(9)
      : SEM_VALOR
  const tBusca = Date.now()
  const allActive = $app.findRecordsByFilter(
    'customers',
    'deleted = false && id != {:atual} && (cnpj = {:cnpj} || cnpj = {:cnpjFmt} || cpf = {:cpf} || cpf = {:cpfFmt} || phone ~ {:t1} || whatsapp_phone ~ {:t1} || phones_extra ~ {:t1} || phones_all ~ {:t1} || phones_all ~ {:t2} || phones_all ~ {:t3} || phones_all ~ {:t4} || phones_all ~ {:t5})',
    'created',
    50,
    0,
    {
      atual: record.id,
      cnpj: cnpjBusca,
      cnpjFmt: cnpjFmt,
      cpf: cpfBusca,
      cpfFmt: cpfFmt,
      t1: cauda(phoneCore),
      t2: cauda(extrasCore[0]),
      t3: cauda(extrasCore[1]),
      t4: cauda(extrasCore[2]),
      t5: cauda(extrasCore[3]),
    },
  )
  console.log(
    '[DUP-GUARD] candidatos=' + allActive.length + ' ms_consulta=' + (Date.now() - tBusca),
  )

  for (let i = 0; i < allActive.length; i++) {
    const existing = allActive[i]

    const existingName = existing.getString('name') || 'Sem Nome'
    const existingCustomerType = existing.getString('customer_type') || 'Cliente'

    // 1. Validar CNPJ exato (unico em toda a base)
    if (cleanCnpj && cleanCnpj.length === 14) {
      const existingCnpj = cleanDigits(existing.getString('cnpj'))
      if (existingCnpj && existingCnpj === cleanCnpj) {
        throw new BadRequestError(
          `Já existe um cadastro com este CNPJ: ${existingName} (${existingCustomerType}) [id:${existing.id}]. Se for a mesma pessoa, edite o cadastro e marque também como ${entityLabel}.`,
        )
      }
    }

    // 2. Validar CPF exato (unico em toda a base)
    if (cleanCpf && cleanCpf.length === 11) {
      const existingCpf = cleanDigits(existing.getString('cpf'))
      if (existingCpf && existingCpf === cleanCpf) {
        throw new BadRequestError(
          `Já existe um cadastro com este CPF: ${existingName} (${existingCustomerType}) [id:${existing.id}]. Se for a mesma pessoa, edite o cadastro e marque também como ${entityLabel}.`,
        )
      }
    }

    // 3. Validar telefone normalizado.
    // REGRA DO DONO (21/11): mesmo telefone é duplicata SÓ quando o documento
    // não separa as duas pessoas. Telefone igual com CNPJ/CPF DIFERENTE é
    // permitido — costuma ser duas empresas do mesmo dono ou familiares.
    // Telefone também pode ser compartilhado entre um contato do WhatsApp e o
    // cadastro oficial do ERP: a fusão é feita por PATCH no cadastro oficial,
    // que é o mesmo registro e não constitui duplicata.
    if (phoneCore) {
      const existingPhoneCore = getCorePhoneKey(existing.getString('phone'))
      const existingWaCore = getCorePhoneKey(existing.getString('whatsapp_phone'))
      const bateuTelefone = Boolean(
        (existingPhoneCore && existingPhoneCore === phoneCore) ||
        (existingWaCore && existingWaCore === phoneCore),
      )
      if (bateuTelefone) {
        const existingDoc =
          cleanDigits(existing.getString('cnpj')) || cleanDigits(existing.getString('cpf'))
        const meuDoc = cleanCnpj || cleanCpf
        // Caso Thales/Pietro Schurt (26/11): mae ou pai cadastra o filho com o
        // MESMO celular da familia. O existente (Pietro) nao tem CPF e o novo tem
        // CPF proprio — sao pessoas diferentes. Se EU tenho documento e o existente
        // nao tem, nao e duplicata: e outra pessoa usando o telefone da casa.
        const docsConflitam = Boolean(meuDoc && (!existingDoc || existingDoc !== meuDoc))
        // Se EU tenho o codigo do ERP, este registro e o cadastro oficial:
        // assume o numero em vez de ser barrado por um contato de WhatsApp.
        const euSouOficial = Boolean(record.getString('souis_code'))
        // Se o registro ja tem codigo do ERP, este numero veio junto com o
        // cadastro oficial — nao e duplicata, e o mesmo cliente.
        if (!docsConflitam && !euSouOficial) {
          throw new BadRequestError(
            `Já existe um cadastro com este telefone: ${existingName} (${existingCustomerType}) [id:${existing.id}]. Se for a mesma pessoa, edite o cadastro e marque também como ${entityLabel}.`,
          )
        }
      }
    }

    // 4. Números extras (phones_extra): um mesmo numero nao pode estar em
    // dois clientes diferentes. Só bloqueia quando o documento separa.
    const meusExtras = String(record.getString('phones_extra') || '')
      .split(';')
      .map(function (x) {
        return getCorePhoneKey(x)
      })
      .filter(function (x) {
        return Boolean(x)
      })
    for (let j = 0; j < meusExtras.length; j++) {
      const alvoExtra = meusExtras[j]
      const exExtra = String(existing.getString('phones_extra') || '')
        .split(';')
        .map(function (x) {
          return getCorePhoneKey(x)
        })
      for (let k = 0; k < exExtra.length; k++) {
        if (exExtra[k] && exExtra[k] === alvoExtra) {
          const existingDoc =
            cleanDigits(existing.getString('cnpj')) || cleanDigits(existing.getString('cpf'))
          const meuDoc = cleanCnpj || cleanCpf
          const conflitam = Boolean(existingDoc && meuDoc && existingDoc !== meuDoc)
          if (!conflitam) {
            throw new BadRequestError(
              `O número ${alvoExtra} já está em outro cadastro: ${existingName} [id:${existing.id}]`,
            )
          }
        }
      }
    }
  }

  return e.next()
}, 'customers')

onRecordUpdateRequest((e) => {
  const record = e.record
  if (record.getBool('deleted')) return e.next()

  function cleanDigits(val) {
    if (!val) return ''
    return String(val).replace(/\D/g, '')
  }

  function getCorePhoneKey(raw, defaultDdd) {
    if (!raw) return ''
    const ddd = defaultDdd || '11'
    const s = String(raw).trim()
    if (s.toLowerCase().indexOf('@lid') !== -1) return ''
    const digits = cleanDigits(s)
    if (!digits || digits.length < 8) return ''

    let canonical = digits
    if (canonical.length === 8) {
      canonical = '55' + ddd + canonical
    } else if (canonical.length === 10 && canonical.indexOf('55') !== 0) {
      canonical = '55' + canonical
    } else if (canonical.length === 9) {
      canonical = '55' + ddd + canonical
    } else if (canonical.length === 11 && canonical.indexOf('55') !== 0) {
      canonical = '55' + canonical
    }

    let withoutDdi = canonical
    if (canonical.indexOf('55') === 0 && canonical.length >= 12) {
      withoutDdi = canonical.slice(2)
    }

    if (withoutDdi.length === 11 && withoutDdi[2] === '9') {
      return withoutDdi.slice(0, 2) + withoutDdi.slice(3)
    }
    if (withoutDdi.length === 10) {
      return withoutDdi
    }
    return withoutDdi
  }

  function getGroupType(customerType) {
    const t = (customerType || '').toLowerCase()
    if (t === 'fornecedor' || t === 'ambos') return 'fornecedor'
    return 'cliente'
  }

  const currentId = record.id
  const rawPhone = record.getString('phone')
  const phoneCore = getCorePhoneKey(rawPhone)
  const cleanCpf = cleanDigits(record.getString('cpf'))
  const cleanCnpj = cleanDigits(record.getString('cnpj'))
  const targetGroupType = getGroupType(record.getString('customer_type'))
  const entityLabel = targetGroupType === 'fornecedor' ? 'fornecedor' : 'cliente'

  // Consulta direcionada (antes carregava todos os clientes ativos a cada save):
  // traz so os cadastros que podem colidir por CNPJ, CPF ou telefone. As regras
  // de comparacao exata continuam no loop abaixo, sem mudanca.
  const SEM_VALOR = '#sem-valor#'
  const cauda = function (core) {
    return core ? core.slice(-8) : SEM_VALOR
  }
  const cnpjBusca = cleanCnpj.length === 14 ? cleanCnpj : SEM_VALOR
  const cnpjFmt =
    cleanCnpj.length === 14
      ? cleanCnpj.slice(0, 2) +
        '.' +
        cleanCnpj.slice(2, 5) +
        '.' +
        cleanCnpj.slice(5, 8) +
        '/' +
        cleanCnpj.slice(8, 12) +
        '-' +
        cleanCnpj.slice(12)
      : SEM_VALOR
  const cpfBusca = cleanCpf.length === 11 ? cleanCpf : SEM_VALOR
  const cpfFmt =
    cleanCpf.length === 11
      ? cleanCpf.slice(0, 3) +
        '.' +
        cleanCpf.slice(3, 6) +
        '.' +
        cleanCpf.slice(6, 9) +
        '-' +
        cleanCpf.slice(9)
      : SEM_VALOR
  const extrasCore = String(record.getString('phones_extra') || '')
    .split(';')
    .map(function (x) {
      return getCorePhoneKey(x)
    })
    .filter(function (x) {
      return Boolean(x)
    })
  const tBusca = Date.now()
  const allActive = $app.findRecordsByFilter(
    'customers',
    'deleted = false && id != {:atual} && (cnpj = {:cnpj} || cnpj = {:cnpjFmt} || cpf = {:cpf} || cpf = {:cpfFmt} || phone ~ {:t1} || whatsapp_phone ~ {:t1} || phones_extra ~ {:t1} || phones_all ~ {:t1} || phones_all ~ {:t2} || phones_all ~ {:t3} || phones_all ~ {:t4} || phones_all ~ {:t5})',
    'created',
    50,
    0,
    {
      atual: currentId,
      cnpj: cnpjBusca,
      cnpjFmt: cnpjFmt,
      cpf: cpfBusca,
      cpfFmt: cpfFmt,
      t1: cauda(phoneCore),
      t2: cauda(extrasCore[0]),
      t3: cauda(extrasCore[1]),
      t4: cauda(extrasCore[2]),
      t5: cauda(extrasCore[3]),
    },
  )
  console.log(
    '[DUP-GUARD] candidatos=' + allActive.length + ' ms_consulta=' + (Date.now() - tBusca),
  )

  for (let i = 0; i < allActive.length; i++) {
    const existing = allActive[i]
    if (existing.id === currentId) continue

    const existingName = existing.getString('name') || 'Sem Nome'
    const existingCustomerType = existing.getString('customer_type') || 'Cliente'

    // 1. Validar CNPJ (unico em toda a base)
    if (cleanCnpj && cleanCnpj.length === 14) {
      const existingCnpj = cleanDigits(existing.getString('cnpj'))
      if (existingCnpj && existingCnpj === cleanCnpj) {
        throw new BadRequestError(
          `Já existe um cadastro com este CNPJ: ${existingName} (${existingCustomerType}) [id:${existing.id}]`,
        )
      }
    }

    // 2. Validar CPF (unico em toda a base)
    if (cleanCpf && cleanCpf.length === 11) {
      const existingCpf = cleanDigits(existing.getString('cpf'))
      if (existingCpf && existingCpf === cleanCpf) {
        throw new BadRequestError(
          `Já existe um cadastro com este CPF: ${existingName} (${existingCustomerType}) [id:${existing.id}]`,
        )
      }
    }

    // 3. Validar telefone. Mesmo telefone só bloqueia quando o documento
    // não separa as pessoas (regra do dono, 21/11).
    // O cadastro oficial do ERP (com souis_code) pode assumir um número que
    // já pertence a um contato de WhatsApp — é fusão do mesmo cliente.
    if (phoneCore) {
      const existingPhoneCore = getCorePhoneKey(existing.getString('phone'))
      const existingWaCore = getCorePhoneKey(existing.getString('whatsapp_phone'))
      const bateuTelefone = Boolean(
        (existingPhoneCore && existingPhoneCore === phoneCore) ||
        (existingWaCore && existingWaCore === phoneCore),
      )
      if (bateuTelefone) {
        const existingDoc =
          cleanDigits(existing.getString('cnpj')) || cleanDigits(existing.getString('cpf'))
        const meuDoc = cleanCnpj || cleanCpf
        const docsConflitam = Boolean(existingDoc && meuDoc && existingDoc !== meuDoc)
        const euSouOficial = Boolean(record.getString('souis_code'))
        if (!docsConflitam && !euSouOficial) {
          throw new BadRequestError(
            `Já existe um cadastro com este telefone: ${existingName} (${existingCustomerType}) [id:${existing.id}]`,
          )
        }
      }
    }
  }

  return e.next()
}, 'customers')
