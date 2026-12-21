'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { supabase as sb } from '@/lib/supabase'

// Серверные ограничения (send_chat_message): 1..500 символов, не чаще 1/сек.
const MAX_LEN = 500
const MIN_GAP_MS = 1000
const HISTORY_LIMIT = 30
const ROOM_KEY = 'gameSessionId'

// Статусы канала: пока не прошли half-open/join — связи нет.
type Phase = 'connecting' | 'live' | 'down'

type ChatMsg = {
  id: string
  player_id: string | null
  session_id: string | null
  message: string
  created_at: string
  profiles?: { username?: string | null }
}

type Out = { ok: boolean; text: string; ms?: number }

const roomKey = (sid: string | null) => sid ?? '~global'

export default function FloatingChat() {
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<ChatMsg[]>([])
  const [text, setText] = useState('')
  const [unread, setUnread] = useState(0)
  const [myId, setMyId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  // «нет связи» живёт отдельно от error, чтобы не затирать ошибку отправки
  const [linkDown, setLinkDown] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [pos, setPos] = useState({ x: 20, y: 100 })
  const [size, setSize] = useState({ w: 320, h: 450 })

  const bottomRef = useRef<HTMLDivElement>(null)
  const openRef = useRef(false)
  // id нужны внутри realtime-колбэка — через ref, иначе будет замыкание
  const myIdRef = useRef<string | null>(null)
  // Растёт при смене комнаты — отсекает ответы запросов из прошлой комнаты
  const epochRef = useRef(0)
  const seenIds = useRef<Set<string>>(new Set())
  // Кэш имён: без него на каждое сообщение уходило 2 запроса (profiles + players)
  const names = useRef<Record<string, string>>({})
  const pending = useRef<Set<string>>(new Set())
  const sendingRef = useRef(false)
  // силач антифлуда
  const lastSentAt = useRef(0)
  const lastSentText = useRef({ text: '', at: 0 })
  const lastOut = useRef<Out | null>(null)
  const lastOutAt = useRef(0)

  useEffect(() => { openRef.current = open }, [open])
  useEffect(() => { myIdRef.current = myId }, [myId])

  // Читаем любые следы игрока: профиль биржи / игрок карты / аккаунт
  const detectId = useCallback((): string | null => {
    try {
      return localStorage.getItem('mapPlayerId')
        || localStorage.getItem('selectedPlayerId')
        || localStorage.getItem('profileId')
        || localStorage.getItem('marketProfileId')
        || localStorage.getItem('userId')
    } catch {
      return null
    }
  }, [])

  // Имена подтягиваем один раз на player_id и кэшируем
  const ensureNames = async (ids: string[]) => {
    const need = [...new Set(ids)].filter(id => id && !(id in names.current) && !pending.current.has(id))
    if (!need.length) return
    need.forEach(id => pending.current.add(id))
    try {
      const [{ data: profs }, { data: pls }] = await Promise.all([
        sb.from('profiles').select('id, username').in('id', need),
        sb.from('players').select('id, name').in('id', need),
      ])
      need.forEach(id => { names.current[id] = 'Король' })
      if (pls) (pls as any[]).forEach(p => { if (p?.id && p.name) names.current[p.id] = p.name })
      if (profs) (profs as any[]).forEach(p => { if (p?.id && p.username) names.current[p.id] = p.username })
    } finally {
      need.forEach(id => pending.current.delete(id))
    }
  }

  // Сверка по id, а не push — без дублей при перечитывании после реконнекта
  const mergeMsgs = (incoming: ChatMsg[]) => {
    if (!incoming.length) return
    setMsgs(cur => {
      const byId = new Map(cur.map(m => [m.id, m]))
      incoming.forEach(m => {
        if (!m?.id) return
        const prev = byId.get(m.id)
        // локальная запись может уже содержать имя — не теряем его
        byId.set(m.id, prev ? { ...m, profiles: m.profiles ?? prev.profiles } : m)
      })
      return [...byId.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    })
  }

  const loadHistory = useCallback(async () => {
    // ВАЖНО: нельзя делать select('*, profiles(username)') — между
    // chat_messages и profiles нет внешнего ключа, и такой запрос
    // падает с ошибкой, из-за чего чат оставался пустым.
    // Политика chat_read_room: session_id is null or is_member_of(session_id)
    const epoch = epochRef.current
    const sid = typeof window === 'undefined' ? null : localStorage.getItem(ROOM_KEY)

    let q = sb.from('chat_messages').select('*')
    // Без комнаты (чистая биржа) — общий канал биржевых профилей
    q = sid ? q.eq('session_id', sid) : q.is('session_id', null)
    const { data, error: err } = await q
      .order('created_at', { ascending: false })
      .limit(HISTORY_LIMIT)
    if (epoch !== epochRef.current) return
    if (err) {
      console.error('chat load error:', err)
      setError('не удалось загрузить чат')
      return
    }
    setError('')

    const rows = ((data ?? []) as any[]).reverse()
    rows.forEach(m => { if (m?.id) seenIds.current.add(m.id) })
    await ensureNames(rows.map(m => m.player_id).filter(Boolean))
    if (epoch !== epochRef.current) return

    setMsgs(rows.map(m => ({ ...m, profiles: { username: names.current[m.player_id] } })) as ChatMsg[])
  }, [])

  // ── Загрузка истории + realtime по своей комнате ────────────────────────────
  useEffect(() => {
    let ch: RealtimeChannel | null = null
    let disposed = false
    let retry: ReturnType<typeof setTimeout> | null = null
    let phase: Phase = 'connecting'

    const setPhase = (next: Phase) => {
      phase = next
      setLinkDown(next !== 'live')
    }

    const subscribe = () => {
      if (disposed) return
      const sid = localStorage.getItem(ROOM_KEY)
      // dataset не уникален — второй инстанс компонента молча ждал бы JOIN
      const name = `chat:${roomKey(sid)}:${Math.random().toString(36).slice(2, 10)}`
      const base = sb.channel(name)

      // Через параметры createChannel — API канала (on/postgresChanges) в v2 помечено deprecated
      const opt = sid
        ? {
            event: 'INSERT' as const,
            schema: 'public',
            table: 'chat_messages',
            // фильтр на сервере: чужие комнаты не тратят трафик
            filter: `session_id=eq.${sid}`,
          }
        : {
            event: 'INSERT' as const,
            schema: 'public',
            table: 'chat_messages',
            // session_id is null не выразить в postgres_changes-фильтре —
            // для общей комнаты фильтруем на клиенте ниже
          }

      ch = base
        .on('postgres_changes', opt, (payload: any) => {
          const newMsg = payload?.new as ChatMsg | undefined
          if (!newMsg?.id) return
          // Чат изолирован по комнатам: RLS отдаёт свою комнату + общий канал,
          // лишнее отсекаем здесь (для комнаты это делает ещё и filter)
          if ((newMsg.session_id ?? null) !== sid) return
          if (seenIds.current.has(newMsg.id)) return
          seenIds.current.add(newMsg.id)

          // Без догрузок: имя из кэша, при промахе — один фоновый запрос
          const pid = newMsg.player_id || ''
          const uname = names.current[pid] ?? 'Король'
          mergeMsgs([{ ...newMsg, profiles: { username: uname } }])
          if (pid && !(pid in names.current)) {
            ensureNames([pid]).then(() => {
              const fixed = names.current[pid]
              if (!fixed) return
              setMsgs(cur => cur.map(m => m.id === newMsg.id ? { ...m, profiles: { username: fixed } } : m))
            })
          }

          // Счётчик непрочитанных растёт только от ЧУЖИХ сообщений
          const mine = myIdRef.current && String(newMsg.player_id) === String(myIdRef.current)
          if (!openRef.current && !mine) setUnread(u => u + 1)
        })
        .subscribe((status: string) => {
          if (disposed) return
          switch (status) {
            case 'SUBSCRIBED': {
              if (phase === 'down') {
                // пока связи не было, сервер мог прислать больше, чем 30 последних
                void loadHistory()
              }
              setPhase('live')
              break
            }
            case 'CHANNEL_ERROR':
            case 'TIMED_OUT':
            case 'CLOSED': {
              setPhase('down')
              break
            }
          }
        })

      // Сокет мог умереть без CLOSED: сама библиотека НЕ поднимает каналы после
      // CHANNEL_ERROR/CLOSED. Раз в 15с пересобираем мёртвый канал (backoff по флагу
      // retry — не чаще раза в 15с).
      if (retry) { clearTimeout(retry); retry = null }
      retry = setTimeout(() => {
        retry = null
        if (disposed || phase === 'live') return
        setPhase('down')
        const dead = ch
        ch = null
        if (dead) sb.removeChannel(dead)
        subscribe()
      }, 15000)
    }

    const onOffline = () => setPhase('down')
    const onOnline = () => {
      // Сеть вернулась: сразу «восстановление», точный статус даст канал.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      setPhase('connecting')
    }
    const onVisible = () => {
      // вкладка вернулась из фона — канал мог умереть молча.
      // Если связи нет, плашку не снимаем (блокер #5: реконнект её не гасит).
      if (document.visibilityState === 'visible') onOnline()
    }

    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)

    setMyId(detectId())
    sb.auth.getUser().then(({ data }) => {
      if (!disposed && !detectId() && data?.user?.id) setMyId(data.user.id)
    }).catch(() => {})

    void loadHistory()
    subscribe()

    return () => {
      disposed = true
      if (retry) { clearTimeout(retry); retry = null }
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
      const dead = ch
      ch = null
      // removeChannel = unsubscribe + удаление из socket'а : нужно иначе утечка каналов
      if (dead) void sb.removeChannel(dead)
    }
  }, [loadHistory, detectId])

  useEffect(() => {
    if (open) {
      setUnread(0)
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [open, msgs])

  // Возвращает причину отказа или '' — код уведомления об ошибке
  const send = async (): Promise<Out> => {
    const raw = text
    const msgText = raw.trim()
    if (!msgText) return { ok: false, text: 'пустое сообщение' }
    if (msgText.length > MAX_LEN) return { ok: false, text: `сообщение: до ${MAX_LEN} символов` }
    if (sendingRef.current) return { ok: false, text: 'отправка уже идёт' }

    const myIdNow = myIdRef.current || detectId()
    if (!myIdNow) return { ok: false, text: 'не удалось определить игрока — зайдите в игру заново' }

    const now = Date.now()
    // тяжелый анти-флуд: сервер тоже режет 1/сек, но не тратим round-trip
    if (now - lastSentAt.current < MIN_GAP_MS) return { ok: false, text: 'слишком часто — подождите секунду' }
    if (msgText === lastSentText.current.text && now - lastSentText.current.at < MIN_GAP_MS) {
      return { ok: false, text: 'это сообщение уже отправлено' }
    }

    sendingRef.current = true
    setSending(true)
    setError('')
    lastSentAt.current = now
    lastSentText.current = { text: msgText, at: now }
    setText('') // Очищаем поле мгновенно

    try {
      // Сообщение пишет СЕРВЕР: он сам определяет автора и комнату, режет длину и частоту
      const { data: res, error: err } = await sb.rpc('send_chat_message', {
        p_text: msgText.slice(0, MAX_LEN),
        p_actor_id: myIdNow,
      })
      const failReason = (res as any)?.ok === false ? (res as any)?.reason : null
      const data = (res as any)?.message as ChatMsg | undefined

      if (err || failReason) {
        const msg =
          failReason === 'too_fast'   ? 'слишком часто — подождите секунду' :
          failReason === 'bad_length' ? `сообщение: от 1 до ${MAX_LEN} символов` :
          err && /function|schema cache/i.test(err.message) ? 'база не обновлена (supabase-b-complete.sql)' :
          'сообщение не отправилось'
        // Возвращаем текст, чтобы игрок не потерял сообщение
        setText(prev => (prev.trim() ? prev : raw))
        setError(msg)
        lastSentAt.current = 0 // неудачную попытку не считаем флудом
        lastSentText.current = { text: '', at: 0 }
        console.error('chat send error:', err || failReason)
        return { ok: false, text: msg }
      }

      if (data?.id) {
        // Показываем своё сообщение сразу, не дожидаясь realtime.
        // а отметка заставила бы realtime-эхо замолчать и сломала бы
        // подсчёт непрочитанных у второго зрителя того же аккаунта
        const own: ChatMsg = {
          ...data,
          profiles: { username: names.current[myIdNow] ?? 'Вы' },
        }
        mergeMsgs([own])
      }
      return { ok: true, text: '' }
    } catch (e) {
      console.error('chat send error:', e)
      setText(prev => (prev.trim() ? prev : raw))
      setError('сообщение не отправилось')
      lastSentAt.current = 0
      lastSentText.current = { text: '', at: 0 }
      return { ok: false, text: 'сообщение не отправилось' }
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  const sendError = (message: string) => {
    const now = Date.now()
    const out = lastOut.current
    // Не спамим плашкой/console, если то же самое повторяется чаще 1 раза в 2с
    if (out && !out.ok && out.text === message && now - lastOutAt.current < 2000) return
    lastOut.current = { ok: false, text: message }
    lastOutAt.current = now
    setError(message)
  }

  const handleSend = async () => {
    const res = await send()
    if (!res.ok) sendError(res.text)
  }

  // F-10: окно двигают и на телефоне (pointer-события вместо mouse) и не дают
  // утащить его за край экрана — раньше мышью можно было «потерять» чат.
  const clampPos = (p: { x: number; y: number }) => ({
    x: Math.max(0, Math.min(p.x, Math.max(0, window.innerWidth - 140))),
    y: Math.max(0, Math.min(p.y, Math.max(0, window.innerHeight - 60))),
  })

  const handleDrag = (e: React.PointerEvent) => {
    const startX = e.clientX - pos.x; const startY = e.clientY - pos.y
    const move = (me: PointerEvent) => setPos(clampPos({ x: me.clientX - startX, y: me.clientY - startY }))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const handleResize = (e: React.PointerEvent) => {
    e.stopPropagation()
    const startW = size.w; const startH = size.h
    const startX = e.clientX; const startY = e.clientY
    const move = (me: PointerEvent) => setSize({
      w: Math.min(Math.max(260, startW + (me.clientX - startX)), Math.max(260, window.innerWidth - pos.x - 8)),
      h: Math.min(Math.max(300, startH + (me.clientY - startY)), Math.max(300, window.innerHeight - pos.y - 8)),
    })
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const left = MAX_LEN - text.length

  return (
    <div className="fixed z-[9999]" style={{ left: pos.x, top: pos.y, transform: `scale(${zoom})`, transformOrigin: 'top left' }}>
      {open ? (
        <div className="relative bg-[#0f1216]/95 backdrop-blur-xl border border-white/10 rounded-[28px] shadow-2xl flex flex-col overflow-hidden"
             style={{ width: size.w, height: size.h }}>

          <div onPointerDown={handleDrag} style={{ touchAction: 'none' }}
               className="p-4 bg-white/5 border-b border-white/5 flex justify-between items-center cursor-move select-none">
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-black uppercase tracking-widest text-zinc-400 italic">Королевская связь</span>
              <input type="range" min="0.6" max="1.4" step="0.1" value={zoom} onChange={e => setZoom(parseFloat(e.target.value))}
                     className="w-12 h-1 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-yellow-500" />
            </div>
            <button onClick={() => setOpen(false)} className="text-zinc-500 hover:text-white transition-colors">✕</button>
          </div>

          {linkDown && (
            <div className="px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-[10px] font-bold text-amber-300 flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
              нет связи — сообщения придут после восстановления
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {msgs.map((m) => {
              const isMe = String(m.player_id) === String(myId)
              return (
                <div key={m.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  <span className="text-[9px] font-black text-zinc-500 uppercase mb-1 px-1">{m.profiles?.username || 'Король'}</span>
                  <div className={`px-4 py-2 rounded-2xl text-[13px] max-w-[85%] whitespace-pre-wrap break-words ${
                    isMe ? 'bg-yellow-500 text-black font-bold rounded-tr-none'
                         : 'bg-zinc-800 text-zinc-100 rounded-tl-none border border-white/5'
                  }`}>
                    {m.message}
                  </div>
                </div>
              )
            })}
            <div ref={bottomRef} />
          </div>

          <div className="p-3 bg-white/5 border-t border-white/5 flex gap-2 items-center">
            <input value={text}
                   onChange={e => setText(e.target.value.slice(0, MAX_LEN))}
                   onKeyDown={e => {
                     // русская раскладка: Enter уходит как 'Enter', но не завязываемся на это
                     if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void handleSend() }
                   }}
                   maxLength={MAX_LEN}
                   placeholder="Написать..."
                   className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-yellow-500/50"/>
            {left <= 50 && (
              <span className={`text-[10px] font-bold ${left <= 0 ? 'text-red-400' : 'text-zinc-500'}`}>{left}</span>
            )}
            <button onClick={() => void handleSend()} disabled={sending || !text.trim() || text.length > MAX_LEN}
                    title={text.length > MAX_LEN ? `до ${MAX_LEN} символов` : undefined}
                    className="bg-yellow-500 text-black px-4 rounded-xl font-black disabled:opacity-40">
              {sending ? '…' : '→'}
            </button>
          </div>
          {error && (
            <div className="px-3 pb-2 text-[10px] text-red-400 font-bold">⚠ {error}</div>
          )}
                <div onPointerDown={handleResize} style={{ touchAction: 'none' }}
                     className="absolute bottom-0 right-0 w-6 h-6 cursor-nwse-resize p-1" />
        </div>
      ) : (
        <button onClick={() => setOpen(true)} className="w-16 h-16 bg-yellow-500 text-black rounded-2xl shadow-2xl flex items-center justify-center text-2xl relative group transition-all hover:scale-105 active:scale-95">
          💬
          {linkDown && (
            <span title="нет связи" className="absolute -top-1 -left-1 w-3 h-3 rounded-full bg-amber-400 border-2 border-[#0b0e11]" />
          )}
          {unread > 0 && (
            <span className="absolute -top-3 -right-3 bg-red-600 text-white text-[11px] font-black w-7 h-7 rounded-full flex items-center justify-center border-[3px] border-[#0b0e11] animate-bounce shadow-lg">
              {unread}
            </span>
          )}
        </button>
      )}
    </div>
  )
}
