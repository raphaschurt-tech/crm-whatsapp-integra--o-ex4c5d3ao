// TRAVA DO ORÇAMENTO E DA OS DEPOIS DE APROVADO
//
// DECISÃO DO RAPHAEL (08/12/2026, voz):
//   "a partir do momento que a gente aprovou, virou OS, não pode ser mexido mais,
//    nem na OS e nem no orçamento. Tem que bloquear. Para fazer alteração, tem que
//    cancelar a OS, ele fica em aberto novamente o orçamento e aí faz alteração."
//
// Por que existe este arquivo: a tela sozinha não basta. Qualquer rota, script ou
// chamada direta à API poderia alterar o orçamento por baixo e deixar o orçamento
// com valor diferente da OS já aberta — foi o problema que ele apontou.
//
// O QUE É BLOQUEADO
//   1. `quote_items` — criar, editar ou excluir item de orçamento que já está
//      aprovado/pago ou que já tem OS viva.
//   2. `quotes` — editar o orçamento nesse mesmo estado, EXCETO o status
//      (é por ele que a tela aprova) e os campos de aprovação.
//
// O QUE NÃO É BLOQUEADO
//   • qualquer coisa na OS (commercial_status, forma de pagamento, observação):
//     ele mesmo decidiu que a forma de pagamento continua editável até faturar.
//   • orçamento em rascunho / enviado / rejeitado.
//
// Regra do JSVM do Skip Cloud: cada callback roda em pool de VM separado, então
// toda a lógica é inline aqui dentro — nada de função de topo compartilhada.

onRecordCreateRequest((e) => {
  const rec = e.record
  const quoteId = String(rec.getString('quote') || '')
  if (!quoteId) return e.next()

  let quote = null
  try {
    quote = $app.findRecordById('quotes', quoteId)
  } catch (_) {
    return e.next()
  }
  if (!quote) return e.next()

  const status = String(quote.getString('status') || '')
    .toLowerCase()
    .trim()
  const numero = quote.getString('number') || quoteId

  if (status === 'aprovado' || status === 'pago') {
    console.log('[QUOTE-TRAVADO-ITEM]', JSON.stringify({ orcamento: numero, acao: 'criar' }))
    throw new BadRequestError(
      'O orçamento ' +
        numero +
        ' já está aprovado, então não dá para adicionar item nele. Cancele a OS para voltar a editar.',
    )
  }

  let osViva = []
  try {
    osViva = $app.findRecordsByFilter(
      'orders',
      "quote_id = {:qid} && commercial_status != 'cancelado'",
      '-created',
      1,
      0,
      { qid: quoteId },
    )
  } catch (_) {
    osViva = []
  }
  if (osViva && osViva.length > 0) {
    console.log('[QUOTE-TRAVADO-ITEM]', JSON.stringify({ orcamento: numero, acao: 'criar' }))
    throw new BadRequestError(
      'O orçamento ' +
        numero +
        ' já virou OS (' +
        osViva[0].getString('code') +
        '). Cancele a OS para voltar a editar o orçamento.',
    )
  }

  return e.next()
}, 'quote_items')

onRecordUpdateRequest((e) => {
  const rec = e.record
  const quoteId = String(rec.getString('quote') || '')
  if (!quoteId) return e.next()

  let quote = null
  try {
    quote = $app.findRecordById('quotes', quoteId)
  } catch (_) {
    return e.next()
  }
  if (!quote) return e.next()

  const status = String(quote.getString('status') || '')
    .toLowerCase()
    .trim()
  const numero = quote.getString('number') || quoteId

  if (status === 'aprovado' || status === 'pago') {
    console.log('[QUOTE-TRAVADO-ITEM]', JSON.stringify({ orcamento: numero, acao: 'editar' }))
    throw new BadRequestError(
      'O orçamento ' +
        numero +
        ' já está aprovado, então não dá para alterar item nele. Cancele a OS para voltar a editar.',
    )
  }

  let osViva = []
  try {
    osViva = $app.findRecordsByFilter(
      'orders',
      "quote_id = {:qid} && commercial_status != 'cancelado'",
      '-created',
      1,
      0,
      { qid: quoteId },
    )
  } catch (_) {
    osViva = []
  }
  if (osViva && osViva.length > 0) {
    console.log('[QUOTE-TRAVADO-ITEM]', JSON.stringify({ orcamento: numero, acao: 'editar' }))
    throw new BadRequestError(
      'O orçamento ' +
        numero +
        ' já virou OS (' +
        osViva[0].getString('code') +
        '). Cancele a OS para voltar a editar o orçamento.',
    )
  }

  return e.next()
}, 'quote_items')

