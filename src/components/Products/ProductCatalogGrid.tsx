import { useNavigate } from 'react-router-dom'
import { Package, MapPin } from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { Product } from '@/types/crm'
import { formatCurrency } from '@/lib/whatsapp'
import { cn } from '@/lib/utils'

/**
 * VISÃO EM CATÁLOGO (pedido 01/12)
 *
 * Ele mostrou a grade de produtos do fornecedor DPA e disse: "gosto muito deste
 * layout, fica muito bem especificado, e para mim que tenho dificuldade em gerir
 * informação visual me ajuda muito".
 *
 * O que faz essa grade funcionar PARA ELE (não é só estética):
 *  - FOTO GRANDE no topo, peça inteira (object-contain), fundo branco limpo;
 *  - informação em BLOCOS curtos e separados, nunca linha corrida de texto:
 *      código original · descrição · aplicação/medida · preço;
 *  - o PREÇO é o número maior do cartão, é o que ele procura primeiro;
 *  - 3 colunas na tela grande, 2 na média, 1 no celular.
 * Regra: ao acrescentar campo, virar mais um bloco rotulado, não juntar na linha.
 */
interface Props {
  products: Product[]
  selectedIds: string[]
  onToggleSelect: (id: string) => void
}

function localizacao(p: Product): string {
  const partes = [p.location_1, p.location_2, p.location_3].filter(Boolean)
  return partes.join(' · ')
}

export function ProductCatalogGrid({ products, selectedIds, onToggleSelect }: Props) {
  const navigate = useNavigate()

  if (!products.length) {
    return (
      <div className="bg-white p-8 rounded-xl border text-center text-slate-500">
        Nenhum produto encontrado.
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {products.map((p) => {
        const foto = p.images && p.images.length > 0 ? p.images[0] : ''
        const marcado = selectedIds.includes(p.id)
        const semEstoque = !p.stock_quantity || p.stock_quantity <= 0
        const semPreco = !p.price || p.price <= 0

        return (
          <div
            key={p.id}
            className={cn(
              'group bg-white rounded-xl border flex flex-col overflow-hidden transition-shadow hover:shadow-md',
              marcado ? 'border-emerald-400 ring-1 ring-emerald-200' : 'border-slate-200',
            )}
          >
            {/* ---------- FOTO (bloco 1) ---------- */}
            <div className="relative">
              <button
                type="button"
                onClick={() => navigate(`/produtos/${p.id}`)}
                className="block w-full aspect-[4/3] bg-white border-b border-slate-100 p-2"
                title="Abrir produto"
              >
                {foto ? (
                  <img
                    src={`${pb.baseUrl}/api/files/products/${p.id}/${foto}?thumb=600x600f`}
                    alt={p.name}
                    className="h-full w-full object-contain transition-transform group-hover:scale-[1.03]"
                    loading="lazy"
                  />
                ) : (
                  <span className="flex h-full w-full flex-col items-center justify-center gap-1 text-slate-300">
                    <Package className="h-8 w-8 stroke-1" />
                    <span className="text-[10px]">sem foto</span>
                  </span>
                )}
              </button>

              {/* Seleção para etiquetas */}
              <label
                className="absolute top-2 left-2 flex h-6 w-6 items-center justify-center rounded-md border border-slate-300 bg-white/90 cursor-pointer"
                title="Selecionar para etiquetas"
              >
                <input
                  type="checkbox"
                  aria-label={`Selecionar produto ${p.name}`}
                  checked={marcado}
                  onChange={() => onToggleSelect(p.id)}
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                />
              </label>
            </div>

            {/* ---------- IDENTIFICAÇÃO (bloco 2) ---------- */}
            <div className="px-3 pt-2.5">
              <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-500">
                <span className="font-semibold text-slate-700">SKU {p.sku}</span>
                {p.reduced_code && <span className="text-slate-400">· Red {p.reduced_code}</span>}
              </div>

              {/* ---------- DESCRIÇÃO (bloco 3) ---------- */}
              <button
                type="button"
                onClick={() => navigate(`/produtos/${p.id}`)}
                className="mt-1 block text-left"
              >
                <p className="text-[13px] font-bold leading-snug text-slate-900 line-clamp-3 group-hover:text-emerald-700 transition-colors">
                  {p.name}
                </p>
              </button>

              {p.brand && (
                <p className="mt-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">
                  {p.brand}
                </p>
              )}

              {/* ---------- ESTOQUE (embaixo da marca) ----------
                  PEDIDO (02/12, por voz): "a quantidade de estoque embaixo da
                  marca. Mesmo que tiver zero, escreve sem estoque." Antes o selo
                  ficava por cima da foto; agora é uma linha de leitura, no
                  mesmo lugar da marca, com o número sempre visível. */}
              <p
                className={cn(
                  'mt-0.5 text-[11px] font-semibold',
                  semEstoque ? 'text-rose-600' : 'text-emerald-700',
                )}
              >
                {semEstoque ? 'sem estoque' : `Estoque: ${p.stock_quantity} un.`}
              </p>
            </div>

            {/* ---------- PREÇO (bloco 4, o número maior) ---------- */}
            <div className="mt-auto px-3 pt-2 pb-3">
              <div className="flex items-end justify-between gap-2 border-t border-slate-100 pt-2">
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-slate-400">Preço</p>
                  {semPreco ? (
                    <p className="text-sm font-bold text-amber-600">Sob consulta</p>
                  ) : (
                    <p className="text-lg font-extrabold text-slate-900 leading-tight">
                      {formatCurrency(p.price)}
                    </p>
                  )}
                </div>
                {localizacao(p) && (
                  <p className="flex items-center gap-1 text-[10px] text-slate-500 text-right">
                    <MapPin className="h-3 w-3 shrink-0" />
                    <span>{localizacao(p)}</span>
                  </p>
                )}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
