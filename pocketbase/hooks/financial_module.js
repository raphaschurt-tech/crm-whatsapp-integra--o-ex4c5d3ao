// Hook: Rotas e ações do Menu Financeiro
// Requisitos PROMPT 1:
// - ③ Contas a Pagar: baixa (marcar pago com data + forma), log [FIN-BAIXA]
// - Estorno/reabertura também logado [FIN-BAIXA]
// - GUARDA NF-e: lançamentos vindos do pipeline com origin='nfe' ou vinculados a NF-e
//   são READ-ONLY no conteúdo (valor, fornecedor, parcelas, etc.) — só a baixa/estorno é permitida
// - Reenvio do mesmo XML nunca cria segundo lançamento (idempotência por nfe_access_key)
// - ⑤ Cron diário: para cada modelo recorrente ativo, gerar o lançamento do mês corrente se ainda não existir
// - S5: competência calculada no horário de Brasília (America/Sao_Paulo), NUNCA UTC
// - S6: dedupe por índice único no banco (recurring_template + recurring_competence)
// - MA-b: cron loga [FIN-CRON] (gerados / já existentes / falhas)
// - ⑦ GUARDA de categorias: não excluir categoria com lançamentos vinculados

// 1. Cron diário para geração de despesas recorrentes
// Executa diariamente às 06:00 UTC (03:00 Horário de Brasília)
cronAdd('financial-daily-recurring-cron', '0 6 * * *', () => {
  // Cálculo da data e competência no fuso de Brasília (UTC-3 fixo)
  const now = new Date()
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000
  const brMs = utcMs - 3 * 3600000
  const brDate = new Date(brMs)

  const year = brDate.getUTCFullYear()
  const month = String(brDate.getUTCMonth() + 1).padStart(2, '0')
  const competence = year + '-' + month

  let templates = []
  try {
    templates = $app.findRecordsByFilter(
      'financial_recurring_templates',
      'is_active = true',
      'created',
      500,
      0,
    )
  } catch (err) {
    console.log('[FIN-CRON] Erro ao buscar templates recorrentes: ' + String(err))
    return
  }

  let generatedCount = 0
  let existingCount = 0
  let errorCount = 0

  const payablesCol = $app.findCollectionByNameOrId('accounts_payable')

  for (let i = 0; i < templates.length; i++) {
    const tmpl = templates[i]
    const tmplId = tmpl.id
    const desc = tmpl.getString('description')
    const dueDay = tmpl.getInt('due_day') || 1
    const method = tmpl.getString('default_payment_method') || 'boleto'
    const catId = tmpl.getString('category')
    const suppId = tmpl.getString('supplier')
    const suppName = tmpl.getString('supplier_name')
    const fixedAmount = tmpl.getFloat('fixed_amount') || 0
    const valueType = tmpl.getString('value_type') || 'fixo'

    // FONTE DO VALE (adicionado 30/11): a tela RH → Vale Transporte grava o valor
    // no CADASTRO DA PESSOA (campos vale_* em customers), mas a rotina continuava
    // lendo o modelo antigo em financial_recurring_templates. Resultado: ele
    // editava na tela, a tela mostrava o valor novo, e o lançamento saía com o
    // valor velho — sem nenhum erro aparecer. Aqui a rotina passa a preferir a
    // pessoa: procura o funcionário pelo nome que está no modelo e, achando com
    // vale ativo, usa os valores dele. Sem a pessoa, cai no modelo de antes.
    let origemVale = 'modelo'
    let valePessoa = null
    try {
      const soNome = String(desc || '')
        .replace(/^vale transporte\s*-\s*/i, '')
        .trim()
      if (soNome) {
        const achadas = $app.findRecordsByFilter(
          'customers',
          'vale_active = true',
          '-updated',
          300,
          0,
        )
        const alvo = soNome.toLowerCase()
        for (let p = 0; p < achadas.length; p++) {
          const nomeP = String(achadas[p].getString('name') || '').toLowerCase()
          if (nomeP.indexOf(alvo) === 0 || nomeP === alvo) {
            valePessoa = achadas[p]
            break
          }
        }
      }
    } catch (ePessoa) {
      console.log('[FIN-VALE-PESSOA-ERR]', String(ePessoa).slice(0, 120))
    }
    if (valePessoa) origemVale = 'cadastro'

    // valores efetivos: cadastro da pessoa quando existir, senão o modelo
    const effDailyRate = valePessoa
      ? valePessoa.getFloat('vale_daily_rate') || 0
      : tmpl.getFloat('daily_rate') || 0
    const effFixedAmount = valePessoa ? valePessoa.getFloat('vale_fixed_amount') || 0 : fixedAmount
    const effStartDay = valePessoa
      ? valePessoa.getInt('vale_start_day') || 1
      : tmpl.getInt('start_day') || 1
    const effEndDay = valePessoa
      ? valePessoa.getInt('vale_end_day') || 0
      : tmpl.getInt('end_day') || 0
    const effHolidays = valePessoa
      ? String(valePessoa.getString('vale_holidays') || '')
      : String(tmpl.getString('holidays') || '')
    const effPorDia = valePessoa ? effDailyRate > 0 : Boolean(tmpl.getBool('business_days_only'))
    const effFixo = valePessoa ? effFixedAmount : fixedAmount

    // É um modelo de VALE TRANSPORTE? (o vencimento especial vale só para ele —
    // as outras despesas fixas continuam vencendo no `due_day` que o dono definiu)
    const ehVale = /^vale transporte/i.test(String(desc || '')) || !!valePessoa

    // VALE TRANSPORTE (adicionado 22/11): quando o modelo é por dia útil, o valor
    // do mês é "valor diário × dias úteis do mês de competência", descontando
    // sábados, domingos e os feriados cadastrados no próprio modelo.
    // O vencimento é o ÚLTIMO DIA ÚTIL do mês (due_day será ignorado nesse modo):
    // parte do último dia de calendário e recua enquanto for sábado, domingo ou
    // feriado — regra do dono (26/12): "se o último dia do mês é fim de semana ou
    // feriado, antecipa para o dia anterior útil".
    // Uma implementação só, usada pelos DOIS caminhos do vale: este (por dia útil)
    // e o do valor fixo (Flávio), que não entra no `if` abaixo.
    let _cacheFeriadosVale = null
    function valeMapaFeriados() {
      if (_cacheFeriadosVale) return _cacheFeriadosVale
      const lista = {}
      // 1) calendário da coleção: nacional + municipal de São Paulo/SP.
      //    Estadual de SP não existe (o estado não tem feriado próprio).
      try {
        const registros = $app.findRecordsByFilter(
          'holidays',
          'is_working_day != true',
          'date',
          500,
          0,
        )
        for (let h = 0; h < registros.length; h++) {
          const r = registros[h]
          const escopo = String(r.getString('scope') || 'nacional')
          const cidade = String(r.getString('city') || '').toLowerCase()
          const uf = String(r.getString('state') || '').toLowerCase()
          let aplica = false
          if (escopo === 'nacional') aplica = true
          else if (escopo === 'municipal') {
            aplica = cidade.indexOf('são paulo') !== -1 || cidade.indexOf('sao paulo') !== -1
          } else if (escopo === 'estadual') {
            aplica = uf === 'sp'
          }
          if (!aplica) continue
          const d = String(r.getString('date') || '')
          if (d) lista[d] = true
        }
      } catch (eCal) {
        console.log('[FIN-VALE-CALENDARIO-ERR]', String(eCal).slice(0, 150))
      }
      // 2) exceções digitadas no modelo OU no cadastro da pessoa (por cima)
      const partes = String(effHolidays || '').split(';')
      for (let h = 0; h < partes.length; h++) {
        const p = partes[h].trim()
        if (p) lista[p] = true
      }
      _cacheFeriadosVale = lista
      return lista
    }

    // Último dia ÚTIL do mês: parte do último dia de calendário e recua enquanto
    // for sábado, domingo ou feriado. 02/2027 sai de 28/02 (dom) para 26/02 (sex);
    // 08/2027 sai de 31/07 (sáb) para 30/07 (sex).
    function valeUltimoDiaUtil(anoRef, mesRef) {
      const mapa = valeMapaFeriados()
      const ultimoCalendario = new Date(Date.UTC(anoRef, mesRef, 0)).getUTCDate()
      let dia = ultimoCalendario
      while (dia > 1) {
        const dt = new Date(Date.UTC(anoRef, mesRef - 1, dia))
        const dow = dt.getUTCDay() // 0=domingo, 6=sábado
        if (dow !== 0 && dow !== 6) {
          const iso =
            anoRef + '-' + String(mesRef).padStart(2, '0') + '-' + String(dia).padStart(2, '0')
          if (!mapa[iso]) break
        }
        dia--
      }
      return dia
    }

    let valorCalculado = fixedAmount
    let vencimentoCalculado = ''
    let diasUteisDoMes = 0
    try {
      const porDiaUtil = effPorDia
      if (porDiaUtil) {
        // valor diário efetivo (cadastro da pessoa quando existir)
        const rateEfetivo = effDailyRate
        // FERIADOS (corrigido 30/11): antes o cálculo só olhava o campo
        // `holidays` digitado à mão em cada modelo — então "dia útil" era só
        // "não é sábado nem domingo", e todo feriado tinha de ser lembrado por
        // alguém. Agora ele lê a coleção `holidays`, que é o calendário de São
        // Paulo capital, e o campo do modelo continua valendo por cima (para a
        // exceção de um funcionário específico).
        function ymd(y, m, d) {
          return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0')
        }

        const feriados = valeMapaFeriados()

        // competência do MÊS SEGUINTE ao pagamento: paga no fim do mês o mês que vem
        let alvoAno = year
        let alvoMes = brDate.getUTCMonth() + 1 // 1..12
        alvoMes = alvoMes + 1
        if (alvoMes > 12) {
          alvoMes = 1
          alvoAno = alvoAno + 1
        }

        // limites opcionais: quando o mês não é trabalhado do dia 1 ao último.
        // Ex.: janeiro começa no dia 4 (volta das férias).
        // EXCEÇÃO POR MÊS (adicionado 30/11): dezembro/2026 a RPA trabalha só
        // até o dia 18 (férias) e janeiro/2027 só começa no dia 4. Isso é
        // exceção de UM mês, não regra do ano inteiro — e antes o único jeito de
        // dizer isso era `start_day`, que valia para todos os meses e cortava
        // os dias 1, 2 e 3 de fevereiro, março, abril...
        // Formato do campo: "2027-01:4,4;2026-12:1,18"  (AAAA-MM:inicio,fim)
        let inicioDia = effStartDay
        let fimDiaDoModelo = effEndDay
        try {
          const excBruto = String(
            (valePessoa ? valePessoa.getString('vale_exception_months') : '') || '',
          )
          if (excBruto) {
            const chave = alvoAno + '-' + String(alvoMes).padStart(2, '0')
            const blocos = excBruto.split(';')
            for (let b = 0; b < blocos.length; b++) {
              const pedaco = blocos[b].trim()
              if (!pedaco) continue
              const par = pedaco.split(':')
              if (par.length !== 2) continue
              if (par[0].trim() !== chave) continue
              const limites = par[1].split(',')
              const ini = parseInt(limites[0], 10)
              const fmm = parseInt(limites[1], 10)
              if (!isNaN(ini) && ini > 0) inicioDia = ini
              if (!isNaN(fmm) && fmm > 0) fimDiaDoModelo = fmm
            }
            console.log(
              '[FIN-VALE-EXCECAO]',
              JSON.stringify({ competencia: chave, inicio: inicioDia, fim: fimDiaDoModelo }),
            )
          }
        } catch (eExc) {
          console.log('[FIN-VALE-EXCECAO-ERR]', String(eExc).slice(0, 120))
        }

        // dias no mês alvo
        const diasNoMes = new Date(Date.UTC(alvoAno, alvoMes, 0)).getUTCDate()
        const diaFinal = fimDiaDoModelo > 0 ? Math.min(fimDiaDoModelo, diasNoMes) : diasNoMes
        let uteis = 0
        for (let dia = Math.max(1, inicioDia); dia <= diaFinal; dia++) {
          const dt = new Date(Date.UTC(alvoAno, alvoMes - 1, dia))
          const dow = dt.getUTCDay() // 0=domingo, 6=sábado
          if (dow === 0 || dow === 6) continue
          if (feriados[ymd(alvoAno, alvoMes, dia)]) continue
          uteis++
        }
        diasUteisDoMes = uteis
        valorCalculado = Math.round(uteis * rateEfetivo * 100) / 100
        // VENCIMENTO (revisado 30/11): o pagamento acontece no ÚLTIMO DIA DO MÊS em
        // que o vale é gerado — e o valor é do mês seguinte. Nascia um mês depois
        // do combinado. Mantido aqui o mês corrente, que é o certo.
        const mesVenc = brDate.getUTCMonth() + 1
        const ultimoDiaUtil = valeUltimoDiaUtil(year, mesVenc)
        vencimentoCalculado = ymd(year, mesVenc, ultimoDiaUtil)

        // quais feriados realmente caíram dentro da janela contada (prova no log)
        const feriadosAplicados = []
        for (const dataFeriado in feriados) {
          const partesData = dataFeriado.split('-')
          if (partesData.length !== 3) continue
          if (Number(partesData[0]) !== alvoAno) continue
          if (Number(partesData[1]) !== alvoMes) continue
          feriadosAplicados.push(dataFeriado)
        }

        console.log(
          '[FIN-VALE-TRANSPORTE]',
          JSON.stringify({
            competencia: alvoAno + '-' + String(alvoMes).padStart(2, '0'),
            diasUteis: uteis,
            valorDiario: tmpl.getFloat('daily_rate') || 0,
            total: valorCalculado,
            vencimento: vencimentoCalculado,
            inicio: inicioDia,
            fim: diaFinal,
            feriadosNaJanela: feriadosAplicados,
          }),
        )
      }
    } catch (eVT) {
      console.log('[FIN-VALE-TRANSPORTE-ERR]', String(eVT).slice(0, 150))
      valorCalculado = fixedAmount
    }

    // valor fixo também vem da pessoa quando ela existe (ex.: Flávio R$ 300)
    if (valePessoa && effFixo > 0) {
      valorCalculado = effFixo
      diasUteisDoMes = 0
      vencimentoCalculado = vencimentoCalculado || ''
    }

    // VENCIMENTO DO VALE FIXO (corrigido 26/12): o Flávio tem valor fixo (R$ 300)
    // e por isso NÃO entra no bloco por dia útil — caía no caminho genérico, que
    // usa o `due_day` do modelo (31) e depois `Math.min(dueDay, maxDaysInMonth)`.
    // Ou seja: o vencimento dele era o último dia de CALENDÁRIO, sem recuo para
    // dia útil, e ainda ficava sem passar por aqui. Agora o vale (fixo ou por dia)
    // vence no último dia ÚTIL do mês, pela mesma regra dos dois caminhos.
    if (ehVale && effFixo > 0 && !vencimentoCalculado) {
      try {
        const mesVencF = brDate.getUTCMonth() + 1
        const diaVencF = valeUltimoDiaUtil(year, mesVencF)
        const isoVencF =
          year + '-' + String(mesVencF).padStart(2, '0') + '-' + String(diaVencF).padStart(2, '0')
        vencimentoCalculado = isoVencF
        console.log(
          '[FIN-VALE-VENC-FIXO]',
          JSON.stringify({ modelo: desc, vencimento: vencimentoCalculado }),
        )
      } catch (eVencF) {
        console.log('[FIN-VALE-VENC-FIXO-ERR]', String(eVencF).slice(0, 150))
      }
    }
    if (origemVale === 'cadastro') {
      console.log(
        '[FIN-VALE-FONTE]',
        JSON.stringify({
          modelo: desc,
          pessoa: valePessoa.getString('name'),
          diario: effDailyRate,
          fixo: effFixo,
          inicio: effStartDay,
          fim: effEndDay,
        }),
      )
    }

    // Bloco D: Respeitar periodicidade mensal/anual.
    // Se o modelo for anual (ex: Certificado A1 ou notes/desc indicando anual), NÃO repete mensalmente.
    // Verifica se já existe QUALQUER lançamento deste modelo gerado nos últimos 330 dias ou no ano corrente.
    const isAnnual =
      desc.toLowerCase().indexOf('anual') !== -1 ||
      (tmpl.getString('notes') || '').toLowerCase().indexOf('anual') !== -1

    if (isAnnual) {
      try {
        const pastAnnual = $app.findRecordsByFilter(
          'accounts_payable',
          `recurring_template = "${tmplId}" && origin = "recorrente"`,
          '-due_date',
          1,
          0,
        )
        if (pastAnnual && pastAnnual.length > 0) {
          const lastDue = pastAnnual[0].getString('due_date')
          const lastComp = pastAnnual[0].getString('recurring_competence') || ''
          // Se já existe lançamento no mesmo ano (ex: 2026-...) ou há menos de 300 dias, pula
          if (lastComp.startsWith(String(year))) {
            existingCount++
            continue
          }
          if (lastDue) {
            const lastTime = new Date(lastDue).getTime()
            const diffDays = Math.floor((brDate.getTime() - lastTime) / (1000 * 60 * 60 * 24))
            if (diffDays >= 0 && diffDays < 300) {
              existingCount++
              continue
            }
          }
        }
      } catch (annualErr) {
        console.log(
          `[FIN-CRON] Erro ao checar periodicidade anual de "${desc}": ${String(annualErr)}`,
        )
      }
    }

    // Verificar se já existe lançamento para esta competência específica
    try {
      const existing = $app.findFirstRecordByFilter(
        'accounts_payable',
        `recurring_template = "${tmplId}" && recurring_competence = "${competence}"`,
      )
      if (existing) {
        existingCount++
        continue
      }
    } catch (_) {
      // Não existe lançamento anterior, prosseguir com criação
    }

    // Calcular data de vencimento no mês corrente (ajustando para o último dia do mês se dueDay for maior)
    const maxDaysInMonth = new Date(year, Number(month), 0).getDate()
    const validDay = Math.min(dueDay, maxDaysInMonth)
    let dueDateStr = `${year}-${month}-${String(validDay).padStart(2, '0')} 12:00:00.000Z`
    // Vale transporte: vence no último dia do mês, independente do due_day.
    if (vencimentoCalculado) {
      dueDateStr = vencimentoCalculado + ' 12:00:00.000Z'
    }

    // Bloco D: Modelo de valor VARIÁVEL (ou valor <= 0) NÃO gera lançamento R$ 0,00 —
    // nasce como pendente "a conferir", com marcação explícita na nota e descrição
    const isVariable = !vencimentoCalculado && (valueType === 'variavel' || fixedAmount <= 0)
    const initialAmount = isVariable ? 0 : vencimentoCalculado ? valorCalculado : fixedAmount
    const statusNote = isVariable
      ? ` [A CONFERIR: modelo de valor variável/sem valor fixo pendente de apuração na competência ${competence}]`
      : ''

    try {
      const rec = new Record(payablesCol)
      // RÓTULO DA COMPETÊNCIA (corrigido 30/11): no modo por dia útil, o valor
      // gerado é do MÊS SEGUINTE ao pagamento, mas a descrição usava o mês do
      // pagamento. Em 31/12 saía "Vale transporte - Kennedy - 2026-12" com o
      // dinheiro de JANEIRO dentro — número certo, nome errado, e ele confere
      // pelo nome. Aqui a descrição passa a dizer a que mês o dinheiro se refere.
      // `recurring_competence` continua sendo o mês do PAGAMENTO, porque é ele
      // que impede gerar duas vezes no mesmo fechamento.
      let mesDoDinheiro = competence
      if (vencimentoCalculado) {
        let anoD = year
        let mesD = brDate.getUTCMonth() + 2
        if (mesD > 12) {
          mesD = mesD - 12
          anoD = anoD + 1
        }
        mesDoDinheiro = anoD + '-' + String(mesD).padStart(2, '0')
      }
      rec.set('description', `${desc} - ${mesDoDinheiro}${isVariable ? ' [A CONFERIR]' : ''}`)
      if (catId) rec.set('category', catId)
      if (suppId) rec.set('supplier', suppId)
      if (suppName) rec.set('supplier_name', suppName)
      rec.set('amount', initialAmount)
      rec.set('due_date', dueDateStr)
      rec.set('status', 'pendente')
      rec.set('origin', 'recorrente')
      rec.set('recurring_template', tmplId)
      rec.set('recurring_competence', competence)
      rec.set('payment_method', method)
      rec.set('notes', `Gerado via rotina de recorrentes (${competence}).${statusNote}`)

      $app.save(rec)
      generatedCount++
    } catch (saveErr) {
      // Se estourar índice único por corrida, conta como existente
      const errMsg = String(saveErr)
      if (errMsg.indexOf('UNIQUE constraint failed') !== -1) {
        existingCount++
      } else {
        errorCount++
        console.log(`[FIN-CRON] Falha ao gerar recorrente "${desc}" (${competence}): ${errMsg}`)
      }
    }
  }

  console.log(
    `[FIN-CRON] Competência ${competence} (Brasília UTC-3) concluída: ${generatedCount} gerados, ${existingCount} já existentes, ${errorCount} falhas. Total de modelos: ${templates.length}.`,
  )
})

