import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Search,
  Eye,
  RefreshCw,
  AlertTriangle,
  XCircle,
  Clock,
  User as UserIcon,
  ShoppingBag,
  ExternalLink,
  Ban,
  CheckCircle2,
  Calendar,
} from 'lucide-react'
import { getOrders, getOrderItems, cancelOrder } from '@/services/ordersService'
import { printOrderPdf } from '@/services/orderPdfService'
import pb from '@/lib/pocketbase/client'
import { Order, OrderItem, OrderCommercialStatus, OrderFinancialStatus } from '@/types/crm'
import { formatCurrency } from '@/lib/whatsapp'
import { useRealtime } from '@/hooks/use-realtime'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'

export default function OrderList() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const [orders, setOrders] = useState<Order[]>([])
  const [search, setSearch] = useState(searchParams.get('search') || '')
  const [commercialFilter, setCommercialFilter] = useState<string>('todos')
  const [financialFilter, setFinancialFilter] = useState<string>('todos')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Modal de Detalhes do Pedido
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [orderItems, setOrderItems] = useState<OrderItem[]>([])
  const [loadingItems, setLoadingItems] = useState(false)
  const [detailModalOpen, setDetailModalOpen] = useState(false)

  // Modal de Cancelamento de Pedido
  const [orderToCancel, setOrderToCancel] = useState<Order | null>(null)
  const [canceling, setCanceling] = useState(false)

  // FATURAR (regra dele 05/12): pode reservar com estoque 0, mas a venda só
  // efetiva com quantidade DISPONÍVEL. Se faltar, o erro diz qual peça falta.
  const [faturando, setFaturando] = useState(false)
  const [faltaEstoque, setFaltaEstoque] = useState<
    { sku: string; nome: string; pedido: number; disponivel: number }[] | null
  >(null)

  // MODAL DE FATURAR (pedido 05/12): faturar direto na lista, sem abrir a OS.
  // Escolhe forma de pagamento e nota/sem nota, e só fatura com pagamento.
  const [faturarModal, setFaturarModal] = useState(false)
  const [faturarOrder, setFaturarOrder] = useState<Order | null>(null)
  const [faturarPagamento, setFaturarPagamento] = useState('')
  const [faturarParcelas, setFaturarParcelas] = useState<number>(0)
  const [faturarNota, setFaturarNota] = useState<'nota' | 'sem_nota' | ''>('')
  const [faturarErro, setFaturarErro] = useState<string | null>(null)

  const loadData = async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await getOrders()
      setOrders(data)
    } catch (e: any) {
      console.error('Erro ao carregar pedidos:', e)
      setLoadError(e?.message || 'Falha ao comunicar com o servidor.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [])

  useRealtime('orders', () => {
    loadData()
  })

  const openOrderDetail = async (order: Order) => {
    setSelectedOrder(order)
    setDetailModalOpen(true)
    setLoadingItems(true)
    try {
      const items = await getOrderItems(order.id)
      setOrderItems(items)
    } catch (err: any) {
      console.error('Erro ao carregar itens do pedido:', err)
      toast({ title: 'Erro ao carregar itens do pedido', variant: 'destructive' })
      setOrderItems([])
    } finally {
      setLoadingItems(false)
    }
  }

  // Abre o modal de faturamento já preenchido com o que veio do orçamento.
  const abrirFaturar = (order: Order) => {
    setFaturarOrder(order)
    setFaturarPagamento(order.payment_method || '')
    setFaturarParcelas(Number(order.installments) || 0)
    setFaturarNota(
      order.invoice_mode === 'nota' || order.invoice_mode === 'sem_nota' ? order.invoice_mode : '',
    )
    setFaturarErro(null)
    setFaltaEstoque(null)
    setFaturarModal(true)
  }

  const confirmarFaturar = async () => {
    if (!faturarOrder) return
    // Sem forma de pagamento, não fatura: avisa em vez de fechar às cegas.
    if (!faturarPagamento) {
      setFaturarErro('Escolha a forma de pagamento antes de faturar.')
      return
    }
    await handleFaturar(faturarOrder, {
      payment_method: faturarPagamento,
      installments: faturarParcelas,
      invoice_mode: faturarNota || undefined,
    })
  }

  const handleFaturar = async (
    order: Order,
    extra?: { payment_method?: string; installments?: number; invoice_mode?: string },
  ) => {
    setFaturando(true)
    setFaltaEstoque(null)
    setFaturarErro(null)
    try {
      const res = await pb.send<{
        success: boolean
        order?: Order
        message?: string
        error?: string
        detalhes?: string[]
        faltando?: { sku: string; nome: string; pedido: number; disponivel: number }[]
      }>('/backend/v1/orders/faturar', {
        method: 'POST',
        body: {
          order_id: order.id,
          payment_method: (extra && extra.payment_method) || order.payment_method || undefined,
          installments:
            extra && extra.installments !== undefined
              ? extra.installments
              : order.installments || undefined,
          invoice_mode: (extra && extra.invoice_mode) || order.invoice_mode || undefined,
        },
      })
      if (res.success) {
        toast({
          title: 'Venda efetivada',
          description: res.message || 'Estoque baixado.',
        })
        setDetailModalOpen(false)
        setFaturarModal(false)
        setFaturarOrder(null)
        await loadData()
      } else {
        setFaltaEstoque(res.faltando || [])
        setFaturarErro(res.error || 'Falta estoque disponível.')
        toast({
          title: 'Não deu para faturar',
          description: res.error || 'Falta estoque.',
          variant: 'destructive',
        })
      }
    } catch (err: any) {
      const dados = err?.data || err?.response || {}
      if (Array.isArray(dados?.faltando)) {
        setFaltaEstoque(dados.faltando)
      }
      setFaturarErro((dados && dados.error) || err?.message || 'Não deu para faturar.')
      toast({
        title: 'Não deu para faturar',
        description:
          (dados && dados.error) || err?.message || 'Falta estoque disponível para esta venda.',
        variant: 'destructive',
      })
    } finally {
      setFaturando(false)
    }
  }

  const handleConfirmCancel = async () => {
    if (!orderToCancel) return
    setCanceling(true)
    try {
      const res = await cancelOrder(orderToCancel.id)
      if (res.success) {
        toast({
          title: res.idempotent ? 'Pedido já cancelado' : 'Pedido cancelado com sucesso!',
          description: 'As reservas de estoque foram liberadas sem alterar o estoque físico.',
        })
        setOrderToCancel(null)
        if (selectedOrder && selectedOrder.id === orderToCancel.id) {
          setDetailModalOpen(false)
        }
        await loadData()
      } else {
        toast({
          title: 'Erro ao cancelar pedido',
          description: res.error || 'Falha na operação.',
          variant: 'destructive',
        })
      }
    } catch (err: any) {
      toast({
        title: 'Erro inesperado',
        description: err.message || 'Falha ao processar cancelamento.',
        variant: 'destructive',
      })
    } finally {
      setCanceling(false)
    }
  }

  const filteredOrders = orders.filter((order) => {
    const term = search.trim().toLowerCase()
    const matchesSearch =
      !term ||
      order.code?.toLowerCase().includes(term) ||
      order.client_name?.toLowerCase().includes(term) ||
      order.expand?.responsible?.name?.toLowerCase().includes(term)

    const matchesCommercial =
      commercialFilter === 'todos' || order.commercial_status === commercialFilter
    const matchesFinancial =
      financialFilter === 'todos' || order.financial_status === financialFilter

    return matchesSearch && matchesCommercial && matchesFinancial
  })

  const getFinancialBadge = (status: OrderFinancialStatus) => {
    if (status === 'pago')
      return (
        <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-semibold">
          <CheckCircle2 className="h-3 w-3 mr-1" /> Pago
        </Badge>
      )
    return (
      <Badge className="bg-amber-100 text-amber-800 border-amber-300 font-semibold">
        <Clock className="h-3 w-3 mr-1" /> Pendente
      </Badge>
    )
  }

  const getCommercialBadge = (status: OrderCommercialStatus) => {
    if (status === 'cancelado')
      return (
        <Badge className="bg-rose-100 text-rose-800 border-rose-300 font-semibold">
          <XCircle className="h-3 w-3 mr-1" /> Cancelado
        </Badge>
      )
    if (status === 'faturado' || status === 'entregue')
      return (
        <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-semibold">
          <CheckCircle2 className="h-3 w-3 mr-1" /> Faturado
        </Badge>
      )
    if (status === 'pronto')
      return (
        <Badge className="bg-blue-100 text-blue-800 border-blue-300 font-semibold">
          <CheckCircle2 className="h-3 w-3 mr-1" /> Pronto
        </Badge>
      )
    if (status === 'em_andamento')
      return (
        <Badge className="bg-violet-100 text-violet-800 border-violet-300 font-semibold">
          <Clock className="h-3 w-3 mr-1" /> Em andamento
        </Badge>
      )
    return (
      <Badge className="bg-slate-100 text-slate-700 border-slate-300 font-semibold">
        <ShoppingBag className="h-3 w-3 mr-1" /> Aberto
      </Badge>
    )
  }

  return (
    <div className="p-6 max-w-[1600px] mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Ordens de Serviço</h1>
          <p className="text-sm text-slate-500">
            OS abertas pelo orçamento aprovado. Reservar pode com estoque zero; faturar só com
            quantidade disponível.
          </p>
        </div>
        <div className="flex gap-2">
          <Button onClick={() => loadData()} variant="outline" size="sm">
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Atualizar
          </Button>
          <Button onClick={() => navigate('/orcamentos')} variant="outline" size="sm">
            Ver Orçamentos
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3 items-center bg-white border border-slate-200 rounded-xl p-3">
        <div className="relative flex-1 min-w-[280px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            placeholder="Buscar por código, cliente ou responsável..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={commercialFilter} onValueChange={setCommercialFilter}>
          <SelectTrigger className="w-[190px]">
            <SelectValue placeholder="Comercial" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Todos Comerciais</SelectItem>
            <SelectItem value="aberto">Aberto</SelectItem>
            <SelectItem value="em_andamento">Em andamento</SelectItem>
            <SelectItem value="pronto">Pronto</SelectItem>
            <SelectItem value="faturado">Faturado</SelectItem>
            <SelectItem value="entregue">Entregue</SelectItem>
            <SelectItem value="cancelado">Cancelado</SelectItem>
          </SelectContent>
        </Select>
        <Select value={financialFilter} onValueChange={setFinancialFilter}>
          <SelectTrigger className="w-[190px]">
            <SelectValue placeholder="Financeiro" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="todos">Todos Financeiros</SelectItem>
            <SelectItem value="pendente">Pendente</SelectItem>
            <SelectItem value="pago">Pago</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="p-10 text-center text-slate-500">Carregando...</div>
      ) : loadError ? (
        <div className="p-10 text-center space-y-2">
          <AlertTriangle className="h-8 w-8 text-rose-500 mx-auto" />
          <p className="text-sm text-rose-700">{loadError}</p>
          <Button onClick={() => loadData()} variant="outline" size="sm">
            Tentar novamente
          </Button>
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="p-12 text-center space-y-2 bg-white border border-slate-200 rounded-xl">
          <ShoppingBag className="h-10 w-10 text-slate-300 mx-auto" />
          <p className="text-slate-700 font-medium">Nenhuma OS encontrada</p>
          <p className="text-sm text-slate-500">Aprove um orçamento para abrir a primeira OS.</p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr className="text-left text-xs uppercase tracking-wide text-slate-500">
                <th className="p-3.5 font-semibold">Código</th>
                <th className="p-3.5 font-semibold">Cliente</th>
                <th className="p-3.5 font-semibold">Prazo</th>
                <th className="p-3.5 font-semibold">Responsável</th>
                <th className="p-3.5 font-semibold">Total</th>
                <th className="p-3.5 font-semibold">Financeiro</th>
                <th className="p-3.5 font-semibold">Comercial</th>
                <th className="p-3.5 font-semibold text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredOrders.map((order) => (
                <tr key={order.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="p-3.5 font-bold font-mono text-blue-700">{order.code}</td>
                  <td className="p-3.5 font-semibold text-slate-800">{order.client_name}</td>
                  <td className="p-3.5 text-xs text-slate-600">
                    {order.promised_delivery_date ? (
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="h-3.5 w-3.5 text-slate-400" />
                        {new Date(order.promised_delivery_date).toLocaleDateString('pt-BR')}
                      </span>
                    ) : (
                      <span className="text-slate-400 italic">Não informado</span>
                    )}
                  </td>
                  <td className="p-3.5 text-xs text-slate-600">
                    {order.expand?.responsible?.name || (
                      <span className="text-slate-400 italic">Não atribuído</span>
                    )}
                  </td>
                  <td className="p-3.5 font-bold text-slate-900">
                    {formatCurrency(order.total || 0)}
                  </td>
                  <td className="p-3.5">{getFinancialBadge(order.financial_status)}</td>
                  <td className="p-3.5">{getCommercialBadge(order.commercial_status)}</td>
                  <td className="p-3.5 text-right space-x-1 whitespace-nowrap">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => openOrderDetail(order)}
                      className="text-xs h-8"
                    >
                      <Eye className="h-3.5 w-3.5 mr-1" /> Detalhes
                    </Button>
                    {/* FATURAR direto na lista (pedido 05/12): sem abrir a OS. */}
                    {order.commercial_status !== 'cancelado' &&
                      order.commercial_status !== 'faturado' &&
                      order.commercial_status !== 'entregue' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => abrirFaturar(order)}
                          className="text-xs h-8 text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 font-semibold"
                          title="Faturar esta OS agora"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Faturar
                        </Button>
                      )}
                    {order.commercial_status !== 'cancelado' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setOrderToCancel(order)}
                        className="text-xs h-8 text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                        title="Cancelar pedido e liberar reservas"
                      >
                        <Ban className="h-3.5 w-3.5 mr-1" /> Cancelar
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ================= MODAL DE DETALHES ================= */}
      <Dialog open={detailModalOpen} onOpenChange={setDetailModalOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShoppingBag className="h-5 w-5 text-emerald-600" />
              {selectedOrder?.code}
            </DialogTitle>
            <DialogDescription>
              {selectedOrder?.client_name}
              {selectedOrder?.vehicle ? ` — ${selectedOrder.vehicle}` : ''}
            </DialogDescription>
          </DialogHeader>

          {selectedOrder && (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2 text-xs">
                {getFinancialBadge(selectedOrder.financial_status)}
                {getCommercialBadge(selectedOrder.commercial_status)}
                {selectedOrder.invoice_mode && (
                  <Badge className="bg-slate-100 text-slate-700 border-slate-300">
                    {selectedOrder.invoice_mode === 'nota' ? 'Com nota' : 'Sem nota'}
                  </Badge>
                )}
                {selectedOrder.payment_method && (
                  <Badge className="bg-slate-100 text-slate-700 border-slate-300">
                    {selectedOrder.payment_method}
                    {selectedOrder.installments ? ` ${selectedOrder.installments}x` : ''}
                  </Badge>
                )}
              </div>

              {loadingItems ? (
                <p className="text-sm text-slate-500">Carregando itens...</p>
              ) : (
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="p-2.5 text-left">Item</th>
                      <th className="p-2.5 text-center">Qtd</th>
                      <th className="p-2.5 text-center">Reservado</th>
                      <th className="p-2.5 text-right">Valor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {orderItems.map((it) => (
                      <tr key={it.id}>
                        <td className="p-2.5">
                          <span className="font-mono text-xs text-slate-500">
                            {it.sku || (it.item_type === 'servico' ? 'SERVIÇO' : '—')}
                          </span>
                          <div className="text-slate-800">{it.name}</div>
                        </td>
                        <td className="p-2.5 text-center">{it.quantity_ordered}</td>
                        <td className="p-2.5 text-center">{it.quantity_reserved}</td>
                        <td className="p-2.5 text-right">{formatCurrency(it.line_total || 0)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {selectedOrder.notes && (
                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-sm text-slate-700">
                  <p className="text-xs uppercase text-slate-400 mb-1">Observação</p>
                  {selectedOrder.notes}
                </div>
              )}
            </div>
          )}

          {faltaEstoque && faltaEstoque.length > 0 && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900">
              <p className="font-semibold mb-1">Não dá para faturar: falta estoque.</p>
              <ul className="list-disc pl-5 space-y-0.5">
                {faltaEstoque.map((f, i) => (
                  <li key={i}>
                    {f.sku ? <strong>{f.sku}</strong> : null} {f.nome}: precisa {f.pedido}, tem{' '}
                    {f.disponivel}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <DialogFooter className="gap-2 flex-wrap">
            {selectedOrder && selectedOrder.commercial_status !== 'cancelado' && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => setOrderToCancel(selectedOrder)}
                className="mr-auto text-xs"
              >
                <Ban className="h-3.5 w-3.5 mr-1" /> Cancelar OS
              </Button>
            )}

            {selectedOrder && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  printOrderPdf({
                    order: selectedOrder,
                    items: orderItems,
                  })
                }
                className="text-xs"
              >
                Imprimir OS (via produção)
              </Button>
            )}

            {selectedOrder &&
              selectedOrder.commercial_status !== 'cancelado' &&
              selectedOrder.commercial_status !== 'faturado' &&
              selectedOrder.commercial_status !== 'entregue' && (
                <Button
                  type="button"
                  size="sm"
                  disabled={faturando}
                  onClick={() => {
                    setDetailModalOpen(false)
                    abrirFaturar(selectedOrder)
                  }}
                  className="bg-emerald-600 hover:bg-emerald-700 text-xs"
                >
                  {faturando ? 'Faturando...' : 'Faturar'}
                </Button>
              )}

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDetailModalOpen(false)}
            >
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL DE FATURAR =================
          Pedido 05/12: faturar direto na lista, escolhendo a forma de pagamento
          e se é com nota ou sem nota. Sem forma de pagamento, não fatura. */}
      <Dialog open={faturarModal} onOpenChange={setFaturarModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Faturar {faturarOrder?.code || 'OS'}</DialogTitle>
            <DialogDescription>
              {faturarOrder?.client_name} — é aqui que a venda fecha: o estoque baixa e a OS vira
              faturada. A forma de pagamento pode ser trocada agora.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">Forma de pagamento *</Label>
              <Select
                value={faturarPagamento || 'nao_informado'}
                onValueChange={(v) => {
                  setFaturarPagamento(v === 'nao_informado' ? '' : v)
                  if (v !== 'credito_parcelado') setFaturarParcelas(0)
                  setFaturarErro(null)
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Escolher..." />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="nao_informado">Escolher...</SelectItem>
                  <SelectItem value="pix">Pix</SelectItem>
                  <SelectItem value="dinheiro">Dinheiro</SelectItem>
                  <SelectItem value="debito">Cartão de débito</SelectItem>
                  <SelectItem value="credito">Cartão de crédito</SelectItem>
                  <SelectItem value="credito_parcelado">Crédito parcelado</SelectItem>
                  <SelectItem value="boleto">Boleto</SelectItem>
                  <SelectItem value="transferencia">Transferência</SelectItem>
                  <SelectItem value="outros">Outros</SelectItem>
                </SelectContent>
              </Select>
              {faturarPagamento === 'credito_parcelado' && (
                <div className="flex items-center gap-2 pt-1">
                  <span className="text-sm text-slate-600">Parcelas:</span>
                  <Input
                    type="number"
                    min={2}
                    max={4}
                    value={faturarParcelas || ''}
                    onChange={(e) => setFaturarParcelas(parseInt(e.target.value, 10) || 0)}
                    className="w-20"
                  />
                  <span className="text-xs text-slate-500">até 4x sem juros</span>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">Documento fiscal</Label>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant={faturarNota === 'sem_nota' ? 'default' : 'outline'}
                  onClick={() => setFaturarNota('sem_nota')}
                  className="flex-1"
                >
                  Sem nota
                </Button>
                <Button
                  type="button"
                  variant={faturarNota === 'nota' ? 'default' : 'outline'}
                  onClick={() => setFaturarNota('nota')}
                  className="flex-1"
                >
                  Com nota
                </Button>
              </div>
              <p className="text-xs text-slate-500">
                Vem marcado do orçamento. Sem nota ainda gera título e baixa estoque.
              </p>
            </div>

            {faturarErro && (
              <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900">
                {faturarErro}
              </div>
            )}

            {faltaEstoque && faltaEstoque.length > 0 && (
              <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-900">
                <p className="font-semibold mb-1">Falta estoque para faturar:</p>
                <ul className="list-disc pl-5 space-y-0.5">
                  {faltaEstoque.map((f, i) => (
                    <li key={i}>
                      {f.sku ? <strong>{f.sku}</strong> : null} {f.nome}: precisa {f.pedido}, tem{' '}
                      {f.disponivel}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setFaturarModal(false)}
              disabled={faturando}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={confirmarFaturar}
              disabled={faturando || !faturarPagamento}
              className="bg-emerald-600 hover:bg-emerald-700"
            >
              {faturando ? 'Faturando...' : 'OK, faturar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL DE CANCELAMENTO ================= */}
      <Dialog open={!!orderToCancel} onOpenChange={(open) => !open && setOrderToCancel(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700">
              <AlertTriangle className="h-5 w-5" /> Cancelar {orderToCancel?.code}?
            </DialogTitle>
            <DialogDescription>
              As reservas de estoque deste pedido serão liberadas. O estoque físico não muda.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setOrderToCancel(null)}
              disabled={canceling}
            >
              Não, manter
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={handleConfirmCancel}
              disabled={canceling}
            >
              {canceling ? 'Cancelando...' : 'Sim, cancelar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
