import { Order, OrderItem } from '@/types/crm'
import logoPngUrl from '@/assets/logo-rpa-auto-parts-01-definitivo-correto-1d75c.png'

// ============================================================
// FOLHA DA OS — VIA PRODUÇÃO
//
// REESCRITA EM 04/12 20:30, depois de ele abrir o PDF e me dizer:
//   "ela não pode ter valor nem qual cliente é. Então ela tem que vir sem
//    valores e sem o cliente. E eu quero colocar o logo da RPA na folha. …
//    apaga RPA autopeças, o endereço, o CNPJ, apaga tudo isso. Aí só deixar
//    ordem de serviço, número tal e o logo. … dá uma olhada na formatação que
//    ficou uma letra em cima da outra, não ficou legal."
//
// Esta folha vai com as peças para o mecânico. Quem lê já sabe de quem é o
// serviço, então cliente, preço e dados da empresa SOBRAM — e atrapalham.
//
// O que fica: logo, ORDEM DE SERVICO + número, veículo, produtos substituídos,
// serviços e observação com linhas para escrever à mão.
//
// O QUE EU FIZ ERRADO ANTES (e a causa da letra em cima da outra): eu reduzia
// o `y` de 13 em 13 pontos para caber mais linha, mas o texto de 9 pt ocupa
// ~12,7 pt de altura de linha — o 8 pt ficava quase colado e a descrição em
// duas linhas montava em cima do SKU seguinte. Agora uso 17 pt entre linhas de
// tabela e 15 pt entre linhas de texto, e cada bloco sabe onde está.
// ============================================================

interface ImagePayload {
  jpegBytes: Uint8Array
  width: number
  height: number
}

let cachedLogo: ImagePayload | null = null
let logoPromise: Promise<ImagePayload | null> | null = null

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',')
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export async function preloadOrderPdfLogo(): Promise<ImagePayload | null> {
  if (cachedLogo) return cachedLogo
  if (logoPromise) return logoPromise
  logoPromise = new Promise<ImagePayload | null>((resolve) => {
    try {
      if (typeof window === 'undefined' || typeof Image === 'undefined') {
        resolve(null)
        return
      }
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        try {
          // A arte original é um PNG de 4500x4500 com MUITO branco em volta.
          // ⚠️ MEDIDO (04/12): varrer os 20 milhões de pixels procurando a
          // margem travava a aba por segundos — ele clicava em "Imprimir" e
          // achava que não funcionava.
          // Agora: REDUZO primeiro para 760 px e só então procuro a margem.
          const ALVO = 760
          const w0 = img.naturalWidth || 600
          const h0 = img.naturalHeight || 300
          const redW = Math.min(ALVO, w0)
          const redH = Math.max(1, Math.round((h0 * redW) / w0))

          const canvas = document.createElement('canvas')
          canvas.width = redW
          canvas.height = redH
          const ctx0 = canvas.getContext('2d')
          if (!ctx0) {
            resolve(null)
            return
          }
          ctx0.fillStyle = '#ffffff'
          ctx0.fillRect(0, 0, redW, redH)
          ctx0.drawImage(img, 0, 0, redW, redH)
          const dados = ctx0.getImageData(0, 0, redW, redH).data

          let minX = redW
          let minY = redH
          let maxX = -1
          let maxY = -1
          for (let yy = 0; yy < redH; yy++) {
            const base = yy * redW * 4
            for (let xx = 0; xx < redW; xx++) {
              const i = base + xx * 4
              if (dados[i] < 245 || dados[i + 1] < 245 || dados[i + 2] < 245) {
                if (xx < minX) minX = xx
                if (xx > maxX) maxX = xx
                if (yy < minY) minY = yy
                if (yy > maxY) maxY = yy
              }
            }
          }
          if (maxX <= minX || maxY <= minY) {
            minX = 0
            minY = 0
            maxX = redW - 1
            maxY = redH - 1
          }

          const larguraArte = maxX - minX + 1
          const alturaArte = maxY - minY + 1
          const alvoW = larguraArte
          const alvoH = alturaArte

          const c2 = document.createElement('canvas')
          c2.width = alvoW
          c2.height = alvoH
          const ctx2 = c2.getContext('2d')
          if (!ctx2) {
            resolve(null)
            return
          }
          ctx2.fillStyle = '#ffffff'
          ctx2.fillRect(0, 0, alvoW, alvoH)
          ctx2.drawImage(canvas, minX, minY, larguraArte, alturaArte, 0, 0, alvoW, alvoH)
          const jpg = c2.toDataURL('image/jpeg', 0.94)
          cachedLogo = { jpegBytes: dataUrlToBytes(jpg), width: alvoW, height: alvoH }
          resolve(cachedLogo)
        } catch (_) {
          resolve(null)
        }
      }
      img.onerror = () => resolve(null)
      img.src = logoPngUrl
    } catch (_) {
      resolve(null)
    }
  })
  return logoPromise
}

