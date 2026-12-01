import { useEffect, useMemo, useState } from 'react'
import {
  FileCheck2,
  Printer,
  Send,
  RefreshCw,
  AlertCircle,
  Bus,
  FolderOpen,
  CheckCircle2,
  X,
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { toast } from '@/hooks/use-toast'

// RH → Recibos (central de impressão e envio)
//
// PEDIDO (01/12): "se não consegui imprimir diretamente pode criar um menu dentro
// do RH de recibos e lá consigo imprimir e também enviar arquivo em PDF no meu
// número ...8805"
//
// O QUE ELE RESOLVE: o navegador não manda para a impressora sozinho, então ele
// quer UM lugar onde os recibos estejam prontos para: (1) imprimir e (2) receber
// o PDF no WhatsApp dele, para abrir e imprimir de onde estiver.
//
// NÃO É UM RECIBO NOVO: é uma central que reúne dois tipos que já existem —
// o recibo de vale transporte (gerado pelo CRM) e os recibos da contabilidade
// (folha, adiantamento, 13º, férias, guias) que chegam por e-mail.

interface Funcionario {
  id: string
  name: string
  contact_name?: string
  cpf?: string
  internal_role?: string
  vale_active?: boolean
  vale_daily_rate?: number
  vale_fixed_amount?: number
  vale_exception_months?: string
}

interface Feriado {
  id: string
  date: string
  scope?: string
  state?: string
  city?: string
  is_working_day?: boolean
}

interface DocContab {
  id: string
  title: string
  kind: string
  competencia: string
  files: string[]
  file_names?: string
  created: string
  document_role?: string
}

const MESES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
]

// O número do dono, como ele mesmo pediu: termina em 8805.
const MEU_NUMERO = '5511947518805'

const TIPOS: Record<string, string> = {
  adiantamento: 'Adiantamento',
  pagamento: 'Pagamento',
  decimo_terceiro: '13º',
  ferias: 'Férias',
  encargos: 'Encargos',
  guia: 'Guia',
  folha: 'Folha',
  outro: 'Outro',
}

