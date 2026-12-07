import pb from '@/lib/pocketbase/client'
import { withRetry } from '@/lib/retry'
import { Quote, QuoteItem, Service } from '@/types/crm'

export const getQuotes = async (): Promise<Quote[]> => {
  try {
    return await withRetry(
      () =>
        pb.collection<Quote>('quotes').getFullList({
          sort: '-created',
          expand: 'customer',
        }),
      { retries: 3, delayMs: 800 },
    )
  } catch (error) {
    console.warn('Erro ao carregar orçamentos:', error)
    return []
  }
}

export const getQuote = (id: string) =>
  pb.collection<Quote>('quotes').getOne(id, {
    expand: 'customer',
  })

export const getQuoteItems = (quoteId: string) =>
  pb.collection<QuoteItem>('quote_items').getFullList({
    filter: `quote = "${quoteId}"`,
    expand: 'product,service',
  })

// Cadastro de mao de obra (colecao services), para o orcamento oferecer
// os servicos que ja existem ao digitar.
export const getServices = async (): Promise<Service[]> => {
  try {
    return await withRetry(
      () =>
        pb.collection<Service>('services').getFullList({
          sort: 'service_group,name',
        }),
      { retries: 2, delayMs: 600 },
    )
  } catch (error) {
    console.warn('Erro ao carregar serviços:', error)
    return []
  }
}

/**
 * Verifica se já existe um orçamento recente (últimos X minutos) para o mesmo cliente com o mesmo valor total
 */
export const findRecentDuplicateQuote = async (
  customerId: string,
  total: number,
  excludeQuoteId?: string,
  windowMinutes = 2,
): Promise<Quote | null> => {
  if (!customerId) return null
  try {
    const cutoffDate = new Date(Date.now() - windowMinutes * 60 * 1000).toISOString()
    // Filtra pelo cliente e data de criação >= cutoffDate
    let filter = `customer = "${customerId}" && created >= "${cutoffDate}"`
    if (excludeQuoteId) {
      filter += ` && id != "${excludeQuoteId}"`
    }
    const recentList = await pb.collection<Quote>('quotes').getList(1, 10, {
      filter,
      sort: '-created',
    })

    // Encontra aquele com o mesmo total (considerando arredondamento de centavos)
    const match = recentList.items.find((q) => Math.abs((q.total || 0) - total) < 0.01)
    return match || null
  } catch (err) {
    console.warn('Erro ao verificar orçamentos recentes duplicados:', err)
    return null
  }
}

/**
 * Busca produto por nome ou cria um produto novo no catálogo se não existir
 */
export const findOrCreateProductForPart = async (
  partName: string,
  price: number,
  cost?: number,
  vehicle?: string,
): Promise<string> => {
  const trimmedName = partName.trim()
  try {
    // Tenta encontrar um produto existente com o mesmo nome
    const existing = await pb
      .collection('products')
      .getFirstListItem(`name ~ "${trimmedName.replace(/"/g, '\\"')}"`)
    if (existing && existing.id) {
      return existing.id
    }
  } catch (_) {
    // Não encontrado, vamos criar
  }

  // Gera um SKU amigável
  const cleanPrefix =
    trimmedName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '-')
      .slice(0, 10)
      .replace(/^-+|-+$/g, '') || 'PEC'
  const randomSuffix = Math.random().toString(36).substring(2, 6).toUpperCase()
  const sku = `${cleanPrefix}-${randomSuffix}`

  const desc = vehicle
    ? `Peça avulsa para ${vehicle}`
    : 'Item gerado a partir do Pipeline de Compras'

  try {
    const newProd = await pb.collection('products').create({
      name: trimmedName,
      sku: sku,
      price: price > 0 ? price : 0,
      cost: cost && cost > 0 ? cost : 0,
      stock_quantity: 0,
      min_stock: 0,
      description: desc,
      product_type: 'comprado',
      is_purchased: true,
    })
    return newProd.id
  } catch (err) {
    console.warn('Erro ao criar produto automático no catálogo:', err)
    // Se falhar na criação do produto, busca o primeiro produto qualquer como fallback seguro
    try {
      const fallbackList = await pb.collection('products').getList(1, 1)
      if (fallbackList.items.length > 0) {
        return fallbackList.items[0].id
      }
    } catch {
      /* intentionally ignored */
    }
    return ''
  }
}