function clean(text: string | null | undefined): string {
  if (!text) return ''
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[^\x20-\x7E\n]/g, ' ')
    .replace(/[\\()]/g, '')
    .trim()
}

// Larguras oficiais (milésimos de em) da Helvetica e da Helvetica-Bold: servem
// para MEDIR o texto em vez de estimar "9,4 por letra" — era dessa estimativa
// que vinha o desalinhamento entre o título e o número da OS.
const W_HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
  761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761,
  761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 278, 333, 556, 556, 556, 556,
  260, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333,
  333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667,
  278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667,
  611, 556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556,
  556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
]
const W_HELV_B = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
  761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761,
  761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 761, 278, 333, 556, 556, 556, 556,
  280, 556, 333, 737, 370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333,
  333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722, 667, 667, 667, 667,
  278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667,
  611, 556, 556, 556, 556, 556, 556, 889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611,
  611, 611, 611, 611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556,
]

function larguraTexto(texto: string, tamanho: number, negrito: boolean): number {
  const tab = negrito ? W_HELV_B : W_HELV
  let total = 0
  for (let i = 0; i < texto.length; i++) {
    const code = texto.charCodeAt(i)
    if (code < 32 || code > 255) {
      total += 500
      continue
    }
    total += tab[code - 32] || 500
  }
  return (total * tamanho) / 1000
}

