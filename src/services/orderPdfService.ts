import { Order, OrderItem, Customer } from '@/types/crm'
import logoPngUrl from '@/assets/logo-4855f.png'

// ============================================================
// FOLHA DA OS — VIA PRODUÇÃO
//
// Pedido dele (voz 04/12 19:49): "a gente usava uma via do cliente, uma via
// administração, uma via produção, só que a gente nunca entrega essas, não toma
// conta delas. Então eu queria deixar só a via produção."
//
// Decisão (03/12): NÃO escrever a palavra "cortesia" na folha. Ele mesmo
// escreve a observação à mão. A folha tem, nesta ordem:
//   1. Produtos que vão ser substituídos
//   2. Serviços (mão de obra)
//   3. Observação livre
//
// Mesmo papel A4 do orçamento, mesma logo — só que gerado pelo CRM, e vai junto
// com as peças para o funcionário.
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
          const canvas = document.createElement('canvas')
          const w = img.naturalWidth || 600
          const h = img.naturalHeight || 300
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            resolve(null)
            return
          }
          // fundo branco, para o JPEG não virar preto
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, w, h)
          ctx.drawImage(img, 0, 0, w, h)
          const dataUrl = canvas.toDataURL('image/jpeg', 0.92)
          cachedLogo = { jpegBytes: dataUrlToBytes(dataUrl), width: w, height: h }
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

/** Remove acentos e caracteres fora do ASCII imprimível */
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

function money(v: number | null | undefined): string {
  const n = Number(v) || 0
  return (
    'R$ ' +
    n
      .toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      .replace(/\s+/g, ' ')
  )
}

export interface OrderPdfData {
  order: Order
  items: OrderItem[]
  customer?: Customer | null
}

/**
 * Gera os bytes do PDF da FOLHA DA OS (via produção).
 */
