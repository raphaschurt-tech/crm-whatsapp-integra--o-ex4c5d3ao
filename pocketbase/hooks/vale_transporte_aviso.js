// Aviso automático do vale transporte para quem sobe o pagamento.
//
// PEDIDO (30/11): "algumas funções como cálculo vale transporte tem como estar
// vinculada a isso?" — sim, e é este arquivo que faz a ligação.
//
// COMO FUNCIONA
// Quando o cron do financeiro gera os lançamentos do vale transporte, este hook
// observa a criação em `accounts_payable` e junta, no mesmo dia, UMA mensagem
// com o total do mês. Ela vai para `scheduled_messages` já pronta e o
// scheduled_messages_dispatcher.js envia na hora marcada.
//
// Resultado prático: "calcular o vale" e "avisar quem paga" deixam de ser duas
// tarefas separadas — quem calcula já avisa, e o envio fica registrado no CRM
// com status, sem depender de ninguém lembrar.
//
// REGRAS
// - Só age em lançamento de origem 'recorrente' cuja descrição contenha
//   "vale transporte".
// - Só monta a mensagem se houver `settings.vale_payer_phone` configurado.
// - Agrupa tudo em UMA mensagem por competência: se Kennedy, Caitano e Flavio
//   entrarem na mesma hora, não saem três mensagens — sai uma com os três.
// - Não quebra o financeiro: qualquer erro aqui só grava log.