onRecordDeleteRequest((e) => {
  const rec = e.record
  const quoteId = String(rec.getString('quote') || '')
  if (!quoteId) return e.next()

  let quote = null
  try {
    quote = $app.findRecordById('quotes', quoteId)
  } catch (_) {
    return e.next()
  }
  if (!quote) return e.next()

  const status = String(quote.getString('status') || '')
    .toLowerCase()
    .trim()
  const numero = quote.getString('number') || quoteId

  if (status === 'aprovado' || status === 'pago') {
    console.log('[QUOTE-TRAVADO-ITEM]', JSON.stringify({ orcamento: numero, acao: 'excluir' }))
    throw new BadRequestError(
      'O orçamento ' +
        numero +
        ' já está aprovado, então não dá para excluir item nele. Cancele a OS para voltar a editar.',
    )
  }

  let osViva = []
  try {
    osViva = $app.findRecordsByFilter(
      'orders',
      "quote_id = {:qid} && commercial_status != 'cancelado'",
      '-created',
      1,
      0,
      { qid: quoteId },
    )
  } catch (_) {
    osViva = []
  }
  if (osViva && osViva.length > 0) {
    console.log('[QUOTE-TRAVADO-ITEM]', JSON.stringify({ orcamento: numero, acao: 'excluir' }))
    throw new BadRequestError(
      'O orçamento ' +
        numero +
        ' já virou OS (' +
        osViva[0].getString('code') +
        '). Cancele a OS para voltar a editar o orçamento.',
    )
  }

  return e.next()
}, 'quote_items')

// ---------------------------------------------------------------------------
// ORÇAMENTO EM SI: depois de aprovado, só o status e os campos de aprovação
// podem mudar. O resto (itens, totais, cliente, veículo, observação) fica travado.
// ---------------------------------------------------------------------------
onRecordUpdateRequest((e) => {
  const rec = e.record
  let original = null
  try {
    original = rec.original()
  } catch (_) {
    original = null
  }
  if (!original) return e.next()

  const statusOriginal = String(original.getString('status') || '')
    .toLowerCase()
    .trim()
  const numero = original.getString('number') || original.id

  let osViva = []
  try {
    osViva = $app.findRecordsByFilter(
      'orders',
      "quote_id = {:qid} && commercial_status != 'cancelado'",
      '-created',
      1,
      0,
      { qid: rec.id },
    )
  } catch (_) {
    osViva = []
  }
  const temOs = osViva && osViva.length > 0
  const jaAprovado = statusOriginal === 'aprovado' || statusOriginal === 'pago'
  if (!temOs && !jaAprovado) return e.next()

  // Campos que PODEM mudar mesmo travado. Só o necessário para o fluxo de
  // aprovação e para o cancelamento da OS devolver o orçamento a aberto.
  const liberados = {
    status: true,
    approved_at: true,
    approved_how: true,
    rejected_at: true,
    rejection_reason: true,
    define_later: true,
    updated: true,
  }

  const campos = [
    'customer',
    'subtotal',
    'discount',
    'total',
    'notes',
    'vehicle',
    'vehicle_plate',
    'vehicle_km',
    'invoice_mode',
    'payment_method',
    'installments',
  ]

  for (let i = 0; i < campos.length; i++) {
    const c = campos[i]
    if (liberados[c]) continue
    let antes = ''
    let depois = ''
    try {
      antes = JSON.stringify(original.get(c))
      depois = JSON.stringify(rec.get(c))
    } catch (_) {
      continue
    }
    if (antes !== depois) {
      console.log(
        '[QUOTE-TRAVADO-CAMPO]',
        JSON.stringify({
          orcamento: numero,
          campo: c,
          os: temOs ? osViva[0].getString('code') : '',
        }),
      )
      throw new BadRequestError(
        'O orçamento ' +
          numero +
          ' já foi aprovado' +
          (temOs ? ' e virou OS (' + osViva[0].getString('code') + ')' : '') +
          '. Ele está travado: cancele a OS para voltar a editar o orçamento.',
      )
    }
  }

  return e.next()
}, 'quotes')
