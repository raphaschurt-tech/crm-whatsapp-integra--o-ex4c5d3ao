/**
 * Mecanismo de sessão: renovação automática periódica do token + interceptador global de 401.
 *
 * Diagnóstico (rodada anterior): o AuthProvider só renovava o token no carregamento da
 * página; com a aba aberta por horas o token vencia no meio do uso e as chamadas falhavam
 * em silêncio (ex.: "Finalizar e dar entrada" da conferência de nota não gravava nada).
 *
 * O que este módulo faz (e NADA além disso):
 * 1. Enquanto a aba estiver aberta e houver sessão válida, renova o token periodicamente
 *    (a cada 10 min) antes de vencer. Falha de rede/rate limit NÃO desloga: tenta de novo
 *    com backoff (30s → 60s → 120s → …, teto 5 min).
 * 2. Intercepta qualquer chamada do cliente PocketBase (tudo passa por pb.send) que retorne
 *    401: tenta renovar o token UMA vez e repete a chamada original. Só desloga se a
 *    renovação falhar de verdade (token expirado/inválido), e nesse caso avisa na tela
 *    ("Sessão expirada") antes do redirecionamento para /login.
 */
import pb from '@/lib/pocketbase/client'
import { toast } from '@/hooks/use-toast'

const KEEP_ALIVE_INTERVAL_MS = 10 * 60 * 1000 // renova a cada 10 minutos
const BACKOFF_BASE_MS = 30 * 1000
const BACKOFF_MAX_MS = 5 * 60 * 1000

let installed = false
let keepAliveStarted = false
let keepAliveTimer: ReturnType<typeof setTimeout> | null = null
let refreshPromise: Promise<void> | null = null
let lastSuccessfulRefreshAt = 0
let consecutiveTransientFailures = 0
let expiryHandled = false

type SendFn = (path: string, options?: Record<string, unknown>) => Promise<unknown>

function getErrorStatus(err: unknown): number {
  const e = err as { status?: number; response?: { status?: number } } | null
  return e?.status ?? e?.response?.status ?? 0
}

function is401(err: unknown): boolean {
  return getErrorStatus(err) === 401
}

/** Endpoints de autenticação não passam pelo retry/refresh (login, refresh em si, etc.) */
function isAuthEndpoint(path: string): boolean {
  return path.includes('/auth-')
}

/**
 * Renova o token UMA vez por vez (single-flight): chamadas concorrentes que tomaram 401
 * aguardam a mesma promessa e só então repetem a chamada original.
 */
export function refreshSession(): Promise<void> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        await pb.collection('users').authRefresh()
        lastSuccessfulRefreshAt = Date.now()
        consecutiveTransientFailures = 0
        console.log('[SESSAO] Token renovado automaticamente')
      } finally {
        refreshPromise = null
      }
    })()
  }
  return refreshPromise
}

/** Sessão definitivamente morta: avisa na tela e redireciona para /login. */
function handleExpiredSession(): void {
  if (expiryHandled) return
  expiryHandled = true
  pb.authStore.clear()
  console.warn('[SESSAO] Sessão expirada — avisando o usuário e indo para /login')
  try {
    toast({
      title: 'Sessão expirada',
      description: 'Sua sessão venceu. Faça login novamente para continuar.',
      variant: 'destructive',
    })
  } catch {
    /* Toaster fora da árvore não deve quebrar o logout */
  }
  if (!window.location.pathname.startsWith('/login')) {
    // Pequena pausa para o toast ficar visível; o clear() acima já leva o
    // ProtectedRoute para /login via roteador (navegação interna, sem recarga).
    setTimeout(() => {
      if (!window.location.pathname.startsWith('/login')) {
        window.location.assign('/login?expired=1')
      }
    }, 1500)
  }
}

function isDefinitiveAuthFailure(err: unknown): boolean {
  const status = getErrorStatus(err)
  return status === 400 || status === 401 || status === 403
}

/**
 * Instala o interceptador 401 (idempotente). Todas as chamadas do SDK passam por pb.send,
 * inclusive os CRUDs de coleção — cobre o app inteiro sem tocar em nenhum serviço.
 */