export const generateQuoteNumber = async (): Promise<string> => {
  const year = new Date().getFullYear()
  const list = await pb.collection<Quote>('quotes').getList(1, 1, {
    sort: '-created',
  })
  let seq = 1
  if (list.items.length > 0) {
    const lastNum = list.items[0].number
    const parts = lastNum.split('-')
    if (parts.length === 3) {
      const parsed = parseInt(parts[2], 10)
      if (!isNaN(parsed)) seq = parsed + 1
    }
  }
  return `ORC-${year}-${seq.toString().padStart(4, '0')}`
}

type ItemEntrada = {
  item_type?: 'produto' | 'servico'
  product?: string
  service?: string
  service_description?: string
  quantity: number
  unit_price: number
  total: number
}

/**
 * ⚠️ ORCAMENTO VAZIO (07/12/2026 — caso do Pedro, ORC-2026-0035)
 *
 * O que aconteceu: o item foi gravado com um id de produto que nao existia no
 * catalogo. O PocketBase devolveu 400 em `quote_items` e o orcamento ficou
 * salvo com total R$ 75,00 e ZERO itens. A mensagem saiu com a lista vazia, o
 * cliente aprovou e a OS nao abriu — o erro foi engolido no save.
 *
 * Regra nova: orcamento NAO nasce sem itens. Antes de gravar, cada item e
 * conferido; depois de gravar, se algum item falhar, o orcamento e APAGADO e
 * o erro sobe escrito para a tela. Nunca mais "salvou com zero item".
 */
const validarItens = (items: ItemEntrada[]) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(
      'O orçamento está sem itens. Escolha o produto (ou digite o serviço) antes de salvar.',
    )
  }
  items.forEach((it, i) => {
    const linha = i + 1
    if (it.item_type === 'servico') {
      const desc = (it.service_description || '').trim()
      if (!desc) {
        throw new Error(`Item ${linha}: o serviço está sem descrição.`)
      }
    } else if (!it.product) {
      throw new Error(
        `Item ${linha}: escolha o produto no catálogo. Se a peça não existe, cadastre primeiro.`,
      )
    }
    if (!(Number(it.quantity) > 0)) {
      throw new Error(`Item ${linha}: a quantidade precisa ser maior que zero.`)
    }
  })
}

/**
 * Monta o corpo de um item de orcamento.
 * Produto usa a relation `product`; servico usa a descricao livre.
 * O campo do outro tipo NAO e enviado, para nao gravar um relation vazio
 * que o PocketBase recusaria.
 */
const buildItemPayload = (item: ItemEntrada, quoteId: string) => {
  const tipo = item.item_type === 'servico' ? 'servico' : 'produto'
  const base: Record<string, unknown> = {
    quote: quoteId,
    item_type: tipo,
    quantity: item.quantity,
    unit_price: item.unit_price,
    total: item.total,
  }

  if (tipo === 'servico') {
    base.service_description = item.service_description || ''
    base.service = item.service || ''
  } else {
    base.product = item.product || ''
  }

  return base
}

/** Traduz o erro do PocketBase para o que aconteceu na linha. */
const erroDeItem = (err: any, item: ItemEntrada, indice: number): string => {
  const linha = indice + 1
  const detalhe =
    err?.data?.product?.message || err?.data?.quote?.message || err?.message || 'falha ao gravar'
  if (
    item.item_type !== 'servico' &&
    /relation|missing_rel|Failed to find/i.test(String(detalhe))
  ) {
    return `Item ${linha}: o produto escolhido não existe mais no catálogo. Escolha de novo.`
  }
  return `Item ${linha}: ${detalhe}`
}