onRecordAfterCreateSuccess((e) => {
  try {
    const rec = e.record
    if (!rec) return e.next()

    const origem = String(rec.getString('origin') || '')
    if (origem !== 'recorrente') return e.next()

    const descricao = String(rec.getString('description') || '')
    const ehVale = descricao.toLowerCase().indexOf('vale transporte') !== -1
    if (!ehVale) return e.next()

    const competencia = String(rec.getString('recurring_competence') || '')
    if (!competencia) return e.next()

    // ⚠️ CUIDADO COM DOIS "MESES" DIFERENTES (corrigido 30/11):
    // `recurring_competence` é o mês do PAGAMENTO (o fechamento) — é ele que
    // impede gerar duas vezes no mesmo fechamento.
    // O mês a que o DINHEIRO se refere está no fim da descrição, porque paga-se
    // no fim do mês o vale do mês seguinte. A mensagem para quem paga tem de
    // dizer o mês do dinheiro; antes ela dizia o do pagamento e ia sair
    // "referentes a 12/2026" com os valores de janeiro/2027 dentro.
    let mesDoDinheiro = ''
    try {
      const achado = descricao.match(/(\d{4})-(\d{2})\s*$/)
      if (achado) mesDoDinheiro = achado[1] + '-' + achado[2]
    } catch (_) {
      mesDoDinheiro = ''
    }
    if (!mesDoDinheiro) {
      const partes = competencia.split('-')
      if (partes.length === 2) {
        let anoD = Number(partes[0])
        let mesD = Number(partes[1]) + 1
        if (mesD > 12) {
          mesD = 1
          anoD = anoD + 1
        }
        mesDoDinheiro = anoD + '-' + String(mesD).padStart(2, '0')
      } else {
        mesDoDinheiro = competencia
      }
    }

    // ---------- para quem mandar ----------
    let telefoneDestino = ''
    let nomeDestino = ''
    try {
      const configs = $app.findRecordsByFilter(
        'settings',
        'vale_payer_phone != ""',
        '-created',
        1,
        0,
      )
      if (configs && configs.length > 0) {
        telefoneDestino = String(configs[0].getString('vale_payer_phone') || '')
        nomeDestino = String(configs[0].getString('vale_payer_name') || '')
      }
    } catch (_) {}

    if (!telefoneDestino) {
      console.log('[VALE-AVISO] sem vale_payer_phone configurado — não agenda')
      return e.next()
    }

    // ---------- a mensagem já foi agendada para esta competência? ----------
    // O kind carrega a competência: vale_transporte:2027-01
    const marcador = 'vale_transporte:' + mesDoDinheiro
    try {
      const jaExiste = $app.findFirstRecordByFilter(
        'scheduled_messages',
        'kind = {:k} && status != "cancelado"',
        { k: marcador },
      )
      if (jaExiste) {
        console.log('[VALE-AVISO] já agendado para ' + mesDoDinheiro)
        return e.next()
      }
    } catch (_) {
      // não existe, seguir
    }

    // ---------- junta todos os vales daquela competência ----------
    let lancamentos = []
    try {
      lancamentos = $app.findRecordsByFilter(
        'accounts_payable',
        'recurring_competence = {:c} && origin = "recorrente"',
        'description',
        50,
        0,
        { c: competencia },
      )
      // competencia aqui é a do PAGAMENTO: é assim que os 3 lançamentos do
      // fechamento ficam juntos na mesma mensagem.
    } catch (err) {
      console.log('[VALE-AVISO-ERR] ' + String(err).slice(0, 150))
      return e.next()
    }

    let total = 0
    let linhas = ''
    for (let i = 0; i < lancamentos.length; i++) {
      const l = lancamentos[i]
      const d = String(l.getString('description') || '')
      if (d.toLowerCase().indexOf('vale transporte') === -1) continue
      const valor = l.getFloat('amount') || 0
      total += valor
      // "Vale transporte - Kennedy - 2027-01" -> "Kennedy"
      // ORDEM IMPORTA (bug pego em teste 30/11): se trocar o hífen por espaço
      // antes de remover a competência, a data vira "2027 01" e o replace de
      // "2027-01" não acha mais nada — o nome saía como "Kennedy   2027 01".
      // Por isso: tira a data primeiro, depois o rótulo, depois os hífens.
      let nome = d
        .replace(mesDoDinheiro, ' ')
        .replace(competencia, ' ')
        .replace(/vale transporte/i, ' ')
        .replace(/[-–—]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
      if (!nome) nome = 'Funcionário'
      linhas += '*' + nome + '* — R$ ' + valor.toFixed(2).replace('.', ',') + '\n'
    }

    if (!linhas) return e.next()

    const competenciaBonita = mesDoDinheiro // já vem AAAA-MM
    const mes = competenciaBonita.slice(5)
    const ano = competenciaBonita.slice(0, 4)

    const texto =
      'Bom dia' +
      (nomeDestino ? ', ' + nomeDestino : '') +
      '! Aqui é da RPA Auto Peças. Seguem os valores do vale transporte referentes a ' +
      mes +
      '/' +
      ano +
      ':\n\n' +
      linhas +
      '\n*Total: R$ ' +
      total.toFixed(2).replace('.', ',') +
      '*\n\nQualquer dúvida, é só chamar. Obrigado!'

    // ---------- quando sai ----------
    // ANTES: "daqui a 1 hora" a partir da execução do cron, que roda às 03:00 de
    // Brasília — ou seja, ia acordar o Pedro às 04:00. Agora o aviso sai no
    // ÚLTIMO DIA do mês às 09:00 de Brasília, que é quando o pagamento é feito.
    // Se o cálculo rodar depois desse horário, sai 1 hora depois de ficar pronto
    // (nunca no passado, senão o disparo nunca vence).
    let quando = ''
    try {
      const agoraBr = new Date(Date.now() - 3 * 3600 * 1000)
      const anoBr = agoraBr.getUTCFullYear()
      const mesBr = agoraBr.getUTCMonth() + 1
      const diaBr = agoraBr.getUTCDate()
      const horaBr = agoraBr.getUTCHours()

      const ultimoDiaDoMes = new Date(Date.UTC(anoBr, mesBr, 0)).getUTCDate()
      const ehUltimoDia = diaBr === ultimoDiaDoMes

      // ⚠️ CORRIGIDO 01/12: o "senão" era "daqui a 1 hora", e isso mandou a
      // mensagem do vale para o Pedro às 03:00 da manhã de 01/12 — fora da
      // regra dele ("paga no último dia do mês o vale do mês seguinte").
      // O aviso SÓ pode sair no último dia do mês. Se o cálculo rodar em
      // qualquer outro dia, o agendamento fica para o último dia do mês corrente.
      let alvoMs
      if (ehUltimoDia && horaBr < 9) {
        // hoje mesmo, às 09:00 BRT
        alvoMs = Date.UTC(anoBr, mesBr - 1, diaBr, 12, 0, 0)
      } else if (ehUltimoDia) {
        // último dia, mas já passou das 9h: sai em 1 hora ainda hoje
        alvoMs = Date.now() + 60 * 60 * 1000
      } else {
        // qualquer outro dia: espera o ÚLTIMO DIA deste mês às 09:00 BRT
        alvoMs = Date.UTC(anoBr, mesBr, ultimoDiaDoMes, 12, 0, 0)
      }
      // nunca no passado, senão o disparo nunca vence
      if (alvoMs < Date.now()) alvoMs = Date.now() + 60 * 60 * 1000
      quando = new Date(alvoMs).toISOString()
    } catch (eQ) {
      quando = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    }

    try {
      const col = $app.findCollectionByNameOrId('scheduled_messages')
      const novo = new Record(col)
      novo.set('phone', telefoneDestino)
      novo.set('recipient_name', nomeDestino)
      novo.set('message', texto)
      novo.set('send_at', quando)
      novo.set('status', 'pendente')
      novo.set('kind', marcador)
      novo.set('attempts', 0)
      novo.set(
        'notes',
        'Gerado automaticamente pelo cálculo do vale transporte (' + competencia + ')',
      )
      $app.save(novo)

      console.log(
        '[VALE-AVISO-AGENDADO]',
        JSON.stringify({
          competenciaPagamento: competencia,
          competenciaDoDinheiro: mesDoDinheiro,
          total: total,
          destino: nomeDestino,
          enviaEm: quando,
        }),
      )

      // ---------- cópia para o dono (pedido 30/11) ----------
      // Ele confere o que está indo para quem paga antes de o pagamento subir.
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
        try {
          const cp = new Record(col)
          cp.set('phone', copiaTel)
          cp.set('recipient_name', copiaNome)
          cp.set(
            'message',
            '🔔 *CÓPIA* — esta é a mensagem que vai para ' +
              (nomeDestino || 'quem paga') +
              ':\n\n' +
              texto,
          )
          cp.set('send_at', quando)
          cp.set('status', 'pendente')
          cp.set('kind', marcador + ':copia')
          cp.set('attempts', 0)
          cp.set('notes', 'Cópia do aviso do vale transporte para o dono.')
          $app.save(cp)
          console.log('[VALE-AVISO-COPIA] ' + JSON.stringify({ para: copiaNome, em: quando }))
        } catch (eCopia) {
          console.log('[VALE-AVISO-ERR-COPIA] ' + String(eCopia).slice(0, 150))
        }
      }
    } catch (errSched) {
      console.log('[VALE-AVISO-ERR-AGENDAR] ' + String(errSched).slice(0, 200))
    }
  } catch (errGeral) {
    console.log('[VALE-AVISO-ERR] ' + String(errGeral).slice(0, 200))
  }

  return e.next()
}, 'accounts_payable')