function install401Interceptor(): void {
  if (installed) return
  installed = true

  const originalSend = pb.send.bind(pb) as SendFn

  const interceptingSend = async function <T>(
    this: unknown,
    path: string,
    options?: Record<string, unknown>,
  ): Promise<T> {
    try {
      return (await originalSend(path, options)) as T
    } catch (err) {
      // Só trata 401 em chamadas de dados, com sessão presente, e sem recursão
      // no próprio auth-refresh (que passa por aqui também).
      if (
        !is401(err) ||
        isAuthEndpoint(path) ||
        !pb.authStore.isValid ||
        (refreshPromise && options?.__retryAfterRefresh)
      ) {
        throw err
      }

      console.warn('[SESSAO] 401 recebido em', path, '— tentando renovar o token e repetir')
      try {
        await refreshSession()
      } catch (refreshErr) {
        // Falha transitória de rede na renovação: devolve o erro ORIGINAL (não desloga);
        // o keep-alive com backoff tentará renovar logo em seguida.
        if (!isDefinitiveAuthFailure(refreshErr)) {
          console.warn(
            '[SESSAO] Renovação falhou por erro transitório; mantendo sessão local:',
            refreshErr,
          )
          throw err
        }
        // Renovação recusada pelo servidor (token expirado/inválido): sessão acabou.
        handleExpiredSession()
        throw err
      }

      // Renovou com sucesso: repete a chamada original uma única vez.
      // (Se ainda der 401, é problema real de permissão/registro, não de sessão.)
      return (await originalSend(path, { ...options, __retryAfterRefresh: true })) as T
    }
  }

  pb.send = interceptingSend as typeof pb.send
}

/** Loop de renovação periódica: setTimeout encadeado (nunca sobrepõe ticks). */
function scheduleNextTick(delayMs: number): void {
  if (keepAliveTimer) clearTimeout(keepAliveTimer)
  keepAliveTimer = setTimeout(keepAliveTick, delayMs)
}

async function keepAliveTick(): Promise<void> {
  keepAliveTimer = null
  try {
    if (pb.authStore.isValid && !document.hidden) {
      // Aba em segundo plano: deixa para renovar quando o usuário voltar
      // (listener de visibilitychange abaixo), poupando bateria/rede.
      try {
        await refreshSession()
      } catch (err) {
        if (isDefinitiveAuthFailure(err)) {
          handleExpiredSession()
        } else {
          consecutiveTransientFailures += 1
          console.warn(
            `[SESSAO] Renovação periódica falhou (tentativa ${consecutiveTransientFailures}); tentando de novo com backoff:`,
            err,
          )
        }
      }
    }
  } finally {
    const failed = consecutiveTransientFailures > 0
    const backoff = Math.min(
      BACKOFF_BASE_MS * 2 ** (consecutiveTransientFailures - 1),
      BACKOFF_MAX_MS,
    )
    scheduleNextTick(failed ? backoff : KEEP_ALIVE_INTERVAL_MS)
  }
}

function onVisibilityChange(): void {
  if (document.visibilityState !== 'visible') return
  if (!pb.authStore.isValid) return
  const staleFor = Date.now() - lastSuccessfulRefreshAt
  if (staleFor >= KEEP_ALIVE_INTERVAL_MS) {
    // Voltou para a aba depois de um tempo: renova imediatamente antes da próxima ação.
    refreshSession().catch((err) => {
      if (isDefinitiveAuthFailure(err)) {
        handleExpiredSession()
      } else {
        console.warn('[SESSAO] Renovação ao voltar para a aba falhou (transitório):', err)
      }
    })
  }
}

/** Ponto de entrada único: interceptador + keep-alive. Idempotente. */
export function setupSessionManagement(): void {
  install401Interceptor()

  if (!keepAliveStarted) {
    keepAliveStarted = true
    lastSuccessfulRefreshAt = Date.now()
    scheduleNextTick(KEEP_ALIVE_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  // Novo login (ou logout explícito) rearma o aviso de expiração.
  pb.authStore.onChange((token) => {
    if (token) expiryHandled = false
  })
}
