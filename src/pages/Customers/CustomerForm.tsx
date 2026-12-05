import React, { useState, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import {
  getCustomer,
  createCustomer,
  updateCustomer,
  getCustomers,
  getCustomerDocuments,
  addCustomerDocument,
  DuplicateConflictInfo,
  extractDuplicateErrorInfo,
} from '@/services/customers'
import { getFamilies } from '@/services/families'
import { CustomerType, LeadSource, ItemFamily } from '@/types/crm'
import { useToast } from '@/hooks/use-toast'
import { useTabState } from '@/hooks/use-tab-state'
import {
  AlertCircle,
  Building2,
  User,
  Users,
  Truck,
  Check,
  Layers,
  ExternalLink,
  FileText,
  Plus,
  Search,
  Loader2,
  CreditCard,
} from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { LEAD_SOURCE_OPTIONS } from '@/components/LeadSourceBadge'
import {
  parseAndNormalizeDocument,
  findDuplicateContact,
  cleanDigits,
  formatDocumentDisplay,
} from '@/services/contactDedupeEngine'

export default function CustomerForm() {
  const { id } = useParams()
  const navigate = useNavigate()
  // PEDIDO (01/12, por voz): "quando eu saísse da tela e voltasse, ou trocasse
  // de aba, o que eu estava fazendo não se perca... acontece em outras abas
  // também". Este formulário é desmontado ao trocar de aba e o que estava
  // digitado (cliente novo) se perdia. O rascunho vive no estado da aba
  // (TabsContext, já persistido em sessionStorage) e volta ao reabrir.
  const { markDirty, closeTab, setTabState, tabState } = useTabState<{
    customerDraft?: Record<string, any>
  }>()
  const { toast } = useToast()

  const [customerType, setCustomerType] = useState<'Cliente' | 'Fornecedor' | 'Ambos'>('Cliente')
  const [type, setType] = useState<CustomerType>('PF')
  const [name, setName] = useState('')
  const [contactName, setContactName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [company, setCompany] = useState('')
  const [addressStreet, setAddressStreet] = useState('')
  const [addressNumber, setAddressNumber] = useState('')
  const [addressComplement, setAddressComplement] = useState('')
  const [addressNeighborhood, setAddressNeighborhood] = useState('')
  const [addressCity, setAddressCity] = useState('')
  const [addressState, setAddressState] = useState('')
  const [addressZip, setAddressZip] = useState('')
  // LIBERAR BOLETO (pedido de 05/12): o campo existia no banco (allows_boleto)
  // mas nao aparecia na tela, entao nao dava para marcar.
  const [allowsBoleto, setAllowsBoleto] = useState(false)
  const [buscandoCep, setBuscandoCep] = useState(false)
  const [buscandoCnpj, setBuscandoCnpj] = useState(false)
  const [birthDay, setBirthDay] = useState('')
  const [birthMonth, setBirthMonth] = useState('')
  const [souisCode, setSouisCode] = useState('')
  const [souisIe, setSouisIe] = useState('')
  const [documentInput, setDocumentInput] = useState('')
  const [detectedDocType, setDetectedDocType] = useState<'CPF' | 'CNPJ' | 'UNKNOWN'>('UNKNOWN')
  const [leadSource, setLeadSource] = useState<LeadSource>('other')
  const [notes, setNotes] = useState('')
  const [loading, setLoading] = useState(false)
  const [documentWarning, setDocumentWarning] = useState<string | null>(null)
  const [allFamilies, setAllFamilies] = useState<ItemFamily[]>([])
  const [selectedFamilyIds, setSelectedFamilyIds] = useState<string[]>([])
  const [familiesError, setFamiliesError] = useState<string | null>(null)
  const [duplicateBanner, setDuplicateBanner] = useState<DuplicateConflictInfo | null>(null)
  const [existingDocuments, setExistingDocuments] = useState<any[]>([])
  const [showAddBranchDoc, setShowAddBranchDoc] = useState(false)
  const [newBranchDoc, setNewBranchDoc] = useState('')
  const [newBranchLabel, setNewBranchLabel] = useState('')

  const isEditing = Boolean(id)

  useEffect(() => {
    getFamilies()
      .then((fams) => setAllFamilies(fams))
      .catch(console.error)
  }, [])

  // ---------- Rascunho do cadastro novo ----------
  // Só cadastro NOVO: em edição os dados vêm do banco. Restaura ao montar e
  // regrava a cada mudança. `draftLoaded` evita que o primeiro render (campos
  // vazios) apague o rascunho guardado.
  const [draftLoaded, setDraftLoaded] = useState(false)
  useEffect(() => {
    if (id) return
    const d = tabState.customerDraft
    if (d && (d.name || d.phone || d.documentInput || d.email)) {
      if (d.customerType) setCustomerType(d.customerType)
      if (d.type) setType(d.type)
      if (d.name) setName(d.name)
      if (d.contactName) setContactName(d.contactName)
      if (d.phone) setPhone(d.phone)
      if (d.email) setEmail(d.email)
      if (d.company) setCompany(d.company)
      if (d.addressStreet) setAddressStreet(d.addressStreet)
      if (d.addressNumber) setAddressNumber(d.addressNumber)
      if (d.addressComplement) setAddressComplement(d.addressComplement)
      if (d.addressNeighborhood) setAddressNeighborhood(d.addressNeighborhood)
      if (d.addressCity) setAddressCity(d.addressCity)
      if (d.addressState) setAddressState(d.addressState)
      if (d.addressZip) setAddressZip(d.addressZip)
      if (d.birthDay) setBirthDay(d.birthDay)
      if (d.birthMonth) setBirthMonth(d.birthMonth)
      if (d.souisCode) setSouisCode(d.souisCode)
      if (d.souisIe) setSouisIe(d.souisIe)
      if (d.documentInput) setDocumentInput(d.documentInput)
      if (d.detectedDocType) setDetectedDocType(d.detectedDocType)
      if (d.leadSource) setLeadSource(d.leadSource)
      if (d.notes) setNotes(d.notes)
      if (Array.isArray(d.selectedFamilyIds)) setSelectedFamilyIds(d.selectedFamilyIds)
      markDirty(true)
      toast({ title: 'Retomei o cadastro que você estava preenchendo.' })
    }
    setDraftLoaded(true)
  }, [id])

  // ⚠️ ARMADILHA (01/12): nada de `setTabState` nas dependências. Gravar atualiza
  // a aba, o contexto re-renderiza, a função mudaria de identidade e o efeito
  // rodaria de novo: loop infinito que travava a tela. Identidade estável já é
  // garantida pelo hook; aqui o efeito depende só dos campos.
  useEffect(() => {
    if (id) return
    if (!draftLoaded) return
    const temConteudo = Boolean(name || phone || documentInput || email)
    if (!temConteudo) {
      if (tabState.customerDraft) setTabState({ customerDraft: undefined })
      return
    }
    setTabState({
      customerDraft: {
        customerType,
        type,
        name,
        contactName,
        phone,
        email,
        company,
        addressStreet,
        addressNumber,
        addressComplement,
        addressNeighborhood,
        addressCity,
        addressState,
        addressZip,
        birthDay,
        birthMonth,
        souisCode,
        souisIe,
        documentInput,
        detectedDocType,
        leadSource,
        selectedFamilyIds,
        notes,
      },
    })
  }, [
    draftLoaded,
    id,
    customerType,
    type,
    name,
    contactName,
    phone,
    email,
    company,
    addressStreet,
    addressNumber,
    addressComplement,
    addressNeighborhood,
    addressCity,
    addressState,
    addressZip,
    birthDay,
    birthMonth,
    souisCode,
    souisIe,
    documentInput,
    detectedDocType,
    leadSource,
    selectedFamilyIds,
    notes,
  ])

  useEffect(() => {
    if (id) {
      getCustomer(id)
        .then((c) => {
          setName(c.name)
          setContactName(c.contact_name || '')
          setPhone(c.phone)
          setEmail(c.email || '')
          setCompany(c.company || '')
          setNotes(c.notes || '')
          setAddressStreet(c.address_street || '')
          setAddressNumber(c.address_number || '')
          setAddressComplement(c.address_complement || '')
          setAddressNeighborhood(c.address_neighborhood || '')
          setAddressCity(c.address_city || '')
          setAddressState(c.address_state || '')
          setAddressZip(c.address_zip || '')
          setAllowsBoleto(Boolean((c as any).allows_boleto))
          setBirthDay(c.birth_day ? String(c.birth_day) : '')
          setBirthMonth(c.birth_month ? String(c.birth_month) : '')
          setSouisCode(c.souis_code || '')
          setSouisIe(c.souis_ie || '')

          const rawType = (c.customer_type || '').toLowerCase()
          if (rawType === 'fornecedor') {
            setCustomerType('Fornecedor')
          } else if (rawType === 'ambos') {
            setCustomerType('Ambos')
          } else {
            setCustomerType('Cliente')
          }

          if (c.item_families && Array.isArray(c.item_families)) {
            setSelectedFamilyIds(c.item_families)
          }

          if (c.lead_source) {
            setLeadSource(c.lead_source)
          } else {
            setLeadSource('other')
          }

          if (c.cnpj) {
            setType('PJ')
            setDocumentInput(formatDocumentDisplay(c.cnpj))
            setDetectedDocType('CNPJ')
          } else if (c.cpf) {
            setType('PF')
            setDocumentInput(formatDocumentDisplay(c.cpf))
            setDetectedDocType('CPF')
          } else {
            setType(c.type || 'PF')
            setDocumentInput('')
            setDetectedDocType('UNKNOWN')
          }
        })
        .catch((e) => {
          console.error(e)
          toast({ title: 'Erro ao carregar cliente', variant: 'destructive' })
        })

      getCustomerDocuments(id)
        .then((docs) => setExistingDocuments(docs))
        .catch(console.error)
    }
  }, [id])

  // ---- CONSULTAS (CEP / CNPJ) ----
  // CEP pelo ViaCEP e CNPJ pela BrasilAPI: os dois gratis e sem chave. A rota
  // do backend chama o servico, entao o navegador nao bate direto no terceiro.
  const consultarCep = async () => {
    const cep = cleanDigits(addressZip)
    if (cep.length !== 8) {
      toast({
        title: 'CEP incompleto',
        description: 'Digite os 8 digitos.',
        variant: 'destructive',
      })
      return
    }
    setBuscandoCep(true)
    try {
      const r = await pb.send<any>('/backend/v1/lookup/cep?cep=' + cep, { method: 'GET' })
      if (!r || !r.ok) {
        toast({
          title: 'CEP nao encontrado',
          description: (r && r.error) || 'Confira o numero.',
          variant: 'destructive',
        })
        return
      }
      setAddressStreet(r.logradouro || '')
      setAddressNeighborhood(r.bairro || '')
      setAddressCity(r.cidade || '')
      setAddressState(r.uf || '')
      markDirty(true)
      toast({ title: 'Endereco preenchido pelo CEP' })
    } catch (err) {
      toast({ title: 'Nao deu para consultar o CEP', variant: 'destructive' })
    } finally {
      setBuscandoCep(false)
    }
  }

  const consultarCnpj = async () => {
    const cnpj = cleanDigits(documentInput)
    if (cnpj.length !== 14) {
      toast({
        title: 'CNPJ incompleto',
        description: 'Digite os 14 digitos.',
        variant: 'destructive',
      })
      return
    }
    setBuscandoCnpj(true)
    try {
      const r = await pb.send<any>('/backend/v1/lookup/cnpj?cnpj=' + cnpj, { method: 'GET' })
      if (!r || !r.ok) {
        toast({
          title: 'CNPJ nao encontrado',
          description: (r && r.error) || 'Confira o numero.',
          variant: 'destructive',
        })
        return
      }
      // Regra dele: o nome do documento e o oficial e nao se sobrescreve.
      if (!name.trim() && r.razao_social) setName(r.razao_social)
      if (!company.trim() && r.nome_fantasia) setCompany(r.nome_fantasia)
      if (!email.trim() && r.email) setEmail(r.email)
      if (!phone.trim() && r.telefone) setPhone(r.telefone)
      if (!addressStreet.trim() && r.logradouro) setAddressStreet(r.logradouro)
      if (!addressNumber.trim() && r.numero) setAddressNumber(r.numero)
      if (!addressNeighborhood.trim() && r.bairro) setAddressNeighborhood(r.bairro)
      if (!addressCity.trim() && r.cidade) setAddressCity(r.cidade)
      if (!addressState.trim() && r.uf) setAddressState(r.uf)
      if (!addressZip.trim() && r.cep) setAddressZip(r.cep)
      setType('PJ')
      markDirty(true)
      toast({
        title: 'Dados da Receita carregados',
        description: r.razao_social ? String(r.razao_social).slice(0, 60) : undefined,
      })
    } catch (err) {
      toast({ title: 'Nao deu para consultar o CNPJ', variant: 'destructive' })
    } finally {
      setBuscandoCnpj(false)
    }
  }

  const handleDocumentChange = (raw: string) => {
    const digits = cleanDigits(raw).slice(0, 14)
    markDirty(true)
    setDocumentWarning(null)

    if (digits.length <= 11) {
      // Formata como CPF enquanto até 11 dígitos
      const parsed = parseAndNormalizeDocument(digits)
      setDocumentInput(parsed.formatted)
      if (digits.length === 11) {
        setDetectedDocType('CPF')
        setType('PF')
      } else {
        setDetectedDocType('UNKNOWN')
      }
    } else {
      // 12 a 14 dígitos formata como CNPJ
      const parsed = parseAndNormalizeDocument(digits)
      setDocumentInput(parsed.formatted)
      if (digits.length === 14) {
        setDetectedDocType('CNPJ')
        setType('PJ')
      } else {
        setDetectedDocType('UNKNOWN')
      }
    }
  }

  const toggleFamilySelection = (familyId: string) => {
    markDirty(true)
    setSelectedFamilyIds((prev) => {
      const next = prev.includes(familyId)
        ? prev.filter((fid) => fid !== familyId)
        : [...prev, familyId]
      if (next.length > 0) setFamiliesError(null)
      return next
    })
  }

  const handleAddBranchDocument = async () => {
    if (!id) return
    const parsed = parseAndNormalizeDocument(newBranchDoc)
    if (!parsed.isValidLength) {
      toast({
        title: 'Documento inválido',
        description: 'Digite um CPF (11 dígitos) ou CNPJ (14 dígitos) válido.',
        variant: 'destructive',
      })
      return
    }

    try {
      await addCustomerDocument({
        customer: id,
        document_type: parsed.type as 'CPF' | 'CNPJ',
        document_number: parsed.cleanDigits,
        root_cnpj: parsed.rootCnpj,
        label: newBranchLabel.trim() || 'Filial/Unidade Adicional',
        is_primary: false,
      })
      toast({ title: 'Documento vinculado com sucesso!' })
      setNewBranchDoc('')
      setNewBranchLabel('')
      setShowAddBranchDoc(false)
      const updated = await getCustomerDocuments(id)
      setExistingDocuments(updated)
    } catch (err: any) {
      toast({
        title: 'Erro ao vincular documento',
        description: err?.message || 'Falha ao salvar documento',
        variant: 'destructive',
      })
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name || !phone) {
      toast({ title: 'Preencha nome e telefone', variant: 'destructive' })
      return
    }

    // Regra: ao salvar com Tipo = Fornecedor ou Ambos, exigir pelo menos 1 família selecionada
    if (
      (customerType === 'Fornecedor' || customerType === 'Ambos') &&
      selectedFamilyIds.length === 0
    ) {
      const errMsg = 'Selecione ao menos uma família que este fornecedor fornece'
      setFamiliesError(errMsg)
      toast({
        title: 'Família obrigatória',
        description: errMsg,
        variant: 'destructive',
      })
      return
    }
    setFamiliesError(null)

    // Validação de deduplicação preventiva via motor unificado
    const parsedDoc = parseAndNormalizeDocument(documentInput)
    try {
      const allCusts = await getCustomers(false)
      const dedupeResult = findDuplicateContact(
        {
          document: parsedDoc.cleanDigits,
          phone,
          name,
          customerType,
          excludeCustomerId: id,
        },
        allCusts as any,
      )

      if (dedupeResult.action === 'match_found' && dedupeResult.existingCustomer) {
        const errorMsg = dedupeResult.warningMessage || 'Contato já existe no sistema.'
        setDocumentWarning(errorMsg)
        setDuplicateBanner({
          isDuplicate: true,
          message: errorMsg,
          existingId: dedupeResult.existingCustomer.id,
          existingName: dedupeResult.existingCustomer.name,
          field: dedupeResult.matchType === 'canonical_phone' ? 'telefone' : 'documento',
          entityLabel:
            (dedupeResult.existingCustomer.customer_type || '').toLowerCase() === 'fornecedor'
              ? 'fornecedor'
              : 'cliente',
        })
        toast({
          title: 'Cadastro duplicado identificado',
          description: errorMsg,
          variant: 'destructive',
        })
        return
      }

      if (dedupeResult.action === 'branch_group_found' && dedupeResult.existingCustomer) {
        // Alerta de que a unidade pertence à mesma empresa
        toast({
          title: 'Unidade pertencente à mesma empresa',
          description: dedupeResult.warningMessage,
        })
      } else if (dedupeResult.action === 'fuzzy_warning' && dedupeResult.existingCustomer) {
        toast({
          title: 'Aviso de nome similar',
          description: dedupeResult.warningMessage,
        })
      }
    } catch (err) {
      console.warn('Erro ao validar deduplicação prévia:', err)
    }

    setDocumentWarning(null)
    setDuplicateBanner(null)
    setLoading(true)

    try {
      const isCnpj = parsedDoc.type === 'CNPJ'
      const isCpf = parsedDoc.type === 'CPF'

      const roles =
        customerType === 'Fornecedor'
          ? ['fornecedor']
          : customerType === 'Ambos'
            ? ['cliente', 'fornecedor']
            : ['cliente']

      const payload: Partial<any> = {
        name,
        contact_name: contactName.trim() || undefined,
        phone,
        email,
        company,
        notes,
        address_street: addressStreet.trim() || undefined,
        address_number: addressNumber.trim() || undefined,
        address_complement: addressComplement.trim() || undefined,
        address_neighborhood: addressNeighborhood.trim() || undefined,
        address_city: addressCity.trim() || undefined,
        address_state: addressState.trim() || undefined,
        address_zip: addressZip.trim() || undefined,
        allows_boleto: allowsBoleto,
        birth_day: birthDay ? Number(birthDay) : undefined,
        birth_month: birthMonth ? Number(birthMonth) : undefined,
        souis_code: souisCode.trim() || undefined,
        souis_ie: souisIe.trim() || undefined,
        type: isCnpj ? 'PJ' : 'PF',
        customer_type: customerType,
        roles,
        item_families: selectedFamilyIds,
        lead_source: leadSource,
        cpf: isCpf ? parsedDoc.cleanDigits : '',
        cnpj: isCnpj ? parsedDoc.cleanDigits : '',
      }

      let savedId = id
      if (isEditing && id) {
        await updateCustomer(id, payload)
      } else {
        const created = await createCustomer(payload)
        savedId = created.id
      }

      // Se documento preenchido, garantir sincronização em customer_documents
      if (savedId && parsedDoc.isValidLength) {
        try {
          const existingDocs = await getCustomerDocuments(savedId)
          const alreadyLinked = existingDocs.some(
            (d: any) => d.document_number === parsedDoc.cleanDigits,
          )
          if (!alreadyLinked) {
            await addCustomerDocument({
              customer: savedId,
              document_type: parsedDoc.type as 'CPF' | 'CNPJ',
              document_number: parsedDoc.cleanDigits,
              root_cnpj: parsedDoc.rootCnpj,
              label: parsedDoc.type === 'CNPJ' ? 'Matriz/Unidade Principal' : 'CPF Principal',
              is_primary: true,
            })
          }
        } catch (docErr) {
          console.warn('Erro ao gravar customer_document secundário:', docErr)
        }
      }

      markDirty(false)
      if (!id) setTabState({ customerDraft: undefined })
      toast({
        title:
          customerType === 'Fornecedor'
            ? 'Fornecedor salvo com sucesso!'
            : customerType === 'Ambos'
              ? 'Cliente/Fornecedor salvo com sucesso!'
              : 'Cliente salvo com sucesso!',
      })
      closeTab(undefined, true)
    } catch (err: any) {
      const dupInfo: DuplicateConflictInfo = err?.duplicateInfo || extractDuplicateErrorInfo(err)
      if (dupInfo.isDuplicate) {
        setDuplicateBanner(dupInfo)
        toast({
          title: 'Cadastro duplicado bloqueado',
          description: dupInfo.message,
          variant: 'destructive',
        })
      } else {
        const msg = err?.message || 'Erro ao salvar cliente'
        toast({
          title: 'Erro ao salvar',
          description: msg,
          variant: 'destructive',
        })
      }
    } finally {
      setLoading(false)
    }
  }

  const handleCancel = () => {
    closeTab(undefined, true)
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">
        {isEditing ? 'Editar Contato' : 'Novo Contato'}
      </h1>

      {duplicateBanner && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 text-amber-900 space-y-3 animate-in fade-in-50">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="flex-1 text-sm">
              <p className="font-semibold text-amber-950">Cadastro Duplicado Identificado</p>
              <p className="mt-1 text-amber-900/90 leading-relaxed">{duplicateBanner.message}</p>
            </div>
          </div>
          {duplicateBanner.existingId && (
            <div className="flex justify-end pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => navigate(`/clientes/${duplicateBanner.existingId}`)}
                className="bg-white hover:bg-amber-100/60 text-amber-900 border-amber-300 gap-1.5 font-medium shadow-xs"
              >
                <ExternalLink className="w-4 h-4 text-amber-700" />
                Abrir cadastro existente
              </Button>
            </div>
          )}
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="bg-white p-6 rounded-xl border border-slate-200 space-y-5"
      >
        {/* Classificação do Papel: Cliente / Fornecedor / Ambos */}
        <div className="space-y-1.5">
          <Label className="text-sm font-semibold text-slate-700">Papel do Contato *</Label>
          <div className="grid grid-cols-3 gap-2 p-1 bg-slate-100 rounded-lg max-w-md">
            <button
              type="button"
              onClick={() => {
                setCustomerType('Cliente')
                markDirty(true)
              }}
              className={`flex items-center justify-center gap-1.5 py-2 px-3 text-xs sm:text-sm font-medium rounded-md transition-all ${
                customerType === 'Cliente'
                  ? 'bg-white text-emerald-700 font-semibold shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="h-4 w-4" />
              Cliente
            </button>
            <button
              type="button"
              onClick={() => {
                setCustomerType('Fornecedor')
                markDirty(true)
              }}
              className={`flex items-center justify-center gap-1.5 py-2 px-3 text-xs sm:text-sm font-medium rounded-md transition-all ${
                customerType === 'Fornecedor'
                  ? 'bg-white text-amber-700 font-semibold shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Truck className="h-4 w-4" />
              Fornecedor
            </button>
            <button
              type="button"
              onClick={() => {
                setCustomerType('Ambos')
                markDirty(true)
              }}
              className={`flex items-center justify-center gap-1.5 py-2 px-3 text-xs sm:text-sm font-medium rounded-md transition-all ${
                customerType === 'Ambos'
                  ? 'bg-white text-indigo-700 font-semibold shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="h-4 w-4" />
              Ambos
            </button>
          </div>
          <p className="text-xs text-slate-500">
            {customerType === 'Cliente' && 'Participa de orçamentos e do fluxo comercial.'}
            {customerType === 'Fornecedor' &&
              'Disponível para cotação e pedidos de compras no Pipeline de Compras.'}
            {customerType === 'Ambos' &&
              'Atua tanto como cliente em vendas quanto fornecedor em compras.'}
          </p>
        </div>

        {/* Famílias que fornece (visível para Fornecedor ou Ambos) */}
        {(customerType === 'Fornecedor' || customerType === 'Ambos') && (
          <div className="space-y-2 p-4 bg-amber-50/60 rounded-xl border border-amber-200/80 animate-in fade-in-50">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                <Layers className="h-4 w-4 text-amber-600" />
                Famílias que fornece <span className="text-red-500">*</span>
              </Label>
              <span className="text-[11px] font-medium text-amber-700">
                {selectedFamilyIds.length}{' '}
                {selectedFamilyIds.length === 1 ? 'família selecionada' : 'famílias selecionadas'}
              </span>
            </div>
            <p className="text-xs text-amber-800/80">
              Selecione quais categorias de peças este fornecedor fornece para priorização
              inteligente nas compras.
            </p>

            <div className="flex flex-wrap gap-2 pt-1">
              {allFamilies.map((fam) => {
                const isSelected = selectedFamilyIds.includes(fam.id)
                return (
                  <button
                    key={fam.id}
                    type="button"
                    onClick={() => toggleFamilySelection(fam.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-amber-600 text-white border-amber-600 shadow-xs ring-2 ring-amber-300'
                        : 'bg-white text-slate-700 border-slate-300 hover:border-amber-400 hover:bg-amber-50/40'
                    }`}
                  >
                    {isSelected ? (
                      <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                    )}
                    {fam.name}
                  </button>
                )
              })}
            </div>

            {familiesError && (
              <p className="text-xs text-red-600 flex items-center gap-1 pt-1 font-medium">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                {familiesError}
              </p>
            )}
          </div>
        )}

        {/* CAMPO ÚNICO DE DOCUMENTO (CPF / CNPJ) COM AUTO-DETECÇÃO */}
        <div className="space-y-1.5 p-4 bg-slate-50/70 rounded-xl border border-slate-200">
          <div className="flex items-center justify-between">
            <Label htmlFor="doc-input" className="text-sm font-semibold text-slate-800">
              Documento (CPF ou CNPJ)
            </Label>
            <div className="flex items-center gap-1.5">
              {detectedDocType === 'CPF' && (
                <Badge
                  variant="outline"
                  className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[11px] font-semibold"
                >
                  <User className="w-3 h-3 mr-1" /> CPF Detectado (11 dígitos)
                </Badge>
              )}
              {detectedDocType === 'CNPJ' && (
                <Badge
                  variant="outline"
                  className="bg-indigo-50 text-indigo-700 border-indigo-300 text-[11px] font-semibold"
                >
                  <Building2 className="w-3 h-3 mr-1" /> CNPJ Detectado (14 dígitos)
                </Badge>
              )}
              {detectedDocType === 'UNKNOWN' && documentInput.length > 0 && (
                <span className="text-[11px] text-slate-500">
                  {cleanDigits(documentInput).length} dígitos
                </span>
              )}
            </div>
          </div>

          <div className="flex gap-1.5">
            <Input
              id="doc-input"
              value={documentInput}
              onChange={(e) => handleDocumentChange(e.target.value)}
              placeholder="Digite CPF (11 digitos) ou CNPJ (14 digitos)"
              className={documentWarning ? 'border-red-500 focus-visible:ring-red-500' : ''}
            />
            {detectedDocType === 'CNPJ' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={consultarCnpj}
                disabled={buscandoCnpj}
                className="shrink-0"
                title="Buscar os dados do CNPJ na Receita"
              >
                {buscandoCnpj ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Search className="h-4 w-4" />
                )}
                <span className="ml-1 text-xs">Receita</span>
              </Button>
            )}
          </div>

          {detectedDocType === 'CNPJ' && (
            <p className="text-[11px] text-slate-500">
              O botao Receita traz razao social, endereco e telefone direto do CNPJ.
            </p>
          )}
          <p className="text-xs text-slate-500">
            Detecção automática: 11 dígitos = CPF (Pessoa Física), 14 dígitos = CNPJ (Pessoa
            Jurídica).
          </p>

          {documentWarning && (
            <p className="text-xs text-red-600 flex items-center gap-1 mt-1 font-medium">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {documentWarning}
            </p>
          )}

          {/* Lista de documentos vinculados / unidades da mesma empresa (se já editando) */}
          {isEditing && existingDocuments.length > 0 && (
            <div className="mt-3 pt-3 border-t border-slate-200 space-y-2">
              <span className="text-xs font-semibold text-slate-700 flex items-center gap-1">
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                Unidades / Documentos vinculados ({existingDocuments.length}):
              </span>
              <div className="space-y-1.5">
                {existingDocuments.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between text-xs bg-white p-2 rounded-lg border border-slate-200"
                  >
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary" className="text-[10px]">
                        {doc.document_type}
                      </Badge>
                      <span className="font-mono font-medium text-slate-800">
                        {formatDocumentDisplay(doc.document_number)}
                      </span>
                      {doc.label && <span className="text-slate-500">({doc.label})</span>}
                    </div>
                    {doc.is_primary && (
                      <Badge className="bg-emerald-100 text-emerald-800 hover:bg-emerald-100 text-[10px]">
                        Principal
                      </Badge>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Adicionar nova unidade/filial (N documentos por contato) */}
          {isEditing && (
            <div className="pt-2">
              {!showAddBranchDoc ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowAddBranchDoc(true)}
                  className="text-xs text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50 p-0 h-auto gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Vincular outra unidade/CNPJ à mesma empresa
                </Button>
              ) : (
                <div className="p-3 bg-indigo-50/60 rounded-lg border border-indigo-200 space-y-2">
                  <span className="text-xs font-semibold text-indigo-900">
                    Vincular Unidade / Filial
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input
                      placeholder="CNPJ ou CPF da unidade"
                      value={newBranchDoc}
                      onChange={(e) => setNewBranchDoc(e.target.value)}
                      className="text-xs h-8 bg-white"
                    />
                    <Input
                      placeholder="Identificação (ex: Filial Campinas)"
                      value={newBranchLabel}
                      onChange={(e) => setNewBranchLabel(e.target.value)}
                      className="text-xs h-8 bg-white"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-xs h-7"
                      onClick={() => setShowAddBranchDoc(false)}
                    >
                      Cancelar
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="text-xs h-7 bg-indigo-600 hover:bg-indigo-700 text-white"
                      onClick={handleAddBranchDocument}
                    >
                      Vincular Unidade
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <Label>
            {detectedDocType === 'CNPJ' || type === 'PJ'
              ? 'Razão Social / Nome Fantasia *'
              : 'Nome Completo *'}
          </Label>
          <Input
            value={name}
            onChange={(e) => {
              setName(e.target.value)
              markDirty(true)
            }}
            required
            placeholder={
              detectedDocType === 'CNPJ' || type === 'PJ'
                ? 'Ex: Auto Peças Silva Ltda'
                : 'Ex: Carlos Silva'
            }
          />
        </div>

        {/* Inscrição Estadual — sempre visível, logo abaixo do CNPJ.
            Não depende de detecção automática: ao editar um cadastro antigo a
            detecção pode não ter rodado ainda, e o campo sumia da tela. */}
        <div className="space-y-1.5">
          <Label>Inscrição Estadual</Label>
          <Input
            value={souisIe}
            onChange={(e) => {
              setSouisIe(e.target.value)
              markDirty(true)
            }}
            placeholder="Ex: 116.102.397.118 — deixe vazio se isento"
          />
          <p className="text-xs text-slate-500">
            Necessária para emitir nota fiscal de pessoa jurídica.
          </p>
        </div>

        <div className="space-y-1.5">
          <Label>
            Nome da Pessoa de Contato{' '}
            {detectedDocType === 'CNPJ' || type === 'PJ'
              ? '(Responsável / Comprador)'
              : '(opcional)'}
          </Label>
          <Input
            value={contactName}
            onChange={(e) => {
              setContactName(e.target.value)
              markDirty(true)
            }}
            placeholder="Ex: Carlos Silva, Roberto, Maria..."
          />
          <p className="text-xs text-slate-500">
            Exibido nos cards do Pipeline de Vendas junto com a empresa.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Telefone / WhatsApp *</Label>
            <Input
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value)
                markDirty(true)
              }}
              required
              placeholder="(11) 98765-4321"
            />
          </div>

          <div className="space-y-1.5">
            <Label>E-mail</Label>
            <Input
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value)
                markDirty(true)
              }}
              placeholder="carlos@empresa.com"
            />
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 p-4 space-y-4">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-slate-800">Endereço</h3>
            <span className="text-xs text-slate-500">usado na nota fiscal e na OS</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5 md:col-span-2">
              <Label>Logradouro</Label>
              <Input
                value={addressStreet}
                onChange={(e) => {
                  setAddressStreet(e.target.value)
                  markDirty(true)
                }}
                placeholder="Rua, Avenida..."
              />
            </div>
            <div className="space-y-1.5">
              <Label>Número</Label>
              <Input
                value={addressNumber}
                onChange={(e) => {
                  setAddressNumber(e.target.value)
                  markDirty(true)
                }}
                placeholder="123"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label>Bairro</Label>
              <Input
                value={addressNeighborhood}
                onChange={(e) => {
                  setAddressNeighborhood(e.target.value)
                  markDirty(true)
                }}
                placeholder="Centro"
              />
            </div>
            <div className="space-y-1.5">
              <Label>CEP</Label>
              <div className="flex gap-1.5">
                <Input
                  value={addressZip}
                  onChange={(e) => {
                    setAddressZip(e.target.value)
                    markDirty(true)
                  }}
                  onBlur={() => {
                    if (cleanDigits(addressZip).length === 8) consultarCep()
                  }}
                  placeholder="00000-000"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={consultarCep}
                  disabled={buscandoCep}
                  className="shrink-0"
                  title="Buscar o endereco pelo CEP"
                >
                  {buscandoCep ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Search className="h-4 w-4" />
                  )}
                </Button>
              </div>
              <p className="text-[11px] text-slate-500">
                Preenche rua, bairro, cidade e UF sozinho.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>Complemento</Label>
              <Input
                value={addressComplement}
                onChange={(e) => {
                  setAddressComplement(e.target.value)
                  markDirty(true)
                }}
                placeholder="Apto, sala..."
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5 md:col-span-2">
              <Label>Cidade</Label>
              <Input
                value={addressCity}
                onChange={(e) => {
                  setAddressCity(e.target.value)
                  markDirty(true)
                }}
                placeholder="São Paulo"
              />
            </div>
            <div className="space-y-1.5">
              <Label>UF</Label>
              <Input
                value={addressState}
                onChange={(e) => {
                  setAddressState(e.target.value.toUpperCase().slice(0, 2))
                  markDirty(true)
                }}
                placeholder="SP"
              />
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 p-4 space-y-4">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-slate-800">Financeiro</h3>
            <span className="text-xs text-slate-500">
              como esse cadastro se comporta no faturamento
            </span>
          </div>

          {/* LIBERAR BOLETO — pedido de 05/12. O campo ja existia no banco
              (allows_boleto) mas nao aparecia na tela, entao nao dava para
              marcar. Quem nao esta liberado nao ve boleto no faturamento. */}
          <label className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
            <input
              type="checkbox"
              checked={allowsBoleto}
              onChange={(e) => {
                setAllowsBoleto(e.target.checked)
                markDirty(true)
              }}
              className="mt-0.5 h-4 w-4"
            />
            <span className="text-sm">
              <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                <CreditCard className="h-3.5 w-3.5 text-slate-500" />
                Liberar boleto para este cliente
              </span>
              <span className="block text-xs text-slate-500">
                Desmarcado, o boleto fica bloqueado no faturar. Marcado, aparece para escolher.
              </span>
            </span>
          </label>

          <div className="flex items-center gap-2 pt-1">
            <h3 className="text-sm font-bold text-slate-800">Dados extra</h3>
            <span className="text-xs text-slate-500">aniversário e código no ERP</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label>Dia do aniversário</Label>
              <Input
                value={birthDay}
                onChange={(e) => {
                  setBirthDay(e.target.value.replace(/\\D/g, '').slice(0, 2))
                  markDirty(true)
                }}
                placeholder="15"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Mês do aniversário</Label>
              <Input
                value={birthMonth}
                onChange={(e) => {
                  setBirthMonth(e.target.value.replace(/\\D/g, '').slice(0, 2))
                  markDirty(true)
                }}
                placeholder="03"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Código no SOU.IS</Label>
              <Input
                value={souisCode}
                onChange={(e) => {
                  setSouisCode(e.target.value.replace(/\\D/g, ''))
                  markDirty(true)
                }}
                placeholder="199975"
              />
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label>Nome Fantasia / Empresa Parceira</Label>
          <Input
            value={company}
            onChange={(e) => {
              setCompany(e.target.value)
              markDirty(true)
            }}
            placeholder="Ex: Filial Centro / Oficina Silva"
          />
        </div>

        {/* Origem do Lead */}
        <div className="space-y-1.5">
          <Label htmlFor="lead-source">Origem do Lead</Label>
          <div className="relative">
            <select
              id="lead-source"
              value={leadSource}
              onChange={(e) => {
                setLeadSource(e.target.value as LeadSource)
                markDirty(true)
              }}
              className="flex h-10 w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {LEAD_SOURCE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <p className="text-xs text-slate-500">
            Canal de aquisição pelo qual o cliente entrou em contato pela primeira vez.
          </p>
        </div>

        <div className="space-y-1.5">
          <Label>Observações</Label>
          <Textarea
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value)
              markDirty(true)
            }}
            rows={3}
            placeholder="Preferências do cliente..."
          />
        </div>

        <div className="flex justify-end gap-3 pt-4 border-t">
          <Button type="button" variant="outline" onClick={handleCancel}>
            Cancelar
          </Button>
          <Button
            type="submit"
            disabled={loading}
            className="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold"
          >
            {loading ? 'Salvando...' : 'Salvar Contato'}
          </Button>
        </div>
      </form>
    </div>
  )
}
