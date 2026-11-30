import { useEffect, useMemo, useState } from 'react'
import {
  CalendarClock,
  Send,
  RefreshCw,
  Trash2,
  CheckCircle2,
  XCircle,
  Clock,
  AlertCircle,
  Plus,
} from 'lucide-react'
import pb from '@/lib/pocketbase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { toast } from '@/hooks/use-toast'

// Tela de disparos programados do WhatsApp.
//
// PEDIDO (30/11): "não dá para criar uma automação no CRM para disparos
// programados?" — aqui está. O registro fica no CRM e um hook do servidor
// dispara sozinho, sem depender de ninguém acordar naquele dia.
//
// ⚠️ HORÁRIO: o que se digita aqui é horário de BRASÍLIA. A gravação leva o
// fuso junto (-03:00), então 10:00 sai 10:00 — não 10:00 UTC.

interface ScheduledMessage {
  id: string
  phone: string
  recipient_name?: string
  message: string
  send_at: string
  status: 'pendente' | 'enviando' | 'enviado' | 'erro' | 'cancelado'
  kind?: string
  attempts?: number
  last_error?: string
  sent_at?: string
  created: string
}

const STATUS_LABEL: Record<string, string> = {
  pendente: 'Pendente',
  enviando: 'Enviando',
  enviado: 'Enviado',
  erro: 'Erro',
  cancelado: 'Cancelado',
}

function statusBadge(s: string) {
  const base = 'text-[10px] font-bold px-1.5 py-0.5'
  if (s === 'enviado')
    return (
      <Badge className={`${base} bg-emerald-100 text-emerald-800 border-emerald-200`}>
        <CheckCircle2 className="w-3 h-3 mr-1 inline" />
        Enviado
      </Badge>
    )
  if (s === 'erro')
    return (
      <Badge className={`${base} bg-rose-100 text-rose-800 border-rose-200`}>
        <XCircle className="w-3 h-3 mr-1 inline" />
        Erro
      </Badge>
    )
  if (s === 'enviando')
    return (
      <Badge className={`${base} bg-blue-100 text-blue-800 border-blue-200`}>
        <RefreshCw className="w-3 h-3 mr-1 inline animate-spin" />
        Enviando
      </Badge>
    )
  if (s === 'cancelado')
    return (
      <Badge className={`${base} bg-slate-100 text-slate-600 border-slate-200`}>
        <AlertCircle className="w-3 h-3 mr-1 inline" />
        Cancelado
      </Badge>
    )
  return (
    <Badge className={`${base} bg-amber-100 text-amber-800 border-amber-200`}>
      <Clock className="w-3 h-3 mr-1 inline" />
      Pendente
    </Badge>
  )
}

// Converte o valor do input datetime-local (hora local) para o formato
// que o servidor entende, com o fuso de Brasília explícito.
function toServerDate(localValue: string): string {
  if (!localValue) return ''
  // datetime-local vem como "2026-12-30T10:00"
  return `${localValue}:00-03:00`
}

// E o contrário, para editar um registro que já existe.
function toInputValue(serverDate: string): string {
  if (!serverDate) return ''
  const limpo = serverDate.replace('Z', '').replace(' ', 'T')
  return limpo.slice(0, 16)
}

function formatarBR(serverDate: string): string {
  if (!serverDate) return '—'
  const limpo = serverDate.replace('Z', '')
  const d = new Date(limpo.length <= 19 ? `${limpo.replace(' ', 'T')}-03:00` : limpo)
  if (isNaN(d.getTime())) return limpo.slice(0, 16).replace('T', ' ')
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  })
}

