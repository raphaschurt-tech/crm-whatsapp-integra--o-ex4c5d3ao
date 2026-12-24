import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, FileText, RefreshCw, Send, XCircle } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'

// ============================================================================
// Emissão de NF-e e NFS-e — montar, conferir e enfileirar
//
// O que esta tela resolve: até hoje o botão de faturar gravava na OS que a nota
// era desejada e parava ali. Ninguém montava o payload nem colocava na fila, e o
// worker ficava sem trabalho. Aqui a OS é conferida item por item ANTES de
// enfileirar, e o que falta aparece escrito — em vez de a SEFAZ recusar depois.
//
// Nada é transmitido por esta tela: ela monta e enfileira. Quem assina e envia é
// o worker DF-e, na máquina que tem o certificado A1.
//
// Rotas (admin):
//   POST /backend/v1/fiscal/montar-e-enfileirar  (conferir:true só confere)
//   POST /backend/v1/fiscal/fila
// ============================================================================

function money(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(v || 0),
  )
}

const STATUS: Record<string, { texto: string; classe: string }> = {
  pendente: { texto: 'na fila', classe: 'text-amber-800 bg-amber-50 border-amber-200' },
  processando: { texto: 'enviando', classe: 'text-blue-800 bg-blue-50 border-blue-200' },
  autorizada: { texto: 'autorizada', classe: 'text-emerald-800 bg-emerald-50 border-emerald-200' },
  rejeitada: { texto: 'rejeitada', classe: 'text-red-800 bg-red-50 border-red-200' },
  cancelada: { texto: 'cancelada', classe: 'text-slate-600 bg-slate-50 border-slate-200' },
}

