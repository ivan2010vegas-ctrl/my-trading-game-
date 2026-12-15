'use client'
import { useEffect, useRef, useState } from 'react'
import { createClient } from '@supabase/supabase-js'

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)

export default function FloatingChat() {
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<any[]>([])
  const [text, setText] = useState('')
  const [unread, setUnread] = useState(0)
  const [myId, setMyId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1) 
  const [pos, setPos] = useState({ x: 20, y: 100 })
  const [size, setSize] = useState({ w: 320, h: 450 })

  const bottomRef = useRef<HTMLDivElement>(null)
  const openRef = useRef(false)
  const seenIds = useRef<Set<string>>(new Set())
  // id нужен внутри realtime-колбэка — через ref, иначе будет замыкание
  const myIdRef = useRef<string | null>(null)

  // Держим актуальное значение open для колбэка realtime
  useEffect(() => { openRef.current = open }, [open])
  useEffect(() => { myIdRef.current = myId }, [myId])

  useEffect(() => {
    // Игрок карты хранится в mapPlayerId, а биржи — в selectedPlayerId.
    // Берём любой доступный, иначе отправлять сообщения будет некому.
    const id = localStorage.getItem('mapPlayerId')
      || localStorage.getItem('selectedPlayerId')
    if (id) setMyId(id)
    
    // Начальная загрузка
    fetchMsgs()

    // Realtime канал
    const ch = sb.channel('chat-main-v5')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, async (payload) => {
        const newMsg = payload.new;
        if (!newMsg?.id) return
        // Защита от дублей: одно сообщение может прийти и по realtime, и при перезагрузке
        if (seenIds.current.has(newMsg.id)) return
        seenIds.current.add(newMsg.id)

        // Получаем имя отправителя: сначала profiles, потом players
        let uname: string | undefined
        const { data: prof } = await sb.from('profiles').select('username').eq('id', newMsg.player_id).maybeSingle()
        if (prof?.username) uname = prof.username
        else {
          const { data: pl } = await sb.from('players').select('name').eq('id', newMsg.player_id).maybeSingle()
          uname = pl?.name
        }
        const msgWithUser = { ...newMsg, profiles: { username: uname } }

        // Не добавляем, если такое сообщение уже есть в списке
        setMsgs(current => current.some(m => m.id === newMsg.id) ? current : [...current, msgWithUser])

        // Счётчик непрочитанных растёт только от ЧУЖИХ сообщений —
        // иначе он увеличивался и на собственные.
        const mine = myIdRef.current && String(newMsg.player_id) === String(myIdRef.current)
        if (!openRef.current && !mine) setUnread(u => u + 1)
      })
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setError('нет связи с чатом')
        }
      })

    return () => { sb.removeChannel(ch) }
  }, [])

  const fetchMsgs = async () => {
    // ВАЖНО: нельзя делать select('*, profiles(username)') — между
    // chat_messages и profiles нет внешнего ключа, и такой запрос
    // падает с ошибкой, из-за чего чат оставался пустым.
    const { data, error } = await sb.from('chat_messages')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(30)
    if (error) { console.error('chat load error:', error); setError('не удалось загрузить чат'); return }
    if (!data) return

    data.forEach((m: any) => { if (m?.id) seenIds.current.add(m.id) })

    // Имена достаём отдельным запросом и подставляем вручную.
    // Игроки карты лежат в players, биржевые — в profiles, поэтому
    // смотрим в обе таблицы.
    const ids = [...new Set(data.map((m: any) => m.player_id).filter(Boolean))]
    let names: Record<string, string> = {}
    if (ids.length) {
      const [{ data: profs }, { data: pls }] = await Promise.all([
        sb.from('profiles').select('id, username').in('id', ids),
        sb.from('players').select('id, name').in('id', ids),
      ])
      if (profs) profs.forEach((p: any) => { names[p.id] = p.username })
      if (pls) pls.forEach((p: any) => { if (!names[p.id]) names[p.id] = p.name })
    }
    setMsgs(data.reverse().map((m: any) => ({ ...m, profiles: { username: names[m.player_id] } })))
  }

  useEffect(() => {
    if (open) {
      setUnread(0)
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [open, msgs])

  const send = async () => {
    const msgText = text.trim()
    if (!msgText) return
    if (!myId) { setError('не удалось определить игрока — зайдите в игру заново'); return }
    if (sending) return

    setSending(true)
    setError('')
    const prev = text
    setText('') // Очищаем поле мгновенно

    const { data, error: err } = await sb.from('chat_messages')
      .insert([{ player_id: myId, message: msgText }])
      .select()
      .single()

    if (err) {
      // Возвращаем текст, чтобы игрок не потерял сообщение
      setText(prev)
      setError('сообщение не отправилось')
      console.error('chat send error:', err)
    } else if (data) {
      // Показываем своё сообщение сразу, не дожидаясь realtime
      if (data.id) seenIds.current.add(data.id)
      setMsgs(current => current.some(m => m.id === data.id) ? current : [...current, data])
    }
    setSending(false)
  }

  // Функции окна
  const handleDrag = (e: React.MouseEvent) => {
    const startX = e.clientX - pos.x; const startY = e.clientY - pos.y
    const move = (me: MouseEvent) => setPos({ x: me.clientX - startX, y: me.clientY - startY })
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }

  const handleResize = (e: React.MouseEvent) => {
    e.stopPropagation()
    const startW = size.w; const startH = size.h
    const startX = e.clientX; const startY = e.clientY
    const move = (me: MouseEvent) => setSize({ w: Math.max(260, startW + (me.clientX - startX)), h: Math.max(300, startH + (me.clientY - startY)) })
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
  }

  return (
    <div className="fixed z-[9999]" style={{ left: pos.x, top: pos.y, transform: `scale(${zoom})`, transformOrigin: 'top left' }}>
      {open ? (
        <div className="bg-[#0f1216]/95 backdrop-blur-xl border border-white/10 rounded-[28px] shadow-2xl flex flex-col overflow-hidden"
             style={{ width: size.w, height: size.h }}>
          
          <div onMouseDown={handleDrag} className="p-4 bg-white/5 border-b border-white/5 flex justify-between items-center cursor-move select-none">
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-black uppercase tracking-widest text-zinc-400 italic">Королевская связь</span>
              <input type="range" min="0.6" max="1.4" step="0.1" value={zoom} onChange={e => setZoom(parseFloat(e.target.value))}
                     className="w-12 h-1 bg-zinc-800 rounded-lg appearance-none cursor-pointer accent-yellow-500" />
            </div>
            <button onClick={() => setOpen(false)} className="text-zinc-500 hover:text-white transition-colors">✕</button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {msgs.map((m, i) => {
              const isMe = String(m.player_id) === String(myId)
              return (
                <div key={i} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  <span className="text-[9px] font-black text-zinc-500 uppercase mb-1 px-1">{m.profiles?.username || 'Король'}</span>
                  <div className={`px-4 py-2 rounded-2xl text-[13px] max-w-[85%] ${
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

          <div className="p-3 bg-white/5 border-t border-white/5 flex gap-2">
            <input value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()}
                   placeholder="Написать..." className="flex-1 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm text-white outline-none focus:border-yellow-500/50"/>
            <button onClick={send} disabled={sending || !text.trim()}
                    className="bg-yellow-500 text-black px-4 rounded-xl font-black disabled:opacity-40">→</button>
          </div>
          {error && (
            <div className="px-3 pb-2 text-[10px] text-red-400 font-bold">⚠ {error}</div>
          )}
          <div onMouseDown={handleResize} className="absolute bottom-0 right-0 w-6 h-6 cursor-nwse-resize p-1" />
        </div>
      ) : (
        <button onClick={() => setOpen(true)} className="w-16 h-16 bg-yellow-500 text-black rounded-2xl shadow-2xl flex items-center justify-center text-2xl relative group transition-all hover:scale-105 active:scale-95">
          💬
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
