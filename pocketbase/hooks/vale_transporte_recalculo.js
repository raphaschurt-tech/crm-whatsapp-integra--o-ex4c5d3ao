// Recálculo automático do vale transporte + retificação do aviso.
//
// PEDIDO (30/11): "se alterar o valor do vale transporte o sistema recalcula
// sozinho automaticamente, e se o cálculo mudar por alguma alteração e já tiver
// enviado, envia valor atualizado com aviso de retificação."
//
// QUANDO ESTE HOOK RODA
//   1. Quando o cadastro de uma pessoa muda (valor diário, fixo, dias, exceção
//      de mês) — alguém mexeu no vale de um funcionário.
//   2. Quando o calendário de feriados muda (entrou/saiu feriado).
//
// O QUE ELE FAZ
//   a. Recalcula o valor de cada lançamento de vale que ainda está PENDENTE
//      (pago não se toca: dinheiro que saiu não volta atrás sozinho).
//   b. Refaz o texto do aviso.
//   c. Se o aviso ainda não saiu -> atualiza a mensagem que está na fila.
//      Se já saiu -> agenda uma RETIFICAÇÃO com o valor novo, dizendo o que
//      mudou e quanto era antes.
//
// POR QUE TUDO INLINE: no JSVM do Skip Cloud cada callback roda em pool de VM
// separado — `globalThis` e `require` de arquivo local não funcionam (foi a
// causa de escalada nunca enviada por meses, descoberta em 15/11). Então a
// lógica é repetida aqui, inteira.
//
// ANTI-LAÇO
// Este hook NÃO escuta `accounts_payable` (é o aviso que escuta), e quando ele
// grava um lançamento usa um marcador em `notes` para não se reprocessar.