export function generateOrderPdfBytes(data: OrderPdfData, logo?: ImagePayload | null): Uint8Array {
  const { order, items, customer } = data
  const encoder = new TextEncoder()

  const temLogo = Boolean(logo && logo.jpegBytes && logo.jpegBytes.length > 0)

  const marginX = 36
  const pageWidth = 595
  let s = ''

  // barra do topo
  s += '0.04 0.48 0.32 rg\n'
  s += `0 834 ${pageWidth} 8 re f\n`

  // logo
  if (temLogo && logo) {
    s += 'q\n'
    s += `114 0 0 57 ${marginX} 762 cm\n`
    s += '/ImLogo Do\n'
    s += 'Q\n'
  }

  // título à direita
  const titulo = 'ORDEM DE SERVICO'
  s += '0.06 0.09 0.16 rg\n'
  s += 'BT /F2 17 Tf 1 0 0 1 360 800 Tm (' + esc(titulo) + ') Tj ET\n'
  s += 'BT /F2 11 Tf 1 0 0 1 360 783 Tm (' + esc(clean(order.code || 'OS')) + ') Tj ET\n'

  // empresa
  s += 'BT /F2 9 Tf 1 0 0 1 205 815 Tm (RPA AUTO PECAS) Tj ET\n'
  s += 'BT /F1 8 Tf 1 0 0 1 205 803 Tm (R. Dinieper 159 - Vila Ipojuca - Lapa) Tj ET\n'
  s += 'BT /F1 8 Tf 1 0 0 1 205 792 Tm (Sao Paulo - SP  -  CNPJ 00.496.593/0001-29) Tj ET\n'

  // linha
  s += '0.85 0.88 0.92 RG 0.8 w\n'
  s += '36 752 m 559 752 l S\n'

  // dados do cliente / OS
  let y = 733
  const nomeCliente = clean(customer?.name || order.client_name || 'Cliente')
  const fone = clean(customer?.phone || '')
  const dataAbertura = new Date(order.created || Date.now()).toLocaleDateString('pt-BR')
  const dataEntrega = order.promised_delivery_date
    ? new Date(order.promised_delivery_date).toLocaleDateString('pt-BR')
    : ''

  const linha = (rotulo: string, valor: string) => {
    s += 'BT /F2 9 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc(rotulo) + ') Tj ET\n'
    s += 'BT /F1 9 Tf 1 0 0 1 110 ' + y + ' Tm (' + esc(valor) + ') Tj ET\n'
    y -= 14
  }

  linha('CLIENTE:', nomeCliente)
  if (fone) linha('TELEFONE:', fone)
  if (order.vehicle) linha('VEICULO:', clean(order.vehicle))
  linha('ABERTURA:', dataAbertura)
  if (dataEntrega) linha('PREVISAO:', dataEntrega)

  // nota / sem nota e pagamento
  const modoNota =
    order.invoice_mode === 'sem_nota' ? 'SEM NOTA' : order.invoice_mode === 'nota' ? 'COM NOTA' : ''
  if (modoNota) {
    s += 'BT /F2 9 Tf 1 0 0 1 300 ' + 733 + ' Tm (' + esc('DOCUMENTO:') + ') Tj ET\n'
    s += 'BT /F1 9 Tf 1 0 0 1 375 733 Tm (' + esc(modoNota) + ') Tj ET\n'
  }
  const rotuloPg: Record<string, string> = {
    pix: 'Pix',
    dinheiro: 'Dinheiro',
    debito: 'Cartao debito',
    credito: 'Cartao credito',
    credito_parcelado: 'Credito parcelado',
    boleto: 'Boleto',
    transferencia: 'Transferencia',
    outros: 'Outros',
  }
  if (order.payment_method) {
    let pg = rotuloPg[order.payment_method] || order.payment_method
    if (order.payment_method === 'credito_parcelado' && order.installments) {
      pg += ' ' + order.installments + 'x'
    }
    s += 'BT /F2 9 Tf 1 0 0 1 300 ' + 719 + ' Tm (' + esc('PAGAMENTO:') + ') Tj ET\n'
    s += 'BT /F1 9 Tf 1 0 0 1 375 719 Tm (' + esc(pg) + ') Tj ET\n'
  }

  y -= 10
  s += '0.85 0.88 0.92 RG 0.8 w\n'
  s += `36 ${y} m 559 ${y} l S\n`
  y -= 20

  // ------------------------------------------------------------
  // 1. PRODUTOS QUE VÃO SER SUBSTITUÍDOS
  // ------------------------------------------------------------
  const produtos = items.filter((it) => (it.item_type || 'produto') === 'produto')
  const servicos = items.filter((it) => it.item_type === 'servico')

  s += 'BT /F2 11 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc('PRODUTOS SUBSTITUIDOS') + ') Tj ET\n'
  y -= 16

  // cabeçalho da tabela
  s += 'BT /F2 8 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc('SKU') + ') Tj ET\n'
  s += 'BT /F2 8 Tf 1 0 0 1 90 ' + y + ' Tm (' + esc('DESCRICAO') + ') Tj ET\n'
  s += 'BT /F2 8 Tf 1 0 0 1 430 ' + y + ' Tm (' + esc('QTD') + ') Tj ET\n'
  s += 'BT /F2 8 Tf 1 0 0 1 480 ' + y + ' Tm (' + esc('VALOR') + ') Tj ET\n'
  y -= 4
  s += '0.85 0.88 0.92 RG 0.5 w\n'
  s += `36 ${y} m 559 ${y} l S\n`
  y -= 13

  if (produtos.length === 0) {
    s += 'BT /F1 9 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc('(nenhum produto)') + ') Tj ET\n'
    y -= 14
  }

  for (const p of produtos) {
    // o descritivo do produto substituído vem primeiro: é o que o mecânico lê
    const desc = clean(p.replaced_part || p.name || '')
    const linhasDesc = wrap(desc, 52)
    const primeira = linhasDesc[0] || ''
    const valorLinha = p.is_courtesy ? 'cortesia' : money(p.line_total)

    s += 'BT /F1 9 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc(clean(p.sku || '')) + ') Tj ET\n'
    s += 'BT /F1 9 Tf 1 0 0 1 90 ' + y + ' Tm (' + esc(primeira) + ') Tj ET\n'
    s +=
      'BT /F1 9 Tf 1 0 0 1 430 ' + y + ' Tm (' + esc(String(p.quantity_ordered || 1)) + ') Tj ET\n'
    s += 'BT /F1 9 Tf 1 0 0 1 480 ' + y + ' Tm (' + esc(valorLinha) + ') Tj ET\n'
    y -= 13
    for (let i = 1; i < linhasDesc.length; i++) {
      s += 'BT /F1 9 Tf 1 0 0 1 90 ' + y + ' Tm (' + esc(linhasDesc[i]) + ') Tj ET\n'
      y -= 13
    }
    // linha extra: nome do produto quando há descritivo diferente
    if (p.replaced_part && p.name) {
      s +=
        'BT /F1 8 Tf 0.35 0.38 0.45 rg 1 0 0 1 90 ' + y + ' Tm (' + esc(clean(p.name)) + ') Tj ET\n'
      s += '0 0 0 rg\n'
      y -= 12
    }
  }

  y -= 12
  s += '0.85 0.88 0.92 RG 0.8 w\n'
  s += `36 ${y} m 559 ${y} l S\n`
  y -= 20

  // ------------------------------------------------------------
  // 2. SERVIÇOS
  // ------------------------------------------------------------
  s += 'BT /F2 11 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc('SERVICOS') + ') Tj ET\n'
  y -= 16

  if (servicos.length === 0) {
    s += 'BT /F1 9 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc('(nenhum servico)') + ') Tj ET\n'
    y -= 14
  }
  for (const sv of servicos) {
    const nome = clean(sv.service_description || sv.name || 'Servico')
    const linhas = wrap(nome, 58)
    s += 'BT /F1 9 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc(linhas[0] || '') + ') Tj ET\n'
    s +=
      'BT /F1 1 9 Tf 1 0 0 1 430 ' +
      y +
      ' Tm (x' +
      esc(String(sv.quantity_ordered || 1)) +
      ') Tj ET\n'
    s +=
      'BT /F1 9 Tf 1 0 0 1 480 ' +
      y +
      ' Tm (' +
      esc(sv.is_courtesy ? 'cortesia' : money(sv.line_total)) +
      ') Tj ET\n'
    y -= 13
    for (let i = 1; i < linhas.length; i++) {
      s += 'BT /F1 9 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc(linhas[i]) + ') Tj ET\n'
      y -= 13
    }
  }

  y -= 12
  s += '0.85 0.88 0.92 RG 0.8 w\n'
  s += `36 ${y} m 559 ${y} l S\n`
  y -= 20

  // ------------------------------------------------------------
  // 3. OBSERVAÇÃO (escrita à mão)
  // ------------------------------------------------------------
  s += 'BT /F2 11 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc('OBSERVACAO') + ') Tj ET\n'
  y -= 14

  const obs = clean(order.notes || '')
  if (obs) {
    for (const l of wrap(obs, 92)) {
      s += 'BT /F1 9 Tf 1 0 0 1 36 ' + y + ' Tm (' + esc(l) + ') Tj ET\n'
      y -= 13
    }
  }

  // espaço em branco para ele escrever à mão (é o que ele faz)
  const fimObs = Math.max(y - 30, 200)
  for (let ly = y - 12; ly > fimObs; ly -= 19) {
    s += '0.8 0.83 0.88 RG 0.4 w\n'
    s += `36 ${ly} m 559 ${ly} l S\n`
  }

  // rodapé com a assinatura de quem executou
  s += '0.85 0.88 0.92 RG 0.8 w\n'
  s += '36 150 m 559 150 l S\n'
  s +=
    'BT /F1 9 Tf 1 0 0 1 36 128 Tm (' +
    esc('Executado por: ______________________________') +
    ') Tj ET\n'
  s += 'BT /F1 1 9 Tf 1 0 0 1 330 128 Tm (' + esc('Data: ____/____/______') + ') Tj ET\n'
  s +=
    'BT /F1 7 Tf 0.45 0.48 0.55 rg 1 0 0 1 36 60 Tm (' +
    esc('VIA PRODUCAO - ' + (order.code || 'OS') + ' - gerada pelo CRM') +
    ') Tj ET\n'
  s += '0 0 0 rg\n'

  // ------------------------------------------------------------
  // montagem do PDF
  // ------------------------------------------------------------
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

/** Abre a folha da OS para impressão (o navegador pede a confirmação de quem imprime) */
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

/** Baixa a folha da OS */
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
