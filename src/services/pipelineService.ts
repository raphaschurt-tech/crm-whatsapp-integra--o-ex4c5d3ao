import pb from '@/lib/pocketbase/client'
import { Customer, Quote, User } from '@/types/crm'
import { getCustomers, updateCustomer } from '@/services/customers'
import { getQuotes } from '@/services/quotes'
import { withRetry } from '@/lib/retry'
import {
  loadWhatsAppConversations,
  WhatsAppCustomer,
  WhatsAppMessage,
  formatActivityTime,
  formatPhoneDisplay,
  isChatSummariesMigrated,
  computeCanonicalPhoneString,
  ChatSummaryRecord,
} from '@/services/whatsappChat'

export type PipelineColumnId =
  | 'fornecedores'
  | 'novo_lead'
  | 'em_atendimento'
  | 'orcamento_enviado'
  | 'aguardando_pagamento'
  | 'fechado'
  | 'perdido'

export interface PipelineColumnDef {
  id: PipelineColumnId
  label: string
  color: string
  badgeBg: string
  borderColor: string
}

export const PIPELINE_COLUMNS: PipelineColumnDef[] = [
  {
    id: 'fornecedores',
    label: 'Fornecedores',
    color: 'text-amber-700',
    badgeBg: 'bg-amber-50 text-amber-700 border-amber-200',
    borderColor: 'border-t-amber-500',
  },
  {
    id: 'novo_lead',
    label: 'Novo Lead',
    color: 'text-sky-700',
    badgeBg: 'bg-sky-50 text-sky-700 border-sky-200',
    borderColor: 'border-t-sky-500',
  },
  {
    id: 'em_atendimento',
    label: 'Em Atendimento',
    color: 'text-amber-700',
    badgeBg: 'bg-amber-50 text-amber-700 border-amber-200',
    borderColor: 'border-t-amber-500',
  },
  {
    id: 'orcamento_enviado',
    label: 'Orçamento Enviado',
    color: 'text-indigo-700',
    badgeBg: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    borderColor: 'border-t-indigo-500',
  },
  {
    id: 'aguardando_pagamento',
    label: 'Aguardando Pagamento',
    color: 'text-purple-700',
    badgeBg: 'bg-purple-50 text-purple-700 border-purple-200',
    borderColor: 'border-t-purple-500',
  },
  {
    id: 'fechado',
    label: 'Fechado',
    color: 'text-emerald-700',
    badgeBg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    borderColor: 'border-t-emerald-500',
  },
  {
    id: 'perdido',
    label: 'Perdido',
    color: 'text-rose-700',
    badgeBg: 'bg-rose-50 text-rose-700 border-rose-200',
    borderColor: 'border-t-rose-500',
  },
]

export interface PipelineCardData {
  customer: Customer
  columnId: PipelineColumnId
  isManualOverride: boolean
  lastInteractionText: string
  lastInteractionDate: Date | null
  lastInteractionTimestamp: number
  stageEnteredTimestamp: number
  activeQuote: Quote | null
  allQuotes: Quote[]
  totalQuoteAmount: number
  whatsappConversation: WhatsAppCustomer | null
  activePurchaseCount?: number
  firstActivePurchaseId?: string
  /**
   * Última mensagem recebida é do cliente e ainda não respondida.
   * Alimenta a bolinha verde do card no funil (pedido dele 08/12).
   */
  hasUnreadFromClient?: boolean
  /**
   * Cliente tem conversa de WhatsApp conhecida (chat_summaries).
   * Usado para saber se a bolinha pode existir naquele card.
   */
  hasConversation?: boolean
}

/**
 * Normaliza número de telefone para busca e mapeamento
 */
function normalizeDigits(phone?: string): string {
  if (!phone) return ''
  return phone.replace(/\D/g, '')
}

/**
 * Calcula a coluna automática com base nos quotes e interações do WhatsApp
 */
