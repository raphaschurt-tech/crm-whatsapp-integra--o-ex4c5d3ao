import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { toast } from '@/hooks/use-toast'
import { formatCurrency } from '@/lib/whatsapp'
import pb from '@/lib/pocketbase/client'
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
// REGRA DO RAPHAEL (14/12 e 15/12):
//   "abre o diálogo com a maquininha no momento em que o cliente estiver no
//    balcão, não é qualquer momento... a gente teria que ter um botão para
//    acionar a comunicação com a maquininha."
//   -> a cobrança é acionada por um botão, quando o cliente está na frente.
//      O operador NÃO digita nada: o valor aparece na tela da máquina.
//
//   "não aconteceu nada com a maquininha... tem que mostrar um alarme, o que
//    aconteceu, qual o problema que deu, em vez de ficar parado"
//   -> toda falha avisa: aqui no diálogo E na tela da OS (via onErro).
//
//   "ela ficou um tempão esperando o cliente na maquininha... já tinha pago"
//   -> CORRIGIDO 15/12: o acompanhamento consultava com um registro local que
//      podia vir vazio e falhava a cada 4s por 3 minutos, sem nunca perceber o
//      pagamento. Agora consulta também pelo id do Mercado Pago e, se a
//      consulta não for possível, para de insistir e libera.
//
// O webhook do Mercado Pago é quem confirma o pagamento e dá baixa no título.

interface Props {
  open: boolean
  onClose: () => void
  orderId: string
  orderCode: string
  amount: number
  method?: string
  installments?: number
  /** Máquina já escolhida na tela de faturar. Quando vem, já entra selecionada. */
  preselectedTerminal?: string
  /** Chamado quando a cobrança falha, para a tela da OS mostrar o motivo. */
  onErro?: (mensagem: string) => void
  onPago?: () => void
  /**
   * Camada do diálogo. Precisa ser MAIOR que o z-index do modal de Faturar
   * (shadcn usa z-50), porque no OrderList este componente é declarado antes
   * dele. Sem isso o diálogo abre atrás e o clique cai na tela de baixo —
   * relatado pelo dono em 27/12: "parece que a tela de baixo está na frente".
   */
  zIndex?: number
}

