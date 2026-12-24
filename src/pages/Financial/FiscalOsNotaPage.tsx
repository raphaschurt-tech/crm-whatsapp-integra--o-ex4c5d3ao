import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Link2, PackageSearch, RefreshCw } from 'lucide-react'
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
// Conferência OS × nota do fornecedor
//
// O caso real: alguns fornecedores só mandam a nota no fechamento. A mercadoria
// já entrou pela OS, com foto da OS e itens bipados — o estoque já foi lançado.
// Quando a nota chega, não se pode lançar estoque de novo, mas é preciso:
//   1. conferir o que a OS trouxe contra o que a nota cobrou;
//   2. manifestar a nota.
//
// Esta tela não altera estoque. Ela compara e, quando você confirma, grava o
// vínculo entre a OS e a nota — que é o que impede a mercadoria de entrar duas
// vezes no dia em que a entrada automática pela nota for ligada.
//
// Rotas (admin):
//   POST /backend/v1/fiscal/os-nota/opcoes   -> OS sem nota e notas recebidas
//   POST /backend/v1/fiscal/os-nota/conferir -> compara item por item
//   POST /backend/v1/fiscal/os-nota/vincular -> grava o vínculo
// ============================================================================

function money(v: number) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number(v || 0),
  )
}

function dataBR(s: string) {
  const d = String(s || '').slice(0, 10)
  if (!d) return '—'
  return d.split('-').reverse().join('/')
}

