import { useEffect, useMemo, useState } from 'react'
import {
  FolderOpen,
  Printer,
  Download,
  RefreshCw,
  AlertCircle,
  CalendarDays,
  FileText,
} from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { toast } from '@/hooks/use-toast'

// RH → Documentos da contabilidade
//
// PEDIDO (30/11): "quando a contabilidade enviar os recibos de adiantamento e
// pagamento e décimo terceiro etc, no e-mail já lançar e imprimir, pode ficar no
// RH"
//
// SOBRE "IMPRIMIR AUTOMÁTICO": um site não manda para a impressora sem alguém
// confirmar — o navegador bloqueia de propósito. Aqui o PDF abre e você confirma.

interface Doc {
  id: string
  title: string
  kind: string
  competencia: string
  employee_names: string
  sender_email: string
  sender_name: string
  subject: string
  email_date: string
  status: string
  files: string[]
  /** JSON com os nomes ORIGINAIS dos anexos ("Recibo de Férias Flavio.pdf"). */
  file_names?: string
  notes?: string
  created: string
}

const TIPOS: Record<string, string> = {
  adiantamento: 'Adiantamento',
  pagamento: 'Pagamento',
  decimo_terceiro: '13º salário',
  ferias: 'Férias',
  encargos: 'Encargos',
  guia: 'Guia / imposto',
  folha: 'Folha',
  outro: 'Outro',
}

const CORES: Record<string, string> = {
  adiantamento: 'bg-blue-50 text-blue-800 border-blue-200',
  pagamento: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  decimo_terceiro: 'bg-purple-50 text-purple-800 border-purple-200',
  ferias: 'bg-amber-50 text-amber-800 border-amber-200',
  encargos: 'bg-rose-50 text-rose-800 border-rose-200',
  guia: 'bg-slate-100 text-slate-700 border-slate-300',
  folha: 'bg-teal-50 text-teal-800 border-teal-200',
  outro: 'bg-slate-100 text-slate-600 border-slate-300',
}

// Endereço PÚBLICO, não o interno: `pb.baseUrl` aponta para o host de dentro da
// infraestrutura, que o navegador dele não alcança (corrigido 01/12).
function urlDoArquivo(doc: Doc, arquivo: string) {
  return `${window.location.origin}/api/files/rh_documentos/${doc.id}/${arquivo}`
}

// ⚠️ CORRIGIDO 15/12 — o nome do arquivo salvo é a URL do S3
// ("6_x_amz_content_sha256_unsigned_payload_..._itl7k8i5mm.pdf"). O Rafael abriu
// a tela e disse "não tem recibo de férias": os recibos ESTAVAM lá, com esse
// nome ilegível. O `file_names` guarda o nome original de cada anexo, na mesma
// ordem — aqui ele volta a aparecer.
function nomesOriginais(doc: Doc): string[] {
  if (!doc.file_names) return []
  try {
    const arr = JSON.parse(doc.file_names)
    return Array.isArray(arr) ? arr.map((x: any) => String(x || '')) : []
  } catch {
    return []
  }
}

function nomeDoArquivo(doc: Doc, arquivo: string, idx: number): string {
  const nomes = nomesOriginais(doc)
  const doIndice = String(nomes[idx] || '').trim()
  if (doIndice) return doIndice
  // sem a lista: tenta achar pelo começo do nome guardado
  const achado = nomes.find((n) => arquivo.indexOf(n.replace(/\s+/g, '_')) >= 0)
  if (achado) return achado
  if (arquivo.indexOf('x_amz_content') >= 0) return 'documento.pdf'
  return arquivo
}

// Nome feio que nunca deve aparecer na tela do usuário.
function ehNomeIlegivel(arquivo: string): boolean {
  return arquivo.indexOf('x_amz_content') >= 0 || arquivo.length > 45
}

