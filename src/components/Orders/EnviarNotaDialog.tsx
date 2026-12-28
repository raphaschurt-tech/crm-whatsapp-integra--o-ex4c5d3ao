import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'

// Envio da nota ao cliente — WhatsApp, e-mail e boleto.
//
// PEDIDO DO RAPHAEL (27 e 28/12): "ao emitir nota abra opção de enviar por
// WhatsApp e e-mail, e também se for boleto". Ele faturou o PED-0013 em dinheiro
// e não veio tela nenhuma — porque ela não existia.
//
// O QUE ESTA TELA NÃO FAZ: não emite, não assina, não fala com a SEFAZ. A nota
// já foi autorizada pelo worker; aqui só se entrega ao cliente.
//
// POR QUE O BOTÃO SÓ APARECE COM NOTA AUTORIZADA: mandar "segue a nota" sem
// nota autorizada é pior que não mandar. A tela consulta a fila fiscal e, se
// não houver nenhuma autorizada, explica em vez de oferecer o botão.
//
// O PDF DO DANFE AINDA NÃO TRAFEGA PARA O CRM — ele é gerado na VPS do worker.
// A tela avisa isso com todas as letras; não finge anexar um arquivo que não
// existe. Quando a rota de download entrar, é aqui que o anexo aparece.

interface Props {
  open: boolean
  onClose: () => void
  orderId: string
  orderCode: string
  /**
   * Camada do diálogo. Precisa ser MAIOR que o z-index do modal de Faturar
   * (shadcn usa z-50), porque no OrderList este componente é declarado antes
   * dele. Sem isso o diálogo abre atrás e o clique cai na tela de baixo —
   * relatado pelo dono em 27/12.
   */
  zIndex?: number
}

type Nota = {
  id: string
  tipo: string
  numero: number
  serie: string
  status: string
  chave: string
  protocolo: string
  erro: string
  autorizada: boolean
}

type Dados = {
  os: string
  cliente: { nome: string; telefone: string; email: string; documento: string }
  notas: Nota[]
  autorizadas: number
  boletos: Array<{
    id: string
    valor: number
    vencimento: string
    status: string
    observacao: string
  }>
  pode_enviar: boolean
  canais: { whatsapp: boolean; email: boolean; boleto: boolean }
  aviso_pdf?: string
}

