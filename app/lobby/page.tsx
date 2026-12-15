'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { GOVERNMENT_TYPES, PRESET_COLORS } from '../map/constants'
import { ensureAuth, claimPlayer } from '@/lib/auth'
import { supabase as sb } from '@/lib/supabase'

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
}

function NameColorForm({ playerName, setPlayerName, playerColor, setPlayerColor }: {
  playerName: string
  setPlayerName: (v: string) => void
  playerColor: string
  setPlayerColor: (v: string) => void
}) {
  return (
    <div className="space-y-4">
      <div>
        <label className="text-[10px] font-black text-zinc-500 uppercase mb-2 block tracking-widest">Имя правителя</label>
        <input
          value={playerName}
          onChange={e => setPlayerName(e.target.value)}
          maxLength={20}
          placeholder="Введите имя..."
          autoComplete="off"
          className="w-full bg-black/30 border border-zinc-700 p-4 rounded-2xl text-white font-bold text-lg outline-none focus:border-yellow-500/70 focus:bg-black/50 transition-all placeholder:text-zinc-600"
        />
      </div>
      <div>
        <label className="text-[10px] font-black text-zinc-500 uppercase mb-2 block tracking-widest">Цвет государства</label>
        <div className="grid grid-cols-5 gap-2">
          {PRESET_COLORS.map(c => (
            <button key={c} onClick={() => setPlayerColor(c)} style={{ backgroundColor: c }}
              className={`h-10 rounded-xl border-4 transition-all hover:scale-110 ${playerColor === c ? 'border-white scale-110 shadow-lg shadow-white/20' : 'border-transparent'}`}/>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <div className="w-6 h-6 rounded-full border-2 border-white/20" style={{ backgroundColor: playerColor }}/>
          <span className="text-xs text-zinc-500 font-mono">{playerColor}</span>
        </div>
      </div>
    </div>
  )
}

function GovForm({ govType, setGovType }: {
  govType: string
  setGovType: (v: string) => void
}) {
  const selectedGov = GOVERNMENT_TYPES.find(g => g.id === govType) || GOVERNMENT_TYPES[0]
  return (
    <div>
      <label className="text-[10px] font-black text-zinc-500 uppercase mb-3 block tracking-widest">Форма правления</label>
      <div className="grid grid-cols-2 gap-2 mb-3 max-h-56 overflow-y-auto pr-1">
        {GOVERNMENT_TYPES.map(g => (
          <button key={g.id} onClick={() => setGovType(g.id)}
            className={`p-3 rounded-2xl border-2 text-left transition-all ${govType === g.id ? 'border-yellow-500 bg-yellow-500/10 shadow-lg shadow-yellow-500/10' : 'border-zinc-800 bg-black/20 hover:border-zinc-600'}`}>
            <div className="text-xl mb-1">{g.icon}</div>
            <div className="font-black text-white text-xs">{g.name}</div>
            <div className="text-[9px] text-zinc-500 leading-tight mt-0.5 line-clamp-2">{g.desc}</div>
          </button>
        ))}
      </div>
      <div className="bg-black/40 border border-zinc-700/50 rounded-2xl p-4">
        <div className="flex items-center gap-3 mb-3">
          <span className="text-3xl">{selectedGov.icon}</span>
          <div>
            <p className="font-black text-white text-sm">{selectedGov.name}</p>
            <p className="text-[10px] text-zinc-500">{selectedGov.desc}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {selectedGov.bonuses.length > 0 && (
            <div className="bg-green-900/10 border border-green-800/30 rounded-xl p-2">
              <p className="text-[9px] font-black text-green-400 uppercase mb-1">Бонусы</p>
              {selectedGov.bonuses.map((b: string, i: number) => (
                <p key={i} className="text-[10px] text-green-300 leading-tight">✓ {b}</p>
              ))}
            </div>
          )}
          {selectedGov.penalties.length > 0 && (
            <div className="bg-red-900/10 border border-red-800/30 rounded-xl p-2">
              <p className="text-[9px] font-black text-red-400 uppercase mb-1">Штрафы</p>
              {selectedGov.penalties.map((p: string, i: number) => (
                <p key={i} className="text-[10px] text-red-300 leading-tight">✗ {p}</p>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// Превращаем техническую ошибку Supabase в понятное объяснение.
// Без этого любая проблема с базой выглядела как «Ошибка создания комнаты».
function describeDbError(err: any): string {
  if (!err) return 'неизвестная ошибка'
  const msg = String(err.message || err)
  const code = String(err.code || '')

  if (msg.includes('fetch failed') || msg.includes('Failed to fetch'))
    return 'нет связи с базой Supabase. Проверьте интернет и адрес проекта в .env.local'
  if (code === '42P01' || msg.includes('does not exist') || msg.includes('relation'))
    return 'таблица не найдена — в базе не созданы таблицы (нужен SQL-скрипт со схемой)'
  if (code === '42501' || msg.includes('row-level security') || msg.includes('policy'))
    return 'запрещено правилами доступа (RLS) — нужна политика для этой таблицы'
  if (code === 'PGRST301' || msg.includes('JWT'))
    return 'неверный ключ доступа в .env.local'
  if (code === '23505' || msg.includes('duplicate key'))
    return 'такая запись уже существует'
  if (code === '23503' || msg.includes('foreign key'))
    return 'нарушена связь между таблицами (foreign key)'
  if (code === '42703' || msg.includes('column'))
    return `в таблице нет нужной колонки: ${msg}`

  return `${msg}${code ? ` (код ${code})` : ''}`
}

export default function LobbyPage() {
  const router = useRouter()
  const [screen, setScreen] = useState<'home' | 'create' | 'join' | 'room' | 'browse'>('home')
  // Список открытых комнат — чтобы можно было присоединиться без кода
  const [rooms, setRooms] = useState<any[]>([])
  const [roomsLoading, setRoomsLoading] = useState(false)

  /** Загружаем открытые комнаты вместе с числом игроков */
  const loadRooms = async () => {
    setRoomsLoading(true)
    const { data } = await sb.from('game_sessions')
      .select('*')
      .in('status', ['lobby', 'active'])
      .order('created_at', { ascending: false })
      .limit(30)

    const list = data || []
    // Считаем игроков в каждой комнате одним запросом
    let counts: Record<string, number> = {}
    if (list.length) {
      const { data: pls } = await sb.from('players')
        .select('game_session_id')
        .in('game_session_id', list.map((s: any) => s.id))
      ;(pls || []).forEach((p: any) => {
        counts[p.game_session_id] = (counts[p.game_session_id] || 0) + 1
      })
    }
    setRooms(list.map((s: any) => ({ ...s, playerCount: counts[s.id] || 0 })))
    setRoomsLoading(false)
  }
  const [session, setSession] = useState<any>(null)
  const [players, setPlayers] = useState<any[]>([])
  const [myPlayer, setMyPlayer] = useState<any>(null)

  const [playerName, setPlayerName] = useState('')
  const [playerColor, setPlayerColor] = useState(PRESET_COLORS[0])
  const [govType, setGovType] = useState('republic')
  const [joinCode, setJoinCode] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [musicOn, setMusicOn] = useState(false)
  const [starting, setStarting] = useState(false)
  // Игрок с таким именем уже есть в комнате — значит он возвращается
  const [returningPlayer, setReturningPlayer] = useState(false)
  // uid аккаунта Supabase Auth — привязывается к создаваемому игроку
  const [authUid, setAuthUid] = useState<string | null>(null)

  const musicRef = useRef<HTMLAudioElement | null>(null)
  const startSoundRef = useRef<HTMLAudioElement | null>(null)

  useEffect(() => {
    musicRef.current = new Audio('/sounds/lobby-music.mp3')
    musicRef.current.loop = true
    musicRef.current.volume = 0.3
    startSoundRef.current = new Audio('/sounds/game-start.mp3')
    startSoundRef.current.volume = 0.8
    return () => {
      // Останавливаем оба звука и обнуляем ссылки, иначе при каждом
      // входе в лобби создавались новые Audio и играли одновременно.
      musicRef.current?.pause()
      startSoundRef.current?.pause()
      musicRef.current = null
      startSoundRef.current = null
    }
  }, [])

  const toggleMusic = () => {
    if (!musicRef.current) return
    if (musicOn) { musicRef.current.pause(); setMusicOn(false) }
    else { musicRef.current.play().catch(() => {}); setMusicOn(true) }
  }

  // Входим в аккаунт Supabase Auth (анонимно).
  // Нужно, чтобы сервер знал, кто создаёт игрока: без этого
  // вставка игрока не пройдёт проверку RLS.
  useEffect(() => {
    let cancelled = false
    ensureAuth().then(uid => { if (!cancelled) setAuthUid(uid) })
    return () => { cancelled = true }
  }, [])

  // Восстанавливаем сохранённую сессию при возврате в лобби
  // (например, после перехода админ → сайт). Без этого комната
  // терялась и игроку приходилось создавать её заново.
  const loadSession = async (sessionId: string, playerId: string) => {
    const [{ data: s }, { data: p }] = await Promise.all([
      sb.from('game_sessions').select('*').eq('id', sessionId).maybeSingle(),
      sb.from('players').select('*').eq('id', playerId).maybeSingle(),
    ])
    // Комната удалена или игрока выкинули — чистим и остаёмся на главной
    if (!s || !p) {
      localStorage.removeItem('gameSessionId')
      localStorage.removeItem('mapPlayerId')
      return
    }
    setSession(s)
    setMyPlayer(p)
    setScreen('room')
    fetchRoomPlayers(s.id)
  }

  useEffect(() => {
    const savedSessionId = localStorage.getItem('gameSessionId')
    const savedPlayerId  = localStorage.getItem('mapPlayerId')
    if (savedSessionId && savedPlayerId) {
      loadSession(savedSessionId, savedPlayerId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const fetchRoomPlayers = async (sessionId?: string) => {
    const id = sessionId || session?.id
    if (!id) return
    const { data } = await sb.from('players').select('*').eq('game_session_id', id)
    if (data) setPlayers(data)
  }

  // ⭐️ САМОЕ ВАЖНОЕ - ПРОСТОЙ POLLING КАЖДУЮ СЕКУНДУ
  useEffect(() => {
    if (!session) return
    // Таймер перехода на карту — очищаем его при уходе из комнаты,
    // иначе игрока выбрасывало на /map даже после выхода.
    let navTimer: ReturnType<typeof setTimeout> | null = null
    
    // Загружаем игроков сразу
    fetchRoomPlayers(session.id)
    
    // Интервал для обновления списка игроков
    const playersInterval = setInterval(() => {
      fetchRoomPlayers(session.id)
    }, 2000)
    
    // ⭐️ Проверяем статус игры КАЖДУЮ СЕКУНДУ
    const gameStatusInterval = setInterval(async () => {
      const { data } = await sb
        .from('game_sessions')
        .select('status')
        .eq('id', session.id)
        .single()
      
      // Если игра началась - ВСЕ игроки переходят на карту
      if (data?.status === 'active') {
        clearInterval(gameStatusInterval)
        clearInterval(playersInterval)
        
        setStarting(true)
        navTimer = setTimeout(() => {
          router.push('/map')
        }, 1500)
      }
    }, 1000) // ⭐️ Проверяем КАЖДУЮ СЕКУНДУ!
    
    return () => {
      clearInterval(gameStatusInterval)
      clearInterval(playersInterval)
      if (navTimer) clearTimeout(navTimer)
    }
  }, [session?.id])

  const handleRefresh = async () => {
    setRefreshing(true)
    await fetchRoomPlayers(session?.id)
    setTimeout(() => setRefreshing(false), 700)
  }

  // Проверяем, есть ли игрок с таким именем в комнате —
  // чтобы показать «вы возвращаетесь в игру» и не спрашивать форму правления.
  useEffect(() => {
    if (screen !== 'join') { setReturningPlayer(false); return }
    const code = joinCode.trim().toUpperCase()
    const name = playerName.trim().toLowerCase()
    if (code.length < 4 || name.length < 2) { setReturningPlayer(false); return }

    let cancelled = false
    const t = setTimeout(async () => {
      const { data: s } = await sb.from('game_sessions')
        .select('id').eq('code', code).maybeSingle()
      if (!s || cancelled) { setReturningPlayer(false); return }
      const { data: ps } = await sb.from('players')
        .select('name').eq('game_session_id', s.id)
      if (cancelled) return
      setReturningPlayer(
        !!ps?.some((p: any) => p.name.trim().toLowerCase() === name)
      )
    }, 500)

    return () => { cancelled = true; clearTimeout(t) }
  }, [joinCode, playerName, screen])

  const createRoom = async () => {
    if (!playerName.trim()) { setError('Введите имя!'); return }
    // Берём uid НАПРЯМУЮ, а не из состояния: состояние могло ещё не
    // установиться, и вставка игрока упала бы на проверке RLS.
    const uid = authUid || await ensureAuth()
    if (!uid) { setError('Не удалось войти в аккаунт. Обновите страницу.'); return }
    setLoading(true)
    
    const code = genCode()
    const { data: s, error: sErr } = await sb.from('game_sessions')
      .insert({ code, status: 'lobby' }).select().single()
    
    if (sErr || !s) { 
      setError('Ошибка создания комнаты: ' + describeDbError(sErr)); 
      setLoading(false); 
      return 
    }
    
    const { data: p, error: pErr } = await sb.from('players').insert({
      name: playerName.trim(),
      color: playerColor,
      government_type: govType,
      game_session_id: s.id,
        owner_user_id: uid,
      is_active: true,
      money: 15000,
      bricks_reserve: 800,
      steel_reserve: 600,
      energy_reserve: 600,
      bombs_reserve: 0,
      details_reserve: 0,
      tax_reserve: 0,
      rockets_reserve: 0,
      tanks_reserve: 0,
      soldiers_reserve: 0,
      planes_reserve: 0,
      katyushas_reserve: 0,
      soldiers: 0,
      rockets: 0,
      tanks: 0,
      planes: 0,
      katyushas: 0,
      population: 10,
      stability: 100,
      gdp: 0,
      total_resources: 0,
      ready_resources: 0,
      army_size: 0,
      unread_notifications: 0,
      stored_bricks: 0,
      stored_bombs: 0,
      stored_money: 0,
      avatar: '🏛️',
      is_admin: false,
    }).select().single()
    
    if (pErr || !p) { 
      setError('Ошибка создания игрока: ' + describeDbError(pErr)); 
      setLoading(false); 
      return 
    }
    
    await sb.from('game_sessions').update({ host_id: p.id }).eq('id', s.id)
    
    localStorage.setItem('gameSessionId', s.id)
    localStorage.setItem('mapPlayerId', p.id)
    
    setSession({ ...s, host_id: p.id })
    setMyPlayer(p)
    setScreen('room')
    setLoading(false)
  }

const joinRoom = async () => {
  if (!playerName.trim()) {
    setError('Введите имя!')
    return
  }

  const normalizedCode = joinCode.trim().toUpperCase()

  if (!normalizedCode) {
    setError('Введите код!')
    return
  }

  const uid = authUid || await ensureAuth()

  if (!uid) {
    setError('Не удалось войти в аккаунт. Обновите страницу.')
    return
  }

  setLoading(true)
  setError('')

  const { data: s, error: sErr } = await sb
    .from('game_sessions')
    .select('*')
    .eq('code', normalizedCode)
    .maybeSingle()

  if (sErr) {
    console.error('[JOIN ROOM] Ошибка поиска:', sErr)

    setError(
      `Ошибка поиска комнаты: ${sErr.message} (${sErr.code || 'без кода'})`
    )

    setLoading(false)
    return
  }

  if (!s) {
    setError('Комната с таким кодом не найдена. Проверьте код.')
    setLoading(false)
    return
  }

  // Дальше оставь существующий код joinRoom,
  // начиная с запроса игроков этой комнаты.
    
    const { data: p, error: pErr } = await sb.from('players').insert({
      name: playerName.trim(),
      color: playerColor,
      government_type: govType,
      game_session_id: s.id,
      owner_user_id: uid,
      is_active: true,
      money: 15000,
      bricks_reserve: 800,
      steel_reserve: 600,
      energy_reserve: 600,
      bombs_reserve: 0,
      details_reserve: 0,
      tax_reserve: 0,
      rockets_reserve: 0,
      tanks_reserve: 0,
      soldiers_reserve: 0,
      planes_reserve: 0,
      katyushas_reserve: 0,
      soldiers: 0,
      rockets: 0,
      tanks: 0,
      planes: 0,
      katyushas: 0,
      population: 10,
      stability: 100,
      gdp: 0,
      total_resources: 0,
      ready_resources: 0,
      army_size: 0,
      unread_notifications: 0,
      stored_bricks: 0,
      stored_bombs: 0,
      stored_money: 0,
      avatar: '🏛️',
      is_admin: false,
    }).select().single()
    
    if (pErr || !p) { 
      setError('Ошибка входа: ' + describeDbError(pErr)); 
      setLoading(false); 
      return 
    }
    
    localStorage.setItem('gameSessionId', s.id)
    localStorage.setItem('mapPlayerId', p.id)
    
    setSession(s)
    setMyPlayer(p)
    setScreen('room')
    setLoading(false)
  }

  const startGame = async () => {
    if (!session || !myPlayer) return
    if (players.length < 2) { 
      setError('Нужно минимум 2 игрока!'); 
      return 
    }
    
    setStarting(true)
    
    const now = new Date()
    await sb.from('game_sessions').update({
      status: 'active', 
      started_at: now.toISOString(),
    }).eq('id', session.id)
    
    musicRef.current?.pause()
    startSoundRef.current?.play().catch(() => {})
    
    // Хост тоже переходит на карту
    setTimeout(() => router.push('/map'), 1500)
  }

  const leaveRoom = async () => {
    if (!myPlayer) return
    await sb.from('players').delete().eq('id', myPlayer.id)
    localStorage.removeItem('gameSessionId')
    localStorage.removeItem('mapPlayerId')
    setSession(null)
    setMyPlayer(null)
    setPlayers([])
    setScreen('home')
  }

  const copyCode = () => {
    navigator.clipboard.writeText(session.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const isHost = session && myPlayer && session.host_id === myPlayer.id

  // Экран запуска игры
  if (starting) return (
    <main className="min-h-screen flex items-center justify-center text-white"
      style={{ background: 'radial-gradient(ellipse at center, #1a0a2e 0%, #0b0e11 100%)' }}>
      <div className="text-center">
        <div className="text-8xl mb-6 animate-bounce">🚀</div>
        <h2 className="text-4xl font-black text-yellow-500 mb-3">ИГРА НАЧИНАЕТСЯ!</h2>
        <p className="text-zinc-400">Загружаем карту...</p>
        <div className="mt-6 flex justify-center gap-1">
          {[0,1,2].map(i => (
            <div key={i} className="w-3 h-3 bg-yellow-500 rounded-full animate-bounce"
              style={{ animationDelay: `${i * 0.15}s` }}/>
          ))}
        </div>
      </div>
    </main>
  )

  return (
    <main className="min-h-screen text-white relative overflow-hidden" style={{
      background: 'radial-gradient(ellipse at 20% 50%, #1a0a2e 0%, #0b0e11 40%, #0a1628 100%)'
    }}>
      {/* Звёзды */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        {Array.from({ length: 80 }, (_, i) => (
          <div key={i} className="absolute rounded-full bg-white" style={{
            width: Math.random() * 2 + 1 + 'px',
            height: Math.random() * 2 + 1 + 'px',
            left: Math.random() * 100 + '%',
            top: Math.random() * 100 + '%',
            opacity: Math.random() * 0.5 + 0.1,
            animation: `twinkle ${2 + Math.random() * 4}s infinite`,
          }}/>
        ))}
      </div>

      {/* Шапка */}
      <header className="relative z-10 border-b border-white/5 bg-black/20 backdrop-blur-sm px-6 py-4 flex justify-between items-center">
        <h1 className="text-2xl font-black italic tracking-tight">
          <span className="text-yellow-500">NEXUS</span>
          <span className="text-white">TRADE</span>
          <span className="text-zinc-500 text-sm ml-3 font-normal not-italic">Лобби</span>
        </h1>
        <div className="flex items-center gap-3">
          <button onClick={toggleMusic}
            className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700/50 text-zinc-500 hover:text-yellow-400 transition-all">
            {musicOn ? '🔊 Музыка' : '🔇 Музыка'}
          </button>
          {screen !== 'home' && screen !== 'room' && (
            <button onClick={() => { setScreen('home'); setError('') }}
              className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700/50 text-zinc-500 hover:text-white transition-all">
              ← Назад
            </button>
          )}
        </div>
      </header>

      <div className="relative z-10 flex items-center justify-center p-6 min-h-[calc(100vh-65px)]">
        {/* Главный экран */}
        {screen === 'home' && (
          <div className="max-w-md w-full text-center">
            <div className="mb-10">
              <div className="text-8xl mb-6">🗺️</div>
              <h2 className="text-5xl font-black text-white mb-3">
                NEXUS <span className="text-yellow-500">WAR</span>
              </h2>
              <p className="text-zinc-400 text-lg mb-4">Геополитическая стратегия</p>
            </div>

            <div className="space-y-3">
              <button onClick={() => setScreen('create')}
                className="w-full py-5 rounded-2xl font-black text-xl text-black bg-gradient-to-r from-yellow-500 to-yellow-600 hover:from-yellow-400 hover:to-yellow-500 transition-all hover:scale-[1.02] active:scale-[0.99] shadow-lg shadow-yellow-500/20">
                🏰 Создать комнату
              </button>
              <button onClick={() => { setScreen('browse'); loadRooms() }}
                className="w-full bg-white/5 hover:bg-white/10 border border-white/10 py-5 rounded-2xl font-black text-xl transition-all hover:scale-[1.02] active:scale-[0.99]">
                🌐 Открытые комнаты
              </button>
              <button onClick={() => setScreen('join')}
                className="w-full bg-white/5 hover:bg-white/10 border border-white/10 py-5 rounded-2xl font-black text-xl transition-all hover:scale-[1.02] active:scale-[0.99]">
                🚪 Войти по коду
              </button>
            </div>
          </div>
        )}

        {/* Открытые комнаты */}
        {screen === 'browse' && (
          <div className="max-w-2xl w-full bg-black/40 backdrop-blur-sm border border-white/10 rounded-3xl p-8 nexus-fade-up">
            <div className="flex justify-between items-center mb-6">
              <h2 className="text-xl font-black text-yellow-500">🌐 Открытые комнаты</h2>
              <button onClick={loadRooms} disabled={roomsLoading}
                className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700/50 text-zinc-500 hover:text-yellow-400 transition-all disabled:opacity-40">
                {roomsLoading ? '⏳' : '🔄 Обновить'}
              </button>
            </div>

            {roomsLoading && rooms.length === 0 ? (
              <div className="space-y-2">
                {[1,2,3].map(i => <div key={i} className="h-16 bg-white/5 rounded-xl animate-pulse" />)}
              </div>
            ) : rooms.length === 0 ? (
              <div className="text-center py-12">
                <p className="text-5xl mb-3">📭</p>
                <p className="text-zinc-400 font-bold">Открытых комнат нет</p>
                <p className="text-zinc-600 text-sm mt-2">Создайте свою — она появится здесь для других</p>
              </div>
            ) : (
              <div className="space-y-2 max-h-[55vh] overflow-y-auto pr-1">
                {rooms.map((r: any, i: number) => (
                  <button
                    key={r.id}
                    onClick={() => {
                      setJoinCode(r.code)
                      setScreen('join')
                    }}
                    className="w-full flex justify-between items-center bg-white/5 hover:bg-white/10 border border-white/10 hover:border-yellow-500/40 rounded-xl p-4 transition-all text-left nexus-fade-up"
                    style={{ animationDelay: `${i * 45}ms` }}
                  >
                    <div>
                      <p className="font-black text-white tracking-wider">{r.code}</p>
                      <p className="text-[11px] text-zinc-500">
                        {r.status === 'lobby' ? '⏳ Ожидание игроков' : '🎮 Игра идёт'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-black text-yellow-500">{r.playerCount}</p>
                      <p className="text-[9px] text-zinc-600 uppercase font-bold">игроков</p>
                    </div>
                  </button>
                ))}
              </div>
            )}

            <p className="text-[10px] text-zinc-600 text-center mt-5">
              Нажмите комнату, чтобы войти — код подставится автоматически
            </p>
          </div>
        )}

        {/* Создать комнату */}
        {screen === 'create' && (
          <div className="max-w-lg w-full bg-black/40 backdrop-blur-sm border border-white/10 rounded-3xl p-8">
            <h2 className="text-xl font-black text-yellow-500 mb-6">🏰 Создать комнату</h2>
            <div className="space-y-6">
              <NameColorForm
                playerName={playerName} setPlayerName={setPlayerName}
                playerColor={playerColor} setPlayerColor={setPlayerColor}
              />
              <GovForm govType={govType} setGovType={setGovType} />
              {error && <div className="bg-red-900/30 p-3 rounded-xl text-red-400 text-sm">⚠️ {error}</div>}
              <button onClick={createRoom} disabled={loading}
                className="w-full py-4 rounded-2xl font-black bg-gradient-to-r from-yellow-500 to-yellow-600 text-black disabled:opacity-50">
                {loading ? '⏳ Создаём...' : '🚀 Создать'}
              </button>
            </div>
          </div>
        )}

        {/* Войти по коду */}
        {screen === 'join' && (
          <div className="max-w-lg w-full bg-black/40 backdrop-blur-sm border border-white/10 rounded-3xl p-8">
            <h2 className="text-xl font-black text-yellow-500 mb-6">🚪 Войти в игру</h2>
            <div className="space-y-6">
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase mb-2">Код комнаты</label>
                <input value={joinCode} onChange={e => setJoinCode(e.target.value.toUpperCase())} maxLength={6}
                  placeholder="ABCD12"
                  className="w-full bg-black/30 border border-zinc-700 p-4 rounded-2xl text-white font-black text-3xl text-center tracking-[0.4em]"/>
              </div>
              <NameColorForm
                playerName={playerName} setPlayerName={setPlayerName}
                playerColor={playerColor} setPlayerColor={setPlayerColor}
              />
              {/* Форму правления спрашиваем только у новых игроков */}
              {!returningPlayer && <GovForm govType={govType} setGovType={setGovType} />}
              <div className="bg-blue-900/20 border border-blue-700/40 rounded-xl p-3 text-[11px] text-blue-300">
                💡 Если вы уже играли — введите <b>то же имя</b> и код комнаты,
                и вернётесь в своё государство (даже если игра уже началась).
              </div>
              {error && <div className="bg-red-900/30 p-3 rounded-xl text-red-400 text-sm">⚠️ {error}</div>}
              <button onClick={joinRoom} disabled={loading}
                className="w-full py-4 rounded-2xl font-black bg-gradient-to-r from-yellow-500 to-yellow-600 text-black disabled:opacity-50">
                {loading ? '⏳ Входим...' : '🚪 Войти'}
              </button>
            </div>
          </div>
        )}

        {/* Комната */}
        {screen === 'room' && session && myPlayer && (
          <div className="max-w-2xl w-full space-y-4">
            {/* Код комнаты */}
            <div className="bg-black/40 backdrop-blur-sm border border-yellow-500/20 rounded-3xl p-6 text-center">
              <p className="text-[10px] font-black text-zinc-500 uppercase mb-2">КОД КОМНАТЫ</p>
              <p className="text-6xl font-black text-yellow-500 tracking-[0.4em] font-mono mb-4">
                {session.code}
              </p>
              <div className="flex justify-center gap-3">
                <button onClick={copyCode}
                  className={`text-xs font-black px-4 py-2 rounded-xl border transition-all ${copied ? 'border-green-500 text-green-400' : 'border-zinc-700 text-zinc-500 hover:border-yellow-500'}`}>
                  {copied ? '✓ Скопировано' : '📋 Копировать'}
                </button>
                <button onClick={handleRefresh}
                  className={`text-xs font-black px-4 py-2 rounded-xl border border-zinc-700 text-zinc-500 hover:border-blue-500 transition-all ${refreshing ? 'animate-spin' : ''}`}>
                  🔄 Обновить
                </button>
              </div>
            </div>

            {/* Игроки */}
            <div className="bg-black/40 backdrop-blur-sm border border-white/10 rounded-3xl p-6">
              <div className="flex justify-between items-center mb-4">
                <p className="text-[10px] font-black text-zinc-500 uppercase">Игроки {players.length}/4</p>
                <div className="flex gap-1">
                  {Array.from({ length: 4 }, (_, i) => (
                    <div key={i} className={`w-2 h-2 rounded-full ${i < players.length ? 'bg-green-500' : 'bg-zinc-800'}`}/>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                {players.map(p => {
                  const gov = GOVERNMENT_TYPES.find(g => g.id === p.government_type)
                  const isMe = p.id === myPlayer.id
                  const isH = p.id === session.host_id
                  return (
                    <div key={p.id} className={`flex items-center gap-4 p-4 rounded-2xl border ${isMe ? 'border-yellow-500/40 bg-yellow-500/5' : 'border-white/5'}`}>
                      <div className="w-12 h-12 rounded-xl border-2 border-white/20" style={{ backgroundColor: p.color }}/>
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="font-black text-white">{p.name}</span>
                          {isMe && <span className="text-[9px] bg-yellow-500 text-black px-2 rounded-full">ВЫ</span>}
                          {isH && <span className="text-[9px] bg-amber-700 text-amber-200 px-2 rounded-full">ХОСТ</span>}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-base">{gov?.icon}</span>
                          <span className="text-xs text-zinc-400">{gov?.name}</span>
                        </div>
                      </div>
                    </div>
                  )
                })}
                {Array.from({ length: Math.max(0, 4 - players.length) }, (_, i) => (
                  <div key={i} className="border border-dashed border-white/5 rounded-2xl p-4 text-center text-zinc-700">
                    ⏳ Ожидание игрока...
                  </div>
                ))}
              </div>
            </div>

            {error && <div className="bg-red-900/30 p-3 rounded-xl text-red-400 text-center text-sm">⚠️ {error}</div>}

            {/* Кнопки */}
            <div className="flex gap-3">
              {isHost ? (
                <button onClick={startGame} disabled={players.length < 2}
                  className="flex-1 py-5 rounded-2xl font-black text-xl uppercase bg-gradient-to-r from-green-500 to-green-600 text-white disabled:from-gray-500 disabled:to-gray-600">
                  {players.length < 2 ? `⏳ Нужно ещё ${2 - players.length}` : '🚀 НАЧАТЬ ИГРУ'}
                </button>
              ) : (
                <div className="flex-1 bg-white/5 py-5 rounded-2xl text-center text-zinc-400 font-bold">
                  ⏳ Ожидание хоста...
                </div>
              )}
              <button onClick={leaveRoom}
                className="bg-red-900/20 hover:bg-red-800/40 border border-red-700/30 px-6 rounded-2xl font-black text-red-400 transition-all">
                Выйти
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
