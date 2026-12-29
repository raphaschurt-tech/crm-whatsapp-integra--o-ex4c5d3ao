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
  CreditCard,
  QrCode,
  Copy,
  Send,
  BellRing,
  AlertCircle,
  Printer,
  Truck,
} from 'lucide-react'
import { getOrders, getOrderItems, cancelOrder } from '@/services/ordersService'
import { mpStatus, mpTerminais } from '@/services/mercadoPago'
import { useAuth } from '@/hooks/use-auth'
import { printOrderPdf } from '@/services/orderPdfService'
import pb from '@/lib/pocketbase/client'
import { Order, OrderItem, OrderCommercialStatus, OrderFinancialStatus } from '@/types/crm'
import { formatCurrency } from '@/lib/whatsapp'
import { formatBrasiliaDateTime } from '@/services/atendimentoMetrics'
import { useRealtime } from '@/hooks/use-realtime'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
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
import { MaquininhaDialog } from '@/components/Orders/MaquininhaDialog'
import { EnviarNotaDialog } from '@/components/Orders/EnviarNotaDialog'

type FiscalDoc = 'romaneio' | 'nfse' | 'nfe' | 'nfse_nfe'

// FRETE NA OS (decisao do dono 28/12: "o frete CIF cobramos e repassamos para
// transportadora"). CIF = nos cobramos e repassamos, entra no total da nota.
// FOB = o cliente paga a transportadora, nao entra na nota. 'sem_frete' e o
// padrao de quem retira no balcao.
type FreteModo = 'sem_frete' | 'cif' | 'fob'

