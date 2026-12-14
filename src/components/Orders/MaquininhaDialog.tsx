import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { toast } from '@/hooks/use-toast'
import { formatCurrency } from '@/lib/whatsapp'
import {
  MpTerminal,
  mpTerminais,
  mpStatus,
  mpSincronizarTerminais,
  mpReservarTerminal,
  mpLiberarTerminal,
  mpCobrar,
  mpConsultar,
  mpCancelar,
} from '@/services/mercadoPago'

// Maquininha do Mercado Pago Point.
//
// REGRA DO RAPHAEL (14/12/2026):
//   "aqui na hora de faturar a OS não tem nenhum campo pra selecionar a máquina.
//    Tinha que ter o campo pra selecionar qual máquina vai ser."
//   -> a escolha acontece na TELA DE FATURAR, junto com a forma de pagamento.
//      Este diálogo recebe a máquina já escolhida e só confirma a cobrança.
//      Quando vem sem escolha (ex.: abriu pelo botão da OS), ele mesmo lista.
//
// O valor aparece NA TELA da maquininha; o operador não digita nada. O webhook
// é que confirma o pagamento e o CRM dá baixa no título.

interface Props {
  open: boolean
  onClose: () => void
  orderId: string
  orderCode: string
  amount: number
  method?: string
  installments?: number
  /** Máquina escolhida na tela de faturar. Quando vem, já entra selecionada. */
  preselectedTerminal?: string
  onPago?: () => void
}

