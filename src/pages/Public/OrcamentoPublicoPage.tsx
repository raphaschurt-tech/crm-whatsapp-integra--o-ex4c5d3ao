import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { CheckCircle2, XCircle, Clock, Copy, Check, AlertCircle, Loader2 } from 'lucide-react'
import logoImg from '@/assets/logo-rpa-auto-parts-01-definitivo-correto-1d75c.png'
import pb from '@/lib/pocketbase/client'

type ItemOrcamento = {
  tipo: string
  nome: string
  nome_completo: string
  sku: string
  quantidade: number
  unitario: number
  total: number
}

type Orcamento = {
  numero: string
  cliente: string
  total: number
  subtotal: number
  desconto: number
  observacao: string
  status: string
  aprovado: boolean
  pago: boolean
  recusado: boolean
  define_later: boolean
  forma_escolhida: string
  parcelas: number
}

type ParcelaCartao = { vezes: number; sem_juros: boolean }
type BoletoOpcao = { rotulo: string; prazos: number[] }

function brl(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

export default function OrcamentoPublicoPage() {
  const { token } = useParams<{ token: string }>()
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState('')
  const [orc, setOrc] = useState<Orcamento | null>(null)
  const [itens, setItens] = useState<ItemOrcamento[]>([])
  const [formas, setFormas] = useState<string[]>([])
  const [parcelasCartao, setParcelasCartao] = useState<ParcelaCartao[]>([])
  const [semJurosAte, setSemJurosAte] = useState(3)
  const [boletoPermitido, setBoletoPermitido] = useState(false)
  const [boletoOpcoes, setBoletoOpcoes] = useState<BoletoOpcao[]>([])

  const [forma, setForma] = useState('')
  const [parcelas, setParcelas] = useState(1)
  const [boletoEscolhido, setBoletoEscolhido] = useState(0)
  const [definirDepois, setDefinirDepois] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [resultado, setResultado] = useState<{ tipo: 'ok' | 'recusa'; msg: string } | null>(null)
  const [copiado, setCopiado] = useState(false)
  const [confirmandoRecusa, setConfirmandoRecusa] = useState(false)
  const [motivoRecusa, setMotivoRecusa] = useState('')
  const [verDetalhe, setVerDetalhe] = useState<string | null>(null)

  useEffect(() => {
    if (!token) return
    fetch(`${pb.baseUrl}/backend/v1/quotes/public/ler/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
      .then((r) => r.json())
      .then((d) => {
        if (!d.ok) {
          setErro(d.error || 'Nao conseguimos abrir este orcamento.')
          return
        }
        setOrc(d.orcamento)
        setItens(d.itens || [])
        setFormas(d.formas_pagamento || [])
        setParcelasCartao(d.parcelas_cartao || [])
        if (d.sem_juros_ate) setSemJurosAte(d.sem_juros_ate)
        setBoletoPermitido(Boolean(d.boleto_permitido))
        setBoletoOpcoes(d.boleto_opcoes || [])
        if (d.orcamento && d.orcamento.forma_escolhida) setForma(d.orcamento.forma_escolhida)
        if (d.orcamento && d.orcamento.parcelas > 1) setParcelas(d.orcamento.parcelas)
      })
      .catch(() => setErro('Falha de conexao. Tente de novo em instantes.'))
      .finally(() => setCarregando(false))
  }, [token])

  const enviar = async (acao: 'aprovar' | 'recusar') => {
    if (acao === 'aprovar' && !definirDepois && !forma) {
      setErro('Escolha como voce vai pagar, ou toque em decidir depois.')
      return
    }
    setEnviando(true)
    setErro('')
    try {
      // boleto manda os prazos da faixa escolhida; o resto manda a parcela
      const prazosBoleto =
        forma === 'boleto' && boletoOpcoes[boletoEscolhido]
          ? boletoOpcoes[boletoEscolhido].prazos
          : []
      const r = await fetch(`${pb.baseUrl}/backend/v1/quotes/aprovar/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          acao,
          forma_pagamento: forma,
          parcelas,
          definir_depois: definirDepois,
          motivo: motivoRecusa,
          boleto_prazos: prazosBoleto,
        }),
      })
      const d = await r.json()
      if (!d.ok) {
        setErro(d.error || 'Nao foi possivel registrar. Tente de novo.')
        return
      }
      if (acao === 'aprovar') {
        setResultado({
          tipo: 'ok',
          msg: d.os
            ? `Aprovado! O servico ja foi liberado na RPA (OS ${d.os}).`
            : 'Aprovado! A RPA ja foi avisada e vai dar sequencia.',
        })
      } else {
        setResultado({ tipo: 'recusa', msg: 'Registramos. Obrigado por avisar.' })
      }
    } catch {
      setErro('Falha de conexao. Tente de novo.')
    } finally {
      setEnviando(false)
    }
  }

  const copiar = () => {
    navigator.clipboard.writeText((orc && orc.numero) || '')
    setCopiado(true)
    setTimeout(() => setCopiado(false), 1500)
  }

  if (carregando) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-emerald-600" />
      </div>
    )
  }

  if (erro && !orc) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-5">
        <div className="bg-white rounded-2xl border p-6 max-w-sm text-center">
          <AlertCircle className="h-12 w-12 text-red-500 mx-auto mb-3" />
          <p className="text-sm text-slate-700">{erro}</p>
        </div>
      </div>
    )
  }

  const parcelasVisiveis =
    parcelasCartao.length > 0 ? parcelasCartao : [{ vezes: 1, sem_juros: true }]

  return (
    <div className="min-h-screen bg-slate-100 pb-10">
      {/* cabeçalho: logo maior, como ele pediu */}
      <div className="bg-white border-b">
        <div className="max-w-lg mx-auto px-4 py-6 flex flex-col items-center gap-2">
          <img src={logoImg} alt="RPA" className="h-28 sm:h-32 w-auto object-contain" />
          <p className="text-xs text-slate-500 font-medium">Orcamento para aprovacao</p>
        </div>
      </div>

      <div className="max-w-lg mx-auto px-4 pt-4 space-y-4">
        {resultado && (
          <div
            className={`rounded-2xl p-5 text-center ${
              resultado.tipo === 'ok'
                ? 'bg-emerald-50 border border-emerald-200'
                : 'bg-slate-50 border border-slate-200'
            }`}
          >
            {resultado.tipo === 'ok' ? (
              <CheckCircle2 className="h-14 w-14 text-emerald-600 mx-auto mb-2" />
            ) : (
              <XCircle className="h-14 w-14 text-slate-400 mx-auto mb-2" />
            )}
            <p className="text-base font-bold text-slate-800">{resultado.msg}</p>
          </div>
        )}

        {!resultado && orc && orc.pago && (
          <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-4 text-center">
            <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto mb-1" />
            <p className="text-sm font-semibold text-emerald-800">
              Este orcamento ja esta pago. Obrigado!
            </p>
          </div>
        )}

        {!resultado && !(orc && orc.pago) && orc && orc.recusado && (
          <div className="rounded-2xl bg-slate-50 border p-4 text-center">
            <p className="text-sm text-slate-700">
              Registramos que voce nao seguiu com este orcamento. Se mudar de ideia, fale com a RPA.
            </p>
          </div>
        )}

        <div className="bg-white rounded-2xl border p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] uppercase tracking-wide text-slate-400">Orcamento</p>
              <p className="text-lg font-extrabold text-slate-900">{orc && orc.numero}</p>
              {orc && orc.cliente && (
                <p className="text-xs text-slate-500 mt-0.5">Para: {orc.cliente}</p>
              )}
            </div>
            <button
              onClick={copiar}
              className="text-[11px] flex items-center gap-1 text-slate-500 border rounded-lg px-2 py-1"
            >
              {copiado ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copiado ? 'copiado' : 'copiar'}
            </button>
          </div>

          <div className="mt-4 divide-y divide-slate-100">
            {itens.map((it, i) => (
              <div key={i} className="py-3">
                <div className="flex justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-800 leading-snug">{it.nome}</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {it.quantidade} x {brl(it.unitario)}
                      {it.tipo === 'servico' ? ' - servico' : ''}
                    </p>
                    {it.nome_completo && it.nome_completo !== it.nome && (
                      <button
                        onClick={() =>
                          setVerDetalhe(verDetalhe === it.nome_completo ? null : it.nome_completo)
                        }
                        className="text-[10px] text-emerald-700 underline mt-0.5"
                      >
                        {verDetalhe === it.nome_completo ? 'ocultar detalhe' : 'ver detalhe'}
                      </button>
                    )}
                    {verDetalhe === it.nome_completo && (
                      <p className="text-[10px] text-slate-500 mt-1 leading-snug">
                        {it.nome_completo}
                      </p>
                    )}
                  </div>
                  <p className="text-sm font-bold text-slate-900 whitespace-nowrap">
                    {brl(it.total)}
                  </p>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-3 pt-3 border-t space-y-1">
            {orc && orc.desconto > 0 && (
              <div className="flex justify-between text-xs text-emerald-600">
                <span>Desconto</span>
                <span>- {brl(orc.desconto)}</span>
              </div>
            )}
            <div className="flex justify-between items-baseline">
              <span className="text-sm font-semibold text-slate-600">Total</span>
              <span className="text-2xl font-extrabold text-emerald-700">
                {brl((orc && orc.total) || 0)}
              </span>
            </div>
          </div>

          {orc && orc.observacao && (
            <div className="mt-3 bg-slate-50 rounded-xl p-3">
              <p className="text-[11px] uppercase text-slate-400 mb-1">Observacao</p>
              <p className="text-xs text-slate-700 whitespace-pre-line">{orc.observacao}</p>
            </div>
          )}
        </div>

        {!resultado && orc && !orc.pago && !orc.recusado && (
          <div className="bg-white rounded-2xl border p-4 space-y-4">
            {!orc.aprovado && (
              <>
                <div>
                  <p className="text-sm font-bold text-slate-800 mb-1">Como voce vai pagar?</p>
                  <p className="text-[11px] text-slate-500 mb-3">
                    Escolher agora ajuda a RPA a preparar tudo. Se preferir decidir depois, tudo
                    bem.
                  </p>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setForma('pix')
                        setDefinirDepois(false)
                      }}
                      disabled={definirDepois}
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                        forma === 'pix' && !definirDepois
                          ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200 text-slate-600'
                      } ${definirDepois ? 'opacity-40' : ''}`}
                    >
                      Pix
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForma('dinheiro')
                        setDefinirDepois(false)
                      }}
                      disabled={definirDepois}
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                        forma === 'dinheiro' && !definirDepois
                          ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200 text-slate-600'
                      } ${definirDepois ? 'opacity-40' : ''}`}
                    >
                      Dinheiro
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForma('debito')
                        setParcelas(1)
                        setDefinirDepois(false)
                      }}
                      disabled={definirDepois}
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                        forma === 'debito' && !definirDepois
                          ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200 text-slate-600'
                      } ${definirDepois ? 'opacity-40' : ''}`}
                    >
                      Debito
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForma('credito')
                        setParcelas(1)
                        setDefinirDepois(false)
                      }}
                      disabled={definirDepois}
                      className={`rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                        (forma === 'credito' || forma === 'credito_parcelado') && !definirDepois
                          ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                          : 'border-slate-200 text-slate-600'
                      } ${definirDepois ? 'opacity-40' : ''}`}
                    >
                      Cartao de credito
                    </button>
                    {boletoPermitido && (
                      <button
                        type="button"
                        onClick={() => {
                          setForma('boleto')
                          setDefinirDepois(false)
                        }}
                        disabled={definirDepois}
                        className={`rounded-xl border px-3 py-2.5 text-xs font-semibold col-span-2 ${
                          forma === 'boleto' && !definirDepois
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                            : 'border-slate-200 text-slate-600'
                        } ${definirDepois ? 'opacity-40' : ''}`}
                      >
                        Boleto
                      </button>
                    )}
                  </div>

                  {/* parcelas do cartao: ate 3x sem juros */}
                  {(forma === 'credito' || forma === 'credito_parcelado') && !definirDepois && (
                    <div className="mt-3">
                      <p className="text-[11px] text-slate-500 mb-1.5">Em quantas vezes?</p>
                      <div className="flex gap-2 flex-wrap">
                        {parcelasVisiveis.map((p) => (
                          <button
                            key={p.vezes}
                            type="button"
                            onClick={() => {
                              setForma(p.vezes === 1 ? 'credito' : 'credito_parcelado')
                              setParcelas(p.vezes)
                            }}
                            className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${
                              parcelas === p.vezes
                                ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                                : 'border-slate-200 text-slate-600'
                            }`}
                          >
                            {p.vezes}x
                            {p.sem_juros && p.vezes <= semJurosAte ? (
                              <span className="block text-[9px] font-normal text-emerald-600">
                                sem juros
                              </span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                      {parcelas > semJurosAte && (
                        <p className="text-[10px] text-amber-700 mt-1.5">
                          Acima de {semJurosAte}x incide o juros da maquininha.
                        </p>
                      )}
                    </div>
                  )}

                  {/* boleto: opcoes por faixa de valor */}
                  {forma === 'boleto' && !definirDepois && boletoPermitido && (
                    <div className="mt-3">
                      <p className="text-[11px] text-slate-500 mb-1.5">Vencimento</p>
                      <div className="flex gap-2 flex-wrap">
                        {boletoOpcoes.map((b, i) => (
                          <button
                            key={b.rotulo}
                            type="button"
                            onClick={() => setBoletoEscolhido(i)}
                            className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${
                              boletoEscolhido === i
                                ? 'border-emerald-500 bg-emerald-50 text-emerald-700'
                                : 'border-slate-200 text-slate-600'
                            }`}
                          >
                            {b.rotulo}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      const novo = !definirDepois
                      setDefinirDepois(novo)
                      if (novo) setForma('')
                    }}
                    className={`mt-3 w-full rounded-xl border px-3 py-2.5 text-xs font-semibold ${
                      definirDepois
                        ? 'border-amber-400 bg-amber-50 text-amber-800'
                        : 'border-slate-200 text-slate-600'
                    }`}
                  >
                    Ainda nao sei - decidir na retirada
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => enviar('aprovar')}
                  disabled={enviando || (!definirDepois && !forma)}
                  className="w-full rounded-xl bg-emerald-600 text-white font-bold py-3.5 text-sm disabled:opacity-40"
                >
                  {enviando ? 'Enviando...' : 'Aprovar orcamento'}
                </button>

                {!confirmandoRecusa ? (
                  <button
                    type="button"
                    onClick={() => setConfirmandoRecusa(true)}
                    className="w-full text-xs text-slate-500 py-1"
                  >
                    Nao vou seguir com este orcamento
                  </button>
                ) : (
                  <div className="border-t pt-3 space-y-2">
                    <p className="text-xs font-semibold text-slate-700">Quer deixar um motivo?</p>
                    <textarea
                      value={motivoRecusa}
                      onChange={(e) => setMotivoRecusa(e.target.value)}
                      rows={2}
                      placeholder="opcional"
                      className="w-full border rounded-xl p-2.5 text-xs"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => enviar('recusar')}
                        disabled={enviando}
                        className="flex-1 rounded-xl bg-slate-700 text-white text-xs font-bold py-2.5"
                      >
                        Confirmar recusa
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmandoRecusa(false)}
                        className="px-3 rounded-xl border text-xs text-slate-600"
                      >
                        Voltar
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {orc.aprovado && (
              <div className="text-center space-y-2">
                <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
                <p className="text-sm font-semibold text-slate-800">
                  Este orcamento ja foi aprovado.
                </p>
                <p className="text-xs text-slate-500">
                  {orc.define_later
                    ? 'A forma de pagamento fica para a retirada.'
                    : `Pagamento combinado: ${orc.forma_escolhida}${
                        orc.parcelas > 1 ? ` em ${orc.parcelas}x` : ''
                      }`}
                </p>
              </div>
            )}
          </div>
        )}

        {erro && orc && (
          <div className="rounded-xl bg-red-50 border border-red-200 p-3">
            <p className="text-xs text-red-700">{erro}</p>
          </div>
        )}

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-400 pt-2">
          <Clock className="h-3.5 w-3.5" />
          <span>RPA Auto Pecas - Seg a sex, 8h as 12h e 13h as 17h45</span>
        </div>
      </div>
    </div>
  )
}