export function deriveAutoStatus(
  customer: Customer,
  customerQuotes: Quote[],
  whatsappConv?: WhatsAppCustomer | null,
): PipelineColumnId {
  // 0. Se for fornecedor, fica na coluna de fornecedores e nunca participa das transições automáticas de lead
  if (customer.customer_type === 'fornecedor') {
    return 'fornecedores'
  }

  // 1. Se tem orçamento pago -> "fechado"
  const hasPaidQuote = customerQuotes.some((q) => q.status === 'pago')
  if (hasPaidQuote) {
    return 'fechado'
  }

  // 2. Se tem link gerado ou aprovado aguardando pagamento
  // status 'aprovado' ou tem payment_link ou token ativo em orçamento enviado/aprovado
  const hasAwaitingPayment = customerQuotes.some(
    (q) =>
      q.status === 'aprovado' ||
      ((q.status === 'enviado' || (q.status as string) === 'aprovado') &&
        Boolean(q.payment_link?.trim())),
  )
  if (hasAwaitingPayment) {
    return 'aguardando_pagamento'
  }

  // 3. Se tem orçamento enviado
  const hasSentQuote = customerQuotes.some((q) => q.status === 'enviado')
  if (hasSentQuote) {
    return 'orcamento_enviado'
  }

  // Se tem apenas rascunho de orçamento, também pode ser considerado em atendimento
  const hasAnyQuote = customerQuotes.length > 0

  // 4. Se tem interação de WhatsApp (campo persistido no card/contato ou conversa em memória)
  const hasPersistedMessage = Boolean(customer.first_message_at || customer.last_interaction_at)
  const hasConvMessage = Boolean(whatsappConv && whatsappConv.messages.length > 0)
  const hasInteraction = hasPersistedMessage || hasConvMessage || hasAnyQuote

  if (hasInteraction) {
    return 'em_atendimento'
  }

  // 5. Novo lead por padrão (caso pipeline_status seja novo_lead)
  return 'novo_lead'
}

/**
 * Carrega e monta o pipeline otimizado utilizando os campos persistidos do customer (first_message_at, last_interaction_at)
 * Aposenta a varredura completa de ~10 mil mensagens do WhatsApp a cada abertura do funil.
 */
