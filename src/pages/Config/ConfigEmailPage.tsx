import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { toast } from '@/hooks/use-toast'
import pb from '@/lib/pocketbase/client'

// Configuração do servidor de e-mail (SMTP) — RPA Auto Parts
//
// POR QUE ESTA TELA EXISTE (28/12):
// o CRM enviava e-mail pelo relay do Skip e NÃO conseguia anexar o PDF do DANFE:
// as três formas de anexo do mailer dão "Go struct conversion error ... io.Reader"
// (medido, não suposto). Então a nota ia sem o documento — que é justamente o que
// o dono cobrou.
//
// Com SMTP próprio (Gmail ou Hostinger), o anexo funciona. Esta tela é onde a
// senha é digitada: ela vai DIRETO para a configuração do backend e NUNCA volta
// (a rota devolve só `tem_senha: true/false`). O dono nunca escreve a senha no chat.
//
// A DIFERENÇA QUE JÁ CUSTOU UM ERRO (28/12):
// no GMAIL, com verificação em duas etapas, a senha do SMTP NÃO é a senha da
// conta — são 16 letras geradas em myaccount.google.com/apppasswords. O dono
// digitou a senha normal e o servidor respondeu "535 Authentication failed".
// A tela agora avisa isso antes, e o backend recusa senha de tamanho errado.
//
// SEGURANÇA: a rota exige admin. Quem tem a senha do SMTP desvia os e-mails da
// empresa, então isso não pode ficar ao alcance de qualquer usuário logado.

type Estado = {
  usa_smtp_proprio: boolean
  host: string
  port: number
  tls: boolean
  username: string
  tem_senha: boolean
  remetente: string
  nome_remetente: string
  provedor: string
  sugestao: { host: string; port: number; tls: boolean; limite: string }
  aviso: string
}