// 2. Rota manual / administrativa para forçar geração do cron de recorrentes
// POST /backend/v1/financial/recurring/run
routerAdd(
  'POST',
  '/backend/v1/financial/recurring/run',
  (e) => {
    const authRecord = e.auth
    if (!authRecord || authRecord.getString('role') !== 'admin') {
      return e.json(403, { success: false, error: 'Acesso negado: apenas admin' })
    }

    let reqData = {}
    try {
      reqData = e.requestInfo().body || {}
    } catch (_) {
      reqData = {}
    }

    // Fuso de Brasília UTC-3
    const now = new Date()
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000
    const brMs = utcMs - 3 * 3600000
    const brDate = new Date(brMs)

    const defaultYear = brDate.getUTCFullYear()
    const defaultMonth = String(brDate.getUTCMonth() + 1).padStart(2, '0')
    const defaultCompetence = defaultYear + '-' + defaultMonth

    const targetCompetence =
      reqData.competence && String(reqData.competence).trim()
        ? String(reqData.competence).trim()
        : defaultCompetence

    const parts = targetCompetence.split('-')
    const year = Number(parts[0]) || defaultYear
    const month = String(parts[1] || defaultMonth).padStart(2, '0')

    let templates = []
    try {
      templates = $app.findRecordsByFilter(
        'financial_recurring_templates',
        'is_active = true',
        'created',
        500,
        0,
      )
    } catch (err) {
      return e.json(500, { success: false, error: 'Erro ao buscar templates: ' + String(err) })
    }

    let generatedCount = 0
    let existingCount = 0
    let errorCount = 0

    const payablesCol = $app.findCollectionByNameOrId('accounts_payable')

    for (let i = 0; i < templates.length; i++) {
      const tmpl = templates[i]
      const tmplId = tmpl.id
      const desc = tmpl.getString('description')
      const dueDay = tmpl.getInt('due_day') || 1
      const method = tmpl.getString('default_payment_method') || 'boleto'
      const catId = tmpl.getString('category')
      const suppId = tmpl.getString('supplier')
      const suppName = tmpl.getString('supplier_name')
      const fixedAmount = tmpl.getFloat('fixed_amount') || 0
      const valueType = tmpl.getString('value_type') || 'fixo'

      // Bloco D: Respeitar periodicidade mensal/anual também na execução manual
      const isAnnual =
        desc.toLowerCase().indexOf('anual') !== -1 ||
        (tmpl.getString('notes') || '').toLowerCase().indexOf('anual') !== -1

      if (isAnnual) {
        try {
          const pastAnnual = $app.findRecordsByFilter(
            'accounts_payable',
            `recurring_template = "${tmplId}" && origin = "recorrente"`,
            '-due_date',
            1,
            0,
          )
          if (pastAnnual && pastAnnual.length > 0) {
            const lastDue = pastAnnual[0].getString('due_date')
            const lastComp = pastAnnual[0].getString('recurring_competence') || ''
            if (lastComp.startsWith(String(year))) {
              existingCount++
              continue
            }
            if (lastDue) {
              const lastTime = new Date(lastDue).getTime()
              const diffDays = Math.floor((brDate.getTime() - lastTime) / (1000 * 60 * 60 * 24))
              if (diffDays >= 0 && diffDays < 300) {
                existingCount++
                continue
              }
            }
          }
        } catch (annualErr) {
          console.log(
            `[FIN-CRON] Erro ao checar periodicidade anual manual de "${desc}": ${String(annualErr)}`,
          )
        }
      }

      try {
        const existing = $app.findFirstRecordByFilter(
          'accounts_payable',
          `recurring_template = "${tmplId}" && recurring_competence = "${targetCompetence}"`,
        )
        if (existing) {
          existingCount++
          continue
        }
      } catch (_) {}

      const maxDaysInMonth = new Date(year, Number(month), 0).getDate()
      const validDay = Math.min(dueDay, maxDaysInMonth)
      const dueDateStr = `${year}-${month}-${String(validDay).padStart(2, '0')} 12:00:00.000Z`

      // Bloco D: Modelo de valor VARIÁVEL (ou valor <= 0) NÃO gera lançamento R$ 0,00 —
      // nasce como pendente "a conferir", com marcação explícita na nota e descrição
      const isVariable = valueType === 'variavel' || fixedAmount <= 0
      const initialAmount = isVariable ? 0 : fixedAmount
      const statusNote = isVariable
        ? ` [A CONFERIR: modelo de valor variável/sem valor fixo pendente de apuração na competência ${targetCompetence}]`
        : ''

      try {
        const rec = new Record(payablesCol)
        rec.set('description', `${desc} - ${targetCompetence}${isVariable ? ' [A CONFERIR]' : ''}`)
        if (catId) rec.set('category', catId)
        if (suppId) rec.set('supplier', suppId)
        if (suppName) rec.set('supplier_name', suppName)
        rec.set('amount', initialAmount)
        rec.set('due_date', dueDateStr)
        rec.set('status', 'pendente')
        rec.set('origin', 'recorrente')
        rec.set('recurring_template', tmplId)
        rec.set('recurring_competence', targetCompetence)
        rec.set('payment_method', method)
        rec.set(
          'notes',
          `Gerado via execução manual de recorrentes (${targetCompetence}).${statusNote}`,
        )
        rec.set('created_by', authRecord.id)

        $app.save(rec)
        generatedCount++
      } catch (saveErr) {
        const errMsg = String(saveErr)
        if (errMsg.indexOf('UNIQUE constraint failed') !== -1) {
          existingCount++
        } else {
          errorCount++
          console.log(`[FIN-CRON] Falha manual "${desc}" (${targetCompetence}): ${errMsg}`)
        }
      }
    }

    const logMsg = `[FIN-CRON] Execução manual para competência ${targetCompetence} (Brasília): ${generatedCount} gerados, ${existingCount} já existentes, ${errorCount} falhas.`
    console.log(logMsg)

    return e.json(200, {
      success: true,
      competence: targetCompetence,
      generated: generatedCount,
      existing: existingCount,
      errors: errorCount,
      message: logMsg,
    })
  },
  $apis.requireAuth(),
)