function moeda(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function formataCpf(cpf?: string) {
  const d = (cpf || '').replace(/\D/g, '')
  if (d.length !== 11) return cpf || ''
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`
}

// tira a marca de controle que ficou no nome ("Kennedy Rpa")
// Nome do arquivo para MOSTRAR e para ENVIAR.
//
// O arquivo no storage carrega a URL como nome
// ("6_x_amz_content_sha256_..._2_f2026120_7n3ww5i3k2.pdf"), porque o download
// nativo não preserva o nome do anexo. O nome de verdade ("Guia FGTS 08.2026.pdf",
// "Recibos de Pagamento 08.2026.pdf") vem em `file_names`, gravado pelo hook.
// Sem isso ele recebia dois PDFs chamados "documento 1" e "documento 2" e não
// sabia qual era o descritivo e qual era a guia (relato de 01/12).
function nomeLegivel(arquivo: string, ordem: number, nomesOriginais?: string): string {
  const feio = arquivo.indexOf('amz_content') !== -1 || arquivo.indexOf('x_amz') !== -1
  const originais = listaNomes(nomesOriginais)
  if (originais[ordem]) return originais[ordem]
  if (!feio) return arquivo
  return `documento ${ordem + 1}`
}

function listaNomes(json?: string): string[] {
  if (!json) return []
  try {
    const v = JSON.parse(json)
    return Array.isArray(v) ? v.map((x) => String(x)) : []
  } catch (_) {
    return []
  }
}

// nome que o WHATSAPP vai mostrar: o original, com a competência na frente
// quando fizer sentido. Tem de terminar em .pdf senão a Z-API recusa o doc.
function nomeParaEnvio(arquivo: string, ordem: number, nomesOriginais?: string): string {
  // "/" no nome ("Setembro/2026") vira "-": barra é separador de caminho e a
  // Z-API recusa o documento com nome inválido. Sem isso, justamente os nomes
  // consertados travariam o envio.
  const base = nomeLegivel(arquivo, ordem, nomesOriginais).replace(/[/\\:*?"<>|]/g, '-')
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`
}

function nomeLimpo(nome: string) {
  let n = String(nome || '').trim()
  n = n.replace(/\s*[-–—]\s*rpa\s*$/i, '')
  n = n.replace(/\s+rpa\s*$/i, '')
  n = n.replace(/\s+/g, ' ').trim()
  return n
}

function contarUteis(
  ano: number,
  mes: number,
  ini: number,
  fim: number,
  feriados: Feriado[],
  extras: string[],
) {
  const total = new Date(ano, mes, 0).getDate()
  const ult = fim > 0 ? Math.min(fim, total) : total
  const cal: string[] = []
  feriados.forEach((f) => {
    if (f.is_working_day) return
    const esc = f.scope || 'nacional'
    const cid = (f.city || '').toLowerCase()
    const uf = (f.state || '').toLowerCase()
    if (
      esc === 'nacional' ||
      (esc === 'municipal' &&
        (cid.indexOf('são paulo') !== -1 || cid.indexOf('sao paulo') !== -1)) ||
      (esc === 'estadual' && uf === 'sp')
    ) {
      if (f.date) cal.push(f.date)
    }
  })
  let n = 0
  for (let d = Math.max(1, ini); d <= ult; d++) {
    const dt = new Date(ano, mes - 1, d)
    if (dt.getDay() === 0 || dt.getDay() === 6) continue
    const iso = `${ano}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    if (cal.indexOf(iso) !== -1) continue
    if (extras.indexOf(iso) !== -1) continue
    n++
  }
  return n
}

function limitesMes(f: Funcionario, ano: number, mes: number) {
  let ini = 1
  let fim = 0
  const bruto = f.vale_exception_months || ''
  if (bruto) {
    const chave = `${ano}-${String(mes).padStart(2, '0')}`
    bruto.split(';').forEach((b) => {
      const p = b.trim()
      if (!p) return
      const par = p.split(':')
      if (par.length !== 2 || par[0].trim() !== chave) return
      const l = par[1].split(',')
      const a = parseInt(l[0], 10)
      const z = parseInt(l[1], 10)
      if (!isNaN(a) && a > 0) ini = a
      if (!isNaN(z) && z > 0) fim = z
    })
  }
  return { ini, fim }
}

function valorPorExtenso(v: number): string {
  const u = [
    '',
    'um',
    'dois',
    'três',
    'quatro',
    'cinco',
    'seis',
    'sete',
    'oito',
    'nove',
    'dez',
    'onze',
    'doze',
    'treze',
    'quatorze',
    'quinze',
    'dezesseis',
    'dezessete',
    'dezoito',
    'dezenove',
  ]
  const dz = [
    '',
    '',
    'vinte',
    'trinta',
    'quarenta',
    'cinquenta',
    'sessenta',
    'setenta',
    'oitenta',
    'noventa',
  ]
  const ct = [
    '',
    'cento',
    'duzentos',
    'trezentos',
    'quatrocentos',
    'quinhentos',
    'seiscentos',
    'setecentos',
    'oitocentos',
    'novecentos',
  ]
  function cen(n: number): string {
    if (n === 0) return ''
    if (n === 100) return 'cem'
    const c = Math.floor(n / 100)
    const r = n % 100
    let s = ct[c]
    if (r > 0) {
      if (r < 20) s += ' e ' + u[r]
      else {
        const d = Math.floor(r / 10)
        const x = r % 10
        const parte = dz[d] + (x > 0 ? ' e ' + u[x] : '')
        s = s ? s + ' e ' + parte : parte
      }
    }
    return s
  }
  function esc(n: number): string {
    if (n === 0) return 'zero'
    if (n < 100) return cen(n)
    if (n < 1000) {
      const c = Math.floor(n / 100)
      const r = n % 100
      return r === 0 ? cen(n) : cen(c * 100) + ' e ' + cen(r)
    }
    const mil = Math.floor(n / 1000)
    const r = n % 1000
    let s = mil === 1 ? 'mil' : esc(mil) + ' mil'
    if (r > 0) s += (r < 100 ? ' e ' : ' ') + esc(r)
    return s
  }
  const cv = Math.round((v % 1) * 100)
  const it = Math.floor(v)
  let t = esc(it) + (it === 1 ? ' real' : ' reais')
  if (cv > 0) t += ' e ' + esc(cv) + (cv === 1 ? ' centavo' : ' centavos')
  return t
}

export default function RHRecibosPage() {
  const navigate = useNavigate()
  const [aba, setAba] = useState<'vale' | 'contabilidade'>('vale')
  const [funcionarios, setFuncionarios] = useState<Funcionario[]>([])
  const [feriados, setFeriados] = useState<Feriado[]>([])
  const [docs, setDocs] = useState<DocContab[]>([])
  const [loading, setLoading] = useState(true)
  const [competencia, setCompetencia] = useState('')
  const [enviando, setEnviando] = useState('')
  const [numero, setNumero] = useState(MEU_NUMERO)
  const [statusEnvio, setStatusEnvio] = useState<Record<string, string>>({})

  // Filtros da aba de contabilidade (pedido dele, 01/12): um filtro só, por tipo
  // e por mês referente, em vez de duas abas e vários recibos iguais.
  const [filtroTipo, setFiltroTipo] = useState('todos')
  const [filtroMes, setFiltroMes] = useState('todos')
  const [filtroTexto, setFiltroTexto] = useState('')

  // ---------- lista POR ARQUIVO, com o recibo identificado ----------
  // O recibo é o documento que o funcionário assina. Ele NUNCA é o primeiro
  // arquivo do e-mail: vem depois da folha (o descritivo). Era por isso que o
  // botão único mandava sempre a folha.
  const ehReciboNome = (nome: string) => /recibo/i.test(nome)

  const tipoDoArquivo = (d: DocContab, nome: string) => {
    const n = nome.toLowerCase()
    if (ehReciboNome(nome)) return { ehRecibo: true, rotulo: 'Recibo' }
    if (n.indexOf('aviso de ferias') !== -1 || n.indexOf('aviso de férias') !== -1)
      return { ehRecibo: false, rotulo: 'Aviso de férias' }
    if (n.indexOf('guia') !== -1) return { ehRecibo: false, rotulo: 'Guia' }
    if (n.indexOf('relatorio') !== -1 || n.indexOf('relatório') !== -1)
      return { ehRecibo: false, rotulo: 'Relatório' }
    if (n.indexOf('folha') !== -1) return { ehRecibo: false, rotulo: 'Folha (descritivo)' }
    if (n.indexOf('termo') !== -1) return { ehRecibo: false, rotulo: 'Termo' }
    return { ehRecibo: false, rotulo: TIPOS[d.kind] || 'Documento' }
  }

  const casaTipo = (d: DocContab, nome: string) => {
    if (filtroTipo === 'todos') return true
    const n = nome.toLowerCase()
    if (filtroTipo === 'recibo') return ehReciboNome(nome)
    if (filtroTipo === 'guia') return n.indexOf('guia') !== -1
    if (filtroTipo === 'prolabore') return n.indexOf('labore') !== -1
    if (filtroTipo === 'adiantamento') return n.indexOf('adiantamento') !== -1
    if (filtroTipo === 'pagamento') return n.indexOf('pagamento') !== -1
    if (filtroTipo === 'ferias') return n.indexOf('férias') !== -1 || n.indexOf('ferias') !== -1
    if (filtroTipo === 'decimo_terceiro') return n.indexOf('13') !== -1
    if (filtroTipo === 'encargos') return d.kind === 'encargos'
    if (filtroTipo === 'outro')
      return !ehReciboNome(nome) && n.indexOf('folha') === -1 && n.indexOf('guia') === -1
    return true
  }

  const competenciaDoArquivo = (d: DocContab, nome: string) => {
    const mm = nome.match(/(\d{2})\.(\d{4})/)
    if (mm) return `${mm[1]}/${mm[2]}`
    const mm2 = nome.match(/(\d{2})\/(\d{4})/)
    if (mm2) return `${mm2[1]}/${mm2[2]}`
    const [a, m] = (d.competencia || '').split('-')
    return a && m ? `${m}/${a}` : ''
  }

  const arquivosTodos = useMemo(() => {
    const lista: {
      chave: string
      doc: DocContab
      arquivo: string
      idx: number
      nome: string
      rotuloTipo: string
      ehRecibo: boolean
      competencia: string
      mesValor: string
    }[] = []
    docs.forEach((d) => {
      const arqs = d.files || []
      arqs.forEach((arquivo, idx) => {
        const nome = nomeLegivel(arquivo, idx, d.file_names)
        const t = tipoDoArquivo(d, nome)
        const comp = competenciaDoArquivo(d, nome)
        const partes = comp.split('/')
        lista.push({
          chave: `arq-${d.id}-${idx}`,
          doc: d,
          arquivo,
          idx,
          nome,
          rotuloTipo: t.rotulo,
          ehRecibo: t.ehRecibo,
          competencia: comp,
          mesValor:
            partes.length === 2 ? partes[1] + '-' + partes[0] : (d.competencia || '').slice(0, 7),
        })
      })
    })
    // recibo primeiro, depois o mais recente
    return lista.sort((x, y) => {
      if (x.ehRecibo !== y.ehRecibo) return x.ehRecibo ? -1 : 1
      if (x.mesValor !== y.mesValor) return x.mesValor < y.mesValor ? 1 : -1
      return x.nome.localeCompare(y.nome)
    })
  }, [docs])

  const mesesDisponiveis = useMemo(() => {
    const set = new Set<string>()
    arquivosTodos.forEach((a) => {
      if (a.mesValor) set.add(a.mesValor)
    })
    return Array.from(set)
      .sort()
      .reverse()
      .map((v) => {
        const partes = v.split('-')
        return { valor: v, rotulo: `${partes[1]}/${partes[0]}` }
      })
  }, [arquivosTodos])

  const arquivosFiltrados = useMemo(() => {
    const busca = filtroTexto.trim().toLowerCase()
    return arquivosTodos.filter((a) => {
      if (!casaTipo(a.doc, a.nome)) return false
      if (filtroMes !== 'todos' && a.mesValor !== filtroMes) return false
      if (busca) {
        const alvo = (a.nome + ' ' + a.doc.title + ' ' + (a.doc.employee_names || '')).toLowerCase()
        if (alvo.indexOf(busca) === -1) return false
      }
      return true
    })
  }, [arquivosTodos, filtroTipo, filtroMes, filtroTexto])

  const carregar = async () => {
    setLoading(true)
    try {
      const [pessoas, fer, documentos] = await Promise.all([
        pb.collection<Funcionario>('customers').getFullList({
          filter: 'roles ~ "funcionario" || is_internal = true',
          sort: 'name',
        }),
        pb
          .collection<Feriado>('holidays')
          .getFullList({ sort: 'date' })
          .catch(() => []),
        pb
          .collection<DocContab>('rh_documentos')
          .getFullList({ sort: '-created' })
          .catch(() => []),
      ])
      setFuncionarios(pessoas.filter((p) => p.vale_active))
      setFeriados(fer as Feriado[])
      // SÓ RECIBO (pedido 01/12): guia de pagamento vai para Contas a Pagar e
      // relatório de conferência não é recibo. Aqui fica o que o funcionário
      // assina — é o que ele faz: clica, imprime e pede a assinatura.
      setDocs((documentos as DocContab[]).filter((d) => d.document_role === 'recibo'))
    } catch (err: any) {
      toast({
        title: 'Erro ao carregar',
        description: err?.message || 'Falha ao buscar os recibos.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregar()
  }, [])

  const opcoes = useMemo(() => {
    const l: { chave: string; rotulo: string }[] = []
    const hoje = new Date()
    let ano = hoje.getFullYear()
    let mes = hoje.getMonth() + 1
    for (let i = 0; i < 24; i++) {
      l.push({
        chave: `${ano}-${String(mes).padStart(2, '0')}`,
        rotulo: `${MESES[mes - 1]}/${ano}`,
      })
      mes++
      if (mes > 12) {
        mes = 1
        ano++
      }
    }
    return l
  }, [])

  useEffect(() => {
    if (!competencia && opcoes.length > 1) setCompetencia(opcoes[1].chave)
  }, [opcoes, competencia])

  const linhaVale = useMemo(() => {
    if (!competencia) return []
    const [a, m] = competencia.split('-').map(Number)
    return funcionarios.map((f) => {
      const lim = limitesMes(f, a, m)
      const extras: string[] = []
      const fixo = f.vale_fixed_amount || 0
      let dias = 0
      let valor = 0
      if (fixo > 0) {
        valor = fixo
      } else {
        dias = contarUteis(a, m, lim.ini, lim.fim, feriados, extras)
        valor = dias * (f.vale_daily_rate || 0)
      }
      return { f, nome: nomeLimpo(f.name), dias, valor, ano: a, mes: m }
    })
  }, [funcionarios, feriados, competencia])

  // ---------- envio do PDF para o WhatsApp do dono ----------
  const enviarWhatsapp = async (
    chave: string,
    arquivoUrl: string,
    nomeArquivo: string,
    legenda: string,
  ) => {
    setEnviando(chave)
    setStatusEnvio((s) => ({ ...s, [chave]: 'enviando' }))
    try {
      // O arquivo vem como base64 do próprio CRM: um LINK interno não serve para
      // o servidor buscar depois, e o link público devolve 404 (medido 01/12).
      console.log('[RH-ENVIO] baixando', nomeArquivo)
      const bin = await fetch(arquivoUrl, {
        headers: { Authorization: pb.authStore.token },
      })
      if (!bin.ok) throw new Error(`Arquivo não abriu (HTTP ${bin.status})`)
      const blob = await bin.blob()
      if (blob.size < 1000) throw new Error('Arquivo vazio')
      const base64 = await new Promise<string>((resolve, reject) => {
        const leitor = new FileReader()
        leitor.onload = () => resolve(String(leitor.result || ''))
        leitor.onerror = () => reject(new Error('Falha ao ler o arquivo'))
        leitor.readAsDataURL(blob)
      })

      const resp = await fetch(`${apiBase}/backend/v1/whatsapp/send-message`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: pb.authStore.token,
        },
        body: JSON.stringify({
          phone: numero.replace(/\D/g, ''),
          message: legenda,
          document: base64,
          fileName: nomeArquivo,
        }),
      })
      const json = await resp.json().catch(() => ({}))
      if (resp.ok && (json.ok || json.success || json.zapiSuccess)) {
        setStatusEnvio((s) => ({ ...s, [chave]: 'enviado' }))
        toast({ title: 'Enviado', description: `${nomeArquivo} foi para o seu WhatsApp.` })
      } else {
        const msg = json.error || json.message || `HTTP ${resp.status}`
        setStatusEnvio((s) => ({ ...s, [chave]: 'erro' }))
        toast({ title: 'Não enviou', description: msg, variant: 'destructive' })
      }
    } catch (err: any) {
      setStatusEnvio((s) => ({ ...s, [chave]: 'erro' }))
      toast({
        title: 'Não enviou',
        description: err?.message || 'Falha na chamada.',
        variant: 'destructive',
      })
    } finally {
      setEnviando('')
    }
  }

  // recibo de vale: gera o PDF no navegador e manda o texto com o link do cadastro
  const enviarVale = async (linha: (typeof linhaVale)[0]) => {
    const chave = `vale-${linha.f.id}`
    setEnviando(chave)
    // mensagem de aviso: o recibo é impresso pela tela; o PDF completo sai pelo
    // botão Imprimir -> "Salvar como PDF". Não invento arquivo que não existe.
    const texto =
      `*Recibo de vale transporte* — ${MESES[linha.mes - 1]}/${linha.ano}\n\n` +
      `Funcionário: ${linha.nome}\n` +
      `CPF: ${formataCpf(linha.f.cpf) || 'não informado'}\n` +
      (linha.dias > 0
        ? `${linha.dias} dias úteis × ${moeda(linha.f.vale_daily_rate || 0)} = *${moeda(linha.valor)}*`
        : `Valor fixo: *${moeda(linha.valor)}*`) +
      `\n\nPara o recibo assinado, abra RH → Recibo do Vale e clique em Imprimir.`
    try {
      const resp = await fetch(`${apiBase}/backend/v1/whatsapp/send-message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: pb.authStore.token },
        body: JSON.stringify({ phone: numero.replace(/\D/g, ''), message: texto }),
      })
      const json = await resp.json().catch(() => ({}))
      if (resp.ok && (json.ok || json.success || json.zapiSuccess)) {
        setStatusEnvio((s) => ({ ...s, [chave]: 'enviado' }))
        toast({ title: 'Enviado', description: `Resumo do vale de ${linha.nome} no seu WhatsApp.` })
      } else {
        throw new Error(json.error || json.message || `HTTP ${resp.status}`)
      }
    } catch (err: any) {
      setStatusEnvio((s) => ({ ...s, [chave]: 'erro' }))
      toast({ title: 'Não enviou', description: err?.message, variant: 'destructive' })
    } finally {
      setEnviando('')
    }
  }

  // ⚠️ ENDEREÇO DO ARQUIVO (medido 01/12, no navegador):
  // - `window.location.origin` (o domínio do app) devolve o HTML do frontend em
  //   qualquer rota /api — inclusive 404 no arquivo;
  // - o endereço que funciona é o mesmo que o app usa para os dados, que vem da
  //   variável `VITE_POCKETBASE_URL` (é a base do cliente PocketBase).
  // Então o arquivo é buscado POR ESSA BASE e aberto como blob no navegador,
  // com o token da sessão dele. Assim o link não depende de o arquivo ser
  // público.
  const apiBase = (import.meta.env.VITE_POCKETBASE_URL || '').replace(/\/$/, '')

  // ENDEREÇO do arquivo. Faltava esta função: os dois botões de WhatsApp a
  // chamavam e ela nunca foi definida, então o clique estourava
  // "urlArquivo is not defined" no console e NÃO fazia requisição nenhuma —
  // o servidor não registrava nem a tentativa (provado 01/12: clique sem
  // nenhuma linha de log). O build passava porque o Vite não confere tipos.
  const urlArquivo = (d: DocContab, a: string) =>
    `${apiBase}/api/files/rh_documentos/${d.id}/${encodeURIComponent(a)}`

  const abrirArquivo = async (d: DocContab, a: string) => {
    try {
      const resp = await fetch(`${apiBase}/api/files/rh_documentos/${d.id}/${a}`, {
        headers: { Authorization: pb.authStore.token },
      })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const blob = await resp.blob()
      const url = URL.createObjectURL(blob)
      window.open(url, '_blank')
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (err: any) {
      toast({
        title: 'Não abriu o arquivo',
        description: err?.message || 'Falha ao baixar o PDF.',
        variant: 'destructive',
      })
    }
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <FileCheck2 className="w-5 h-5 text-emerald-600" />
            RH — Recibos
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Tudo que precisa de assinatura ou comprovante, num lugar: imprimir ou mandar no
            WhatsApp.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center gap-2 flex-wrap">
        <Label className="text-xs font-semibold text-slate-700">Enviar para o número</Label>
        <Input
          value={numero}
          onChange={(e) => setNumero(e.target.value)}
          className="h-8 w-44 text-sm font-mono"
          placeholder="5511947518805"
        />
        <span className="text-[10px] text-slate-500">termina em 8805</span>
      </div>
      <div className="flex gap-1.5 bg-slate-100 p-1 rounded-lg w-fit">
        <button
          onClick={() => setAba('vale')}
          className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition ${
            aba === 'vale' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          <Bus className="w-3.5 h-3.5" />
          Vale transporte
        </button>
        <button
          onClick={() => setAba('contabilidade')}
          className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition ${
            aba === 'contabilidade' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          <FolderOpen className="w-3.5 h-3.5" />
          Recibos da contabilidade ({docs.length})
        </button>
      </div>
      {aba === 'vale' && (
        <>
          <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center gap-2 flex-wrap">
            <Label className="text-xs font-semibold text-slate-700">Competência</Label>
            <select
              value={competencia}
              onChange={(e) => setCompetencia(e.target.value)}
              className="h-8 rounded-md border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-800"
            >
              {opcoes.map((o) => (
                <option key={o.chave} value={o.chave}>
                  {o.rotulo}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-[11px] text-amber-900 leading-relaxed">
              O recibo para assinar sai pelo botão <strong>Imprimir</strong> — na janela do
              navegador escolha a impressora comum, não a Argox. Se quiser o PDF, escolha "Salvar
              como PDF" nessa mesma janela e depois use o WhatsApp normalmente.
            </p>
          </div>

          {loading ? (
            <div className="p-10 text-center text-sm text-slate-500">Carregando...</div>
          ) : linhaVale.length === 0 ? (
            <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl">
              <p className="text-sm font-semibold text-slate-600">
                Nenhum funcionário com vale ativo
              </p>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {linhaVale.map((l) => {
                const chave = `vale-${l.f.id}`
                const st = statusEnvio[chave]
                return (
                  <div
                    key={l.f.id}
                    className="p-3 flex items-center justify-between gap-3 flex-wrap"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-sm text-slate-900">{l.nome}</p>
                      <p className="text-[11px] text-slate-600">
                        {l.dias > 0
                          ? `${l.dias} dias úteis × ${moeda(l.f.vale_daily_rate || 0)}`
                          : 'valor fixo'}{' '}
                        = <strong>{moeda(l.valor)}</strong>
                        {l.f.cpf ? ` · CPF ${formataCpf(l.f.cpf)}` : ' · sem CPF'}
                      </p>
                    </div>
                    <div className="flex gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => navigate('/rh/recibo-vale')}
                        className="h-8"
                      >
                        <Printer className="w-3.5 h-3.5 mr-1" />
                        Imprimir
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => enviarVale(l)}
                        disabled={enviando === chave}
                        className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white"
                      >
                        {st === 'enviado' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                        ) : (
                          <Send className="w-3.5 h-3.5 mr-1" />
                        )}
                        {st === 'enviado' ? 'Enviado' : 'WhatsApp'}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
      {aba === 'contabilidade' && (
        <>
          {/* UM FILTRO, UMA LISTA (pedido 01/12, por voz).
              Antes a tela mostrava o REGISTRO do e-mail e o botão WhatsApp mandava
              sempre o arquivo [0] — que é a FOLHA, o descritivo. O recibo, que é o
              que o funcionário assina, ficava escondido no segundo/terceiro/quartO
              lugar. Ele recebeu três vezes a mesma folha e nenhum recibo.
              Agora a lista é POR ARQUIVO, o recibo vem marcado e em primeiro. */}
          <div className="bg-white border border-slate-200 rounded-xl p-3 grid gap-2 sm:grid-cols-3">
            <div>
              <label className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                Tipo
              </label>
              <select
                value={filtroTipo}
                onChange={(e) => setFiltroTipo(e.target.value)}
                className="mt-1 w-full h-9 rounded-md border border-slate-300 px-2 text-xs text-slate-800 bg-white"
              >
                <option value="todos">Todos os tipos</option>
                <option value="recibo">Só recibos (para assinar)</option>
                <option value="adiantamento">Adiantamento</option>
                <option value="pagamento">Pagamento</option>
                <option value="prolabore">Pró-labore</option>
                <option value="decimo_terceiro">13º salário</option>
                <option value="ferias">Férias</option>
                <option value="outro">Outros (folhas, termos)</option>
              </select>
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                Mês referente
              </label>
              <select
                value={filtroMes}
                onChange={(e) => setFiltroMes(e.target.value)}
                className="mt-1 w-full h-9 rounded-md border border-slate-300 px-2 text-xs text-slate-800 bg-white"
              >
                <option value="todos">Todos os meses</option>
                {mesesDisponiveis.map((mm) => (
                  <option key={mm.valor} value={mm.valor}>
                    {mm.rotulo}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                Buscar
              </label>
              <Input
                value={filtroTexto}
                onChange={(e) => setFiltroTexto(e.target.value)}
                placeholder="ex: Kennedy, FGTS, adiantamento"
                className="mt-1 h-9 text-xs"
              />
            </div>
          </div>

          <p className="text-[11px] text-slate-500">
            {arquivosFiltrados.length} arquivo(s) —{' '}
            {arquivosFiltrados.filter((x) => x.ehRecibo).length} recibo(s) para assinar
          </p>

          {arquivosFiltrados.length === 0 ? (
            <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl">
              <p className="text-sm font-semibold text-slate-600">Nenhum arquivo com esse filtro</p>
              <p className="text-xs text-slate-400 mt-1">
                Troque o tipo ou o mês referente para ver outros.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {arquivosFiltrados.map((item) => (
                <div
                  key={item.chave}
                  className={`rounded-xl p-3 border ${
                    item.ehRecibo
                      ? 'bg-emerald-50/60 border-emerald-300'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge
                          variant="outline"
                          className={`text-[10px] px-1.5 py-0 ${
                            item.ehRecibo
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-slate-100 text-slate-700 border-slate-300'
                          }`}
                        >
                          {item.rotuloTipo}
                        </Badge>
                        {item.ehRecibo && (
                          <span className="text-[10px] font-bold text-emerald-800">
                            ← este é o que o funcionário assina
                          </span>
                        )}
                        {item.competencia && (
                          <span className="text-[10px] font-semibold text-slate-600">
                            {item.competencia}
                          </span>
                        )}
                      </div>
                      <p className="text-sm font-semibold text-slate-900 mt-1 break-words">
                        {item.nome}
                      </p>
                    </div>
                    <div className="flex gap-1.5 shrink-0">
                      <button
                        onClick={() => abrirArquivo(item.doc, item.arquivo)}
                        className="inline-flex items-center h-8 px-2.5 rounded-md border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Printer className="w-3.5 h-3.5 mr-1" />
                        Abrir
                      </button>
                      <Button
                        size="sm"
                        onClick={() =>
                          enviarWhatsapp(
                            item.chave,
                            urlArquivo(item.doc, item.arquivo),
                            nomeParaEnvio(item.arquivo, item.idx, item.doc.file_names),
                            `${item.rotuloTipo} — ${item.nome.replace(/\.pdf$/i, '')}`,
                          )
                        }
                        disabled={enviando === item.chave}
                        className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white"
                      >
                        {statusEnvio[item.chave] === 'enviado' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                        ) : (
                          <Send className="w-3.5 h-3.5 mr-1" />
                        )}
                        {statusEnvio[item.chave] === 'enviado' ? 'Enviado' : 'WhatsApp'}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}{' '}
    </div>
  )
}
