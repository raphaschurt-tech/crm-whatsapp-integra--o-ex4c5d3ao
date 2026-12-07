import pb from '@/lib/pocketbase/client'
import { withRetry } from '@/lib/retry'
import { extractSearchTokens, normalizeSearchText } from '@/lib/fuzzySearch'
import { Product } from '@/types/crm'

export const getProducts = async (): Promise<Product[]> => {
  try {
    return await withRetry(() => pb.collection<Product>('products').getFullList({ sort: 'name' }), {
      retries: 3,
      delayMs: 800,
    })
  } catch (error) {
    console.warn('Erro ao carregar produtos:', error)
    return []
  }
}

// Correção 5: busca PAGINADA retrocompatível (perPage <= 50, requestKey null).
// getProducts() continua existindo e retornando Product[] para os chamadores antigos
// (FamilyList, combos, etiquetas) — esta função nova é usada pela tela de Produtos.
export interface SearchProductsOptions {
  term?: string
  page?: number
  perPage?: number
}

export interface SearchProductsResult {
  items: Product[]
  totalItems: number
  totalPages: number
  page: number
  perPage: number
}

export const searchProducts = async (
  opts: SearchProductsOptions = {},
): Promise<SearchProductsResult> => {
  const { term = '', page = 1, perPage = 50 } = opts
  const filter = buildRawProductFilter(term)

  try {
    const res = await withRetry(
      () =>
        pb.collection<Product>('products').getList(page, perPage, {
          filter: filter || undefined,
          sort: 'name',
          requestKey: null, // NUNCA deixar requestKey automático aqui
        }),
      { retries: 2, delayMs: 400 },
    )

    return {
      items: res.items,
      totalItems: res.totalItems,
      totalPages: res.totalPages,
      page: res.page,
      perPage: res.perPage,
    }
  } catch (error) {
    console.warn('Erro na busca paginada de produtos:', error)
    return { items: [], totalItems: 0, totalPages: 0, page, perPage }
  }
}

export interface SearchRawProductsOptions {
  term?: string
  family?: string
  page?: number
  perPage?: number
}

export interface SearchRawProductsResult {
  items: Product[]
  totalItems: number
  totalPages: number
  page: number
  perPage: number
}

/**
 * Campos onde o termo digitado é procurado.
 *
 * IMPORTANTE: `sou_family` NÃO entra aqui. A família é uma categoria larga do SOU.IS
 * ("BUCHA DA BANDEJA" tem 1.011 itens, incluindo amortecedor, batente, braço...), então
 * buscá-la por termo trazia produto que não tem a palavra no nome — ex.: buscar
 * "bucha bandeja" devolvia AMORTECEDOR 7869 e BATENTE 8221 antes das buchas.
 * A família continua existindo como FILTRO próprio (parâmetro `family`).
 *
 * `description` e `supplier` também ficam de fora: são iguais em 100% do catálogo
 * ("Produto SOU.IS sincronizado..." / "SOU.IS"), então qualquer palavra deles casaria com tudo.
 */
export const PRODUCT_SEARCH_FIELDS = [
  'sku',
  'name',
  'reduced_code',
  'barcode',
  'location_1',
  'location_2',
  'location_3',
  'brand',
] as const

/**
 * Monta o filtro do PocketBase para a busca de produtos crua sob demanda.
 *
 * Requisitos:
 * 1. Tokeniza o termo com extractSearchTokens (ignora stopwords a menos que só haja stopwords).
 * 2. Normaliza cada token com normalizeSearchText e sanitiza aspas/contrabarras.
 * 3. Para cada token, gera uma cláusula OR sobre os campos de PRODUCT_SEARCH_FIELDS.
 * 4. Une as cláusulas dos tokens com AND (todas as palavras devem bater em qualquer campo, em qualquer ordem).
 * 5. Combina com o filtro de família (se selecionada).
 */