export const createQuoteWithItems = async (quoteData: Partial<Quote>, items: ItemEntrada[]) => {
  // nenhum orcamento nasce vazio
  validarItens(items)

  if (!quoteData.number) {
    quoteData.number = await generateQuoteNumber()
  }
  if (!quoteData.payment_token) {
    quoteData.payment_token = 'tok_' + Math.random().toString(36).substring(2, 11)
  }

  const newQuote = await pb.collection<Quote>('quotes').create(quoteData)

  try {
    for (let i = 0; i < items.length; i++) {
      try {
        await pb
          .collection<QuoteItem>('quote_items')
          .create(buildItemPayload(items[i], newQuote.id))
      } catch (err: any) {
        console.error('[QUOTE-ITEM-ERRO]', err)
        throw new Error(
          `${erroDeItem(err, items[i], i)} O orçamento não foi salvo — nada ficou pela metade.`,
        )
      }
    }
  } catch (err: any) {
    // desfaz o orcamento vazio: ele nao pode existir sozinho
    try {
      await pb.collection('quotes').delete(newQuote.id)
    } catch (delErr) {
      console.error('[QUOTE-ITEM-ROLLBACK-ERRO]', delErr)
    }
    throw err
  }

  return newQuote
}

export const updateQuoteWithItems = async (
  quoteId: string,
  quoteData: Partial<Quote>,
  items: Array<
    ItemEntrada & {
      id?: string
    }
  >,
) => {
  // editar tambem nao pode deixar orcamento sem item
  validarItens(items)

  const updated = await pb.collection<Quote>('quotes').update(quoteId, quoteData)

  const existingItems = await pb.collection<QuoteItem>('quote_items').getFullList({
    filter: `quote = "${quoteId}"`,
  })

  const newIds = new Set(items.map((i) => i.id).filter(Boolean))
  for (const ex of existingItems) {
    if (!newIds.has(ex.id)) {
      await pb.collection('quote_items').delete(ex.id)
    }
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    try {
      if (item.id) {
        await pb
          .collection<QuoteItem>('quote_items')
          .update(item.id, buildItemPayload(item, quoteId))
      } else {
        await pb.collection<QuoteItem>('quote_items').create(buildItemPayload(item, quoteId))
      }
    } catch (err: any) {
      console.error('[QUOTE-ITEM-ERRO-EDICAO]', err)
      throw new Error(erroDeItem(err, item, i))
    }
  }

  return updated
}

export const updateQuoteStatus = (id: string, status: Quote['status']) =>
  pb.collection<Quote>('quotes').update(id, { status })

export const deleteQuote = (id: string) => pb.collection('quotes').delete(id)

export const sendWhatsAppMessage = async (
  phone: string,
  message: string,
  documentOptions?: {
    document?: string // data:...;base64,... ou URL
    fileName?: string
    isImage?: boolean
    caption?: string
    audioBase64?: string
    audioMimeType?: string
  },
): Promise<{
  ok: boolean
  zapiSuccess: boolean
  zapiHttpStatus?: number
  zapiError?: string | null
  docSent?: boolean
  docError?: string | null
  messageId?: string
}> => {
  return await pb.send('/backend/v1/whatsapp/send-message', {
    method: 'POST',
    body: {
      phone,
      message,
      ...(documentOptions?.document ? { document: documentOptions.document } : {}),
      ...(documentOptions?.fileName ? { fileName: documentOptions.fileName } : {}),
      ...(documentOptions?.isImage !== undefined ? { isImage: documentOptions.isImage } : {}),
      ...(documentOptions?.caption ? { caption: documentOptions.caption } : {}),
      ...(documentOptions?.audioBase64 ? { audioBase64: documentOptions.audioBase64 } : {}),
      ...(documentOptions?.audioMimeType ? { audioMimeType: documentOptions.audioMimeType } : {}),
    },
  })
}

export const sendQuoteEmail = async (
  quoteId: string,
  email: string,
  subject: string,
  message: string,
): Promise<{
  ok: boolean
  sent: boolean
  error?: string | null
}> => {
  return await pb.send('/backend/v1/quotes/send-email', {
    method: 'POST',
    body: { quote_id: quoteId, email, subject, message },
  })
}
