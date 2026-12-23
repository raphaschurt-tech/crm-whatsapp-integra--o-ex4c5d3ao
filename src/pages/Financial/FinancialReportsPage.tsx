import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BarChart2,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Download,
  TrendingUp,
  TrendingDown,
  Wallet,
  CalendarClock,
  PieChart,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { toast } from '@/hooks/use-toast'
import { getBrasiliaToday } from '@/services/financial'
import { getBankAccountsWithBalance } from '@/services/bankAccounts'
import {
  loadFinanceData,
  buildDre,
  buildCashFlow,
  buildAging,
  buildProjection,
  buildCategoryTotals,
  downloadCsv,
  money,
  pct,
  shiftMonth,
  monthLabel,
  type FinanceData,
  type DreLine,
  type CashMonth,
  type AgingBucket,
  type ProjectionBucket,
  type CategoryTotal,
} from '@/services/financialReports'

// ============================================================================
// Financeiro → Relatórios
//
// Estrutura espelhada no que os ERPs grandes chamam de "relatórios do módulo":
// a tela de entrada tem os cartões do período e, abaixo, os relatórios por
// assunto (DRE, fluxo de caixa, vencimentos, projeção, despesas por categoria).
// Tudo com filtro de período, coluna REALIZADO separada de PREVISTO, total e
// exportação em CSV.
//
// FONTE: accounts_payable, accounts_receivable, financial_categories (dre_group)
// e bank_accounts. Nenhum número é digitado à mão.
// ============================================================================

function fmtDateBR(iso?: string) {
  if (!iso) return '—'
  return String(iso).slice(0, 10).split('-').reverse().join('/')
}

