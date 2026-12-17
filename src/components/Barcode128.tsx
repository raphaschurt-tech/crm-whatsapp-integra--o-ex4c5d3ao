import React, { useMemo } from 'react'
import { encodeCode128, generateBarcodeSvgPath } from '@/lib/barcode128'

export interface Barcode128Props {
  value: string
  height?: number // Altura das barras no SVG (ex: 36)
  className?: string
  showText?: boolean
  textClassName?: string
  quietZone?: boolean
  /**
   * Largura do módulo mais fino, em milímetros.
   *
   * ⭐ CORREÇÃO 17/12 (leitor não lia a etiqueta): o código era ESTICADO para
   * ocupar os 66 mm da etiqueta. Com 57 módulos, cada barrinha saía com
   * 66/57 = 1,16 mm. O padrão do Code 128 aceita no máximo 0,5 mm de módulo —
   * estávamos 2,3x acima, e é por isso que imprimia bonito e o leitor não
   * decodificava. Agora a largura é FIXA em mm e o código fica com o tamanho
   * certo (SKU de 4 dígitos ≈ 19 mm de largura).
   */
  moduleWidthMm?: number
  /** Número de módulos de margem branca de cada lado (padrão Code 128 = 10). */
  quietZoneModules?: number
}

/**
 * Componente React que renderiza o código de barras Code 128 via SVG puro,
 * escalável vetorialmente e com fidelidade perfeita para impressoras térmicas (Zebra, Argox, etc).
 *
 * ⚠️ NUNCA estique este SVG para caber na etiqueta (`w-full`): o código de
 * barras tem uma largura física determinada pelo padrão. Esticá-lo engrossa as
 * barras e o leitor para de ler. Deixe a largura vir de `moduleWidthMm`.
 */
export const Barcode128: React.FC<Barcode128Props> = ({
  value,
  height = 36,
  className = '',
  showText = false,
  textClassName = '',
  quietZone = true,
  moduleWidthMm = 0.33,
  quietZoneModules = 10,
}) => {
  const { pathData, totalWidthModules, totalHeight } = useMemo(() => {
    const encoded = encodeCode128(value)
    if (!encoded.binary) {
      return { pathData: '', totalWidthModules: 0, totalHeight: height }
    }

    const qz = quietZone ? quietZoneModules : 0
    const paddedBinary = '0'.repeat(qz) + encoded.binary + '0'.repeat(qz)
    const svgRes = generateBarcodeSvgPath(paddedBinary, 1, height)

    return {
      pathData: svgRes.path,
      totalWidthModules: svgRes.totalWidth,
      totalHeight: height,
    }
  }, [value, height, quietZone, quietZoneModules])

  if (!pathData) {
    return <div className="text-xs text-red-500 italic">Código inválido</div>
  }

  // Largura física real do código, em mm. O viewBox usa "1 unidade = 1 módulo",
  // e o width em mm trava a escala: preserveAspectRatio="none" NÃO estica mais
  // nada porque a proporção já é a correta.
  const larguraMm = totalWidthModules * moduleWidthMm

  return (
    <div className={`flex flex-col items-center ${className}`}>
      <svg
        viewBox={`0 0 ${totalWidthModules} ${totalHeight}`}
        preserveAspectRatio="none"
        style={{
          width: `${larguraMm}mm`,
          height: '100%',
          maxWidth: '100%',
          display: 'block',
          shapeRendering: 'crispEdges',
        }}
      >
        <path d={pathData} fill="#000000" />
      </svg>
      {showText && (
        <span
          className={`font-mono font-bold tracking-wider text-center block ${
            textClassName || 'text-xs text-slate-800'
          }`}
        >
          {value}
        </span>
      )}
    </div>
  )
}

export default Barcode128
