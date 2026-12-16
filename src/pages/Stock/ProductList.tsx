import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Plus,
  Search,
  X,
  RefreshCw,
  Edit,
  Trash2,
  Package,
  ShoppingCart,
  Factory,
  Boxes,
  Check,
  AlertCircle,
  Printer,
  CheckSquare,
  Square,
} from 'lucide-react'
import { searchProducts, deleteProduct } from '@/services/products'
import { PrintLabelsModal } from '@/components/PrintLabelsModal'
import { ProductCatalogGrid } from '@/components/Products/ProductCatalogGrid'
import pb from '@/lib/pocketbase/client'
import { syncStock, lookupStock } from '@/services/stock'
import { Product } from '@/types/crm'
import { matchProductSearch } from '@/lib/fuzzySearch'
import { formatCurrency } from '@/lib/whatsapp'
import { useRealtime } from '@/hooks/use-realtime'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'

import { useTabs } from '@/contexts/TabsContext'

export default function ProductList() {
  const navigate = useNavigate()
  const { activeTab, updateTabState, updateTabTitle } = useTabs()
  const [products, setProducts] = useState<Product[]>([])

  // Restaura estado salvo da aba se existir
  const [search, setSearch] = useState<string>(() => (activeTab?.state?.search as string) || '')
  // Correção 5: debounce da busca — 'search' é o valor digitado; 'searchInput' (debounced)
  // é o que efetivamente dispara a requisição. 350ms evita refetch a cada tecla.
  const [searchInput, setSearchInput] = useState<string>(
    () => (activeTab?.state?.search as string) || '',
  )
  useEffect(() => {
    const timer = setTimeout(() => setSearchInput(search), 350)
    return () => clearTimeout(timer)
  }, [search])
  const [natureFilter, setNatureFilter] = useState<'todas' | 'comprado' | 'produzido' | 'composto'>(
    () => (activeTab?.state?.natureFilter as any) || 'todas',
  )
  const [onlyLowStock, setOnlyLowStock] = useState<boolean>(() =>
    Boolean(activeTab?.state?.onlyLowStock),
  )
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Correção 5: paginação real (perPage <= 50) + controle de requisições concorrentes.
  // Antes: getFullList com perPage=1000 em loop, gerando dezenas de 429 na abertura da tela.
  const PAGE_SIZE = 50
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalItems, setTotalItems] = useState(0)
  const requestSeqRef = useRef(0)
  const [syncing, setSyncing] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [productToDelete, setProductToDelete] = useState<Product | null>(null)

  // Lookup modal
  const [lookupModal, setLookupModal] = useState(false)
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null)
  const [lookupQty, setLookupQuantity] = useState<number | null>(null)
  const [checking, setChecking] = useState(false)

  // Seleção múltipla para impressão de etiquetas em lote
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([])
  const [printModalOpen, setPrintModalOpen] = useState(false)

  // Visão do catálogo (pedido 01/12): ele prefere FOTO GRANDE + blocos curtos a
  // tabela densa — "para mim que tenho dificuldade em gerir informação visual me
  // ajuda muito". A escolha fica salva no navegador; o padrão é o catálogo.
  const [visao, setVisao] = useState<'catalogo' | 'tabela'>(() => {
    try {
      const salvo = window.localStorage.getItem('crm_produtos_visao')
      if (salvo === 'tabela' || salvo === 'catalogo') return salvo
    } catch (_e) {
      // sem localStorage: usa o padrão
    }
    return 'catalogo'
  })
  useEffect(() => {
    try {
      window.localStorage.setItem('crm_produtos_visao', visao)
    } catch (_e) {
      // sem localStorage: a escolha vale só nesta sessão
    }
  }, [visao])
  const [productsToPrint, setProductsToPrint] = useState<Product[]>([])

  // Correção 5: loadData é estável (useCallback com deps de estado), e o useEffect
  // depende apenas de [page, searchInput] — sem função nova por render reativando o fetch em loop.
  const loadData = useCallback(
    async (targetPage: number, term: string) => {
      const seq = ++requestSeqRef.current
      setLoading(true)
      setLoadError(null)
      try {
        const data = await searchProducts({ page: targetPage, perPage: PAGE_SIZE, term })
        if (seq !== requestSeqRef.current) return // resposta antiga: descarta sem setState
        setProducts(data.items)
        setTotalPages(data.totalPages)
        setTotalItems(data.totalItems)
      } catch (e: any) {
        if (seq !== requestSeqRef.current) return
        console.error('Erro ao carregar produtos:', e)
        setLoadError(e?.message || 'Falha ao comunicar com o servidor.')
      } finally {
        if (seq === requestSeqRef.current) setLoading(false)
      }
    },
    [], // deps vazias: só usa setState e refs — função estável
  )

  // Correção 5: nova busca (debounce concluído) sempre volta para a página 1
  useEffect(() => {
    setPage(1)
  }, [searchInput])

  // Correção 5: abre a tela com UMA requisição de lista paginada
  useEffect(() => {
    loadData(page, searchInput)
  }, [page, searchInput, loadData])

  // Sincroniza filtros com o estado da aba ativa e atualiza título contextual se houver termo de busca
  useEffect(() => {
    if (!activeTab || (activeTab.routeKey !== 'produtos' && activeTab.routeKey !== '/produtos'))
      return
    updateTabState(activeTab.id, {
      search,
      natureFilter,
      onlyLowStock,
    })

    const trimmed = search.trim()
    if (trimmed) {
      updateTabTitle(activeTab.id, `Estoque — ${trimmed.toUpperCase()}`)
    } else {
      updateTabTitle(activeTab.id, 'Estoque')
    }
  }, [search, natureFilter, onlyLowStock, activeTab?.id])

  useRealtime('products', () => {
    loadData(page, searchInput)
  })

  const filtered = products.filter((p) => {
    const term = search.trim()
    const matchSearch = !term || matchProductSearch(p, term)

    const isPurchased =
      p.is_purchased !== undefined ? p.is_purchased : p.product_type !== 'produzido'
    const isProduced = p.is_produced !== undefined ? p.is_produced : p.product_type === 'produzido'
    const isComponent = Boolean(p.is_component)

    let matchNature = true
    if (natureFilter === 'comprado') matchNature = Boolean(isPurchased)
    else if (natureFilter === 'produzido') matchNature = Boolean(isProduced)
    else if (natureFilter === 'composto') matchNature = Boolean(isComponent)

    const matchLow = onlyLowStock ? p.stock_quantity <= (p.min_stock || 0) : true
    return matchSearch && matchNature && matchLow
  })

  const handleSyncAPI = async () => {
    setSyncing(true)
    try {
      const res = await syncStock()
      toast({
        title: 'Sincronização Concluída',
        description: `Produtos atualizados: ${res.updated}, criados: ${res.created}`,
      })
      loadData(page, searchInput)
    } catch (_) {
      toast({ title: 'Erro ao sincronizar', variant: 'destructive' })
    } finally {
      setSyncing(false)
    }
  }

  const handleOpenLookup = async (product: Product) => {
    setSelectedProduct(product)
    setLookupModal(true)
    setChecking(true)
    setLookupQuantity(null)
    try {
      const res = await lookupStock(product.sku)
      setLookupQuantity(res.quantity)
    } catch (_) {
      toast({ title: 'Erro na consulta do SKU', variant: 'destructive' })
    } finally {
      setChecking(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!productToDelete) return
    setDeletingId(productToDelete.id)
    try {
      await deleteProduct(productToDelete.id)
      toast({ title: 'Produto excluído com sucesso!' })
      setDeleteDialogOpen(false)
      setProductToDelete(null)
      loadData(page, searchInput)
    } catch (_) {
      toast({ title: 'Erro ao excluir produto', variant: 'destructive' })
    } finally {
      setDeletingId(null)
    }
  }

  const promptDelete = (p: Product) => {
    setProductToDelete(p)
    setDeleteDialogOpen(true)
  }

  // Correção 5: navegação de página com proteção de limites
  const goToPage = (target: number) => {
    const clamped = Math.min(Math.max(1, target), Math.max(totalPages, 1))
    if (clamped !== page) setPage(clamped)
  }

  const getStockBadge = (quantity: number, min: number = 0) => {
    if (quantity === 0) return <Badge variant="destructive">Sem Estoque</Badge>
    if (quantity <= min) return <Badge className="bg-amber-500 text-white">Estoque Baixo</Badge>
    return <Badge className="bg-emerald-500 text-white">OK ({quantity})</Badge>
  }

  const formatProductLocation = (p: Product) => {
    return [p.location_1, p.location_2, p.location_3]
      .map((s) => (s || '').trim())
      .filter(Boolean)
      .join(' · ')
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Cadastro de Produtos</h1>
          <p className="text-sm text-slate-500">
            Catálogo completo, controle de estoque, naturezas operacionais e composição de peças
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="border-emerald-600 text-emerald-700 hover:bg-emerald-50 font-semibold shadow-sm"
            onClick={() => {
              // Se houver seleção ativa na tabela, abre com a seleção; caso contrário, abre vazio para o usuário pesquisar e selecionar no modal (sem varredura)
              const toPrint =
                selectedProductIds.length > 0
                  ? products.filter((p) => selectedProductIds.includes(p.id))
                  : []
              setProductsToPrint(toPrint)
              setPrintModalOpen(true)
            }}
            title="Imprimir etiquetas com código de barras (70×30 mm)"
          >
            <Printer className="mr-1.5 h-4 w-4 text-emerald-600" />
            Imprimir Etiquetas
            {selectedProductIds.length > 0 && ` (${selectedProductIds.length})`}
          </Button>
          <Button variant="outline" disabled={syncing} onClick={handleSyncAPI}>
            <RefreshCw className={`mr-1.5 h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
            Sincronizar via API
          </Button>
          <Button
            onClick={() => navigate('/produtos/novo')}
            className="bg-emerald-500 hover:bg-emerald-600 text-white font-medium shadow"
          >
            <Plus className="mr-1.5 h-4 w-4" /> Novo Produto
          </Button>
        </div>
      </div>

      <div className="bg-white p-4 rounded-xl border border-slate-200 flex flex-col lg:flex-row gap-4 items-stretch lg:items-center justify-between">
        <div className="relative w-full lg:w-80">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input
            placeholder="Buscar por nome, SKU, marca ou código..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 pr-8"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
              title="Limpar busca"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <Label className="text-xs font-semibold text-slate-600 shrink-0">
              Filtrar Natureza:
            </Label>
            <Select value={natureFilter} onValueChange={(val: any) => setNatureFilter(val)}>
              <SelectTrigger className="w-44 text-xs h-9 bg-white">
                <SelectValue placeholder="Todas as naturezas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todas">Todas as naturezas</SelectItem>
                <SelectItem value="comprado">Comprado</SelectItem>
                <SelectItem value="produzido">Produzido (PCP)</SelectItem>
                <SelectItem value="composto">Composto (insumo)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <Switch id="low-stock" checked={onlyLowStock} onCheckedChange={setOnlyLowStock} />
            <Label
              htmlFor="low-stock"
              className="text-xs font-semibold text-slate-700 cursor-pointer"
            >
              Estoque baixo/em falta
            </Label>
          </div>

          {/* Alternar catálogo (foto grande) / tabela (planilha) */}
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => setVisao('catalogo')}
              className={
                'px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors ' +
                (visao === 'catalogo'
                  ? 'bg-white text-emerald-700 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700')
              }
              title="Ver em catálogo, com foto grande"
            >
              Catálogo
            </button>
            <button
              type="button"
              onClick={() => setVisao('tabela')}
              className={
                'px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors ' +
                (visao === 'tabela'
                  ? 'bg-white text-emerald-700 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700')
              }
              title="Ver em tabela, tipo planilha"
            >
              Tabela
            </button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="p-8 text-center text-slate-500 flex flex-col items-center justify-center gap-3">
          <RefreshCw className="h-6 w-6 animate-spin text-emerald-600" />
          <p>Carregando catálogo...</p>
        </div>
      ) : loadError ? (
        <div className="bg-white p-8 rounded-xl border border-red-200 text-center space-y-3">
          <Package className="h-8 w-8 text-amber-500 mx-auto" />
          <p className="text-slate-700 font-medium">
            Não foi possível carregar o catálogo de produtos.
          </p>
          <p className="text-xs text-slate-500">O servidor pode estar inicializando.</p>
          <Button onClick={() => loadData(page, searchInput)} variant="outline">
            <RefreshCw className="mr-1.5 h-4 w-4" /> Tentar novamente
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white p-8 rounded-xl border text-center text-slate-500">
          Nenhum produto encontrado.
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          {/* BARRA DE AÇÃO EM MASSA (QUANDO HOUVER ITENS SELECIONADOS) */}
          {selectedProductIds.length > 0 && (
            <div className="bg-emerald-50 px-4 py-2.5 border-b border-emerald-200 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Badge className="bg-emerald-600 text-white font-bold">
                  {selectedProductIds.length} selecionado(s)
                </Badge>
                <span className="text-xs text-emerald-900 font-medium">
                  Prontos para etiquetar ou gerenciar
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    const toPrint = products.filter((p) => selectedProductIds.includes(p.id))
                    setProductsToPrint(toPrint)
                    setPrintModalOpen(true)
                  }}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs h-8 shadow-sm flex items-center gap-1.5"
                >
                  <Printer className="h-3.5 w-3.5" />
                  Imprimir Etiquetas da Seleção ({selectedProductIds.length})
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedProductIds([])}
                  className="text-xs text-slate-600 hover:text-slate-800 h-8"
                >
                  Desmarcar todos
                </Button>
              </div>
            </div>
          )}

          {visao === 'catalogo' ? (
            <div className="p-4">
              <ProductCatalogGrid
                products={products}
                selectedIds={selectedProductIds}
                onToggleSelect={(id) =>
                  setSelectedProductIds((prev) =>
                    prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
                  )
                }
              />
            </div>
          ) : (
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-xs uppercase font-semibold text-slate-500 border-b">
                    <th className="p-4 w-10 text-center">
                      <input
                        type="checkbox"
                        aria-label="Selecionar todos os produtos visíveis"
                        checked={
                          filtered.length > 0 &&
                          filtered.every((p) => selectedProductIds.includes(p.id))
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            const allFilteredIds = filtered.map((p) => p.id)
                            setSelectedProductIds((prev) =>
                              Array.from(new Set([...prev, ...allFilteredIds])),
                            )
                          } else {
                            const currentFilteredSet = new Set(filtered.map((p) => p.id))
                            setSelectedProductIds((prev) =>
                              prev.filter((id) => !currentFilteredSet.has(id)),
                            )
                          }
                        }}
                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer h-4 w-4"
                      />
                    </th>
                    <th className="p-4 w-28">Foto</th>
                    <th className="p-4">Produto / SKU</th>
                    <th className="p-4">Naturezas</th>
                    <th className="p-4">Preço</th>
                    <th className="p-4">Custo</th>
                    <th className="p-4">Estoque</th>
                    <th className="p-4">Status</th>
                    <th className="p-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filtered.map((p) => {
                    const isChecked = selectedProductIds.includes(p.id)
                    const isPur =
                      p.is_purchased !== undefined
                        ? Boolean(p.is_purchased)
                        : p.product_type !== 'produzido'
                    const isProd =
                      p.is_produced !== undefined
                        ? Boolean(p.is_produced)
                        : p.product_type === 'produzido'
                    const isComp = Boolean(p.is_component)

                    return (
                      <tr
                        key={p.id}
                        className={`hover:bg-slate-50/80 transition-colors ${
                          isChecked ? 'bg-emerald-50/40' : ''
                        }`}
                      >
                        <td className="p-4 text-center">
                          <input
                            type="checkbox"
                            aria-label={`Selecionar produto ${p.name}`}
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedProductIds((prev) => [...prev, p.id])
                              } else {
                                setSelectedProductIds((prev) => prev.filter((id) => id !== p.id))
                              }
                            }}
                            className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer h-4 w-4"
                          />
                        </td>
                        <td className="p-4">
                          <button
                            type="button"
                            onClick={() => navigate(`/produtos/${p.id}`)}
                            className="block h-[88px] w-[88px] overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                            title="Abrir produto"
                          >
                            {p.images && p.images.length > 0 ? (
                              <img
                                src={`${pb.baseUrl}/api/files/products/${p.id}/${p.images[0]}?thumb=400x400f`}
                                alt={p.name}
                                className="h-full w-full object-contain"
                                loading="lazy"
                              />
                            ) : (
                              <span className="flex h-full w-full items-center justify-center text-[10px] text-slate-300">
                                —
                              </span>
                            )}
                          </button>
                        </td>
                        <td className="p-4">
                          <button
                            type="button"
                            onClick={() => navigate(`/produtos/${p.id}`)}
                            className="text-left group cursor-pointer block max-w-md"
                          >
                            <p className="font-bold text-slate-900 group-hover:text-emerald-700 transition-colors leading-snug">
                              {p.name}
                              {p.brand && (
                                <span className="ml-1.5 text-xs font-normal text-slate-500">
                                  ({p.brand})
                                </span>
                              )}
                            </p>

                            <div className="flex items-center gap-1.5 flex-wrap text-xs text-slate-500 font-mono mt-0.5">
                              <span className="text-slate-400">SKU: {p.sku}</span>
                              {p.reduced_code && (
                                <span className="text-slate-500 font-normal">
                                  · Red: {p.reduced_code}
                                </span>
                              )}
                              {p.barcode && (
                                <span className="text-slate-500 font-normal">
                                  · EAN: {p.barcode}
                                </span>
                              )}
                            </div>

                            {formatProductLocation(p) && (
                              <div className="flex items-center gap-1 text-[11px] text-slate-600 font-medium mt-0.5">
                                <span>📍</span>
                                <span className="text-slate-700">{formatProductLocation(p)}</span>
                              </div>
                            )}

                            {p.supplier && (
                              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                                {p.supplier}
                              </p>
                            )}
                          </button>
                        </td>
                        <td className="p-4">
                          <div className="flex flex-wrap gap-1 max-w-[210px]">
                            {isPur && (
                              <Badge
                                variant="outline"
                                className="text-[10px] py-0 px-1.5 bg-emerald-50 text-emerald-800 border-emerald-200 flex items-center gap-1 font-semibold"
                                title="Comprado: pode gerar ordem de compra"
                              >
                                <ShoppingCart className="h-3 w-3" /> Comprado
                              </Badge>
                            )}
                            {isProd && (
                              <Badge
                                variant="outline"
                                className="text-[10px] py-0 px-1.5 bg-purple-50 text-purple-800 border-purple-200 flex items-center gap-1 font-semibold"
                                title="Produzido: fabricado internamente com composição"
                              >
                                <Factory className="h-3 w-3" /> Produzido
                              </Badge>
                            )}
                            {isComp && (
                              <Badge
                                variant="outline"
                                className="text-[10px] py-0 px-1.5 bg-blue-50 text-blue-800 border-blue-200 flex items-center gap-1 font-semibold"
                                title="Composto (insumo): pode ser insumo em famílias de produtos fabricados"
                              >
                                <Boxes className="h-3 w-3" /> Insumo
                              </Badge>
                            )}
                            {!isPur && !isProd && !isComp && (
                              <span className="text-xs text-slate-400 italic">
                                Sem classificação
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-4 font-semibold text-slate-900">
                          {!p.stock_quantity || p.stock_quantity <= 0 ? (
                            <span className="text-amber-700 font-semibold text-xs italic bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                              Sob consulta
                            </span>
                          ) : (
                            formatCurrency(p.price || 0)
                          )}
                        </td>
                        <td className="p-4 text-xs font-semibold text-slate-600">
                          {p.cost ? formatCurrency(p.cost || 0) : '—'}
                        </td>
                        <td className="p-4 font-bold text-slate-800">
                          {p.stock_quantity || 0} un.
                        </td>
                        <td className="p-4">
                          {getStockBadge(p.stock_quantity || 0, p.min_stock || 0)}
                        </td>
                        <td className="p-4 text-right space-x-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setProductsToPrint([p])
                              setPrintModalOpen(true)
                            }}
                            className="text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50"
                            title="Imprimir Etiqueta Térmica deste produto"
                          >
                            <Printer className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleOpenLookup(p)}
                            title="Consultar API Externa"
                          >
                            <RefreshCw className="h-4 w-4 text-emerald-600" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => navigate(`/produtos/${p.id}/editar`)}
                            title="Editar Produto"
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => promptDelete(p)}
                            className="text-red-500 hover:text-red-700"
                            title="Excluir Produto"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Correção 5: rodapé de paginação — Página X de Y — N itens */}
          {!loading && !loadError && totalItems > 0 && (
            <div className="flex items-center justify-between gap-4 border-t border-slate-200 bg-slate-50 px-4 py-3">
              <span className="text-xs font-medium text-slate-600">
                Página {page} de {Math.max(totalPages, 1)} — {totalItems} itens
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page <= 1 || loading}
                  onClick={() => goToPage(page - 1)}
                >
                  Anterior
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={page >= totalPages || loading}
                  onClick={() => goToPage(page + 1)}
                >
                  Próxima
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal de Confirmação de Exclusão */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900">
              <AlertCircle className="h-5 w-5 text-red-500" />
              Confirmar Exclusão de Produto
            </DialogTitle>
            <DialogDescription className="pt-2 text-xs text-slate-600">
              Tem certeza que deseja excluir o produto{' '}
              <strong className="text-slate-900">{productToDelete?.name}</strong> (SKU:{' '}
              {productToDelete?.sku})? Esta ação não pode ser desfeita.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 pt-3">
            <Button type="button" variant="outline" onClick={() => setDeleteDialogOpen(false)}>
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={Boolean(deletingId)}
              onClick={handleConfirmDelete}
              className="bg-red-600 hover:bg-red-700 text-white"
            >
              {deletingId ? 'Excluindo...' : 'Excluir Produto'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={lookupModal} onOpenChange={setLookupModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Consulta de Estoque via API</DialogTitle>
          </DialogHeader>
          <div className="p-4 text-center space-y-3">
            <Package className="h-10 w-10 text-emerald-500 mx-auto" />
            <p className="font-bold text-slate-900">{selectedProduct?.name}</p>
            <p className="text-xs text-slate-500">SKU: {selectedProduct?.sku}</p>

            {checking ? (
              <p className="text-sm text-slate-500">Consultando API de estoque externa...</p>
            ) : lookupQty !== null ? (
              <div className="bg-emerald-50 p-4 rounded-xl border border-emerald-200">
                <p className="text-xs text-emerald-700">Quantidade retornada da API:</p>
                <p className="text-3xl font-extrabold text-emerald-800">{lookupQty} unidades</p>
              </div>
            ) : (
              <p className="text-sm text-red-500">Não foi possível obter a quantidade.</p>
            )}
          </div>
          <DialogFooter>
            <Button onClick={() => setLookupModal(false)} className="bg-slate-800 text-white">
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal de Impressão de Etiquetas com Código de Barras */}
      <PrintLabelsModal
        open={printModalOpen}
        onOpenChange={setPrintModalOpen}
        initialProducts={productsToPrint}
      />
    </div>
  )
}
