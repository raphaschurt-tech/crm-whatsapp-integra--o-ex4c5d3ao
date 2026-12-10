// scripts/restaurar_dfe_adapter.mjs
// ---------------------------------------------------------------------------
// Restaura worker-dfe/dfeAdapter.js a partir do pacote public/worker-dfe.zip e
// reaplica as 3 correcoes do cStat 656. Nasceu em 10/12/2026 porque uma edicao
// manual deixou o arquivo truncado no projeto.
//
// IDEMPOTENTE: se o arquivo atual ja contem _ultNsuDoDocZip e tem tamanho
// compativel, nao faz nada.
// ---------------------------------------------------------------------------
import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import crypto from 'crypto'

const ADAPTER = path.resolve('worker-dfe/dfeAdapter.js')
const ZIP = path.resolve('public/worker-dfe.zip')

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest('hex')
}

/** Extrai uma entrada de um zip (deflate) sem dependencia externa. */
function extrairDoZip(buffer, nomeProcurado) {
  let pos = buffer.length - 22
  while (pos > 0 && buffer.readUInt32LE(pos) !== 0x06054b50) pos--
  if (pos <= 0) throw new Error('EOCD do zip nao encontrado')
  const total = buffer.readUInt16LE(pos + 10)
  let cdPos = buffer.readUInt32LE(pos + 16)
  for (let i = 0; i < total; i++) {
    const fnLen = buffer.readUInt16LE(cdPos + 28)
    const extraLen = buffer.readUInt16LE(cdPos + 30)
    const commentLen = buffer.readUInt16LE(cdPos + 32)
    const fn = buffer.toString('utf8', cdPos + 46, cdPos + 46 + fnLen)
    if (fn === nomeProcurado) {
      const localOffset = buffer.readUInt32LE(cdPos + 42)
      const compMethod = buffer.readUInt16LE(cdPos + 10)
      const compSize = buffer.readUInt32LE(cdPos + 20)
      const locFnLen = buffer.readUInt16LE(localOffset + 26)
      const locExtraLen = buffer.readUInt16LE(localOffset + 28)
      const inicio = localOffset + 30 + locFnLen + locExtraLen
      const dados = buffer.subarray(inicio, inicio + compSize)
      return compMethod === 8 ? zlib.inflateRawSync(dados) : Buffer.from(dados)
    }
    cdPos += 46 + fnLen + extraLen + commentLen
  }
  return null
}

const METODO = `  /**
   * Maior NSU presente nos blocos <docZip ... NSU="000000000123456"> do
   * retorno da SEFAZ (NT 2014.002).
   *
   * POR QUE EXISTE (10/12/2026): no cStat 656 o numero que destrava o
   * ponteiro NAO vem numa tag <ultNSU> legivel - vem como ATRIBUTO de cada
   * docZip do bloco extra. Foi por isso que o [DFE-656-ADOTA-NSU] de 09/12
   * nunca teve de onde ler. Somente leitura: nao altera fluxo nem ponteiro.
   */
  _ultNsuDoDocZip(xml) {
    try {
      const texto = String(xml || '')
      if (!texto) return ''
      const limpo = texto.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      const re = /NSU\\s*=\\s*["'](\\d{1,15})["']/gi
      let maior = ''
      let maiorNum = -1
      let m = re.exec(limpo)
      while (m) {
        const n = parseInt(m[1], 10)
        if (!isNaN(n) && n > maiorNum) {
          maiorNum = n
          maior = m[1]
        }
        m = re.exec(limpo)
      }
      return maior
    } catch (_) {
      return ''
    }
  }

`

const ANCORA_METODO =
  '  /** Extrai uma tag do bloco de retorno da SEFAZ (evita pegar tag do pedido). */'
const ANCORA_ACHOU =
  '            const achouSefaz = Boolean(nsuSefaz) && String(nsuSefaz) !== String(formattedNsu)'
const ANCORA_DIAG = `                '[DFE-656-XML] XML da rejeicao sem ultNSU legivel (biblioteca pode ter descartado). Enviado: ' +
                  formattedNsu,
              )
            }`