export default function FiscalEmissaoPage() {
  const [ordens, setOrdens] = useState<any[]>([])
  const [fila, setFila] = useState<any>(null)
  const [serie, setSerie] = useState<any>(null)
  const [carregando, setCarregando] = useState(true)
  const [conferindo, setConferindo] = useState(false)
  const [enfileirando, setEnfileirando] = useState(false)
  const [resultado, setResultado] = useState<any>(null)
  const [ordemSel, setOrdemSel] = useState('')
  const [tipo, setTipo] = useState<'nfse' | 'nfe'>('nfse')
  const [serieTeste, setSerieTeste] = useState(true)

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const [os, f, s] = await Promise.all([
        pb.collection('orders').getFullList({ sort: '-created', limit: 100 } as any),
        pb.send<any>('/backend/v1/fiscal/fila', { method: 'POST', body: {} }),
        pb.send<any>('/backend/v1/fiscal/serie', { method: 'GET' }),
      ])
      setOrdens(os || [])
      setFila(f)
      setSerie(s)
    } catch (err: any) {
      toast({
        title: 'Erro ao carregar',
        description: err?.data?.error || err?.message || 'Falha ao ler OS ou fila.',
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const chamar = async (conferir: boolean) => {
    if (!ordemSel) {
      toast({ title: 'Escolha a OS primeiro.', variant: 'destructive' })
      return
    }
    if (conferir) setConferindo(true)
    else setEnfileirando(true)
    setResultado(null)
    try {
      const r = await pb.send<any>('/backend/v1/fiscal/montar-e-enfileirar', {
        method: 'POST',
        body: {
          order_id: ordemSel,
          document_type: tipo,
          serie_teste: serieTeste,
          conferir: conferir,
        },
      })
      setResultado(r)
      if (r.ok && !conferir) {
        toast({
          title: 'Enfileirado',
          description: r.mensagem,
        })
        await carregar()
      }
    } catch (err: any) {
      const dados = err?.data || {}
      if (dados.faltas) setResultado(dados)
      toast({
        title: 'Não deu para enfileirar',
        description:
          dados?.error || dados?.faltas?.length
            ? `${dados.faltas?.length || 0} pendência(s) — veja a lista`
            : err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setConferindo(false)
      setEnfileirando(false)
    }
  }

  const resumo = fila?.resumo || {}
  const itens = fila?.itens || []
  const faltas = resultado?.faltas || []

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl mx-auto pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <FileText className="w-5 h-5 text-blue-700" />
            Emissão de notas — NF-e e NFS-e
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Confere a OS item por item, monta a nota e coloca na fila do emissor. Quem transmite é o
            worker com o certificado da empresa.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={carregando}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${carregando ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      <Card className="border-slate-200">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold">
            0. Numeração — de onde cada documento continua
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded border border-slate-200 p-2">
              <p className="text-[10px] uppercase text-slate-500">NF-e (produto)</p>
              <p className="font-semibold text-slate-900">
                próxima {serie?.nfe?.proximo || '—'} / série {serie?.nfe?.serie || '—'}
              </p>
              <p className="text-slate-500">última no SOU.IS: {serie?.nfe?.ultimo_souis || 0}</p>
            </div>
            <div className="rounded border border-slate-200 p-2">
              <p className="text-[10px] uppercase text-slate-500">NFS-e (serviço)</p>
              <p className="font-semibold text-slate-900">
                próxima {serie?.nfse?.proximo || '—'} / série {serie?.nfse?.serie || '—'}
              </p>
              <p className="text-slate-500">
                última RPS no SOU.IS: {serie?.nfse?.ultimo_souis || 0}
              </p>
            </div>
            <div className="rounded border border-slate-200 p-2">
              <p className="text-[10px] uppercase text-slate-500">Romaneio</p>
              <p className="font-semibold text-slate-900">
                próximo {serie?.romaneio?.proximo || '—'}
              </p>
              <p className="text-slate-500">
                último ROM-{serie?.romaneio?.ultimo || 0} · não é nota fiscal
              </p>
            </div>
          </div>
          <p className="text-slate-500 mt-2">
            Semente da virada do SOU.IS. Número de nota nova = maior entre a semente + 1 e o maior
            número ainda vivo na fila + 1. Rejeitada devolve o número.
          </p>
        </CardContent>
      </Card>

      <Card className="border-slate-200">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold">1. Escolha a OS e o documento</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <select
              className="border border-slate-300 rounded px-2 py-1.5 text-xs flex-1"
              value={ordemSel}
              onChange={(e) => {
                setOrdemSel(e.target.value)
                setResultado(null)
              }}
            >
              <option value="">— escolha a OS —</option>
              {ordens.map((o: any) => (
                <option key={o.id} value={o.id}>
                  {o.code} · {o.client_name || 'sem cliente'} · {money(o.total)}
                  {o.fiscal_document ? ` · pediu ${o.fiscal_document}` : ''}
                </option>
              ))}
            </select>
            <div className="flex gap-1">
              <Button
                size="sm"
                variant={tipo === 'nfse' ? 'default' : 'outline'}
                onClick={() => {
                  setTipo('nfse')
                  setResultado(null)
                }}
              >
                NFS-e (serviço)
              </Button>
              <Button
                size="sm"
                variant={tipo === 'nfe' ? 'default' : 'outline'}
                onClick={() => {
                  setTipo('nfe')
                  setResultado(null)
                }}
              >
                NF-e (produto)
              </Button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={serieTeste}
              onChange={(e) => setSerieTeste(e.target.checked)}
            />
            Usar série 2 (teste) — não consome a numeração de produção
          </label>

          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => chamar(true)} disabled={conferindo}>
              {conferindo ? 'Conferindo…' : 'Só conferir o que falta'}
            </Button>
            <Button
              size="sm"
              onClick={() => chamar(false)}
              disabled={enfileirando || faltas.length > 0}
            >
              <Send className="w-3.5 h-3.5 mr-1" />
              {enfileirando ? 'Enfileirando…' : 'Montar e enfileirar'}
            </Button>
          </div>
        </CardContent>
      </Card>

      {resultado && (
        <Card
          className={
            faltas.length > 0 ? 'border-red-200 bg-red-50' : 'border-emerald-200 bg-emerald-50'
          }
        >
          <CardHeader className="pb-2">
            <CardTitle
              className={`text-sm font-bold flex items-center gap-2 ${
                faltas.length > 0 ? 'text-red-900' : 'text-emerald-900'
              }`}
            >
              {faltas.length > 0 ? (
                <>
                  <XCircle className="w-4 h-4" /> {faltas.length} pendência(s) impedem a emissão
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" /> Pronto para emitir
                </>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs space-y-2">
            {faltas.length > 0 ? (
              <ul className="list-disc pl-5 space-y-1 text-red-900">
                {faltas.map((f: string, i: number) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            ) : (
              <p className="text-emerald-900">
                {resultado.mensagem ||
                  `Série ${resultado.resumo?.serie} · número ${resultado.resumo?.numero}`}
              </p>
            )}
            {resultado.resumo && (
              <div className="pt-2 border-t border-current/10 text-slate-700 grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <p className="text-[10px] uppercase text-slate-500">Tomador</p>
                  <p className="font-medium">{resultado.resumo.tomador || '—'}</p>
                </div>
                <div>
                  <p className="text-[10px] uppercase text-slate-500">Documento</p>
                  <p className="font-medium">{resultado.resumo.documento_tomador}</p>
                </div>
                <div>
                  <p className="text-[10px] uppercase text-slate-500">Itens</p>
                  <p className="font-medium">
                    {resultado.resumo.itens_servico || 0} serviço(s) ·{' '}
                    {resultado.resumo.itens_produto || 0} produto(s)
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase text-slate-500">Número</p>
                  <p className="font-medium">
                    {resultado.resumo.numero} / série {resultado.resumo.serie}
                  </p>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="border-slate-200">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold">
            2. Fila do emissor — {resumo.pendente || 0} na fila · {resumo.autorizada || 0}{' '}
            autorizada(s) · {resumo.rejeitada || 0} rejeitada(s)
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">OS</TableHead>
                <TableHead className="text-xs">Tipo</TableHead>
                <TableHead className="text-xs">Número</TableHead>
                <TableHead className="text-xs">Situação</TableHead>
                <TableHead className="text-xs">Retorno</TableHead>
                <TableHead className="text-xs">Tentativas</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {itens.map((n: any) => {
                const s = STATUS[n.status] || { texto: n.status, classe: '' }
                return (
                  <TableRow key={n.id}>
                    <TableCell className="text-xs font-medium">{n.order_code}</TableCell>
                    <TableCell className="text-xs uppercase">{n.document_type}</TableCell>
                    <TableCell className="text-xs">
                      {n.number} / {n.series}
                    </TableCell>
                    <TableCell className="text-xs">
                      <span
                        className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded border ${s.classe}`}
                      >
                        {s.texto}
                      </span>
                    </TableCell>
                    <TableCell className="text-xs">
                      {n.error_message ? (
                        <span className="text-red-700">{String(n.error_message).slice(0, 70)}</span>
                      ) : n.access_key ? (
                        <span className="text-emerald-700">
                          {String(n.access_key).slice(0, 20)}…
                        </span>
                      ) : (
                        <span className="text-slate-400">aguardando</span>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-center">{n.attempts}</TableCell>
                  </TableRow>
                )
              })}
              {itens.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-xs text-center text-slate-500 py-8">
                    {carregando
                      ? 'Carregando…'
                      : 'Fila vazia — nada foi enfileirado ainda. Escolha uma OS acima e clique em "Só conferir".'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card className="border-amber-200 bg-amber-50">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold text-amber-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> O que ainda depende do emissor
          </CardTitle>
        </CardHeader>
        <CardContent className="text-xs text-amber-900 space-y-1">
          <p>
            Enfileirar não emite. Quem assina com o certificado e transmite é o worker, na máquina
            da empresa. Enquanto ele não estiver rodando o módulo de emissão, a nota fica aqui na
            fila como <b>na fila</b> — e isso não é erro seu nem do CRM.
          </p>
          <p className="text-amber-800">
            Use a série 2 para o primeiro teste: a numeração de produção não é consumida.
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
