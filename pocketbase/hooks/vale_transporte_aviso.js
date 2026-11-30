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
    const marcador = 'vale_transporte:' + competencia
    try {
      const jaExiste = $app.findFirstRecordByFilter(
        'scheduled_messages',
        'kind = {:k} && status != "cancelado"',
        { k: marcador },
      )
      if (jaExiste) {
        console.log('[VALE-AVISO] já agendado para ' + competencia)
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
      let nome = d
        .replace(/vale transporte/i, '')
        .replace(/-/g, ' ')
        .trim()
      nome = nome.replace(competencia, '').trim()
      if (!nome) nome = 'Funcionário'
      linhas += '*' + nome + '* — R$ ' + valor.toFixed(2).replace('.', ',') + '\n'
    }

    if (!linhas) return e.next()

    const competenciaBonita = competencia // já vem AAAA-MM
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

    // ---------- agenda para hoje, daqui a 1 hora ----------
    const quando = new Date(Date.now() - 3 * 3600 * 1000 + 60 * 60 * 1000)
      .toISOString()
      .replace('Z', '-03:00')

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
        JSON.stringify({ competencia: competencia, total: total, destino: nomeDestino }),
      )
    } catch (errSched) {
      console.log('[VALE-AVISO-ERR-AGENDAR] ' + String(errSched).slice(0, 200))
    }
  } catch (errGeral) {
    console.log('[VALE-AVISO-ERR] ' + String(errGeral).slice(0, 200))
  }

  return e.next()
}, 'accounts_payable')
