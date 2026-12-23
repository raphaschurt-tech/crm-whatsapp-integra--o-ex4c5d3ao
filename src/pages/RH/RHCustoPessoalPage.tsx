import { useCallback, useEffect, useMemo, useState } from 'react'
import { Users, RefreshCw, Download, ChevronLeft, ChevronRight } from 'lucide-react'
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
import { getBrasiliaToday } from '@/services/financial'
import {
  buildPersonnelCost,
  downloadCsv,
  money,
  monthLabel,
  shiftMonth,
  type PersonnelResult,
} from '@/services/financialReports'
import pb from '@/lib/pocketbase/client'
import type { AccountsPayable, FinancialCategory } from '@/types/crm'

// ============================================================================
// RH → Custo de Pessoal
//
// POR QUE EXISTE (23/12, Raphael): a categoria "Pró-Labore e Salários" não pode
// ser desativada — é custo que continua acontecendo. Ela foi para dentro do
// grupo "Custos com Funcionários" (o grupo é a prateleira do custo de pessoal,
// como o cost element group do SAP e o grupo de despesa do TOTVS), e o custo
// desse grupo agora tem tela própria dentro do RH.
//
// FONTE: accounts_payable cuja categoria é folha do grupo "Custos com
// Funcionários". Nada digitado à mão.
// ============================================================================

export default function RHCustoPessoalPage() {
  const today = useMemo(() => getBrasiliaToday(), [])
  const [competence, setCompetence] = useState(() => today.slice(0, 7))
  const [result, setResult] = useState<PersonnelResult | null>(null)
  const [loading, setLoading] = useState(true)

  const carregar = useCallback(async () => {
    setLoading(true)
    try {
      const [payables, cats] = await Promise.all([
        pb.collection('accounts_payable').getFullList<AccountsPayable>({ sort: 'due_date' }),
        pb.collection('financial_categories').getFullList<FinancialCategory>({ sort: 'name' }),
      ])
      setResult(buildPersonnelCost(payables, cats, competence, competence))
    } catch (err: any) {
      console.error('Erro ao carregar custo de pessoal:', err)
      toast({
        title: 'Erro ao carregar',
        description: err?.message || 'Falha ao buscar os lançamentos de pessoal.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }, [competence])

  useEffect(() => {
    carregar()
  }, [carregar])

  const exportar = () => {
    if (!result) return
    const rows: (string | number)[][] = [
      ['Categoria', 'Realizado', 'Previsto', 'Total'],
      ...result.byCategory.map((c) => [
        c.name,
        c.realizado.toFixed(2),
        c.previsto.toFixed(2),
        c.total.toFixed(2),
      ]),
      ['TOTAL', result.total.realizado.toFixed(2), result.total.previsto.toFixed(2), ''],
    ]
    downloadCsv(`custo_de_pessoal_${competence}.csv`, rows)
  }

  const total = result ? result.total.realizado + result.total.previsto : 0

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-5xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <Users className="w-5 h-5 text-emerald-600" />
            RH — Custo de Pessoal
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Salários, encargos e benefícios do grupo “Custos com Funcionários”, pela data de
            vencimento.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center bg-slate-100 rounded-lg p-1 border border-slate-200">
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="Mês anterior"
              onClick={() => setCompetence((v) => shiftMonth(v, -1))}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="px-3 text-sm font-semibold text-slate-800 min-w-[120px] text-center">
              {monthLabel(competence)}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="Próximo mês"
              onClick={() => setCompetence((v) => shiftMonth(v, 1))}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>

          <Button variant="outline" size="sm" onClick={exportar} disabled={!result} className="h-9">
            <Download className="h-4 w-4 mr-1.5" />
            Exportar
          </Button>
          <Button variant="outline" size="sm" onClick={carregar} disabled={loading} className="h-9">
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
              Pago no mês
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-slate-900">
              {money(result?.total.realizado || 0)}
            </div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
              Ainda a pagar
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-amber-700">
              {money(result?.total.previsto || 0)}
            </div>
          </CardContent>
        </Card>
        <Card className="border-slate-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
              Total do mês
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-black text-slate-900">{money(total)}</div>
          </CardContent>
        </Card>
      </div>

      <Card className="border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-bold">Por categoria de pessoal</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">Categoria</TableHead>
                <TableHead className="text-xs text-right">Pago</TableHead>
                <TableHead className="text-xs text-right">A pagar</TableHead>
                <TableHead className="text-xs text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(result?.byCategory || []).map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="text-xs font-medium">{c.name}</TableCell>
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
              {(result?.byCategory || []).length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-xs text-center text-slate-500 py-6">
                    Nenhum lançamento de pessoal neste mês.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <p className="text-[11px] text-slate-500">
        As categorias que entram aqui são as que estão dentro do grupo “Custos com Funcionários” em
        Financeiro → Categorias. Se faltar alguma, é só incluí-la nesse grupo.
      </p>
    </div>
  )
}