export function ConfigEmailPage() {
  const [carregando, setCarregando] = useState(true)
  const [salvando, setSalvando] = useState(false)
  const [testando, setTestando] = useState(false)
  const [erro, setErro] = useState('')
  const [estado, setEstado] = useState<Estado | null>(null)

  const [host, setHost] = useState('smtp.gmail.com')
  const [port, setPort] = useState('465')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [remetente, setRemetente] = useState('')
  const [nomeRemetente, setNomeRemetente] = useState('RPA Auto Parts')
  const [paraTeste, setParaTeste] = useState('')

  // O provedor decide a dica da senha: Gmail usa senha de aplicativo,
  // Hostinger usa a senha da caixa. Errar isso é o que dá "535 failed".
  const ehGmail = host.toLowerCase().indexOf('gmail') >= 0

  async function carregar() {
    setCarregando(true)
    try {
      const r = await pb.send('/backend/v1/config/smtp', { method: 'GET' })
      if (r && r.ok) {
        setEstado(r)
        setHost(r.host && r.host.indexOf('postfix-relay') === -1 ? r.host : r.sugestao.host)
        setPort(String(r.port || r.sugestao.port))
        setUsername(r.username || '')
        setRemetente(r.remetente || '')
        setNomeRemetente(r.nome_remetente || 'RPA Auto Parts')
        setParaTeste(r.remetente || '')
      } else {
        setErro(r?.error || 'Não consegui ler a configuração.')
      }
    } catch (e: any) {
      setErro(e?.message || 'Falha ao ler a configuração de e-mail.')
    } finally {
      setCarregando(false)
    }
  }

  useEffect(() => {
    carregar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function salvar() {
    setSalvando(true)
    setErro('')
    try {
      const r = await pb.send('/backend/v1/config/smtp', {
        method: 'POST',
        body: {
          host,
          port: Number(port),
          username,
          password: password || undefined, // vazio = mantém a guardada
          remetente,
          nome_remetente: nomeRemetente,
        },
      })
      if (r?.ok) {
        toast({ title: 'Configuração salva', description: r.msg })
        setPassword('') // some da memória do navegador
        await carregar()
      } else {
        setErro(r?.error || 'Não consegui salvar.')
        toast({ title: 'Não salvou', description: r?.error, variant: 'destructive' })
      }
    } catch (e: any) {
      const msg = e?.data?.error || e?.message || 'Falha ao salvar.'
      setErro(msg)
      toast({ title: 'Não salvou', description: msg, variant: 'destructive' })
    } finally {
      setSalvando(false)
    }
  }

  async function testar() {
    setTestando(true)
    setErro('')
    try {
      const r = await pb.send('/backend/v1/config/smtp/testar', {
        method: 'POST',
        body: { para: paraTeste },
      })
      if (r?.ok) {
        toast({ title: 'E-mail enviado', description: r.msg })
      } else {
        setErro(r?.erro || 'O envio falhou.')
        toast({ title: 'Envio falhou', description: r?.erro, variant: 'destructive' })
      }
    } catch (e: any) {
      const msg = e?.data?.error || e?.message || 'Falha no teste.'
      setErro(msg)
      toast({ title: 'Envio falhou', description: msg, variant: 'destructive' })
    } finally {
      setTestando(false)
    }
  }

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">E-mail da empresa</h1>
        <p className="text-sm text-muted-foreground">
          Servidor usado para enviar a nota ao cliente. Com SMTP próprio (Gmail ou Hostinger), o PDF
          do DANFE vai anexado.
        </p>
      </div>

      {erro && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          {erro}
        </div>
      )}

      {carregando && <p className="text-sm text-muted-foreground">Carregando…</p>}

      {estado && (
        <>
          <div
            className={
              estado.usa_smtp_proprio
                ? 'rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-900'
                : 'rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900'
            }
          >
            {estado.aviso}
          </div>

          <div className="space-y-4 rounded-lg border p-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Servidor (SMTP)</Label>
                <Input value={host} onChange={(e) => setHost(e.target.value)} />
                <p className="text-xs text-muted-foreground">
                  Gmail: smtp.gmail.com · Hostinger: smtp.hostinger.com
                </p>
              </div>
              <div className="space-y-1">
                <Label>Porta</Label>
                <Input value={port} onChange={(e) => setPort(e.target.value)} />
                <p className="text-xs text-muted-foreground">465 com SSL, ou 587 com TLS.</p>
              </div>
            </div>

            <div className="space-y-1">
              <Label>E-mail completo (é o login)</Label>
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={
                  ehGmail ? 'financeirorpa159@gmail.com' : 'financeiro@rpaautoparts.com.br'
                }
              />
              <p className="text-xs text-muted-foreground">
                O endereço inteiro, não só o nome antes do @. É o mesmo endereço do remetente.
              </p>
            </div>

            <div className="space-y-1">
              <Label>{ehGmail ? 'Senha de aplicativo do Google' : 'Senha do e-mail'}</Label>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  estado.tem_senha
                    ? '•••••••• (já guardada — deixe vazio para manter)'
                    : ehGmail
                      ? '16 letras, sem espaço'
                      : 'senha da caixa'
                }
                autoComplete="new-password"
              />
              {ehGmail ? (
                <p className="text-xs text-amber-800">
                  No Gmail com verificação em duas etapas, <b>não é a senha da conta</b>. São 16
                  letras geradas em myaccount.google.com/apppasswords. Cole as 16 — os espaços são
                  removidos.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  A senha da própria caixa de e-mail (não a do painel da Hostinger).
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Ela vai direto para o servidor e não volta para a tela. Nunca é escrita no WhatsApp
                nem no chat.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Remetente (aparece para o cliente)</Label>
                <Input
                  value={remetente}
                  onChange={(e) => setRemetente(e.target.value)}
                  placeholder={
                    ehGmail ? 'financeirorpa159@gmail.com' : 'financeiro@rpaautoparts.com.br'
                  }
                />
                <p className="text-xs text-muted-foreground">
                  Tem que ser igual ao login. O provedor recusa enviar de outro endereço.
                </p>
              </div>
              <div className="space-y-1">
                <Label>Nome do remetente</Label>
                <Input value={nomeRemetente} onChange={(e) => setNomeRemetente(e.target.value)} />
              </div>
            </div>

            <Button onClick={salvar} disabled={salvando}>
              {salvando ? 'Salvando…' : 'Salvar'}
            </Button>
          </div>

          <div className="space-y-3 rounded-lg border p-4">
            <p className="text-sm font-medium">Testar de verdade</p>
            <p className="text-xs text-muted-foreground">
              Envia um e-mail real para você conferir que o servidor responde.
            </p>
            <div className="flex gap-2">
              <Input
                value={paraTeste}
                onChange={(e) => setParaTeste(e.target.value)}
                placeholder="seu@email.com"
              />
              <Button variant="outline" onClick={testar} disabled={testando || !paraTeste}>
                {testando ? 'Enviando…' : 'Enviar teste'}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