export default function MensagensProgramadasPage() {
  const [lista, setLista] = useState<ScheduledMessage[]>([])
  const [loading, setLoading] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [salvando, setSalvando] = useState(false)

  // formulário
  const [telefone, setTelefone] = useState('')
  const [nome, setNome] = useState('')
  const [texto, setTexto] = useState('')
  const [quando, setQuando] = useState('')

  const carregar = async () => {
    setLoading(true)
    try {
      const dados = await pb
        .collection<ScheduledMessage>('scheduled_messages')
        .getFullList({ sort: '-send_at' })
      setLista(dados)
    } catch (err: any) {
      console.error('Erro ao carregar disparos programados:', err)
      toast({
        title: 'Erro ao carregar',
        description:
          err?.status === 404
            ? 'A coleção de disparos ainda não existe neste ambiente.'
            : err?.message || 'Falha ao buscar os disparos.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    carregar()
  }, [])

  const resumo = useMemo(() => {
    return {
      pendentes: lista.filter((m) => m.status === 'pendente' || m.status === 'enviando').length,
      enviados: lista.filter((m) => m.status === 'enviado').length,
      erros: lista.filter((m) => m.status === 'erro').length,
    }
  }, [lista])

  const abrirNovo = () => {
    setTelefone('')
    setNome('')
    setTexto('')
    // sugere daqui a 1 hora, no horário local
    const d = new Date(Date.now() + 3600 * 1000)
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    setQuando(local.toISOString().slice(0, 16))
    setModalOpen(true)
  }

  const salvar = async () => {
    const soDigitos = telefone.replace(/\D/g, '')
    if (soDigitos.length < 10) {
      toast({
        title: 'Telefone inválido',
        description: 'Informe DDD + número.',
        variant: 'destructive',
      })
      return
    }
    if (!texto.trim()) {
      toast({
        title: 'Mensagem vazia',
        description: 'Escreva o texto que vai ser enviado.',
        variant: 'destructive',
      })
      return
    }
    if (!quando) {
      toast({
        title: 'Falta a data',
        description: 'Escolha quando a mensagem deve sair.',
        variant: 'destructive',
      })
      return
    }

    setSalvando(true)
    try {
      // com DDI, igual ao padrão do resto do sistema
      const comDdi =
        soDigitos.length === 10 || soDigitos.length === 11 ? `55${soDigitos}` : soDigitos

      await pb.collection('scheduled_messages').create({
        phone: comDdi,
        recipient_name: nome.trim(),
        message: texto.trim(),
        send_at: toServerDate(quando),
        status: 'pendente',
        attempts: 0,
      })

      toast({
        title: 'Disparo programado',
        description: `Sai em ${formatarBR(toServerDate(quando))}.`,
      })
      setModalOpen(false)
      carregar()
    } catch (err: any) {
      console.error(err)
      toast({
        title: 'Não foi possível agendar',
        description: err?.message || 'Falha ao gravar o disparo.',
        variant: 'destructive',
      })
    } finally {
      setSalvando(false)
    }
  }

  const cancelar = async (m: ScheduledMessage) => {
    try {
      await pb.collection('scheduled_messages').update(m.id, { status: 'cancelado' })
      toast({ title: 'Disparo cancelado' })
      carregar()
    } catch (err: any) {
      toast({ title: 'Erro ao cancelar', description: err?.message, variant: 'destructive' })
    }
  }

  const excluir = async (m: ScheduledMessage) => {
    try {
      await pb.collection('scheduled_messages').delete(m.id)
      toast({ title: 'Removido' })
      carregar()
    } catch (err: any) {
      toast({ title: 'Erro ao remover', description: err?.message, variant: 'destructive' })
    }
  }

  const reenviar = async (m: ScheduledMessage) => {
    try {
      const local = new Date(Date.now() + 5 * 60 * 1000)
      const ajustado = new Date(local.getTime() - local.getTimezoneOffset() * 60000)
      await pb.collection('scheduled_messages').update(m.id, {
        status: 'pendente',
        attempts: 0,
        last_error: '',
        send_at: toServerDate(ajustado.toISOString().slice(0, 16)),
      })
      toast({ title: 'Reagendado', description: 'Vai tentar de novo em 5 minutos.' })
      carregar()
    } catch (err: any) {
      toast({ title: 'Erro ao reagendar', description: err?.message, variant: 'destructive' })
    }
  }

  return (
    <div className="p-4 sm:p-6 space-y-4 max-w-6xl mx-auto">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-emerald-600" />
            Mensagens Programadas
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            O próprio CRM envia na hora marcada, pelo WhatsApp da RPA. Horário de Brasília.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={carregar} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
          <Button
            size="sm"
            onClick={abrirNovo}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            <Plus className="w-4 h-4 mr-1.5" />
            Novo disparo
          </Button>
        </div>
      </div>

      {/* Resumo */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
          <p className="text-[11px] text-amber-700 font-semibold">Aguardando</p>
          <p className="text-lg font-extrabold text-amber-800">{resumo.pendentes}</p>
        </div>
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
          <p className="text-[11px] text-emerald-700 font-semibold">Enviadas</p>
          <p className="text-lg font-extrabold text-emerald-800">{resumo.enviados}</p>
        </div>
        <div className="bg-rose-50 border border-rose-200 rounded-lg p-3">
          <p className="text-[11px] text-rose-700 font-semibold">Com erro</p>
          <p className="text-lg font-extrabold text-rose-800">{resumo.erros}</p>
        </div>
      </div>

      {/* Lista */}
      {loading ? (
        <div className="p-10 text-center text-sm text-slate-500">Carregando disparos...</div>
      ) : lista.length === 0 ? (
        <div className="p-10 text-center bg-white border border-dashed border-slate-300 rounded-xl space-y-2">
          <CalendarClock className="w-9 h-9 mx-auto text-slate-300" />
          <p className="text-sm font-semibold text-slate-600">Nenhum disparo programado</p>
          <p className="text-xs text-slate-400">
            Clique em <strong>Novo disparo</strong> para agendar a primeira mensagem.
          </p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
          {lista.map((m) => (
            <div key={m.id} className="p-3 hover:bg-slate-50/70">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-slate-900 text-sm">
                      {m.recipient_name || 'Sem nome'}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">{m.phone}</span>
                    {statusBadge(m.status)}
                  </div>
                  <p className="text-xs text-slate-700 mt-1 line-clamp-2 whitespace-pre-wrap">
                    {m.message}
                  </p>
                  <div className="flex items-center gap-3 mt-1.5 text-[11px] text-slate-500 flex-wrap">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {m.status === 'enviado' && m.sent_at
                        ? `Enviado em ${formatarBR(m.sent_at)}`
                        : `Programado: ${formatarBR(m.send_at)}`}
                    </span>
                    {m.attempts ? <span>{m.attempts} tentativa(s)</span> : null}
                  </div>
                  {m.last_error && (
                    <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded px-2 py-1 mt-1.5">
                      {m.last_error}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {m.status === 'pendente' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => cancelar(m)}
                      className="h-7 text-[11px] text-slate-600"
                      title="Cancelar disparo"
                    >
                      Cancelar
                    </Button>
                  )}
                  {m.status === 'erro' && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => reenviar(m)}
                      className="h-7 text-[11px] text-emerald-700"
                      title="Tentar de novo em 5 minutos"
                    >
                      <Send className="w-3 h-3 mr-1" />
                      Tentar
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => excluir(m)}
                    className="h-7 text-[11px] text-slate-400 hover:text-rose-600"
                    title="Remover"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Modal de criação */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarClock className="w-5 h-5 text-emerald-600" />
              Novo disparo programado
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs font-semibold">Telefone (com DDD)</Label>
                <Input
                  value={telefone}
                  onChange={(e) => setTelefone(e.target.value)}
                  placeholder="35 99999-8888"
                  className="mt-1"
                />
              </div>
              <div>
                <Label className="text-xs font-semibold">Nome de quem recebe</Label>
                <Input
                  value={nome}
                  onChange={(e) => setNome(e.target.value)}
                  placeholder="Ex.: Pedro"
                  className="mt-1"
                />
              </div>
            </div>

            <div>
              <Label className="text-xs font-semibold">Quando enviar (horário de Brasília)</Label>
              <Input
                type="datetime-local"
                value={quando}
                onChange={(e) => setQuando(e.target.value)}
                className="mt-1"
              />
            </div>

            <div>
              <Label className="text-xs font-semibold">Mensagem</Label>
              <Textarea
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                rows={7}
                className="mt-1 text-sm"
                placeholder="Texto que vai chegar no WhatsApp..."
              />
              <p className="text-[11px] text-slate-400 mt-1">{texto.length} caracteres</p>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setModalOpen(false)} disabled={salvando}>
              Cancelar
            </Button>
            <Button
              onClick={salvar}
              disabled={salvando}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {salvando ? 'Agendando...' : 'Agendar disparo'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
