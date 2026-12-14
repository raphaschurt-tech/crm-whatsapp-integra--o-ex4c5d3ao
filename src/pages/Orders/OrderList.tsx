import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Plus,
  Search,
  FileText,
  Eye,
  XCircle,
  Truck,
  Printer,
  CreditCard,
  BellRing,
} from 'lucide-react'
import { getOrders, getOrderItems, cancelOrder } from '@/services/ordersService'
import { mpStatus, mpTerminais } from '@/services/mercadoPago'
import { useAuth } from '@/hooks/use-auth'
import { printOrderPdf } from '@/services/orderPdfService'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useToast } from '@/hooks/use-toast'
import { formatCurrency, formatDate } from '@/lib/whatsapp'
import { Order, OrderItem, OrderCommercialStatus, OrderFinancialStatus } from '@/types/crm'
import { MaquininhaDialog } from '@/components/Orders/MaquininhaDialog'

type FiscalDoc = 'romaneio' | 'nfse' | 'nfe' | 'nfse_nfe'

interface FaturarItem {
  item_id: string
  tipo: string
  sku: string
  nome: string
  qty: number
  unit_price: number
}

interface PagamentoVenda {
  method: string
  installments: number
}

export default function OrderList() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { toast } = useToast()

  const [orders, setOrders] = useState<Order[]>([])
  const [orderItems, setOrderItems] = useState<OrderItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [commercialFilter, setCommercialFilter] = useState<string>('todos')
  const [financialFilter, setFinancialFilter] = useState<string>('todos')
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false)
  const [orderToCancel, setOrderToCancel] = useState<Order | null>(null)

  const [faturarModal, setFaturarModal] = useState(false)
  const [faturarOrder, setFaturarOrder] = useState<Order | null>(null)
  const [faturarItens, setFaturarItens] = useState<FaturarItem[]>([])
  const [faturarFiscal, setFaturarFiscal] = useState<FiscalDoc>('romaneio')
  const [carregandoItensFaturar, setCarregandoItensFaturar] = useState(false)
  const [faturando, setFaturando] = useState(false)
  const [faturarErro, setFaturarErro] = useState<string | null>(null)
  const [clienteAceitaBoleto, setClienteAceitaBoleto] = useState<boolean | null>(null)
  const [boletoPrazos, setBoletoPrazos] = useState<number[]>([10, 20, 30])
  const [faltaEstoque, setFaltaEstoque] = useState<any[] | null>(null)

  // REGRA DO RAPHAEL (14/12): UMA forma de pagamento por venda; os itens seguem ela.
  const [pagamentoVenda, setPagamentoVenda] = useState<PagamentoVenda>({
    method: '',
    installments: 1,
  })

  const [cobrancaMaquininha, setCobrancaMaquininha] = useState<{
    orderId: string
    orderCode: string
    amount: number
    method: string
    installments: number
    terminal?: string
  } | null>(null)
  const [maquininhaModal, setMaquininhaModal] = useState(false)

  const [maquininhas, setMaquininhas] = useState<
    {
      id: string
      name: string
      in_use: boolean
      active: boolean
      operating_mode: string
      in_use_by_name: string
    }[]
  >([])
  const [terminalEscolhido, setTerminalEscolhido] = useState<string>('')
  const [mpConfigurado, setMpConfigurado] = useState<boolean | null>(null)
  const [carregandoMaquininhas, setCarregandoMaquininhas] = useState(false)
  const [avisoMaquina, setAvisoMaquina] = useState<string>('')

  const ehCartaoVenda =
    pagamentoVenda.method === 'debito' ||
    pagamentoVenda.method === 'credito' ||
    pagamentoVenda.method === 'credito_parcelado'

  // Carrega as maquininhas ao abrir o faturar (pedido dele 14/12: "tinha que ter
  // o campo pra selecionar qual máquina vai ser").
  const carregarMaquininhas = async () => {
    setCarregandoMaquininhas(true)
    try {
      const st = await mpStatus()
      setMpConfigurado(Boolean(st.configurado))
      const lista = await mpTerminais()
      setMaquininhas(
        lista.map((m) => ({
          id: m.id,
          name: m.name,
          in_use: m.in_use,
          active: m.active,
          operating_mode: m.operating_mode,
          in_use_by_name: m.in_use_by_name || '',
        })),
      )
      const prontas = lista.filter((m) => m.operating_mode === 'PDV' && m.active && !m.in_use)
      if (prontas.length === 1) setTerminalEscolhido(prontas[0].id)
      else if (prontas.length === 0) setTerminalEscolhido('')
    } catch (_) {
      setMaquininhas([])
    } finally {
      setCarregandoMaquininhas(false)
    }
  }

  const loadData = async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await getOrders()
      setOrders(data as Order[])
    } catch (e: any) {
      setLoadError(e?.message || 'Não consegui carregar as ordens.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const abrirDetalhes = async (order: Order) => {
    setSelectedOrder(order)
    setDetailsOpen(true)
    try {
      const itens = await getOrderItems(order.id)
      setOrderItems(itens)
    } catch (_) {
      setOrderItems([])
    }
  }

  const abrirFaturar = async (order: Order) => {
    setFaturarOrder(order)
    setFaturarErro(null)
    setFaltaEstoque(null)
    setFaturarItens([])
    setPagamentoVenda({ method: '', installments: 1 })
    setTerminalEscolhido('')
    setAvisoMaquina('')
    setCarregandoItensFaturar(true)
    setFaturarModal(true)

    // A máquina é carregada já na abertura: a escolha fica junto da forma de pagamento.
    void carregarMaquininhas()

    const fd = (order as any).fiscal_document
    setFaturarFiscal(
      fd === 'nfse' || fd === 'nfe' || fd === 'nfse_nfe' ? (fd as FiscalDoc) : 'romaneio',
    )

    try {
      const itens = await getOrderItems(order.id)
      setFaturarItens(
        itens.map((i: any) => ({
          item_id: i.id,
          tipo: i.tipo || 'produto',
          sku: i.sku || '',
          nome: i.nome || i.description || '',
          qty: Number(i.qty || i.quantity || 0),
          unit_price: Number(i.unit_price || i.price || 0),
        })),
      )
      const cid = (order as any).customer_id
      if (cid) {
        try {
          const c = await pb.collection('customers').getOne(cid)
          setClienteAceitaBoleto((c as any).aceita_boleto !== false)
        } catch (_) {
          setClienteAceitaBoleto(null)
        }
      }
    } finally {
      setCarregandoItensFaturar(false)
    }
  }

  const aplicarEmTodos = (method: string, installments: number) => {
    setPagamentoVenda({ method, installments })
  }

  const handleFaturar = async () => {
    if (!faturarOrder) return
    setFaturarErro(null)

    if (faturarItens.length === 0) {
      setFaturarErro('Esta OS não tem itens para faturar.')
      return
    }
    if (!pagamentoVenda.method) {
      setFaturarErro('Escolha a forma de pagamento da venda lá em cima.')
      return
    }
    if (ehCartaoVenda && !terminalEscolhido) {
      setFaturarErro('Escolha a maquininha que vai receber o cartão.')
      return
    }
    if (pagamentoVenda.method === 'boleto' && !clienteAceitaBoleto) {
      setFaturarErro(
        'Este cliente não está liberado para boleto. Libere no cadastro do cliente ou fature de outra forma.',
      )
      return
    }

    setFaturando(true)
    try {
      const total = faturarItens.reduce(
        (s, it) => s + Math.round(it.qty * it.unit_price * 100) / 100,
        0,
      )
      const r = await pb.send('/backend/v1/orders/faturar', {
        method: 'POST',
        body: {
          order_id: faturarOrder.id,
          fiscal_document: faturarFiscal,
          boleto_terms: boletoPrazos,
          payment_split: faturarItens.map((it) => ({
            item_id: it.item_id,
            method: pagamentoVenda.method,
            installments: pagamentoVenda.installments,
            amount: Math.round(it.qty * it.unit_price * 100) / 100,
          })),
        },
      })

      if ((r as any)?.falta_estoque) {
        setFaltaEstoque((r as any).falta_estoque)
        setFaturando(false)
        return
      }

      toast({ title: 'Faturado', description: 'OS faturada com sucesso.' })
      setFaturarModal(false)

      if (ehCartaoVenda) {
        setCobrancaMaquininha({
          orderId: faturarOrder.id,
          orderCode: String((faturarOrder as any).code || ''),
          amount: total,
          method: pagamentoVenda.method,
          installments: pagamentoVenda.installments,
          terminal: terminalEscolhido,
        })
        setMaquininhaModal(true)
      }

      void loadData()
    } catch (e: any) {
      setFaturarErro(e?.message || 'Não consegui faturar.')
    } finally {
      setFaturando(false)
    }
  }

  const cancelar = async () => {
    if (!orderToCancel) return
    try {
      await cancelOrder(orderToCancel.id)
      toast({ title: 'OS cancelada', description: 'A ordem foi cancelada.' })
      setCancelDialogOpen(false)
      void loadData()
    } catch (e: any) {
      toast({
        title: 'Não consegui cancelar',
        description: e?.message || String(e),
        variant: 'destructive',
      })
    }
  }

  const filtrados = orders.filter((o: any) => {
    const okCom = commercialFilter === 'todos' || o.commercial_status === commercialFilter
    const okFin = financialFilter === 'todos' || o.financial_status === financialFilter
    if (!okCom || !okFin) return false
    const t = searchTerm.trim().toLowerCase()
    if (!t) return true
    return (
      String(o.code || '')
        .toLowerCase()
        .includes(t) ||
      String(o.customer_name || '')
        .toLowerCase()
        .includes(t) ||
      String(o.plate || '')
        .toLowerCase()
        .includes(t)
    )
  })

  const getFinancialBadge = (status: OrderFinancialStatus) => {
    if (status === 'pago') {
      return (
        <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-semibold">
          Pago
        </Badge>
      )
    }
    return (
      <Badge className="bg-amber-100 text-amber-800 border-amber-300 font-semibold">
        Em aberto
      </Badge>
    )
  }

  const getCommercialBadge = (status: OrderCommercialStatus) => {
    if (status === 'cancelado') {
      return (
        <Badge className="bg-rose-100 text-rose-800 border-rose-300 font-semibold">Cancelado</Badge>
      )
    }
    if (status === 'faturado' || status === 'entregue') {
      return (
        <Badge className="bg-emerald-100 text-emerald-800 border-emerald-300 font-semibold">
          {status === 'entregue' ? 'Entregue' : 'Faturado'}
        </Badge>
      )
    }
    if (status === 'pronto') {
      return (
        <Badge className="bg-blue-100 text-blue-800 border-blue-300 font-semibold">Pronto</Badge>
      )
    }
    if (status === 'em_andamento') {
      return (
        <Badge className="bg-violet-100 text-violet-800 border-violet-300 font-semibold">
          Em andamento
        </Badge>
      )
    }
    return (
      <Badge className="bg-slate-100 text-slate-700 border-slate-300 font-semibold">
        Orçamento
      </Badge>
    )
  }

  const totalFaturar = faturarItens.reduce(
    (s, it) => s + Math.round(it.qty * it.unit_price * 100) / 100,
    0,
  )

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Ordens de Serviço</h1>
        <Button onClick={() => navigate('/orders/new')}>
          <Plus className="mr-2 h-4 w-4" /> Nova OS
        </Button>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Filtros</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="w-64">
            <Label className="text-xs">Buscar</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                className="pl-8"
                placeholder="OS, cliente ou placa"
                value={searchTerm}
                onChange={(ev) => setSearchTerm(ev.target.value)}
              />
            </div>
          </div>
          <div className="w-48">
            <Label className="text-xs">Situação comercial</Label>
            <Select value={commercialFilter} onValueChange={setCommercialFilter}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todas</SelectItem>
                <SelectItem value="orcamento">Orçamento</SelectItem>
                <SelectItem value="em_andamento">Em andamento</SelectItem>
                <SelectItem value="pronto">Pronto</SelectItem>
                <SelectItem value="faturado">Faturado</SelectItem>
                <SelectItem value="entregue">Entregue</SelectItem>
                <SelectItem value="cancelado">Cancelado</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="w-40">
            <Label className="text-xs">Financeiro</Label>
            <Select value={financialFilter} onValueChange={setFinancialFilter}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                <SelectItem value="pago">Pago</SelectItem>
                <SelectItem value="em_aberto">Em aberto</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {loadError && (
        <div className="rounded border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
          {loadError}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>OS</TableHead>
                <TableHead>Cliente</TableHead>
                <TableHead>Placa</TableHead>
                <TableHead>Total</TableHead>
                <TableHead>Comercial</TableHead>
                <TableHead>Financeiro</TableHead>
                <TableHead className="text-right">Ações</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-sm text-slate-500">
                    Carregando...
                  </TableCell>
                </TableRow>
              ) : filtrados.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-sm text-slate-500">
                    Nenhuma OS encontrada.
                  </TableCell>
                </TableRow>
              ) : (
                filtrados.map((order: any) => (
                  <TableRow key={order.id}>
                    <TableCell className="p-3.5 font-mono text-xs">{order.code}</TableCell>
                    <TableCell className="p-3.5">{order.customer_name}</TableCell>
                    <TableCell className="p-3.5 font-mono text-xs">{order.plate || '—'}</TableCell>
                    <TableCell className="p-3.5">
                      {formatCurrency(Number(order.total || 0))}
                    </TableCell>
                    <TableCell className="p-3.5">
                      {getCommercialBadge(order.commercial_status)}
                    </TableCell>
                    <TableCell className="p-3.5">
                      {getFinancialBadge(order.financial_status)}
                    </TableCell>
                    <TableCell className="p-3.5 text-right">
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="outline" onClick={() => abrirDetalhes(order)}>
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => printOrderPdf(order)}>
                          <Printer className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" onClick={() => void abrirFaturar(order)}>
                          <FileText className="h-3.5 w-3.5" /> Faturar
                        </Button>
                        {order.commercial_status !== 'cancelado' && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setOrderToCancel(order)
                              setCancelDialogOpen(true)
                            }}
                          >
                            <XCircle className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* DETALHES */}
      <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>OS {selectedOrder?.code}</DialogTitle>
            <DialogDescription>{selectedOrder?.customer_name}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            {orderItems.length === 0 ? (
              <p className="text-slate-500">Sem itens.</p>
            ) : (
              orderItems.map((i: any) => (
                <div key={i.id} className="flex justify-between border-b py-1">
                  <span>{i.nome || i.description}</span>
                  <span className="font-medium">
                    {i.qty} × {formatCurrency(Number(i.unit_price || 0))}
                  </span>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* FATURAR */}
      <Dialog open={faturarModal} onOpenChange={setFaturarModal}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Faturar OS {faturarOrder?.code}</DialogTitle>
            <DialogDescription>{faturarOrder?.customer_name}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div>
              <Label className="text-xs">Documento fiscal</Label>
              <Select value={faturarFiscal} onValueChange={(v) => setFaturarFiscal(v as FiscalDoc)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="romaneio">Romaneio</SelectItem>
                  <SelectItem value="nfse">NFS-e (serviço)</SelectItem>
                  <SelectItem value="nfe">NF-e (produto)</SelectItem>
                  <SelectItem value="nfse_nfe">NFS-e + NF-e</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* REGRA 14/12: uma forma de pagamento por venda */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <Label className="text-xs uppercase text-slate-500">
                Forma de pagamento da venda
              </Label>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={pagamentoVenda.method === 'pix' ? 'default' : 'outline'}
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('pix', 1)}
                >
                  Pix
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={pagamentoVenda.method === 'dinheiro' ? 'default' : 'outline'}
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('dinheiro', 1)}
                >
                  Dinheiro
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={pagamentoVenda.method === 'debito' ? 'default' : 'outline'}
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('debito', 1)}
                >
                  Débito
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={pagamentoVenda.method === 'credito' ? 'default' : 'outline'}
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('credito', 1)}
                >
                  Crédito 1x
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={
                    pagamentoVenda.method === 'credito_parcelado' &&
                    pagamentoVenda.installments === 2
                      ? 'default'
                      : 'outline'
                  }
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('credito_parcelado', 2)}
                >
                  2x
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={
                    pagamentoVenda.method === 'credito_parcelado' &&
                    pagamentoVenda.installments === 3
                      ? 'default'
                      : 'outline'
                  }
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('credito_parcelado', 3)}
                >
                  3x
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={
                    pagamentoVenda.method === 'credito_parcelado' &&
                    pagamentoVenda.installments === 4
                      ? 'default'
                      : 'outline'
                  }
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('credito_parcelado', 4)}
                >
                  4x
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={pagamentoVenda.method === 'boleto' ? 'default' : 'outline'}
                  className="text-xs h-7"
                  disabled={clienteAceitaBoleto === false}
                  onClick={() => aplicarEmTodos('boleto', 1)}
                >
                  Boleto
                </Button>
              </div>
              {clienteAceitaBoleto === false && (
                <p className="text-[11px] text-amber-700">
                  Boleto só para cliente liberado — libere no cadastro do cliente.
                </p>
              )}
            </div>

            {/* MAQUININHAS: sempre visíveis, com luz verde na pronta */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs uppercase text-slate-500">Maquininhas</Label>
                <button
                  type="button"
                  className="text-[11px] text-blue-600 hover:underline"
                  onClick={() => void carregarMaquininhas()}
                >
                  Atualizar
                </button>
              </div>

              {maquininhas.length === 0 ? (
                <p className="text-xs text-slate-600">
                  {mpConfigurado === false
                    ? 'Falta o Access Token do Mercado Pago em Configurações.'
                    : carregandoMaquininhas
                      ? 'Buscando as maquininhas...'
                      : 'Nenhuma maquininha importada ainda — clique em Atualizar.'}
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {maquininhas.map((m) => {
                    const emPdv = m.operating_mode === 'PDV'
                    const livre = !m.in_use && m.active
                    const disponivel = emPdv && livre
                    const ativo = terminalEscolhido === m.id
                    const motivo = !m.active
                      ? 'desativada no Mercado Pago'
                      : !emPdv
                        ? 'modo autônomo: só recebe depois de ligar o modo PDV'
                        : m.in_use
                          ? 'em uso' + (m.in_use_by_name ? ' por ' + m.in_use_by_name : '')
                          : ''

                    return (
                      <button
                        key={m.id}
                        type="button"
                        title={disponivel ? 'Pode cobrar nesta máquina' : 'Indisponível: ' + motivo}
                        onClick={() => {
                          if (!disponivel) {
                            setAvisoMaquina(m.name + ' não pode receber: ' + motivo + '.')
                            return
                          }
                          setAvisoMaquina('')
                          setTerminalEscolhido(m.id)
                        }}
                        className={
                          'flex items-center gap-2 rounded border px-2.5 py-1.5 text-left text-xs transition ' +
                          (ativo
                            ? 'border-violet-600 bg-violet-600 text-white'
                            : disponivel
                              ? 'border-emerald-300 bg-white hover:border-violet-500'
                              : 'cursor-help border-slate-200 bg-slate-100 text-slate-400')
                        }
                      >
                        <span
                          className={
                            'inline-block h-2 w-2 shrink-0 rounded-full ' +
                            (ativo ? 'bg-white' : disponivel ? 'bg-emerald-500' : 'bg-slate-300')
                          }
                        />
                        <span className="leading-tight">
                          <span className="block font-medium">{m.name}</span>
                          <span className={ativo ? 'text-violet-100' : 'text-slate-500'}>
                            {disponivel ? 'pronta para cobrar' : motivo}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}

              {avisoMaquina && (
                <p className="rounded bg-amber-100 p-2 text-[11px] text-amber-900">
                  {avisoMaquina}
                </p>
              )}

              {maquininhas.length > 0 && !terminalEscolhido && (
                <p
                  className={
                    ehCartaoVenda ? 'text-[11px] text-amber-700' : 'text-[11px] text-slate-500'
                  }
                >
                  {ehCartaoVenda
                    ? 'Escolha em qual maquininha o cartão vai passar.'
                    : 'Só é usada quando a forma de pagamento for cartão.'}
                </p>
              )}
            </div>

            {/* ITENS: só conferência */}
            {carregandoItensFaturar ? (
              <p className="text-sm text-slate-500">Carregando os itens...</p>
            ) : faturarItens.length === 0 ? (
              <p className="text-sm text-rose-700">Esta OS não tem itens.</p>
            ) : (
              <div className="rounded-lg border border-slate-200 overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-slate-100 text-[11px] uppercase text-slate-500">
                    <tr>
                      <th className="p-2 text-left">Item</th>
                      <th className="p-2 text-right">Valor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {faturarItens.map((it) => {
                      const valor = Math.round(it.qty * it.unit_price * 100) / 100
                      return (
                        <tr key={it.item_id} className="align-top">
                          <td className="p-2">
                            <div className="font-mono text-[11px] text-slate-500">
                              {it.sku || (it.tipo === 'servico' ? 'SERVIÇO' : '—')}
                            </div>
                            <div className="text-slate-800 leading-snug">{it.nome}</div>
                            <div className="text-[11px] text-slate-400">
                              {it.qty} × {formatCurrency(it.unit_price)}
                            </div>
                          </td>
                          <td className="p-2 text-right font-medium whitespace-nowrap">
                            {formatCurrency(valor)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="rounded-lg border border-slate-300 bg-white p-3">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-600">Total da venda</span>
                <span className="text-lg font-semibold">{formatCurrency(totalFaturar)}</span>
              </div>
            </div>

            {faltaEstoque && faltaEstoque.length > 0 && (
              <div className="rounded border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
                <p className="mb-1 font-medium">Sem estoque para faturar:</p>
                <ul className="list-inside list-disc">
                  {faltaEstoque.map((f: any, i: number) => (
                    <li key={i}>
                      {f.sku} — pedido {f.qtd_pedida}, disponível {f.qtd_disponivel}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {faturarErro && (
              <div className="rounded border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
                {faturarErro}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setFaturarModal(false)} disabled={faturando}>
              Cancelar
            </Button>
            <Button onClick={() => void handleFaturar()} disabled={faturando}>
              {faturando ? 'Faturando...' : 'Faturar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CANCELAR */}
      <AlertDialog open={cancelDialogOpen} onOpenChange={setCancelDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar a OS {orderToCancel?.code}?</AlertDialogTitle>
            <AlertDialogDescription>
              A ordem fica como cancelada. O histórico é mantido.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={() => void cancelar()}>Cancelar a OS</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* MAQUININHA */}
      <MaquininhaDialog
        open={maquininhaModal}
        onClose={() => setMaquininhaModal(false)}
        orderId={cobrancaMaquininha?.orderId || ''}
        orderCode={cobrancaMaquininha?.orderCode || ''}
        amount={
          cobrancaMaquininha
            ? cobrancaMaquininha.amount
            : Number((selectedOrder as any)?.total || 0)
        }
        method={cobrancaMaquininha?.method}
        installments={cobrancaMaquininha?.installments}
        preselectedTerminal={cobrancaMaquininha?.terminal}
        onPago={() => {
          setCobrancaMaquininha(null)
          void loadData()
        }}
      />
    </div>
  )
}
