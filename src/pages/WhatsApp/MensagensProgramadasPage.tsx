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
  PenLine,
  Repeat,
  Receipt,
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
// PEDIDOS DE 09/12 (por áudio):
//   • botão Editar na linha, sem abrir nada — mensagem salva não podia mais ser aberta
//   • repetir semanalmente / mensalmente / anualmente
//   • aviso de vencimento de conta (luz, telefone, o que não vem no DDA)
//
// ⚠️ HORÁRIO: o que se digita aqui é horário de BRASÍLIA. A gravação leva o
// fuso junto (-03:00), então 10:00 sai 10:00 — não 10:00 UTC.
// O banco devolve em UTC ('...12:39Z'); a tela converte para Brasília na
// exibição e ao abrir para editar.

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
  repeat_rule?: string
  repeat_until?: string
  repeat_count?: number
  repeat_done?: number
  group_id?: string
  due_date?: string
  lead_days?: number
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
// FIX 09/12: o valor do banco vem em UTC ('...12:39Z'); o input datetime-local
// mostra hora LOCAL. Antes o 'Z' era removido e 12:39 caía no formulário como se
// fosse 12:39 daqui. Agora converte de verdade para Brasília.
function toInputValue(serverDate: string): string {
  if (!serverDate) return ''
  const bruto = String(serverDate).trim()
  let iso = bruto.indexOf('T') >= 0 ? bruto : bruto.replace(' ', 'T')
  if (iso.indexOf('Z') < 0 && iso.indexOf('+') < 0 && iso.length <= 19) iso = `${iso}-03:00`
  const d = new Date(iso)
  if (isNaN(d.getTime())) return bruto.slice(0, 16).replace(' ', 'T')
  // desloca para o fuso de Brasília (-03:00) e fatia no formato do input
  const br = new Date(d.getTime() - 3 * 3600 * 1000)
  return br.toISOString().slice(0, 16)
}