type CobrancaAtiva = {
  /** Registro em mp_orders (pode vir vazio se a gravação falhou). */
  rec: string
  /** Id da ordem no Mercado Pago (ORD01M9...). Sempre vem quando a cobrança sai. */
  mpOrderId: string
  status: string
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
  onErro,
  onPago,
  zIndex = 70,
}: Props) {
  const [terminais, setTerminais] = useState<MpTerminal[]>([])
  const [carregando, setCarregando] = useState(false)
  const [configurado, setConfigurado] = useState<boolean | null>(null)
  const [escolhido, setEscolhido] = useState<string>('')
  const [enviando, setEnviando] = useState(false)
  const [cobranca, setCobranca] = useState<CobrancaAtiva | null>(null)
  const [erro, setErro] = useState<string>('')
  // A máquina já foi escolhida (na tela de faturar ou é a única em PDV):
  // então o diálogo abre PRONTO para cobrar, com o botão de enviar à vista.
  const [confirmado, setConfirmado] = useState(false)

  const mostrarErro = (msg: string) => {
    const texto = String(msg || '').trim() || 'A cobrança não foi enviada.'
    setErro(texto)
    // Avisa em DOIS lugares (fix 27/12):
    //  1) a faixa vermelha do próprio diálogo;
    //  2) um toast, que fica visível mesmo se a faixa for cortada pela rolagem
    //     ou o diálogo for fechado em seguida.
    // Antes, uma cobrança que falhava podia terminar sem NENHUMA mensagem na
    // tela — o dono viu isso como "erro em silêncio".
    try {
      toast({
        title: 'Não deu para cobrar na maquininha',
        description: texto,
        variant: 'destructive',
      })
    } catch (_) {
      /* toast é reforço: nunca pode derrubar o fluxo */
    }
    // Manda para a tela da OS também: o diálogo pode ser fechado e o motivo
    // não pode desaparecer com ele.
    try {
      onErro?.(texto)
    } catch (_) {
      /* aviso é informativo: nunca pode derrubar a cobrança */
    }
  }

  const carregar = async (preferido?: string) => {
    setCarregando(true)
    // NÃO limpa o erro aqui.
    //
    // BUG CORRIGIDO 27/12 (relato do dono: "clico em enviar e não acontece
    // nada, dá erro em silêncio"): `cobrar()` fazia
    //     mostrarErro(msg); await carregar()
    // e `carregar()` começava com `setErro('')` — ou seja, APAGAVA a mensagem
    // que tinha acabado de ser gravada, no mesmo instante. A cobrança falhava e
    // a tela ficava limpa, sem explicar nada. Quem limpa o erro agora é o
    // propósito de uma nova tentativa (início de `cobrar`), não a recarga da
    // lista de máquinas.
    setCarregando(true)
    try {
      const st = await mpStatus()
      setConfigurado(st.configurado)
      const lista = await mpTerminais()
      setTerminais(lista)
      const livres = lista.filter((t) => !t.in_use && t.active && t.operating_mode === 'PDV')
      const alvo = preferido || preselectedTerminal || ''
      if (alvo && livres.some((t) => t.id === alvo)) {
        setEscolhido(alvo)
        setConfirmado(true)
      } else if (livres.length === 1) {
        setEscolhido(livres[0].id)
        setConfirmado(true)
      } else {
        setEscolhido('')
        setConfirmado(false)
      }
    } catch (e: any) {
      mostrarErro(e?.message || 'Não consegui carregar as maquininhas.')
    } finally {
      setCarregando(false)
    }
  }

  // 16/12: o operador fechava o dialogo com a cobranca JA ENVIADA para a
  // maquina e, ao reabrir, a tela comecava do zero - a cobranca existia no
  // servidor mas ninguem mais a acompanhava ("ficou esperando e parou por ai").
  // Agora, ao abrir, procura uma cobranca viva desta OS e volta a acompanhar.
  const recuperarEmAndamento = async () => {
    if (!orderId) return null
    try {
      const lista = await pb.collection('mp_orders').getFullList({
        filter: `order = "${orderId}" && (status = "created" || status = "at_terminal")`,
        sort: '-created',
      })
      if (lista.length === 0) return null
      const ord = lista[0] as any
      return {
        rec: ord.id,
        mpOrderId: String(ord.mp_order_id || ''),
        status: String(ord.status || 'created'),
      } as CobrancaAtiva
    } catch (_) {
      return null
    }
  }

  useEffect(() => {
    if (open) {
      setErro('')
      setConfirmado(false)
      setEscolhido(preselectedTerminal || '')
      setCobranca(null)
      void (async () => {
        const viva = await recuperarEmAndamento()
        if (viva && viva.rec) {
          setCobranca(viva)
          toast({
            title: 'Cobranca em andamento',
            description: 'Voltando a acompanhar a cobranca que ja foi para a maquininha.',
          })
        }
        await carregar(preselectedTerminal)
      })()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Depois de mandar a cobrança, a tela consulta até o cliente passar o cartão.
  // O webhook é quem dá a baixa; isso aqui é para o operador ver acontecendo.
  useEffect(() => {
    if (!cobranca) return
    // Sem nenhum identificador não há o que consultar: não adianta ficar batendo.
    if (!cobranca.rec && !cobranca.mpOrderId) {
      mostrarErro(
        'A cobrança foi para a máquina mas não consegui acompanhar o resultado aqui. Confira na tela da maquininha.',
      )
      return
    }
    let vivo = true
    let tentativas = 0
    let falhasSeguidas = 0
    const timer = setInterval(async () => {
      tentativas += 1
      if (!vivo) return
      if (tentativas > 40) {
        // ~3 minutos: desiste e libera, senão a máquina fica presa
        clearInterval(timer)
        setCobranca(null)
        mostrarErro(
          'A maquininha não respondeu em 3 minutos. A máquina foi liberada — tente de novo.',
        )
        toast({
          title: 'Sem resposta da maquininha',
          description: 'A máquina foi liberada. Tente de novo se precisar.',
        })
        void carregar()
        return
      }
      try {
        const r = await mpConsultar(cobranca.rec, cobranca.mpOrderId)
        if (!vivo) return
        if (!r.ok) {
          // Consulta recusada: não é "ainda não pagou", é "não consigo ver".
          // Insistir por 3 minutos foi o que travou a tela do Rafael em 15/12.
          falhasSeguidas += 1
          if (falhasSeguidas >= 2) {
            clearInterval(timer)
            setCobranca(null)
            mostrarErro(
              'Não consegui confirmar o resultado da cobrança pelo CRM. Se o cliente pagou, confirme na tela da máquina.',
            )
            await carregar()
          }
          return
        }
        falhasSeguidas = 0
        if (r.status && r.status !== cobranca.status) {
          setCobranca({ rec: cobranca.rec, mpOrderId: cobranca.mpOrderId, status: r.status })
        }
        if (r.pago) {
          clearInterval(timer)
          toast({ title: 'Pagamento aprovado', description: 'A maquininha autorizou.' })
          setCobranca(null)
          await carregar()
          onPago?.()
          onClose()
        }
        // estados finais de falha do Mercado Pago
        if (
          r.status === 'canceled' ||
          r.status === 'cancelled' ||
          r.status === 'failed' ||
          r.status === 'expired' ||
          r.status === 'rejected'
        ) {
          clearInterval(timer)
          setCobranca(null)
          mostrarErro(
            'A maquininha informou que a cobrança não foi concluída (' +
              r.status +
              '). Nada foi cobrado do cliente.',
          )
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
      mostrarErro(e?.message || String(e))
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
        mostrarErro(res.error || 'Não consegui reservar a maquininha.')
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
        mostrarErro(c.error || 'A maquininha recusou a cobrança.')
        await mpLiberarTerminal(t.id)
        await carregar()
        return
      }
      setCobranca({
        rec: c.mp_order_rec || '',
        mpOrderId: c.mp_order_id || '',
        status: c.status || 'created',
      })
      await carregar()
      toast({
        title: 'Cobrança enviada',
        description: formatCurrency(amount) + ' — olhe a tela da maquininha.',
      })
    } catch (e: any) {
      // Mensagem útil em vez de silêncio: diz o status HTTP quando existe, e o
      // que fazer quando é falta de permissão (401/403), que é o caso mais
      // comum de "cliquei e nada aconteceu".
      const status = Number(e?.status || e?.statusCode || 0)
      let msg = String(e?.message || '').trim()
      if (!msg || msg === 'Failed to fetch' || msg === 'Load failed') {
        msg =
          status === 401 || status === 403
            ? 'Sua sessão expirou ou você não tem permissão para cobrar. Saia e entre de novo no CRM e tente outra vez.'
            : 'Não consegui falar com o servidor do CRM. Verifique a internet e tente de novo.'
      }
      if (status) msg = msg + ' (HTTP ' + status + ')'
      mostrarErro(msg)
    } finally {
      setEnviando(false)
    }
  }

  const cancelar = async () => {
    if (!cobranca) return
    try {
      if (cobranca.rec) {
        const r = await mpCancelar(cobranca.rec)
        toast({ title: 'Cobrança cancelada', description: r.message })
      }
    } catch (_) {
      /* segue para liberar a tela */
    }
    setCobranca(null)
    await carregar()
  }

  if (!open) return null

  const selecionada = terminais.find((t) => t.id === escolhido)
  const rotuloForma =
    method === 'debito'
      ? 'Débito'
      : method === 'credito'
        ? 'Crédito 1x'
        : method === 'credito_parcelado'
          ? 'Crédito ' + (installments || 1) + 'x'
          : ''

  return (
    // ─────────────────────────────────────────────────────────────────────
    // POR QUE O CLIQUE NAO FUNCIONAVA (defeito real, 28/12)
    //
    // O dono relatou: "a tela fica por cima mas clico na de baixo". Exato:
    // quando o modal de FATURAR (Radix/shadcn) esta aberto, o Radix liga
    // `pointer-events: none` no <body> para isolar o modal dele. Este dialogo
    // NAO usa Radix — e um <div> solto (sem DialogPortal), renderizado dentro
    // do <body>. Resultado: ele aparece por cima por causa do zIndex, mas TODO
    // clique nele e ignorado pelo navegador, porque o `pointer-events: none` do
    // body vence. O clique atravessa e cai no modal de baixo — foi o que ele viu.
    //
    // CORRECAO: `pointerEvents: 'auto'` explicito. Reativa os eventos so nesta
    // subtree, mesmo com o body desativado pelo Radix. Vale tambem para o botao
    // "Enviar", que so funcionava depois de fechar o faturamento.
    // ─────────────────────────────────────────────────────────────────────
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/60 p-4"
      style={{ zIndex, pointerEvents: 'auto' }}
    >
      <div className="w-full max-w-lg rounded-lg bg-white p-5 shadow-xl dark:bg-slate-900">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Cobrar na maquininha</h2>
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
          {rotuloForma ? (
            <span className="ml-2 text-xs text-slate-500">({rotuloForma})</span>
          ) : null}
        </p>

        {configurado === false && (
          <div className="mb-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Falta o <strong>Access Token do Mercado Pago</strong> em Configurações. Sem ele a
            cobrança não chega na máquina.
          </div>
        )}

        {erro && (
          <div className="mb-3 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
            <strong>Não deu para cobrar:</strong> {erro}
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
            {selecionada && confirmado ? (
              /* PRONTO PARA COBRAR: a máquina já está escolhida. O botão de
                 enviar fica à vista, sem precisar escolher de novo. */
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
                  <Button
                    variant="outline"
                    onClick={() => {
                      setConfirmado(false)
                      setEscolhido('')
                    }}
                    disabled={enviando}
                  >
                    Trocar
                  </Button>
                </div>
                <p className="mt-2 text-[11px] text-slate-600">
                  Ao enviar, o valor aparece na tela da máquina. O cliente passa o cartão e o CRM
                  recebe a confirmação sozinho.
                </p>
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
                        onClick={() => {
                          setEscolhido(t.id)
                          setConfirmado(true)
                        }}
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