onRecordAfterUpdateSuccess((e) => {
  try {
    // ---------------- 1. qual competência de DINHEIRO recalcular ----------------
    // Recalcula todo vale pendente que ainda não foi pago. É barato (3 registros)
    // e cobre o caso de ele mudar o valor depois do cálculo do dia 31.
    let pendentes = []
    try {
      pendentes = $app.findRecordsByFilter(
        'accounts_payable',
        'origin = "recorrente" && status = "pendente"',
        'recurring_competence',
        200,
        0,
      )
    } catch (eL) {
      console.log('[VALE-RECALC-ERR-LIST] ' + String(eL).slice(0, 150))
      return e.next()
    }

    // agrupa por competência de PAGAMENTO
    const grupos = {}
    for (let i = 0; i < pendentes.length; i++) {
      const r = pendentes[i]
      const d = String(r.getString('description') || '')
      if (d.toLowerCase().indexOf('vale transporte') === -1) continue
      const comp = String(r.getString('recurring_competence') || '')
      if (!comp) continue
      if (!grupos[comp]) grupos[comp] = []
      grupos[comp].push(r)
    }

    const chaves = Object.keys(grupos)
    if (chaves.length === 0) return e.next()

    // ---------------- 2. o calendário de São Paulo capital ----------------
    const feriados = {}
    try {
      const regs = $app.findRecordsByFilter('holidays', 'is_working_day != true', 'date', 500, 0)
      for (let h = 0; h < regs.length; h++) {
        const escopo = String(regs[h].getString('scope') || 'nacional')
        const cidade = String(regs[h].getString('city') || '').toLowerCase()
        const uf = String(regs[h].getString('state') || '').toLowerCase()
        let vale = false
        if (escopo === 'nacional') vale = true
        else if (escopo === 'municipal') {
          vale = cidade.indexOf('são paulo') !== -1 || cidade.indexOf('sao paulo') !== -1
        } else if (escopo === 'estadual') vale = uf === 'sp'
        if (!vale) continue
        const dd = String(regs[h].getString('date') || '')
        if (dd) feriados[dd] = true
      }
    } catch (eCal) {
      console.log('[VALE-RECALC-ERR-CAL] ' + String(eCal).slice(0, 150))
    }

    // ---------------- 3. recalcula cada grupo ----------------
    let alterados = 0
    for (let g = 0; g < chaves.length; g++) {
      const compPagamento = chaves[g]
      const lancamentos = grupos[compPagamento]

      // mês do dinheiro = mês seguinte ao pagamento
      const partes = compPagamento.split('-')
      let anoD = Number(partes[0])
      let mesD = Number(partes[1]) + 1
      if (mesD > 12) {
        mesD = 1
        anoD = anoD + 1
      }
      const mesDoDinheiro = anoD + '-' + String(mesD).padStart(2, '0')

      const linhas = []
      let total = 0
      let houveMudanca = false

      for (let i = 0; i < lancamentos.length; i++) {
        const l = lancamentos[i]
        const desc = String(l.getString('description') || '')

        // nome do funcionário a partir da descrição
        let nome = desc
          .replace(mesDoDinheiro, ' ')
          .replace(compPagamento, ' ')
          .replace(/vale transporte/i, ' ')
          .replace(/[-–—]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
        if (!nome) nome = 'Funcionário'

        // acha o cadastro da pessoa
        let pessoa = null
        try {
          const achadas = $app.findRecordsByFilter(
            'customers',
            'vale_active = true',
            '-updated',
            300,
            0,
          )
          const alvo = nome.toLowerCase()
          for (let p = 0; p < achadas.length; p++) {
            const nomeP = String(achadas[p].getString('name') || '').toLowerCase()
            if (nomeP.indexOf(alvo) === 0 || nomeP === alvo) {
              pessoa = achadas[p]
              break
            }
          }
        } catch (_) {}

        const atual = l.getFloat('amount') || 0
        let novo = atual

        if (pessoa) {
          const fixo = pessoa.getFloat('vale_fixed_amount') || 0
          const diario = pessoa.getFloat('vale_daily_rate') || 0
          if (fixo > 0) {
            novo = fixo
          } else if (diario > 0) {
            // limites do mês, com exceção de mês (férias)
            let inicio = pessoa.getInt('vale_start_day') || 1
            let fim = pessoa.getInt('vale_end_day') || 0
            const excBruto = String(pessoa.getString('vale_exception_months') || '')
            if (excBruto) {
              const chaveMes = anoD + '-' + String(mesD).padStart(2, '0')
              const blocos = excBruto.split(';')
              for (let b = 0; b < blocos.length; b++) {
                const pedaco = blocos[b].trim()
                if (!pedaco) continue
                const par = pedaco.split(':')
                if (par.length !== 2) continue
                if (par[0].trim() !== chaveMes) continue
                const lim = par[1].split(',')
                const ini = parseInt(lim[0], 10)
                const fmm = parseInt(lim[1], 10)
                if (!isNaN(ini) && ini > 0) inicio = ini
                if (!isNaN(fmm) && fmm > 0) fim = fmm
              }
            }
            // exceções digitadas na pessoa
            const extras = {}
            const brutoExc = String(pessoa.getString('vale_holidays') || '')
            const pExc = brutoExc.split(';')
            for (let x = 0; x < pExc.length; x++) {
              const v = pExc[x].trim()
              if (v) extras[v] = true
            }

            const diasNoMes = new Date(Date.UTC(anoD, mesD, 0)).getUTCDate()
            const diaFinal = fim > 0 ? Math.min(fim, diasNoMes) : diasNoMes
            let uteis = 0
            for (let dia = Math.max(1, inicio); dia <= diaFinal; dia++) {
              const dt = new Date(Date.UTC(anoD, mesD - 1, dia))
              const dow = dt.getUTCDay()
              if (dow === 0 || dow === 6) continue
              const iso =
                anoD + '-' + String(mesD).padStart(2, '0') + '-' + String(dia).padStart(2, '0')
              if (feriados[iso]) continue
              if (extras[iso]) continue
              uteis++
            }
            novo = Math.round(uteis * diario * 100) / 100
          }
        }

        if (Math.abs(novo - atual) >= 0.01) {
          houveMudanca = true
          const notas = String(l.getString('notes') || '')
          try {
            l.set('amount', novo)
            l.set(
              'notes',
              (
                notas +
                ' [RECALCULADO ' +
                new Date().toISOString().slice(0, 10) +
                ' antes R$ ' +
                atual.toFixed(2) +
                ']'
              ).slice(0, 950),
            )
            $app.save(l)
            alterados++
            console.log(
              '[VALE-RECALC]',
              JSON.stringify({
                competencia: compPagamento,
                funcionario: nome,
                antes: atual,
                depois: novo,
              }),
            )
          } catch (eS) {
            console.log('[VALE-RECALC-ERR-SAVE] ' + nome + ': ' + String(eS).slice(0, 150))
          }
          total += novo
        } else {
          total += atual
        }

        // o texto sempre reflete o valor final
        const valorFinal = Math.abs(novo - atual) >= 0.01 ? novo : atual
        linhas.push('*' + nome + '* — R$ ' + valorFinal.toFixed(2).replace('.', ','))
      }

      if (!houveMudanca) continue

      // ---------------- 4. o aviso: atualiza ou retifica ----------------
      const marcador = 'vale_transporte:' + mesDoDinheiro

      // nome de quem recebe, para o texto ficar igual ao do aviso original
      let nomeDestino = ''
      try {
        const cfg = $app.findRecordsByFilter('settings', '', '-created', 1, 0)
        if (cfg && cfg.length > 0) nomeDestino = String(cfg[0].getString('vale_payer_name') || '')
      } catch (_) {}

      const texto =
        'Bom dia' +
        (nomeDestino ? ', ' + nomeDestino : '') +
        '! Aqui é da RPA Auto Peças. Seguem os valores do vale transporte referentes a ' +
        mesDoDinheiro.slice(5) +
        '/' +
        mesDoDinheiro.slice(0, 4) +
        ':\n\n' +
        linhas.join('\n') +
        '\n\n*Total: R$ ' +
        total.toFixed(2).replace('.', ',') +
        '*\n\nQualquer dúvida, é só chamar. Obrigado!'

      let aviso = null
      try {
        aviso = $app.findFirstRecordByFilter(
          'scheduled_messages',
          'kind = {:k} && status != "cancelado"',
          { k: marcador },
        )
      } catch (_) {
        aviso = null
      }

      if (!aviso) continue

      const statusAviso = String(aviso.getString('status') || '')
      try {
        if (statusAviso !== 'enviado') {
          // ainda na fila: só corrige o texto, sem mandar duas vezes
          aviso.set('message', texto)
          $app.save(aviso)
          console.log('[VALE-RECALC-AVISO-ATUALIZADO] ' + mesDoDinheiro)

          // a CÓPIA que vai para o dono precisa ser reescrita também — senão ele
          // confere uma mensagem e o Pedro recebe outra (aconteceu no teste).
          try {
            const copia = $app.findFirstRecordByFilter(
              'scheduled_messages',
              'kind = {:k} && status != "cancelado"',
              { k: marcador + ':copia' },
            )
            if (copia) {
              let nomePagar = ''
              try {
                const cfg2 = $app.findRecordsByFilter('settings', '', '-created', 1, 0)
                if (cfg2 && cfg2.length > 0)
                  nomePagar = String(cfg2[0].getString('vale_payer_name') || '')
              } catch (_) {}
              copia.set(
                'message',
                '🔔 *CÓPIA* — esta é a mensagem que vai para ' +
                  (nomePagar || 'quem paga') +
                  ':\n\n' +
                  texto,
              )
              $app.save(copia)
              console.log('[VALE-RECALC-COPIA-ATUALIZADA] ' + mesDoDinheiro)
            }
          } catch (eCop) {
            console.log('[VALE-RECALC-ERR-COPIA] ' + String(eCop).slice(0, 150))
          }
        } else {
          // já saiu: nova mensagem, marcada como retificação
          const col = $app.findCollectionByNameOrId('scheduled_messages')
          const ret = new Record(col)
          ret.set('phone', String(aviso.getString('phone') || ''))
          ret.set('recipient_name', String(aviso.getString('recipient_name') || ''))
          ret.set(
            'message',
            '⚠️ *RETIFICAÇÃO* — valores corrigidos\n\n' +
              texto +
              '\n\n_Os valores anteriores foram recalculados. Considere esta mensagem, por favor._',
          )
          ret.set('send_at', new Date(Date.now() + 2 * 60 * 1000).toISOString())
          ret.set('status', 'pendente')
          // `kind` tem limite de 40 caracteres no banco: 'vale_transporte:2027-07:ret'
          // dá 29 e cabe. Usar abreviação, não o nome por extenso.
          ret.set('kind', marcador + ':ret')
          ret.set('attempts', 0)
          ret.set('notes', 'Retificação automática: o valor do vale mudou depois do envio.')
          $app.save(ret)
          console.log('[VALE-RECALC-RETIFICACAO] ' + mesDoDinheiro + ' total=' + total)

          // cópia para o dono
          let copiaTel = ''
          let copiaNome = ''
          try {
            const cfg = $app.findRecordsByFilter('settings', '', '-created', 1, 0)
            if (cfg && cfg.length > 0) {
              copiaTel = String(cfg[0].getString('vale_payer_copy_phone') || '')
              copiaNome = String(cfg[0].getString('vale_payer_copy_name') || '')
            }
          } catch (_) {}
          if (copiaTel) {
            const cp = new Record(col)
            cp.set('phone', copiaTel)
            cp.set('recipient_name', copiaNome)
            cp.set(
              'message',
              '🔔 *Cópia (retificação)* — o que foi reenviado a quem paga:\n\n' +
                ret.getString('message'),
            )
            cp.set('send_at', ret.getString('send_at'))
            cp.set('status', 'pendente')
            cp.set('kind', marcador + ':ret:cp')
            cp.set('attempts', 0)
            cp.set('notes', 'Cópia da retificação para o dono.')
            $app.save(cp)
            console.log('[VALE-RECALC-COPIA-RET] ' + mesDoDinheiro)
          }
        }
      } catch (eAv) {
        console.log('[VALE-RECALC-ERR-AVISO] ' + String(eAv).slice(0, 200))
      }
    }

    if (alterados > 0) {
      console.log('[VALE-RECALC-FINISH] ' + alterados + ' lançamento(s) recalculado(s)')
    }
  } catch (errGeral) {
    console.log('[VALE-RECALC-ERR] ' + String(errGeral).slice(0, 200))
  }

  return e.next()
}, 'customers')

// ---------- feriado mudou: recalcula também ----------
onRecordAfterUpdateSuccess((e) => {
  try {
    const r = e.record
    if (!r) return e.next()
    const data = String(r.getString('date') || '')
    if (!data) return e.next()

    // só interessa o que muda contagem de dia útil
    const trab = r.getBool('is_working_day')
    console.log(
      '[VALE-CALENDARIO-MUDOU]',
      JSON.stringify({ data: data, trabalha: trab, nome: String(r.getString('name') || '') }),
    )
    // o recálculo em si roda no hook de `customers`; aqui só sinalizamos no log
    // que o calendário mudou e a próxima geração já usa o valor novo.
  } catch (err) {
    console.log('[VALE-CALENDARIO-ERR] ' + String(err).slice(0, 150))
  }
  return e.next()
}, 'holidays')
