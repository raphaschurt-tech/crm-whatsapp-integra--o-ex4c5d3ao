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

// Famílias que são INSUMO, não peça de venda. Fora do orçamento (pedido 02/12).
const FAMILIAS_INSUMO = ['MATERIA PRIMA / INSUMOS', 'MATERIAL DE USO E CONSUMO', 'MATERIA PRIMA']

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

    // ⭐ INSUMO NÃO ENTRA NO ORÇAMENTO (pedido 02/12, por voz): "no orçamento
    // não poderia estar aparecendo os insumos". São matéria-prima e material de
    // consumo (gás, estopa, borracha, insumo de usinagem): não é peça de venda.
    // Ficam visíveis no Estoque & Produção e no modo 'compra'.
    const ehInsumo = (p: Product) => {
      const fam = String(p.sou_family || '')
        .trim()
        .toUpperCase()
      if (FAMILIAS_INSUMO.indexOf(fam) !== -1) return true
      // Alguns insumos vêm com família de montadora (ex.: PRETO CADILAC). O
      // nome é a única pista: tinta, gás, estopa, carga, argônio.
      const nome = String(p.name || '').toUpperCase()
      return /\b(TINTA|GAS |GÁS |ARGONIO|ARGÔNIO|ESTOPA|BORRACHA SA|SOLVENTE|THINNER|CARGA DE GAS)/.test(
        nome,
      )
    }

    return products.filter((p) => {
      // 0. Insumo fora da busca de venda (mas o já escolhido continua aparecendo)
      if (ehInsumo(p)) {
        const ehOSelecionado =
          Boolean(value) &&
          (p.id === value || p.name.trim().toLowerCase() === value.trim().toLowerCase())
        if (!ehOSelecionado) return false
      }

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

  // Trava a rolagem da página por trás do painel e fecha no ESC.
  // Antes o painel era preso ao campo: abria para baixo ou para cima conforme
  // coubesse, e ficava deslocado quando o campo estava no fim da tela.
  useEffect(() => {
    if (!wide || !isOpen) return
    const overflowAntes = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const aoTeclar = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setIsOpen(false)
    }
    window.addEventListener('keydown', aoTeclar)
    return () => {
      document.body.style.overflow = overflowAntes
      window.removeEventListener('keydown', aoTeclar)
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

  // Estoque: mostrar SEMPRE a quantidade, inclusive ZERO.
  // PEDIDO (02/12): "mesmo que tiver sem estoque, sem estoque zero". Antes zero
  // virava "Sem estoque" sem número e fração virava "menos de 1 un.".
  // Os únicos fracionados do catálogo são 4 insumos (0,02 / 0,10), que agora
  // nem aparecem no orçamento — mas o formatador fica correto de qualquer forma.
  const estoqueTexto = (q: number) => {
    const n = Number(q) || 0
    if (Number.isInteger(n)) return `${n} un.`
    return `${n.toFixed(2).replace('.', ',')} un.`
  }

  const hasSelectionOrText = Boolean(value || displayValue || searchTerm)

  // RESERVAS POR OS (passo 2, pedido de 04/12): "tem estoque, porém está
  // reservado para a OS tal". O total reservado já existia, mas não dizia POR
  // QUEM. A rota devolve, por produto, as OS vivas que seguram a peça.
  const [reservasPorProduto, setReservasPorProduto] = useState<
    Record<string, { ordem: string; quantidade: number }[]>
  >({})

  useEffect(() => {
    if (!isOpen) return
    const ids = filteredProducts
      .map((p) => p.id)
      .filter(Boolean)
      .slice(0, 60)
    if (ids.length === 0) return
    let cancelado = false
    ;(async () => {
      try {
        const res = await pb.send<{
          success: boolean
          reservas: Record<
            string,
            { order_id: string; order_code: string; cliente: string; quantidade: number }[]
          >
        }>(`/backend/v1/stock/reservas?ids=${encodeURIComponent(ids.join(','))}`, {
          method: 'GET',
        })
        if (cancelado) return
        const mapa: Record<string, { ordem: string; quantidade: number }[]> = {}
        const dados = (res && res.reservas) || {}
        Object.keys(dados).forEach((pid) => {
          const lista = dados[pid] || []
          if (lista.length === 0) return
          mapa[pid] = lista.map((r) => ({
            ordem: r.order_code || '',
            quantidade: Number(r.quantidade) || 0,
          }))
        })
        setReservasPorProduto(mapa)
      } catch (_) {
        // sem reservas não é erro: a busca continua sem o detalhe
      }
    })()
    return () => {
      cancelado = true
    }
  }, [isOpen, filteredProducts])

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
            // `fixed`/`inset-*` montados dinamicamente NÃO são gerados pelo
            // Tailwind (a classe não existe no código final) e o painel ficava
            // com 20x20px. Posição vai por style inline abaixo.
            'z-50 bg-white border border-slate-200 shadow-2xl animate-in fade-in-50 zoom-in-95 flex flex-col overflow-hidden',
            // TELA INTEIRA quando `wide` (pedido 02/12): ocupa a janela toda,
            // sem seguir o campo de busca. Antes o painel se ancorava no campo
            // e ficava deslocado quando ele estava no fim da tela.
            wide ? 'rounded-xl' : 'absolute left-0 top-full mt-1.5 w-full rounded-xl',
          )}
          style={
            wide
              ? {
                  position: 'fixed',
                  top: 16,
                  left: 16,
                  right: 16,
                  bottom: 16,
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
            <div className="flex items-center gap-2 text-sm text-slate-600">
              <Package className="h-4 w-4 text-emerald-600" />
              <span className="text-base font-bold text-slate-800">Escolher produto</span>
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
              className="h-8 px-3 text-sm text-slate-600 hover:text-slate-900"
            >
              <X className="h-4 w-4 mr-1" /> Fechar
            </Button>
          </div>

          {/* Busca DENTRO do painel, colada na grade (pedido: "algum campo de
              busca ali perto daquele layout") */}
          <div className="px-3 py-2 border-b border-slate-100 bg-white shrink-0">
            <div className="relative">
              <Search className="absolute left-3 top-3 h-5 w-5 text-slate-400" />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por nome, SKU, marca ou código..."
                className="pl-10 h-12 text-base"
                autoFocus
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-3 top-3.5 text-slate-400 hover:text-slate-600"
                  title="Limpar busca"
                >
                  <X className="h-5 w-5" />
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
                <div className="px-4 py-2 text-sm text-slate-600 font-medium flex items-center justify-between sticky top-0 bg-slate-50/95 backdrop-blur z-[1] border-b border-slate-100">
                  <span>
                    {matchingProducts.length}
                    {matchingProducts.length !== scopedProducts.length
                      ? ` de ${scopedProducts.length}`
                      : ''}{' '}
                    produto(s)
                  </span>
                  <span className="text-xs text-slate-500">Clique no cartão para escolher</span>
                </div>

                {/* 4 produtos por linha (pedido 02/12): com a tela do mesmo
                    tamanho, o cartão era grande demais em 3 colunas. */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 p-4">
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
                        {/* Bloco 1: FOTO GRANDE (sem selo por cima — pedido 02/12) */}
                        <div className="relative w-full aspect-[4/3] bg-white border-b border-slate-100 p-2">
                          {foto ? (
                            <img
                              src={`${pb.baseUrl}/api/files/products/${p.id}/${foto}?thumb=400x400f`}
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
                          {isSelected && (
                            <span className="absolute top-1.5 left-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-600 text-white">
                              <Check className="h-3 w-3 stroke-[3]" />
                            </span>
                          )}
                        </div>

                        {/* Bloco 2: código (letra maior — pedido 02/12) */}
                        <div className="px-3 pt-2.5 flex items-center gap-2 text-sm font-mono">
                          <span className="font-bold text-slate-800">SKU {p.sku}</span>
                          {p.reduced_code && (
                            <span className="text-slate-500">· Red {p.reduced_code}</span>
                          )}
                        </div>

                        {/* Bloco 3: descrição */}
                        <p className="px-3 mt-1 text-base font-bold leading-snug text-slate-900 line-clamp-3">
                          {p.name}
                        </p>

                        {/* Bloco 4: marca, localização e ESTOQUE
                            PEDIDO (02/12): aumentar SÓ a letra da localização e
                            trazer SEMPRE a quantidade de estoque, inclusive zero
                            ("mesmo que tiver sem estoque, sem estoque zero"). */}
                        <div className="px-3 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                            {p.brand || ''}
                          </span>
                          {locationDisplay && (
                            <span className="text-lg font-bold leading-tight text-slate-700">
                              📍 {locationDisplay}
                            </span>
                          )}
                          <span
                            className={cn(
                              'text-sm font-bold',
                              isOutOfStock ? 'text-rose-600' : 'text-emerald-700',
                            )}
                          >
                            Estoque: {estoqueTexto(p.stock_quantity)}
                          </span>
                        </div>

                        {/* RESERVADO PARA OS (passo 2, pedido 04/12): mostra QUEM
                            está segurando a peça, não só o número. */}
                        {(() => {
                          const lista = reservasPorProduto[p.id] || []
                          if (lista.length === 0) return null
                          const totalReservado = lista.reduce((s, r) => s + r.quantidade, 0)
                          const disponivel = Number(p.stock_quantity || 0) - totalReservado
                          const ordens = lista
                            .map((r) => r.ordem)
                            .filter((v, i, a) => v && a.indexOf(v) === i)
                          return (
                            <div className="px-3 pb-1 flex flex-col gap-0.5">
                              <span className="text-xs font-bold text-amber-700">
                                Reservado: {estoqueTexto(totalReservado)}
                                {ordens.length > 0 ? ` (${ordens.join(', ')})` : ''}
                              </span>
                              <span
                                className={cn(
                                  'text-xs font-bold',
                                  disponivel > 0 ? 'text-emerald-700' : 'text-rose-600',
                                )}
                              >
                                Disponível: {estoqueTexto(Math.max(0, disponivel))}
                              </span>
                            </div>
                          )
                        })()}

                        {/* Bloco 5: PREÇO, o número maior */}
                        <div className="mt-auto px-3 py-2.5">
                          <div className="border-t border-slate-100 pt-2">
                            <p className="text-[11px] uppercase tracking-wide text-slate-400">
                              Preço
                            </p>
                            {isPriceZeroOrNull ? (
                              <p className="text-lg font-bold text-amber-600">Sob consulta</p>
                            ) : (
                              <p className="text-2xl font-extrabold text-slate-900 leading-tight">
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