const SEGUNDA_FONTE =
  `            // 2a FONTE (10/12): o 656 costuma trazer o numero como ATRIBUTO
            // do docZip, nao como tag <ultNSU>. Se a tag nao veio, le daqui.
            if (!nsuSefaz) {
              try {
                const doZip = this._ultNsuDoDocZip(this._xmlSefaz)
                if (doZip) {
                  nsuSefaz = doZip
                  console.log(
                    '[DFE-656-DOCZIP] ultNSU lido do bloco extra (atributo NSU): ' + doZip,
                  )
                }
              } catch (_) {}
            }

` + ANCORA_ACHOU

const DIAG = `                '[DFE-656-XML] XML da rejeicao sem ultNSU legivel (biblioteca pode ter descartado). Enviado: ' +
                  formattedNsu,
              )

              // DIAGNOSTICO 10/12: guarda o corpo CRU em arquivo para descobrir
              // onde o numero esta. Leitura pura, nao altera ponteiro nem fluxo.
              // Arquivo: <pasta do worker>\\diag-656-<timestamp>.xml
              try {
                const fsDiag = require('fs')
                const pathDiag = require('path')
                const corpoCru = String(this._xmlSefaz || '')
                let detalhe = ''
                try {
                  detalhe =
                    String((callErr && callErr.message) || '') +
                    ' | hasResponse=' +
                    Boolean(callErr && callErr.response) +
                    ' | responseData=' +
                    (callErr && callErr.response && callErr.response.data
                      ? String(callErr.response.data).slice(0, 60000)
                      : '(vazio)')
                } catch (_) {}
                const destino = pathDiag.join(__dirname, 'diag-656-' + Date.now() + '.xml')
                fsDiag.writeFileSync(
                  destino,
                  '<!-- corpo capturado pelo interceptor (tamanho ' +
                    corpoCru.length +
                    ') -->\\n' +
                    corpoCru +
                    '\\n\\n<!-- detalhe do erro da lib -->\\n' +
                    detalhe,
                  'utf8',
                )
                console.log('[DFE-656-DIAG] corpo cru gravado em ' + destino)
              } catch (diagErr) {
                console.warn('[DFE-656-DIAG-ERR] ' + String(diagErr))
              }
            }`

function aplicar(base) {
  for (const [nome, ancora] of [
    ['metodo', ANCORA_METODO],
    ['achouSefaz', ANCORA_ACHOU],
    ['diag', ANCORA_DIAG],
  ]) {
    const n = base.split(ancora).length - 1
    if (n !== 1) throw new Error(`ancora "${nome}" aparece ${n} vez(es) - esperado 1`)
  }
  let out = base.replace(ANCORA_METODO, METODO + ANCORA_METODO)
  out = out.replace(ANCORA_ACHOU, SEGUNDA_FONTE)
  out = out.replace(ANCORA_DIAG, DIAG)
  return out
}

function main() {
  const atual = fs.existsSync(ADAPTER) ? fs.readFileSync(ADAPTER, 'utf8') : ''
  const jaCorrigido = atual.includes('_ultNsuDoDocZip') && atual.length > 60000
  if (jaCorrigido) {
    console.log(
      '[RESTAURA-DFE] dfeAdapter.js ja esta completo e corrigido (' +
        atual.length +
        ' bytes, md5 ' +
        md5(Buffer.from(atual)) +
        '). Nada a fazer.',
    )
    return
  }

  if (!fs.existsSync(ZIP)) throw new Error('public/worker-dfe.zip nao existe')
  const original = extrairDoZip(fs.readFileSync(ZIP), 'dfeAdapter.js')
  if (!original) throw new Error('dfeAdapter.js nao esta dentro de public/worker-dfe.zip')

  let base = original.toString('utf8')
  console.log(
    '[RESTAURA-DFE] original extraido do zip: ' + base.length + ' bytes, md5 ' + md5(original),
  )

  if (!base.includes('_ultNsuDoDocZip')) {
    base = aplicar(base)
    console.log('[RESTAURA-DFE] 3 correcoes do 656 aplicadas.')
  } else {
    console.log('[RESTAURA-DFE] o original do zip ja vinha corrigido; reaproveitado.')
  }

  fs.writeFileSync(ADAPTER, base, 'utf8')
  console.log(
    '[RESTAURA-DFE] gravado worker-dfe/dfeAdapter.js: ' +
      base.length +
      ' bytes, md5 ' +
      md5(Buffer.from(base)),
  )
}

main()
