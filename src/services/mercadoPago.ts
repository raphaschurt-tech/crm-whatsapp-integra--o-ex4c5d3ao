import pb from '@/lib/pocketbase/client'

/** Maquininha, do jeito que a tela precisa ver. */
export interface MpTerminal {
  id: string
  name: string
  terminal_id: string
  serial: string
  pos_id: string
  operating_mode: string
  active: boolean
  in_use: boolean
  in_use_by_name: string
  in_use_since: string
  in_use_order_id: string
  last_status: string
}

export interface MpStatus {
  ok: boolean
  configurado: boolean
  sandbox: boolean
  store_id: string
  terminais_total: number
  terminais_livres: number
  mensagem: string
}

export interface MpCobranca {
  ok: boolean
  mp_order_id?: string
  mp_order_rec?: string
  status?: string
  amount?: number
  terminal?: string
  message?: string
  error?: string
  precisa_configurar?: boolean
  precisa_pdv?: boolean
}

const post = async <T>(rota: string, body: Record<string, unknown> = {}): Promise<T> => {
  return (await pb.send(rota, { method: 'POST', body })) as T
}

/** O que está configurado e quantas máquinas estão livres. */
export const mpStatus = () => pb.send<MpStatus>('/backend/v1/mp/status', { method: 'GET' })

/** Lista as maquininhas. Já libera as que passaram de 30 min presas. */
export const mpTerminais = async (): Promise<MpTerminal[]> => {
  const r = await pb.send<{ ok: boolean; terminais: MpTerminal[] }>('/backend/v1/mp/terminais', {
    method: 'GET',
  })
  return r.terminais || []
}

/** Importa as máquinas do painel do Mercado Pago. */
export const mpSincronizarTerminais = () =>
  post<{ ok: boolean; importados: number; atualizados: number; message: string }>(
    '/backend/v1/mp/terminais/sync',
  )

/** Operador pega a máquina. Falha se já estiver em uso. */
export const mpReservarTerminal = (terminal: string) =>
  post<{ ok: boolean; error?: string; em_uso_por?: string; precisa_pdv?: boolean }>(
    '/backend/v1/mp/terminais/reservar',
    { terminal },
  )

/** Devolve a máquina. */
export const mpLiberarTerminal = (terminal: string) =>
  post<{ ok: boolean; error?: string }>('/backend/v1/mp/terminais/liberar', { terminal })

/** Manda a cobrança para a tela da maquininha. */
export const mpCobrar = (params: {
  order_id: string
  terminal: string
  amount: number
  method?: string
  installments?: number
}) => post<MpCobranca>('/backend/v1/mp/cobrar', params as unknown as Record<string, unknown>)

/**
 * Consulta se já pagou (para a tela que fica esperando).
 *
 * Aceita o registro local (`mp_order_rec`) OU o id do Mercado Pago
 * (`mp_order_id`). Antes só o registro valia: quando a gravação dele falhava, a
 * tela consultava vazio e recebia 400 a cada 4s por três minutos, mesmo com o
 * pagamento já feito (visto em 15/12).
 */
export const mpConsultar = (mp_order_rec: string, mp_order_id?: string) =>
  post<{ ok: boolean; status: string; pago: boolean; error?: string }>('/backend/v1/mp/consultar', {
    mp_order_rec,
    mp_order_id: mp_order_id || '',
  })

/** Cancela e libera a máquina. */
export const mpCancelar = (mp_order_rec: string) =>
  post<{ ok: boolean; message: string; cancelado_no_mercadopago: boolean }>(
    '/backend/v1/mp/cancelar',
    { mp_order_rec },
  )
