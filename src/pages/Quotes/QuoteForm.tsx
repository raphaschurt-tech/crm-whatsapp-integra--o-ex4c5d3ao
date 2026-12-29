import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useTabState } from '@/hooks/use-tab-state'
import {
  Plus,
  Trash2,
  AlertCircle,
  Save,
  MessageCircle,
  RefreshCw,
  Send,
  Wrench,
} from 'lucide-react'
import {
  getCustomers,
  createCustomer,
  updateCustomer,
  findCustomerByPhone,
} from '@/services/customers'
import { getProducts } from '@/services/products'
import { getSettings } from '@/services/settings'
import {
  getQuote,
  getQuoteItems,
  createQuoteWithItems,
  updateQuoteWithItems,
  findRecentDuplicateQuote,
  getServices,
} from '@/services/quotes'
import { lookupStock } from '@/services/stock'
import { Customer, Product, Quote, QuoteItem, Service } from '@/types/crm'
import { formatCurrency } from '@/lib/whatsapp'
import { SendQuoteDialog } from '@/components/Quotes/SendQuoteDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { CustomerSearchCombobox } from '@/components/Quotes/CustomerSearchCombobox'
import { ProductSearchCombobox } from '@/components/Quotes/ProductSearchCombobox'
import pb from '@/lib/pocketbase/client'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'

interface ItemRow {
  id?: string
  item_type: 'produto' | 'servico'
  product: string
  // Servico: descricao livre (o que ele digita) e servico do cadastro (opcional)
  service_description: string
  service: string
  quantity: number
  unit_price: number
  total: number
}

const itemProduto = (): ItemRow => ({
  item_type: 'produto',
  product: '',
  service_description: '',
  service: '',
  quantity: 1,
  unit_price: 0,
  total: 0,
})

const itemServico = (): ItemRow => ({
  item_type: 'servico',
  product: '',
  service_description: '',
  service: '',
  quantity: 1,
  unit_price: 0,
  total: 0,
})