export default function FinancialReportsPage() {
  const today = useMemo(() => getBrasiliaToday(), [])
  const [from, setFrom] = useState(() => {
    const [y, m] = today.split('-')
    return `${y}-${m}`
  })
  const [to, setTo] = useState(() => today.slice(0, 7))

  const [data, setData] = useState<FinanceData | null>(null)
  const [saldo, setSaldo] = useState(0)
  const [loading, setLoading] = useState(true)

  const carregar = useCallback(async () => {
    setLoading(true)
    try {
      const [d, contas] = await Promise.all([loadFinanceData(), getBankAccountsWithBalance()])
      setData(d)
      setSaldo(
        contas.filter((c) => c.is_active).reduce((s, c) => s + Number(c.current_balance || 0), 0),
      )
    } catch (err: any) {
      console.error('Erro ao carregar relatórios:', err)
      toast({
        title: 'Erro ao carregar relatórios',
        description: err?.message || 'Falha ao buscar os lançamentos.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    carregar()
  }, [carregar])

  const dre = useMemo(() => {
    if (!data) return null
    return buildDre(data.payables, data.receivables, data.categories, from, to)
  }, [data, from, to])

  const fluxo = useMemo<CashMonth[]>(() => {
    if (!data) return []
    return buildCashFlow(data.payables, data.receivables, from, to)
  }, [data, from, to])

  const aging = useMemo<AgingBucket[]>(() => {
    if (!data) return []
    return buildAging(data.payables, data.receivables, today)
  }, [data, today])

  const projecao = useMemo<ProjectionBucket[]>(() => {
    if (!data) return []
    return buildProjection(data.payables, data.receivables, today, saldo)
  }, [data, today, saldo])

  const porCategoria = useMemo<CategoryTotal[]>(() => {
    if (!data) return []
    return buildCategoryTotals(data.payables, data.categories, from, to)
  }, [data, from, to])

  const headline = (key: string): DreLine | undefined => dre?.lines.find((l) => l.key === key)

  const exportDre = () => {
    if (!dre) return
    const rows: (string | number)[][] = [
      ['Linha', 'Realizado', 'Previsto'],
      ...dre.lines.map((l) => [l.label, l.realizado.toFixed(2), l.previsto.toFixed(2)]),
    ]
    downloadCsv(`dre_${from}_a_${to}.csv`, rows)
  }

  const exportFluxo = () => {
    const rows: (string | number)[][] = [
      ['Mês', 'Entradas', 'Saídas', 'Líquido', 'Acumulado'],
      ...fluxo.map((m) => [
        m.key,
        m.entradas.toFixed(2),
        m.saidas.toFixed(2),
        m.liquido.toFixed(2),
        m.acumulado.toFixed(2),
      ]),
    ]
    downloadCsv(`fluxo_de_caixa_${from}_a_${to}.csv`, rows)
  }

  const exportCategorias = () => {
    const rows: (string | number)[][] = [
      ['Categoria', 'Grupo', 'Realizado', 'Previsto', 'Total'],
      ...porCategoria.map((c) => [
        c.name,
        c.group,
        c.realizado.toFixed(2),
        c.previsto.toFixed(2),
        c.total.toFixed(2),
      ]),
    ]
    downloadCsv(`despesas_por_categoria_${from}_a_${to}.csv`, rows)
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
        <div>
          <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
            <BarChart2 className="h-5 w-5 text-emerald-600" />
            Relatórios do Financeiro
          </h2>
          <p className="text-xs text-slate-500">
            DRE, fluxo de caixa, vencimentos e despesas por categoria — realizado e previsto
            separados.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center bg-slate-100 rounded-lg p-1 border border-slate-200">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="Mês anterior"
              onClick={() => {
                setFrom((v) => shiftMonth(v, -1))
                setTo((v) => shiftMonth(v, -1))
              }}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="px-2 text-xs font-semibold text-slate-800 min-w-[190px] text-center">
              {monthLabel(from)} → {monthLabel(to)}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="Próximo mês"
              onClick={() => {
                setFrom((v) => shiftMonth(v, 1))
                setTo((v) => shiftMonth(v, 1))
              }}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <input
            type="month"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="h-9 text-xs border border-slate-200 rounded-md px-2"
            title="Início"
          />
          <input
            type="month"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="h-9 text-xs border border-slate-200 rounded-md px-2"
            title="Fim"
          />

          <Button variant="outline" size="sm" onClick={carregar} disabled={loading} className="h-9">
            <RefreshCw className={`h-4 w-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        </div>
      </div>

      {/* Cartões de entrada */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
              Receita líquida (realizado)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-emerald-700">
              {money(headline('receita_liquida')?.realizado || 0)}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Previsto: {money(headline('receita_liquida')?.previsto || 0)}
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
              Lucro líquido (realizado)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div
              className={`text-2xl font-bold ${
                (headline('lucro_liquido')?.realizado || 0) >= 0 ? 'text-slate-900' : 'text-red-700'
              }`}
            >
              {money(headline('lucro_liquido')?.realizado || 0)}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">
              Margem:{' '}
              {pct(
                (headline('lucro_liquido')?.realizado || 0) /
                  Math.max(1, headline('receita_liquida')?.realizado || 0),
              )}
            </p>
          </CardContent>
        </Card>

        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
              Saldo em contas (hoje)
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className={`text-2xl font-bold ${saldo >= 0 ? 'text-slate-900' : 'text-red-700'}`}>
              {money(saldo)}
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Só lançamentos liquidados</p>
          </CardContent>
        </Card>

        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
              Vencido a receber / a pagar
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-lg font-bold text-slate-900">
              {money(aging.find((a) => a.key === 'vencido')?.receivable || 0)}
              <span className="text-slate-400 font-normal"> / </span>
              <span className="text-red-700">
                {money(aging.find((a) => a.key === 'vencido')?.payable || 0)}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mt-1">Pendentes com vencimento passado</p>
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="dre" className="space-y-4">
        <TabsList className="bg-slate-100/90 p-1 border border-slate-200 rounded-xl grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 h-auto gap-1">
          <TabsTrigger value="dre" className="text-xs font-semibold py-2">
            <TrendingUp className="h-4 w-4 mr-1.5" />
            DRE
          </TabsTrigger>
          <TabsTrigger value="fluxo" className="text-xs font-semibold py-2">
            <Wallet className="h-4 w-4 mr-1.5" />
            Fluxo de caixa
          </TabsTrigger>
          <TabsTrigger value="vencimentos" className="text-xs font-semibold py-2">
            <CalendarClock className="h-4 w-4 mr-1.5" />
            Vencimentos
          </TabsTrigger>
          <TabsTrigger value="projecao" className="text-xs font-semibold py-2">
            <TrendingDown className="h-4 w-4 mr-1.5" />
            Projeção 30/60/90
          </TabsTrigger>
          <TabsTrigger value="categorias" className="text-xs font-semibold py-2">
            <PieChart className="h-4 w-4 mr-1.5" />
            Despesas por categoria
          </TabsTrigger>
        </TabsList>

        {/* ---------------- DRE ---------------- */}
        <TabsContent value="dre" className="m-0">
          <Card className="border-slate-200">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="text-sm font-bold">
                  DRE por grupo — {monthLabel(from)} a {monthLabel(to)}
                </CardTitle>
                <p className="text-[11px] text-slate-500 mt-1">
                  Competência pela data de vencimento. Realizado = pago; Previsto = pendente.
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={exportDre} className="h-8 text-xs">
                <Download className="h-3.5 w-3.5 mr-1" />
                Exportar
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Linha</TableHead>
                    <TableHead className="text-xs text-right">Realizado</TableHead>
                    <TableHead className="text-xs text-right">Previsto</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(dre?.lines || []).map((l) => (
                    <TableRow key={l.key} className={l.strong ? 'bg-slate-50' : ''}>
                      <TableCell
                        className={`text-xs ${l.level === 1 ? 'pl-8 text-slate-500' : ''} ${
                          l.strong ? 'font-bold' : ''
                        }`}
                      >
                        {l.label}
                      </TableCell>
                      <TableCell
                        className={`text-xs text-right tabular-nums ${
                          l.strong ? 'font-bold' : ''
                        } ${l.realizado < 0 ? 'text-red-700' : ''}`}
                      >
                        {money(l.realizado)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-slate-500">
                        {money(l.previsto)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {dre && dre.semGrupo.count > 0 && (
                <div className="p-3 bg-amber-50 border-t border-amber-200 text-[11px] text-amber-800">
                  <strong>{dre.semGrupo.count} lançamento(s)</strong> no período estão em categoria
                  sem grupo da DRE — fora da tabela acima: realizado {money(dre.semGrupo.realizado)}
                  , previsto {money(dre.semGrupo.previsto)}. Ajuste o grupo em Financeiro →
                  Categorias.
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ---------------- Fluxo de caixa ---------------- */}
        <TabsContent value="fluxo" className="m-0">
          <Card className="border-slate-200">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="text-sm font-bold">
                  Fluxo de caixa (regime de caixa)
                </CardTitle>
                <p className="text-[11px] text-slate-500 mt-1">
                  Pela data de pagamento (paid_at) — só o que foi efetivamente liquidado.
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={exportFluxo} className="h-8 text-xs">
                <Download className="h-3.5 w-3.5 mr-1" />
                Exportar
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Mês</TableHead>
                    <TableHead className="text-xs text-right">Entradas</TableHead>
                    <TableHead className="text-xs text-right">Saídas</TableHead>
                    <TableHead className="text-xs text-right">Líquido</TableHead>
                    <TableHead className="text-xs text-right">Acumulado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {fluxo.map((m) => (
                    <TableRow key={m.key}>
                      <TableCell className="text-xs font-medium">{m.label}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-emerald-700">
                        {money(m.entradas)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-red-700">
                        {money(m.saidas)}
                      </TableCell>
                      <TableCell
                        className={`text-xs text-right tabular-nums ${
                          m.liquido >= 0 ? 'text-slate-900' : 'text-red-700'
                        }`}
                      >
                        {money(m.liquido)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-slate-600">
                        {money(m.acumulado)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {fluxo.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-xs text-center text-slate-500 py-6">
                        Sem lançamentos liquidados no período.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ---------------- Vencimentos ---------------- */}
        <TabsContent value="vencimentos" className="m-0">
          <Card className="border-slate-200">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold">Aging — vencimentos em aberto</CardTitle>
              <p className="text-[11px] text-slate-500 mt-1">
                Só lançamentos pendentes, contados a partir de hoje ({fmtDateBR(today)}).
              </p>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Faixa</TableHead>
                    <TableHead className="text-xs text-right">A receber</TableHead>
                    <TableHead className="text-xs text-right">Qtde</TableHead>
                    <TableHead className="text-xs text-right">A pagar</TableHead>
                    <TableHead className="text-xs text-right">Qtde</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {aging.map((b) => (
                    <TableRow key={b.key}>
                      <TableCell className="text-xs font-medium">
                        {b.label}
                        {b.key === 'vencido' && (
                          <Badge variant="destructive" className="ml-2 text-[10px]">
                            atenção
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-emerald-700">
                        {money(b.receivable)}
                      </TableCell>
                      <TableCell className="text-xs text-right">{b.receivableCount}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-red-700">
                        {money(b.payable)}
                      </TableCell>
                      <TableCell className="text-xs text-right">{b.payableCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ---------------- Projeção ---------------- */}
        <TabsContent value="projecao" className="m-0">
          <Card className="border-slate-200">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold">
                Projeção de caixa 30 / 60 / 90 dias
              </CardTitle>
              <p className="text-[11px] text-slate-500 mt-1">
                Saldo de partida: {money(saldo)} (contas ativas, só liquidado). Soma os pendentes
                pela data de vencimento.
              </p>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Faixa</TableHead>
                    <TableHead className="text-xs text-right">Entradas previstas</TableHead>
                    <TableHead className="text-xs text-right">Saídas previstas</TableHead>
                    <TableHead className="text-xs text-right">Líquido</TableHead>
                    <TableHead className="text-xs text-right">Saldo projetado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {projecao.map((p) => (
                    <TableRow key={p.key}>
                      <TableCell className="text-xs font-medium">{p.label}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-emerald-700">
                        {money(p.receivable)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-red-700">
                        {money(p.payable)}
                      </TableCell>
                      <TableCell
                        className={`text-xs text-right tabular-nums ${
                          p.liquido >= 0 ? 'text-slate-900' : 'text-red-700'
                        }`}
                      >
                        {money(p.liquido)}
                      </TableCell>
                      <TableCell
                        className={`text-xs text-right tabular-nums font-bold ${
                          p.saldoProjetado >= 0 ? 'text-slate-900' : 'text-red-700'
                        }`}
                      >
                        {money(p.saldoProjetado)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ---------------- Despesas por categoria ---------------- */}
        <TabsContent value="categorias" className="m-0">
          <Card className="border-slate-200">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="text-sm font-bold">Despesas por categoria</CardTitle>
                <p className="text-[11px] text-slate-500 mt-1">
                  Competência pela data de vencimento, no período selecionado.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={exportCategorias}
                className="h-8 text-xs"
              >
                <Download className="h-3.5 w-3.5 mr-1" />
                Exportar
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Categoria</TableHead>
                    <TableHead className="text-xs">Grupo</TableHead>
                    <TableHead className="text-xs text-right">Realizado</TableHead>
                    <TableHead className="text-xs text-right">Previsto</TableHead>
                    <TableHead className="text-xs text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {porCategoria.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="text-xs font-medium">{c.name}</TableCell>
                      <TableCell className="text-xs text-slate-500">{c.group || '—'}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">
                        {money(c.realizado)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-slate-500">
                        {money(c.previsto)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums font-semibold">
                        {money(c.total)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {porCategoria.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-xs text-center text-slate-500 py-6">
                        Sem despesas no período.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