export function EnviarNotaDialog({ open, onClose, orderId, orderCode, zIndex = 130 }: Props) {
  const [dados, setDados] = useState<Dados | null>(null)
  const [carregando, setCarregando] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [erro, setErro] = useState('')

  const [querWhats, setQuerWhats] = useState(true)
  const [querEmail, setQuerEmail] = useState(true)
  const [querBoleto, setQuerBoleto] = useState(false)
  const [telefone, setTelefone] = useState('')
  const [email, setEmail] = useState('')

  async function carregar() {
    setCarregando(true)
    // Recarga NÃO limpa o erro: em 27/12 o `setErro('')` no começo apagava a
    // mensagem recém-gravada e o usuário via o diálogo em silêncio.
    try {
      const r = await pb.send('/backend/v1/orders/nota-para-envio', {
        method: 'POST',
        body: { order_id: orderId },
      })
      if (r && r.ok) {
        setDados(r)
        setTelefone(r.cliente?.telefone || '')
        setEmail(r.cliente?.email || '')
        setQuerWhats(!!r.canais?.whatsapp)
        setQuerEmail(!!r.canais?.email)
        setQuerBoleto(false)
      } else {
        setErro(r?.error || 'Não consegui ler as notas desta OS.')
      }
    } catch (e: any) {
      setErro(e?.message || 'Falha ao consultar as notas desta OS.')
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => {
    if (open && orderId) {
      setErro('')
      setDados(null)
      carregar()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, orderId])

  async function enviar() {
    if (!querWhats && !querEmail && !querBoleto) {
      setErro('Escolha pelo menos um canal: WhatsApp, e-mail ou boleto.')
      return
    }
    setEnviando(true)
    setErro('')
    try {
      const r = await pb.send('/backend/v1/orders/enviar-nota', {
        method: 'POST',
        body: {
          order_id: orderId,
          whatsapp: querWhats,
          email: querEmail,
          boleto: querBoleto,
          phone: telefone,
          email_to: email,
        },
      })

      const partes: string[] = []
      if (r?.whatsapp?.enviado) partes.push('WhatsApp')
      if (r?.email?.enviado) partes.push('e-mail')
      if (partes.length > 0) {
        toast({
          title: 'Nota enviada',
          description: `${orderCode} — enviada por ${partes.join(' e ')}.`,
        })
      }

      const falhas: string[] = []
      if (querWhats && !r?.whatsapp?.enviado) {
        falhas.push('WhatsApp: ' + (r?.whatsapp?.erro || 'não enviou'))
      }
      if (querEmail && !r?.email?.enviado) {
        falhas.push('E-mail: ' + (r?.email?.erro || 'não enviou'))
      }

      if (falhas.length > 0) {
        setErro(falhas.join(' · '))
        toast({ title: 'Não enviou tudo', description: falhas.join(' · '), variant: 'destructive' })
      } else {
        onClose()
      }
    } catch (e: any) {
      const msg = e?.message || 'Falha ao enviar a nota.'
      setErro(msg)
      toast({ title: 'Erro ao enviar', description: msg, variant: 'destructive' })
    } finally {
      setEnviando(false)
    }
  }

  if (!open) return null

  const autorizadas = dados?.notas?.filter((n) => n.autorizada) || []
  const rejeitadas = dados?.notas?.filter((n) => !n.autorizada && n.status === 'rejeitada') || []

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/50 p-4"
      style={{ zIndex }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !enviando) onClose()
      }}
    >
      <div className="bg-white rounded-lg shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div className="p-5 border-b">
          <h2 className="text-lg font-semibold">Enviar nota da OS {orderCode}</h2>
          <p className="text-sm text-muted-foreground">
            A nota já está autorizada. Escolha por onde mandar para o cliente.
          </p>
        </div>

        <div className="p-5 space-y-4">
          {carregando && <p className="text-sm text-muted-foreground">Consultando as notas…</p>}

          {erro && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
              {erro}
            </div>
          )}

          {dados && (
            <>
              {/* -------- as notas -------- */}
              <div className="space-y-2">
                <p className="text-sm font-medium">Notas desta OS</p>
                {autorizadas.length === 0 && (
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                    Nenhuma nota autorizada nesta OS. Não há o que enviar — confira a fila fiscal
                    antes.
                  </div>
                )}
                {autorizadas.map((n) => (
                  <div key={n.id} className="rounded-md border p-3 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">
                        {n.tipo === 'nfe' ? 'NF-e' : 'NFS-e'} nº {n.numero}/{n.serie}
                      </span>
                      <span className="text-xs rounded bg-green-100 text-green-800 px-2 py-0.5">
                        autorizada
                      </span>
                    </div>
                    {n.chave && (
                      <p className="mt-1 text-xs text-muted-foreground break-all">
                        Chave: {n.chave}
                      </p>
                    )}
                  </div>
                ))}
                {rejeitadas.map((n) => (
                  <div key={n.id} className="rounded-md border border-red-200 p-3 text-sm">
                    <span className="font-medium">
                      {n.tipo === 'nfe' ? 'NF-e' : 'NFS-e'} nº {n.numero}/{n.serie}
                    </span>
                    <span className="ml-2 text-xs rounded bg-red-100 text-red-800 px-2 py-0.5">
                      rejeitada
                    </span>
                    {n.erro && <p className="mt-1 text-xs text-red-700">{n.erro}</p>}
                  </div>
                ))}
              </div>

              {/* -------- canais -------- */}
              {dados.pode_enviar && (
                <div className="space-y-3">
                  <p className="text-sm font-medium">Enviar por</p>

                  <label className="flex items-start gap-3 rounded-md border p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={querWhats}
                      disabled={!dados.canais.whatsapp}
                      onChange={(e) => setQuerWhats(e.target.checked)}
                    />
                    <div className="flex-1">
                      <div className="text-sm font-medium">WhatsApp</div>
                      {dados.canais.whatsapp ? (
                        <Input
                          className="mt-1 h-8 text-sm"
                          value={telefone}
                          onChange={(e) => setTelefone(e.target.value)}
                          placeholder="telefone com DDD"
                        />
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Este cliente não tem telefone cadastrado.
                        </p>
                      )}
                    </div>
                  </label>

                  <label className="flex items-start gap-3 rounded-md border p-3 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={querEmail}
                      disabled={!dados.canais.email}
                      onChange={(e) => setQuerEmail(e.target.checked)}
                    />
                    <div className="flex-1">
                      <div className="text-sm font-medium">E-mail</div>
                      {dados.canais.email ? (
                        <Input
                          className="mt-1 h-8 text-sm"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="e-mail do cliente"
                        />
                      ) : (
                        <p className="text-xs text-muted-foreground">
                          Este cliente não tem e-mail cadastrado.
                        </p>
                      )}
                    </div>
                  </label>

                  {dados.canais.boleto && (
                    <label className="flex items-start gap-3 rounded-md border p-3 cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={querBoleto}
                        onChange={(e) => setQuerBoleto(e.target.checked)}
                      />
                      <div className="flex-1">
                        <div className="text-sm font-medium">Incluir boleto</div>
                        {dados.boletos.map((b) => (
                          <p key={b.id} className="text-xs text-muted-foreground">
                            R$ {b.valor.toFixed(2).replace('.', ',')} — vence {b.vencimento}
                          </p>
                        ))}
                      </div>
                    </label>
                  )}
                </div>
              )}

              {dados.aviso_pdf && (
                <p className="text-xs text-muted-foreground border-t pt-3">{dados.aviso_pdf}</p>
              )}
            </>
          )}
        </div>

        <div className="p-5 border-t flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={enviando}>
            Fechar
          </Button>
          <Button onClick={enviar} disabled={enviando || carregando || !dados?.pode_enviar}>
            {enviando ? 'Enviando…' : 'Enviar'}
          </Button>
        </div>
      </div>
    </div>
  )
}