export default function QuoteForm() {
  const { id } = useParams()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  // PEDIDO (01/12, por voz): "quando eu saísse da tela e voltasse, o que eu
  // estava fazendo não se perca". Ao trocar de aba o formulário é desmontado e
  // os itens lançados voltavam vazios (o carregamento sempre dava setItems de
  // uma linha em branco). O rascunho vive agora no estado da própria aba
  // (TabsContext, que já persiste em sessionStorage) e é restaurado ao voltar.
  const { markDirty, setTabState, tabState } = useTabState<{
    quoteDraft?: {
      customer?: string
      items?: ItemRow[]
      discount?: number
      notes?: string
    }
  }>()

  const [customers, setCustomers] = useState<Customer[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [services, setServices] = useState<Service[]>([])

  const [selectedCustomer, setSelectedCustomer] = useState(searchParams.get('customerId') || '')
  const [items, setItems] = useState<ItemRow[]>([])
  const [discount, setDiscount] = useState<number>(0)
  const [notes, setNotes] = useState<string>('')
  // VEICULO (pedido de 05/12): carro, placa e quilometragem no orcamento —
  // o mesmo veiculo segue para a OS quando o orcamento e aprovado.
  const [vehicle, setVehicle] = useState<string>('')
  const [vehiclePlate, setVehiclePlate] = useState<string>('')
  const [vehicleKm, setVehicleKm] = useState<string>('')
  const [buscandoPlaca, setBuscandoPlaca] = useState(false)
  // FRETE NO ORÇAMENTO (29/12/2026) — pedido do dono por escrito:
  //   "até no orçamento podemos lançar o frete para OS já vir com frete"
  // Mesmo vocabulário da OS (migrations 0285/0291): sem_frete | cif | fob.
  // O valor NÃO entra em `total`: o cliente aprova o total que vê, e o frete
  // vira título próprio no faturamento (regra de 28/12). Na nota ele entra em
  // vFrete quando é CIF, e aí sim soma no vNF.
  const [freteModo, setFreteModo] = useState<'sem_frete' | 'cif' | 'fob'>('sem_frete')
  const [freteValor, setFreteValor] = useState<string>('')
  const [freteTransportadora, setFreteTransportadora] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  // Erro visível na tela (pedido 02/12: "cliquei em enviar e não dá erro nenhum").
  // O toast pode passar despercebido, então o motivo fica escrito acima dos botões.
  const [saveError, setSaveError] = useState<string | null>(null)

  // New Customer Modal
  const [newCustomerModal, setNewCustomerModal] = useState(false)
  const [newCustName, setNewCustomerName] = useState('')
  const [newCustPhone, setNewCustomerPhone] = useState('')
  // Erro do cadastro rapido visivel na tela (07/12/2026: o modal ficava mudo)
  const [newCustError, setNewCustError] = useState<string | null>(null)
  const [criandoCliente, setCriandoCliente] = useState(false)

  // Modal de envio pós-salvamento
  const [sendDialogQuote, setSendDialogQuote] = useState<{
    quote: Quote
    items: QuoteItem[]
  } | null>(null)

  // Confirmação de duplicidade recente
  const [duplicateWarningQuote, setDuplicateWarningQuote] = useState<{
    quote: Quote
    andSendWhatsApp: boolean
    customerId: string
  } | null>(null)

  const isEditing = Boolean(id)

  // ⭐ TRAVA (decisão dele 08/12): orçamento aprovado / que já virou OS NÃO se
  // edita mais. Só abre para edição enquanto está em rascunho/enviado/rejeitado.
  // Para mexer depois de aprovado: cancelar a OS -> o orçamento volta a aberto.
  const [travadoPorAprovacao, setTravadoPorAprovacao] = useState(false)

  const [loadError, setLoadError] = useState<string | null>(null)

  // Marca que os itens vieram do rascunho (evita que a gravação automática
  // apague o rascunho antes de a lista de produtos terminar de carregar).
  const [isDraftRestored, setIsDraftRestored] = useState(false)

  // Ref com o rascunho sempre atualizado: `loadData` roda uma vez, no primeiro
  // render, e ali `tabState` ainda está vazio. Este ref entrega o valor certo.
  const draftRef = useRef<{
    customer?: string
    items?: ItemRow[]
    discount?: number
    notes?: string
  }>({})
  draftRef.current = tabState.quoteDraft || {}

  const loadData = async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const [allCusts, pList, appSettings, svcList] = await Promise.all([
        getCustomers(),
        getProducts(),
        getSettings(),
        getServices(),
      ])
      // Seleção de cliente deve listar APENAS contatos com customer_type = Cliente ou Ambos
      const cList = allCusts.filter((c) => {
        const t = (c.customer_type || '').toLowerCase()
        return t === 'cliente' || t === 'ambos'
      })
      setCustomers(cList)
      setProducts(pList)
      // So servico ativo aparece para escolher
      setServices(svcList.filter((s) => s.active !== false))
      // A busca de produto do orçamento NÃO usa a lista branca de famílias (settings.allowed_families):
      // ela é uma trava da IA de atendimento, para não oferecer insumo ao cliente.
      // Aqui quem escolhe é o Raphael, e a lista branca escondia item de venda real —
      // inclusive produto sem família cadastrada (ex.: BUCHA OPALA 2032/2034) e família
      // adicionada depois da lista (SSANGYONG, LAND ROVER...). Regra: mesma busca da tela de Produtos.
      void appSettings

      if (id) {
        const q = await getQuote(id)
        // Orçamento já aprovado ou já com OS é somente leitura. A tela avisa e
        // manda cancelar a OS; também bloqueia o salvar.
        const st = String((q as any).status || '').toLowerCase()
        setTravadoPorAprovacao(st === 'aprovado' || st === 'pago')
        setSelectedCustomer(q.customer)
        setDiscount(q.discount || 0)
        setNotes(q.notes || '')
        setVehicle((q as any).vehicle || '')
        setVehiclePlate((q as any).vehicle_plate || '')
        setVehicleKm((q as any).vehicle_km ? String((q as any).vehicle_km) : '')
        const fmQ = String((q as any).frete_modo || 'sem_frete')
        setFreteModo(fmQ === 'cif' || fmQ === 'fob' ? (fmQ as 'cif' | 'fob') : 'sem_frete')
        const fvQ = Number((q as any).frete_valor || 0)
        setFreteValor(fvQ > 0 ? String(fvQ).replace('.', ',') : '')
        setFreteTransportadora(String((q as any).frete_transportadora || ''))

        const qItems = await getQuoteItems(id)
        setItems(
          qItems.map((qi) => ({
            id: qi.id,
            item_type: qi.item_type === 'servico' ? 'servico' : 'produto',
            product: qi.product || '',
            service_description: qi.service_description || '',
            service: qi.service || '',
            quantity: qi.quantity,
            unit_price: qi.unit_price,
            total: qi.total,
          })),
        )
      } else {
        // Restaura o rascunho da aba, se houver. Sem isso, trocar de aba e
        // voltar apagava os produtos já lançados (01/12).
        // ⚠️ Lê de `draftRef` (sempre o valor mais novo), NÃO de `tabState`:
        // `loadData` é criado no primeiro render e captura o `tabState` daquele
        // momento, que é vazio. Era por isso que o rascunho era gravado mas não
        // voltava ao reabrir a aba.
        const d = draftRef.current
        if (d && Array.isArray(d.items) && d.items.length > 0) {
          setSelectedCustomer(d.customer || searchParams.get('customerId') || '')
          setItems(d.items)
          setDiscount(Number(d.discount) || 0)
          setNotes(d.notes || '')
          setIsDraftRestored(true)
          toast({ title: 'Retomei o orçamento que você estava montando.' })
        } else {
          setItems([itemProduto()])
        }
      }
    } catch (e: any) {
      console.error(e)
      setLoadError(e?.message || 'Falha ao carregar dados do formulário.')
      toast({ title: 'Erro ao carregar dados', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [id])

  // ---------- Rascunho na aba (não perder o que já foi lançado) ----------
  // PEDIDO (01/12, por voz): "quando eu saísse da tela e voltasse, ou trocasse
  // de aba, o que eu estava fazendo não se perca". Trocou de aba? O formulário
  // é desmontado e, ao voltar, os produtos sumiam. Agora cada mudança vai para
  // o estado da aba (TabsContext, já persistido em sessionStorage) e é
  // restaurada ao montar. Só orçamento NOVO: em edição os dados vêm do banco.
  // ⚠️ ARMADILHA (01/12): `setTabState` NÃO pode entrar nas dependências deste
  // efeito. Ele atualiza o estado da aba -> a aba muda -> o contexto re-renderiza
  // -> `setTabState` ganha nova identidade -> efeito roda de novo -> grava ->
  // loop infinito. O resultado era a tela TRAVADA: o endereço mudava mas nada
  // renderizava, e nenhuma outra aba abria. Por isso o efeito depende só dos
  // dados. A gravação é barata e compara o conteúdo antes de escrever de novo.
  useEffect(() => {
    if (id) return
    if (loading) return
    const temConteudo =
      items.length > 1 ||
      Boolean(items[0]?.product) ||
      Boolean(items[0]?.service_description) ||
      Boolean(selectedCustomer) ||
      Boolean(notes) ||
      Number(discount) > 0
    if (!temConteudo) return
    const atual = tabState.quoteDraft
    if (
      atual &&
      JSON.stringify(atual.items) === JSON.stringify(items) &&
      (atual.customer || '') === (selectedCustomer || '') &&
      Number(atual.discount || 0) === Number(discount || 0) &&
      (atual.notes || '') === (notes || '')
    ) {
      return
    }
    setTabState({
      quoteDraft: {
        customer: selectedCustomer,
        items,
        discount,
        notes,
      },
    })
  }, [items, selectedCustomer, discount, notes, loading, id])

  // ---- PLACA: puxa o carro quando a placa esta completa ----
  // Nao existe API publica gratuita de placa (testado em 05/12). A rota do CRM
  // ja esta pronta: se houver token em Configuracoes ela puxa; sem token, avisa
  // e o veiculo fica digitado na mao. Nenhum dos dois atrapalha o orcamento.
  const consultarPlaca = async (valor: string) => {
    const placa = valor.toUpperCase().replace(/[^A-Z0-9]/g, '')
    if (placa.length !== 7) return
    setBuscandoPlaca(true)
    try {
      const r = await pb.send<any>('/backend/v1/lookup/placa?placa=' + placa, { method: 'GET' })
      if (r && r.ok && (r.marca || r.modelo)) {
        const veiculo = [r.marca, r.modelo, r.ano_modelo || r.ano].filter(Boolean).join(' ')
        if (!vehicle.trim()) setVehicle(veiculo)
        markDirty(true)
        toast({ title: 'Veiculo carregado pela placa', description: veiculo })
      } else if (r && r.sem_provedor) {
        toast({
          title: 'Consulta de placa indisponivel',
          description: 'Digite o veiculo na mao — a consulta precisa de um token pago.',
        })
      }
    } catch (err) {
      /* a consulta nunca pode travar o orcamento */
    } finally {
      setBuscandoPlaca(false)
    }
  }

  const handleCustomerChange = (val: string) => {
    setSelectedCustomer(val)
    markDirty(true)
  }

  const handleProductChange = (index: number, productId: string) => {
    markDirty(true)
    const prod = products.find((p) => p.id === productId)
    // Se sem estoque (stock_quantity <= 0 ou nulo), não pré-preencher preço (fica 0 até colaborador digitar)
    const hasStock = Boolean(prod && prod.stock_quantity && prod.stock_quantity > 0)
    const price = hasStock && prod ? prod.price : 0
    setItems((prev) => {
      const next = [...prev]
      next[index] = {
        ...next[index],
        product: productId,
        unit_price: price,
        total: price * next[index].quantity,
      }
      return next
    })
  }

  const handleQuantityChange = (index: number, qty: number) => {
    markDirty(true)
    const q = Math.max(1, qty)
    setItems((prev) => {
      const next = [...prev]
      next[index] = {
        ...next[index],
        quantity: q,
        total: next[index].unit_price * q,
      }
      return next
    })
  }

  const handlePriceChange = (index: number, price: number) => {
    markDirty(true)
    setItems((prev) => {
      const next = [...prev]
      next[index] = {
        ...next[index],
        unit_price: price,
        total: price * next[index].quantity,
      }
      return next
    })
  }

  const handleAddItem = () => {
    markDirty(true)
    setItems((prev) => [...prev, itemProduto()])
  }

  const handleAddService = () => {
    markDirty(true)
    setItems((prev) => [...prev, itemServico()])
  }

  // Ao escolher um servico ja cadastrado, preenche descricao e preco.
  const handleServiceChange = (index: number, serviceId: string) => {
    markDirty(true)
    const svc = services.find((s) => s.id === serviceId)
    setItems((prev) => {
      const next = [...prev]
      const price = svc && typeof svc.price === 'number' ? svc.price : 0
      next[index] = {
        ...next[index],
        service: serviceId,
        service_description: svc ? svc.name : next[index].service_description,
        unit_price: price,
        total: price * next[index].quantity,
      }
      return next
    })
  }

  // Descricao livre: e o texto que vai sair no orcamento e no PDF.
  const handleServiceDescriptionChange = (index: number, desc: string) => {
    markDirty(true)
    setItems((prev) => {
      const next = [...prev]
      next[index] = { ...next[index], service_description: desc }
      return next
    })
  }

  const handleRemoveItem = (index: number) => {
    markDirty(true)
    if (items.length <= 1) return
    setItems((prev) => prev.filter((_, i) => i !== index))
  }

  // Frete: aceita "25,50" como ele digita. Guarda em numero para o banco.
  const valorFreteNum = (() => {
    const bruto = String(freteValor || '')
      .replace(/\./g, '')
      .replace(',', '.')
    const n = parseFloat(bruto)
    return isNaN(n) || n < 0 ? 0 : Number(n.toFixed(2))
  })()

  const subtotal = items.reduce((sum, item) => sum + item.total, 0)
  const total = Math.max(0, subtotal - discount)

  // Servico vale pela descricao; produto vale pela escolha no catalogo.
  // ⚠️ Risco que NAO posso criar: ao editar orcamento antigo, se a lista de
  // produtos ainda nao carregou (ou o produto saiu do catalogo), marcar o item
  // como invalido o faria DESAPARECER ao salvar. Regra: o item vale se tem
  // produto escolhido; item novo (sem id) exige que o produto exista na lista.
  const isItemValido = (i: ItemRow) =>
    i.quantity > 0 &&
    (i.item_type === 'servico'
      ? i.service_description.trim().length > 0
      : Boolean(i.product) &&
        (!products.length || Boolean(i.id) || products.some((p) => p.id === i.product)))

  const handleQuickCreateCustomer = async () => {
    if (!newCustName || !newCustPhone) return
    setNewCustError(null)
    setCriandoCliente(true)
    try {
      const created = await createCustomer({
        name: newCustName.trim(),
        phone: newCustPhone.trim(),
        customer_type: 'Cliente',
      } as any)
      setCustomers((prev) => [...prev, created])
      setSelectedCustomer(created.id)
      setNewCustomerModal(false)
      setNewCustomerName('')
      setNewCustomerPhone('')
      toast({ title: 'Cliente criado com sucesso!' })
    } catch (e: any) {
      // ⚠️ 07/12/2026 — o modal ficava mudo e travado quando o telefone ja
      // existia: o log pegou 6 tentativas 400 'Ja existe um cadastro com este
      // telefone' e o catch nao mostrava nada.
      const msg = String(e?.message || e?.data?.message || 'Nao foi possivel criar o cliente.')
      if (e?.isDuplicate) {
        // Telefone ja cadastrado: usar o cadastro que existe, sem criar outro.
        try {
          const achado = await findCustomerByPhone(newCustPhone.trim())
          if (achado) {
            setCustomers((prev) =>
              prev.some((c) => c.id === achado.id) ? prev : [...prev, achado],
            )
            setSelectedCustomer(achado.id)
            setNewCustomerModal(false)
            setNewCustomerName('')
            setNewCustomerPhone('')
            toast({
              title: 'Esse telefone já tem cadastro',
              description: `Usei o cadastro de ${achado.name}.`,
            })
            return
          }
        } catch (_) {
          /* cai no aviso abaixo */
        }
      }
      setNewCustError(msg)
      toast({ title: 'Não consegui criar o cliente', description: msg, variant: 'destructive' })
    } finally {
      setCriandoCliente(false)
    }
  }

  const handleCheckStockInline = async (productId: string) => {
    const prod = products.find((p) => p.id === productId)
    if (!prod) return
    try {
      const res = await lookupStock(prod.sku)
      setProducts((prev) =>
        prev.map((p) => (p.id === productId ? { ...p, stock_quantity: res.quantity } : p)),
      )
      toast({
        title: 'Estoque atualizado',
        description: `${prod.name}: ${res.quantity} unidades disponíveis.`,
      })
    } catch (_) {
      toast({ title: 'Erro ao consultar estoque', variant: 'destructive' })
    }
  }

  // O cliente precisa vir por parâmetro: `handleSave` pode ter acabado de
  // criar o cadastro pelo telefone, e a variável local dele não existe aqui.
  const executeSave = async (andSendWhatsApp: boolean, clienteId: string) => {
    const validItems = items.filter(isItemValido)
    // TRAVA (08/12): aprovado já virou OS — não grava por cima.
    if (travadoPorAprovacao) {
      toast({
        title: 'Orçamento travado',
        description:
          'Este orçamento já foi aprovado e virou OS. Cancele a OS para voltar a editar.',
        variant: 'destructive',
      })
      return
    }
    setSaving(true)
    setSaveError(null)
    try {
      let savedQuote
      const statusToSet = andSendWhatsApp ? 'enviado' : isEditing ? undefined : 'rascunho'

      if (isEditing && id) {
        savedQuote = await updateQuoteWithItems(
          id,
          {
            customer: clienteId,
            subtotal,
            discount,
            total,
            notes,
            vehicle: vehicle.trim() || undefined,
            vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
            vehicle_km: vehicleKm ? Number(vehicleKm) : undefined,
            frete_modo: freteModo,
            frete_valor: freteModo === 'cif' ? valorFreteNum : 0,
            frete_transportadora: freteModo === 'sem_frete' ? '' : freteTransportadora.trim(),
            ...(statusToSet ? { status: statusToSet } : {}),
          } as any,
          validItems,
        )
      } else {
        savedQuote = await createQuoteWithItems(
          {
            customer: clienteId,
            subtotal,
            discount,
            total,
            notes,
            vehicle: vehicle.trim() || undefined,
            vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
            vehicle_km: vehicleKm ? Number(vehicleKm) : undefined,
            frete_modo: freteModo,
            frete_valor: freteModo === 'cif' ? valorFreteNum : 0,
            frete_transportadora: freteModo === 'sem_frete' ? '' : freteTransportadora.trim(),
            status: statusToSet || 'rascunho',
          } as any,
          validItems,
        )
      }

      // Se o orçamento foi salvo com status 'enviado', garantir que o lead vá para a coluna 'orcamento_enviado' no Pipeline
      if (statusToSet === 'enviado' && clienteId) {
        try {
          await updateCustomer(clienteId, {
            pipeline_status: 'orcamento_enviado',
          })
        } catch (pipeErr) {
          console.warn(
            'Erro ao atualizar pipeline_status do cliente para orcamento_enviado:',
            pipeErr,
          )
        }
      }

      toast({ title: 'Orçamento salvo com sucesso!' })
      markDirty(false)
      // Salvou: o rascunho da aba não serve mais (senão ele reaparece vazio na
      // próxima vez que abrir o formulário). Vale também para EDIÇÃO: o rascunho
      // fica na aba do navegador, não no orçamento, e reapareceria num novo.
      setTabState({ quoteDraft: undefined })

      if (andSendWhatsApp) {
        const cust = customers.find((c) => c.id === clienteId)
        const simulatedItems: QuoteItem[] = validItems.map((it, idx) => {
          const prodObj = products.find((p) => p.id === it.product)
          return {
            id: `temp_${idx}`,
            collectionId: 'quote_items',
            collectionName: 'quote_items',
            quote: savedQuote.id,
            // CORRECAO 15/12: o servico ia sem tipo e sem descricao, entao o
            // dialogo mostrava o item como "Item" e o PDF nao achava o texto.
            item_type: it.item_type,
            product: it.product,
            service: it.service,
            service_description: it.service_description,
            quantity: it.quantity,
            unit_price: it.unit_price,
            total: it.total,
            created: new Date().toISOString(),
            updated: new Date().toISOString(),
            expand: { product: prodObj },
          } as unknown as QuoteItem
        })

        setSendDialogQuote({
          quote: { ...savedQuote, expand: { customer: cust } },
          items: simulatedItems,
        })
        return
      }

      // REGRA DO DONO (16/12): salvou o orcamento, a tela fecha e volta para a
      // LISTA de orcamentos - tanto faz se e novo ou edicao, se foi rascunho ou
      // envio. Antes ia para a tela daquele orcamento e ele tinha de voltar.
      navigate('/orcamentos')
    } catch (e: any) {
      // Antes o catch engolia o motivo: o botão não fazia nada e a tela ficava
      // muda. Agora o erro real aparece escrito para ele e no console.
      const msg = e?.message || e?.data?.message || 'Não foi possível salvar o orçamento.'
      console.error('[QUOTE-SAVE-ERRO]', e)
      setSaveError(msg)
      toast({
        title: 'Erro ao salvar orçamento',
        description: msg,
        variant: 'destructive',
      })
    } finally {
      setSaving(false)
    }
  }

  const handleSave = async (andSendWhatsApp = false) => {
    if (saving || sendDialogQuote) return

    // Pedido dele (30/11): poder tirar orçamento sem parar para cadastrar.
    // Quando o orçamento vem da conversa (?customerId=) mas o contato ainda não
    // tem cadastro, o botão "Salvar" cai aqui. Antes isso só dizia
    // "Selecione um cliente" e ele perdia o que montou.
    // Se não houver nada escolhido, procura pelo telefone que ele digitou.
    let clienteId = selectedCustomer
    if (!clienteId) {
      const tel = (newCustPhone || '').trim()
      if (tel) {
        const achado = customers.find((c) => {
          const d = (c.phone || '').replace(/\D/g, '')
          return d && d === tel.replace(/\D/g, '')
        })
        if (achado) {
          clienteId = achado.id
          setSelectedCustomer(achado.id)
        } else {
          try {
            const nomeFinal = (newCustName || '').trim() || tel
            const criado = await createCustomer({
              name: nomeFinal,
              phone: tel,
              customer_type: 'Cliente',
            } as any)
            setCustomers((prev) => [...prev, criado])
            setSelectedCustomer(criado.id)
            clienteId = criado.id
            toast({
              title: 'Contato cadastrado',
              description: 'Cadastro mínimo criado. A documentação fica para o fechamento.',
            })
          } catch (e: any) {
            toast({
              title: 'Não foi possível cadastrar o contato',
              description: e?.message || 'Confira o telefone.',
              variant: 'destructive',
            })
            return
          }
        }
      } else {
        toast({
          title: 'Selecione um cliente',
          description: 'Escolha o cliente na lista ou digite o telefone para cadastrar na hora.',
          variant: 'destructive',
        })
        return
      }
    }
    const validItems = items.filter(isItemValido)
    if (validItems.length === 0) {
      setSaveError(
        'O orçamento está sem item válido: escolha o produto no catálogo, ou digite o serviço. Sem isso o cliente não tem o que aprovar.',
      )
      toast({
        title: 'Orçamento sem item — não vou salvar',
        description: 'Escolha o produto (ou digite o serviço). Orçamento vazio não pode ser salvo.',
        variant: 'destructive',
      })
      return
    }

    // Guarda de duplicidade: ao salvar, se já existir orçamento do mesmo cliente com o mesmo total criado nos últimos 2 minutos
    setSaving(true)
    try {
      const duplicate = await findRecentDuplicateQuote(
        clienteId,
        total,
        isEditing ? id : undefined,
        2,
      )

      if (duplicate) {
        setSaving(false)
        setDuplicateWarningQuote({
          quote: duplicate,
          andSendWhatsApp,
          customerId: clienteId,
        })
        return
      }
    } catch (checkErr) {
      console.warn('Erro na checagem de duplicidade preventiva:', checkErr)
    }

    await executeSave(andSendWhatsApp, clienteId)
  }

  if (loading) return <div className="p-8 text-center text-slate-500">Carregando formulário...</div>

  if (loadError) {
    return (
      <div className="p-8 max-w-md mx-auto text-center space-y-3 bg-white border border-red-200 rounded-xl">
        <p className="text-sm text-slate-700 font-medium">Erro ao carregar dados.</p>
        <p className="text-xs text-slate-500">{loadError}</p>
        <Button onClick={loadData} variant="outline" size="sm">
          Tentar novamente
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-slate-900">
          {isEditing ? 'Editar Orçamento' : 'Novo Orçamento'}
        </h1>
        <Button variant="outline" onClick={() => navigate(-1)}>
          Cancelar
        </Button>
      </div>

      {travadoPorAprovacao && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-bold mb-1">Orçamento travado</p>
          <p>
            Ele já foi aprovado e virou OS, então não pode mais ser alterado aqui — se alterasse, o
            orçamento e a OS ficariam com valores diferentes.
          </p>
          <p className="mt-1">
            Para mudar alguma coisa: volte para a tela da OS, cancele a OS, e este orçamento volta a
            ficar aberto para edição.
          </p>
        </div>
      )}

      <div className="bg-white p-6 rounded-xl border border-slate-200 space-y-6">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label className="font-semibold">Cliente *</Label>
            <Button
              variant="link"
              size="sm"
              className="text-emerald-600 h-auto p-0 hover:text-emerald-700"
              onClick={() => setNewCustomerModal(true)}
            >
              + Novo cliente
            </Button>
          </div>
          <CustomerSearchCombobox
            customers={customers}
            value={selectedCustomer}
            onChange={handleCustomerChange}
            placeholder="Buscar cliente por nome, telefone ou e-mail..."
          />
        </div>

        <div className="space-y-4 border-t pt-4">
          <Label className="font-semibold text-base">Itens do Orçamento</Label>
          <div className="space-y-3">
            {items.map((item, index) => {
              const selectedProd = products.find((p) => p.id === item.product)
              const lowStock =
                selectedProd && selectedProd.stock_quantity <= (selectedProd.min_stock || 0)

              return (
                <div key={index} className="p-4 border rounded-xl bg-slate-50/50 space-y-3">
                  <div className="flex items-start gap-3">
                    <div
                      className={`hidden sm:flex h-[132px] w-[132px] shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-white ${
                        item.item_type === 'servico'
                          ? 'border-violet-200 bg-violet-50/40'
                          : 'border-slate-200'
                      }`}
                      title={selectedProd ? selectedProd.name : 'Sem produto selecionado'}
                    >
                      {item.item_type === 'servico' ? (
                        <div className="flex flex-col items-center gap-1 text-violet-500">
                          <Wrench className="h-8 w-8" />
                          <span className="text-[10px] font-semibold uppercase tracking-wide">
                            Serviço
                          </span>
                        </div>
                      ) : selectedProd && selectedProd.images && selectedProd.images.length > 0 ? (
                        <img
                          src={`${pb.baseUrl}/api/files/products/${selectedProd.id}/${selectedProd.images[0]}?thumb=400x400f`}
                          alt={selectedProd.name}
                          className="h-full w-full object-contain"
                          loading="lazy"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-[10px] text-slate-300">
                          sem foto
                        </span>
                      )}
                    </div>
                    <div className="relative flex-1 min-w-0">
                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                        <div className="md:col-span-5 space-y-1">
                          {item.item_type === 'servico' ? (
                            <>
                              <Label className="text-xs font-semibold text-violet-700">
                                Serviço — digite à vontade
                              </Label>
                              <Input
                                value={item.service_description}
                                onChange={(e) =>
                                  handleServiceDescriptionChange(index, e.target.value)
                                }
                                placeholder="Ex: Troca das 2 buchas da bandeja dianteira"
                                className="bg-white border-violet-200 focus-visible:ring-violet-400"
                              />
                              <select
                                value={item.service}
                                onChange={(e) => handleServiceChange(index, e.target.value)}
                                className="w-full h-8 text-[11px] rounded border border-slate-200 bg-white px-1 text-slate-600"
                                title="Puxar um serviço do cadastro preenche a descrição e o preço"
                              >
                                <option value="">— puxar do cadastro (opcional) —</option>
                                {services.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.name}
                                    {s.price ? ` — ${formatCurrency(s.price)}` : ''}
                                  </option>
                                ))}
                              </select>
                            </>
                          ) : (
                            <>
                              <Label className="text-xs font-semibold">Produto</Label>
                              <ProductSearchCombobox
                                products={products}
                                value={item.product}
                                onChange={(val) => handleProductChange(index, val)}
                                placeholder="Buscar por nome, SKU, marca ou código..."
                                mode="venda"
                                className="static"
                                wide
                              />
                            </>
                          )}
                        </div>

                        <div className="md:col-span-2 space-y-1">
                          <Label className="text-xs">Qtd.</Label>
                          <Input
                            type="number"
                            min="1"
                            value={item.quantity}
                            onChange={(e) =>
                              handleQuantityChange(index, parseInt(e.target.value) || 1)
                            }
                            className="bg-white"
                          />
                        </div>

                        <div className="md:col-span-2 space-y-1">
                          <div className="flex items-center justify-between">
                            <Label className="text-xs">Preço Unit. (R$)</Label>
                            {selectedProd &&
                              (!selectedProd.stock_quantity || selectedProd.stock_quantity <= 0) &&
                              item.unit_price === 0 && (
                                <span className="text-[10px] text-amber-700 font-bold bg-amber-50 px-1 rounded">
                                  Sob consulta
                                </span>
                              )}
                          </div>
                          <Input
                            type="number"
                            step="0.01"
                            placeholder={
                              selectedProd &&
                              (!selectedProd.stock_quantity || selectedProd.stock_quantity <= 0)
                                ? 'Sob consulta'
                                : '0.00'
                            }
                            value={
                              item.unit_price === 0 &&
                              selectedProd &&
                              (!selectedProd.stock_quantity || selectedProd.stock_quantity <= 0)
                                ? ''
                                : item.unit_price
                            }
                            onChange={(e) =>
                              handlePriceChange(index, parseFloat(e.target.value) || 0)
                            }
                            className="bg-white"
                          />
                        </div>

                        <div className="md:col-span-2 space-y-1">
                          <Label className="text-xs">Total</Label>
                          <div className="h-10 px-3 flex items-center font-bold text-slate-900 bg-white border rounded-md">
                            {formatCurrency(item.total)}
                          </div>
                        </div>

                        <div className="md:col-span-1 flex justify-end">
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleRemoveItem(index)}
                            disabled={items.length <= 1}
                            className="text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>{' '}
                  {item.item_type === 'produto' && selectedProd && (
                    <div className="flex items-center justify-between text-xs text-slate-500 pt-1 border-t border-slate-100">
                      <span className="flex items-center gap-1.5">
                        Estoque disponível:{' '}
                        <strong className="text-slate-800">
                          {selectedProd.stock_quantity} un.
                        </strong>{' '}
                        <span className="font-mono text-slate-700">SKU {selectedProd.sku}</span>
                        {selectedProd.reduced_code && (
                          <span className="font-mono text-slate-500" title="Código do fornecedor">
                            · Forn. {selectedProd.reduced_code}
                          </span>
                        )}
                        {(() => {
                          const loc = [
                            selectedProd.location_1,
                            selectedProd.location_2,
                            selectedProd.location_3,
                          ]
                            .map((x) => String(x || '').trim())
                            .filter(Boolean)
                            .join(' · ')
                          return loc ? (
                            <span
                              className="font-mono font-bold text-amber-800"
                              title="Localização no estoque"
                            >
                              · 📍 {loc}
                            </span>
                          ) : null
                        })()}
                        {selectedProd.stock_quantity <= 0 && (
                          <span className="text-rose-600 font-bold bg-rose-50 px-1.5 py-0.5 rounded flex items-center gap-1">
                            <AlertCircle className="h-3.5 w-3.5" /> Sem estoque
                          </span>
                        )}
                        {selectedProd.stock_quantity > 0 &&
                          selectedProd.stock_quantity < item.quantity && (
                            <span className="text-amber-700 font-semibold bg-amber-50 px-1.5 py-0.5 rounded flex items-center gap-1">
                              <AlertCircle className="h-3.5 w-3.5" /> Insuficiente para pedido
                            </span>
                          )}
                        {lowStock && selectedProd.stock_quantity >= item.quantity && (
                          <span className="text-amber-600 font-semibold flex items-center gap-0.5">
                            <AlertCircle className="h-3.5 w-3.5" /> Estoque baixo
                          </span>
                        )}
                      </span>
                      <div className="flex items-center gap-2">
                        {selectedProd.stock_quantity < item.quantity && (
                          <span className="text-[11px] text-amber-700 italic">
                            Card no Pipeline de Compras poderá ser gerado após salvar
                          </span>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleCheckStockInline(selectedProd.id)}
                          className="h-6 text-[11px] text-emerald-600 hover:bg-emerald-50 px-2"
                        >
                          <RefreshCw className="h-3 w-3 mr-1" /> Consultar API
                        </Button>
                      </div>
                    </div>
                  )}{' '}
                </div>
              )
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={handleAddItem}
              className="w-full border-dashed"
            >
              <Plus className="mr-1.5 h-4 w-4" /> Adicionar Produto
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={handleAddService}
              className="w-full border-dashed border-violet-300 text-violet-700 hover:bg-violet-50 hover:text-violet-800"
            >
              <Wrench className="mr-1.5 h-4 w-4" /> Adicionar Serviço
            </Button>
          </div>
        </div>

        {/* VEICULO (pedido de 05/12) — carro, placa e KM. A placa puxa o carro
            quando houver provedor; sem provedor, digita na mao. */}
        <div className="rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-slate-800">Veículo</h3>
            <span className="text-xs text-slate-500">carro, placa e quilometragem</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs">Placa</Label>
              <Input
                value={vehiclePlate}
                onChange={(e) => {
                  const v = e.target.value
                    .toUpperCase()
                    .replace(/[^A-Z0-9]/g, '')
                    .slice(0, 7)
                  setVehiclePlate(v)
                  markDirty(true)
                  if (v.length === 7) consultarPlaca(v)
                }}
                placeholder="ABC1D23"
                className="font-mono uppercase"
                maxLength={7}
              />
              {buscandoPlaca && <p className="text-[11px] text-slate-500">Buscando o veículo...</p>}
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label className="text-xs">Carro</Label>
              <Input
                value={vehicle}
                onChange={(e) => {
                  setVehicle(e.target.value)
                  markDirty(true)
                }}
                placeholder="ex.: Fox 1.6 2014"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">Quilometragem</Label>
              <Input
                value={vehicleKm}
                onChange={(e) => {
                  setVehicleKm(e.target.value.replace(/\D/g, '').slice(0, 7))
                  markDirty(true)
                }}
                placeholder="ex.: 85000"
              />
            </div>
          </div>
          <p className="text-[11px] text-slate-500">
            O veículo segue para a OS quando o orçamento for aprovado.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 border-t pt-4">
          {' '}
          <div className="space-y-2">
            <Label>Observações do Orçamento</Label>
            <Textarea
              placeholder="Condições de pagamento, prazos de entrega..."
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value)
                markDirty(true)
              }}
              rows={4}
            />
          </div>
          <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3">
            <div className="flex justify-between text-sm text-slate-600">
              <span>Subtotal:</span>
              <span className="font-semibold text-slate-900">{formatCurrency(subtotal)}</span>
            </div>

            <div className="flex items-center justify-between gap-4">
              <Label className="text-sm text-slate-600">Desconto (R$):</Label>
              <Input
                type="number"
                step="0.01"
                value={discount}
                onChange={(e) => {
                  setDiscount(parseFloat(e.target.value) || 0)
                  markDirty(true)
                }}
                className="w-32 bg-white text-right"
              />
            </div>

            <div className="border-t border-slate-200 pt-3 flex justify-between items-center text-lg font-bold text-slate-900">
              <span>Total Final:</span>
              <span className="text-emerald-600">{formatCurrency(total)}</span>
            </div>
          </div>
        </div>

        {saveError && (
          <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
            <span>
              <strong className="font-semibold">Não foi possível salvar:</strong> {saveError}
            </span>
          </div>
        )}

        <div className="flex flex-col sm:flex-row justify-end gap-3 border-t pt-4">
          <Button
            variant="outline"
            disabled={saving || Boolean(sendDialogQuote)}
            onClick={() => handleSave(false)}
          >
            <Save className="mr-1.5 h-4 w-4" /> Salvar Rascunho
          </Button>
          <Button
            disabled={saving || Boolean(sendDialogQuote)}
            onClick={() => handleSave(true)}
            className="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold disabled:opacity-50"
          >
            <MessageCircle className="mr-1.5 h-4 w-4" /> Salvar e Enviar WhatsApp
          </Button>
        </div>
      </div>

      {/* Diálogo de Envio pós-salvamento */}
      {sendDialogQuote && (
        <SendQuoteDialog
          isOpen={Boolean(sendDialogQuote)}
          onClose={() => {
            // Fechou a janela de envio: volta para a lista, nao para o orcamento.
            setSendDialogQuote(null)
            navigate('/orcamentos')
          }}
          quote={sendDialogQuote.quote}
          items={sendDialogQuote.items}
          customer={customers.find((c) => c.id === selectedCustomer)}
          onSuccess={() => {
            // Enviou: mesma coisa - lista de orcamentos.
            setSendDialogQuote(null)
            navigate('/orcamentos')
          }}
        />
      )}

      <Dialog open={newCustomerModal} onOpenChange={setNewCustomerModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Novo Cliente Rápido</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Nome Completo *</Label>
              <Input
                value={newCustName}
                onChange={(e) => setNewCustomerName(e.target.value)}
                placeholder="Ex: João Souza"
              />
            </div>
            <div className="space-y-1.5">
              <Label>WhatsApp / Telefone *</Label>
              <Input
                value={newCustPhone}
                onChange={(e) => setNewCustomerPhone(e.target.value)}
                placeholder="(11) 98765-4321"
              />
            </div>
          </div>
          {newCustError && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {newCustError}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewCustomerModal(false)}>
              Cancelar
            </Button>
            <Button
              onClick={handleQuickCreateCustomer}
              disabled={criandoCliente}
              className="bg-emerald-500 hover:bg-emerald-600 text-white"
            >
              {criandoCliente ? 'Criando...' : 'Criar Cliente'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Diálogo de Guarda de Duplicidade Recente */}
      <Dialog
        open={Boolean(duplicateWarningQuote)}
        onOpenChange={(open) => !open && setDuplicateWarningQuote(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-600">
              <AlertCircle className="h-5 w-5" />
              Possível Orçamento Duplicado
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2 text-sm text-slate-600">
            <p>
              Já existe um orçamento idêntico criado agora (
              <strong className="text-slate-900 font-semibold">
                Nº {duplicateWarningQuote?.quote.number}
              </strong>
              ) para este mesmo cliente no valor de{' '}
              <strong className="text-emerald-700 font-semibold">
                {formatCurrency(duplicateWarningQuote?.quote.total || 0)}
              </strong>
              .
            </p>
            <p className="text-xs text-slate-500">
              Deseja criar outro orçamento mesmo assim ou prefere visualizar o já existente?
            </p>
          </div>
          <DialogFooter className="flex flex-col sm:flex-row gap-2">
            <Button
              variant="outline"
              onClick={() => {
                const targetId = duplicateWarningQuote?.quote.id
                setDuplicateWarningQuote(null)
                if (targetId) {
                  navigate(`/orcamentos/${targetId}`)
                }
              }}
            >
              Ver Orçamento Existente
            </Button>
            <Button
              className="bg-amber-600 hover:bg-amber-700 text-white"
              onClick={() => {
                const sendWa = duplicateWarningQuote?.andSendWhatsApp || false
                const custId = duplicateWarningQuote?.customerId || selectedCustomer
                setDuplicateWarningQuote(null)
                executeSave(sendWa, custId)
              }}
            >
              Criar Outro Mesmo Assim
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
