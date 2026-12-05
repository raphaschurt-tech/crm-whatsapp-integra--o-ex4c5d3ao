import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Search,
  Eye,
  RefreshCw,
  AlertTriangle,
  XCircle,
  Clock,
  ShoppingBag,
  Ban,
  CheckCircle2,
  Calendar,
  Undo2,
  QrCode,
  Copy,
  Send,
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

type FiscalDoc = 'romaneio' | 'nfse' | 'nfe'

export default function OrderList() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const [orders, setOrders] = useState<Order[]>([])
  const [search, setSearch] = useState(searchParams.get('search') || '')
  const [commercialFilter, setCommercialFilter] = useState<string>('todos')
  const [financialFilter, setFinancialFilter] = useState<string>('todos')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Detalhes
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [orderItems, setOrderItems] = useState<OrderItem[]>([])
  const [loadingItems, setLoadingItems] = useState(false)
  const [detailModalOpen, setDetailModalOpen] = useState(false)

  // Cancelar a OS (a OS toda: devolve ao estoque sem reserva)
  const [orderToCancel, setOrderToCancel] = useState<Order | null>(null)
  const [canceling, setCanceling] = useState(false)

  // Faturar
  const [faturando, setFaturando] = useState(false)
  const [faltaEstoque, setFaltaEstoque] = useState<
    { sku: string; nome: string; pedido: number; disponivel: number }[] | null
  >(null)

  const [faturarModal, setFaturarModal] = useState(false)
  const [faturarOrder, setFaturarOrder] = useState<Order | null>(null)
  const [faturarPagamento, setFaturarPagamento] = useState('')
  const [faturarParcelas, setFaturarParcelas] = useState<number>(0)
  const [faturarErro, setFaturarErro] = useState<string | null>(null)
  const [clienteAceitaBoleto, setClienteAceitaBoleto] = useState<boolean | null>(null)
  const [taxaCartao, setTaxaCartao] = useState<string>('')
  const [enviarPixAoFaturar, setEnviarPixAoFaturar] = useState(true)

  // ESCOLHA FISCAL (desenho de 03/12): romaneio | nfse | nfe.
  // Estoque e financeiro são iguais nas três; só muda o documento.
  const [faturarFiscal, setFaturarFiscal] = useState<FiscalDoc>('romaneio')

  // Cancelar o faturamento (a OS continua; a peça volta para reserva)
  const [cancelarFatModal, setCancelarFatModal] = useState(false)
  const [cancelarFatOrder, setCancelarFatOrder] = useState<Order | null>(null)
  const [cancelarFatMotivo, setCancelarFatMotivo] = useState('')
  const [cancelandoFat, setCancelandoFat] = useState(false)

  // Pix
  const [pixModal, setPixModal] = useState(false)
  const [pixOrder, setPixOrder] = useState<Order | null>(null)
  const [pixCode, setPixCode] = useState('')
  const [pixMsg, setPixMsg] = useState('')
  const [pixGerando, setPixGerando] = useState(false)

  const loadData = async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await getOrders()
      setOrders(data)
    } catch (e: any) {
      console.error('Erro ao carregar ordens:', e)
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
      toast({ title: 'Erro ao carregar itens da OS', variant: 'destructive' })
      setOrderItems([])
    } finally {
      setLoadingItems(false)
    }
  }

  // ---------------------------------------------------------------- FATURAR
  const abrirFaturar = async (order: Order) => {
    setFaturarOrder(order)
    setFaturarPagamento(order.payment_method || '')
    setFaturarParcelas(Number(order.installments) || 0)
    setFaturarErro(null)
    setFaltaEstoque(null)
    setTaxaCartao(String((order as any).card_fee_percent || ''))
    setEnviarPixAoFaturar(true)
    // Herda a escolha fiscal já gravada na OS; se não houver, começa no romaneio.
    const fd = (order as any).fiscal_document
    setFaturarFiscal(fd === 'nfse' || fd === 'nfe' ? fd : 'romaneio')
    setFaturarModal(true)

    // Boleto não é para todo cliente — confiro no cadastro.
    setClienteAceitaBoleto(null)
    const cid = (order as any).customer_id
    if (!cid) {
      setClienteAceitaBoleto(false)
      return
    }
    try {
      const c = await pb.collection('customers').getOne(cid)
      setClienteAceitaBoleto(Boolean((c as any).allows_boleto))
    } catch {
      setClienteAceitaBoleto(false)
    }
  }

  const liquidoPrevisto = () => {
    const total = Number(faturarOrder?.total || 0)
    const pct = Number(taxaCartao || 0)
    if (!pct) return total
    return total - (total * pct) / 100
  }

  const confirmarFaturar = async () => {
    if (!faturarOrder) return
    if (!faturarPagamento) {
      setFaturarErro('Escolha a forma de pagamento antes de faturar.')
      return
    }
    if (faturarPagamento === 'boleto' && !clienteAceitaBoleto) {
      setFaturarErro(
        'Este cliente não está liberado para boleto. Libere no cadastro do cliente ou fature de outra forma.',
      )
      return
    }
    await handleFaturar(faturarOrder, {
      payment_method: faturarPagamento,
      installments: faturarParcelas,
      invoice_mode: faturarFiscal === 'romaneio' ? 'sem_nota' : 'nota',
      card_fee_percent: Number(taxaCartao || 0),
      fiscal_document: faturarFiscal,
    })
  }

  const handleFaturar = async (
    order: Order,
    extra?: {
      payment_method?: string
      installments?: number
      invoice_mode?: string
      card_fee_percent?: number
      fiscal_document?: string
    },
  ) => {
    setFaturando(true)
    setFaltaEstoque(null)
    setFaturarErro(null)
    try {
      const res = await pb.send<any>('/backend/v1/orders/faturar', {
        method: 'POST',
        body: {
          order_id: order.id,
          payment_method: extra?.payment_method || order.payment_method || undefined,
          installments:
            extra?.installments !== undefined
              ? extra.installments
              : order.installments || undefined,
          invoice_mode: extra?.invoice_mode || order.invoice_mode || undefined,
          card_fee_percent: extra?.card_fee_percent || 0,
          fiscal_document: extra?.fiscal_document || undefined,
        },
      })
      if (res.success) {
        toast({ title: 'Venda efetivada', description: res.message || 'Estoque baixado.' })
        const metodo = extra?.payment_method || order.payment_method
        setDetailModalOpen(false)
        setFaturarModal(false)
        setFaturarOrder(null)
        await loadData()
        // Pix: ele quer que o cliente já receba o código.
        if (metodo === 'pix' && enviarPixAoFaturar) {
          await gerarPix(order, true)
        }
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
      if (Array.isArray(dados?.faltando)) setFaltaEstoque(dados.faltando)
      const msg = (dados && dados.error) || err?.message || 'Não deu para faturar.'
      setFaturarErro(msg)
      toast({ title: 'Não deu para faturar', description: msg, variant: 'destructive' })
    } finally {
      setFaturando(false)
    }
  }

  // ------------------------------------------------- CANCELAR FATURAMENTO
  const abrirCancelarFaturamento = (order: Order) => {
    setCancelarFatOrder(order)
    setCancelarFatMotivo('')
    setCancelarFatModal(true)
  }

  const confirmarCancelarFaturamento = async () => {
    if (!cancelarFatOrder) return
    setCancelandoFat(true)
    try {
      const res = await pb.send<any>('/backend/v1/orders/cancelar-faturamento', {
        method: 'POST',
        body: { order_id: cancelarFatOrder.id, reason: cancelarFatMotivo },
      })
      if (res.success) {
        toast({
          title: 'Faturamento cancelado',
          description: res.message || 'As peças voltaram para reserva.',
        })
        setCancelarFatModal(false)
        setCancelarFatOrder(null)
        setDetailModalOpen(false)
        await loadData()
      } else {
        toast({
          title: 'Não deu para cancelar o faturamento',
          description: res.error || 'Falha na operação.',
          variant: 'destructive',
        })
      }
    } catch (err: any) {
      const dados = err?.data || {}
      toast({
        title: 'Não deu para cancelar o faturamento',
        description: dados?.error || err?.message || 'Falha na operação.',
        variant: 'destructive',
      })
    } finally {
      setCancelandoFat(false)
    }
  }

  // -------------------------------------------------------------- CANCELAR OS
  const handleConfirmCancel = async () => {
    if (!orderToCancel) return
    setCanceling(true)
    try {
      const res = await cancelOrder(orderToCancel.id)
      if (res.success) {
        toast({
          title: res.idempotent ? 'OS já cancelada' : 'OS cancelada',
          description: 'As peças voltaram ao estoque sem reserva.',
        })
        setOrderToCancel(null)
        if (selectedOrder && selectedOrder.id === orderToCancel.id) setDetailModalOpen(false)
        await loadData()
      } else {
        toast({
          title: 'Erro ao cancelar a OS',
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

  // ------------------------------------------------------------------- PIX
  const gerarPix = async (order: Order, enviar: boolean) => {
    setPixOrder(order)
    setPixGerando(true)
    setPixModal(true)
    setPixMsg('')
    setPixCode('')
    try {
      const res = await pb.send<any>('/backend/v1/orders/enviar-pix', {
        method: 'POST',
        body: { order_id: order.id, send_whatsapp: enviar },
      })
      if (res.ok) {
        setPixCode(res.pix || '')
        setPixMsg(res.message || '')
        if (enviar && res.enviado) {
          toast({ title: 'Pix enviado', description: 'O cliente recebeu o código no WhatsApp.' })
        } else if (enviar && !res.enviado) {
          toast({
            title: 'Pix gerado, mas não foi enviado',
            description: res.erro_envio || 'Copie o código e envie manualmente.',
            variant: 'destructive',
          })
        }
        await loadData()
      } else {
        setPixMsg(res.error || 'Não deu para gerar o Pix.')
      }
    } catch (err: any) {
      const dados = err?.data || {}
      setPixMsg(dados?.error || err?.message || 'Não deu para gerar o Pix.')
    } finally {
      setPixGerando(false)
    }
  }

  const copiarPix = async () => {
    try {
      await navigator.clipboard.writeText(pixCode)
      toast({ title: 'Código Pix copiado' })
    } catch {
      toast({ title: 'Não deu para copiar', variant: 'destructive' })
    }
  }

  const filteredOrders = orders.filter((order) => {
    const term = search.trim().toLowerCase()
    const matchesSearch =
      !term ||
      order.code?.toLowerCase().includes(term) ||
      order.client_name?.toLowerCase().includes(term)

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

  const estaFaturada = (o: Order) =>
    o.commercial_status === 'faturado' || o.commercial_status === 'entregue'

  return (
    <div className="p-6 max-w-[1600px] mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Ordens de Serviço</h1>
          <p className="text-sm text-slate-500">
            Reservar pode com estoque zero; faturar só com quantidade disponível. Cancelar o
            faturamento volta para reserva; cancelar a OS devolve ao estoque.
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
            placeholder="Buscar por código ou cliente..."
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
                      <span className="text-slate-400 italic">—</span>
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

                    {/* PIX — botão pequeno para mandar o código ao cliente */}
                    {order.commercial_status !== 'cancelado' && !estaFaturada(order) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => gerarPix(order, true)}
                        className="text-xs h-8 text-sky-700 hover:text-sky-800 hover:bg-sky-50"
                        title="Enviar o código Pix ao cliente"
                      >
                        <QrCode className="h-3.5 w-3.5 mr-1" /> Pix
                      </Button>
                    )}

                    {/* FATURAR — só se não está faturada nem cancelada */}
                    {order.commercial_status !== 'cancelado' && !estaFaturada(order) && (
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

                    {/* CANCELAR FATURAMENTO — a OS continua, volta para reserva */}
                    {estaFaturada(order) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => abrirCancelarFaturamento(order)}
                        className="text-xs h-8 text-amber-700 hover:text-amber-800 hover:bg-amber-50"
                        title="Cancelar só o faturamento (a OS continua e as peças voltam para reserva)"
                      >
                        <Undo2 className="h-3.5 w-3.5 mr-1" /> Cancelar faturamento
                      </Button>
                    )}

                    {/* CANCELAR A OS — devolve ao estoque sem reserva */}
                    {order.commercial_status !== 'cancelado' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setOrderToCancel(order)}
                        className="text-xs h-8 text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                        title="Cancelar a OS inteira e devolver as peças ao estoque"
                      >
                        <Ban className="h-3.5 w-3.5 mr-1" /> Cancelar OS
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ================= DETALHES ================= */}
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
                {(selectedOrder as any).fiscal_document && (
                  <Badge className="bg-indigo-100 text-indigo-800 border-indigo-300">
                    {(selectedOrder as any).fiscal_document === 'romaneio'
                      ? 'Romaneio (sem nota)'
                      : (selectedOrder as any).fiscal_document === 'nfse'
                        ? 'NFS-e'
                        : 'NF-e'}
                    {(selectedOrder as any).fiscal_status === 'pendente_dados'
                      ? ' — dados fiscais pendentes'
                      : ''}
                  </Badge>
                )}
                {selectedOrder.payment_method && (
                  <Badge className="bg-slate-100 text-slate-700 border-slate-300">
                    {selectedOrder.payment_method}
                    {selectedOrder.installments ? ` ${selectedOrder.installments}x` : ''}
                  </Badge>
                )}
                {(selectedOrder as any).net_amount ? (
                  <Badge className="bg-sky-100 text-sky-800 border-sky-300">
                    Cai na conta: {formatCurrency((selectedOrder as any).net_amount)}
                  </Badge>
                ) : null}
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
                      <th className="p-2.5 text-center">Faturado</th>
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
                          {(it as any).replaced_part && (
                            <div className="text-xs text-slate-500">
                              Substituído: {(it as any).replaced_part}
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 text-center">{it.quantity_ordered}</td>
                        <td className="p-2.5 text-center">{it.quantity_reserved}</td>
                        <td className="p-2.5 text-center">{(it as any).quantity_fulfilled || 0}</td>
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

          <DialogFooter className="gap-2 flex-wrap">
            {selectedOrder && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => printOrderPdf({ order: selectedOrder, items: orderItems })}
                className="text-xs"
              >
                Imprimir OS (via produção)
              </Button>
            )}

            {selectedOrder &&
              selectedOrder.commercial_status !== 'cancelado' &&
              !estaFaturada(selectedOrder) && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => gerarPix(selectedOrder, true)}
                    className="text-xs text-sky-700"
                  >
                    <QrCode className="h-3.5 w-3.5 mr-1" /> Enviar Pix
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setDetailModalOpen(false)
                      abrirFaturar(selectedOrder)
                    }}
                    className="bg-emerald-600 hover:bg-emerald-700 text-xs"
                  >
                    Faturar
                  </Button>
                </>
              )}

            {selectedOrder && estaFaturada(selectedOrder) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setDetailModalOpen(false)
                  abrirCancelarFaturamento(selectedOrder)
                }}
                className="text-xs text-amber-700"
              >
                <Undo2 className="h-3.5 w-3.5 mr-1" /> Cancelar faturamento
              </Button>
            )}

            {selectedOrder && selectedOrder.commercial_status !== 'cancelado' && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => setOrderToCancel(selectedOrder)}
                className="text-xs"
              >
                <Ban className="h-3.5 w-3.5 mr-1" /> Cancelar OS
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

      {/* ================= FATURAR ================= */}
      <Dialog open={faturarModal} onOpenChange={setFaturarModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Faturar {faturarOrder?.code || 'OS'}</DialogTitle>
            <DialogDescription>
              {faturarOrder?.client_name} — aqui a venda fecha: baixa o estoque e nasce o título a
              receber. Pode trocar o pagamento agora.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">Forma de pagamento *</Label>
              <Select
                value={faturarPagamento || 'nao_informado'}
                onValueChange={(v) => {
                  setFaturarPagamento(v === 'nao_informado' ? '' : v)
                  if (v !== 'credito_parcelado' && v !== 'boleto') setFaturarParcelas(0)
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
                  <SelectItem value="boleto" disabled={clienteAceitaBoleto === false}>
                    Boleto {clienteAceitaBoleto === false ? '(cliente não liberado)' : ''}
                  </SelectItem>
                  <SelectItem value="transferencia">Transferência</SelectItem>
                  <SelectItem value="outros">Outros</SelectItem>
                </SelectContent>
              </Select>
              {clienteAceitaBoleto === false && (
                <p className="text-xs text-amber-700">
                  Boleto só para cliente liberado. Libere no cadastro do cliente.
                </p>
              )}
            </div>

            {(faturarPagamento === 'credito_parcelado' || faturarPagamento === 'boleto') && (
              <div className="flex items-center gap-2">
                <Label className="text-sm">Parcelas:</Label>
                <Input
                  type="number"
                  min={1}
                  max={12}
                  value={faturarParcelas || ''}
                  onChange={(e) => setFaturarParcelas(parseInt(e.target.value, 10) || 0)}
                  className="w-20"
                />
              </div>
            )}

            {/* CUSTO DA MAQUININHA — o que cai na conta, base da conciliação */}
            {(faturarPagamento === 'debito' ||
              faturarPagamento === 'credito' ||
              faturarPagamento === 'credito_parcelado') && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                <Label className="text-sm font-semibold">Taxa da maquininha (%)</Label>
                <Input
                  type="number"
                  step="0.01"
                  min={0}
                  placeholder="ex.: 3,19"
                  value={taxaCartao}
                  onChange={(e) => setTaxaCartao(e.target.value)}
                  className="w-32 bg-white"
                />
                <p className="text-xs text-slate-600">
                  Cai na conta: <strong>{formatCurrency(liquidoPrevisto())}</strong> de{' '}
                  {formatCurrency(Number(faturarOrder?.total || 0))}. É esse valor que a conciliação
                  vai procurar no extrato.
                </p>
              </div>
            )}

            {/* ESCOLHA FISCAL (desenho 03/12): as três opções fazem o MESMO
                estoque e o MESMO financeiro. Só muda o documento que sai. */}
            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">Documento</Label>
              <div className="grid grid-cols-3 gap-2">
                <Button
                  type="button"
                  variant={faturarFiscal === 'romaneio' ? 'default' : 'outline'}
                  onClick={() => setFaturarFiscal('romaneio')}
                  className="text-xs h-auto py-2 flex-col gap-0.5"
                >
                  <span className="font-semibold">Romaneio</span>
                  <span className="text-[10px] opacity-70">sem nota</span>
                </Button>
                <Button
                  type="button"
                  variant={faturarFiscal === 'nfse' ? 'default' : 'outline'}
                  onClick={() => setFaturarFiscal('nfse')}
                  className="text-xs h-auto py-2 flex-col gap-0.5"
                >
                  <span className="font-semibold">NFS-e</span>
                  <span className="text-[10px] opacity-70">serviço</span>
                </Button>
                <Button
                  type="button"
                  variant={faturarFiscal === 'nfe' ? 'default' : 'outline'}
                  onClick={() => setFaturarFiscal('nfe')}
                  className="text-xs h-auto py-2 flex-col gap-0.5"
                >
                  <span className="font-semibold">NF-e</span>
                  <span className="text-[10px] opacity-70">produto</span>
                </Button>
              </div>
              <p className="text-xs text-slate-500">
                {faturarFiscal === 'romaneio'
                  ? 'Romaneio: baixa o estoque e gera o título igual às outras, mas não emite nota.'
                  : 'A nota fica registrada como pendente até os dados fiscais existirem. O estoque e o título são gerados agora.'}
              </p>
            </div>

            {faturarPagamento === 'pix' && (
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={enviarPixAoFaturar}
                  onChange={(e) => setEnviarPixAoFaturar(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Enviar o código Pix no WhatsApp do cliente ao faturar
                  <span className="block text-xs text-slate-500">
                    Se o envio falhar, o código aparece aqui para você copiar.
                  </span>
                </span>
              </label>
            )}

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

      {/* ================= CANCELAR FATURAMENTO ================= */}
      <Dialog open={cancelarFatModal} onOpenChange={setCancelarFatModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <Undo2 className="h-5 w-5" /> Cancelar o faturamento de {cancelarFatOrder?.code}?
            </DialogTitle>
            <DialogDescription>
              A OS <strong>continua</strong> do mesmo jeito. As peças voltam para reserva, o título
              a receber é cancelado e o botão <strong>Faturar</strong> volta — você pode mudar um
              detalhe e faturar de novo.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5 py-1">
            <Label className="text-sm">Motivo (opcional)</Label>
            <Input
              value={cancelarFatMotivo}
              onChange={(e) => setCancelarFatMotivo(e.target.value)}
              placeholder="ex.: cliente trocou a forma de pagamento"
            />
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setCancelarFatModal(false)}
              disabled={cancelandoFat}
            >
              Não, manter faturada
            </Button>
            <Button
              type="button"
              onClick={confirmarCancelarFaturamento}
              disabled={cancelandoFat}
              className="bg-amber-600 hover:bg-amber-700"
            >
              {cancelandoFat ? 'Cancelando...' : 'Sim, cancelar o faturamento'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= PIX ================= */}
      <Dialog open={pixModal} onOpenChange={setPixModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <QrCode className="h-5 w-5 text-sky-600" /> Pix de {pixOrder?.code}
            </DialogTitle>
            <DialogDescription>
              {pixOrder?.client_name} — valor {formatCurrency(Number(pixOrder?.total || 0))}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            {pixGerando ? (
              <p className="text-sm text-slate-500">Gerando o código...</p>
            ) : (
              <>
                {pixMsg && <p className="text-sm text-slate-700">{pixMsg}</p>}
                {pixCode && (
                  <>
                    <textarea
                      readOnly
                      value={pixCode}
                      className="w-full h-24 text-xs font-mono border border-slate-300 rounded-lg p-2 bg-slate-50"
                    />
                    <div className="flex gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={copiarPix}>
                        <Copy className="h-3.5 w-3.5 mr-1" /> Copiar código
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="bg-sky-600 hover:bg-sky-700"
                        onClick={() => pixOrder && gerarPix(pixOrder, true)}
                      >
                        <Send className="h-3.5 w-3.5 mr-1" /> Enviar no WhatsApp
                      </Button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPixModal(false)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= CANCELAR A OS ================= */}
      <Dialog open={!!orderToCancel} onOpenChange={(open) => !open && setOrderToCancel(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700">
              <AlertTriangle className="h-5 w-5" /> Cancelar a OS {orderToCancel?.code}?
            </DialogTitle>
            <DialogDescription>
              Isto cancela a <strong>OS inteira</strong>: as peças voltam ao estoque{' '}
              <strong>sem reserva nenhuma</strong> e o título a receber é cancelado. Se você só quer
              voltar a fatura, use <strong>Cancelar faturamento</strong>.
            </DialogDescription>
          </DialogHeader>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOrderToCancel(null)}
              disabled={canceling}
            >
              Não, manter a OS
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleConfirmCancel}
              disabled={canceling}
            >
              {canceling ? 'Cancelando...' : 'Sim, cancelar a OS'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
