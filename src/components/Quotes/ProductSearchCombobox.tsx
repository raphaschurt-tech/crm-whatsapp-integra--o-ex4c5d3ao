import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import { Search, X, ChevronsUpDown, Check, Package, AlertCircle, GripVertical } from 'lucide-react'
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
  /** Chave para guardar a largura escolhida pelo usuário (cada painel lembra a sua) */
  widthStorageKey?: string
}

// PEDIDO (01/12): a tela de escolher produto deve abrir GRANDE, no layout de
// catálogo (foto grande + blocos curtos), com uma alça VERTICAL que muda a
// LARGURA — e não a altura. A largura escolhida fica salva no navegador.
const LARGURA_PADRAO = 1180
const LARGURA_MIN = 720
const LARGURA_MAX = 1800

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
  widthStorageKey = 'crm_produto_painel_largura',
}: ProductSearchComboboxProps) {
  const [isOpen, setIsOpen] = useState(false)

  // ---------- LARGURA ajustável do painel (alça vertical) ----------
  // PEDIDO (01/12, por voz): "eu coloquei a linha em vertical, se aumentou na
  // horizontal, né? Não foi o que eu pedi". A alça fica na BORDA ESQUERDA e
  // arrastar para o lado alarga/estreita a tela. A escolha fica salva.
  const [larguraPainel, setLarguraPainel] = useState<number>(() => {
    try {
      const salvo = Number(window.localStorage.getItem(widthStorageKey) || 0)
      if (salvo >= LARGURA_MIN && salvo <= LARGURA_MAX) return salvo
    } catch (_e) {
      // localStorage indisponível: usa o padrão
    }
    return LARGURA_PADRAO
  })
  const arrastandoRef = useRef<{ x: number; largura: number } | null>(null)

  const aoMoverLargura = useCallback((ev: MouseEvent | TouchEvent) => {
    const inicio = arrastandoRef.current
    if (!inicio) return
    const cliente = 'touches' in ev ? ev.touches[0] : (ev as MouseEvent)
    if (!cliente) return
    // Arrastar para a ESQUERDA aumenta (a borda esquerda anda para a esquerda).
    const delta = inicio.x - cliente.clientX
    const nova = Math.min(LARGURA_MAX, Math.max(LARGURA_MIN, inicio.largura + delta * 2))
    setLarguraPainel(nova)
    ev.preventDefault()
  }, [])

  const aoSoltarLargura = useCallback(() => {
    if (!arrastandoRef.current) return
    arrastandoRef.current = null
    window.removeEventListener('mousemove', aoMoverLargura)
    window.removeEventListener('mouseup', aoSoltarLargura)
    window.removeEventListener('touchmove', aoMoverLargura)
    window.removeEventListener('touchend', aoSoltarLargura)
    setLarguraPainel((atual) => {
      try {
        window.localStorage.setItem(widthStorageKey, String(Math.round(atual)))
      } catch (_e) {
        // sem localStorage: vale só nesta sessão
      }
      return atual
    })
  }, [aoMoverLargura, widthStorageKey])

  const aoPegarLargura = useCallback(
    (ev: React.MouseEvent | React.TouchEvent) => {
      const cliente = 'touches' in ev ? ev.touches[0] : (ev as React.MouseEvent)
      if (!cliente) return
      ev.preventDefault()
      arrastandoRef.current = { x: cliente.clientX, largura: larguraPainel }
      window.addEventListener('mousemove', aoMoverLargura)
      window.addEventListener('mouseup', aoSoltarLargura)
      window.addEventListener('touchmove', aoMoverLargura, { passive: false })
      window.addEventListener('touchend', aoSoltarLargura)
    },
    [larguraPainel, aoMoverLargura, aoSoltarLargura],
  )

  useEffect(() => {
    return () => {
      window.removeEventListener('mousemove', aoMoverLargura)
      window.removeEventListener('mouseup', aoSoltarLargura)
      window.removeEventListener('touchmove', aoMoverLargura)
      window.removeEventListener('touchend', aoSoltarLargura)
    }
  }, [aoMoverLargura, aoSoltarLargura])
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
      // A largura vem da ALÇA (larguraPainel), limitada ao que cabe na janela.
      const largura = Math.max(320, Math.min(larguraPainel, window.innerWidth - 24))
      // Altura máxima reservada para o painel (92% da janela: tela cheia)
      const alturaMax = Math.round(window.innerHeight * 0.92)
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
  }, [wide, isOpen, larguraPainel])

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
                  maxHeight: '92vh',
                }
              : undefined
          }
        >
          {/* ============ ALÇA: arraste para ajustar a LARGURA ============
              PEDIDO (01/12, por voz): a alça é VERTICAL e muda a LARGURA da tela,
              não a altura. "Eu coloquei a linha em vertical, se aumentou na
              horizontal, né? Não foi o que eu pedi."
              Arrastar a borda esquerda para o lado alarga/estreita o painel.
              O tamanho fica salvo e vale na próxima abertura. */}
          {wide && (
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={aoPegarLargura}
              onTouchStart={aoPegarLargura}
              onDoubleClick={() => {
                setLarguraPainel(LARGURA_PADRAO)
                try {
                  window.localStorage.setItem(widthStorageKey, String(LARGURA_PADRAO))
                } catch (_e) {
                  // sem localStorage: vale só nesta sessão
                }
              }}
              className="absolute left-0 top-0 bottom-0 z-10 w-2.5 cursor-ew-resize group/alca flex items-center justify-center"
              title="Arraste para alargar ou estreitar a tela (duplo clique volta ao padrão)"
            >
              <span className="flex h-16 w-1.5 flex-col items-center justify-center gap-0.5 rounded-full bg-slate-300 group-hover/alca:bg-emerald-500 transition-colors">
                <GripVertical className="h-3.5 w-3.5 text-white" />
              </span>
            </div>
          )}

          {/* Cabeçalho da tela cheia: título + largura + fechar */}
          <div className="flex items-center justify-between gap-3 pl-4 pr-2 py-1.5 border-b border-slate-200 bg-slate-50 shrink-0">
            <div className="flex items-center gap-2 text-[11px] text-slate-500">
              <Package className="h-3.5 w-3.5 text-emerald-600" />
              <span className="font-semibold text-slate-700">Escolher produto</span>
              {wide && (
                <span className="hidden sm:inline text-slate-400">
                  · arraste a borda esquerda para alargar ({Math.round(larguraPainel)}px)
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setIsOpen(false)}
              className="h-7 px-2 text-xs text-slate-500 hover:text-slate-800"
            >
              <X className="h-3.5 w-3.5 mr-1" /> Fechar
            </Button>
          </div>

          {/* Busca DENTRO do painel, colada na grade (pedido: "algum campo de
              busca ali perto daquele layout") */}
          <div className="px-3 py-2 border-b border-slate-100 bg-white shrink-0">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por nome, SKU, marca ou código..."
                className="pl-9 h-9 text-sm"
                autoFocus
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                  title="Limpar busca"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* ================= A GRADE EM CATÁLOGO =================
              É o layout que ele mostrou e pediu duas vezes: foto grande,
              informação em blocos curtos, preço em destaque. */}
          <div className="overflow-y-auto flex-1 bg-slate-50/60">
            {filteredProducts.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500 space-y-1">
                <Package className="h-8 w-8 mx-auto text-slate-300 stroke-1" />
                <p className="font-medium">Nenhum produto encontrado</p>
                <p className="text-xs text-slate-400">
                  Não localizamos produtos correspondentes a &quot;{searchTerm}&quot;
                </p>
              </div>
            ) : (
              <>
                <div className="px-3 py-1.5 text-[11px] text-slate-500 font-medium flex items-center justify-between sticky top-0 bg-slate-50/95 backdrop-blur z-[1] border-b border-slate-100">
                  <span>
                    {matchingProducts.length}
                    {matchingProducts.length !== products.length
                      ? ` de ${products.length}`
                      : ''}{' '}
                    produto(s)
                  </span>
                  <span className="text-[10px] text-slate-400">Clique no cartão para escolher</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 p-3">
                  {filteredProducts.map((p) => {
                    const isSelected =
                      p.id === value || p.name.trim().toLowerCase() === value.trim().toLowerCase()
                    const isOutOfStock = !p.stock_quantity || p.stock_quantity <= 0
                    const isPriceZeroOrNull =
                      p.price === null || p.price === undefined || p.price <= 0
                    const locationParts = [p.location_1, p.location_2, p.location_3]
                      .map((s) => (s || '').trim())
                      .filter(Boolean)
                    const locationDisplay = locationParts.join(' · ')
                    const foto = p.images && p.images.length > 0 ? p.images[0] : ''

                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelect(p)}
                        className={cn(
                          'text-left bg-white rounded-xl border flex flex-col overflow-hidden transition-all hover:shadow-md hover:border-emerald-300',
                          isSelected
                            ? 'border-emerald-500 ring-2 ring-emerald-200'
                            : 'border-slate-200',
                        )}
                      >
                        {/* Bloco 1: FOTO GRANDE */}
                        <div className="relative w-full aspect-[4/3] bg-white border-b border-slate-100 p-2">
                          {foto ? (
                            <img
                              src={`${pb.baseUrl}/api/files/products/${p.id}/${foto}?thumb=400x400`}
                              alt={p.name}
                              className="h-full w-full object-contain"
                              loading="lazy"
                            />
                          ) : (
                            <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-slate-300">
                              <Package className="h-7 w-7 stroke-1" />
                              <span className="text-[10px]">sem foto</span>
                            </span>
                          )}
                          <span
                            className={cn(
                              'absolute top-1.5 right-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold',
                              isOutOfStock
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-emerald-100 text-emerald-700',
                            )}
                          >
                            {isOutOfStock ? 'sem estoque' : `${p.stock_quantity} un`}
                          </span>
                          {isSelected && (
                            <span className="absolute top-1.5 left-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white">
                              <Check className="h-3 w-3 stroke-[3]" />
                            </span>
                          )}
                        </div>

                        {/* Bloco 2: código */}
                        <div className="px-2.5 pt-2 flex items-center gap-1.5 text-[11px] font-mono">
                          <span className="font-bold text-slate-700">SKU {p.sku}</span>
                          {p.reduced_code && (
                            <span className="text-slate-400">· Red {p.reduced_code}</span>
                          )}
                        </div>

                        {/* Bloco 3: descrição */}
                        <p className="px-2.5 mt-0.5 text-[13px] font-bold leading-snug text-slate-900 line-clamp-3">
                          {p.name}
                        </p>

                        {/* Bloco 4: marca e localização */}
                        <div className="px-2.5 mt-1 flex items-center justify-between gap-2 text-[10px]">
                          <span className="font-semibold uppercase tracking-wide text-slate-400">
                            {p.brand || ''}
                          </span>
                          {locationDisplay && (
                            <span className="text-slate-500 truncate">📍 {locationDisplay}</span>
                          )}
                        </div>

                        {/* Bloco 5: PREÇO, o número maior */}
                        <div className="mt-auto px-2.5 py-2">
                          <div className="border-t border-slate-100 pt-1.5">
                            <p className="text-[9px] uppercase tracking-wide text-slate-400">
                              Preço
                            </p>
                            {isPriceZeroOrNull ? (
                              <p className="text-sm font-bold text-amber-600">Sob consulta</p>
                            ) : (
                              <p className="text-base font-extrabold text-slate-900 leading-tight">
                                {formatCurrency(p.price)}
                              </p>
                            )}
                          </div>
                        </div>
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
                      className="text-xs text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 h-8 font-medium"
                    >
                      Carregar mais ({matchingProducts.length - visibleCount} restantes)
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
