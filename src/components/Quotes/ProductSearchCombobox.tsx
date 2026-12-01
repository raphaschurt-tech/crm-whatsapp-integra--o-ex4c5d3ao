import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import {
  Search,
  X,
  ChevronsUpDown,
  Check,
  Package,
  AlertCircle,
  GripHorizontal,
} from 'lucide-react'
import { Product } from '@/types/crm'
import { formatCurrency } from '@/lib/whatsapp'
import { matchProductSearch } from '@/lib/fuzzySearch'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import pb from '@/lib/pocketbase/client'

interface ProductSearchComboboxProps {
  products: Product[]
  value: string
  onChange: (productId: string) => void
  onSelectProduct?: (product: Product | null) => void
  disabled?: boolean
  placeholder?: string
  className?: string
  inputClassName?: string
  /** Modo de uso do seletor: 'venda' (padrão) filtra ativos e allowlist; 'compra' mostra tudo */
  mode?: 'venda' | 'compra'
  /** Lista de famílias permitidas (settings.allowed_families). Se vazio ou indefinido, guarda vazia aceita todas as famílias */
  allowedFamilies?: string[]
  /** Texto legado ou texto atual para exibir caso o valor não bata com nenhum produto por ID */
  displayValue?: string
  /** Abre o painel de resultados bem mais largo que o campo (usado no orçamento) */
  wide?: boolean
  /** Chave para guardar a altura escolhida pelo usuário (cada lista lembra a sua) */
  heightStorageKey?: string
}

// PEDIDO (01/12): "nas linhas azuis fica uma barra onde consigo mover para
// aumentar ou diminuir conforme quiser". A caixa de resultados de produto tinha
// altura fixa (560px) e não dava para ver mais itens de uma vez. Agora há uma
// ALÇA entre a busca e a lista: arrastar para cima diminui, para baixo aumenta.
// A altura escolhida fica salva no navegador (localStorage) e volta na próxima.
const ALTURA_PADRAO = 560
const ALTURA_MIN = 220
const ALTURA_MAX = 1200