type PagamentoItem = {
  item_id: string
  sku: string
  nome: string
  tipo: string
  qty: number
  unit_price: number
  method: string
  installments: number
}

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

  // AVISAR QUE ESTA PRONTO (06/12): manda no WhatsApp do cliente sem abrir a OS
  const [avisoOrder, setAvisoOrder] = useState<Order | null>(null)
  const [avisoPrevia, setAvisoPrevia] = useState('')
  const [avisoTelefone, setAvisoTelefone] = useState('')
  const [avisoNome, setAvisoNome] = useState('')
  const [avisoPago, setAvisoPago] = useState(false)
  const [avisoEnviarLink, setAvisoEnviarLink] = useState(true)
  const [avisoCarregando, setAvisoCarregando] = useState(false)
  const [avisoEnviando, setAvisoEnviando] = useState(false)
  const [avisoErro, setAvisoErro] = useState('')

  // Cancelar a OS (a OS toda: devolve ao estoque sem reserva)
  const [orderToCancel, setOrderToCancel] = useState<Order | null>(null)
  // VOLTAR PARA ORCAMENTO (decisão dele 08/12): cancela a OS e devolve o
  // orçamento ao estado aberto, para ele corrigir e aprovar de novo.
  const [orderToReabrir, setOrderToReabrir] = useState<Order | null>(null)
  const [reabrindo, setReabrindo] = useState(false)
  const [reabrirMotivo, setReabrirMotivo] = useState('')
  const [reabrirErro, setReabrirErro] = useState('')
  // CANCELAR TUDO: nota + títulos + faturamento + OS. Só admin.
  const [orderToCancelarTudo, setOrderToCancelarTudo] = useState<Order | null>(null)
  const [cancelandoTudo, setCancelandoTudo] = useState(false)
  const [cancelTudoMotivo, setCancelTudoMotivo] = useState('')
  const [cancelTudoAvisos, setCancelTudoAvisos] = useState<string[]>([])
  const { isAdmin } = useAuth()
  const [canceling, setCanceling] = useState(false)

  // Faturar
  const [faturando, setFaturando] = useState(false)
  const [faltaEstoque, setFaltaEstoque] = useState<
    { sku: string; nome: string; pedido: number; disponivel: number }[] | null
  >(null)

  const [faturarModal, setFaturarModal] = useState(false)
  const [faturarOrder, setFaturarOrder] = useState<Order | null>(null)
  const [faturarErro, setFaturarErro] = useState<string | null>(null)
  const [clienteAceitaBoleto, setClienteAceitaBoleto] = useState<boolean | null>(null)
  const [enviarPixAoFaturar, setEnviarPixAoFaturar] = useState(true)

  // FORMA DE PAGAMENTO DA VENDA (regra 14/12): uma só para todos os itens.
  // A tabela item a item continua, mas só mostra taxa e líquido — não escolhe.
  const [pagamentoVenda, setPagamentoVenda] = useState<{ method: string; installments: number }>({
    method: '',
    installments: 1,
  })

  // FATURAMENTO POR EXCECAO (16/12): a tela fatura BOLETO. Cartao, Pix e
  // dinheiro entram pela maquininha, que fatura sozinha. Quando a maquininha
  // falha e o cliente ja pagou por fora, ele libera com a senha de
  // administrador. Sem a senha, nada de forcar.
  const [senhaAdmin, setSenhaAdmin] = useState('')
  const [podeForcar, setPodeForcar] = useState(false)
  const [motivoForcar, setMotivoForcar] = useState('')
  const [conferindoSenha, setConferindoSenha] = useState(false)
  const [senhaErro, setSenhaErro] = useState('')

  const conferirSenhaAdmin = async () => {
    if (!senhaAdmin.trim()) {
      setSenhaErro('Digite a senha do administrador.')
      return
    }
    setConferindoSenha(true)
    setSenhaErro('')
    try {
      // Igual ao resto do app: U.send() do cliente PocketBase resolve o host da
      // API. Um fetch("/backend/...") cru cai no nginx do dominio publico e
      // volta 405 "Not Allowed" — o codigo lia isso como liberacao.
      const dados = await pb.send('/backend/v1/auth/confirmar-senha', {
        method: 'POST',
        body: { senha: senhaAdmin },
      })
      if (!dados || !dados.ok) {
        setSenhaErro((dados && dados.error) || 'Senha incorreta.')
        setPodeForcar(false)
        return
      }
      if (!dados.admin) {
        setSenhaErro('Esta senha nao e de administrador.')
        setPodeForcar(false)
        return
      }
      setPodeForcar(true)
      setSenhaErro('')
    } catch (e: any) {
      setSenhaErro(e?.message || 'Nao foi possivel confirmar a senha.')
      setPodeForcar(false)
    } finally {
      setConferindoSenha(false)
    }
  }

  const [faturarItens, setFaturarItens] = useState<PagamentoItem[]>([])
  const [carregandoItensFaturar, setCarregandoItensFaturar] = useState(false)
  const [boletoPrazos, setBoletoPrazos] = useState<number[]>([14])
  const [opcoes, setOpcoes] = useState<{
    metodos: string[]
    cartao: { installments: number; label: string; kind: string; percent: number | null }[]
    boleto_prazos: number[]
    tabela: Record<string, number>
  } | null>(null)

  // ESCOLHA FISCAL: romaneio | nfse | nfe | nfse_nfe (as duas na mesma OS).
  // Romaneio NÃO se combina com nota.
  const [faturarFiscal, setFaturarFiscal] = useState<FiscalDoc>('romaneio')

  // FRETE (28/12). Vive na OS, nao no faturamento: o valor e combinado antes.
  const [freteModal, setFreteModal] = useState(false)
  const [freteOrder, setFreteOrder] = useState<Order | null>(null)
  const [freteModo, setFreteModo] = useState<FreteModo>('sem_frete')
  const [freteValor, setFreteValor] = useState('')
  const [freteTransportadora, setFreteTransportadora] = useState('')
  const [freteObservacao, setFreteObservacao] = useState('')
  const [salvandoFrete, setSalvandoFrete] = useState(false)
  const [freteErro, setFreteErro] = useState('')

  // IMPRIMIR NOTA (pedido do dono 28/12): abre o DANFE/NFS-e que o worker ja
  // subiu para o CRM. Nao emite nada — o PDF ja existe, aqui so se entrega.
  const [notaModal, setNotaModal] = useState(false)
  const [notaOrder, setNotaOrder] = useState<Order | null>(null)
  const [notasDaOs, setNotasDaOs] = useState<
    { id: string; parametro: string; tipo: string; chave: string; nome: string }[]
  >([])
  const [carregandoNotas, setCarregandoNotas] = useState(false)
  const [notaErro, setNotaErro] = useState('')

  // Cancelar o faturamento (a OS continua; a peça volta para reserva)
  const [cancelarFatModal, setCancelarFatModal] = useState(false)
  const [cancelarFatOrder, setCancelarFatOrder] = useState<Order | null>(null)
  const [cancelarFatMotivo, setCancelarFatMotivo] = useState('')
  // PEDIDO DO DONO (28/12): ao cancelar o faturamento, o estoque tem que
  // PERGUNTAR se a peça volta. Sem essa escolha a peça voltava sempre — e se o
  // cliente já tinha levado, o estoque ficava mentindo para mais.
  const [cancelarFatDevolverEstoque, setCancelarFatDevolverEstoque] = useState(true)
  const [cancelandoFat, setCancelandoFat] = useState(false)

  // Pix
  const [pixModal, setPixModal] = useState(false)
  const [maquininhaModal, setMaquininhaModal] = useState(false)
  // ENVIO DA NOTA (28/12): o dono faturou e "nao veio nenhuma tela para envio
  // da nota". Guarda a OS escolhida para o dialogo saber o que consultar.
  const [enviarNotaModal, setEnviarNotaModal] = useState(false)
  const [enviarNotaOrder, setEnviarNotaOrder] = useState<Order | null>(null)
  // ALARME DA MAQUININHA (15/12): "tem que mostrar um alarme, o que aconteceu,
  // qual o problema que deu, em vez de ficar parado". Guarda o motivo da falha
  // e mostra escrito na tela da OS, mesmo depois de fechar o diálogo.
  const [erroMaquininha, setErroMaquininha] = useState<string>('')
  const [pixOrder, setPixOrder] = useState<Order | null>(null)
  const [pixCode, setPixCode] = useState('')
  const [pixMsg, setPixMsg] = useState('')
  const [pixGerando, setPixGerando] = useState(false)

  // REGRA 14/12: depois de faturar no cartão, a cobrança vai para a maquininha
  // sozinha. Guarda o que a máquina precisa cobrar — só a parte do cartão.
  const [cobrancaMaquininha, setCobrancaMaquininha] = useState<{
    orderId: string
    orderCode: string
    amount: number
    method: string
    installments: number
    terminal?: string
  } | null>(null)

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

  // Cartão é a única forma que passa pela máquina; Pix e dinheiro não.
  const ehCartaoVenda =
    pagamentoVenda.method === 'debito' ||
    pagamentoVenda.method === 'credito' ||
    pagamentoVenda.method === 'credito_parcelado'

  // ── REGRA DA SENHA DE ADMINISTRADOR (ajustada 27/12, pedido do dono)
  //
  // O que ele disse: "senha é para somente quando a maquina que está vinculada
  // der problema e tiver que passar com maquina não vinculada".
  //
  // Agora: a senha é pedida SÓ quando a forma depende da maquininha E não há
  // máquina livre e ativa. Dinheiro e Boleto nunca pedem senha.
  const temMaquininhaLivre = maquininhas.some(
    (m) => m.active && !m.in_use && m.operating_mode === 'PDV',
  )

  const pedeSenhaAdmin = !temMaquininhaLivre && !podeForcar

  // v0.0.1078 (27/12, relato do dono "clico em enviar e não acontece nada"):
  // BOTÃO NUNCA MAIS FICA `disabled`. Travar o botão sem explicar é justamente
  // o "erro em silêncio": o clique não executa e nenhuma mensagem aparece.
  const bloqueadoPorMaquina = !temMaquininhaLivre && !podeForcar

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
      const livres = lista.filter((m) => !m.in_use && m.active && m.operating_mode === 'PDV')
      if (livres.length === 1) setTerminalEscolhido(livres[0].id)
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

  // PEDIDO DELE (06/12): aviso de pronto com prévia antes de mandar.
  const abrirAviso = async (order: Order) => {
    setAvisoOrder(order)
    setAvisoPrevia('')
    setAvisoTelefone('')
    setAvisoNome('')
    setAvisoPago(false)
    setAvisoEnviarLink(true)
    setAvisoErro('')
    setAvisoCarregando(true)
    try {
      const r = await pb.send<any>('/backend/v1/orders/avisar-pronto', {
        method: 'POST',
        body: { order_id: order.id, enviar_link: true },
      })
      if (r && r.previa) {
        setAvisoPrevia(r.previa)
        setAvisoTelefone(r.telefone || '')
        setAvisoNome(r.nome || '')
        setAvisoPago(Boolean(r.pago))
      } else {
        setAvisoErro(r?.error || 'Nao consegui montar a mensagem.')
      }
    } catch (err: any) {
      setAvisoErro(err?.data?.error || err?.message || 'Falha ao montar a mensagem.')
    } finally {
      setAvisoCarregando(false)
    }
  }

  const enviarAviso = async () => {
    if (!avisoOrder) return
    setAvisoEnviando(true)
    setAvisoErro('')
    try {
      const r = await pb.send<any>('/backend/v1/orders/avisar-pronto', {
        method: 'POST',
        body: {
          order_id: avisoOrder.id,
          enviar: true,
          enviar_link: avisoEnviarLink,
          telefone: avisoTelefone,
        },
      })
      if (r && r.enviado) {
        toast({ title: 'Aviso enviado', description: r.message || 'Cliente avisado no WhatsApp.' })
        setAvisoOrder(null)
      } else {
        setAvisoErro(r?.error || r?.erro || 'Nao consegui enviar.')
      }
    } catch (err: any) {
      setAvisoErro(err?.data?.error || err?.message || 'Falha ao enviar.')
    } finally {
      setAvisoEnviando(false)
    }
  }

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

  // Carrega a tabela de taxas e os prazos de boleto uma vez.
  useEffect(() => {
    let vivo = true
    pb.send<any>('/backend/v1/payments/opcoes', { method: 'GET' })
      .then((r) => {
        if (vivo && r?.ok) setOpcoes(r)
      })
      .catch(() => {})
    return () => {
      vivo = false
    }
  }, [])

  const abrirFaturar = async (order: Order) => {
    setFaturarOrder(order)
    setFaturarErro(null)
    setFaltaEstoque(null)
    setEnviarPixAoFaturar(true)
    // FORMA DE PAGAMENTO JÁ ESCOLHIDA (15/12): o cliente escolhe no link de
    // aprovação e isso fica gravado no pedido (payment_method).
    const metodoDoPedido = String((order as any).payment_method || '').trim()
    const parcelasDoPedido = Number((order as any).installments || 1)
    if (
      metodoDoPedido === 'debito' ||
      metodoDoPedido === 'credito' ||
      metodoDoPedido === 'credito_parcelado' ||
      metodoDoPedido === 'pix' ||
      metodoDoPedido === 'dinheiro' ||
      metodoDoPedido === 'boleto'
    ) {
      setPagamentoVenda({
        method: metodoDoPedido,
        installments: parcelasDoPedido > 0 ? parcelasDoPedido : 1,
      })
    } else {
      setPagamentoVenda({ method: '', installments: 1 })
    }
    setCarregandoItensFaturar(true)
    setFaturarModal(true)

    void carregarMaquininhas()

    const fd = (order as any).fiscal_document
    setFaturarFiscal(
      fd === 'nfse' || fd === 'nfe' || fd === 'nfse_nfe' ? (fd as FiscalDoc) : 'romaneio',
    )

    // Boleto não é para todo cliente — confiro no cadastro.
    setClienteAceitaBoleto(null)
    const cid = (order as any).customer_id
    if (cid) {
      try {
        const c = await pb.collection('customers').getOne(cid)
        setClienteAceitaBoleto(Boolean((c as any).allows_boleto))
      } catch {
        setClienteAceitaBoleto(false)
      }
    } else {
      setClienteAceitaBoleto(false)
    }

    const metodoInicial = (order as any).payment_method
    const metodoValido =
      metodoInicial === 'debito' ||
      metodoInicial === 'credito' ||
      metodoInicial === 'credito_parcelado' ||
      metodoInicial === 'pix' ||
      metodoInicial === 'dinheiro' ||
      metodoInicial === 'boleto'
        ? String(metodoInicial)
        : ''
    const parcelasIniciais = Number((order as any).installments || 1) || 1
    try {
      const its = await getOrderItems(order.id)
      setFaturarItens(
        its.map((it: any) => ({
          item_id: it.id,
          sku: it.sku || '',
          nome: it.name || it.service_description || '',
          tipo: it.item_type || 'produto',
          qty: Number(it.quantity_ordered || 0),
          unit_price: Number(it.unit_price || 0),
          method: metodoValido,
          installments: parcelasIniciais,
        })),
      )
    } catch {
      setFaturarItens([])
    } finally {
      setCarregandoItensFaturar(false)
    }
  }

  // REGRA DO RAPHAEL (14/12/2026, voz):
  //   "tenho que clicar a forma de pagamento lá em cima e todos os produtos
  //    seguir a mesma forma de pagamento... item por item é na conferência."
  const aplicarEmTodos = (method: string, installments = 1) => {
    setPagamentoVenda({ method, installments })
    setFaturarItens((prev) => prev.map((x) => ({ ...x, method, installments })))
    setFaturarErro(null)
  }

  const rotuloForma = (method: string, installments: number) => {
    if (method === 'pix') return 'Pix'
    if (method === 'dinheiro') return 'Dinheiro'
    if (method === 'debito') return 'Débito'
    if (method === 'credito') return 'Crédito 1x'
    if (method === 'credito_parcelado') return 'Crédito ' + installments + 'x'
    if (method === 'boleto') return 'Boleto'
    return ''
  }

  const taxaDoMetodo = (method: string, installments: number) => {
    if (!opcoes) return 0
    if (method === 'debito') return Number(opcoes.tabela['1'] || 0)
    if (method === 'credito') return Number(opcoes.tabela['credito_1'] || 0)
    if (method === 'credito_parcelado')
      return Number(
        opcoes.tabela['credito_' + installments] || opcoes.tabela[String(installments)] || 0,
      )
    return 0
  }

  // O número que responde a pergunta dele: quanto de cada item em cada forma, e
  // quanto cai na conta somando tudo.
  const resumoPagamento = () => {
    const porModalidade: Record<
      string,
      { rotulo: string; valor: number; taxa: number; liquido: number; itens: string[] }
    > = {}
    let bruto = 0
    let liquido = 0
    for (const it of faturarItens) {
      if (!pagamentoVenda.method) continue
      const valor = Math.round(it.qty * it.unit_price * 100) / 100
      const pct = taxaDoMetodo(pagamentoVenda.method, pagamentoVenda.installments)
      const taxa = Math.round(valor * pct) / 100
      const liq = Math.round((valor - taxa) * 100) / 100
      bruto += valor
      liquido += liq
      const chave =
        pagamentoVenda.method +
        (pagamentoVenda.installments > 1 ? '_' + pagamentoVenda.installments : '')
      const rotulo =
        pagamentoVenda.method === 'debito'
          ? 'Débito'
          : pagamentoVenda.method === 'credito'
            ? 'Crédito 1x'
            : pagamentoVenda.method === 'credito_parcelado'
              ? 'Crédito ' + pagamentoVenda.installments + 'x'
              : pagamentoVenda.method === 'pix'
                ? 'Pix'
                : pagamentoVenda.method === 'dinheiro'
                  ? 'Dinheiro'
                  : pagamentoVenda.method === 'boleto'
                    ? 'Boleto ' + boletoPrazos.join('/') + 'd'
                    : pagamentoVenda.method
      if (!porModalidade[chave])
        porModalidade[chave] = { rotulo, valor: 0, taxa: 0, liquido: 0, itens: [] }
      porModalidade[chave].valor = Math.round((porModalidade[chave].valor + valor) * 100) / 100
      porModalidade[chave].taxa = Math.round((porModalidade[chave].taxa + taxa) * 100) / 100
      porModalidade[chave].liquido = Math.round((porModalidade[chave].liquido + liq) * 100) / 100
      porModalidade[chave].itens.push((it.sku || it.nome).slice(0, 20))
    }
    return {
      porModalidade,
      bruto: Math.round(bruto * 100) / 100,
      liquido: Math.round(liquido * 100) / 100,
      taxa: Math.round((bruto - liquido) * 100) / 100,
    }
  }

  const confirmarFaturar = async () => {
    // Cada recusa daqui para baixo escreve em `faturarErro`, que a tela mostra
    // na faixa vermelha do rodapé. Nenhum caminho sai calado.
    setFaturarErro(null)
    if (!faturarOrder) {
      setFaturarErro('Nenhuma OS selecionada para faturar. Feche e abra o Faturar de novo.')
      return
    }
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
    const temBoleto = pagamentoVenda.method === 'boleto'
    if (temBoleto && !clienteAceitaBoleto) {
      setFaturarErro(
        'Este cliente não está liberado para boleto. Libere no cadastro do cliente ou fature de outra forma.',
      )
      return
    }

    // Dinheiro não pede máquina nem senha. Cartão e Pix precisam de máquina
    // livre — sem ela, a senha de administrador libera (máquina com problema).
    const ehDinheiro = pagamentoVenda.method === 'dinheiro'
    if (!temBoleto && !ehDinheiro && bloqueadoPorMaquina) {
      setFaturarErro(
        'Cartão e Pix precisam de uma maquininha livre. Não há nenhuma disponível agora: ' +
          'se a máquina deu problema e o cliente pagou por fora, confirme a senha de administrador acima.',
      )
      return
    }

    await handleFaturar(faturarOrder, {
      payment_split: faturarItens.map((x) => ({
        item_id: x.item_id,
        method: pagamentoVenda.method,
        installments: pagamentoVenda.installments,
      })),
      fiscal_document: faturarFiscal,
      boleto_terms: boletoPrazos,
      forcar: !temBoleto && podeForcar,
      motivo: motivoForcar,
    })
  }

  const handleFaturar = async (
    order: Order,
    extra?: {
      payment_split?: { item_id: string; method: string; installments: number }[]
      fiscal_document?: string
      boleto_terms?: number[]
      forcar?: boolean
      motivo?: string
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
          payment_split: extra?.payment_split || [],
          fiscal_document: extra?.fiscal_document || undefined,
          invoice_mode: extra?.fiscal_document === 'romaneio' ? 'sem_nota' : 'nota',
          boleto_terms: extra?.boleto_terms || [],
          forcar: extra?.forcar ? 'sim' : '',
          motivo: extra?.motivo || '',
          autorizado_por: extra?.forcar ? String((pb as any).authStore?.model?.email || '') : '',
        },
      })
      if (res.success) {
        toast({ title: 'Venda efetivada', description: res.message || 'Estoque baixado.' })
        setDetailModalOpen(false)
        setFaturarModal(false)
        setFaturarOrder(null)
        await loadData()
        // REGRA 14/12: no cartão, a cobrança segue para a maquininha.
        const metodoVenda =
          (extra?.payment_split || []).length > 0
            ? String((extra as any)?.payment_split[0].method || '')
            : ''
        const parcelasVenda =
          (extra?.payment_split || []).length > 0
            ? Number((extra as any)?.payment_split[0].installments || 1)
            : 1
        const ehCartao =
          metodoVenda === 'debito' ||
          metodoVenda === 'credito' ||
          metodoVenda === 'credito_parcelado'
        if (ehCartao) {
          const totalOs = Number((order as any).total || 0)
          setCobrancaMaquininha({
            orderId: order.id,
            orderCode: (order as any).code || '',
            amount: totalOs,
            method: metodoVenda,
            installments: parcelasVenda,
            terminal: terminalEscolhido,
          })
          setMaquininhaModal(true)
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

  // ------------------------------------------------------------- FRETE
  const abrirFrete = (order: Order) => {
    const modo = String((order as any).frete_modo || 'sem_frete') as FreteModo
    const valor = Number((order as any).frete_valor || 0)
    setFreteOrder(order)
    setFreteModo(modo === 'cif' || modo === 'fob' ? modo : 'sem_frete')
    setFreteValor(valor > 0 ? String(valor).replace('.', ',') : '')
    setFreteTransportadora(String((order as any).frete_transportadora || ''))
    setFreteObservacao(String((order as any).frete_observacao || ''))
    setFreteErro('')
    setFreteModal(true)
  }

  const salvarFrete = async () => {
    if (!freteOrder) return
    // Aceita virgula (como ele digita) e converte para numero.
    const bruto = freteValor.trim().replace(/\./g, '').replace(',', '.')
    const valor = bruto ? Number(bruto) : 0
    if (freteModo !== 'sem_frete' && (!valor || valor <= 0)) {
      setFreteErro('Informe o valor do frete, maior que zero.')
      return
    }
    setSalvandoFrete(true)
    setFreteErro('')
    try {
      const r = await pb.send<any>('/backend/v1/orders/frete', {
        method: 'POST',
        body: {
          order_id: freteOrder.id,
          modo: freteModo,
          valor: freteModo === 'sem_frete' ? 0 : valor,
          transportadora: freteTransportadora,
          observacao: freteObservacao,
        },
      })
      if (r && r.ok) {
        toast({
          title: 'Frete gravado',
          description: r.explicacao || 'A OS foi atualizada.',
        })
        setFreteModal(false)
        setFreteOrder(null)
        await loadData()
      } else {
        setFreteErro(r?.error || 'Nao consegui gravar o frete.')
      }
    } catch (err: any) {
      setFreteErro(err?.data?.error || err?.message || 'Falha ao gravar o frete.')
    } finally {
      setSalvandoFrete(false)
    }
  }

  // ------------------------------------------------------- IMPRIMIR NOTA
  // Lista os PDFs que o worker subiu para ESTA OS. Sem PDF, a tela diz por que.
  const abrirNota = async (order: Order) => {
    setNotaOrder(order)
    setNotasDaOs([])
    setNotaErro('')
    setNotaModal(true)
    setCarregandoNotas(true)
    try {
      const codigo = String((order as any).code || '')
      const r = await pb.send<any>(
        '/backend/v1/nota_arquivo?op=lista&order_code=' + encodeURIComponent(codigo),
        { method: 'GET' },
      )
      if (r && r.ok && Array.isArray(r.arquivos)) {
        setNotasDaOs(r.arquivos)
        if (r.arquivos.length === 0) {
          setNotaErro(
            'Nenhum PDF desta OS chegou ao CRM ainda. O worker gera e envia no proximo ciclo; ' +
              'se a nota ja esta autorizada e o PDF nao aparece, confira o worker.',
          )
        }
      } else {
        setNotaErro(r?.error || 'Nao consegui listar as notas desta OS.')
      }
    } catch (err: any) {
      setNotaErro(err?.data?.error || err?.message || 'Falha ao consultar as notas.')
    } finally {
      setCarregandoNotas(false)
    }
  }

  // Abre o PDF numa aba nova (quem imprime e a loja, autenticada).
  const imprimirNota = (arq: { tipo: string }) => {
    if (!notaOrder) return
    const codigo = String((notaOrder as any).code || '')
    const url =
      '/backend/v1/nota_arquivo?op=pegar&order_code=' +
      encodeURIComponent(codigo) +
      '&tipo=' +
      encodeURIComponent(arq.tipo || '')
    // `pb.baseUrl` resolve o host interno da API; um fetch cru cairia no nginx.
    const base = String((pb as any).baseUrl || (pb as any).baseURL || '')
    window.open(base.replace(/\/$/, '') + url, '_blank')
  }

  // ------------------------------------------------- CANCELAR FATURAMENTO
  const abrirCancelarFaturamento = (order: Order) => {
    setCancelarFatOrder(order)
    setCancelarFatMotivo('')
    // Padrão SEGURO: a peça volta ao estoque, que é o comportamento antigo.
    setCancelarFatDevolverEstoque(true)
    setCancelarFatModal(true)
  }

  const confirmarCancelarFaturamento = async () => {
    if (!cancelarFatOrder) return
    setCancelandoFat(true)
    try {
      const res = await pb.send<any>('/backend/v1/orders/cancelar-faturamento', {
        method: 'POST',
        body: {
          order_id: cancelarFatOrder.id,
          reason: cancelarFatMotivo,
          devolver_estoque: cancelarFatDevolverEstoque,
        },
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

  // ══ VOLTAR PARA ORÇAMENTO (decisão dele 08/12) ══
  const handleConfirmReabrir = async () => {
    if (!orderToReabrir) return
    setReabrindo(true)
    setReabrirErro('')
    try {
      const r = await pb.send<any>('/backend/v1/orders/cancelar-e-reabrir-orcamento', {
        method: 'POST',
        body: { order_id: orderToReabrir.id, reason: reabrirMotivo },
      })
      if (r && r.success) {
        toast({
          title: 'OS cancelada',
          description: r.message || 'O orçamento voltou a ficar aberto para edição.',
        })
        setOrderToReabrir(null)
        setReabrirMotivo('')
        setDetailModalOpen(false)
        await loadData()
        if (r.quote_id) navigate(`/orcamentos/${r.quote_id}/editar`)
        else navigate('/orcamentos')
      } else {
        setReabrirErro(r?.error || 'Não consegui cancelar a OS.')
      }
    } catch (err: any) {
      setReabrirErro(err?.data?.error || err?.message || 'Falha na operação.')
    } finally {
      setReabrindo(false)
    }
  }

  // ══ CANCELAR TUDO (nota + títulos + faturamento + OS) — só admin ══
  const handleConfirmCancelarTudo = async () => {
    if (!orderToCancelarTudo) return
    setCancelandoTudo(true)
    setCancelTudoAvisos([])
    try {
      const r = await pb.send<any>('/backend/v1/orders/cancelar-tudo', {
        method: 'POST',
        body: { order_id: orderToCancelarTudo.id, reason: cancelTudoMotivo },
      })
      if (r && r.success) {
        toast({ title: 'Cancelado', description: r.message || 'A venda foi desfeita.' })
        const lista = Array.isArray(r.avisos) ? r.avisos : []
        if (lista.length > 0) {
          setCancelTudoAvisos(lista)
        } else {
          setOrderToCancelarTudo(null)
          setCancelTudoMotivo('')
        }
        await loadData()
      } else {
        setCancelTudoAvisos([r?.error || 'Não consegui cancelar.'])
      }
    } catch (err: any) {
      setCancelTudoAvisos([err?.data?.error || err?.message || 'Falha na operação.'])
    } finally {
      setCancelandoTudo(false)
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
          description:
            'As peças voltaram ao estoque sem reserva. O orçamento voltou a ficar aberto para edição.',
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

  // NOTA CANCELADA — pedido do dono em 28/12: "não voltar o botão disponível
  // para faturar novamente até que receba retorno que foi cancelado de fato".
  //
  // A OS volta para `aberto` na hora (estoque e títulos são domésticos), mas a
  // NOTA só morre quando a SEFAZ homologa o evento — isso leva até um ciclo do
  // worker, ou nunca, se a SEFAZ recusar. Sem esta trava, ele podia faturar de
  // novo com a nota anterior viva, e ficariam duas notas para a mesma venda.
  //
  // Os três estados de `orders.fiscal_status` que significam "nota indo embora":
  //   cancelamento_solicitado  -> pedido gravado, worker ainda não transmitiu
  //   cancelamento_processando -> worker já pegou e está falando com a SEFAZ
  //   cancelamento_parcial     -> uma das duas notas já caiu, a outra não
  // `cancelado` NÃO entra aqui: aí não há mais nota viva e faturar de novo é
  // legítimo (foi o que ele fez antes).
  const cancelamentoEmVoo = (o: Order) => {
    const fs = String((o as any).fiscal_status || '')
    return (
      fs === 'cancelamento_solicitado' ||
      fs === 'cancelamento_processando' ||
      fs === 'cancelamento_parcial'
    )
  }

  return (
    <div className="p-6 space-y-4">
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
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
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

                      {/* AVISAR QUE ESTA PRONTO - sem abrir a OS */}
                      {order.commercial_status !== 'cancelado' &&
                        (order.ready_notified_at ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => abrirAviso(order)}
                            className="text-xs h-8 text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50"
                            title={`Aviso enviado em ${formatBrasiliaDateTime(order.ready_notified_at)} — clique para avisar novamente`}
                          >
                            <BellRing className="h-3.5 w-3.5 mr-1" /> Avisado
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => abrirAviso(order)}
                            className="text-xs h-8 text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50"
                            title="Avisar o cliente no WhatsApp que o servico esta pronto"
                          >
                            <BellRing className="h-3.5 w-3.5 mr-1" /> Avisar
                          </Button>
                        ))}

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

                      {/* FATURAR — travado enquanto houver cancelamento de nota em voo */}
                      {order.commercial_status !== 'cancelado' &&
                        !estaFaturada(order) &&
                        !cancelamentoEmVoo(order) && (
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

                      {/* CANCELAMENTO EM VOO — botao travado ate a SEFAZ confirmar */}
                      {order.commercial_status !== 'cancelado' &&
                        !estaFaturada(order) &&
                        cancelamentoEmVoo(order) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled
                            className="text-xs h-8 text-amber-800 bg-amber-50 cursor-not-allowed opacity-100 border border-amber-300"
                            title="A nota anterior ainda esta sendo cancelada na SEFAZ. Faturar agora criaria uma segunda nota para a mesma venda."
                          >
                            <Clock className="h-3.5 w-3.5 mr-1 animate-pulse" /> Cancelando nota...
                          </Button>
                        )}

                      {/* ENVIAR NOTA — só quando já existe nota autorizada */}
                      {estaFaturada(order) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEnviarNotaOrder(order)
                            setEnviarNotaModal(true)
                          }}
                          className="text-xs h-8 text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50"
                          title="Enviar a nota autorizada por WhatsApp, e-mail ou boleto"
                        >
                          <Send className="h-3.5 w-3.5 mr-1" /> Enviar nota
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

                      {/* IMPRIMIR NOTA — pedido do dono 28/12: "o botao Imprimir
                        nota ainda nao existe". Abre o DANFE/NFS-e que o worker
                        ja subiu. Nao emite nada. */}
                      {estaFaturada(order) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => abrirNota(order)}
                          className="text-xs h-8 text-slate-700 hover:text-slate-900 hover:bg-slate-100"
                          title="Abrir o PDF da nota (DANFE do produto e documento do servico)"
                        >
                          <Printer className="h-3.5 w-3.5 mr-1" /> Imprimir nota
                        </Button>
                      )}

                      {/* FRETE — antes de faturar, porque nota autorizada nao
                        aceita frete novo (o XML esta fechado na SEFAZ). */}
                      {order.commercial_status !== 'cancelado' && !estaFaturada(order) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => abrirFrete(order)}
                          className={
                            (order as any).frete_modo === 'cif'
                              ? 'text-xs h-8 text-fuchsia-700 hover:bg-fuchsia-50'
                              : 'text-xs h-8 text-slate-600 hover:bg-slate-100'
                          }
                          title={
                            (order as any).frete_modo === 'cif'
                              ? 'Frete CIF de R$ ' +
                                Number((order as any).frete_valor || 0)
                                  .toFixed(2)
                                  .replace('.', ',') +
                                ' — cobrado do cliente, entra no total da nota'
                              : 'Definir o frete desta OS (CIF, FOB ou sem frete)'
                          }
                        >
                          {(order as any).frete_modo === 'cif'
                            ? 'Frete R$ ' +
                              Number((order as any).frete_valor || 0)
                                .toFixed(2)
                                .replace('.', ',')
                            : 'Frete'}
                        </Button>
                      )}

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
        </div>
      )}

      {/* ================= AVISO DE PRONTO ================= */}
      <Dialog open={Boolean(avisoOrder)} onOpenChange={(o) => !o && setAvisoOrder(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <BellRing className="h-5 w-5 text-indigo-600" />
              Avisar {avisoNome || avisoOrder?.client_name} — {avisoOrder?.code}
            </DialogTitle>
            <DialogDescription>
              A mensagem abaixo vai pelo WhatsApp do CRM. Pode editar o texto antes de enviar.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">WhatsApp do cliente</Label>
              <Input
                value={avisoTelefone}
                onChange={(e) => setAvisoTelefone(e.target.value)}
                placeholder="5511999999999"
                className="text-xs"
              />
              <p className="text-[10px] text-slate-500">
                Se estiver vazio, o cliente nao tem telefone no cadastro - digite aqui.
              </p>
            </div>

            {!avisoPago ? (
              <label className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={avisoEnviarLink}
                  onChange={(e) => setAvisoEnviarLink(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-[11px] text-emerald-900 leading-tight">
                  Incluir o link de pagamento (o cliente pode adiantar e escolher a forma)
                </span>
              </label>
            ) : (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5">
                <p className="text-[11px] text-emerald-800">
                  Esta OS ja esta paga - o aviso vai sem cobranca.
                </p>
              </div>
            )}

            <div className="space-y-1">
              <Label className="text-xs">Mensagem</Label>
              <Textarea
                value={avisoPrevia}
                onChange={(e) => setAvisoPrevia(e.target.value)}
                rows={12}
                className="text-xs font-mono"
                disabled={avisoCarregando}
              />
            </div>

            {avisoErro && (
              <div className="rounded-lg bg-red-50 border border-red-200 p-2.5">
                <p className="text-[11px] text-red-700">{avisoErro}</p>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button variant="ghost" size="sm" onClick={() => setAvisoOrder(null)}>
              Fechar
            </Button>
            <Button
              size="sm"
              onClick={enviarAviso}
              disabled={avisoEnviando || avisoCarregando || !avisoTelefone.trim()}
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs"
            >
              {avisoEnviando ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 mr-1 animate-spin" /> Enviando...
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5 mr-1" /> Enviar no WhatsApp
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
              {(selectedOrder as any)?.vehicle_plate
                ? ` | placa ${(selectedOrder as any).vehicle_plate}`
                : ''}
              {(selectedOrder as any)?.vehicle_km
                ? ` | ${Number((selectedOrder as any).vehicle_km).toLocaleString('pt-BR')} km`
                : ''}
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
                        : (selectedOrder as any).fiscal_document === 'nfse_nfe'
                          ? 'NFS-e + NF-e'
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
                {(selectedOrder as any).frete_modo === 'cif' && (
                  <Badge className="bg-fuchsia-100 text-fuchsia-800 border-fuchsia-300">
                    Frete CIF {formatCurrency(Number((selectedOrder as any).frete_valor || 0))}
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

          {/* ALARME DA MAQUININHA — o motivo escrito, para nunca ficar no
              "cliquei e não aconteceu nada". */}
          {erroMaquininha && (
            <div className="mx-4 mb-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <div className="flex-1">
                <p className="font-bold">A maquininha não recebeu a cobrança</p>
                <p className="text-xs mt-0.5">{erroMaquininha}</p>
              </div>
              <button
                type="button"
                className="text-xs text-rose-700 hover:underline shrink-0"
                onClick={() => setErroMaquininha('')}
              >
                Fechar
              </button>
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

            {selectedOrder && cancelamentoEmVoo(selectedOrder) && (
              <div className="w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 mb-2">
                <p className="text-[11px] font-semibold text-amber-900 flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 animate-pulse" />
                  Cancelamento da nota ainda nao confirmado pela SEFAZ
                </p>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  O botao Faturar fica travado ate a SEFAZ devolver que a nota foi cancelada. Se ela
                  recusar, a nota continua valida e o pedido de cancelamento precisa ser refeito —
                  faturar antes disso criaria duas notas para a mesma venda.
                </p>
              </div>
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
                    variant="outline"
                    size="sm"
                    title="Manda o valor para a maquininha na hora em que o cliente estiver no balcão"
                    onClick={() => {
                      // COBRAR NA MAQUININHA (pedido dele 15/12)
                      const metodo = String((selectedOrder as any).payment_method || '').trim()
                      const parcelas = Number((selectedOrder as any).installments || 1)
                      const ehCartao =
                        metodo === 'debito' ||
                        metodo === 'credito' ||
                        metodo === 'credito_parcelado'
                      setCobrancaMaquininha({
                        orderId: selectedOrder.id,
                        orderCode: String((selectedOrder as any).code || ''),
                        amount: Number((selectedOrder as any).total || 0),
                        method: ehCartao ? metodo : '',
                        installments: parcelas > 0 ? parcelas : 1,
                        terminal: terminalEscolhido,
                      })
                      setErroMaquininha('')
                      setMaquininhaModal(true)
                    }}
                    className="text-xs text-violet-700"
                  >
                    <CreditCard className="h-3.5 w-3.5 mr-1" /> Cobrar na maquininha
                  </Button>
                  {cancelamentoEmVoo(selectedOrder) ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled
                      title="A nota anterior ainda esta sendo cancelada na SEFAZ. Faturar agora criaria uma segunda nota para a mesma venda."
                      className="bg-amber-100 text-amber-800 border border-amber-300 text-xs cursor-not-allowed opacity-100"
                    >
                      <Clock className="h-3.5 w-3.5 mr-1 animate-pulse" /> Cancelando nota...
                    </Button>
                  ) : (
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
                  )}
                </>
              )}

            {selectedOrder && estaFaturada(selectedOrder) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => abrirNota(selectedOrder)}
                className="text-xs"
                title="Abrir o PDF da nota autorizada"
              >
                <Printer className="h-3.5 w-3.5 mr-1" /> Imprimir nota
              </Button>
            )}

            {/* FRETE — so antes de faturar */}
            {selectedOrder &&
              selectedOrder.commercial_status !== 'cancelado' &&
              !estaFaturada(selectedOrder) && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => abrirFrete(selectedOrder)}
                  className={
                    (selectedOrder as any).frete_modo === 'cif'
                      ? 'text-xs text-fuchsia-700 border-fuchsia-300'
                      : 'text-xs'
                  }
                  title="Definir o frete desta OS (CIF, FOB ou sem frete)"
                >
                  {(selectedOrder as any).frete_modo === 'cif'
                    ? 'Frete R$ ' +
                      Number((selectedOrder as any).frete_valor || 0)
                        .toFixed(2)
                        .replace('.', ',')
                    : 'Frete'}
                </Button>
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

            {/* VOLTAR PARA ORÇAMENTO (decisão dele 08/12) */}
            {selectedOrder &&
              selectedOrder.commercial_status !== 'cancelado' &&
              !estaFaturada(selectedOrder) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setReabrirErro('')
                    setReabrirMotivo('')
                    setOrderToReabrir(selectedOrder)
                  }}
                  className="text-xs border-amber-300 text-amber-800 hover:bg-amber-50"
                  title="Cancela a OS e devolve o orçamento para editar e aprovar de novo"
                >
                  <Undo2 className="h-3.5 w-3.5 mr-1" /> Voltar para orçamento
                </Button>
              )}

            {/* CANCELAR TUDO — só admin, só depois de faturar */}
            {selectedOrder &&
              selectedOrder.commercial_status !== 'cancelado' &&
              isAdmin &&
              estaFaturada(selectedOrder) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCancelTudoAvisos([])
                    setCancelTudoMotivo('')
                    setOrderToCancelarTudo(selectedOrder)
                  }}
                  className="text-xs border-rose-300 text-rose-800 hover:bg-rose-50"
                  title="Desfaz a venda: cancela nota, títulos, faturamento e a OS"
                >
                  <XCircle className="h-3.5 w-3.5 mr-1" /> Cancelar tudo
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

      {/* ================= CANCELAR FATURAMENTO ================= */}
      <Dialog open={cancelarFatModal} onOpenChange={setCancelarFatModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <Undo2 className="h-5 w-5" /> Cancelar o faturamento de {cancelarFatOrder?.code}?
            </DialogTitle>
            <DialogDescription>
              A OS <strong>continua</strong>. As peças voltam para reserva e os títulos são
              cancelados. O botão <strong>Faturar</strong> só volta depois que a SEFAZ confirmar o
              cancelamento da nota.
            </DialogDescription>
          </DialogHeader>

          {/* A NOTA: o que vai acontecer com cada documento fiscal. */}
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            Vai pedir o cancelamento da <strong>NF-e (produto)</strong> e da{' '}
            <strong>NFS-e (serviço)</strong> desta OS. Os <strong>títulos a receber</strong> também
            são cancelados. O cancelamento da nota só vale depois que a SEFAZ homologar.
          </div>

          {/* O ESTOQUE: é a pergunta que o dono pediu (28/12) — a peça volta ou o
              cliente levou? A resposta muda o estoque de verdade. */}
          <div className="space-y-2 rounded-md border p-3">
            <Label className="text-sm font-medium">O produto volta para o estoque?</Label>
            <label className="flex items-start gap-2 cursor-pointer text-sm">
              <input
                type="radio"
                className="mt-1"
                checked={cancelarFatDevolverEstoque}
                onChange={() => setCancelarFatDevolverEstoque(true)}
              />
              <span>
                <strong>Sim, volta para o estoque</strong>
                <span className="block text-xs text-muted-foreground">
                  A baixa é estornada e a peça fica reservada de novo para esta OS.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer text-sm">
              <input
                type="radio"
                className="mt-1"
                checked={!cancelarFatDevolverEstoque}
                onChange={() => setCancelarFatDevolverEstoque(false)}
              />
              <span>
                <strong>Não, o cliente levou</strong>
                <span className="block text-xs text-muted-foreground">
                  A peça não volta ao estoque nem a reserva. Use quando o produto já saiu com o
                  cliente.
                </span>
              </span>
            </label>
          </div>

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

      {/* ================= ENVIAR NOTA ================= */}
      {/* zIndex 130: precisa ficar ACIMA do dialogo de faturamento (z-50 do
          shadcn) e do da maquininha (120). */}
      <EnviarNotaDialog
        open={enviarNotaModal}
        onClose={() => {
          setEnviarNotaModal(false)
          setEnviarNotaOrder(null)
        }}
        orderId={enviarNotaOrder?.id || ''}
        orderCode={String((enviarNotaOrder as any)?.code || '')}
        zIndex={130}
      />

      {/* ================= MAQUININHA ================= */}
      {/* NÃO depende de selectedOrder: o botão "Cobrar na maquininha" também
          existe dentro do modal de FATURAR, que abre direto da lista. */}
      <MaquininhaDialog
        open={maquininhaModal}
        onClose={() => {
          setMaquininhaModal(false)
          setCobrancaMaquininha(null)
        }}
        orderId={cobrancaMaquininha?.orderId || selectedOrder?.id || faturarOrder?.id || ''}
        orderCode={
          cobrancaMaquininha?.orderCode ||
          String((selectedOrder as any)?.code || (faturarOrder as any)?.code || '')
        }
        amount={
          cobrancaMaquininha
            ? cobrancaMaquininha.amount
            : Number((selectedOrder as any)?.total || (faturarOrder as any)?.total || 0)
        }
        method={cobrancaMaquininha?.method}
        installments={cobrancaMaquininha?.installments}
        preselectedTerminal={cobrancaMaquininha?.terminal}
        // Z-INDEX ALTO (fix 27/12): declarado ANTES do modal de Faturar; sem
        // z-index maior o diálogo abriria ATRÁS e o clique cairia na tela de baixo.
        zIndex={120}
        onErro={(msg: string) => {
          setErroMaquininha(msg)
        }}
        onPago={() => {
          setErroMaquininha('')
          setCobrancaMaquininha(null)
          void loadData()
        }}
      />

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
          <div className="space-y-3">
            {pixGerando ? (
              <p className="text-sm text-slate-500">Gerando o código Pix...</p>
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

      {/* ================= VOLTAR PARA ORÇAMENTO ================= */}
      <Dialog
        open={!!orderToReabrir}
        onOpenChange={(open) => {
          if (!open && !reabrindo) {
            setOrderToReabrir(null)
            setReabrirErro('')
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <Undo2 className="h-5 w-5" /> Voltar {orderToReabrir?.code} para orçamento?
            </DialogTitle>
            <DialogDescription className="pt-1 text-slate-600 text-sm leading-relaxed">
              A OS é cancelada e a reserva das peças volta ao estoque. O orçamento que a gerou abre
              de novo para edição — você ajusta o que precisa, salva e aprova outra vez, e uma OS
              nova nasce.
              <br />
              <br />
              <strong>Nada é perdido.</strong> Só não dá para fazer isso depois de faturar.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-600">
              Motivo (opcional, fica gravado)
            </label>
            <textarea
              value={reabrirMotivo}
              onChange={(e) => setReabrirMotivo(e.target.value)}
              rows={2}
              placeholder="Ex.: furou estoque, cliente trocou a marca da peça..."
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
            {reabrirErro && (
              <p className="rounded-md bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                {reabrirErro}
              </p>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOrderToReabrir(null)}
              disabled={reabrindo}
            >
              Não, manter a OS
            </Button>
            <Button
              type="button"
              onClick={handleConfirmReabrir}
              disabled={reabrindo}
              className="bg-amber-600 hover:bg-amber-700 text-white"
            >
              {reabrindo ? 'Cancelando...' : 'Sim, voltar para orçamento'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= CANCELAR TUDO ================= */}
      <Dialog
        open={!!orderToCancelarTudo}
        onOpenChange={(open) => {
          if (!open && !cancelandoTudo) {
            setOrderToCancelarTudo(null)
            setCancelTudoAvisos([])
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700">
              <XCircle className="h-5 w-5" /> Cancelar tudo de {orderToCancelarTudo?.code}?
            </DialogTitle>
            <DialogDescription className="pt-1 text-slate-600 text-sm leading-relaxed">
              Desfaz a venda inteira, nesta ordem:
            </DialogDescription>
          </DialogHeader>
          <ol className="list-decimal pl-5 text-sm text-slate-700 space-y-1">
            <li>cancela a nota fiscal (se já foi emitida)</li>
            <li>cancela os títulos a receber — boleto, cartão, pix</li>
            <li>devolve as peças ao estoque</li>
            <li>a OS volta para aberta</li>
          </ol>
          <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
            Se o cliente pagou no <strong>cartão</strong>, o estorno é feito por você na maquininha
            do Mercado Pago — o CRM não consegue devolver o dinheiro no cartão.
          </div>
          <div className="space-y-2">
            <label className="text-xs font-semibold text-slate-600">Motivo</label>
            <textarea
              value={cancelTudoMotivo}
              onChange={(e) => setCancelTudoMotivo(e.target.value)}
              rows={2}
              placeholder="Ex.: cliente desistiu do serviço..."
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
            {cancelTudoAvisos.length > 0 && (
              <div className="rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-800 space-y-1">
                {cancelTudoAvisos.map((a, i) => (
                  <p key={i}>• {a}</p>
                ))}
              </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOrderToCancelarTudo(null)}
              disabled={cancelandoTudo}
            >
              Fechar
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleConfirmCancelarTudo}
              disabled={cancelandoTudo}
            >
              {cancelandoTudo ? 'Cancelando...' : 'Sim, cancelar tudo'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!orderToCancel} onOpenChange={(open) => !open && setOrderToCancel(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-700">
              <Ban className="h-5 w-5" /> Cancelar a OS {orderToCancel?.code}?
            </DialogTitle>
            <DialogDescription>
              Cancela a OS inteira: as peças voltam ao estoque <strong>sem reserva</strong> e o
              orçamento que a gerou <strong>volta a ficar aberto para edição</strong>. Se você quer
              apenas desfazer a venda e manter a OS, use "Cancelar faturamento".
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

      {/* ================= FRETE ================= */}
      <Dialog open={freteModal} onOpenChange={(o) => !o && !salvandoFrete && setFreteModal(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Truck className="h-5 w-5 text-fuchsia-600" /> Frete de {freteOrder?.code}
            </DialogTitle>
            <DialogDescription>
              O frete entra nesta OS <strong>antes</strong> de faturar. Depois da nota autorizada
              nao da para mudar: o XML esta fechado na SEFAZ.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-2 rounded-md border p-3">
              <Label className="text-sm font-medium">Quem paga o transporte?</Label>

              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  className="mt-1"
                  checked={freteModo === 'sem_frete'}
                  onChange={() => setFreteModo('sem_frete')}
                />
                <span>
                  <strong>Sem frete</strong>
                  <span className="block text-xs text-muted-foreground">
                    O cliente retira no balcao. Nada de frete na nota.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  className="mt-1"
                  checked={freteModo === 'cif'}
                  onChange={() => setFreteModo('cif')}
                />
                <span>
                  <strong>CIF — cobramos e repassamos a transportadora</strong>
                  <span className="block text-xs text-muted-foreground">
                    Voce contrata a transportadora, cobra do cliente e repassa. O valor soma no
                    total da nota e entra na base do ICMS (modFrete 0).
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer text-sm">
                <input
                  type="radio"
                  className="mt-1"
                  checked={freteModo === 'fob'}
                  onChange={() => setFreteModo('fob')}
                />
                <span>
                  <strong>FOB — o cliente paga a transportadora</strong>
                  <span className="block text-xs text-muted-foreground">
                    O cliente contrata e paga direto. Na nota o frete e zero e nao entra no total
                    (modFrete 1).
                  </span>
                </span>
              </label>
            </div>

            {freteModo !== 'sem_frete' && (
              <>
                <div className="space-y-1">
                  <Label className="text-sm">
                    Valor do frete {freteModo === 'fob' ? '(informativo)' : 'cobrado'}
                  </Label>
                  <Input
                    value={freteValor}
                    onChange={(e) => setFreteValor(e.target.value)}
                    placeholder="ex.: 150,00"
                    inputMode="decimal"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-sm">Transportadora (opcional)</Label>
                  <Input
                    value={freteTransportadora}
                    onChange={(e) => setFreteTransportadora(e.target.value)}
                    placeholder="ex.: Transportes Silva"
                  />
                </div>
              </>
            )}

            <div className="space-y-1">
              <Label className="text-sm">Observacao (opcional)</Label>
              <Input
                value={freteObservacao}
                onChange={(e) => setFreteObservacao(e.target.value)}
                placeholder="ex.: entrega em 2 dias uteis"
              />
            </div>

            {freteErro && (
              <div className="rounded-md bg-rose-50 border border-rose-200 p-2.5">
                <p className="text-xs text-rose-800">{freteErro}</p>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setFreteModal(false)}
              disabled={salvandoFrete}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={salvarFrete}
              disabled={salvandoFrete}
              className="bg-fuchsia-600 hover:bg-fuchsia-700 text-white"
            >
              {salvandoFrete ? 'Gravando...' : 'Gravar frete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= IMPRIMIR NOTA ================= */}
      <Dialog open={notaModal} onOpenChange={(o) => !o && setNotaModal(false)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Printer className="h-5 w-5 text-slate-700" /> Nota de {notaOrder?.code}
            </DialogTitle>
            <DialogDescription>
              O PDF que o worker gerou e enviou ao CRM. Abre em outra aba para imprimir ou salvar.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            {carregandoNotas && (
              <p className="text-sm text-muted-foreground">Procurando os PDFs...</p>
            )}

            {!carregandoNotas &&
              notasDaOs.map((n) => (
                <div
                  key={n.id}
                  className="flex items-center justify-between rounded-md border p-3 text-sm"
                >
                  <div>
                    <p className="font-medium">
                      {n.tipo === 'nfse-doc' ? 'NFS-e (servico)' : 'DANFE da NF-e (produto)'}
                    </p>
                    {n.nome && <p className="text-xs text-muted-foreground">{n.nome}</p>}
                    {n.chave && (
                      <p className="text-[11px] text-muted-foreground break-all">
                        Chave: {n.chave}
                      </p>
                    )}
                  </div>
                  <Button type="button" size="sm" onClick={() => imprimirNota(n)}>
                    <Printer className="h-3.5 w-3.5 mr-1" /> Abrir PDF
                  </Button>
                </div>
              ))}

            {notaErro && (
              <div className="rounded-md bg-amber-50 border border-amber-200 p-3">
                <p className="text-xs text-amber-900">{notaErro}</p>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setNotaModal(false)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= FATURAR (pagamento por item) ================= */}
      <Dialog open={faturarModal} onOpenChange={setFaturarModal}>
        <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Faturar {faturarOrder?.code || 'OS'}</DialogTitle>
            <DialogDescription>
              {faturarOrder?.client_name} — uma forma de pagamento para a venda toda. Os itens
              abaixo são para conferência.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <Label className="text-xs uppercase text-slate-500">Faturar manualmente</Label>
              {/* 15/12: o normal e cobrar na maquina e o pagamento faturar a OS.
                  Aqui so boleto; as outras formas so com senha de ADMIN. */}
              <div className="rounded bg-emerald-50 border border-emerald-200 px-2.5 py-2 text-[11px] text-emerald-900">
                <strong>Boleto</strong> fatura por aqui. Cartao, Pix e dinheiro entram pelo
                <strong> Cobrar na maquininha</strong> - o recebimento fatura a OS sozinho.
              </div>
              {pedeSenhaAdmin ? (
                <div className="rounded border border-amber-300 bg-amber-50 p-2.5 space-y-1.5">
                  <p className="text-[11px] text-amber-900">
                    <strong>A maquina falhou e o cliente pagou por fora?</strong> Um administrador
                    confirma a senha e libera.
                  </p>
                  <div className="flex gap-1.5">
                    <Input
                      type="password"
                      autoComplete="new-password"
                      name="rpa-senha-admin"
                      value={senhaAdmin}
                      onChange={(e) => setSenhaAdmin(e.target.value)}
                      placeholder="Senha do administrador"
                      className="h-8 text-xs"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void conferirSenhaAdmin()
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 text-xs bg-amber-600 hover:bg-amber-700"
                      onClick={() => void conferirSenhaAdmin()}
                      disabled={conferindoSenha}
                    >
                      {conferindoSenha ? 'Conferindo...' : 'Liberar'}
                    </Button>
                  </div>
                  {senhaErro && <p className="text-[11px] text-rose-700">{senhaErro}</p>}
                </div>
              ) : (
                <div className="rounded border border-emerald-400 bg-emerald-50 p-2.5 space-y-1.5">
                  <p className="text-[11px] text-emerald-900">
                    <strong>Liberado por senha de administrador.</strong> Escreva o motivo - ele
                    fica gravado na OS.
                  </p>
                  <Input
                    value={motivoForcar}
                    onChange={(e) => setMotivoForcar(e.target.value)}
                    placeholder="Motivo: ex. maquina nao conectou, cliente pagou em dinheiro"
                    className="h-8 text-xs"
                  />
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant={pagamentoVenda.method === 'pix' ? 'default' : 'outline'}
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('pix', 1)}
                  disabled={bloqueadoPorMaquina}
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
                  disabled={bloqueadoPorMaquina}
                >
                  Débito
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={pagamentoVenda.method === 'credito' ? 'default' : 'outline'}
                  className="text-xs h-7"
                  onClick={() => aplicarEmTodos('credito', 1)}
                  disabled={bloqueadoPorMaquina}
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
                  disabled={bloqueadoPorMaquina}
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
                  disabled={bloqueadoPorMaquina}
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
                  disabled={bloqueadoPorMaquina}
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

            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs uppercase text-slate-500">Maquininhas</Label>
                <button
                  type="button"
                  className="text-[11px] text-blue-600 hover:underline"
                  onClick={carregarMaquininhas}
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
                        ? 'está em modo autônomo: ligue o modo PDV para ela receber cobrança do CRM'
                        : m.in_use
                          ? 'está em uso' +
                            (m.in_use_by_name ? ' por ' + m.in_use_by_name : '') +
                            ' agora'
                          : ''
                    return (
                      <button
                        key={m.id}
                        type="button"
                        disabled={!disponivel}
                        title={disponivel ? 'Pode cobrar nesta máquina' : 'Indisponível: ' + motivo}
                        onClick={() => setTerminalEscolhido(m.id)}
                        className={
                          'flex items-center gap-2 rounded border px-2.5 py-1.5 text-left text-xs transition ' +
                          (ativo
                            ? 'border-violet-600 bg-violet-600 text-white'
                            : disponivel
                              ? 'border-emerald-300 bg-white hover:border-violet-500'
                              : 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400')
                        }
                      >
                        <span
                          className={
                            'h-2 w-2 shrink-0 rounded-full ' +
                            (ativo ? 'bg-white' : disponivel ? 'bg-emerald-500' : 'bg-slate-300')
                          }
                        />
                        <span>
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

              {maquininhas.length > 0 &&
                !terminalEscolhido &&
                (ehCartaoVenda ? (
                  <p className="text-[11px] text-amber-700">
                    Escolha em qual maquininha o cartão vai passar.
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Só é usada quando a forma de pagamento for cartão.
                  </p>
                ))}
            </div>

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

            {/* O frete CIF aparece no faturamento para ele ver que a nota vai
                sair com o valor somado — e o total a receber tambem. */}
            {(faturarOrder as any)?.frete_modo === 'cif' && (
              <div className="flex items-center justify-between rounded-lg border border-fuchsia-300 bg-fuchsia-50 px-3 py-2 text-sm">
                <span className="text-fuchsia-900 flex items-center gap-1.5">
                  <Truck className="h-4 w-4" /> Frete CIF (vai na nota)
                </span>
                <span className="font-semibold text-fuchsia-900">
                  {formatCurrency(Number((faturarOrder as any)?.frete_valor || 0))}
                </span>
              </div>
            )}

            {/* Total, taxa e o que cai na conta. */}
            {pagamentoVenda.method && (
              <div className="rounded-lg border border-slate-300 bg-slate-50 p-3 space-y-1">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">Total da venda</span>
                  <span className="font-semibold">{formatCurrency(resumoPagamento().bruto)}</span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-600">
                    Taxa {rotuloForma(pagamentoVenda.method, pagamentoVenda.installments)}
                  </span>
                  <span className="text-rose-700">− {formatCurrency(resumoPagamento().taxa)}</span>
                </div>
                <div className="flex items-center justify-between border-t border-slate-200 pt-2">
                  <span className="text-sm font-medium text-slate-700">Cai na conta</span>
                  <span className="text-lg font-bold text-emerald-700">
                    {formatCurrency(resumoPagamento().liquido)}
                  </span>
                </div>
              </div>
            )}

            {pagamentoVenda.method === 'boleto' && (
              <div className="space-y-2">
                <Label className="text-sm">Vencimento do boleto</Label>
                <div className="flex flex-wrap gap-1.5">
                  {[7, 10, 14, 28].map((d) => {
                    const ativo = boletoPrazos.length === 1 && boletoPrazos[0] === d
                    return (
                      <Button
                        key={d}
                        type="button"
                        size="sm"
                        variant={ativo ? 'default' : 'outline'}
                        className="text-xs h-7"
                        onClick={() => setBoletoPrazos([d])}
                      >
                        {d} dias
                      </Button>
                    )
                  })}
                  <Button
                    type="button"
                    size="sm"
                    variant={boletoPrazos.length === 2 ? 'default' : 'outline'}
                    className="text-xs h-7"
                    onClick={() => setBoletoPrazos([14, 28])}
                  >
                    2x — 14 e 28 dias
                  </Button>
                </div>
                <p className="text-xs text-slate-500">
                  {boletoPrazos.length === 2
                    ? 'Sai em 2 boletos: um vence em 14 dias e o outro em 28, cada um com metade do valor.'
                    : 'Sai 1 boleto vencendo em ' + boletoPrazos[0] + ' dias.'}
                </p>
              </div>
            )}

            <div className="space-y-1.5">
              <Label className="text-sm font-semibold">Documento</Label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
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
                  <span className="text-[10px] opacity-70">só serviço</span>
                </Button>
                <Button
                  type="button"
                  variant={faturarFiscal === 'nfe' ? 'default' : 'outline'}
                  onClick={() => setFaturarFiscal('nfe')}
                  className="text-xs h-auto py-2 flex-col gap-0.5"
                >
                  <span className="font-semibold">NF-e</span>
                  <span className="text-[10px] opacity-70">só produto</span>
                </Button>
                <Button
                  type="button"
                  variant={faturarFiscal === 'nfse_nfe' ? 'default' : 'outline'}
                  onClick={() => setFaturarFiscal('nfse_nfe')}
                  className="text-xs h-auto py-2 flex-col gap-0.5 border-emerald-400"
                >
                  <span className="font-semibold">NFS-e + NF-e</span>
                  <span className="text-[10px] opacity-70">as duas</span>
                </Button>
              </div>
              <p className="text-xs text-slate-500">
                {faturarFiscal === 'romaneio'
                  ? 'Romaneio: baixa o estoque e gera o título, mas não emite nota. Não se combina com nota.'
                  : faturarFiscal === 'nfse_nfe'
                    ? 'As duas notas: NFS-e para os serviços e NF-e para as peças.'
                    : 'A nota fica pendente até os dados fiscais existirem. Estoque e título são gerados agora.'}
              </p>
            </div>

            {faturarItens.some((x) => x.method === 'pix') && (
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={enviarPixAoFaturar}
                  onChange={(e) => setEnviarPixAoFaturar(e.target.checked)}
                  className="mt-0.5"
                />
                <span>Enviar o código Pix no WhatsApp do cliente ao faturar</span>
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
            {/* COBRAR NA MAQUININHA direto do FATURAR (pedido dele 15/12) */}
            {ehCartaoVenda && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setCobrancaMaquininha({
                    orderId: faturarOrder?.id || '',
                    orderCode: String((faturarOrder as any)?.code || ''),
                    amount: resumoPagamento().bruto || Number((faturarOrder as any)?.total || 0),
                    method: pagamentoVenda.method,
                    installments: pagamentoVenda.installments,
                    terminal: terminalEscolhido,
                  })
                  setErroMaquininha('')
                  setMaquininhaModal(true)
                }}
                className="text-xs text-violet-700 border-violet-300"
                title="Manda o valor para a maquininha agora"
              >
                <CreditCard className="h-3.5 w-3.5 mr-1" /> Cobrar na maquininha
              </Button>
            )}
            <Button
              type="button"
              onClick={confirmarFaturar}
              // Só desabilita enquanto está enviando. Travar por regra era o
              // "erro em silêncio" reclamado em 27/12.
              disabled={faturando}
              className="bg-emerald-600 hover:bg-emerald-700"
            >
              {faturando ? 'Faturando...' : 'OK, faturar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