function formatarBR(serverDate: string): string {
  if (!serverDate) return '—'
  // FIX 09/12: antes o 'Z' era REMOVIDO da data e ela era relida como se já fosse
  // hora local — por isso 09:39 de Brasília aparecia 12:39 na lista.
  // Agora o formato do banco ('AAAA-MM-DD HH:MM:SS.sssZ', em UTC) é convertido
  // para Brasília de verdade.
  const bruto = String(serverDate).trim()
  let limpo = bruto
  if (limpo.indexOf(' ') >= 0 && limpo.indexOf('T') < 0) {
    // 'AAAA-MM-DD HH:MM:SS.sssZ'  -> 'AAAA-MM-DDTHH:MM:SS.sssZ'
    limpo = limpo.replace(' ', 'T')
  }
  if (limpo.indexOf('Z') < 0 && limpo.indexOf('+') < 0 && limpo.length <= 19) {
    // data sem fuso nenhum: assumimos Brasília
    limpo = `${limpo}-03:00`
  }
  const d = new Date(limpo)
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
  const [editandoId, setEditandoId] = useState<string | null>(null)
  const [telefone, setTelefone] = useState('')
  const [nome, setNome] = useState('')
  const [texto, setTexto] = useState('')
  const [quando, setQuando] = useState('')
  // repetição (09/12)
  const [repetir, setRepetir] = useState('') // '' | semanal | mensal | anual
  const [repetirAte, setRepetirAte] = useState('') // AAAA-MM-DD, opcional
  const [repetirVezes, setRepetirVezes] = useState('') // opcional
  // conta a pagar (09/12)
  const [modoConta, setModoConta] = useState(false)
  const [vencimento, setVencimento] = useState('') // AAAA-MM-DD
  const [diasAntes, setDiasAntes] = useState('5')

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
    setEditandoId(null)
    setTelefone('')
    setNome('')
    setTexto('')
    setRepetir('')
    setRepetirAte('')
    setRepetirVezes('')
    setModoConta(false)
    setVencimento('')
    setDiasAntes('5')
    // sugere daqui a 1 hora, no horário de Brasília (mesma conta do toInputValue)
    const d = new Date(Date.now() + 3600 * 1000 - 3 * 3600 * 1000)
    setQuando(d.toISOString().slice(0, 16))
    setModalOpen(true)
  }

  // Botão Editar, fora do modal (pedido de 09/12): abre o disparo já preenchido.
  const abrirEdicao = (m: ScheduledMessage) => {
    setEditandoId(m.id)
    const digits = String(m.phone || '').replace(/\D/g, '')
    // tira o DDI 55 para o campo mostrar DDD + número
    const semDdi = digits.startsWith('55') && digits.length > 11 ? digits.slice(2) : digits
    setTelefone(semDdi)
    setNome(m.recipient_name || '')
    setTexto(m.message || '')
    setQuando(toInputValue(m.send_at))
    setRepetir(m.repeat_rule || '')
    setRepetirAte(m.repeat_until ? String(m.repeat_until).slice(0, 10) : '')
    setRepetirVezes(m.repeat_count ? String(m.repeat_count) : '')
    const temVenc = Boolean(m.due_date)
    setModoConta(temVenc)
    setVencimento(m.due_date ? String(m.due_date).slice(0, 10) : '')
    setDiasAntes(m.lead_days !== undefined && m.lead_days !== null ? String(m.lead_days) : '5')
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

      // Quando é aviso de conta, o envio é calculado: vencimento - N dias.
      let envioStr = toServerDate(quando)
      let vencStr = ''
      if (modoConta) {
        if (!vencimento) {
          toast({
            title: 'Falta o vencimento',
            description: 'Informe o dia em que a conta vence.',
            variant: 'destructive',
          })
          setSalvando(false)
          return
        }
        const dias = Number(diasAntes || '0')
        // 12:00 no dia do vencimento, em Brasília — longe da virada de dia
        const vencMs = new Date(`${vencimento}T12:00:00-03:00`).getTime()
        const envioMs = vencMs - dias * 24 * 3600 * 1000
        envioStr = new Date(envioMs).toISOString()
        vencStr = `${vencimento}T12:00:00-03:00`
        if (envioMs < Date.now() - 24 * 3600 * 1000) {
          toast({
            title: 'Data no passado',
            description: `Com ${dias} dia(s) de antecedência o aviso cairia antes de hoje. Ajuste o vencimento.`,
            variant: 'destructive',
          })
          setSalvando(false)
          return
        }
      }

      const corpo: Record<string, any> = {
        phone: comDdi,
        recipient_name: nome.trim(),
        message: texto.trim(),
        send_at: envioStr,
        status: 'pendente',
        attempts: 0,
        repeat_rule: modoConta ? '' : repetir,
        repeat_until: repetirAte ? `${repetirAte}T23:59:00-03:00` : '',
        repeat_count: repetirVezes ? Number(repetirVezes) : 0,
        due_date: modoConta ? vencStr : '',
        lead_days: modoConta ? Number(diasAntes || '0') : 0,
      }

      if (editandoId) {
        await pb.collection('scheduled_messages').update(editandoId, corpo)
        toast({
          title: 'Disparo atualizado',
          description: `Sai em ${formatarBR(envioStr)}.`,
        })
      } else {
        await pb.collection('scheduled_messages').create(corpo)
        toast({
          title: 'Disparo programado',
          description: `Sai em ${formatarBR(envioStr)}.`,
        })
      }
      setModalOpen(false)
      setEditandoId(null)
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
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
          <p className="text-[11px] text-amber-700 font-semibold">Pendentes</p>
          <p className="text-lg font-extrabold text-amber-800">{resumo.pendentes}</p>
        </div>
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
          <p className="text-[11px] text-emerald-700 font-semibold">Enviados</p>
          <p className="text-lg font-extrabold text-emerald-800">{resumo.enviados}</p>
        </div>
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3">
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
                    {m.repeat_rule ? (
                      <span className="text-emerald-700 font-semibold">
                        repete{' '}
                        {m.repeat_rule === 'semanal'
                          ? 'toda semana'
                          : m.repeat_rule === 'mensal'
                            ? 'todo mês'
                            : 'todo ano'}
                      </span>
                    ) : null}
                    {m.due_date ? (
                      <span className="text-amber-700 font-semibold">
                        vence {String(m.due_date).slice(8, 10)}/{String(m.due_date).slice(5, 7)}
                        {m.lead_days ? ` · avisa ${m.lead_days}d antes` : ''}
                      </span>
                    ) : null}
                    {m.attempts ? <span>{m.attempts} tentativa(s)</span> : null}
                  </div>
                  {m.last_error && (
                    <p className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded px-2 py-1 mt-1.5">
                      {m.last_error}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {/* Editar direto na linha, sem abrir nada (pedido de 09/12).
                      Só faz sentido enquanto não saiu: enviado não se edita. */}
                  {(m.status === 'pendente' || m.status === 'erro') && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => abrirEdicao(m)}
                      className="h-7 text-[11px] text-emerald-700"
                      title="Abrir para editar"
                    >
                      <PenLine className="w-3 h-3 mr-1" />
                      Editar
                    </Button>
                  )}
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

      {/* Modal de criação/edição */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CalendarClock className="w-5 h-5 text-emerald-600" />
              {editandoId ? 'Editar disparo programado' : 'Novo disparo programado'}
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

            {/* ---------- repetição (pedido de 09/12) ---------- */}
            <div className="border border-slate-200 rounded-lg p-3 space-y-2 bg-slate-50/60">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={modoConta}
                  onChange={(e) => {
                    setModoConta(e.target.checked)
                    if (e.target.checked) setRepetir('')
                  }}
                  className="accent-emerald-600"
                />
                <Receipt className="w-3.5 h-3.5 text-amber-600" />
                <span className="text-xs font-semibold text-slate-700">
                  É aviso de vencimento de conta
                </span>
              </label>

              {modoConta ? (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <Label className="text-[11px] font-semibold">Vence em</Label>
                    <Input
                      type="date"
                      value={vencimento}
                      onChange={(e) => setVencimento(e.target.value)}
                      className="mt-1 h-9 text-sm"
                    />
                  </div>
                  <div>
                    <Label className="text-[11px] font-semibold">Avisar quantos dias antes</Label>
                    <Input
                      type="number"
                      min={0}
                      value={diasAntes}
                      onChange={(e) => setDiasAntes(e.target.value)}
                      className="mt-1 h-9 text-sm"
                    />
                    <p className="text-[10px] text-slate-400 mt-1">
                      Repete todo mês no mesmo dia, sozinho.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center gap-2">
                    <Repeat className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-xs font-semibold text-slate-700">Repetir</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      ['', 'Não repetir'],
                      ['semanal', 'Toda semana'],
                      ['mensal', 'Todo mês'],
                      ['anual', 'Todo ano'],
                    ].map(([v, rotulo]) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setRepetir(v)}
                        className={`text-[11px] font-semibold rounded-md border px-2 py-1.5 ${
                          repetir === v
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-slate-600 border-slate-300 hover:border-emerald-400'
                        }`}
                      >
                        {rotulo}
                      </button>
                    ))}
                  </div>
                  {repetir ? (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-[11px] font-semibold">Repetir até (opcional)</Label>
                        <Input
                          type="date"
                          value={repetirAte}
                          onChange={(e) => setRepetirAte(e.target.value)}
                          className="mt-1 h-9 text-sm"
                        />
                      </div>
                      <div>
                        <Label className="text-[11px] font-semibold">
                          Quantas vezes (opcional)
                        </Label>
                        <Input
                          type="number"
                          min={0}
                          value={repetirVezes}
                          onChange={(e) => setRepetirVezes(e.target.value)}
                          placeholder="sem limite"
                          className="mt-1 h-9 text-sm"
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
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
              {salvando ? 'Salvando...' : editandoId ? 'Salvar alterações' : 'Agendar disparo'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
