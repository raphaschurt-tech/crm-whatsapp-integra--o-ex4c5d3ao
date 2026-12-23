import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  BarChart2,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Download,
  ShoppingCart,
  Package,
  FileText,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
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
import pb from '@/lib/pocketbase/client'
import { getBrasiliaToday } from '@/services/financial'
import { downloadCsv, money, monthLabel, shiftMonth } from '@/services/financialReports'

// ============================================================================
// Relatórios — Vendas, Estoque e Fiscal (fase 3)
//
// O cálculo mora no backend (pocketbase/hooks/reports_fase3.js) porque o custo
// do produto é campo oculto desde a 0226 — a API não devolve products.cost para
// ninguém; a rota de relatório roda com superusuário e devolve só o número
// agregado. Aqui a tela só mostra o que a rota mandou.
// ============================================================================

function fmtDateBR(iso?: string) {
  if (!iso) return '—'
  return String(iso).slice(0, 10).split('-').reverse().join('/')
}

function lastDayOf(competence: string) {
  const [y, m] = competence.split('-').map(Number)
  return `${competence}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
}

export default function ReportsPage() {
  const today = useMemo(() => getBrasiliaToday(), [])
  const location = useLocation()
  const navigate = useNavigate()
  // A aba vem do caminho (/relatorios/vendas|estoque|fiscal), não de query —
  // o menu lateral compara pathname, então query não acenderia o item.
  const tab = useMemo(() => {
    const seg = location.pathname.split('/')[2] || 'vendas'
    return ['vendas', 'estoque', 'fiscal'].indexOf(seg) >= 0 ? seg : 'vendas'
  }, [location.pathname])
  const [competence, setCompetence] = useState(() => today.slice(0, 7))

  const de = `${competence}-01`
  const ate = lastDayOf(competence)

  const [vendas, setVendas] = useState<any>(null)
  const [estoque, setEstoque] = useState<any>(null)
  const [fiscal, setFiscal] = useState<any>(null)
  const [loading, setLoading] = useState(true)

  const carregar = useCallback(async () => {
    setLoading(true)
    try {
      const q = `?de=${de}&ate=${ate}`
      const [v, es, f] = await Promise.all([
        pb.send<any>(`/backend/v1/reports/vendas${q}`, { method: 'GET' }),
        pb.send<any>(`/backend/v1/reports/estoque${q}`, { method: 'GET' }),
        pb.send<any>(`/backend/v1/reports/fiscal${q}`, { method: 'GET' }),
      ])
      setVendas(v)
      setEstoque(es)
      setFiscal(f)
    } catch (err: any) {
      console.error('Erro ao carregar relatórios:', err)
      toast({
        title: 'Erro ao carregar relatórios',
        description: err?.data?.error || err?.message || 'Falha ao buscar os dados.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }, [de, ate])

  useEffect(() => {
    carregar()
  }, [carregar])

  const exportarVendas = () => {
    if (!vendas) return
    const rows: (string | number)[][] = [
      ['Produto', 'SKU', 'Qtd', 'Receita', 'Custo', 'Margem %'],
      ...(vendas.top_produtos || []).map((p: any) => [
        p.nome,
        p.sku,
        p.qtd,
        Number(p.receita || 0).toFixed(2),
        Number(p.custo || 0).toFixed(2),
        p.receita > 0 ? (((p.receita - p.custo) / p.receita) * 100).toFixed(1) : '',
      ]),
    ]
    downloadCsv(`vendas_${competence}.csv`, rows)
  }

  const exportarEstoque = () => {
    if (!estoque) return
    const rows: (string | number)[][] = [
      ['Produto', 'SKU', 'Qtd', 'Custo unit.', 'Valor'],
      ...(estoque.maior_valor || []).map((p: any) => [
        p.nome,
        p.sku,
        p.qtd,
        Number(p.custo || 0).toFixed(2),
        Number(p.valor || 0).toFixed(2),
      ]),
    ]
    downloadCsv(`estoque_${competence}.csv`, rows)
  }

  const exportarFiscal = () => {
    if (!fiscal) return
    const rows: (string | number)[][] = [
      ['Fornecedor', 'Notas', 'Valor'],
      ...(fiscal.fornecedores || []).map((f: any) => [
        f.fornecedor,
        f.notas,
        Number(f.valor || 0).toFixed(2),
      ]),
    ]
    downloadCsv(`fiscal_${competence}.csv`, rows)
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <BarChart2 className="w-5 h-5 text-emerald-600" />
            Relatórios — Vendas, Estoque e Fiscal
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {monthLabel(competence)} · {fmtDateBR(de)} a {fmtDateBR(ate)}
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
          <Button variant="outline" size="sm" onClick={carregar} disabled={loading} className="h-9">
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={(v) => navigate(`/relatorios/${v}`)} className="space-y-4">
        <TabsList className="bg-slate-100/90 p-1 border border-slate-200 rounded-xl grid grid-cols-3 h-auto gap-1">
          <TabsTrigger value="vendas" className="text-xs font-semibold py-2">
            <ShoppingCart className="h-4 w-4 mr-1.5" />
            Vendas
          </TabsTrigger>
          <TabsTrigger value="estoque" className="text-xs font-semibold py-2">
            <Package className="h-4 w-4 mr-1.5" />
            Estoque
          </TabsTrigger>
          <TabsTrigger value="fiscal" className="text-xs font-semibold py-2">
            <FileText className="h-4 w-4 mr-1.5" />
            Fiscal
          </TabsTrigger>
        </TabsList>

        {/* ------------------------------- VENDAS ------------------------------- */}
        <TabsContent value="vendas" className="m-0 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Pedidos no mês
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900">
                  {money(vendas?.resumo?.valor_pedidos || 0)}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {vendas?.resumo?.pedidos || 0} pedido(s) · ticket{' '}
                  {money(vendas?.resumo?.ticket_medio || 0)}
                </p>
                <p className="text-[11px] text-emerald-700 mt-0.5">
                  Faturado: {money(vendas?.resumo?.faturado || 0)} (
                  {vendas?.resumo?.pedidos_faturados || 0})
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Receita dos itens
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-emerald-700">
                  {money(vendas?.resumo?.receita_itens || 0)}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {vendas?.resumo?.itens || 0} item(ns)
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Custo dos itens
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900">
                  {money(vendas?.resumo?.custo_itens || 0)}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Margem {Number(vendas?.resumo?.margem_percentual || 0).toFixed(1)}%
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Cancelado
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-red-700">
                  {money(vendas?.resumo?.valor_cancelado || 0)}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {vendas?.resumo?.cancelados || 0} pedido(s) cancelado(s)
                </p>
              </CardContent>
            </Card>
          </div>

          {vendas?.alerta && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-800">
              {vendas.alerta}
            </div>
          )}

          <Card className="border-slate-200">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="text-sm font-bold">Top produtos do mês</CardTitle>
              <Button variant="outline" size="sm" onClick={exportarVendas} className="h-8 text-xs">
                <Download className="h-3.5 w-3.5 mr-1" />
                Exportar
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Produto</TableHead>
                    <TableHead className="text-xs">SKU</TableHead>
                    <TableHead className="text-xs text-right">Qtd</TableHead>
                    <TableHead className="text-xs text-right">Receita</TableHead>
                    <TableHead className="text-xs text-right">Custo</TableHead>
                    <TableHead className="text-xs text-right">Margem</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(vendas?.top_produtos || []).map((p: any) => (
                    <TableRow key={p.sku || p.nome}>
                      <TableCell className="text-xs font-medium">{p.nome}</TableCell>
                      <TableCell className="text-xs text-slate-500">{p.sku}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{p.qtd}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">
                        {money(p.receita)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-slate-500">
                        {money(p.custo)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums">
                        {p.receita > 0
                          ? `${(((p.receita - p.custo) / p.receita) * 100).toFixed(1)}%`
                          : '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                  {(vendas?.top_produtos || []).length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="text-xs text-center text-slate-500 py-6">
                        Nenhum pedido no mês.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card className="border-slate-200">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold">Orçamentos do mês (por situação)</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Situação</TableHead>
                    <TableHead className="text-xs text-right">Orçamentos</TableHead>
                    <TableHead className="text-xs text-right">Valor</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Object.keys(vendas?.orcamentos || {}).map((k) => (
                    <TableRow key={k}>
                      <TableCell className="text-xs font-medium capitalize">{k}</TableCell>
                      <TableCell className="text-xs text-right">
                        {vendas.orcamentos[k].quantidade}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums">
                        {money(vendas.orcamentos[k].valor)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {Object.keys(vendas?.orcamentos || {}).length === 0 && (
                    <TableRow>
                      <TableCell colSpan={3} className="text-xs text-center text-slate-500 py-6">
                        Nenhum orçamento no mês.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ------------------------------ ESTOQUE ------------------------------ */}
        <TabsContent value="estoque" className="m-0 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Valor do estoque (custo)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900">
                  {money(estoque?.resumo?.valor_custo || 0)}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Venda: {money(estoque?.resumo?.valor_venda || 0)}
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Itens no catálogo
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900">
                  {estoque?.resumo?.itens || 0}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {Number(estoque?.resumo?.quantidade || 0).toFixed(2)} un. em estoque
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Zerados
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900">
                  {estoque?.resumo?.zerados || 0}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {estoque?.resumo?.abaixo_minimo || 0} abaixo do mínimo
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Sem custo cadastrado
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-amber-700">
                  {estoque?.resumo?.sem_custo || 0}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">entram com valor zero</p>
              </CardContent>
            </Card>
          </div>

          {estoque?.alerta && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-800">
              {estoque.alerta}
            </div>
          )}

          <Card className="border-slate-200">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="text-sm font-bold">Maior valor em estoque</CardTitle>
              <Button variant="outline" size="sm" onClick={exportarEstoque} className="h-8 text-xs">
                <Download className="h-3.5 w-3.5 mr-1" />
                Exportar
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Produto</TableHead>
                    <TableHead className="text-xs">SKU</TableHead>
                    <TableHead className="text-xs text-right">Qtd</TableHead>
                    <TableHead className="text-xs text-right">Custo unit.</TableHead>
                    <TableHead className="text-xs text-right">Valor</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(estoque?.maior_valor || []).map((p: any) => (
                    <TableRow key={p.sku || p.nome}>
                      <TableCell className="text-xs font-medium">{p.nome}</TableCell>
                      <TableCell className="text-xs text-slate-500">{p.sku}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">{p.qtd}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums text-slate-500">
                        {money(p.custo)}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums font-semibold">
                        {money(p.valor)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {(estoque?.maior_valor || []).length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-xs text-center text-slate-500 py-6">
                        Sem itens com estoque.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card className="border-slate-200">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-bold">Curva ABC</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Classe</TableHead>
                      <TableHead className="text-xs text-right">Produtos</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {['A', 'B', 'C', 'sem'].map((k) => (
                      <TableRow key={k}>
                        <TableCell className="text-xs font-medium">
                          {k === 'sem' ? 'Sem classe' : k}
                        </TableCell>
                        <TableCell className="text-xs text-right">
                          {estoque?.abc?.[k] || 0}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card className="border-slate-200">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-bold">Movimentos do mês</CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Tipo</TableHead>
                      <TableHead className="text-xs text-right">Movimentos</TableHead>
                      <TableHead className="text-xs text-right">Quantidade</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {Object.keys(estoque?.movimentos || {}).map((k) => (
                      <TableRow key={k}>
                        <TableCell className="text-xs font-medium capitalize">{k}</TableCell>
                        <TableCell className="text-xs text-right">
                          {estoque.movimentos[k].movimentos}
                        </TableCell>
                        <TableCell className="text-xs text-right tabular-nums">
                          {Number(estoque.movimentos[k].quantidade || 0).toFixed(2)}
                        </TableCell>
                      </TableRow>
                    ))}
                    {Object.keys(estoque?.movimentos || {}).length === 0 && (
                      <TableRow>
                        <TableCell colSpan={3} className="text-xs text-center text-slate-500 py-6">
                          Sem movimentos no mês.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* ------------------------------- FISCAL ------------------------------- */}
        <TabsContent value="fiscal" className="m-0 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Notas de entrada no mês
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900">
                  {fiscal?.resumo?.notas || 0}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  Valor {money(fiscal?.resumo?.valor || 0)}
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Pendentes de conciliação
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-amber-700">
                  {fiscal?.resumo?.pendentes_reconciliacao || 0}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {money(fiscal?.resumo?.valor_pendente || 0)}
                </p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Com erro
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-red-700">{fiscal?.resumo?.erros || 0}</div>
                <p className="text-[11px] text-slate-500 mt-1">Notas que não processaram</p>
              </CardContent>
            </Card>
            <Card className="border-slate-200">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs font-semibold text-slate-600 uppercase">
                  Sem fornecedor
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900">
                  {fiscal?.resumo?.sem_fornecedor || 0}
                </div>
                <p className="text-[11px] text-slate-500 mt-1">
                  {fiscal?.resumo?.com_divergencia_item || 0} com item sem match
                </p>
              </CardContent>
            </Card>
          </div>

          <Card className="border-slate-200">
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <CardTitle className="text-sm font-bold">Fornecedores do mês</CardTitle>
              <Button variant="outline" size="sm" onClick={exportarFiscal} className="h-8 text-xs">
                <Download className="h-3.5 w-3.5 mr-1" />
                Exportar
              </Button>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Fornecedor</TableHead>
                    <TableHead className="text-xs text-right">Notas</TableHead>
                    <TableHead className="text-xs text-right">Valor</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(fiscal?.fornecedores || []).map((f: any) => (
                    <TableRow key={f.fornecedor}>
                      <TableCell className="text-xs font-medium">{f.fornecedor}</TableCell>
                      <TableCell className="text-xs text-right">{f.notas}</TableCell>
                      <TableCell className="text-xs text-right tabular-nums">
                        {money(f.valor)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {(fiscal?.fornecedores || []).length === 0 && (
                    <TableRow>
                      <TableCell colSpan={3} className="text-xs text-center text-slate-500 py-6">
                        Nenhuma nota de entrada no mês.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card className="border-slate-200">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-bold">Notas por situação</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Situação</TableHead>
                    <TableHead className="text-xs text-right">Notas</TableHead>
                    <TableHead className="text-xs text-right">Valor</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Object.keys(fiscal?.por_status || {}).map((k) => (
                    <TableRow key={k}>
                      <TableCell className="text-xs font-medium">{k}</TableCell>
                      <TableCell className="text-xs text-right">
                        {fiscal.por_status[k].notas}
                      </TableCell>
                      <TableCell className="text-xs text-right tabular-nums">
                        {money(fiscal.por_status[k].valor)}
                      </TableCell>
                    </TableRow>
                  ))}
                  {Object.keys(fiscal?.por_status || {}).length === 0 && (
                    <TableRow>
                      <TableCell colSpan={3} className="text-xs text-center text-slate-500 py-6">
                        Nenhuma nota no mês.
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