export async function loadPipelineBoardData(): Promise<{
  cards: PipelineCardData[]
  customers: Customer[]
  quotes: Quote[]
  whatsappConversations: WhatsAppCustomer[]
}> {
  // Executa as consultas com backoff e retries aumentados para absorver limites de taxa
  // Não carrega mais todas as 11+ páginas de mensagens do WhatsApp aqui
  const [customers, quotes, purchaseRequests, summariesMigrated] = await Promise.all([
    withRetry(() => getCustomers(), { retries: 4, delayMs: 1000 }).catch((err) => {
      console.warn('Erro ao carregar customers para o Pipeline:', err)
      return [] as Customer[]
    }),
    withRetry(() => getQuotes(), { retries: 4, delayMs: 1000 }).catch((err) => {
      console.warn('Erro ao carregar quotes para o Pipeline:', err)
      return [] as Quote[]
    }),
    withRetry(
      () => pb.collection('purchase_requests').getFullList({ filter: 'status != "entregue"' }),
      {
        retries: 3,
        delayMs: 800,
      },
    ).catch(() => [] as any[]),
    isChatSummariesMigrated().catch(() => false),
  ])

  // Se o cut-over estiver ativo, carregar os resumos em lote leve (chat_summaries)
  // Passo 4: deriva elegibilidade (tem_mensagens), última interação (last_message_at)
  // e entrada em "Em atendimento" (first_message_at) dos RESUMOS — sem varrer mensagens.
  const summariesMap = new Map<string, ChatSummaryRecord>()
  if (summariesMigrated) {
    try {
      const allSummaries = await withRetry(
        () =>
          pb.collection<ChatSummaryRecord>('chat_summaries').getFullList({
            filter: 'tem_mensagens = true',
          }),
        { retries: 2, delayMs: 400 },
      ).catch(() => [] as ChatSummaryRecord[])

      for (const sum of allSummaries) {
        if (sum.canonical_phone) {
          summariesMap.set(sum.canonical_phone, sum)
        }
      }
    } catch (err) {
      console.warn('[PIPELINE] Falha ao carregar chat_summaries, usando campos do customer:', err)
    }
  }

  // Mapear solicitações de compras ativas (em andamento) por cliente
  const activePurchasesByCustomer = new Map<string, any[]>()
  for (const pr of purchaseRequests) {
    if (!pr.customer) continue
    const list = activePurchasesByCustomer.get(pr.customer) || []
    list.push(pr)
    activePurchasesByCustomer.set(pr.customer, list)
  }

  // Agrupar orçamentos por customerId
  const quotesByCustomer = new Map<string, Quote[]>()
  for (const q of quotes) {
    if (!q.customer) continue
    const list = quotesByCustomer.get(q.customer) || []
    list.push(q)
    quotesByCustomer.set(q.customer, list)
  }

  // Regra: Contatos importados criados sem pipeline_status não entram no Pipeline.
  // Somente clientes com pipeline_status preenchido (ou com orçamentos/interações reais) devem aparecer no Pipeline.
  // Clientes com interação > 60 dias continuam 100% elegíveis para o funil através de first_message_at / last_interaction_at.
  // E clientes com deleted=true nunca aparecem no Pipeline.
  const activeCustomers = customers.filter((c) => {
    if (c.deleted) return false
    const rawStatus = (c.pipeline_status || '').trim()
    const hasQuotes = (quotesByCustomer.get(c.id) || []).length > 0

    // Passo 4: elegibilidade (tem_mensagens) lida de chat_summaries se disponível
    const cPhone = computeCanonicalPhoneString(c.phone || '')
    const summary = cPhone ? summariesMap.get(cPhone) : undefined
    const summaryHasMessages = Boolean(summary?.tem_mensagens)

    const hasMessages = Boolean(summaryHasMessages || c.first_message_at || c.last_interaction_at)
    // Se o cliente não tem pipeline_status e também não tem interação/orçamento (ex: acabou de ser importado), fica fora do funil
    if (!rawStatus && !hasQuotes && !hasMessages) {
      return false
    }
    return true
  })

  const cards: PipelineCardData[] = activeCustomers.map((customer) => {
    const custQuotes = quotesByCustomer.get(customer.id) || []
    // Ordenar orçamentos do cliente por data mais recente
    custQuotes.sort((a, b) => new Date(b.created).getTime() - new Date(a.created).getTime())

    // Determinar última interação (data e timestamp)
    let lastInteractionTimestamp = new Date(customer.created).getTime()
    let lastInteractionDate: Date = new Date(customer.created)
    let lastInteractionText = formatActivityTime(customer.created)

    // Se houver interação gravada no contato ou em chat_summaries (Passo 4: last_message_at)
    const cPhone = computeCanonicalPhoneString(customer.phone || '')
    const summary = cPhone ? summariesMap.get(cPhone) : undefined

    if (summary?.last_message_at) {
      const sumLastTime = new Date(summary.last_message_at).getTime()
      if (sumLastTime > lastInteractionTimestamp) {
        lastInteractionTimestamp = sumLastTime
        lastInteractionDate = new Date(sumLastTime)
        lastInteractionText = formatActivityTime(lastInteractionDate)
      }
    } else if (customer.last_interaction_at) {
      const persistedInteractionTime = new Date(customer.last_interaction_at).getTime()
      if (persistedInteractionTime > lastInteractionTimestamp) {
        lastInteractionTimestamp = persistedInteractionTime
        lastInteractionDate = new Date(persistedInteractionTime)
        lastInteractionText = formatActivityTime(lastInteractionDate)
      }
    }

    // Se houver orçamento mais recente
    if (custQuotes.length > 0) {
      const latestQuoteTime = new Date(custQuotes[0].created).getTime()
      if (latestQuoteTime > lastInteractionTimestamp) {
        lastInteractionTimestamp = latestQuoteTime
        lastInteractionDate = new Date(latestQuoteTime)
        lastInteractionText = formatActivityTime(lastInteractionDate)
      }
    }

    // Orçamento em destaque (o mais recente ou com maior valor ativo)
    const activeQuote = custQuotes[0] || null
    const totalQuoteAmount = custQuotes.reduce((acc, q) => acc + (q.total || 0), 0)

    // Determinar coluna
    const isSupplier = customer.customer_type === 'fornecedor'
    const rawManualStatus = (customer.pipeline_status || '').trim()
    const isValidManual = PIPELINE_COLUMNS.some((col) => col.id === rawManualStatus)
    const isManualOverride = isValidManual && rawManualStatus.length > 0
    let columnId: PipelineColumnId = isManualOverride
      ? (rawManualStatus as PipelineColumnId)
      : deriveAutoStatus(customer, custQuotes, null)

    // Fornecedores nunca devem cair em etapas de vendas automáticas.
    // Se não tiver override manual, ou se tiver override inválido, fica em 'fornecedores'.
    if (isSupplier && !isManualOverride) {
      columnId = 'fornecedores'
    }

    // Determinar timestamp de entrada na etapa atual:
    // Se o cliente tem status manual salvo no backend (override), customer.updated reflete quando o status foi modificado/movido.
    // Se o status foi derivado automaticamente por eventos de vendas/atendimento:
    // - Para fechado: data em que o orçamento pago foi aprovado/pago (updated do quote pago)
    // - Para aguardando_pagamento: data em que o link foi gerado ou quote aprovado
    // - Para orcamento_enviado: data do envio do orçamento (created ou updated do quote enviado)
    // - Para em_atendimento: timestamp da primeira mensagem real (first_message_at) ou primeiro orçamento
    // - Para novo_lead ou fornecedores: data de cadastro/criação do cliente
    let stageEnteredTimestamp = new Date(customer.updated || customer.created).getTime()
    if (!isManualOverride) {
      if (columnId === 'fechado') {
        const paidQuote = custQuotes.find((q) => q.status === 'pago')
        if (paidQuote) {
          stageEnteredTimestamp = new Date(paidQuote.updated || paidQuote.created).getTime()
        }
      } else if (columnId === 'aguardando_pagamento') {
        const awaitingQuote = custQuotes.find(
          (q) =>
            q.status === 'aprovado' ||
            ((q.status === 'enviado' || (q.status as string) === 'aprovado') &&
              Boolean(q.payment_link?.trim())),
        )
        if (awaitingQuote) {
          stageEnteredTimestamp = new Date(awaitingQuote.updated || awaitingQuote.created).getTime()
        }
      } else if (columnId === 'orcamento_enviado') {
        const sentQuote = custQuotes.find((q) => q.status === 'enviado')
        if (sentQuote) {
          stageEnteredTimestamp = new Date(sentQuote.updated || sentQuote.created).getTime()
        }
      } else if (columnId === 'em_atendimento') {
        // Momento em que entrou em atendimento: primeira mensagem real do WhatsApp (first_message_at) ou primeiro orçamento
        let firstInteraction = new Date(customer.created).getTime()
        if (summary?.first_message_at) {
          const sumFirstTime = new Date(summary.first_message_at).getTime()
          if (sumFirstTime > 0) {
            firstInteraction = sumFirstTime
          }
        } else if (customer.first_message_at) {
          const firstMsgTime = new Date(customer.first_message_at).getTime()
          if (firstMsgTime > 0) {
            firstInteraction = firstMsgTime
          }
        }
        if (custQuotes.length > 0) {
          const earliestQuote = custQuotes[custQuotes.length - 1]
          const quoteTime = new Date(earliestQuote.created).getTime()
          if (quoteTime > 0 && quoteTime < firstInteraction) {
            firstInteraction = quoteTime
          }
        }
        stageEnteredTimestamp = firstInteraction
      } else if (columnId === 'novo_lead' || columnId === 'fornecedores') {
        stageEnteredTimestamp = new Date(customer.created).getTime()
      }
    }

    const custPurchases = activePurchasesByCustomer.get(customer.id) || []

    // ---- Bolinha de mensagem nova (pedido dele 08/12) ----
    // Regra: a última mensagem da conversa é do CLIENTE (inbound) e ele ainda não
    // respondeu/resolveu. `last_message_direction` é gravado no chat_summaries pelo
    // hook webhook_collection_received.js a cada mensagem que chega.
    // A bolinha NÃO usa unread_count: medido em 08/12, 122 das 257 conversas com
    // badge tinham last_message_direction = 'outbound' (badge velho que nunca
    // zerou). O critério confiável é o sentido da última mensagem:
    //   'inbound'  -> o cliente falou por último e ainda não foi respondido -> bolinha
    //   'outbound' -> a última foi nossa -> sem bolinha
    // Confirmado contra o banco: 220 conversas inbound, todas com conversa real.
    const hasConversation = Boolean(summary && summary.tem_mensagens)
    const inboundUltima = String(summary?.last_message_direction || '').toLowerCase() === 'inbound'
    // Janela: mensagem de mais de 30 dias não é "mensagem nova". Medido em 08/12:
    // das 220 conversas com a última mensagem do cliente, 83 eram de mais de 30
    // dias (conversa fria) e 21 tinham menos de 24h.
    const BOLINHA_JANELA_DIAS = 30
    let recente = true
    const ultimaEm = summary?.last_message_at ? new Date(summary.last_message_at).getTime() : 0
    if (ultimaEm > 0) {
      recente = Date.now() - ultimaEm <= BOLINHA_JANELA_DIAS * 24 * 60 * 60 * 1000
    }
    const hasUnreadFromClient =
      Boolean(summary && summary.tem_mensagens) && inboundUltima && recente

    return {
      customer,
      columnId,
      isManualOverride,
      lastInteractionText,
      lastInteractionDate,
      lastInteractionTimestamp,
      stageEnteredTimestamp,
      activeQuote,
      allQuotes: custQuotes,
      totalQuoteAmount,
      whatsappConversation: null,
      activePurchaseCount: custPurchases.length,
      firstActivePurchaseId: custPurchases[0]?.id,
      hasUnreadFromClient,
      hasConversation,
    }
  })

  return {
    cards,
    customers,
    quotes,
    whatsappConversations: [],
  }
}

/**
 * Atualiza o status do pipeline do cliente no PocketBase.
 * Se targetColumn for vazio ou 'auto', remove o override e volta ao cálculo automático.
 */
export async function updateCustomerPipelineStatus(
  customerId: string,
  targetColumn: PipelineColumnId | '',
  lostReasonData?: {
    lost_reason?: string
    lost_reason_detail?: string
  },
): Promise<Customer> {
  const payload: Partial<Customer> = {
    pipeline_status: targetColumn,
  }

  if (targetColumn === 'perdido') {
    if (lostReasonData?.lost_reason) {
      payload.lost_reason = lostReasonData.lost_reason
      payload.lost_reason_detail = lostReasonData.lost_reason_detail || ''
    }
  } else {
    // Ao mover para qualquer outra coluna diferente de Perdido, limpa lost_reason e lost_reason_detail
    payload.lost_reason = ''
    payload.lost_reason_detail = ''
  }

  return updateCustomer(customerId, payload)
}