function esc(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

function wrap(text: string, max = 78): string[] {
  if (!text) return []
  const out: string[] = []
  for (const para of text.split('\n')) {
    const t = para.trim()
    if (!t) {
      out.push('')
      continue
    }
    let line = ''
    for (const word of t.split(/\s+/)) {
      if (!line) line = word
      else if ((line + ' ' + word).length <= max) line += ' ' + word
      else {
        out.push(line)
        line = word
      }
    }
    if (line) out.push(line)
  }
  return out
}

/**
 * Localização do produto para a folha de produção.
 *
 * PEDIDO DO RAPHAEL (06/12): "Na frente da SKU da OS deixa a localização dos produtos".
 * A folha vai para o mecânico, que precisa saber em que prateleira pegar a peça
 * antes de ler o código.
 *
 * A localização no cadastro são TRÊS campos (location_1/2/3), ex.: 2 | A | 7.
 * A saída é 2-A-7. Se só um estiver preenchido, sai só ele. Se nenhum, sai vazio
 * e a folha mostra apenas o SKU.
 */
function textoLocalizacao(item: OrderItem): string {
  const it = item as unknown as { expand?: { product_id?: Record<string, unknown> } }
  const prod = it.expand?.product_id
  const limpa = (v: unknown) => String(v ?? '').trim()

  const partes: string[] = []
  if (prod) {
    partes.push(limpa(prod.location_1), limpa(prod.location_2), limpa(prod.location_3))
  }
  // o próprio item também pode carregar a localização (quando o chamador preenche)
  const proprio = item as unknown as {
    location_1?: string
    location_2?: string
    location_3?: string
    localizacao?: string
  }
  if (!partes.some(Boolean)) {
    partes.push(limpa(proprio.location_1), limpa(proprio.location_2), limpa(proprio.location_3))
  }
  if (!partes.some(Boolean) && limpa(proprio.localizacao)) {
    return limpa(proprio.localizacao)
  }
  return partes.filter(Boolean).join('-')
}

/**
 * Saldo em estoque do produto, para a folha.
 *
 * PEDIDO DELE (06/12, no mesmo áudio): "no fim, você colocaria saldo, saldo
 * total, a quantidade, o saldo que tem no estoque... já dá para usar como
 * conferência isso na separação do produto".
 *
 * Devolve null quando o produto não veio expandido — aí a folha não inventa
 * número nenhum, só omite.
 */
function saldoDoProduto(item: OrderItem): number | null {
  const it = item as unknown as {
    expand?: { product_id?: Record<string, unknown> }
    stock_quantity?: number
  }
  const prod = it.expand?.product_id
  const bruto = prod ? prod.stock_quantity : it.stock_quantity
  if (bruto === undefined || bruto === null || bruto === '') return null
  const n = Number(bruto)
  return Number.isFinite(n) ? n : null
}

export interface OrderPdfData {
  order: Order
  items: OrderItem[]
  /** ignorado: a via de produção não mostra cliente. Mantido para não quebrar chamadas. */
  customer?: unknown
}
/**
 * Gera os bytes do PDF da FOLHA DA OS (via produção).
 *
 * SEM cliente, SEM preço, SEM dados da empresa. Só o que o mecânico precisa.
 */
export function generateOrderPdfBytes(data: OrderPdfData, logo?: ImagePayload | null): Uint8Array {
  const { order, items } = data
  const encoder = new TextEncoder()
  const temLogo = Boolean(logo && logo.jpegBytes && logo.jpegBytes.length > 0)

  const marginX = 40
  const pageWidth = 595
  const pageHeight = 842
  const rightX = pageWidth - marginX

  let s = ''

  // ---------------------------------------------------------------- cabeçalho
  // A logo à esquerda (proporção preservada), o título à direita.
  const logoW = 190
  const logoH = temLogo && logo ? (logo.height * logoW) / logo.width : 0
  const logoY = pageHeight - 46 - logoH
  if (temLogo && logo) {
    s += 'q\n'
    s += `${logoW} 0 0 ${logoH} ${marginX} ${logoY} cm\n`
    s += '/ImLogo Do\n'
    s += 'Q\n'
  }

  // ---- COLUNA DIREITA: título, número e veículo ----
  // Medido com a tabela oficial de largura (larguraTexto), não com "9,4 por
  // letra": era dessa estimativa aproximada que vinha o desalinhamento.
  const direita = (texto: string, tamanho: number, negrito: boolean, topoY: number) => {
    const lw = larguraTexto(texto, tamanho, negrito)
    const fonte = negrito ? '/F2' : '/F1'
    return (
      'BT ' +
      fonte +
      ' ' +
      tamanho +
      ' Tf 1 0 0 1 ' +
      (rightX - lw) +
      ' ' +
      topoY +
      ' Tm (' +
      esc(texto) +
      ') Tj ET\n'
    )
  }

  s += '0.06 0.09 0.16 rg\n'
  const topoTitulo = pageHeight - 66
  s += direita('ORDEM DE SERVICO', 18, true, topoTitulo)
  s += direita(clean(order.code || 'OS'), 18, true, topoTitulo - 30)
  let topoVeiculo = topoTitulo - 30
  if (order.vehicle) {
    topoVeiculo = topoTitulo - 56
    s += '0.20 0.24 0.30 rg\n'
    s += direita('VEICULO: ' + clean(order.vehicle), 10, false, topoVeiculo)
    s += '0 0 0 rg\n'
  }

  // régua sob o cabeçalho
  const yTopo = Math.min(logoY, topoVeiculo) - 26
  s += '0.80 0.84 0.89 RG 1 w\n'
  s += `${marginX} ${yTopo} m ${rightX} ${yTopo} l S\n`

  let y = yTopo - 30

  // ------------------------------------------------- PRODUTOS SUBSTITUÍDOS
  s += '0.06 0.09 0.16 rg\n'
  s +=
    'BT /F2 12 Tf 1 0 0 1 ' +
    marginX +
    ' ' +
    y +
    ' Tm (' +
    esc('PRODUTOS SUBSTITUIDOS') +
    ') Tj ET\n'
  y -= 8
  s += '0.04 0.48 0.32 RG 2 w\n'
  s += `${marginX} ${y} m ${marginX + 150} ${y} l S\n`
  y -= 22

  // Linha de texto com espaçamento folgado: 9 pt de fonte, 17 pt entre linhas.
  // Este é o número que conserta a "letra em cima da outra".
  const LINHA = 22

  const produtos = items.filter((it) => (it.item_type || 'produto') === 'produto')

  if (produtos.length === 0) {
    s += '0.45 0.48 0.55 rg\n'
    s +=
      'BT /F1 10 Tf 1 0 0 1 ' + marginX + ' ' + y + ' Tm (' + esc('(nenhum produto)') + ') Tj ET\n'
    s += '0 0 0 rg\n'
    y -= LINHA
  }

  for (const p of produtos) {
    // ORDEM DA LINHA, ditada por ele em 06/12 (voz):
    //   "a quantidade que vai ser utilizada na OS fique antes do produto... vai
    //    pôr o número do SKU e na frente vai colocar o saldo do estoque...
    //    já dá para usar como conferência na separação do produto."
    //
    //   2 un.   1-A-2   6443                        saldo 12
    //
    // Cada pedaço é posicionado pela LARGURA MEDIDA, não por estimativa: era a
    // estimativa que empurrava o texto por cima do outro quando o SKU era longo.
    const sku = clean(p.sku || '')
    const qtd = Number(p.quantity_ordered) || 1
    const local = textoLocalizacao(p)
    const saldo = saldoDoProduto(p)

    let cursorX = marginX

    // 1) quantidade necessária, na frente de tudo
    const txtQtd = String(qtd) + ' un.'
    s += 'BT /F2 10 Tf 1 0 0 1 ' + cursorX + ' ' + y + ' Tm (' + esc(txtQtd) + ') Tj ET\n'
    cursorX += larguraTexto(txtQtd, 10, true) + 16

    // 2) localização, antes do código: é onde o mecânico vai com o olho primeiro
    if (local) {
      const txtLocal = local + '   '
      s += 'BT /F1 9 Tf 1 0 0 1 ' + cursorX + ' ' + y + ' Tm (' + esc(txtLocal) + ') Tj ET\n'
      cursorX += larguraTexto(txtLocal, 9, false)
    }

    // 3) SKU
    if (sku) {
      s += 'BT /F2 10 Tf 1 0 0 1 ' + cursorX + ' ' + y + ' Tm (' + esc(sku) + ') Tj ET\n'
    }

    // 4) saldo em estoque no fim da linha — serve de conferência na separação
    // Quando o saldo é MENOR que o que a OS pede, o aviso fica explícito: é o
    // caso em que alguém tem de comprar/transferir antes de separar.
    if (saldo !== null) {
      const falta = saldo < qtd
      const txtSaldo = falta
        ? 'saldo ' + saldo + ' (falta ' + (qtd - saldo) + ')'
        : 'saldo ' + saldo
      const wSaldo = larguraTexto(txtSaldo, 9, false)
      s += falta ? '0.65 0.10 0.10 rg\n' : '0.42 0.45 0.52 rg\n'
      s +=
        'BT /F1 9 Tf 1 0 0 1 ' + (rightX - wSaldo) + ' ' + y + ' Tm (' + esc(txtSaldo) + ') Tj ET\n'
      s += '0 0 0 rg\n'
    }
    y -= LINHA

    // descrição do que vai ser substituído, indentada e quebrada com folga
    const desc = clean(p.replaced_part || p.name || '')
    const linhas = wrap(desc, 66)
    for (const l of linhas) {
      s += 'BT /F1 10 Tf 1 0 0 1 ' + (marginX + 14) + ' ' + y + ' Tm (' + esc(l) + ') Tj ET\n'
      y -= LINHA
    }
    // nome do catálogo só quando acrescenta algo diferente do descritivo
    if (p.replaced_part && p.name && clean(p.name) !== clean(p.replaced_part)) {
      const sub = wrap(clean(p.name), 70)
      s += '0.42 0.45 0.52 rg\n'
      for (const l of sub) {
        s += 'BT /F1 8 Tf 1 0 0 1 ' + (marginX + 14) + ' ' + y + ' Tm (' + esc(l) + ') Tj ET\n'
        y -= 19
      }
      s += '0 0 0 rg\n'
    }
    y -= 6 // respiro entre produtos
  }

  // ------------------------------------------------------------- SERVIÇOS
  y -= 12
  s += '0.06 0.09 0.16 rg\n'
  s += 'BT /F2 12 Tf 1 0 0 1 ' + marginX + ' ' + y + ' Tm (' + esc('SERVICOS') + ') Tj ET\n'
  y -= 8
  s += '0.04 0.48 0.32 RG 2 w\n'
  s += `${marginX} ${y} m ${marginX + 90} ${y} l S\n`
  y -= 22

  const servicos = items.filter((it) => it.item_type === 'servico')
  if (servicos.length === 0) {
    s += '0.45 0.48 0.55 rg\n'
    s +=
      'BT /F1 10 Tf 1 0 0 1 ' + marginX + ' ' + y + ' Tm (' + esc('(nenhum servico)') + ') Tj ET\n'
    s += '0 0 0 rg\n'
    y -= LINHA
  }
  for (const sv of servicos) {
    const nome = clean(sv.service_description || sv.name || 'Servico')
    for (const l of wrap(nome, 66)) {
      // marcador quadrado, como lista
      s += '0.04 0.48 0.32 rg\n'
      s += `${marginX} ${y + 2} 4 4 re f\n`
      s += '0 0 0 rg\n'
      s += 'BT /F1 10 Tf 1 0 0 1 ' + (marginX + 14) + ' ' + y + ' Tm (' + esc(l) + ') Tj ET\n'
      y -= LINHA
    }
    y -= 4
  }

  // ----------------------------------------------------------- OBSERVAÇÃO
  y -= 12
  s += '0.06 0.09 0.16 rg\n'
  s += 'BT /F2 12 Tf 1 0 0 1 ' + marginX + ' ' + y + ' Tm (' + esc('OBSERVACAO') + ') Tj ET\n'
  y -= 8
  s += '0.04 0.48 0.32 RG 2 w\n'
  s += `${marginX} ${y} m ${marginX + 120} ${y} l S\n`
  y -= 24

  const obs = clean(order.notes || '')
  if (obs) {
    for (const l of wrap(obs, 78)) {
      s += 'BT /F1 10 Tf 1 0 0 1 ' + marginX + ' ' + y + ' Tm (' + esc(l) + ') Tj ET\n'
      y -= LINHA
    }
    y -= 8
  }

  // linhas para ele escrever à mão — o que ele faz de verdade na bancada
  const rodapeY = 132
  while (y > rodapeY + 10) {
    s += '0.84 0.86 0.90 RG 0.5 w\n'
    s += `${marginX} ${y} m ${rightX} ${y} l S\n`
    y -= 24
  }

  // assinaturas
  s += '0.80 0.84 0.89 RG 1 w\n'
  s += `${marginX} ${rodapeY} m ${rightX} ${rodapeY} l S\n`
  s +=
    'BT /F1 9 Tf 1 0 0 1 ' +
    marginX +
    ' ' +
    (rodapeY - 20) +
    ' Tm (' +
    esc('Executado por') +
    ') Tj ET\n'
  s +=
    'BT /F1 9 Tf 1 0 0 1 ' +
    (rightX - 96) +
    ' ' +
    (rodapeY - 20) +
    ' Tm (' +
    esc('Data: ___/___/_____') +
    ') Tj ET\n'

  // --------------------------------------------------------------- PDF
  const contentBytes = encoder.encode(s)
  const numObjects = temLogo ? 7 : 6
  const resourcesStr = temLogo
    ? '<< /Font << /F1 5 0 R /F2 6 0 R >> /XObject << /ImLogo 7 0 R >> >>'
    : '<< /Font << /F1 5 0 R /F2 6 0 R >> >>'

  const chunks: { id: number; data: Uint8Array }[] = []
  chunks.push({
    id: 1,
    data: encoder.encode('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
  })
  chunks.push({
    id: 2,
    data: encoder.encode('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
  })
  chunks.push({
    id: 3,
    data: encoder.encode(
      `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources ${resourcesStr} >>\nendobj\n`,
    ),
  })
  const h4 = encoder.encode(`4 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`)
  const f4 = encoder.encode('\nendstream\nendobj\n')
  const o4 = new Uint8Array(h4.length + contentBytes.length + f4.length)
  o4.set(h4, 0)
  o4.set(contentBytes, h4.length)
  o4.set(f4, h4.length + contentBytes.length)
  chunks.push({ id: 4, data: o4 })
  chunks.push({
    id: 5,
    data: encoder.encode(
      '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    ),
  })
  chunks.push({
    id: 6,
    data: encoder.encode(
      '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    ),
  })
  if (temLogo && logo) {
    const h7 = encoder.encode(
      `7 0 obj\n<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.jpegBytes.length} >>\nstream\n`,
    )
    const f7 = encoder.encode('\nendstream\nendobj\n')
    const o7 = new Uint8Array(h7.length + logo.jpegBytes.length + f7.length)
    o7.set(h7, 0)
    o7.set(logo.jpegBytes, h7.length)
    o7.set(f7, h7.length + logo.jpegBytes.length)
    chunks.push({ id: 7, data: o7 })
  }

  const headerBytes = encoder.encode('%PDF-1.4\n')
  const offsets: number[] = new Array(numObjects + 1)
  offsets[0] = 0
  let currentOffset = headerBytes.length
  for (const obj of chunks) {
    offsets[obj.id] = currentOffset
    currentOffset += obj.data.length
  }
  const xrefStart = currentOffset
  let xrefStr = `xref\n0 ${numObjects + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= numObjects; i++) {
    xrefStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  xrefStr += `trailer\n<< /Size ${numObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  const xrefBytes = encoder.encode(xrefStr)

  const total = currentOffset + xrefBytes.length
  const finalPdf = new Uint8Array(total)
  finalPdf.set(headerBytes, 0)
  let pos = headerBytes.length
  for (const obj of chunks) {
    finalPdf.set(obj.data, pos)
    pos += obj.data.length
  }
  finalPdf.set(xrefBytes, pos)
  return finalPdf
}

export async function printOrderPdf(data: OrderPdfData): Promise<void> {
  const logo = await preloadOrderPdfLogo()
  const bytes = generateOrderPdfBytes(data, logo)
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer
  const blob = new Blob([ab], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const w = window.open(url, '_blank')
  if (!w) {
    const a = document.createElement('a')
    a.href = url
    a.download = `${(data.order.code || 'OS').replace(/[^a-zA-Z0-9-_]/g, '_')}.pdf`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export async function downloadOrderPdf(data: OrderPdfData): Promise<void> {
  const logo = await preloadOrderPdfLogo()
  const bytes = generateOrderPdfBytes(data, logo)
  const ab = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer
  const blob = new Blob([ab], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${(data.order.code || 'OS').replace(/[^a-zA-Z0-9-_]/g, '_')}.pdf`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