// 3. Hooks de validação e log: Contas a Pagar e Receber
// - Log [FIN-BAIXA] em pagamento ou estorno
// - Bloqueio de alteração de conteúdo em registros vindos de NF-e (origin='nfe')
onRecordUpdate(
  (e) => {
    const collectionName = e.record.collection().name
    if (collectionName !== 'accounts_payable' && collectionName !== 'accounts_receivable') {
      return e.next()
    }

    const original = e.record.original()
    if (!original) {
      return e.next()
    }

    const oldStatus = original.getString('status')
    const newStatus = e.record.getString('status')
    const id = e.record.id
    const desc = e.record.getString('description')
    const amount = e.record.getFloat('amount')
    const authRecord = e.auth
    const userIdentifier = authRecord
      ? `${authRecord.getString('name')} (${authRecord.id})`
      : 'Sistema'

    // GUARDA NF-e: Lançamentos com origin='nfe' ou com nfe_access_key têm dados contratuais protegidos
    if (collectionName === 'accounts_payable') {
      const origin = original.getString('origin')
      const hasNfe = original.getString('nfe_access_key') || origin === 'nfe'
      if (hasNfe) {
        const origAmount = original.getFloat('amount')
        const newAmount = e.record.getFloat('amount')
        const origSupplier = original.getString('supplier')
        const newSupplier = e.record.getString('supplier')
        const origOrigin = original.getString('origin')

        if (Math.abs(origAmount - newAmount) > 0.001) {
          throw new BadRequestError(
            'Lançamentos originados de NF-e são protegidos: o valor não pode ser alterado.',
          )
        }
        if (origSupplier && origSupplier !== newSupplier) {
          throw new BadRequestError(
            'Lançamentos originados de NF-e são protegidos: o fornecedor não pode ser alterado.',
          )
        }
        if (origOrigin !== e.record.getString('origin')) {
          throw new BadRequestError('A origem deste lançamento é NF-e e não pode ser modificada.')
        }
      }
    }

    // Log de Baixa ou Estorno [FIN-BAIXA]
    if (oldStatus !== newStatus) {
      if (newStatus === 'pago') {
        const method = e.record.getString('payment_method') || 'N/A'
        const paidAt = e.record.getString('paid_at') || new Date().toISOString()
        console.log(
          `[FIN-BAIXA] Lançamento ${collectionName} ID=${id} ("${desc}") baixado como PAGO. Valor: R$ ${amount.toFixed(2)}, Método: ${method}, Data de Pagamento: ${paidAt}. Operador: ${userIdentifier}`,
        )
      } else if (oldStatus === 'pago' && (newStatus === 'pendente' || newStatus === 'cancelado')) {
        console.log(
          `[FIN-BAIXA] ESTORNO/REABERTURA: Lançamento ${collectionName} ID=${id} ("${desc}") alterado de PAGO para ${newStatus.toUpperCase()}. Valor: R$ ${amount.toFixed(2)}. Operador: ${userIdentifier}`,
        )
      }
    }

    return e.next()
  },
  'accounts_payable',
  'accounts_receivable',
)