export default function RHDocumentosPage() {
  const [docs, setDocs] = useState<Doc[]>([])
  const [loading, setLoading] = useState(true)
  const [busca, setBusca] = useState('')
  const [filtroTipo, setFiltroTipo] = useState('')
  const [filtroMes, setFiltroMes] = useState('')

  const carregar = async () => {
    setLoading(true)
    try {
      const lista = await pb.collection<Doc>('rh_documentos').getFullList({
        sort: '-created',
      })
      setDocs(lista)
    } catch (err: any) {
      toast({
        title: 'Erro ao carregar',
        description: err?.message || 'Falha ao buscar os documentos.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregar()
  }, [])

  // A busca precisa alcançar o NOME DO ANEXO também: é por "recibo de férias"
  // que ele procura.
  const filtrados = useMemo(() => {
    return docs.filter((d) => {
      if (filtroTipo && d.kind !== filtroTipo) return false
      if (filtroMes && (d.competencia || '') !== filtroMes) return false
      const q = busca.trim().toLowerCase()
      if (!q) return true
      const nomes = nomesOriginais(d).join(' ').toLowerCase()
      return (
        (d.title || '').toLowerCase().includes(q) ||
        (d.subject || '').toLowerCase().includes(q) ||
        (d.employee_names || '').toLowerCase().includes(q) ||
        (d.competencia || '').includes(q) ||
        nomes.includes(q)
      )
    })
  }, [docs, busca, filtroTipo, filtroMes])

  const competencias = useMemo(() => {
    const s = new Set<string>()
    docs.forEach((d) => {
      if (d.competencia) s.add(d.competencia)
    })
    return Array.from(s).sort().reverse()
  }, [docs])

  const semAnexo = useMemo(() => docs.filter((d) => (d.files || []).length === 0).length, [docs])

  const abrirImpressao = (doc: Doc, arquivo: string) => {
    const url = urlDoArquivo(doc, arquivo)
    const janela = window.open(url, '_blank')
    if (!janela) {
      toast({
        title: 'Bloqueador de janela',
        description: 'Permita pop-ups para este site para abrir o PDF.',
        variant: 'destructive',
      })
    }
  }

  const imprimirTodos = (doc: Doc) => {
    const arquivos = doc.files || []
    arquivos.forEach((a, i) => {
      setTimeout(() => abrirImpressao(doc, a), i * 600)
    })
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <FolderOpen className="w-5 h-5 text-emerald-600" />
            RH — Documentos da Contabilidade
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Folha, adiantamento, pagamento, 13º, férias e guias que chegam por e-mail. O PDF fica
            guardado aqui.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={loading}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-start gap-2">
        <AlertCircle className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <div className="text-[11px] text-slate-700 leading-relaxed">
          <strong>Como funciona:</strong> a cada 10 minutos o CRM olha a caixa de e-mail da
          contabilidade e arquiva os PDFs sozinho. <strong>Para imprimir</strong>, clique em
          Imprimir: o PDF abre e você confirma na janela — um site não manda direto para a
          impressora, é proteção do navegador. Escolha a impressora comum, não a Argox.
        </div>
      </div>

      {semAnexo > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-[11px] text-amber-900">
            <strong>{semAnexo}</strong> e-mail(s) chegaram sem PDF anexado. Aparecem na lista para
            você saber que a contabilidade mandou, mas não há arquivo para imprimir.
          </p>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[180px]">
            <Input
              placeholder="Buscar por assunto, funcionário, anexo ou mês..."
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              className="h-8 text-sm"
            />
          </div>
          <select
            value={filtroTipo}
            onChange={(e) => setFiltroTipo(e.target.value)}
            className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700"
          >
            <option value="">Todos os tipos</option>
            {Object.keys(TIPOS).map((k) => (
              <option key={k} value={k}>
                {TIPOS[k]}
              </option>
            ))}
          </select>
          <select
            value={filtroMes}
            onChange={(e) => setFiltroMes(e.target.value)}
            className="h-8 rounded-md border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700"
          >
            <option value="">Todos os meses</option>
            {competencias.map((c) => {
              const [a, m] = c.split('-')
              return (
                <option key={c} value={c}>
                  {m}/{a}
                </option>
              )
            })}
          </select>
        </div>
        <p className="text-[10px] text-slate-500">
          {filtrados.length} de {docs.length} documento(s)
        </p>
      </div>

      {loading ? (
        <div className="p-10 text-center text-sm text-slate-500">Carregando...</div>
      ) : filtrados.length === 0 ? (
        <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl space-y-2">
          <FolderOpen className="w-9 h-9 mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">Nenhum documento ainda</p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            O CRM busca os e-mails da contabilidade a cada 10 minutos. Se você acabou de receber um
            e-mail, aguarde alguns minutos e clique em Atualizar.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {filtrados.map((d) => {
            const arquivos = d.files || []
            const [ano, mes] = (d.competencia || '').split('-')
            return (
              <div
                key={d.id}
                className="bg-white border border-slate-200 rounded-xl p-3.5 hover:border-slate-300"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Badge
                        variant="outline"
                        className={`text-[10px] px-1.5 py-0 ${CORES[d.kind] || CORES.outro}`}
                      >
                        {TIPOS[d.kind] || d.kind}
                      </Badge>
                      {d.competencia && (
                        <span className="text-[11px] font-semibold text-slate-700 flex items-center gap-1">
                          <CalendarDays className="w-3 h-3 text-slate-400" />
                          {mes}/{ano}
                        </span>
                      )}
                      {arquivos.length === 0 && (
                        <Badge
                          variant="outline"
                          className="text-[10px] px-1.5 py-0 bg-amber-50 text-amber-800 border-amber-300"
                        >
                          sem anexo
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm font-semibold text-slate-900 mt-1 break-words">
                      {d.title}
                    </p>
                    <p className="text-[10px] text-slate-500 mt-0.5">
                      {d.sender_name || d.sender_email} ·{' '}
                      {new Date(d.created).toLocaleDateString('pt-BR')}
                      {d.employee_names ? ` · ${d.employee_names}` : ''}
                    </p>
                  </div>

                  {arquivos.length > 0 && (
                    <div className="flex gap-1.5 shrink-0 flex-wrap">
                      {arquivos.length > 1 ? (
                        <Button
                          size="sm"
                          onClick={() => imprimirTodos(d)}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white h-8"
                        >
                          <Printer className="w-3.5 h-3.5 mr-1" />
                          Imprimir {arquivos.length}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => abrirImpressao(d, arquivos[0])}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white h-8"
                        >
                          <Printer className="w-3.5 h-3.5 mr-1" />
                          Imprimir
                        </Button>
                      )}
                      <a
                        href={urlDoArquivo(d, arquivos[0])}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center h-8 px-2.5 rounded-md border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Download className="w-3.5 h-3.5 mr-1" />
                        Baixar
                      </a>
                    </div>
                  )}
                </div>

                {arquivos.length > 1 && (
                  <div className="mt-2 pt-2 border-t border-slate-100 flex flex-wrap gap-1.5">
                    {arquivos.map((a, i) => {
                      const nome = nomeDoArquivo(d, a, i)
                      return (
                        <button
                          key={a}
                          onClick={() => abrirImpressao(d, a)}
                          title={nome}
                          className="text-[10px] bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 hover:border-emerald-300 hover:bg-emerald-50 flex items-center gap-1"
                        >
                          <FileText className="w-3 h-3 text-slate-400" />
                          {nome.length > 34 ? nome.slice(0, 32) + '…' : nome}
                        </button>
                      )
                    })}
                  </div>
                )}
                {arquivos.length === 1 && ehNomeIlegivel(arquivos[0]) && (
                  <p className="mt-1 text-[10px] text-slate-500">
                    Arquivo: {nomeDoArquivo(d, arquivos[0], 0)}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