const SITUACAO: Record<string, { texto: string; classe: string }> = {
  ok: { texto: 'bate com a OS', classe: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  nota_cobrou_a_mais: {
    texto: 'nota cobrou a mais',
    classe: 'text-red-700 bg-red-50 border-red-200',
  },
  os_trouxe_a_mais: {
    texto: 'OS trouxe a mais',
    classe: 'text-amber-800 bg-amber-50 border-amber-200',
  },
  veio_na_nota_sem_os: {
    texto: 'na nota, sem OS',
    classe: 'text-amber-800 bg-amber-50 border-amber-200',
  },
  produto_nao_encontrado: {
    texto: 'produto não cadastrado',
    classe: 'text-slate-700 bg-slate-50 border-slate-200',
  },
}

export default function FiscalOsNotaPage() {
  const [opcoes, setOpcoes] = useState<any>(null)
  const [nfeId, setNfeId] = useState('')
  const [selecionadas, setSelecionadas] = useState<string[]>([])
  const [resultado, setResultado] = useState<any>(null)
  const [carregando, setCarregando] = useState(true)
  const [conferindo, setConferindo] = useState(false)
  const [vinculando, setVinculando] = useState(false)

  const carregar = useCallback(async () => {
    setCarregando(true)
    try {
      const r = await pb.send<any>('/backend/v1/fiscal/os-nota/opcoes', {
        method: 'POST',
        body: {},
      })
      setOpcoes(r)
    } catch (err: any) {
      toast({
        title: 'Erro ao carregar',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const alternarOs = (id: string) => {
    setSelecionadas((atual) =>
      atual.indexOf(id) >= 0 ? atual.filter((x) => x !== id) : atual.concat([id]),
    )
  }

  const conferir = async () => {
    if (!nfeId) {
      toast({ title: 'Escolha a nota primeiro.', variant: 'destructive' })
      return
    }
    if (selecionadas.length === 0) {
      toast({ title: 'Marque pelo menos uma OS.', variant: 'destructive' })
      return
    }
    setConferindo(true)
    setResultado(null)
    try {
      const r = await pb.send<any>('/backend/v1/fiscal/os-nota/conferir', {
        method: 'POST',
        body: { nfe_id: nfeId, session_ids: selecionadas },
      })
      setResultado(r)
    } catch (err: any) {
      toast({
        title: 'Não conferiu',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setConferindo(false)
    }
  }

  const vincular = async () => {
    setVinculando(true)
    try {
      const r = await pb.send<any>('/backend/v1/fiscal/os-nota/vincular', {
        method: 'POST',
        body: {
          nfe_id: nfeId,
          session_ids: selecionadas,
          resumo: resultado?.resumo || {},
        },
      })
      toast({
        title: 'Vínculo gravado',
        description: r.mensagem,
      })
      setResultado(null)
      setSelecionadas([])
      setNfeId('')
      await carregar()
    } catch (err: any) {
      toast({
        title: 'Não vinculou',
        description: err?.data?.error || err?.message || 'Falha na rota.',
        variant: 'destructive',
      })
    } finally {
      setVinculando(false)
    }
  }

  const os = opcoes?.os || []
  const osSemNota = os.filter((o: any) => !o.tem_nota)
  const notas = opcoes?.notas || []
  const resumo = resultado?.resumo

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl mx-auto pb-12">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Link2 className="w-5 h-5 text-blue-700" />
            Conferência OS × nota do fornecedor
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Para o fornecedor que só manda a nota no fechamento: a mercadoria já entrou pela OS,
            então aqui só se confere e se vincula — estoque não é lançado de novo.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={carregar} disabled={carregando}>
          <RefreshCw className={`w-4 h-4 mr-1.5 ${carregando ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      <Card className="border-slate-200">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-bold flex items-center gap-2">
            <PackageSearch className="w-4 h-4" /> 1. Escolha a nota e as OS que ela fecha
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div>
            <label className="text-xs font-medium text-slate-700 block mb-1">Nota recebida</label>
            <select
              className="border border-slate-300 rounded px-2 py-1.5 text-xs w-full max-w-xl"
              value={nfeId}
              onChange={(e) => {
                setNfeId(e.target.value)
                setResultado(null)
              }}
            >
              <option value="">— escolha —</option>
              {notas.map((n: any) => (
                <option key={n.id} value={n.id}>
                  NF {n.nfe_number} · {n.fornecedor} · {dataBR(n.issue_date)} · {money(n.valor)}
                  {n.manifestacao_status === 'enviada' ? ' · já manifestada' : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 block mb-1">
              OS já entradas (marque as que pertencem a esta nota)
            </label>
            {osSemNota.length === 0 ? (
              <p className="text-xs text-slate-500">
                Nenhuma OS de entrada sem nota vinculada. As OS que já têm nota aparecem no fim da
                lista.
              </p>
            ) : (
              <div className="max-h-64 overflow-y-auto border border-slate-200 rounded divide-y">
                {osSemNota.map((o: any) => (
                  <label
                    key={o.id}
                    className="flex items-center gap-3 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selecionadas.indexOf(o.id) >= 0}
                      onChange={() => alternarOs(o.id)}
                    />
                    <span className="font-medium w-20">OS {o.os_numero || o.code}</span>
                    <span className="flex-1 text-slate-600">{o.fornecedor || '—'}</span>
                    <span className="text-slate-500">
                      {o.itens} item(ns) · {o.quantidade} un
                    </span>
                    <span className="text-slate-400">{dataBR(o.finalizada_em)}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <Button size="sm" onClick={conferir} disabled={conferindo || !nfeId}>
            {conferindo ? 'Conferindo…' : 'Conferir agora'}
          </Button>
        </CardContent>
      </Card>

      {resultado && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Card className="border-slate-200">
              <CardContent className="p-3">
                <p className="text-[11px] font-bold text-slate-600 uppercase">OS conferidas</p>
                <p className="text-2xl font-black">{resumo?.os || 0}</p>
              </CardContent>
            </Card>
            <Card
              className={
                resumo?.divergencias > 0
                  ? 'border-red-200 bg-red-50'
                  : 'border-emerald-200 bg-emerald-50'
              }
            >
              <CardContent className="p-3">
                <p className="text-[11px] font-bold uppercase text-slate-700">Divergências</p>
                <p className="text-2xl font-black">{resumo?.divergencias || 0}</p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardContent className="p-3">
                <p className="text-[11px] font-bold text-slate-600 uppercase">Valor da nota</p>
                <p className="text-lg font-black tabular-nums">{money(resumo?.valor_nota || 0)}</p>
              </CardContent>
            </Card>
            <Card className="border-amber-200 bg-amber-50">
              <CardContent className="p-3">
                <p className="text-[11px] font-bold text-amber-800 uppercase">Sem produto</p>
                <p className="text-lg font-black tabular-nums text-amber-900">
                  {money(resumo?.valor_nota_sem_produto || 0)}
                </p>
              </CardContent>
            </Card>
          </div>

          <Card className="border-slate-200">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold">Item por item</CardTitle>
            </CardHeader>
            <CardContent className="p-0 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Código</TableHead>
                    <TableHead className="text-xs">Produto</TableHead>
                    <TableHead className="text-xs">SKU</TableHead>
                    <TableHead className="text-xs text-right">Nota</TableHead>
                    <TableHead className="text-xs text-right">OS</TableHead>
                    <TableHead className="text-xs text-right">Dif.</TableHead>
                    <TableHead className="text-xs text-right">Valor</TableHead>
                    <TableHead className="text-xs">Situação</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(resultado.linhas || []).map((l: any, i: number) => {
                    const s = SITUACAO[l.situacao] || {
                      texto: l.situacao,
                      classe: 'text-slate-700 bg-slate-50 border-slate-200',
                    }
                    return (
                      <TableRow key={i}>
                        <TableCell className="text-xs">{l.cProd}</TableCell>
                        <TableCell className="text-xs">
                          {String(l.descricao).slice(0, 42)}
                        </TableCell>
                        <TableCell className="text-xs">
                          {l.sku || <span className="text-slate-400">—</span>}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums">
                          {l.qtd_nota}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums">
                          {l.qtd_os}
                        </TableCell>
                        <TableCell
                          className={`text-xs text-right tabular-nums ${
                            l.diferenca !== 0 ? 'font-bold text-red-700' : ''
                          }`}
                        >
                          {l.diferenca}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums">
                          {money(l.valor_total)}
                        </TableCell>
                        <TableCell className="text-xs">
                          <span
                            className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded border ${s.classe}`}
                          >
                            {s.texto}
                          </span>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {(resultado.os_sem_nota || []).length > 0 && (
            <Card className="border-amber-200 bg-amber-50">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-bold text-amber-900 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  A OS trouxe e a nota não cobrou ({resultado.os_sem_nota.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-amber-900 space-y-1">
                {resultado.os_sem_nota.map((o: any, i: number) => (
                  <p key={i}>
                    <b>{o.sku}</b> — {o.nome} · {o.qtd_os} un · OS {o.os.join(', ')}
                  </p>
                ))}
              </CardContent>
            </Card>
          )}

          {(resultado.produtos_nao_encontrados || []).length > 0 && (
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-bold">
                  Produtos da nota sem cadastro ({resultado.produtos_nao_encontrados.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-slate-600 space-y-1">
                {resultado.produtos_nao_encontrados.slice(0, 30).map((p: string, i: number) => (
                  <p key={i}>{p}</p>
                ))}
                <p className="text-slate-500 pt-1">
                  Sem o cadastro não dá para casar o item com a OS nem usar o custo da nota.
                </p>
              </CardContent>
            </Card>
          )}

          <Card className="border-emerald-200 bg-emerald-50">
            <CardContent className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-xs text-emerald-900">
                <CheckCircle2 className="w-3.5 h-3.5 inline mr-1" />
                Gravar o vínculo não mexe em estoque: a mercadoria já entrou pela OS. Depois de
                vincular, manifeste a nota no painel de manifestação.
              </p>
              <Button size="sm" onClick={vincular} disabled={vinculando}>
                {vinculando ? 'Gravando…' : 'Vincular OS à nota'}
              </Button>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  )
}