// 4. GUARDA: Não permitir exclusão de categoria financeira se houver lançamentos vinculados
onRecordDelete((e) => {
  const collectionName = e.record.collection().name
  if (collectionName !== 'financial_categories') {
    return e.next()
  }

  const categoryId = e.record.id
  const categoryName = e.record.getString('name')

  // Checar Contas a Pagar
  let apCount = 0
  try {
    const apList = $app.findRecordsByFilter(
      'accounts_payable',
      `category = "${categoryId}"`,
      '',
      1,
      0,
    )
    apCount = apList.length
  } catch (_) {}

  if (apCount > 0) {
    throw new BadRequestError(
      `Não é possível excluir a categoria "${categoryName}" pois existem lançamentos vinculados a ela em Contas a Pagar.`,
    )
  }

  // Checar Contas a Receber
  let arCount = 0
  try {
    const arList = $app.findRecordsByFilter(
      'accounts_receivable',
      `category = "${categoryId}"`,
      '',
      1,
      0,
    )
    arCount = arList.length
  } catch (_) {}

  if (arCount > 0) {
    throw new BadRequestError(
      `Não é possível excluir a categoria "${categoryName}" pois existem lançamentos vinculados a ela em Contas a Receber.`,
    )
  }

  // Checar Modelos Recorrentes
  let recCount = 0
  try {
    const recList = $app.findRecordsByFilter(
      'financial_recurring_templates',
      `category = "${categoryId}"`,
      '',
      1,
      0,
    )
    recCount = recList.length
  } catch (_) {}

  if (recCount > 0) {
    throw new BadRequestError(
      `Não é possível excluir a categoria "${categoryName}" pois existem modelos recorrentes vinculados a ela.`,
    )
  }

  return e.next()
}, 'financial_categories')

// 5. GUARDA: Idempotência de criação por NF-e (se já existir accounts_payable com a mesma nfe_access_key e parcela, bloqueia duplicata)
onRecordCreate((e) => {
  const collectionName = e.record.collection().name
  if (collectionName !== 'accounts_payable') {
    return e.next()
  }

  const accessKey = e.record.getString('nfe_access_key')
  const installment = e.record.getInt('installment_number') || 1
  if (accessKey && accessKey.trim()) {
    try {
      const existing = $app.findFirstRecordByFilter(
        'accounts_payable',
        `nfe_access_key = "${accessKey.trim()}" && installment_number = ${installment}`,
      )
      if (existing) {
        throw new BadRequestError(
          `NF-e já lançada em Contas a Pagar (Chave: ${accessKey}, Parcela: ${installment}). Criação duplicada bloqueada.`,
        )
      }
    } catch (findErr) {
      if (String(findErr).indexOf('NF-e já lançada') !== -1) {
        throw findErr
      }
      // Não encontrou, ok para criar
    }
  }

  return e.next()
}, 'accounts_payable')
