import { useState, useRef, useEffect, useCallback, useLayoutEffect } from 'react'
import {
  Search,
  Send,
  MessageCircle,
  CheckCheck,
  User,
  Building2,
  Clock,
  CheckCircle2,
  Phone,
  FileText,
  Sparkles,
  RefreshCw,
  ChevronDown,
  PackageSearch,
  History,
  Mic,
  Paperclip,
  File,
  X,
  Eye,
  Download,
  AlertTriangle,
  Square,
  Trash2,
  UserPlus,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { openWhatsApp, formatCurrency, cleanPhoneNumber } from '@/lib/whatsapp'
import { Quote } from '@/types/crm'
import { AlertCircle, CheckCircle } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import {
  WhatsAppCustomer,
  WhatsAppMessage,
  WhatsAppStatus,
  DEFAULT_WHATSAPP_DAYS_WINDOW,
  loadWhatsAppConversations,
  loadCustomerConversationMessages,
  searchWhatsAppConversationsDirect,
  mergeWhatsAppCustomers,
  rebuildMissingChatSummary,
  markWhatsAppAsRead,
  normalizePhoneKey,
  extractNormalizedPhone,
  extractMessageText,
  formatActivityTime,
  formatPhoneDisplay,
} from '@/services/whatsappChat'
import type { WhatsAppSender } from '@/services/whatsappChat'
import { useRealtime } from '@/hooks/use-realtime'
import { sendWhatsAppMessage } from '@/services/quotes'
import { ProductQuoteModal } from '@/components/WhatsApp/ProductQuoteModal'
import { CustomerQuoteHistory } from '@/components/WhatsApp/CustomerQuoteHistory'
import { CustomerAvatar } from '@/components/WhatsApp/CustomerAvatar'
import {
  createCustomer,
  getCustomers,
  updateCustomer,
  populateCustomerCache,
  findCustomerByPhone,
  getPhoneVariants,
} from '@/services/customers'
import { useAuth } from '@/hooks/use-auth'
import { Customer } from '@/types/crm'
import { toast } from '@/hooks/use-toast'

export type { WhatsAppStatus, WhatsAppMessage, WhatsAppCustomer }

export default function WhatsAppAtendimento() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [customers, setCustomers] = useState<WhatsAppCustomer[]>([])

  // Estado da carga sob demanda de mensagens do cliente selecionado (Guarda 3c)
  const [loadingActiveMessages, setLoadingActiveMessages] = useState(false)
  const [loadingActiveMessagesError, setLoadingActiveMessagesError] = useState<string | null>(null)
  const [activeMessagesPage, setActiveMessagesPage] = useState(1)
  const [hasMoreActiveMessages, setHasMoreActiveMessages] = useState(true)
  const [isLoadingMoreActiveMessages, setIsLoadingMoreActiveMessages] = useState(false)

  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('')
  const [selectedPhone, setSelectedPhone] = useState<string>(() => {
    try {
      if (typeof window !== 'undefined') {
        return localStorage.getItem('rpa_whatsapp_last_phone') || ''
      }
    } catch {
      /* ignore */
    }
    return ''
  })
  const [search, setSearch] = useState('')

  // Filtro de status persistido no localStorage por usuário
  const filterStorageKey = `rpa_whatsapp_status_filter_${user?.id || 'anon'}`
  const [statusFilter, setStatusFilter] = useState<
    'todos' | 'novo' | 'nao_lidos' | 'em_atendimento' | 'antigos' | 'inativos'
  >(() => {
    try {
      if (typeof window !== 'undefined') {
        const saved = localStorage.getItem(`rpa_whatsapp_status_filter_${user?.id || 'anon'}`)
        if (
          saved &&
          ['todos', 'novo', 'nao_lidos', 'em_atendimento', 'antigos', 'inativos'].includes(saved)
        ) {
          return saved as 'todos' | 'novo' | 'nao_lidos' | 'em_atendimento' | 'antigos' | 'inativos'
        }
      }
    } catch {
      /* intentionally ignored */
    }
    return 'todos'
  })
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'PF' | 'PJ'>('ALL')
  const [customersMap, setCustomersMap] = useState<Map<string, Customer>>(new Map())
  const [inputText, setInputText] = useState('')
  const [loading, setLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isSearchingHistory, setIsSearchingHistory] = useState(false)
  const [isLoadingOlderConversations, setIsLoadingOlderConversations] = useState(false)
  const [hasReachedOldestHistory, setHasReachedOldestHistory] = useState(false)
  const [frozenT0Iso, setFrozenT0Iso] = useState<string>('')
  const [isStartingConversation, setIsStartingConversation] = useState(false)
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false)

  // Divisor arrastável (redimensionamento da lista de conversas)
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      if (typeof window !== 'undefined') {
        const saved = localStorage.getItem('rpa_whatsapp_sidebar_width')
        if (saved) {
          const parsed = Number(saved)
          if (!isNaN(parsed) && parsed >= 240 && parsed <= 1200) {
            return parsed
          }
        }
      }
    } catch (e) {
      /* ignore */
    }
    return 400
  })
  const [isResizing, setIsResizing] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)

  // Estados dos novos recursos de Orçamentos e Histórico
  const [isProductModalOpen, setIsProductModalOpen] = useState(false)
  const [showHistoryPanel, setShowHistoryPanel] = useState(true)
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0)

  // Estados de envio de arquivos na conversa
  const [isWhatsAppConnected, setIsWhatsAppConnected] = useState<boolean | null>(null)
  const [checkingConnection, setCheckingConnection] = useState(false)
  const [isAttachmentModalOpen, setIsAttachmentModalOpen] = useState(false)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [fileBase64, setFileBase64] = useState<string>('')
  const [fileCaption, setFileCaption] = useState('')
  const [isSendingAttachment, setIsSendingAttachment] = useState(false)
  const [previewMediaUrl, setPreviewMediaUrl] = useState<string | null>(null)

  // Estados de gravação de áudio
  const [isRecordingAudio, setIsRecordingAudio] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [isSendingAudio, setIsSendingAudio] = useState(false)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const audioStreamRef = useRef<MediaStream | null>(null)
  const isDiscardingAudioRef = useRef<boolean>(false)

  // Cleanup de gravação ao desmontar componente
  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current)
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop()
        } catch {
          /* intentionally ignored */
        }
      }
      if (audioStreamRef.current) {
        audioStreamRef.current.getTracks().forEach((track) => track.stop())
      }
    }
  }, [])

  const startAudioRecording = async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast({
        title: 'Microfone não suportado',
        description: 'Seu navegador não possui suporte para gravação de áudio.',
        variant: 'destructive',
      })
      return
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      audioStreamRef.current = stream

      let mimeType = 'audio/webm'
      if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        mimeType = 'audio/webm;codecs=opus'
      } else if (MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')) {
        mimeType = 'audio/ogg;codecs=opus'
      } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
        mimeType = 'audio/mp4'
      }

      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      mediaRecorderRef.current = recorder
      audioChunksRef.current = []
      isDiscardingAudioRef.current = false

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data)
        }
      }

      recorder.onstop = async () => {
        if (audioStreamRef.current) {
          audioStreamRef.current.getTracks().forEach((track) => track.stop())
          audioStreamRef.current = null
        }
        if (recordingTimerRef.current) {
          clearInterval(recordingTimerRef.current)
          recordingTimerRef.current = null
        }

        const wasDiscarded = isDiscardingAudioRef.current
        isDiscardingAudioRef.current = false
        setIsRecordingAudio(false)
        setRecordingSeconds(0)

        if (wasDiscarded) {
          audioChunksRef.current = []
          return
        }

        const audioBlob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        })
        audioChunksRef.current = []

        if (audioBlob.size === 0) {
          return
        }

        await processAndSendAudio(audioBlob)
      }

      recorder.start(200)
      setIsRecordingAudio(true)
      setRecordingSeconds(0)

      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((sec) => sec + 1)
      }, 1000)
    } catch (err: any) {
      console.warn('Erro ao acessar microfone:', err)
      const isDenied =
        err?.name === 'NotAllowedError' ||
        err?.name === 'PermissionDeniedError' ||
        String(err).includes('Permission denied')
      toast({
        title: isDenied ? 'Permissão de microfone negada' : 'Erro no microfone',
        description: isDenied
          ? 'Por favor, libere o acesso ao microfone nas configurações do seu navegador para gravar áudios.'
          : err?.message || 'Não foi possível iniciar a gravação de áudio.',
        variant: 'destructive',
      })
    }
  }

  const cancelAudioRecording = () => {
    isDiscardingAudioRef.current = true
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop()
      } catch {
        /* intentionally ignored */
      }
    }
  }

  const stopAndSendAudioRecording = () => {
    isDiscardingAudioRef.current = false
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop()
      } catch {
        /* intentionally ignored */
      }
    }
  }

  const processAndSendAudio = async (audioBlob: Blob) => {
    if (!activeCustomer) return

    setIsSendingAudio(true)
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result as string)
        reader.onerror = reject
        reader.readAsDataURL(audioBlob)
      })

      const now = new Date()
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(
        now.getMinutes(),
      ).padStart(2, '0')}`

      const optimisticMsg: WhatsAppMessage = {
        id: `agent-audio-${Date.now()}`,
        text: '',
        time: timeStr,
        sender: 'agent',
        timestamp: now.getTime(),
        isAudio: true,
        audioUrl: base64Data,
        attachmentUrl: base64Data,
        attachmentName: 'Mensagem de voz',
        attachmentType: 'audio',
      }

      shouldScrollOnSendRef.current = true

      setCustomers((prev) =>
        prev.map((c) => {
          if (c.id === activeCustomer.id) {
            return {
              ...c,
              lastActivity: timeStr,
              messages: [...c.messages, optimisticMsg],
            }
          }
          return c
        }),
      )

      const targetPhone = activeCustomer.rawPhone || activeCustomer.phone
      const sendRes = await sendWhatsAppMessage(targetPhone, '', {
        audioBase64: base64Data,
        audioMimeType: audioBlob.type || 'audio/webm',
      })

      if (sendRes.ok && sendRes.zapiSuccess) {
        toast({
          title: 'Áudio Enviado!',
          description: `Mensagem de voz enviada com sucesso para ${activeCustomer.name}.`,
        })
      } else {
        toast({
          title: 'Aviso de envio',
          description: sendRes.zapiError || 'Não foi possível confirmar a entrega do áudio.',
          variant: 'destructive',
        })
      }
    } catch (err: any) {
      console.error('Erro ao enviar áudio gravado:', err)
      toast({
        title: 'Falha no envio do áudio',
        description: err?.message || 'Erro ao processar ou despachar o áudio gravado.',
        variant: 'destructive',
      })
    } finally {
      setIsSendingAudio(false)
    }
  }

  const formatAudioTimer = (seconds: number) => {
    const m = Math.floor(seconds / 60)
    const s = seconds % 60
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  const [previewMediaTitle, setPreviewMediaTitle] = useState('')
  const [previewMediaType, setPreviewMediaType] = useState<'image' | 'video'>('image')

  const chatContainerRef = useRef<HTMLDivElement | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const isNearBottomRef = useRef(true)
  const prevCustomerIdRef = useRef<string | null>(null)
  const prevMessagesCountRef = useRef<number>(0)
  const shouldScrollOnSendRef = useRef(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const fetchData = useCallback(async (isSilent = false) => {
    if (!isSilent) setIsRefreshing(true)
    try {
      // Captura T0 no início ou preserva
      const currentT0 = new Date().toISOString()
      setFrozenT0Iso(currentT0)

      // PEDIDO DELE (08/12): a tela levava muito para abrir. A causa medida era a
      // carga COMPLETA dos 8.621 clientes (10 MB, 18 paginas) rodando ANTES de
      // qualquer coisa aparecer. Agora a lista de conversas entra sozinha e os
      // clientes chegam logo depois (cache em memoria nas proximas aberturas).
      const data = await loadWhatsAppConversations({
        daysWindow: DEFAULT_WHATSAPP_DAYS_WINDOW,
        frozenT0Iso: currentT0,
      })

      let custList: Customer[] = []
      try {
        custList = await getCustomers()
      } catch {
        custList = []
      }

      // Se a busca de conversas retornar vazia por falha transitória ou 429,
      // NUNCA apagar as conversas que já estavam na tela
      if (data.length === 0 && isSilent) {
        return
      }

      if (custList.length > 0) {
        populateCustomerCache(custList)
      }

      const map = new Map<string, Customer>()
      for (const c of custList) {
        map.set(c.id, c)
      }
      setCustomersMap((prev) => {
        // Preserva clientes anteriores no mapa caso a query atual tenha vindo parcial ou vazia
        const merged = new Map(prev)
        for (const [k, v] of map) {
          merged.set(k, v)
        }
        return merged
      })
      setCustomers((prev) => {
        if (data.length === 0) return prev
        // Preserva o nome do cliente anterior se a nova iteração veio temporariamente sem nome
        // E PRESERVA as mensagens já carregadas de prev se oldCust tiver mais mensagens
        // ou se newCust trouxer apenas o preview sintético de 1 mensagem (da carga via chat_summaries)
        return data.map((newCust) => {
          const oldCust = prev.find(
            (p) =>
              p.id === newCust.id ||
              (p.summaryId && newCust.summaryId && p.summaryId === newCust.summaryId) ||
              (p.canonicalPhone &&
                newCust.canonicalPhone &&
                p.canonicalPhone === newCust.canonicalPhone) ||
              (p.rawPhone && p.rawPhone === newCust.rawPhone),
          )

          let effectiveName = newCust.name
          let effectiveCustomerId = newCust.customerId

          if (
            oldCust &&
            oldCust.name &&
            oldCust.name !== oldCust.phone &&
            (newCust.name === newCust.phone || !newCust.name)
          ) {
            effectiveName = oldCust.name
            effectiveCustomerId = newCust.customerId || oldCust.customerId
          }

          // Se a conversa anterior já tinha mensagens carregadas e a nova iteração tem menos mensagens
          // OU a nova for apenas o preview sintético de 1 mensagem gerado por chat_summaries,
          // preserva as mensagens reais já carregadas da conversa anterior.
          const oldMsgsCount = oldCust?.messages?.length || 0
          const newMsgsCount = newCust.messages?.length || 0
          const shouldPreserveMessages =
            oldCust && oldMsgsCount > 0 && (oldMsgsCount > newMsgsCount || newMsgsCount <= 1)

          return {
            ...newCust,
            name: effectiveName,
            customerId: effectiveCustomerId,
            messages: shouldPreserveMessages ? oldCust.messages : newCust.messages,
          }
        })
      })

      const savedPhone = (() => {
        try {
          if (typeof window !== 'undefined') {
            return localStorage.getItem('rpa_whatsapp_last_phone') || ''
          }
        } catch {
          /* ignore */
        }
        return ''
      })()

      setSelectedCustomerId((prevId) => {
        // 1. Se já havia ID e ele ainda existe na nova lista
        if (prevId) {
          const matchedById = data.find((c) => c.id === prevId)
          if (matchedById) {
            return prevId
          }
        }

        // 2. Se o ID antigo não existe mais (ex: handoff/IA recriou lead) ou ainda não há ID,
        // procurar na lista a conversa com o mesmo telefone salvo
        if (savedPhone) {
          const normSaved = normalizePhoneKey(savedPhone)
          const matchedByPhone = data.find((c) => {
            const cNorm = normalizePhoneKey(c.rawPhone || c.phone)
            return cNorm === normSaved || (c.rawPhone && c.rawPhone === savedPhone)
          })
          if (matchedByPhone) {
            return matchedByPhone.id
          }
        }

        // 3. Primeira carga sem telefone salvo no localStorage: seleciona a primeira conversa
        if (!prevId && !savedPhone && data.length > 0) {
          const firstCustomer = data[0]
          const targetPhone = firstCustomer.rawPhone || firstCustomer.phone
          if (targetPhone) {
            setSelectedPhone(targetPhone)
            try {
              localStorage.setItem('rpa_whatsapp_last_phone', targetPhone)
            } catch {
              /* ignore */
            }
          }
          return firstCustomer.id
        }

        // 4. Caso a conversa selecionada não seja encontrada E não haja match por telefone,
        // NÃO saltar para data[0] — manter desmarcado (painel direito com estado vazio)
        return ''
      })
    } catch (err) {
      console.error('Erro ao carregar conversas do WhatsApp:', err)
    } finally {
      setLoading(false)
      setIsRefreshing(false)
    }
  }, [])

  // Controle de arrasto (drag-to-resize) do divisor horizontal
  useEffect(() => {
    if (!isResizing) return

    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return
      const containerRect = containerRef.current.getBoundingClientRect()
      const newWidth = e.clientX - containerRect.left
      const minWidth = 240
      const maxWidth = Math.max(minWidth, Math.floor(containerRect.width * 0.5))

      const clamped = Math.min(Math.max(newWidth, minWidth), maxWidth)
      setSidebarWidth(clamped)
    }

    const handleMouseUp = () => {
      setIsResizing(false)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }

    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)

    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
    }
  }, [isResizing])

  // Persistir largura no localStorage quando ela mudar
  useEffect(() => {
    try {
      localStorage.setItem('rpa_whatsapp_sidebar_width', String(Math.round(sidebarWidth)))
    } catch (e) {
      /* ignore */
    }
  }, [sidebarWidth])

  // Persistir filtro de status selecionado no localStorage por usuário
  useEffect(() => {
    try {
      localStorage.setItem(filterStorageKey, statusFilter)
    } catch (_) {
      /* ignore */
    }
  }, [filterStorageKey, statusFilter])

  // Checagem de status de conexão do WhatsApp (Z-API)
  const checkConnectionStatus = useCallback(async (): Promise<boolean> => {
    setCheckingConnection(true)
    try {
      const res = await pb.send<{ ok?: boolean; connected?: boolean }>(
        '/backend/v1/whatsapp/test-zapi',
        {
          method: 'GET',
        },
      )
      const connected = Boolean(res?.ok && res?.connected)
      setIsWhatsAppConnected(connected)
      return connected
    } catch (err) {
      console.warn('Erro ao verificar conexão Z-API:', err)
      setIsWhatsAppConnected(false)
      return false
    } finally {
      setCheckingConnection(false)
    }
  }, [])

  // Carga inicial e verificação de status do WhatsApp
  useEffect(() => {
    fetchData()
    checkConnectionStatus()
  }, [fetchData, checkConnectionStatus])

  // Debounce (~500ms) para eventos realtime de mensagens/conversas
  const realtimeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const triggerDebouncedFetch = useCallback(() => {
    if (realtimeDebounceRef.current) clearTimeout(realtimeDebounceRef.current)
    realtimeDebounceRef.current = setTimeout(() => {
      fetchData(true)
    }, 500)
  }, [fetchData])

  // Handler realtime com atualização incremental (upsert da conversa alterada)
  // em vez de limpar e recarregar tudo, prevenindo piscares e rajadas de 429
  const handleRealtimeWebhook = useCallback(
    (e: any) => {
      const rec = e.record
      if (!rec) {
        triggerDebouncedFetch()
        return
      }

      const rawPhone = rec.phone || rec.chat || rec.sender
      const norm = extractNormalizedPhone(rawPhone)
      if (!norm) {
        // Se não identificou telefone direto, aciona fetch com debounce
        triggerDebouncedFetch()
        return
      }

      const key = norm.length === 10 || norm.length === 11 ? `55${norm}` : norm
      const text = extractMessageText(rec.text)
      const effectiveAttUrl = rec.attachment_data || rec.attachment_url
      const hasAttachment = Boolean(effectiveAttUrl)
      if (!text && !hasAttachment) {
        triggerDebouncedFetch()
        return
      }

      const msgDate = rec.moment ? new Date(rec.moment * 1000) : new Date(rec.created || Date.now())
      const timestamp = msgDate.getTime()
      const timeStr = formatActivityTime(msgDate)
      const isFromMe = Boolean(rec.fromMe)
      const sender: WhatsAppSender = isFromMe ? 'agent' : 'client'

      const newMsg: WhatsAppMessage = {
        id: `wh-${rec.id}`,
        text: text || (rec.attachment_name ? `Arquivo: ${rec.attachment_name}` : ''),
        time: timeStr,
        sender,
        timestamp,
        messageId: rec.messageId,
        isAudio: Boolean(rec.is_audio),
        audioUrl: rec.audio_url || undefined,
        attachmentUrl: effectiveAttUrl || undefined,
        attachmentName: rec.attachment_name || undefined,
        attachmentType:
          rec.attachment_type === 'image' ||
          rec.attachment_type === 'video' ||
          rec.attachment_type === 'document' ||
          rec.attachment_type === 'audio'
            ? rec.attachment_type
            : undefined,
      }

      // Upsert incremental na lista de conversas sem recarregar tudo
      setCustomers((prev) => {
        const index = prev.findIndex((c) => {
          const cNorm = normalizePhoneKey(c.rawPhone || c.phone)
          return cNorm === key || (c.rawPhone && c.rawPhone === key)
        })

        if (index >= 0) {
          const target = prev[index]
          // Evita duplicar se já tem a mesma mensagem
          const alreadyExists = target.messages.some(
            (m) =>
              (rec.messageId && m.messageId === rec.messageId) ||
              m.id === newMsg.id ||
              (m.sender === sender &&
                m.text === newMsg.text &&
                Math.abs(m.timestamp - timestamp) < 5000),
          )
          if (alreadyExists) return prev

          const updatedMessages = [...target.messages, newMsg].sort(
            (a, b) => a.timestamp - b.timestamp,
          )
          const isSelected =
            target.id === selectedCustomerId ||
            target.summaryId === selectedCustomerId ||
            target.rawPhone === selectedPhone ||
            (target.canonicalPhone && key.includes(target.canonicalPhone))

          // Guarda 3b: mensagem chegando com a conversa ABERTA aparece no thread e NÃO incrementa badge;
          // conversa FECHADA sobe ao topo com badge +1 sem recarregar;
          // mensagem do próprio atendente NÃO incrementa badge
          const shouldIncrementBadge = !isFromMe && !isSelected

          const updatedTarget: WhatsAppCustomer = {
            ...target,
            messages: updatedMessages,
            lastActivity: timeStr,
            lastTimestamp: timestamp,
            unreadCount: shouldIncrementBadge
              ? (target.unreadCount || 0) + 1
              : target.unreadCount || 0,
            status: shouldIncrementBadge && target.status === 'resolvido' ? 'novo' : target.status,
          }

          // Se a conversa estiver aberta e for do cliente, marcar leitura automaticamente (Guarda 3a)
          if (isSelected && !isFromMe) {
            markWhatsAppAsRead(rawPhone, timestamp, target.summaryId)
          }

          const copy = [...prev]
          copy[index] = updatedTarget
          // Reordena pelo mais recente sem piscar (conversa fechada ou aberta sobe ao topo)
          return copy.sort((a, b) => b.lastTimestamp - a.lastTimestamp)
        }

        // Se a conversa não existe ainda no estado local, programa fetch debounced
        triggerDebouncedFetch()
        return prev
      })
    },
    [selectedCustomerId, selectedPhone, triggerDebouncedFetch],
  )

  const handleRealtimeProcessing = useCallback(
    (e: any) => {
      const proc = e.record
      if (!proc || !proc.phone) {
        triggerDebouncedFetch()
        return
      }

      const norm = extractNormalizedPhone(proc.phone)
      if (!norm) {
        triggerDebouncedFetch()
        return
      }

      const key = norm.length === 10 || norm.length === 11 ? `55${norm}` : norm
      const aiReply = (proc.aiReplyText || '').trim()

      if (aiReply && (proc.replySent || proc.status === 'completed')) {
        const replyDate = new Date(proc.updated || proc.created || Date.now())
        const timestamp = replyDate.getTime()
        const timeStr = formatActivityTime(replyDate)

        const aiMsg: WhatsAppMessage = {
          id: `proc-ai-${proc.id}`,
          text: aiReply,
          time: timeStr,
          sender: 'ai',
          timestamp,
        }

        setCustomers((prev) => {
          const index = prev.findIndex((c) => {
            const cNorm = normalizePhoneKey(c.rawPhone || c.phone)
            return cNorm === key || (c.rawPhone && c.rawPhone === key)
          })

          if (index >= 0) {
            const target = prev[index]
            const alreadyExists = target.messages.some(
              (m) =>
                m.id === aiMsg.id ||
                (m.sender === 'ai' &&
                  m.text.trim() === aiReply &&
                  Math.abs(m.timestamp - timestamp) < 10000),
            )
            if (alreadyExists) return prev

            const updatedMessages = [...target.messages, aiMsg].sort(
              (a, b) => a.timestamp - b.timestamp,
            )
            const updatedTarget: WhatsAppCustomer = {
              ...target,
              messages: updatedMessages,
              lastActivity: timeStr,
              lastTimestamp: timestamp,
            }

            const copy = [...prev]
            copy[index] = updatedTarget
            return copy.sort((a, b) => b.lastTimestamp - a.lastTimestamp)
          }

          triggerDebouncedFetch()
          return prev
        })
      } else {
        triggerDebouncedFetch()
      }
    },
    [triggerDebouncedFetch],
  )

  // Handler realtime para atualizações na tabela chat_summaries (zeramento de badge, novas mensagens)
  const handleRealtimeChatSummary = useCallback(
    (e: any) => {
      const rec = e.record
      if (!rec) return
      const cPhone = rec.canonical_phone
      if (!cPhone) return

      setCustomers((prev) => {
        const index = prev.findIndex((c) => {
          return c.canonicalPhone === cPhone || c.summaryId === rec.id
        })
        if (index < 0) return prev

        const target = prev[index]
        const isSelected =
          target.id === selectedCustomerId ||
          target.summaryId === selectedCustomerId ||
          target.rawPhone === selectedPhone

        // Se o evento zerou unread_count ou veio com nova contagem
        const unreadCount = isSelected ? 0 : Number(rec.unread_count) || 0

        const updated: WhatsAppCustomer = {
          ...target,
          unreadCount,
          lastActivity: rec.last_message_at
            ? formatActivityTime(new Date(rec.last_message_at))
            : target.lastActivity,
          lastTimestamp: rec.last_message_at
            ? new Date(rec.last_message_at).getTime()
            : target.lastTimestamp,
          lastMessagePreview: rec.last_message_preview || target.lastMessagePreview,
          lastMessageDirection: rec.last_message_direction || target.lastMessageDirection,
        }

        const copy = [...prev]
        copy[index] = updated
        return copy.sort((a, b) => b.lastTimestamp - a.lastTimestamp)
      })
    },
    [selectedCustomerId, selectedPhone],
  )

  useRealtime('chat_summaries', handleRealtimeChatSummary)
  useRealtime('webhook_received', handleRealtimeWebhook)
  useRealtime('message_processing', handleRealtimeProcessing)
  useRealtime('whatsapp_read_states', triggerDebouncedFetch)
  useRealtime('quotes', () => {
    setHistoryRefreshKey((k) => k + 1)
    triggerDebouncedFetch()
  })

  // Polling moderado a cada 45 segundos (somente se a aba estiver visível) para evitar 429
  useEffect(() => {
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchData(true)
      }
    }, 45000)
    return () => clearInterval(interval)
  }, [fetchData])

  // Busca sob demanda além da janela de 60 dias (com debounce de 400ms, mesmo cursor T0 e merge idempotente)
  const lastSearchTermRef = useRef<string>('')
  const searchDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const trimmed = search.trim()
    if (!trimmed || trimmed.length < 2) {
      lastSearchTermRef.current = ''
      setIsSearchingHistory(false)
      if (searchDebounceTimerRef.current) {
        clearTimeout(searchDebounceTimerRef.current)
      }
      return
    }

    if (searchDebounceTimerRef.current) {
      clearTimeout(searchDebounceTimerRef.current)
    }

    searchDebounceTimerRef.current = setTimeout(async () => {
      lastSearchTermRef.current = trimmed
      setIsSearchingHistory(true)

      try {
        // Query DIRETA no backend: caminho próprio e leve fora da fila de carga completa,
        // eliminando concorrência de cursors simultâneos e 429
        const directResults = await searchWhatsAppConversationsDirect(trimmed)

        if (directResults.length > 0) {
          setCustomers((prev) => mergeWhatsAppCustomers(prev, directResults))
        }
      } catch (searchErr) {
        console.warn('[ATENDIMENTO-BUSCA] Erro na busca direta sob demanda:', searchErr)
      } finally {
        setIsSearchingHistory(false)
      }
    }, 400)

    return () => {
      if (searchDebounceTimerRef.current) {
        clearTimeout(searchDebounceTimerRef.current)
      }
    }
  }, [search, frozenT0Iso])

  // Carga sob demanda ao rolar a lista de conversas até o fim
  const isLoadingOlderRef = useRef(false)
  const handleLoadOlderConversations = useCallback(async () => {
    if (isLoadingOlderRef.current || hasReachedOldestHistory || loading) return

    isLoadingOlderRef.current = true
    setIsLoadingOlderConversations(true)

    try {
      // Determina a fronteira mais antiga atualmente carregada ou a janela de 60 dias a partir de T0
      const currentT0 = frozenT0Iso || new Date().toISOString()
      const t0Time = new Date(currentT0).getTime()
      const default60DaysAgo = new Date(
        t0Time - DEFAULT_WHATSAPP_DAYS_WINDOW * 24 * 60 * 60 * 1000,
      ).toISOString()

      // Encontrar a mensagem/atividade mais antiga entre todos os clientes carregados
      let oldestTimestamp = Infinity
      for (const c of customers) {
        for (const m of c.messages || []) {
          if (m.timestamp && m.timestamp < oldestTimestamp) {
            oldestTimestamp = m.timestamp
          }
        }
      }

      let olderThanIso = default60DaysAgo
      if (oldestTimestamp < Infinity && oldestTimestamp > 0) {
        const oldestIso = new Date(oldestTimestamp).toISOString()
        // Usa a data mais antiga para continuar paginando para trás
        if (oldestIso < default60DaysAgo) {
          olderThanIso = oldestIso
        }
      }

      const olderResults = await loadWhatsAppConversations({
        olderThanIso,
        frozenT0Iso: currentT0,
        isDemandExtension: true,
        limitPages: 2,
        pageSize: 300,
      })

      if (olderResults.length === 0) {
        setHasReachedOldestHistory(true)
      } else {
        setCustomers((prev) => {
          const merged = mergeWhatsAppCustomers(prev, olderResults)
          // Se o número de conversas ou mensagens não expandiu, marcamos o fim
          if (merged.length === prev.length) {
            const prevTotalMsgs = prev.reduce((acc, c) => acc + (c.messages?.length || 0), 0)
            const newTotalMsgs = merged.reduce((acc, c) => acc + (c.messages?.length || 0), 0)
            if (newTotalMsgs === prevTotalMsgs) {
              setHasReachedOldestHistory(true)
            }
          }
          return merged
        })
      }
    } catch (err) {
      console.warn('[ATENDIMENTO-SCROLL] Erro ao carregar histórico anterior sob demanda:', err)
    } finally {
      isLoadingOlderRef.current = false
      setIsLoadingOlderConversations(false)
    }
  }, [frozenT0Iso, hasReachedOldestHistory, loading, customers])

  const handleConversationListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    const threshold = 150
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    if (distanceToBottom <= threshold) {
      handleLoadOlderConversations()
    }
  }

  const activeCustomer = (() => {
    // 1. Procurar por ID se tiver selectedCustomerId
    if (selectedCustomerId) {
      const byId = customers.find(
        (c) => c.id === selectedCustomerId || c.summaryId === selectedCustomerId,
      )
      if (byId) return byId
    }

    // 2. Fallback por telefone se o ID mudou ou não existe mais
    if (selectedPhone) {
      const normSaved = normalizePhoneKey(selectedPhone)
      const byPhone = customers.find((c) => {
        const cNorm = normalizePhoneKey(c.canonicalPhone || c.rawPhone || c.phone)
        return cNorm === normSaved || (c.rawPhone && c.rawPhone === selectedPhone)
      })
      if (byPhone) return byPhone
    }

    // 3. NÃO saltar para customers[0] se não encontrar match
    return undefined
  })()

  // Carga SOB DEMANDA das mensagens reais ao abrir conversa (Passo 3 & Guarda 3c)
  // Guarda 5: se não houver mensagens ou resumo corrompido, dispara reconstrução
  const activePhoneTarget = activeCustomer ? activeCustomer.rawPhone || activeCustomer.phone : ''
  const activeSummaryId = activeCustomer?.summaryId

  const loadActiveCustomerMessagesOnDemand = useCallback(
    async (phone: string, page = 1, append = false) => {
      if (!phone) return
      if (page === 1) {
        setLoadingActiveMessages(true)
        setLoadingActiveMessagesError(null)
      } else {
        setIsLoadingMoreActiveMessages(true)
      }

      try {
        // Bloco B: Carrega apenas 50 mensagens mais recentes na abertura ou por página de scroll
        const perPage = 50
        const fetched = await loadCustomerConversationMessages(phone, { page, perPage })

        // Se página 1 e fetched vazio, tentar reconstrução defensiva (Guarda 5)
        if (page === 1 && fetched.length === 0) {
          await rebuildMissingChatSummary(phone)
        }

        setCustomers((prev) => {
          const index = prev.findIndex((c) => {
            const cNorm = normalizePhoneKey(c.canonicalPhone || c.rawPhone || c.phone)
            const pNorm = normalizePhoneKey(phone)
            return cNorm === pNorm || c.rawPhone === phone
          })
          if (index < 0) return prev

          const current = prev[index]
          let mergedMessages: WhatsAppMessage[]

          if (append) {
            // Merge idempotente por ID
            const existingIds = new Set(current.messages.map((m) => m.id))
            const newOnes = fetched.filter((m) => !existingIds.has(m.id))
            mergedMessages = [...current.messages, ...newOnes]
          } else {
            // Substitui o preview sintético da lista pelas mensagens reais
            // NUNCA substituir current.messages por array vazio: se fetched vier vazio, preserva as mensagens já presentes
            if (fetched.length > 0) {
              mergedMessages = fetched
            } else {
              mergedMessages = current.messages || []
            }
          }

          mergedMessages.sort((a, b) => a.timestamp - b.timestamp)

          const copy = [...prev]
          copy[index] = {
            ...current,
            messages: mergedMessages,
          }
          return copy
        })

        setHasMoreActiveMessages(fetched.length >= perPage)
        setActiveMessagesPage(page)
      } catch (err: any) {
        console.warn('[ATENDIMENTO-DEMAND] Erro ao carregar mensagens sob demanda:', err)
        if (page === 1) {
          setLoadingActiveMessagesError(
            err?.message || 'Falha ao carregar mensagens desta conversa.',
          )
        }
      } finally {
        setLoadingActiveMessages(false)
        setIsLoadingMoreActiveMessages(false)
      }
    },
    [],
  )

  // Disparar carga sob demanda ao trocar de conversa selecionada
  useEffect(() => {
    if (!activePhoneTarget) return
    setActiveMessagesPage(1)
    setHasMoreActiveMessages(true)
    loadActiveCustomerMessagesOnDemand(activePhoneTarget, 1, false)
  }, [activePhoneTarget, loadActiveCustomerMessagesOnDemand])

  // Rolar para cima para carregar histórico anterior da mesma conversa sob demanda (preservando scroll)
  const handleChatScrollTop = useCallback(async () => {
    const el = chatContainerRef.current
    if (!el || isLoadingMoreActiveMessages || !hasMoreActiveMessages || !activePhoneTarget) return
    if (el.scrollTop <= 60) {
      const prevScrollHeight = el.scrollHeight
      const nextPage = activeMessagesPage + 1
      await loadActiveCustomerMessagesOnDemand(activePhoneTarget, nextPage, true)
      // Preservar posição do scroll
      requestAnimationFrame(() => {
        if (chatContainerRef.current) {
          const newScrollHeight = chatContainerRef.current.scrollHeight
          chatContainerRef.current.scrollTop = newScrollHeight - prevScrollHeight
        }
      })
    }
  }, [
    activeMessagesPage,
    activePhoneTarget,
    hasMoreActiveMessages,
    isLoadingMoreActiveMessages,
    loadActiveCustomerMessagesOnDemand,
  ])

  // Unifica mensagens e orçamentos em uma timeline cronológica única de eventos
  type ChatTimelineItem =
    | { kind: 'message'; data: WhatsAppMessage; timestamp: number }
    | { kind: 'quote'; data: Quote; timestamp: number }

  const timelineItems: ChatTimelineItem[] = activeCustomer
    ? [
        ...(activeCustomer.messages || []).map(
          (m): ChatTimelineItem => ({
            kind: 'message',
            data: m,
            timestamp: m?.timestamp || 0,
          }),
        ),
        ...(activeCustomer.quotes || []).map(
          (q): ChatTimelineItem => ({
            kind: 'quote',
            data: q,
            timestamp: q?.created ? new Date(q.created).getTime() : 0,
          }),
        ),
      ].sort((a, b) => a.timestamp - b.timestamp)
    : []

  // Sincronizar selectedPhone e localStorage se activeCustomer existir e for diferente
  useEffect(() => {
    if (!activeCustomer) return
    const custPhone = activeCustomer.rawPhone || activeCustomer.phone
    if (custPhone && custPhone !== selectedPhone) {
      setSelectedPhone(custPhone)
      try {
        localStorage.setItem('rpa_whatsapp_last_phone', custPhone)
      } catch {
        /* ignore */
      }
    }
  }, [activeCustomer?.id, activeCustomer?.rawPhone, activeCustomer?.phone, selectedPhone])

  // Persistir leitura sempre que uma conversa for selecionada / aberta
  useEffect(() => {
    if (!activeCustomer) return
    const msgs = activeCustomer.messages || []
    if (msgs.length === 0) return

    const lastMsg = msgs[msgs.length - 1]
    const targetPhone = activeCustomer.rawPhone || activeCustomer.phone
    const currentLastRead = activeCustomer.lastReadAt || 0

    // Se houver mensagens não lidas ou o último timestamp for maior que lastReadAt
    if (
      lastMsg.timestamp > currentLastRead ||
      (activeCustomer.unreadCount && activeCustomer.unreadCount > 0)
    ) {
      // Atualiza o estado local imediatamente
      setCustomers((prev) =>
        prev.map((c) =>
          c.id === activeCustomer.id
            ? { ...c, unreadCount: 0, lastReadAt: lastMsg.timestamp, status: 'em_atendimento' }
            : c,
        ),
      )
      // Grava no banco de dados para persistência definitiva (Guarda 3a)
      markWhatsAppAsRead(targetPhone, lastMsg.timestamp, activeCustomer.summaryId)
    }
  }, [activeCustomer?.id, activeCustomer?.messages?.length, activeCustomer?.summaryId])

  // Abrir a conversa AQUI também marca o lead como visto (pedido dele 08/12):
  // antes só clicar no card do funil apagava a borda vermelha, obrigando a clicar
  // duas vezes na mesma pessoa (uma no Atendimento, outra no funil).
  useEffect(() => {
    const cid = activeCustomer?.customerId
    if (!cid) return
    pb.collection('customers')
      .update(cid, { lead_viewed: true })
      .catch(() => {})
  }, [activeCustomer?.customerId])

  const checkIfNearBottom = () => {
    const el = chatContainerRef.current
    if (!el) return true
    const threshold = 120
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    return distanceToBottom <= threshold
  }

  const handleChatScroll = () => {
    const isNear = checkIfNearBottom()
    isNearBottomRef.current = isNear
    if (isNear && hasUnreadBelow) {
      setHasUnreadBelow(false)
    }
    // Suporte a carga para trás ao rolar para o topo
    handleChatScrollTop()
  }

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTo({
        top: chatContainerRef.current.scrollHeight,
        behavior,
      })
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior })
    }
    setHasUnreadBelow(false)
    isNearBottomRef.current = true
  }

  // Controle inteligente de scroll
  useLayoutEffect(() => {
    if (!activeCustomer) return

    const currentCustId = activeCustomer.id
    const currentItemsCount = timelineItems.length
    const isNewConversation = prevCustomerIdRef.current !== currentCustId
    const hadItems = prevMessagesCountRef.current
    const itemAdded = currentItemsCount > hadItems

    if (isNewConversation) {
      // (a) Ao abrir/selecionar conversa pela primeira vez: rolar direto para o fim
      prevCustomerIdRef.current = currentCustId
      prevMessagesCountRef.current = currentItemsCount
      setHasUnreadBelow(false)
      // timeout pequeno para dar tempo do container medir layout se acabou de renderizar
      requestAnimationFrame(() => {
        scrollToBottom('auto')
      })
      return
    }

    // Mesmo cliente já aberto
    if (shouldScrollOnSendRef.current) {
      // (b) Envio do próprio usuário: sempre rolar para o fim
      shouldScrollOnSendRef.current = false
      prevMessagesCountRef.current = currentItemsCount
      requestAnimationFrame(() => {
        scrollToBottom('smooth')
      })
      return
    }

    if (itemAdded) {
      // Nova mensagem de terceiro ou atualização de dados
      if (isNearBottomRef.current) {
        // Usuário já está perto do fim: rolar suavemente
        requestAnimationFrame(() => {
          scrollToBottom('smooth')
        })
      } else {
        // Usuário está rolando para cima lendo histórico: NÃO mover o scroll
        setHasUnreadBelow(true)
      }
    }

    prevMessagesCountRef.current = currentItemsCount
  }, [activeCustomer?.id, timelineItems.length])

  const filteredCustomers = customers
    .filter((c) => {
      const trimmedSearch = search.trim()

      // Quando o usuário está buscando ativamente (por nome, telefone ou mensagem),
      // a busca sobrepõe os filtros de abas para que conversas antigas (>60 dias) ou resolvidas
      // NUNCA fiquem invisíveis ou inacessíveis para o operador
      if (!trimmedSearch) {
        // Filtro de status customizado com 6 botões (apenas quando não há busca ativa)
        if (statusFilter === 'todos') {
          if (c.customerId) {
            const linkedCust = customersMap.get(c.customerId)
            if (linkedCust?.pipeline_status === 'perdido') {
              return false
            }
          }
        } else if (statusFilter === 'novo') {
          // "Novos": todas as conversas sem filtro de status
        } else if (statusFilter === 'nao_lidos') {
          if (!(c.unreadCount && c.unreadCount > 0)) return false
        } else if (statusFilter === 'em_atendimento') {
          if (c.status !== 'em_atendimento') return false
        } else if (statusFilter === 'antigos') {
          // Guarda 3d: filtros usam apenas campos do resumo
          const lastMsgTime = c.lastTimestamp || 0
          const sevenDaysAgo = Date.now() - 7 * 24 * 3600 * 1000
          if (!lastMsgTime || lastMsgTime > sevenDaysAgo) return false
        } else if (statusFilter === 'inativos') {
          if (c.status !== 'resolvido') return false
        }

        // Filtro PF / PJ (apenas quando não há busca ativa)
        if (typeFilter !== 'ALL' && c.type !== typeFilter) return false
      }

      // Busca por texto, nome ou telefone
      if (trimmedSearch) {
        const term = trimmedSearch.toLowerCase()
        const searchClean = cleanPhoneNumber(trimmedSearch)
        const custClean = cleanPhoneNumber(c.rawPhone || c.phone)

        const matchesBasic =
          (c.name || '').toLowerCase().includes(term) ||
          (c.phone || '').includes(trimmedSearch) ||
          (c.company || '').toLowerCase().includes(term)

        if (matchesBasic) {
          return true
        }

        // Se a busca contiver dígitos (busca por telefone), comparar números limpos e variantes
        if (searchClean.length >= 4) {
          if (custClean.includes(searchClean) || searchClean.includes(custClean)) {
            return true
          }
          const variants = getPhoneVariants(searchClean)
          if (
            variants.some(
              (v) =>
                custClean.includes(cleanPhoneNumber(v)) || cleanPhoneNumber(v).includes(custClean),
            )
          ) {
            return true
          }
        }

        // Se o termo tem 2+ caracteres e não casou em nome/telefone/empresa, busca nas mensagens
        if (trimmedSearch.length >= 2) {
          const matchesMessage = (c.messages || []).some((m) =>
            (m.text || '').toLowerCase().includes(term),
          )
          if (matchesMessage) {
            return true
          }
        }

        return false
      }
      return true
    })
    .sort((a, b) => {
      const getLastTimestamp = (conv: WhatsAppCustomer): number => {
        const msgs = conv.messages || []
        const msgTs =
          msgs.length > 0 && msgs[msgs.length - 1] ? msgs[msgs.length - 1].timestamp || 0 : 0
        return Math.max(conv.lastTimestamp || 0, msgTs)
      }

      // PEDIDO DELE (08/12): buscando "Pedro", o Pedro tem que vir antes de
      // "Cesar Augusto Pedroso". Quem comeca com o termo vem primeiro; quem tem no
      // meio ou no fim vem depois. Dentro de cada grupo: alfabetica quando ha busca
      // ativa (antes era por data da ultima mensagem, e o resultado exato se perdia).
      if (trimmedSearch) {
        const termo = trimmedSearch.toLowerCase()
        const normaliza = (s: string) =>
          (s || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
        const peso = (conv: WhatsAppCustomer) => {
          const nome = normaliza(conv.name)
          const empresa = normaliza(conv.company || '')
          if (nome.startsWith(termo)) return 0
          if (empresa.startsWith(termo)) return 1
          if (nome.split(/\s+/).some((p) => p.startsWith(termo))) return 2
          if (nome.includes(termo)) return 3
          if (empresa.includes(termo)) return 4
          return 5
        }
        return peso(a) - peso(b) || normaliza(a.name).localeCompare(normaliza(b.name))
      }

      switch (statusFilter) {
        case 'todos':
        case 'novo': {
          // Ordenar por atividade mais recente: mais recente → mais antiga (descendente) - Guarda 3d
          const tA = a.lastTimestamp || getLastTimestamp(a)
          const tB = b.lastTimestamp || getLastTimestamp(b)
          return tB - tA
        }
        case 'nao_lidos': {
          // Ordenar da mais antiga → mais recente - Guarda 3d
          const tA = a.lastTimestamp || getLastTimestamp(a)
          const tB = b.lastTimestamp || getLastTimestamp(b)
          return tA - tB
        }
        case 'em_atendimento': {
          // Ordenar mais recente → mais antiga - Guarda 3d
          const tA = a.lastTimestamp || getLastTimestamp(a)
          const tB = b.lastTimestamp || getLastTimestamp(b)
          return tB - tA
        }
        case 'antigos': {
          // Ordenar da mais antiga → mais nova - Guarda 3d
          const tA = a.lastTimestamp || getLastTimestamp(a)
          const tB = b.lastTimestamp || getLastTimestamp(b)
          return tA - tB
        }
        case 'inativos': {
          // Ordenar pela data de fechamento: mais recente → mais antiga - Guarda 3d
          const convRecordA = a as any
          const convRecordB = b as any
          const tA = convRecordA.updated
            ? new Date(convRecordA.updated).getTime()
            : a.lastTimestamp || getLastTimestamp(a)
          const tB = convRecordB.updated
            ? new Date(convRecordB.updated).getTime()
            : b.lastTimestamp || getLastTimestamp(b)
          return tB - tA
        }
        default:
          return (b.lastTimestamp || getLastTimestamp(b)) - (a.lastTimestamp || getLastTimestamp(a))
      }
    })

  // Processamento comum de anexo (clique no clipe ou colar via clipboard)
  const processAttachmentFile = async (file: File) => {
    if (!activeCustomer) return

    // Checar conexão do WhatsApp antes de abrir modal ou permitir envio
    const connected = await checkConnectionStatus()
    if (!connected) {
      toast({
        title: 'WhatsApp Desconectado',
        description:
          'O envio de anexos só funciona com o WhatsApp conectado à Z-API. Conecte o WhatsApp nas configurações.',
        variant: 'destructive',
      })
      return
    }

    const MAX_SIZE_MB = 15
    const MAX_BYTES = MAX_SIZE_MB * 1024 * 1024
    if (file.size > MAX_BYTES) {
      toast({
        title: 'Arquivo muito grande',
        description: `O limite máximo por anexo é de ${MAX_SIZE_MB}MB. O arquivo selecionado tem ${(file.size / (1024 * 1024)).toFixed(1)}MB.`,
        variant: 'destructive',
      })
      return
    }

    // Converter para base64 data URL
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result as string
      setSelectedFile(file)
      setFileBase64(result)
      setFileCaption('')
      setIsAttachmentModalOpen(true)
    }
    reader.onerror = () => {
      toast({
        title: 'Erro ao ler arquivo',
        description: 'Não foi possível carregar os dados do arquivo.',
        variant: 'destructive',
      })
    }
    reader.readAsDataURL(file)
  }

  // Manipulação de seleção de arquivo
  const handleClipClick = async () => {
    if (!activeCustomer) return

    // Checar conexão do WhatsApp antes de abrir seletor ou permitir envio
    const connected = await checkConnectionStatus()
    if (!connected) {
      toast({
        title: 'WhatsApp Desconectado',
        description:
          'O envio de anexos só funciona com o WhatsApp conectado à Z-API. Conecte o WhatsApp nas configurações.',
        variant: 'destructive',
      })
      return
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = ''
      fileInputRef.current.click()
    }
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    processAttachmentFile(file)
  }

  const handleChatPaste = (e: React.ClipboardEvent) => {
    const files = e.clipboardData?.files
    if (!files || files.length === 0) {
      // Nenhum arquivo colado (é texto puro): não interceptar
      return
    }

    // Há arquivo(s) colados: previne comportamento padrão de colar
    e.preventDefault()

    if (files.length > 1) {
      toast({
        title: 'Apenas 1 anexo por mensagem',
        description: 'Foi anexado o primeiro arquivo. O WhatsApp suporta 1 anexo por mensagem.',
      })
    }

    processAttachmentFile(files[0])
  }

  const handleSendAttachment = async () => {
    if (!selectedFile || !fileBase64 || !activeCustomer) return

    // Revalidar conexão antes do envio
    const connected = await checkConnectionStatus()
    if (!connected) {
      toast({
        title: 'WhatsApp Desconectado',
        description:
          'O envio de anexos só funciona com o WhatsApp conectado à Z-API e não é permitido neste modo.',
        variant: 'destructive',
      })
      return
    }

    setIsSendingAttachment(true)
    const captionTrimmed = fileCaption.trim()
    const fileName = selectedFile.name
    const isImg =
      selectedFile.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(fileName)
    const attachType: 'image' | 'document' = isImg ? 'image' : 'document'

    const now = new Date()
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(
      2,
      '0',
    )}`

    // Mensagem otimista imediata para aparecer na conversa na hora
    const optimisticMsg: WhatsAppMessage = {
      id: `agent-file-${Date.now()}`,
      text: captionTrimmed,
      time: timeStr,
      sender: 'agent',
      timestamp: now.getTime(),
      attachmentUrl: fileBase64,
      attachmentName: fileName,
      attachmentType: attachType,
    }

    shouldScrollOnSendRef.current = true

    setCustomers((prev) =>
      prev.map((c) => {
        if (c.id === activeCustomer.id) {
          return {
            ...c,
            lastActivity: timeStr,
            messages: [...(c.messages || []), optimisticMsg],
          }
        }
        return c
      }),
    )

    try {
      const targetPhone = activeCustomer.rawPhone || activeCustomer.phone
      const sendRes = await sendWhatsAppMessage(targetPhone, captionTrimmed, {
        document: fileBase64,
        fileName: fileName,
        isImage: isImg,
        caption: captionTrimmed,
      })

      if (sendRes.ok && sendRes.zapiSuccess) {
        toast({
          title: 'Anexo Enviado!',
          description: isImg
            ? `Imagem enviada com sucesso para ${activeCustomer.name}.`
            : `Documento "${fileName}" enviado com sucesso para ${activeCustomer.name}.`,
        })
      } else {
        toast({
          title: 'Aviso de envio',
          description: sendRes.zapiError || 'Não foi possível confirmar a entrega do anexo.',
          variant: 'destructive',
        })
      }

      // Fechar modal e limpar estado
      setIsAttachmentModalOpen(false)
      setSelectedFile(null)
      setFileBase64('')
      setFileCaption('')
    } catch (err: any) {
      console.error('Erro ao enviar anexo via Z-API:', err)
      toast({
        title: 'Falha no envio do anexo',
        description: err?.message || 'Erro ao comunicar com a Z-API.',
        variant: 'destructive',
      })
    } finally {
      setIsSendingAttachment(false)
    }
  }

  const handleDownloadAttachment = (dataUrl: string, name: string) => {
    try {
      const link = document.createElement('a')
      link.href = dataUrl
      link.download = name || 'arquivo'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    } catch (err) {
      console.error('Erro ao baixar anexo:', err)
      window.open(dataUrl, '_blank')
    }
  }

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inputText.trim() || !activeCustomer) return

    const textToSend = inputText.trim()
    const now = new Date()
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(
      2,
      '0',
    )}`

    const newMsg: WhatsAppMessage = {
      id: `msg-${Date.now()}`,
      text: textToSend,
      time: timeStr,
      sender: 'agent',
      timestamp: now.getTime(),
    }

    shouldScrollOnSendRef.current = true

    setCustomers((prev) =>
      prev.map((c) => {
        if (c.id === activeCustomer.id) {
          return {
            ...c,
            lastActivity: timeStr,
            messages: [...(c.messages || []), newMsg],
          }
        }
        return c
      }),
    )

    setInputText('')

    // Enviar via backend Z-API se configurado
    try {
      const targetPhone = activeCustomer.rawPhone || activeCustomer.phone
      const sendRes = await sendWhatsAppMessage(targetPhone, textToSend)
      if (!sendRes.zapiSuccess) {
        console.log('Mensagem registrada localmente. Z-API offline ou não configurada.')
      }
    } catch (sendErr: any) {
      console.warn('Erro ao disparar mensagem para o backend:', sendErr)
      toast({
        title: 'Aviso de envio',
        description: sendErr?.message || 'Falha ao despachar mensagem pelo WhatsApp.',
        variant: 'destructive',
      })
    }
  }

  // Inicia conversa com número buscado que não possui histórico ou cliente
  const handleStartConversationWithPhone = async (inputPhone: string) => {
    const rawClean = cleanPhoneNumber(inputPhone)
    if (rawClean.length < 8) return

    // Obter variantes canônicas para resolução precisa
    const variants = getPhoneVariants(rawClean)
    // Se o número tiver 10 ou 11 dígitos, adicionamos variante internacional 55 se aplicável
    let standardPhone = rawClean
    if (
      !standardPhone.startsWith('55') &&
      (standardPhone.length === 10 || standardPhone.length === 11)
    ) {
      standardPhone = `55${standardPhone}`
    }

    setIsStartingConversation(true)
    try {
      // 1. Verificar se já existe conversa carregada na memória com esse telefone ou variante
      const existingInList = customers.find((c) => {
        const cPhoneClean = cleanPhoneNumber(c.rawPhone || c.phone)
        return (
          cPhoneClean === rawClean ||
          cPhoneClean === standardPhone ||
          variants.some((v) => cleanPhoneNumber(v) === cPhoneClean)
        )
      })

      if (existingInList) {
        setSelectedCustomerId(existingInList.id)
        const target = existingInList.rawPhone || existingInList.phone
        setSelectedPhone(target)
        try {
          localStorage.setItem('rpa_whatsapp_last_phone', target)
        } catch {
          /* ignore */
        }
        setSearch('')
        toast({
          title: 'Conversa selecionada',
          description: `Conversa com ${existingInList.name || formatPhoneDisplay(target)} aberta.`,
        })
        return
      }

      // 2. Procurar se o cliente já existe na base de dados de customers (REAPROVEITAMENTO OBRIGATÓRIO)
      let existingCustomer: Customer | null = null
      try {
        existingCustomer = await findCustomerByPhone(rawClean)
        if (!existingCustomer && standardPhone !== rawClean) {
          existingCustomer = await findCustomerByPhone(standardPhone)
        }
        // Fallback amplo em todas as variantes conhecidas do motor de deduplicação
        if (!existingCustomer) {
          for (const v of variants) {
            existingCustomer = await findCustomerByPhone(v)
            if (existingCustomer) break
          }
        }
      } catch (err) {
        console.warn('Erro ao consultar cliente por telefone:', err)
      }

      let customerId = existingCustomer?.id || ''
      let customerName = existingCustomer?.name || formatPhoneDisplay(standardPhone)
      let customerType = existingCustomer?.type || 'PF'
      let customerCompany = existingCustomer?.company || ''

      // Se cliente não existe, criar novo cliente com status novo
      if (!existingCustomer) {
        try {
          const createdCust = await createCustomer({
            name: customerName,
            phone: standardPhone,
            type: customerType,
            whatsapp_status: 'novo',
          })
          customerId = createdCust.id
          customerName = createdCust.name
          customerType = createdCust.type
        } catch (err: any) {
          console.warn('Erro ao criar cliente para nova conversa:', err)
        }
      }

      // 3. Montar a estrutura da nova conversa
      const now = new Date()
      const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
      const newConvId = `conv-new-${standardPhone}`

      const newConversation: WhatsAppCustomer = {
        id: newConvId,
        customerId: customerId,
        name: customerName,
        phone: formatPhoneDisplay(standardPhone),
        rawPhone: standardPhone,
        type: customerType,
        company: customerCompany,
        status: 'novo',
        lastActivity: timeStr,
        lastTimestamp: now.getTime(),
        unreadCount: 0,
        messages: [],
      }

      // Adiciona na lista no topo e seleciona
      setCustomers((prev) => [newConversation, ...prev.filter((c) => c.id !== newConvId)])
      setSelectedCustomerId(newConvId)
      setSelectedPhone(standardPhone)
      try {
        localStorage.setItem('rpa_whatsapp_last_phone', standardPhone)
      } catch {
        /* ignore */
      }
      setSearch('')

      toast({
        title: 'Conversa iniciada',
        description: `Conversa iniciada com ${customerName}. Você já pode enviar mensagens.`,
      })
    } catch (err: any) {
      console.error('Erro ao iniciar conversa com número:', err)
      toast({
        title: 'Erro ao iniciar conversa',
        description: err?.message || 'Não foi possível iniciar o atendimento.',
        variant: 'destructive',
      })
    } finally {
      setIsStartingConversation(false)
    }
  }

  // Garante que o cliente selecionado tenha um customerId no banco para vincular orçamentos
  const handleOpenProductQuote = async () => {
    if (!activeCustomer) return

    if (!activeCustomer.customerId) {
      try {
        const created = await createCustomer({
          name: activeCustomer.name,
          phone: activeCustomer.rawPhone || activeCustomer.phone,
          type: activeCustomer.type,
          company: activeCustomer.company,
        })
        activeCustomer.customerId = created.id
        // atualiza estado local
        setCustomers((prev) =>
          prev.map((c) => (c.id === activeCustomer.id ? { ...c, customerId: created.id } : c)),
        )
      } catch (err) {
        console.warn('Erro ao auto-vincular cliente para orçamento:', err)
      }
    }

    setIsProductModalOpen(true)
  }

  // Abrir a tela de orçamento JÁ com o cliente da conversa preenchido.
  // Pedido dele (30/11): "se eu já estou dentro do cliente, já vem preenchido".
  // Se o contato ainda não tem cadastro, cria o mínimo (nome ou telefone) para
  // o orçamento não abrir vazio — a documentação fica para o fechamento.
  const handleOpenNewQuote = async () => {
    if (!activeCustomer) {
      navigate('/orcamentos/novo')
      return
    }

    let cid = activeCustomer.customerId

    if (!cid) {
      const telefone = activeCustomer.rawPhone || activeCustomer.phone
      try {
        const existente = await findCustomerByPhone(telefone)
        if (existente?.id) cid = existente.id
      } catch (buscaErr) {
        console.warn('Busca por telefone ao abrir orçamento:', buscaErr)
      }

      if (!cid) {
        try {
          const nome = (activeCustomer.name || '').trim()
          const semNome =
            !nome || /^\d+$/.test(nome.replace(/\D/g, '')) || /n[uú]mero n[aã]o salvo/i.test(nome)
          const criado = await createCustomer({
            name: semNome ? telefone : nome,
            phone: telefone,
            contact_name: semNome ? '' : nome,
            customer_type: 'Cliente',
          } as any)
          cid = criado.id
          activeCustomer.customerId = criado.id
          setCustomers((prev) =>
            prev.map((c) => (c.id === activeCustomer.id ? { ...c, customerId: criado.id } : c)),
          )
        } catch (criaErr) {
          console.warn('Não foi possível vincular o contato ao orçamento:', criaErr)
        }
      }
    }

    navigate(cid ? `/orcamentos/novo?customerId=${cid}` : '/orcamentos/novo')
  }

  const handleUpdateStatus = async (newStatus: WhatsAppStatus) => {
    if (!activeCustomer) return
    // Atualização otimista na lista local
    setCustomers((prev) =>
      prev.map((c) => (c.id === activeCustomer.id ? { ...c, status: newStatus } : c)),
    )

    // Se a conversa já tem customerId cadastrado em customers, salva direto na base
    let custId = activeCustomer.customerId
    try {
      if (!custId) {
        // Auto-cria cliente se ainda não tiver cadastro para persistir o whatsapp_status
        const targetPhone = activeCustomer.rawPhone || activeCustomer.phone
        const created = await createCustomer({
          name: activeCustomer.name,
          phone: targetPhone,
          type: activeCustomer.type,
          company: activeCustomer.company,
          whatsapp_status: newStatus,
        })
        custId = created.id
        activeCustomer.customerId = created.id
        setCustomers((prev) =>
          prev.map((c) => (c.id === activeCustomer.id ? { ...c, customerId: created.id } : c)),
        )
      } else {
        await updateCustomer(custId, {
          whatsapp_status: newStatus,
        })
      }

      // Se o status for alterado para 'resolvido' (encerramento manual pelo atendente):
      // A IA volta a controlar automaticamente (human_mode = false) e enviamos aviso ao cliente
      if (newStatus === 'resolvido') {
        const targetPhone = cleanPhoneNumber(activeCustomer.rawPhone || activeCustomer.phone)
        try {
          // 1. Atualiza chat_control para human_mode = false e limpa paused_by
          const controls = await pb.collection('chat_control').getList(1, 1, {
            filter: `phone = "${targetPhone}"`,
          })
          if (controls.items.length > 0) {
            await pb.collection('chat_control').update(controls.items[0].id, {
              human_mode: false,
              paused_by: '',
            })
          }

          // 2. Enviar aviso de encerramento amigável para o WhatsApp do cliente
          const settingsList = await pb.collection('settings').getList(1, 1)
          const closeMsg =
            settingsList.items[0]?.ai_auto_close_message ||
            'Atendimento encerrado por inatividade. Se precisar de algo, me chame aqui que continuo te ajudando! 🙂'

          // Enviar via backend send-message para registro e disparo real
          await pb.send('/backend/v1/whatsapp/send-message', {
            method: 'POST',
            body: {
              phone: targetPhone,
              message: closeMsg,
            },
          })
        } catch (closeErr) {
          console.warn('Aviso de retorno para IA ao resolver conversa:', closeErr)
        }
      }

      toast({
        title: 'Status atualizado',
        description: `Conversa marcada como ${newStatus === 'resolvido' ? 'Resolvido (controle devolvido para IA)' : newStatus === 'em_atendimento' ? 'Em atendimento' : 'Novo'}.`,
      })
    } catch (err: any) {
      console.error('Erro ao salvar whatsapp_status no customer:', err)
      toast({
        title: 'Aviso ao persistir status',
        description: err?.message || 'Não foi possível gravar o status da conversa no banco.',
        variant: 'destructive',
      })
    }
  }

  const getStatusBadge = (status: WhatsAppStatus) => {
    switch (status) {
      case 'novo':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">
            <Clock className="w-3 h-3" /> Novo
          </span>
        )
      case 'em_atendimento':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800">
            <MessageCircle className="w-3 h-3" /> Em atendimento
          </span>
        )
      case 'resolvido':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700">
            <CheckCircle2 className="w-3 h-3" /> Resolvido
          </span>
        )
    }
  }

  return (
    <div className="space-y-4">
      {/* Cabeçalho da página */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <MessageCircle className="h-6 w-6 text-emerald-600" />
            Atendimento WhatsApp
          </h1>
          <p className="text-sm text-slate-500">
            Central unificada de conversas com clientes (PF/PJ), integração com IA e resposta manual
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchData(false)}
            disabled={isRefreshing}
            className="text-slate-700"
            title="Atualizar mensagens agora"
          >
            <RefreshCw
              className={`h-4 w-4 mr-1.5 text-emerald-600 ${isRefreshing ? 'animate-spin' : ''}`}
            />
            Atualizar
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={handleOpenNewQuote}
            className="text-slate-700"
          >
            <FileText className="h-4 w-4 mr-1.5 text-emerald-600" />
            Criar Orçamento
          </Button>
        </div>
      </div>

      {/* Container principal no estilo WhatsApp Web */}
      <div
        ref={containerRef}
        className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col md:flex-row h-[calc(100vh-210px)] min-h-[580px]"
      >
        {/* LADO ESQUERDO: Lista de conversas */}
        <div
          style={
            {
              '--sidebar-width': `${sidebarWidth}px`,
            } as React.CSSProperties
          }
          className="w-full md:w-[var(--sidebar-width)] border-r border-slate-200 flex flex-col bg-slate-50/50 shrink-0 md:border-r-0"
        >
          {/* Barra de busca e filtros */}
          <div className="p-3 bg-white border-b border-slate-200 space-y-2.5">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Buscar cliente, telefone, mensagem..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 pr-8 h-9 text-xs bg-slate-50 border-slate-200"
              />
              {isSearchingHistory ? (
                <RefreshCw className="absolute right-2.5 top-2.5 h-4 w-4 text-emerald-600 animate-spin" />
              ) : search ? (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 text-xs font-bold"
                  title="Limpar busca"
                >
                  ×
                </button>
              ) : null}
            </div>
            {isSearchingHistory && (
              <div className="flex items-center gap-1.5 px-1 text-[11px] text-emerald-700">
                <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
                <span>Buscando no histórico completo (&gt;60 dias)...</span>
              </div>
            )}

            {/* Filtros de Tipo e Status */}
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md text-[11px]">
                <button
                  type="button"
                  onClick={() => setTypeFilter('ALL')}
                  className={`px-2 py-1 rounded font-medium transition-colors ${
                    typeFilter === 'ALL'
                      ? 'bg-white text-emerald-700 shadow-sm font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Todos
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('PF')}
                  className={`px-2 py-1 rounded font-medium transition-colors ${
                    typeFilter === 'PF'
                      ? 'bg-white text-emerald-700 shadow-sm font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  PF
                </button>
                <button
                  type="button"
                  onClick={() => setTypeFilter('PJ')}
                  className={`px-2 py-1 rounded font-medium transition-colors ${
                    typeFilter === 'PJ'
                      ? 'bg-white text-emerald-700 shadow-sm font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  PJ
                </button>
              </div>

              <div className="flex items-center gap-1 text-[11px] overflow-x-auto no-scrollbar py-0.5">
                <button
                  type="button"
                  onClick={() => setStatusFilter('todos')}
                  className={`px-2 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    statusFilter === 'todos'
                      ? 'bg-emerald-50 text-emerald-700 font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Todos
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('novo')}
                  className={`px-2 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    statusFilter === 'novo'
                      ? 'bg-amber-100 text-amber-800 font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Novos
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('nao_lidos')}
                  className={`px-2 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    statusFilter === 'nao_lidos'
                      ? 'bg-emerald-500 text-white font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Não lidos
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('em_atendimento')}
                  className={`px-2 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    statusFilter === 'em_atendimento'
                      ? 'bg-emerald-100 text-emerald-800 font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Ativos
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('antigos')}
                  className={`px-2 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    statusFilter === 'antigos'
                      ? 'bg-slate-200 text-slate-800 font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Antigos
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('inativos')}
                  className={`px-2 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                    statusFilter === 'inativos'
                      ? 'bg-slate-100 text-slate-700 font-semibold'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  Inativos
                </button>
              </div>
            </div>
          </div>

          {/* Lista de Clientes com scroll */}
          <div
            onScroll={handleConversationListScroll}
            className="flex-1 overflow-y-auto divide-y divide-slate-100 bg-white"
          >
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500 flex flex-col items-center justify-center gap-2">
                <RefreshCw className="h-5 w-5 animate-spin text-emerald-600" />
                <span>Carregando conversas do WhatsApp...</span>
              </div>
            ) : filteredCustomers.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 space-y-4">
                <p>Nenhuma conversa encontrada.</p>
                {(() => {
                  const cleaned = cleanPhoneNumber(search)
                  if (cleaned.length >= 8) {
                    const formatted = formatPhoneDisplay(cleaned)
                    return (
                      <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-left space-y-2.5">
                        <div className="text-xs text-slate-700 font-medium flex items-center gap-1.5">
                          <UserPlus className="w-4 h-4 text-emerald-600" />
                          <span>Número não cadastrado</span>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          Deseja abrir um novo atendimento para <strong>{formatted}</strong>?
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isStartingConversation}
                          onClick={() => handleStartConversationWithPhone(search)}
                          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs h-8 font-medium shadow-xs"
                        >
                          {isStartingConversation ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                              Iniciando conversa...
                            </>
                          ) : (
                            <>
                              <MessageCircle className="w-3.5 h-3.5 mr-1.5" />
                              Iniciar conversa com {formatted}
                            </>
                          )}
                        </Button>
                      </div>
                    )
                  }
                  return null
                })()}
              </div>
            ) : (
              filteredCustomers.map((customer) => {
                const isSelected = customer.id === activeCustomer?.id
                const custMsgs = customer.messages || []
                const lastMsg = custMsgs.length > 0 ? custMsgs[custMsgs.length - 1] : undefined

                return (
                  <div
                    key={customer.id}
                    onClick={() => {
                      setSelectedCustomerId(customer.id)
                      const targetPhone = customer.rawPhone || customer.phone
                      if (targetPhone) {
                        setSelectedPhone(targetPhone)
                        try {
                          localStorage.setItem('rpa_whatsapp_last_phone', targetPhone)
                        } catch {
                          /* ignore */
                        }
                      }
                      const cMsgs = customer.messages || []
                      const clickedLastMsg = cMsgs.length > 0 ? cMsgs[cMsgs.length - 1] : undefined
                      if (clickedLastMsg) {
                        setCustomers((prev) =>
                          prev.map((c) =>
                            c.id === customer.id
                              ? {
                                  ...c,
                                  unreadCount: 0,
                                  lastReadAt: clickedLastMsg.timestamp,
                                  status: 'em_atendimento',
                                }
                              : c,
                          ),
                        )
                        markWhatsAppAsRead(
                          targetPhone,
                          clickedLastMsg.timestamp,
                          customer.summaryId,
                        )
                      } else {
                        // Se abriu a conversa sem mensagens prévias carregadas, zera no backend também (Guarda 3a)
                        markWhatsAppAsRead(targetPhone, Date.now(), customer.summaryId)
                      }
                    }}
                    className={`p-3.5 flex items-start gap-3 cursor-pointer transition-colors border-l-4 ${
                      isSelected
                        ? 'bg-emerald-50/70 border-emerald-500'
                        : 'border-transparent hover:bg-slate-50'
                    }`}
                  >
                    {/* Avatar do cliente */}
                    <CustomerAvatar
                      phone={customer.rawPhone || customer.phone}
                      name={customer.name}
                      type={customer.type}
                    />

                    {/* Dados do cliente e última mensagem */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1 mb-0.5">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="font-bold text-slate-800 text-sm truncate">
                            {customer.name}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.2 rounded shrink-0 ${
                              customer.type === 'PJ'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {customer.type}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {customer.lastActivity}
                        </span>
                      </div>

                      {(() => {
                        // Snippet opcional quando o filtro casou por mensagem (e não por nome/telefone/empresa)
                        const term = search.trim().toLowerCase()
                        const matchedBasic =
                          !term ||
                          (customer.name || '').toLowerCase().includes(term) ||
                          (customer.phone || '').includes(search.trim()) ||
                          (customer.company || '').toLowerCase().includes(term)

                        let matchedMsgSnippet: {
                          before: string
                          match: string
                          after: string
                        } | null = null

                        if (!matchedBasic && term.length >= 3) {
                          const msgs = customer.messages || []
                          // Pega a mensagem mais recente que contém o termo
                          for (let i = msgs.length - 1; i >= 0; i--) {
                            const txt = msgs[i]?.text || ''
                            const idx = txt.toLowerCase().indexOf(term)
                            if (idx !== -1) {
                              const start = Math.max(0, idx - 20)
                              const end = Math.min(txt.length, idx + term.length + 30)
                              const prefix = start > 0 ? '…' : ''
                              const suffix = end < txt.length ? '…' : ''
                              matchedMsgSnippet = {
                                before: prefix + txt.slice(start, idx),
                                match: txt.slice(idx, idx + term.length),
                                after: txt.slice(idx + term.length, end) + suffix,
                              }
                              break
                            }
                          }
                        }

                        return (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs text-slate-500 truncate flex-1">
                                {customer.lastMessagePreview ? (
                                  <>
                                    {customer.lastMessageDirection === 'outbound' && (
                                      <span className="font-medium text-slate-700">Você: </span>
                                    )}
                                    {customer.lastMessagePreview}
                                  </>
                                ) : lastMsg ? (
                                  <>
                                    {lastMsg.sender === 'agent' && (
                                      <span className="font-medium text-slate-700">Você: </span>
                                    )}
                                    {lastMsg.sender === 'ai' && (
                                      <span className="font-medium text-emerald-700">IA: </span>
                                    )}
                                    {lastMsg.text}
                                  </>
                                ) : (
                                  'Sem mensagens'
                                )}
                              </p>
                              {customer.unreadCount ? (
                                <span className="bg-emerald-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full shrink-0">
                                  {customer.unreadCount}
                                </span>
                              ) : null}
                            </div>

                            {matchedMsgSnippet && (
                              <div className="mt-1 text-[11px] text-slate-600 bg-amber-50/80 border border-amber-200/70 rounded px-1.5 py-0.5 truncate flex items-center gap-1">
                                <Search className="w-2.5 h-2.5 text-amber-600 shrink-0" />
                                <span className="truncate">
                                  {matchedMsgSnippet.before}
                                  <mark className="bg-yellow-200 text-slate-900 font-semibold px-0.5 rounded-xs">
                                    {matchedMsgSnippet.match}
                                  </mark>
                                  {matchedMsgSnippet.after}
                                </span>
                              </div>
                            )}
                          </>
                        )
                      })()}

                      <div className="mt-1 flex items-center gap-2">
                        {getStatusBadge(customer.status)}
                        {customer.company && (
                          <span className="text-[11px] text-slate-400 truncate">
                            • {customer.company}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })
            )}

            {/* Indicador de carregamento sob demanda ao rolar até o fim */}
            {isLoadingOlderConversations && (
              <div className="p-3 text-center text-xs text-emerald-700 bg-emerald-50/50 flex items-center justify-center gap-2 border-t border-emerald-100">
                <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Carregando conversas anteriores (&gt;60 dias)...</span>
              </div>
            )}
          </div>
        </div>

        {/* Divisor arrastável (apenas md+) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Redimensionar lista de conversas"
          tabIndex={0}
          onMouseDown={(e) => {
            e.preventDefault()
            setIsResizing(true)
          }}
          className={`hidden md:flex w-2 shrink-0 relative cursor-col-resize select-none items-center justify-center transition-colors border-l border-r border-slate-200 hover:border-emerald-400 group z-20 ${
            isResizing
              ? 'bg-emerald-500/15 border-emerald-500 shadow-inner'
              : 'bg-slate-50 hover:bg-emerald-50/60'
          }`}
          title="Clique e arraste para ajustar a largura da lista de conversas"
        >
          {/* Linha vertical central e pequenas ranhuras de pegada/grip */}
          <div
            className={`w-[2px] h-8 rounded-full transition-colors ${
              isResizing ? 'bg-emerald-600' : 'bg-slate-300 group-hover:bg-emerald-500'
            }`}
          />
        </div>

        {/* LADO DIREITO: Área do Chat WhatsApp */}
        {activeCustomer ? (
          <div
            onPaste={handleChatPaste}
            className="flex-1 flex flex-col bg-[#efeae2]/40 relative min-w-0"
          >
            {/* Header do Chat */}
            <div className="p-3.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 shadow-xs z-10">
              <div className="flex items-center gap-3 min-w-0">
                <CustomerAvatar
                  phone={activeCustomer.rawPhone || activeCustomer.phone}
                  name={activeCustomer.name}
                  type={activeCustomer.type}
                  className="w-10 h-10"
                />
                <div className="truncate">
                  <div className="flex items-center gap-2">
                    <h2 className="font-bold text-slate-900 text-sm truncate">
                      {activeCustomer.name}
                    </h2>
                    <Badge
                      variant="outline"
                      className={`text-[10px] px-1.5 py-0 font-semibold border-none ${
                        activeCustomer.type === 'PJ'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {activeCustomer.type}
                    </Badge>
                  </div>
                  <p className="text-xs text-slate-500 flex items-center gap-2">
                    <span>{activeCustomer.phone}</span>
                    {activeCustomer.company && <span>• {activeCustomer.company}</span>}
                  </p>
                </div>
              </div>

              {/* Ações do Chat */}
              <div className="flex items-center gap-2 shrink-0">
                {/* Alternar painel de histórico de orçamentos */}
                <Button
                  size="sm"
                  variant={showHistoryPanel ? 'secondary' : 'outline'}
                  onClick={() => setShowHistoryPanel((prev) => !prev)}
                  className={`text-xs h-8 ${
                    showHistoryPanel
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                      : 'text-slate-700'
                  }`}
                >
                  <History className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                  Histórico
                </Button>

                {/* Alterar status */}
                <select
                  aria-label="Status do atendimento"
                  value={activeCustomer.status}
                  onChange={(e) => handleUpdateStatus(e.target.value as WhatsAppStatus)}
                  className={`text-xs border border-slate-200 rounded-md px-2 py-1.5 bg-white font-medium text-slate-700 focus:outline-none focus:ring-1 focus:ring-emerald-500 ${
                    showHistoryPanel ? 'hidden xl:block' : 'hidden sm:block'
                  }`}
                >
                  <option value="novo">Status: Novo</option>
                  <option value="em_atendimento">Status: Em atendimento</option>
                  <option value="resolvido">Status: Resolvido</option>
                </select>

                {/* Botão WhatsApp externo: oculto quando o painel de histórico estiver aberto para evitar aperto e sobreposição */}
                {!showHistoryPanel && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openWhatsApp(activeCustomer.phone, 'Olá!')}
                    className="hidden md:flex text-emerald-700 border-emerald-200 hover:bg-emerald-50"
                  >
                    <Phone className="w-3.5 h-3.5 mr-1" />
                    WhatsApp
                  </Button>
                )}
              </div>
            </div>

            {/* Histórico de Mensagens no estilo WhatsApp */}
            {/*
              Conforme pedido:
              - Mensagens do cliente à direita (verde)
              - Respostas da IA ou do atendente à esquerda (branco/cinza)
            */}
            <div
              ref={chatContainerRef}
              onScroll={handleChatScroll}
              className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-3.5 relative"
            >
              {/* Guarda 3c: Spinner/indicador ao carregar histórico anterior da mesma conversa */}
              {isLoadingMoreActiveMessages && (
                <div className="flex justify-center my-2">
                  <div className="text-xs text-emerald-800 bg-white/90 border border-emerald-200 px-3 py-1 rounded-full shadow-xs flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-600" />
                    <span>Carregando mensagens anteriores...</span>
                  </div>
                </div>
              )}

              {/* Guarda 3c: Skeleton/Spinner na carga inicial sob demanda */}
              {loadingActiveMessages ? (
                <div className="flex flex-col items-center justify-center py-16 space-y-4">
                  <RefreshCw className="w-8 h-8 animate-spin text-emerald-600" />
                  <p className="text-sm font-medium text-slate-600">
                    Carregando mensagens da conversa...
                  </p>
                  <div className="w-full max-w-sm space-y-3 px-4">
                    <div className="h-10 bg-slate-200/70 rounded-xl animate-pulse" />
                    <div className="h-14 bg-emerald-100/70 rounded-xl animate-pulse ml-auto w-3/4" />
                    <div className="h-10 bg-slate-200/70 rounded-xl animate-pulse w-2/3" />
                  </div>
                </div>
              ) : loadingActiveMessagesError ? (
                /* Guarda 3c: Botão "Tentar novamente" em caso de falha (nunca thread vazio silencioso) */
                <div className="flex flex-col items-center justify-center py-16 space-y-3 bg-rose-50/50 border border-rose-200 rounded-xl mx-4 my-8 p-6 text-center">
                  <AlertCircle className="w-8 h-8 text-rose-500" />
                  <p className="text-sm font-semibold text-rose-900">
                    Não foi possível carregar as mensagens
                  </p>
                  <p className="text-xs text-rose-600 max-w-sm">{loadingActiveMessagesError}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (activePhoneTarget) {
                        loadActiveCustomerMessagesOnDemand(activePhoneTarget, 1, false)
                      }
                    }}
                    className="mt-2 text-xs border-rose-300 text-rose-800 hover:bg-rose-100"
                  >
                    <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                    Tentar novamente
                  </Button>
                </div>
              ) : (
                <>
                  <div className="flex justify-center my-2">
                    <span className="text-[11px] bg-white/80 border border-slate-200 text-slate-500 px-3 py-1 rounded-full shadow-xs">
                      Criptografia de ponta a ponta simulada • Atendimento RPA Auto Parts
                    </span>
                  </div>

                  {timelineItems.map((item) => {
                    if (item.kind === 'quote') {
                      const q = item.data
                      // Calcular status derivado para o badge do cartão
                      const createdDate = new Date(q.created)
                      const now = new Date()
                      const diffDays = (now.getTime() - createdDate.getTime()) / (1000 * 3600 * 24)
                      let displayStatus = q.status
                      if (diffDays > 7 && (q.status === 'enviado' || q.status === 'rascunho')) {
                        displayStatus = 'vencido' as any
                      }

                      const formattedDate = createdDate.toLocaleDateString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                      })
                      const timeFormatted = `${String(createdDate.getHours()).padStart(2, '0')}:${String(
                        createdDate.getMinutes(),
                      ).padStart(2, '0')}`

                      const statusConfig = {
                        pago: {
                          badge: 'bg-emerald-100 text-emerald-800 border-emerald-200',
                          label: 'Pago',
                          icon: CheckCircle,
                        },
                        aprovado: {
                          badge: 'bg-green-100 text-green-800 border-green-200',
                          label: 'Aprovado',
                          icon: CheckCircle,
                        },
                        enviado: {
                          badge: 'bg-blue-100 text-blue-800 border-blue-200',
                          label: 'Enviado',
                          icon: Clock,
                        },
                        vencido: {
                          badge: 'bg-amber-100 text-amber-800 border-amber-200',
                          label: 'Vencido',
                          icon: AlertCircle,
                        },
                        rejeitado: {
                          badge: 'bg-rose-100 text-rose-800 border-rose-200',
                          label: 'Rejeitado',
                          icon: AlertCircle,
                        },
                        rascunho: {
                          badge: 'bg-slate-100 text-slate-700 border-slate-200',
                          label: 'Rascunho',
                          icon: Clock,
                        },
                      }[displayStatus as string] || {
                        badge: 'bg-blue-100 text-blue-800 border-blue-200',
                        label: displayStatus,
                        icon: Clock,
                      }

                      const StatusIcon = statusConfig.icon

                      return (
                        <div key={`timeline-quote-${q.id}`} className="flex justify-center my-3">
                          <div className="w-full max-w-md bg-white border border-indigo-200 rounded-xl p-3.5 shadow-sm hover:border-indigo-400 transition-all bg-gradient-to-r from-indigo-50/40 via-white to-indigo-50/20">
                            <div className="flex items-center justify-between gap-2 border-b border-indigo-100 pb-2 mb-2">
                              <div className="flex items-center gap-2">
                                <div className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                                  <FileText className="w-4 h-4" />
                                </div>
                                <div>
                                  <span className="font-bold text-slate-900 text-xs font-mono">
                                    Orçamento Nº {q.number}
                                  </span>
                                  <span className="text-[10px] text-slate-400 block">
                                    {formattedDate} às {timeFormatted}
                                  </span>
                                </div>
                              </div>
                              <Badge className={`${statusConfig.badge} text-[10px] font-bold`}>
                                <StatusIcon className="w-3 h-3 mr-1 inline" />
                                {statusConfig.label}
                              </Badge>
                            </div>

                            <div className="flex items-center justify-between py-1">
                              <span className="text-xs text-slate-600 font-medium">
                                Valor Total:
                              </span>
                              <span className="text-base font-extrabold text-emerald-700">
                                {formatCurrency(q.total)}
                              </span>
                            </div>

                            {q.notes && (
                              <p className="text-[11px] text-slate-500 italic bg-slate-50 p-1.5 rounded mt-1 border border-slate-100 line-clamp-2">
                                "{q.notes}"
                              </p>
                            )}

                            <div className="flex items-center justify-end gap-2 pt-2 mt-2 border-t border-indigo-100/60">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => navigate(`/orcamentos/${q.id}`)}
                                className="h-7 text-xs text-indigo-700 hover:text-indigo-800 hover:bg-indigo-50 px-2 font-medium"
                              >
                                <Eye className="w-3.5 h-3.5 mr-1" />
                                Ver Orçamento
                              </Button>
                            </div>
                          </div>
                        </div>
                      )
                    }

                    const msg = item.data
                    const isClient = msg.sender === 'client'
                    const isAi = msg.sender === 'ai'

                    return (
                      <div
                        key={msg.id}
                        className={`flex ${isClient ? 'justify-end' : 'justify-start'}`}
                      >
                        <div
                          className={`relative max-w-[82%] sm:max-w-[70%] rounded-2xl px-3.5 py-2.5 shadow-sm text-sm ${
                            isClient
                              ? 'bg-[#d9fdd3] text-slate-900 rounded-tr-xs border border-[#c1e8ba]'
                              : 'bg-white text-slate-900 rounded-tl-xs border border-slate-200'
                          }`}
                        >
                          {/* Indicador de remetente caso seja IA ou Atendente */}
                          {!isClient && (
                            <div className="flex items-center gap-1 mb-1">
                              {isAi ? (
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                                  <Sparkles className="w-3 h-3 text-emerald-600" /> Assistente IA
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200">
                                  <User className="w-3 h-3 text-blue-600" /> Atendente RPA
                                </span>
                              )}
                            </div>
                          )}

                          {/* Badge discreto quando a mensagem do cliente veio de áudio transcrito */}
                          {isClient && msg.isAudio && (
                            <div className="flex items-center gap-1 mb-1">
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-600/10 text-emerald-800 border border-emerald-600/20">
                                <Mic className="w-2.5 h-2.5 text-emerald-700" /> Áudio transcrito
                              </span>
                            </div>
                          )}

                          {/* Bloco de Anexo (Áudio, Imagem, Vídeo ou Documento) se houver */}
                          {(msg.attachmentUrl || (msg.isAudio && msg.audioUrl)) && (
                            <div className="mb-2">
                              {msg.attachmentType === 'audio' ||
                              msg.isAudio ||
                              (msg.attachmentUrl &&
                                (msg.attachmentUrl.startsWith('data:audio/') ||
                                  /\.(ogg|mp3|wav|m4a|aac|opus|weba)$/i.test(
                                    msg.attachmentName || '',
                                  ) ||
                                  /\.(ogg|mp3|wav|m4a|aac|opus|weba)(\?.*)?$/i.test(
                                    msg.attachmentUrl,
                                  ))) ? (
                                <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/90 flex flex-col gap-1.5 min-w-[260px] max-w-sm">
                                  <div className="flex items-center justify-between text-[11px] text-slate-600 font-medium">
                                    <span className="inline-flex items-center gap-1.5">
                                      <Mic className="w-3.5 h-3.5 text-emerald-600" />
                                      {msg.attachmentName || 'Mensagem de voz'}
                                    </span>
                                    {(msg.attachmentUrl || msg.audioUrl) && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleDownloadAttachment(
                                            (msg.attachmentUrl || msg.audioUrl)!,
                                            msg.attachmentName || 'audio.mp3',
                                          )
                                        }
                                        className="text-slate-500 hover:text-emerald-700 p-0.5"
                                        title="Baixar áudio"
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                  <audio
                                    controls
                                    preload="metadata"
                                    src={msg.attachmentUrl || msg.audioUrl}
                                    className="w-full h-8"
                                  >
                                    Seu navegador não suporta a reprodução de áudio.
                                  </audio>
                                </div>
                              ) : msg.attachmentType === 'image' ||
                                (msg.attachmentUrl &&
                                  msg.attachmentUrl.startsWith('data:image/')) ||
                                /\.(jpg|jpeg|png|webp|gif)$/i.test(msg.attachmentName || '') ? (
                                <div className="rounded-lg overflow-hidden border border-slate-200 bg-slate-50 relative group">
                                  <img
                                    src={msg.attachmentUrl}
                                    alt={msg.attachmentName || 'Imagem anexada'}
                                    className="max-h-64 w-auto object-cover rounded-lg cursor-pointer hover:opacity-95 transition-opacity"
                                    onClick={() => {
                                      setPreviewMediaUrl(msg.attachmentUrl!)
                                      setPreviewMediaTitle(
                                        msg.attachmentName || 'Visualizar Imagem',
                                      )
                                      setPreviewMediaType('image')
                                    }}
                                  />
                                  <div className="absolute top-2 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity bg-black/60 rounded-md p-1">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPreviewMediaUrl(msg.attachmentUrl!)
                                        setPreviewMediaTitle(
                                          msg.attachmentName || 'Visualizar Imagem',
                                        )
                                        setPreviewMediaType('image')
                                      }}
                                      className="text-white hover:text-emerald-300 p-1"
                                      title="Expandir"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleDownloadAttachment(
                                          msg.attachmentUrl!,
                                          msg.attachmentName || 'imagem.png',
                                        )
                                      }
                                      className="text-white hover:text-emerald-300 p-1"
                                      title="Baixar imagem"
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              ) : msg.attachmentType === 'video' ||
                                (msg.attachmentUrl &&
                                  msg.attachmentUrl.startsWith('data:video/')) ||
                                /\.(mp4|webm|mov|m4v|3gp)$/i.test(msg.attachmentName || '') ? (
                                <div className="rounded-lg overflow-hidden border border-slate-200 bg-slate-900 relative group max-w-sm">
                                  <video
                                    controls
                                    preload="metadata"
                                    src={msg.attachmentUrl}
                                    className="max-h-64 w-full object-cover rounded-lg bg-black"
                                  >
                                    Seu navegador não suporta a reprodução de vídeo.
                                  </video>
                                  <div className="flex items-center justify-between px-2.5 py-1.5 bg-slate-900/90 text-white text-[11px]">
                                    <span className="truncate font-medium text-slate-300 max-w-[200px]">
                                      {msg.attachmentName || 'Vídeo'}
                                    </span>
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setPreviewMediaUrl(msg.attachmentUrl!)
                                          setPreviewMediaTitle(
                                            msg.attachmentName || 'Visualizar Vídeo',
                                          )
                                          setPreviewMediaType('video')
                                        }}
                                        className="p-1 text-slate-300 hover:text-white"
                                        title="Ampliar vídeo"
                                      >
                                        <Eye className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleDownloadAttachment(
                                            msg.attachmentUrl!,
                                            msg.attachmentName || 'video.mp4',
                                          )
                                        }
                                        className="p-1 text-slate-300 hover:text-white"
                                        title="Baixar vídeo"
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between gap-3 p-2.5 rounded-lg border border-slate-200 bg-slate-50/80 hover:bg-slate-100/90 transition-colors">
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <div className="w-9 h-9 rounded-lg bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0">
                                      <File className="w-5 h-5" />
                                    </div>
                                    <div className="truncate">
                                      <p className="text-xs font-semibold text-slate-800 truncate">
                                        {msg.attachmentName || 'Documento Anexo'}
                                      </p>
                                      <span className="text-[10px] text-slate-500 font-medium">
                                        Documento WhatsApp
                                      </span>
                                    </div>
                                  </div>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                      handleDownloadAttachment(
                                        msg.attachmentUrl!,
                                        msg.attachmentName || 'documento.pdf',
                                      )
                                    }
                                    className="h-8 px-2 text-xs text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 shrink-0 font-medium"
                                    title="Baixar documento"
                                  >
                                    <Download className="w-3.5 h-3.5 mr-1" />
                                    Baixar
                                  </Button>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Texto da mensagem / Legenda */}
                          {msg.text ? (
                            <p className="whitespace-pre-wrap leading-relaxed text-sm break-words">
                              {msg.text}
                            </p>
                          ) : null}

                          {/* Horário e confirmação de leitura */}
                          <div className="flex items-center justify-end gap-1 mt-1 text-[10px] text-slate-500">
                            <span>{msg.time}</span>
                            {isClient && (
                              <CheckCheck className="w-3.5 h-3.5 text-emerald-600 ml-0.5 inline" />
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                  <div ref={messagesEndRef} />
                </>
              )}
            </div>

            {/* Indicador discreto "Novas mensagens ↓" se o usuário estiver navegando o histórico */}
            {hasUnreadBelow && (
              <div className="absolute bottom-16 right-6 z-20">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => scrollToBottom('smooth')}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs shadow-md rounded-full px-3 py-1.5 flex items-center gap-1.5 border border-emerald-500 animate-in fade-in slide-in-from-bottom-2 duration-200"
                >
                  <span>Novas mensagens</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </Button>
              </div>
            )}

            {/* Input oculto de arquivo com limites de 15MB e tipos de arquivo permitidos */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.txt"
              className="hidden"
              onChange={handleFileChange}
            />

            {/* Aviso fixo caso o WhatsApp não esteja conectado */}
            {isWhatsAppConnected === false && (
              <div className="bg-amber-50 border-t border-amber-200 px-3 py-1.5 flex items-center justify-between text-xs text-amber-900">
                <div className="flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span>
                    WhatsApp não conectado (modo wa.me ativo). Envio de anexos desabilitado neste
                    modo.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => checkConnectionStatus()}
                  disabled={checkingConnection}
                  className="text-[11px] underline font-medium text-amber-800 hover:text-amber-950"
                >
                  {checkingConnection ? 'Verificando...' : 'Reverificar'}
                </button>
              </div>
            )}

            {/* Barra inferior: Modo de Gravação de Áudio OU Formulário de Envio (Anexo, Produtos, Input, Mic, Enviar) */}
            {isRecordingAudio ? (
              <div className="p-3 bg-rose-50/70 border-t border-rose-200 flex items-center justify-between gap-3 animate-in fade-in duration-150">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="relative flex h-3 w-3 shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-3 w-3 bg-rose-600" />
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-rose-900">Gravando áudio...</span>
                    <span className="font-mono text-xs font-bold text-rose-700 bg-white/80 px-2 py-0.5 rounded border border-rose-200">
                      {formatAudioTimer(recordingSeconds)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={cancelAudioRecording}
                    disabled={isSendingAudio}
                    className="h-8 px-3 text-xs border-rose-300 text-rose-700 hover:bg-rose-100 hover:text-rose-800 font-medium"
                    title="Descartar gravação"
                  >
                    <Trash2 className="w-3.5 h-3.5 mr-1" />
                    Cancelar
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={stopAndSendAudioRecording}
                    disabled={isSendingAudio}
                    className="h-8 px-3.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-xs"
                    title="Concluir gravação e enviar mensagem de voz"
                  >
                    <Send className="w-3.5 h-3.5 mr-1" />
                    {isSendingAudio ? 'Enviando...' : 'Enviar'}
                  </Button>
                </div>
              </div>
            ) : (
              <form
                onSubmit={handleSendMessage}
                className="p-3 bg-white border-t border-slate-200 flex items-center gap-2"
              >
                {/* Botão de Anexo (ícone de clipe) */}
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleClipClick}
                  disabled={checkingConnection}
                  className="h-9 w-9 p-0 text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 border-slate-200 shrink-0"
                  title={
                    isWhatsAppConnected === false
                      ? 'Anexo indisponível: WhatsApp desconectado'
                      : 'Anexar arquivo (PDF, imagens, documentos até 15MB)'
                  }
                >
                  <Paperclip className="w-4 h-4" />
                </Button>

                {/* Botão Buscar Produtos ao lado do campo de mensagem */}
                <Button
                  type="button"
                  onClick={handleOpenProductQuote}
                  className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-semibold px-2 text-xs shrink-0 transition-colors shadow-2xs h-9"
                  title="Buscar produtos no estoque e montar orçamento"
                >
                  <PackageSearch className="w-3.5 h-3.5 mr-1 text-emerald-600" />
                  <span>Produtos</span>
                </Button>

                <Input
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                  onPaste={handleChatPaste}
                  placeholder={`Responder a ${activeCustomer.name}...`}
                  className="flex-1 bg-slate-50 border-slate-200 focus:bg-white text-sm h-9"
                />

                {/* Botão de Microfone para gravar áudio */}
                <Button
                  type="button"
                  variant="outline"
                  onClick={startAudioRecording}
                  disabled={isSendingAudio || checkingConnection}
                  className="h-9 w-9 p-0 text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 border-slate-200 shrink-0"
                  title="Gravar mensagem de voz"
                >
                  <Mic className="w-4 h-4" />
                </Button>

                <Button
                  type="submit"
                  disabled={!inputText.trim()}
                  className="bg-emerald-500 hover:bg-emerald-600 text-white font-semibold px-4 shrink-0 transition-colors shadow-sm h-9"
                >
                  <Send className="w-4 h-4 mr-1.5" />
                  Enviar
                </Button>
              </form>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center p-8 text-center text-slate-400">
            <div className="max-w-xs space-y-2">
              <MessageCircle className="w-12 h-12 mx-auto text-slate-300" />
              <p className="font-semibold text-slate-600">Selecione uma conversa</p>
              <p className="text-xs text-slate-400">
                Selecione um cliente na barra lateral para visualizar as mensagens e responder.
              </p>
            </div>
          </div>
        )}

        {/* LADO DIREITO EXTREMO: Histórico de Orçamentos do Cliente Vinculado */}
        {activeCustomer && showHistoryPanel && (
          <CustomerQuoteHistory
            customerId={activeCustomer.customerId}
            customerPhone={activeCustomer.rawPhone}
            customerName={activeCustomer.name}
            onOpenCreateQuote={handleOpenProductQuote}
            refreshTrigger={historyRefreshKey}
          />
        )}
      </div>

      {/* Modal de Busca de Produtos no Estoque e Montagem de Orçamento */}
      {activeCustomer && (
        <ProductQuoteModal
          isOpen={isProductModalOpen}
          onClose={() => setIsProductModalOpen(false)}
          customer={{
            id: activeCustomer.customerId,
            name: activeCustomer.name,
            phone: activeCustomer.rawPhone || activeCustomer.phone,
            company: activeCustomer.company,
          }}
          onQuoteSent={(quoteNumber) => {
            setHistoryRefreshKey((k) => k + 1)
            fetchData(true)
          }}
        />
      )}

      {/* Modal de Envio de Arquivo com Legenda Opcional */}
      <Dialog
        open={isAttachmentModalOpen}
        onOpenChange={(open) => {
          if (!open && !isSendingAttachment) {
            setIsAttachmentModalOpen(false)
            setSelectedFile(null)
            setFileBase64('')
            setFileCaption('')
          }
        }}
      >
        <DialogContent className="max-w-md p-0 overflow-hidden bg-white">
          <DialogHeader className="p-4 border-b border-slate-200 bg-slate-50/70">
            <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Paperclip className="h-4 w-4 text-emerald-600" />
              Enviar Anexo via WhatsApp
            </DialogTitle>
          </DialogHeader>

          <div className="p-5 space-y-4 text-xs">
            {selectedFile && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-800 flex items-center justify-center shrink-0">
                  {selectedFile.type.startsWith('image/') ? (
                    <Eye className="w-5 h-5" />
                  ) : (
                    <File className="w-5 h-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-900 truncate">{selectedFile.name}</p>
                  <p className="text-[11px] text-slate-500">
                    {(selectedFile.size / 1024 / 1024).toFixed(2)} MB •{' '}
                    {selectedFile.type.startsWith('image/') ? 'Imagem' : 'Documento'}
                  </p>
                </div>
              </div>
            )}

            {/* Prévia da imagem se for imagem */}
            {selectedFile && selectedFile.type.startsWith('image/') && fileBase64 && (
              <div className="rounded-lg overflow-hidden border border-slate-200 max-h-52 flex items-center justify-center bg-slate-100">
                <img src={fileBase64} alt="Prévia" className="max-h-52 max-w-full object-contain" />
              </div>
            )}

            {/* Campo de legenda opcional */}
            <div className="space-y-1.5">
              <label htmlFor="file-caption-input" className="font-semibold text-slate-700 block">
                Legenda (opcional):
              </label>
              <Input
                id="file-caption-input"
                value={fileCaption}
                onChange={(e) => setFileCaption(e.target.value)}
                placeholder="Escreva uma mensagem junto com o arquivo..."
                className="text-xs bg-slate-50"
                disabled={isSendingAttachment}
              />
            </div>

            <p className="text-[11px] text-slate-500">
              O arquivo será enviado diretamente para o WhatsApp do cliente através da conexão ativa
              da RPA Auto Parts.
            </p>
          </div>

          <DialogFooter className="p-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSendingAttachment}
              onClick={() => {
                setIsAttachmentModalOpen(false)
                setSelectedFile(null)
                setFileBase64('')
                setFileCaption('')
              }}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              onClick={handleSendAttachment}
              disabled={isSendingAttachment || !selectedFile}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs"
            >
              {isSendingAttachment ? 'Enviando anexo...' : 'Enviar Arquivo'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal de Prévia Ampliada de Imagens ou Vídeos */}
      <Dialog
        open={!!previewMediaUrl}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewMediaUrl(null)
            setPreviewMediaTitle('')
            setPreviewMediaType('image')
          }
        }}
      >
        <DialogContent className="max-w-3xl p-4 bg-black/90 border-slate-800 text-white">
          <div className="flex items-center justify-between pb-2 border-b border-slate-700">
            <span className="text-sm font-semibold truncate text-slate-200">
              {previewMediaTitle ||
                (previewMediaType === 'video' ? 'Visualização do Vídeo' : 'Visualização da Imagem')}
            </span>
            <div className="flex items-center gap-2">
              {previewMediaUrl && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    handleDownloadAttachment(
                      previewMediaUrl,
                      previewMediaTitle ||
                        (previewMediaType === 'video' ? 'video.mp4' : 'imagem.png'),
                    )
                  }
                  className="h-7 text-xs bg-slate-800 text-slate-200 border-slate-600 hover:bg-slate-700 hover:text-white"
                >
                  <Download className="w-3.5 h-3.5 mr-1" /> Baixar
                </Button>
              )}
            </div>
          </div>
          <div className="flex items-center justify-center p-2 max-h-[75vh] overflow-auto">
            {previewMediaUrl && previewMediaType === 'video' ? (
              <video
                controls
                autoPlay
                src={previewMediaUrl}
                className="max-h-[70vh] max-w-full object-contain rounded"
              >
                Seu navegador não suporta o formato de vídeo.
              </video>
            ) : previewMediaUrl ? (
              <img
                src={previewMediaUrl}
                alt={previewMediaTitle || 'Imagem'}
                className="max-h-[70vh] max-w-full object-contain rounded"
              />
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