export function ProductSearchCombobox({
  products,
  value,
  onChange,
  onSelectProduct,
  disabled = false,
  placeholder = 'Buscar por nome, descrição ou código/SKU...',
  className,
  inputClassName,
  mode = 'venda',
  allowedFamilies = [],
  displayValue,
  wide = false,
  heightStorageKey = 'crm_produto_lista_altura',
}: ProductSearchComboboxProps) {
  const [isOpen, setIsOpen] = useState(false)

  // ---------- Altura ajustável da lista (alça de arrastar) ----------
  const [alturaLista, setAlturaLista] = useState<number>(() => {
    try {
      const salvo = Number(window.localStorage.getItem(heightStorageKey) || 0)
      if (salvo >= ALTURA_MIN && salvo <= ALTURA_MAX) return salvo
    } catch (_e) {
      // localStorage indisponível: usa o padrão
    }
    return ALTURA_PADRAO
  })
  const arrastandoRef = useRef<{ y: number; altura: number } | null>(null)

  const aoMoverAlca = useCallback((ev: MouseEvent | TouchEvent) => {
    const inicio = arrastandoRef.current
    if (!inicio) return
    const cliente = 'touches' in ev ? ev.touches[0] : (ev as MouseEvent)
    if (!cliente) return
    const delta = cliente.clientY - inicio.y
    const nova = Math.min(ALTURA_MAX, Math.max(ALTURA_MIN, inicio.altura + delta))
    setAlturaLista(nova)
    ev.preventDefault()
  }, [])

  const aoSoltarAlca = useCallback(() => {
    if (!arrastandoRef.current) return
    arrastandoRef.current = null
    window.removeEventListener('mousemove', aoMoverAlca)
    window.removeEventListener('mouseup', aoSoltarAlca)
    window.removeEventListener('touchmove', aoMoverAlca)
    window.removeEventListener('touchend', aoSoltarAlca)
    setAlturaLista((atual) => {
      try {
        window.localStorage.setItem(heightStorageKey, String(Math.round(atual)))
      } catch (_e) {
        // sem localStorage: a altura vale só nesta sessão
      }
      return atual
    })
  }, [aoMoverAlca, heightStorageKey])

  const aoPegarAlca = useCallback(
    (ev: React.MouseEvent | React.TouchEvent) => {
      const cliente = 'touches' in ev ? ev.touches[0] : (ev as React.MouseEvent)
      if (!cliente) return
      ev.preventDefault()
      arrastandoRef.current = { y: cliente.clientY, altura: alturaLista }
      window.addEventListener('mousemove', aoMoverAlca)
      window.addEventListener('mouseup', aoSoltarAlca)
      window.addEventListener('touchmove', aoMoverAlca, { passive: false })
      window.addEventListener('touchend', aoSoltarAlca)
    },
    [alturaLista, aoMoverAlca, aoSoltarAlca],
  )

  useEffect(() => {
    return () => {
      window.removeEventListener('mousemove', aoMoverAlca)
      window.removeEventListener('mouseup', aoSoltarAlca)
      window.removeEventListener('touchmove', aoMoverAlca)
      window.removeEventListener('touchend', aoSoltarAlca)
    }
  }, [aoMoverAlca, aoSoltarAlca])
  // -----------------------------------------------------------------
  const [searchTerm, setSearchTerm] = useState('')
  const [visibleCount, setVisibleCount] = useState(60)
  // Painel largo (wide): fica fixo e sempre centralizado na horizontal da tela.
  // Na vertical: logo abaixo do campo quando cabe; senão, centralizado na tela.
  const [widePos, setWidePos] = useState<{
    left: number
    width: number
    top?: number
    centered: boolean
  } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  // Encontra produto por id ou por nome exato (caso value seja o nome da peça)
  const selectedProduct = useMemo(() => {
    if (!value) return undefined
    return (
      products.find((p) => p.id === value) ||
      products.find((p) => p.name.trim().toLowerCase() === value.trim().toLowerCase())
    )
  }, [products, value])

  // Resetar paginação ao alterar termo de busca
  useEffect(() => {
    setVisibleCount(60)
  }, [searchTerm])

  // No modo 'venda', filtra por is_active !== false e allowlist (com guarda de lista vazia)
  // No modo 'compra', permanece LIVRE: mostra tudo (incluindo insumos e inativos)
  const scopedProducts = useMemo(() => {
    if (mode === 'compra') {
      return products
    }

    const hasAllowlist = Array.isArray(allowedFamilies) && allowedFamilies.length > 0
    const normalizedAllowlist = hasAllowlist
      ? allowedFamilies.map((f) => f.trim().toLowerCase())
      : []

    return products.filter((p) => {
      // 1. Filtrar inativos
      if (p.is_active === false) {
        // Se o produto já estiver selecionado no item atual, permite continuar exibindo para não sumir o texto selecionado
        if (
          value &&
          (p.id === value || p.name.trim().toLowerCase() === value.trim().toLowerCase())
        ) {
          return true
        }
        return false
      }

      // 2. Allowlist de famílias (guarda da lista vazia: se vazia, não bloqueia nada)
      if (hasAllowlist) {
        const pFam = (p.sou_family || '').trim().toLowerCase()
        const isFamAllowed = normalizedAllowlist.includes(pFam)
        if (!isFamAllowed) {
          if (
            value &&
            (p.id === value || p.name.trim().toLowerCase() === value.trim().toLowerCase())
          ) {
            return true
          }
          return false
        }
      }

      return true
    })
  }, [products, mode, allowedFamilies, value])

  const matchingProducts = useMemo(() => {
    const term = searchTerm.trim()
    if (!term) return scopedProducts
    return scopedProducts.filter((p) => matchProductSearch(p, term))
  }, [scopedProducts, searchTerm])

  const filteredProducts = useMemo(() => {
    return matchingProducts.slice(0, visibleCount)
  }, [matchingProducts, visibleCount])

  // Mantém o painel largo preso ao campo (rolagem, resize) e centralizado na tela
  useEffect(() => {
    if (!wide || !isOpen) return
    const calcula = () => {
      const campo = containerRef.current
      if (!campo) return
      const r = campo.getBoundingClientRect()
      const largura = Math.min(1020, window.innerWidth - 80)
      // Altura máxima reservada para o painel (80% da janela)
      const alturaMax = Math.round(window.innerHeight * 0.8)
      const abaixo = r.bottom + 8
      const cabeAbaixo = abaixo + 120 < window.innerHeight
      const cabeAcima = r.top - 8 - alturaMax > 0
      // Sempre centralizado na horizontal da TELA (não do campo nem da página)
      const esquerda = Math.max(0, Math.round((window.innerWidth - largura) / 2))
      if (cabeAbaixo) {
        setWidePos({ left: esquerda, width: largura, top: abaixo, centered: false })
      } else if (cabeAcima) {
        setWidePos({
          left: esquerda,
          width: largura,
          top: Math.max(12, r.top - 8 - alturaMax),
          centered: false,
        })
      } else {
        // Não cabe dos lados do campo: centraliza também na vertical
        const topo = Math.max(12, Math.round((window.innerHeight - alturaMax) / 2))
        setWidePos({ left: esquerda, width: largura, top: topo, centered: true })
      }
    }
    calcula()
    window.addEventListener('resize', calcula)
    window.addEventListener('scroll', calcula, true)
    return () => {
      window.removeEventListener('resize', calcula)
      window.removeEventListener('scroll', calcula, true)
    }
  }, [wide, isOpen])

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        dropdownRef.current &&
        !dropdownRef.current.contains(target)
      ) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const handleSelect = (product: Product) => {
    onChange(product.id)
    onSelectProduct?.(product)
    setSearchTerm('')
    setIsOpen(false)
  }

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation()
    onChange('')
    onSelectProduct?.(null)
    setSearchTerm('')
    setIsOpen(true)
    inputRef.current?.focus()
  }

  // Texto formatado de exibição quando o dropdown está fechado
  const resolvedDisplayText = useMemo(() => {
    if (selectedProduct) {
      return `${selectedProduct.name}${selectedProduct.sku ? ` - SKU: ${selectedProduct.sku}` : ''}`
    }
    if (displayValue && displayValue.trim()) {
      return displayValue.trim()
    }
    if (value && value.trim()) {
      return value.trim()
    }
    return ''
  }, [selectedProduct, displayValue, value])

  const hasSelectionOrText = Boolean(value || displayValue || searchTerm)

  return (
    <div ref={containerRef} className={cn('relative w-full', className)}>
      <div
        className={cn(
          'relative flex items-center w-full rounded-md border border-input bg-white transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2',
          disabled && 'opacity-50 cursor-not-allowed',
        )}
      >
        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />

        <Input
          ref={inputRef}
          type="text"
          disabled={disabled}
          placeholder={
            selectedProduct
              ? `${selectedProduct.name} (SKU: ${selectedProduct.sku})`
              : displayValue || placeholder
          }
          value={isOpen ? searchTerm : resolvedDisplayText}
          onFocus={() => {
            setIsOpen(true)
            setSearchTerm('')
          }}
          onChange={(e) => {
            setSearchTerm(e.target.value)
            if (!isOpen) setIsOpen(true)
          }}
          className={cn(
            'pl-8 pr-16 h-10 border-0 bg-transparent shadow-none focus-visible:ring-0 text-sm font-normal text-slate-800 placeholder:text-slate-400',
            inputClassName,
          )}
        />

        <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {hasSelectionOrText && !disabled && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={handleClear}
              className="h-7 w-7 text-slate-400 hover:text-slate-700"
              title="Limpar seleção"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            disabled={disabled}
            onClick={() => {
              setIsOpen((prev) => !prev)
              if (!isOpen) inputRef.current?.focus()
            }}
            className="h-7 w-7 text-slate-400 hover:text-slate-700"
          >
            <ChevronsUpDown className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {isOpen && !disabled && (
        <div
          ref={dropdownRef}
          className={cn(
            'z-50 bg-white border border-slate-200 rounded-xl shadow-2xl animate-in fade-in-50 zoom-in-95 flex flex-col overflow-hidden',
            wide ? 'fixed' : 'absolute left-0 top-full mt-1.5 w-full',
          )}
          style={
            wide && widePos
              ? {
                  left: widePos.left,
                  top: widePos.top,
                  width: widePos.width,
                  maxHeight: '80vh',
                }
              : undefined
          }
        >
          {/* BARRA DE AJUSTE (pedido 01/12): arraste para cima/baixo para deixar
              a lista do tamanho que você quiser. O tamanho fica salvo. */}
          <div
            role="separator"
            aria-orientation="horizontal"
            onMouseDown={aoPegarAlca}
            onTouchStart={aoPegarAlca}
            onDoubleClick={() => {
              setAlturaLista(ALTURA_PADRAO)
              try {
                window.localStorage.setItem(heightStorageKey, String(ALTURA_PADRAO))
              } catch (_e) {
                // sem localStorage: volta ao padrão só nesta sessão
              }
            }}
            className="flex items-center justify-center gap-1 h-4 shrink-0 cursor-ns-resize bg-slate-100 hover:bg-emerald-50 border-b border-slate-200 select-none touch-none"
            title="Arraste para aumentar ou diminuir a lista (duplo clique volta ao padrão)"
          >
            <GripHorizontal className="h-3.5 w-3.5 text-slate-400" />
            <span className="text-[10px] text-slate-400">
              arraste para ajustar a altura · {Math.round(alturaLista)}px
            </span>
          </div>

          <div className="overflow-y-auto flex-1" style={{ maxHeight: alturaLista }}>
            {filteredProducts.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500 space-y-1">
                <Package className="h-8 w-8 mx-auto text-slate-300 stroke-1" />
                <p className="font-medium">Nenhum produto encontrado</p>
                <p className="text-xs text-slate-400">
                  Não localizamos produtos correspondentes a &quot;{searchTerm}&quot;
                </p>
              </div>
            ) : (
              <div>
                <div className="px-3.5 py-2 bg-slate-50/80 border-b border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-medium">
                  <span>
                    Resultados ({matchingProducts.length}
                    {matchingProducts.length !== products.length ? ` de ${products.length}` : ''})
                  </span>
                  <span className="text-[10px] text-slate-400">Selecione com um clique</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {filteredProducts.map((p) => {
                    const isSelected =
                      p.id === value || p.name.trim().toLowerCase() === value.trim().toLowerCase()
                    const isOutOfStock = !p.stock_quantity || p.stock_quantity <= 0
                    const isPriceZeroOrNull =
                      p.price === null || p.price === undefined || p.price <= 0

                    // Formata localização física
                    const locationParts = [p.location_1, p.location_2, p.location_3]
                      .map((s) => (s || '').trim())
                      .filter(Boolean)
                    const locationDisplay = locationParts.join(' · ')

                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelect(p)}
                        className={cn(
                          'w-full px-4 py-3 text-left flex items-start justify-between gap-3 hover:bg-emerald-50/40 transition-colors cursor-pointer group',
                          isSelected && 'bg-emerald-50/80 text-emerald-950',
                        )}
                      >
                        <div className="flex items-start gap-3 min-w-0 flex-1">
                          <div
                            className={cn(
                              'h-[132px] w-[132px] shrink-0 overflow-hidden rounded-xl border mt-0.5 transition-colors flex items-center justify-center',
                              isSelected
                                ? 'border-emerald-300 bg-emerald-50'
                                : 'border-slate-200 bg-slate-50',
                            )}
                          >
                            {p.images && p.images.length > 0 ? (
                              <img
                                src={`${pb.baseUrl}/api/files/products/${p.id}/${p.images[0]}?thumb=400x400`}
                                alt={p.name}
                                className="h-full w-full object-cover"
                                loading="lazy"
                              />
                            ) : (
                              <Package className="h-8 w-8 text-slate-300" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            {/* Linha 1: Nome do produto e Preço / Sob Consulta */}
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="font-semibold text-sm text-slate-900 leading-snug whitespace-normal break-words">
                                {p.name}
                                {p.brand && (
                                  <span className="ml-1.5 text-xs font-normal text-slate-500">
                                    ({p.brand})
                                  </span>
                                )}
                              </span>
                              <div className="text-right shrink-0">
                                {isPriceZeroOrNull ? (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200/80">
                                    Sob consulta
                                  </span>
                                ) : (
                                  <span className="text-sm font-bold text-slate-900">
                                    {formatCurrency(p.price)}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Linha 2: Badges e metadados (SKU, Estoque, Fornecedor) */}
                            <div className="flex items-center gap-2 text-xs text-slate-600 flex-wrap pt-0.5">
                              <span className="font-mono text-slate-700 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded text-[11px] font-medium">
                                SKU: {p.sku}
                                {p.reduced_code && (
                                  <span className="text-slate-500 font-normal ml-1">
                                    · Red: {p.reduced_code}
                                  </span>
                                )}
                              </span>
                              <span className="text-slate-300">•</span>
                              <span className="flex items-center gap-1 text-[11px]">
                                Estoque:
                                <strong
                                  className={cn(
                                    isOutOfStock ? 'text-rose-600 font-semibold' : 'text-slate-900',
                                  )}
                                >
                                  {p.stock_quantity || 0} un.
                                </strong>
                                {isOutOfStock ? (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] py-0 px-1.5 bg-rose-50 text-rose-700 border-rose-200 font-medium"
                                  >
                                    Sem estoque
                                  </Badge>
                                ) : p.min_stock && p.stock_quantity <= p.min_stock ? (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] py-0 px-1.5 bg-amber-50 text-amber-700 border-amber-200 font-medium"
                                  >
                                    Estoque baixo
                                  </Badge>
                                ) : null}
                              </span>

                              {p.supplier && (
                                <>
                                  <span className="text-slate-300">•</span>
                                  <span className="text-[11px] text-slate-500">
                                    Fornecedor:{' '}
                                    <strong className="text-slate-700 font-medium">
                                      {p.supplier}
                                    </strong>
                                  </span>
                                </>
                              )}
                            </div>

                            {/* Linha Localização Física */}
                            {locationDisplay && (
                              <div className="flex items-center gap-1 text-[11px] text-slate-600 font-medium pt-0.5">
                                <span>📍</span>
                                <span className="text-slate-700">{locationDisplay}</span>
                              </div>
                            )}

                            {/* Linha 3: Descrição específica (remover texto genérico SOU.IS) em até 2 linhas */}
                            {p.description &&
                              !p.description
                                .toLowerCase()
                                .includes(
                                  'produto sou.is sincronizado via view vw_produto_preco_estoque',
                                ) && (
                                <p className="text-xs text-slate-600 leading-relaxed pt-0.5 whitespace-normal break-words line-clamp-2">
                                  {p.description}
                                </p>
                              )}
                          </div>
                        </div>

                        {isSelected && (
                          <div className="shrink-0 ml-2 mt-1">
                            <div className="h-5 w-5 rounded-full bg-emerald-600 text-white flex items-center justify-center">
                              <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                            </div>
                          </div>
                        )}
                      </button>
                    )
                  })}
                </div>

                {matchingProducts.length > visibleCount && (
                  <div className="p-2 border-t border-slate-100 bg-slate-50/60 text-center">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation()
                        setVisibleCount((prev) => prev + 60)
                      }}
                      className="text-xs text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 h-8 font-medium w-full"
                    >
                      Carregar mais ({matchingProducts.length - visibleCount} restantes)
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
