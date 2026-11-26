import { useState } from 'react'
import pb from '@/lib/pocketbase/client'
import { ImageOff } from 'lucide-react'

interface ProductImagesProps {
  productId: string
  images?: string[]
  /** Altura máxima da foto principal */
  height?: number
  /** Mostra a tira de miniaturas quando há mais de uma foto */
  showThumbs?: boolean
  className?: string
}

/**
 * Galeria de fotos do produto.
 * Fotos ficam no campo `images` da coleção products (até 6 por produto).
 * A primeira é a capa; as demais aparecem como miniaturas clicáveis.
 */
export function ProductImages({
  productId,
  images,
  height = 320,
  showThumbs = true,
  className = '',
}: ProductImagesProps) {
  const lista = (images || []).filter(Boolean)
  const [ativa, setAtiva] = useState(0)

  if (lista.length === 0) {
    return (
      <div
        className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-200 bg-slate-50 text-slate-400 ${className}`}
        style={{ height }}
      >
        <ImageOff className="h-8 w-8" />
        <span className="text-xs">Sem foto cadastrada</span>
      </div>
    )
  }

  const indice = Math.min(ativa, lista.length - 1)
  const urlDe = (arquivo: string, miniatura: boolean) => {
    const base = `${pb.baseUrl}/api/files/products/${productId}/${arquivo}`
    return miniatura ? `${base}?thumb=400x400` : base
  }

  return (
    <div className={className}>
      <div
        className="relative overflow-hidden rounded-xl border border-slate-200 bg-white flex items-center justify-center"
        style={{ height }}
      >
        <img
          src={urlDe(lista[indice], false)}
          alt="Foto do produto"
          className="h-full w-full object-contain"
          loading="lazy"
        />
        {lista.length > 1 && (
          <span className="absolute bottom-2 right-2 rounded-full bg-slate-900/70 px-2 py-0.5 text-[11px] font-medium text-white">
            {indice + 1} / {lista.length}
          </span>
        )}
      </div>

      {showThumbs && lista.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {lista.map((arquivo, i) => (
            <button
              key={arquivo}
              type="button"
              onClick={() => setAtiva(i)}
              className={`h-14 w-14 overflow-hidden rounded-lg border-2 bg-white transition ${
                i === indice
                  ? 'border-emerald-500 ring-1 ring-emerald-300'
                  : 'border-slate-200 hover:border-slate-300'
              }`}
              title={`Foto ${i + 1}`}
            >
              <img
                src={urlDe(arquivo, true)}
                alt={`Foto ${i + 1}`}
                className="h-full w-full object-cover"
                loading="lazy"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