export function buildRawProductFilter(term: string = '', family: string = ''): string {
  const filterClauses: string[] = []

  const cleanFamily = family.trim().replace(/['"\\\\]/g, '')
  if (cleanFamily && cleanFamily !== 'all') {
    filterClauses.push(`sou_family = '${cleanFamily}'`)
  }

  // Tokeniza o termo digitado usando o mesmo extrator do fuzzySearch (trata stopwords)
  const rawTokens = extractSearchTokens(term)

  if (rawTokens.length > 0) {
    const tokenClauses = rawTokens
      .map((t) => {
        // Normaliza (sem acento, minúsculo) e remove caracteres perigosos para o filtro do PocketBase
        const clean = normalizeSearchText(t).replace(/['"\\\\]/g, '')
        if (!clean) return null

        const fieldClauses = PRODUCT_SEARCH_FIELDS.map((f) => `${f} ~ '${clean}'`)
        return `(${fieldClauses.join(' || ')})`
      })
      .filter((clause): clause is string => Boolean(clause))
    if (tokenClauses.length > 0) {
      // Exige que todos os tokens sejam satisfeitos (AND entre tokens)
      filterClauses.push(tokenClauses.join(' && '))
    }
  }

  if (filterClauses.length === 0) return ''
  return filterClauses.length === 1 ? filterClauses[0] : `(${filterClauses.join(') && (')})`
}

/**
 * Busca de produtos CRUA sob demanda para inventário / impressão de etiquetas.
 * - SEM allowlist de famílias
 * - SEM ai_excluded_skus
 * - INCLUI inativos (is_active = false)
 * - Busca por SKU, nome, localização ou família com tolerância multi-termo (AND de tokens em qualquer ordem)
 * - Suporta paginação e busca completa do conjunto filtrado
 */
export const searchRawProducts = async (
  options: SearchRawProductsOptions = {},
): Promise<SearchRawProductsResult> => {
  const { term = '', family = '', page = 1, perPage = 50 } = options

  const filter = buildRawProductFilter(term, family)

  try {
    const res = await withRetry(
      () =>
        pb.collection<Product>('products').getList(page, perPage, {
          filter: filter || undefined,
          sort: 'name',
          requestKey: null,
        }),
      { retries: 2, delayMs: 400 },
    )

    return {
      items: res.items,
      totalItems: res.totalItems,
      totalPages: res.totalPages,
      page: res.page,
      perPage: res.perPage,
    }
  } catch (error) {
    console.warn('Erro na busca crua de produtos:', error)
    return {
      items: [],
      totalItems: 0,
      totalPages: 0,
      page,
      perPage,
    }
  }
}

/**
 * Retorna TODOS os produtos correspondentes ao filtro atual (usado no botão "Selecionar todos filtrados").
 * Busca apenas do conjunto filtrado sob demanda sem carregar o catálogo global.
 */
export const getAllRawFilteredProducts = async (
  options: Omit<SearchRawProductsOptions, 'page' | 'perPage'> = {},
): Promise<Product[]> => {
  const { term = '', family = '' } = options
  const filter = buildRawProductFilter(term, family)

  try {
    return await withRetry(
      () =>
        pb.collection<Product>('products').getFullList({
          filter: filter || undefined,
          sort: 'name',
          requestKey: null,
        }),
      { retries: 2, delayMs: 400 },
    )
  } catch (error) {
    console.warn('Erro ao obter produtos filtrados completos:', error)
    return []
  }
}

export const getProduct = (id: string) => pb.collection<Product>('products').getOne(id)

export const createProduct = (data: Partial<Product>) =>
  pb.collection<Product>('products').create(data)

export const updateProduct = (id: string, data: Partial<Product>) =>
  pb.collection<Product>('products').update(id, data)

export const deleteProduct = (id: string) => pb.collection('products').delete(id)

/**
 * CUSTO DO PRODUTO (07/12/2026) — so o administrador ve e grava.
 * O campo `cost` (e price_110/price_130) saiu da API publica: um colaborador
 * logado nao recebe esses campos. A tela de produto usa estas funcoes, que
 * batem na rota /backend/v1/products/custo (ela mesma confere role=admin).
 */
export const getProductCost = async (
  id: string,
): Promise<{ cost: number; price_110: number; price_130: number } | null> => {
  try {
    const r = await pb.send<{ ok: boolean; cost: number; price_110: number; price_130: number }>(
      '/backend/v1/products/custo',
      { method: 'POST', body: { acao: 'ver', id } },
    )
    if (!r || !r.ok) return null
    return { cost: r.cost || 0, price_110: r.price_110 || 0, price_130: r.price_130 || 0 }
  } catch (_) {
    return null
  }
}

export const saveProductCost = async (
  id: string,
  dados: { cost?: number; price_110?: number; price_130?: number },
): Promise<boolean> => {
  try {
    const r = await pb.send<{ ok: boolean }>('/backend/v1/products/custo', {
      method: 'POST',
      body: { acao: 'gravar', id, ...dados },
    })
    return Boolean(r && r.ok)
  } catch (_) {
    return false
  }
}