export function MaquininhaDialog({
  open,
  onClose,
  orderId,
  orderCode,
  amount,
  method,
  installments,
  preselectedTerminal,
  onPago,
}: Props) {
  const [terminais, setTerminais] = useState<MpTerminal[]>([])
  const [carregando, setCarregando] = useState(false)
  const [configurado, setConfigurado] = useState<boolean | null>(null)
  const [escolhido, setEscolhido] = useState<string>('')
  const [enviando, setEnviando] = useState(false)
  const [cobranca, setCobranca] = useState<{ rec: string; status: string } | null>(null)
  const [erro, setErro] = useState<string>('')

  const carregar = async (preferido?: string) => {
    setCarregando(true)
    setErro('')
    try {
      const st = await mpStatus()
      setConfigurado(st.configurado)
      const lista = await mpTerminais()
      setTerminais(lista)
      const livres = lista.filter((t) => !t.in_use && t.active && t.operating_mode === 'PDV')
      const alvo = preferido || preselectedTerminal || ''
      if (alvo && livres.some((t) => t.id === alvo)) setEscolhido(alvo)
      else if (livres.length === 1) setEscolhido(livres[0].id)
      else setEscolhido('')
    } catch (e: any) {
      setErro(e?.message || 'Não consegui carregar as maquininhas.')
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => {
    if (open) {
      setCobranca(null)
      setErro('')
      setEscolhido(preselectedTerminal || '')
      void carregar(preselectedTerminal)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Depois de mandar a cobrança, a tela consulta até o cliente passar o cartão.
  // O webhook é quem dá a baixa; isso aqui é só para o operador ver acontecendo.
  useEffect(() => {
    if (!cobranca) return
    let vivo = true
    let tentativas = 0
    const timer = setInterval(async () => {
      tentativas += 1
      if (!vivo) return
      if (tentativas > 40) {
        // ~3 minutos: desiste e libera, senão a máquina fica presa
        clearInterval(timer)
        setCobranca(null)
        toast({
          title: 'Sem resposta da maquininha',
          description: 'A máquina foi liberada. Tente de novo se precisar.',
        })
        void carregar()
        return
      }
      try {
        const r = await mpConsultar(cobranca.rec)
        if (!vivo) return
        if (r.status && r.status !== cobranca.status) {
          setCobranca({ rec: cobranca.rec, status: r.status })
        }
        if (r.pago) {
          clearInterval(timer)
          toast({ title: 'Pagamento aprovado', description: 'A maquininha autorizou.' })
          setCobranca(null)
          await carregar()
          onPago?.()
          onClose()
        }
        if (r.status === 'canceled' || r.status === 'failed' || r.status === 'expired') {
          clearInterval(timer)
          setCobranca(null)
          await carregar()
        }
      } catch (_) {
        // silencioso: é consulta de acompanhamento, não pode assustar o operador
      }
    }, 4000)
    return () => {
      vivo = false
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cobranca])

  const sincronizar = async () => {
    setCarregando(true)
    try {
      const r = await mpSincronizarTerminais()
      toast({ title: 'Maquininhas', description: r.message })
      await carregar()
    } catch (e: any) {
      toast({
        title: 'Não consegui buscar as maquininhas',
        description: e?.message || String(e),
        variant: 'destructive',
      })
    } finally {
      setCarregando(false)
    }
  }

  const cobrar = async (t: MpTerminal) => {
    setEnviando(true)
    setErro('')
    try {
      // pega a máquina antes de mandar: é isso que impede dois operadores
      const res = await mpReservarTerminal(t.id)
      if (!res.ok) {
        setErro(res.error || 'Não consegui reservar a maquininha.')
        await carregar()
        return
      }
      const c = await mpCobrar({
        order_id: orderId,
        terminal: t.id,
        amount,
        method,
        installments,
      })
      if (!c.ok) {
        setErro(c.error || 'A maquininha recusou a cobrança.')
        await mpLiberarTerminal(t.id)
        await carregar()
        return
      }
      setCobranca({ rec: c.mp_order_rec || '', status: c.status || 'created' })
      await carregar()
      toast({
        title: 'Cobrança enviada',
        description: formatCurrency(amount) + ' — olhe a tela da maquininha.',
      })
    } catch (e: any) {
      setErro(e?.message || 'Falha ao enviar a cobrança.')
    } finally {
      setEnviando(false)
    }
  }

  const cancelar = async () => {
    if (!cobranca) return
    try {
      const r = await mpCancelar(cobranca.rec)
      toast({ title: 'Cobrança cancelada', description: r.message })
      setCobranca(null)
      await carregar()
    } catch (_) {
      setCobranca(null)
      await carregar()
    }
  }

  if (!open) return null

  const selecionada = terminais.find((t) => t.id === escolhido)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg rounded-lg bg-white p-5 shadow-xl dark:bg-slate-900">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Maquininha</h2>
          <button
            className="text-sm text-slate-500 hover:text-slate-800"
            onClick={onClose}
            disabled={enviando}
          >
            Fechar
          </button>
        </div>

        <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
          {orderCode} — <strong>{formatCurrency(amount)}</strong>
        </p>

        {configurado === false && (
          <div className="mb-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Falta o <strong>Access Token do Mercado Pago</strong> em Configurações. Sem ele a
            cobrança não chega na máquina.
          </div>
        )}

        {erro && (
          <div className="mb-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
            {erro}
          </div>
        )}

        {cobranca ? (
          <div className="rounded border p-4 text-center">
            <div className="mb-2 text-sm text-slate-600">Aguardando o cliente na maquininha…</div>
            <div className="mb-3 text-2xl font-bold">{formatCurrency(amount)}</div>
            <Badge className="mb-3">{cobranca.status || 'enviada'}</Badge>
            <div>
              <Button variant="outline" size="sm" onClick={cancelar}>
                Cancelar cobrança
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Já veio escolhida da tela de faturar: mostra qual e vai direto. */}
            {selecionada ? (
              <div className="rounded border border-violet-300 bg-violet-50 p-3">
                <div className="text-xs uppercase text-slate-500">Vai cobrar em</div>
                <div className="text-base font-semibold">{selecionada.name}</div>
                <div className="text-xs text-slate-600">
                  {selecionada.serial || selecionada.terminal_id}
                </div>
                <div className="mt-3 flex gap-2">
                  <Button
                    className="flex-1"
                    onClick={() => cobrar(selecionada)}
                    disabled={enviando}
                  >
                    {enviando ? 'Enviando…' : 'Enviar ' + formatCurrency(amount)}
                  </Button>
                  <Button variant="outline" onClick={() => setEscolhido('')} disabled={enviando}>
                    Trocar
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium uppercase text-slate-500">
                    Escolha a máquina
                  </span>
                  <button
                    className="text-xs text-blue-600 hover:underline"
                    onClick={sincronizar}
                    disabled={carregando}
                  >
                    {carregando ? 'Buscando…' : 'Buscar do Mercado Pago'}
                  </button>
                </div>

                {terminais.length === 0 && !carregando && (
                  <div className="rounded border border-dashed p-4 text-center text-sm text-slate-500">
                    Nenhuma maquininha cadastrada ainda.
                    <br />
                    Clique em <strong>Buscar do Mercado Pago</strong>.
                  </div>
                )}

                <div className="space-y-2">
                  {terminais.map((t) => {
                    const livre = !t.in_use && t.active
                    const emPdv = t.operating_mode === 'PDV'
                    const podeUsar = livre && emPdv
                    return (
                      <button
                        key={t.id}
                        disabled={!podeUsar || enviando}
                        onClick={() => cobrar(t)}
                        className={
                          'flex w-full items-center justify-between rounded border p-3 text-left ' +
                          (podeUsar
                            ? 'hover:border-blue-500 hover:bg-blue-50 dark:hover:bg-slate-800'
                            : 'cursor-not-allowed opacity-60')
                        }
                      >
                        <div>
                          <div className="font-medium">{t.name}</div>
                          <div className="text-xs text-slate-500">
                            {t.serial || t.terminal_id}
                            {t.in_use && t.in_use_by_name
                              ? ' — em uso por ' + t.in_use_by_name
                              : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {!emPdv && (
                            <Badge variant="destructive" className="text-[10px]">
                              modo autônomo
                            </Badge>
                          )}
                          <Badge className={livre ? 'bg-green-600' : 'bg-slate-500'}>
                            {livre ? 'Livre' : 'Em uso'}
                          </Badge>
                        </div>
                      </button>
                    )
                  })}
                </div>

                {terminais.some((t) => t.operating_mode !== 'PDV') && (
                  <p className="mt-3 rounded bg-slate-100 p-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    Máquina em <strong>modo autônomo</strong> ignora a cobrança. No painel do
                    Mercado Pago, coloque em <strong>modo PDV</strong>.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
