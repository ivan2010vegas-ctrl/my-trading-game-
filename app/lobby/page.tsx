'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { GOVERNMENT_TYPES, PRESET_COLORS } from '../map/constants'
import { ensureAuth, getAuthError } from '@/lib/auth'
import { supabase as sb } from '@/lib/supabase'
import { isNetworkError } from '@/lib/net'
import { callRpc, callTable, isUnauthorizedError } from '@/lib/dbw'
import { confirmDialog } from '../components/Notifications'

/** Текст ошибки, когда войти в аккаунт не удалось. Сеть — отдельной фразой. */
function authFailText(): string {
  const why = getAuthError() || ''
  if (/нет связи|не ответил/i.test(why))
    return 'Связь с сервером прервалась — проверьте интернет и повторите'
  return 'Не удалось войти в аккаунт. Обновите страницу.'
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
        {/* E-23: любой цвет, а не только пресеты — системный выбор цвета + палитра */}
        <div className="flex flex-wrap gap-2 items-center">
          {PRESET_COLORS.map(c => (
            <button key={c} onClick={() => setPlayerColor(c)} style={{ backgroundColor: c }}
              aria-label={`Цвет ${c}`}
              className={`w-9 h-9 rounded-xl border-4 transition-all hover:scale-110 ${playerColor === c ? 'border-white scale-110 shadow-lg shadow-white/20' : 'border-transparent'}`}/>
          ))}
          <label className="relative w-9 h-9 rounded-xl border-4 border-dashed border-zinc-600 hover:border-zinc-300 transition-all cursor-pointer flex items-center justify-center text-[13px]"
            style={{ backgroundColor: playerColor }} title="Выбрать любой цвет">
            <span className="text-black/60 drop-shadow">🎨</span>
            <input type="color" value={playerColor} onChange={e => setPlayerColor(e.target.value)}
              className="absolute inset-0 opacity-0 cursor-pointer" aria-label="Любой цвет" />
          </label>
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

  // E-14: «запрос ушёл без входа» проверяем РАНЬШЕ RLS: сервер проверяет
  // вход первым делом, и без JWT любой запрос выглядит как «нужна политика».
  if (isUnauthorizedError(err))
    return 'вход на сервере не подтвердился — проверьте интернет и повторите (обновите страницу)'
  if (isNetworkError(err))
    return 'нет связи с базой Supabase. Проверьте интернет и адрес проекта в .env.local'
  if (code === '42P01' || msg.includes('does not exist') || msg.includes('relation'))
    return 'таблица не найдена — в базе не созданы таблицы (нужен SQL-скрипт со схемой)'
  if (code === '42501' || msg.includes('row-level security') || msg.includes('policy'))
    return 'запрещено правилами доступа (RLS) — нужна политика для этой таблицы'
  // E-12. Раньше ЛЮБОЕ упоминание JWT сводилось к «неверный ключ .env.local»,
  // и истёкшая сессия выглядела как крash конфигурации: игрок правил .env.local,
  // хотя ему достаточно было перезайти. Разделяем два разных случая:
  //   • JWT expired / invalid JWT / session not found — сессия кончилась;
  //   • invalid API key / PGRST301 (bad jwt) — ключ проекта действительно не тот.
  if (/jwt expired|token.*expired|expired jwt|session.*(not found|missing)/i.test(msg))
    return 'сессия истекла — перезайдите (обновите страницу: Ctrl+F5)'
  if (msg.includes('invalid api key') || msg.includes('Invalid API key') || code === 'PGRST301')
    return 'неверный ключ .env.local (NEXT_PUBLIC_SUPABASE_ANON_KEY)'
  if (msg.includes('JWT') || msg.includes('jwt'))
    return 'проблема с токеном входа — перезайдите в игру (обновите страницу)'
  if (code === '23505' || msg.includes('duplicate key'))
    return 'такая запись уже существует'
  if (code === '23503' || msg.includes('foreign key'))
    return 'нарушена связь между таблицами (foreign key)'
  if (code === '42703' || msg.includes('column'))
    return `в таблице нет нужной колонки: ${msg}`

  return `${msg}${code ? ` (код ${code})` : ''}`
}

// E-07: опрос лобби. Статус игры и список игроков раньше читались
// каждую секунду с select('*') — это лишние данные и нагрузка на базу.
// Теперь раз в 5 секунд и только нужные колонки.
const ROOM_STATUS_POLL_MS = 5000
const ROOM_PLAYERS_POLL_MS = 5000

// Колонки комнаты для списка «Открытые комнаты» (select('*') не нужен)
const SESSION_LIST_COLS = 'id, code, status, created_at'
// Колонки игрока для списка в комнате (без ресурсов/армии — они здесь не показываются)
const ROOM_PLAYER_COLS = 'id, name, color, government_type, is_bot'

export default function LobbyPage() {
  const router = useRouter()
  const [screen, setScreen] = useState<'home' | 'create' | 'join' | 'room' | 'browse'>('home')
  // Список открытых комнат — чтобы можно было присоединиться без кода
  const [rooms, setRooms] = useState<any[]>([])
  const [roomsLoading, setRoomsLoading] = useState(false)
  // E-07: ошибка загрузки списка комнат — отдельно от игровых ошибок
  const [roomsError, setRoomsError] = useState('')
  // E-07: ошибка фонового опроса лобби (не затирает активные игровые ошибки).
  // При успешном ответе она снимается, чтобы не висеть вечно.
  const [pollError, setPollError] = useState('')

  /** Загружаем открытые комнаты вместе с числом игроков */
  const loadRooms = async () => {
    setRoomsLoading(true)
    setRoomsError('')

    // E-20: после закрытия политики `players` чужие строки не читаются, поэтому
    // счётчик игроков приходит серверной функцией lobby_rooms(). Если миграция
    // ещё не применена — падаем на старый способ (две выборки), чтобы экран работал.
    const { data: rpcRooms, error: rpcRoomsErr } = await callRpc('lobby_rooms', {})
    if (!rpcRoomsErr && Array.isArray(rpcRooms)) {
      setRooms((rpcRooms as any[]).map((r: any) => ({
        id: r.id, code: r.code, status: r.status, created_at: r.created_at,
        playerCount: Number(r.players) || 0,
      })))
      setRoomsLoading(false)
      return
    }

    const { data, error: lsErr } = await callTable('game_sessions', q =>
      q.select(SESSION_LIST_COLS)
        .in('status', ['lobby', 'active'])
        .order('created_at', { ascending: false })
        .limit(30))

    if (lsErr) {
      // Отдельное состояние roomsError: не затираем им активные игровые ошибки
      console.error('Ошибка загрузки комнат:', lsErr)
      setRooms([])
      setRoomsError('Не удалось загрузить комнаты: ' + describeDbError(lsErr))
      setRoomsLoading(false)
      return
    }

    const list = data || []
    // Считаем игроков в каждой комнате одним запросом (только id комнаты)
    const counts: Record<string, number> = {}
    if (list.length) {
      const { data: pls, error: plErr } = await callTable('players', q =>
        q.select('game_session_id')
          .in('game_session_id', list.map((s: any) => s.id)))
      if (plErr) {
        // Всё равно показываем комнаты, чтобы в них можно было войти по коду
        console.error('Ошибка подсчёта игроков в комнатах:', plErr)
        setRoomsError('Не удалось посчитать игроков в комнатах: ' + describeDbError(plErr))
      } else {
        ;(pls || []).forEach((p: any) => {
          counts[p.game_session_id] = (counts[p.game_session_id] || 0) + 1
        })
      }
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
  // E-23: параметры комнаты при создании и пароль при входе
  const [roomPrivate, setRoomPrivate] = useState(false)
  const [roomPassword, setRoomPassword] = useState('')
  const [maxPlayers, setMaxPlayers] = useState(4)
  // E-25: длительность матча в минутах (5..180). По умолчанию 30 минут.
  const [roundMinutes, setRoundMinutes] = useState(30)
  // E-27: онбординг показываем один раз на браузер
  const [showGuide, setShowGuide] = useState(false)
  useEffect(() => {
    try { if (localStorage.getItem('nexusGuideSeen') !== '1') setShowGuide(true) } catch { /* приватный режим */ }
  }, [])
  const closeGuide = () => {
    try { localStorage.setItem('nexusGuideSeen', '1') } catch { /* приватный режим */ }
    setShowGuide(false)
  }
  const [joinPassword, setJoinPassword] = useState('')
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
  // Сохранённая сессия при временном обрыве связи (A-17: не стираем localStorage!)
  const [savedIdsOnError, setSavedIdsOnError] = useState<{ sessionId: string; playerId: string } | null>(null)
  const navigatedRef = useRef(false)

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
  const loadSession = async (sessionId: string, playerId: string) => {
    const [{ data: s, error: sErr }, { data: p, error: pErr }] = await Promise.all([
      sb.from('game_sessions').select('*').eq('id', sessionId).maybeSingle(),
      sb.from('players').select('*').eq('id', playerId).maybeSingle(),
    ])

    // A-17: При сетевом сбое / ошибке запроса НЕ стираем localStorage, чтобы игрок не потерял государство!
    if (sErr || pErr) {
      console.error('Ошибка восстановления сессии:', sErr || pErr)
      setSavedIdsOnError({ sessionId, playerId })
      setError('Не удалось связаться с сервером. Ваше государство сохранено — нажмите «Восстановить сессию».')
      return
    }

    setSavedIdsOnError(null)
    setError('')

    // Комната действительно удалена или игрока выкинули — чистим и остаёмся на главной
    if (!s || !p) {
      localStorage.removeItem('gameSessionId')
      localStorage.removeItem('mapPlayerId')
      return
    }

    // A-18: Если партия уже завершена — освобождаем лобби для новой игры
    if (s.status === 'finished') {
      localStorage.removeItem('gameSessionId')
      localStorage.removeItem('mapPlayerId')
      setError('Предыдущая партия завершена! Вы можете создать новую комнату или войти по коду.')
      return
    }

    // Если игра уже активна — сразу возвращаем игрока на карту
    if (s.status === 'active') {
      router.push('/map')
      return
    }

    setSession(s)
    setMyPlayer(p)
    setScreen('room')
    fetchRoomPlayers(s.id)
  }

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      // Дожидаемся авторизации ПЕРЕД чтением players (иначе RLS вернёт пусто!)
      const uid = await ensureAuth()
      if (cancelled) return
      setAuthUid(uid)
      const savedSessionId = localStorage.getItem('gameSessionId')
      const savedPlayerId  = localStorage.getItem('mapPlayerId')
      if (savedSessionId && savedPlayerId) {
        await loadSession(savedSessionId, savedPlayerId)
      } else if (localStorage.getItem('nexusPlayAgain') === '1') {
        // QoL: после «Играть ещё» сразу собираем новую партию с ботами
        localStorage.removeItem('nexusPlayAgain')
        if (!cancelled) void quickGame()
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const fetchRoomPlayers = async (sessionId?: string) => {
    const id = sessionId || session?.id
    if (!id) return
    // E-07: только колонки, которые показываются в списке игроков
    const { data, error: plErr } = await sb.from('players')
      .select(ROOM_PLAYER_COLS)
      .eq('game_session_id', id)
    if (plErr) {
      console.error('Ошибка загрузки игроков комнаты:', plErr)
      setPollError('не удалось обновить список игроков — проверьте интернет')
      return
    }
    setPollError('')
    if (data) setPlayers(data)
  }

  // E-07: опрос лобби — статус игры и список игроков раз в 5 секунд,
  // без select('*'). Ошибки сети показываются отдельной плашкой и НЕ затирают
  // активные игровые ошибки («Введите имя», «Нужно минимум 2 игрока» и т.п.).
  useEffect(() => {
    if (!session) return
    // Таймер перехода на карту — очищаем его при уходе из комнаты,
    // иначе игрока выбрасывало на /map даже после выхода.
    let navTimer: ReturnType<typeof setTimeout> | null = null
    // Ушли из комнаты / размонтировались — поздние ответы не должны трогать состояние
    let cancelled = false
    let statusInterval: ReturnType<typeof setInterval> | null = null
    
    // Загружаем игроков сразу
    fetchRoomPlayers(session.id)
    
    // Интервал для обновления списка игроков
    const playersInterval = setInterval(() => {
      fetchRoomPlayers(session.id)
    }, ROOM_PLAYERS_POLL_MS)
    
    // Проверяем статус игры (первый запрос — сразу, дальше раз в 5 секунд)
    const checkStatus = async () => {
      const { data, error: stErr } = await sb
        .from('game_sessions')
        .select('status')
        .eq('id', session.id)
        .maybeSingle()
      if (cancelled) return
      if (stErr) {
        console.error('Ошибка опроса статуса игры:', stErr)
        setPollError('не удалось проверить статус игры — проверьте интернет')
        return
      }
      if (!data) return
      setPollError('')
      
      // Если игра началась - ВСЕ игроки переходят на карту
      if (data.status === 'active' && !navigatedRef.current) {
        navigatedRef.current = true
        if (statusInterval) clearInterval(statusInterval)
        clearInterval(playersInterval)
        
        setStarting(true)
        navTimer = setTimeout(() => {
          router.push('/map')
        }, 1500)
      } else if (data.status === 'finished') {
        if (statusInterval) clearInterval(statusInterval)
        clearInterval(playersInterval)
        localStorage.removeItem('gameSessionId')
        localStorage.removeItem('mapPlayerId')
        setPollError('')
        setSession(null)
        setMyPlayer(null)
        setScreen('home')
        setError('Партия была завершена администратором.')
      }
    }
    void checkStatus()
    statusInterval = setInterval(checkStatus, ROOM_STATUS_POLL_MS)
    
    return () => {
      cancelled = true
      if (statusInterval) clearInterval(statusInterval)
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
      // E-20: после закрытия политики `players` чужие строки не читаются,
      // поэтому спрашиваем серверную функцию. Старый способ — резервный.
      const { data: hasRpc, error: hasErr } = await callRpc('room_has_player', {
        p_code: code, p_name: playerName.trim(),
      })
      if (!cancelled && !hasErr) {
        setReturningPlayer(hasRpc === true || hasRpc === 'true')
        return
      }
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
    // E-23: закрытая комната требует пароль (сервер проверит ещё раз)
    if (roomPrivate && roomPassword.trim().length < 4) {
      setError('Пароль комнаты — минимум 4 символа'); return
    }
    // E-14: без подтверждённого uid запрос уйдёт анонимно и сервер ответит
    // «Требуется вход в аккаунт» (код 42501) — раньше это выдавалось за RLS.
    const uid = authUid || await ensureAuth()
    if (!uid) { setError(authFailText()); return }
    setLoading(true)
    setError('')

    // A-16: Атомарное создание комнаты + игрока-хоста одной серверной транзакцией
    const { data: res, error: rpcErr } = await callRpc('create_game_room', {
      p_name: playerName.trim(),
      p_color: playerColor,
      p_gov: govType,
      p_private: roomPrivate,
      p_password: roomPrivate ? roomPassword : null,
      p_max_players: maxPlayers,
      p_round_minutes: roundMinutes,
    })

    if (rpcErr || !(res as any)?.ok) {
      setError(
        rpcErr
          ? (/function|schema cache/i.test(rpcErr.message)
              ? 'База не обновлена: запустите supabase-rooms-options.sql (на чистой базе — supabase-p0-complete.sql).'
              : isNetworkError(rpcErr)
                ? 'Нет связи с сервером — проверьте интернет и нажмите «Создать» ещё раз'
                : 'Ошибка создания комнаты: ' + describeDbError(rpcErr))
          : 'Не удалось создать комнату'
      )
      setLoading(false)
      return
    }

    const s = (res as any).session
    const p = (res as any).player
    
    localStorage.setItem('gameSessionId', s.id)
    localStorage.setItem('mapPlayerId', p.id)
    
    setSession(s)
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

  // E-14: проверяем вход ДО запроса: без него сервер ответит 42501, и игрок
  // увидит «нужна политика RLS» вместо честной причины.
  const uid = authUid || await ensureAuth()

  if (!uid) {
    setError(authFailText())
    return
  }

  setLoading(true)
  setError('')

  // A-16: «Найти или создать» — если у аккаунта уже есть государство в этой комнате,
  // сервер вернёт его без создания дубля!
  const { data: res, error: rpcErr } = await callRpc('join_game_room', {
    p_code: normalizedCode,
    p_name: playerName.trim(),
    p_color: playerColor,
    p_gov: govType,
    p_password: joinPassword || null,
  })

  if (rpcErr) {
    // E-14: сетевой сбой на телефоне — отдельное понятное сообщение,
    // а не «Ошибка входа: ...». Вход в комнату можно просто повторить.
    if (isNetworkError(rpcErr)) {
      setError('Связь с сервером прервалась — проверьте интернет и нажмите «Войти» ещё раз')
      setLoading(false)
      return
    }
    setError(
      /function|schema cache/i.test(rpcErr.message)
        ? 'База не обновлена: запустите supabase-rooms-options.sql (на чистой базе — supabase-p0-complete.sql).'
        : 'Ошибка входа: ' + describeDbError(rpcErr)
    )
    setLoading(false)
    return
  }

  if (!(res as any)?.ok) {
    const reason = (res as any)?.reason
    setError(
      reason === 'not_found' ? 'Комната с таким кодом не найдена. Проверьте код.' :
      reason === 'bad_password' ? 'Неверный пароль комнаты.' :
      reason === 'finished'  ? 'Эта партия уже завершена.' :
      reason === 'room_full' ? 'Комната заполнена.' :
      'Не удалось войти в комнату.'
    )
    setLoading(false)
    return
  }

    const s = (res as any).session
    const p = (res as any).player
    
    localStorage.setItem('gameSessionId', s.id)
    localStorage.setItem('mapPlayerId', p.id)
    
    if (s.status === 'active') {
      setLoading(false)
      router.push('/map')
      return
    }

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
    
    const { data: stRes, error: stErr } = await callRpc('start_game_session', {
      p_session_id: session.id,
    })
    if (stErr || !(stRes as any)?.ok) {
      setError(
        stErr
          ? (/function|schema cache/i.test(stErr.message)
              ? 'База не обновлена: запустите supabase-p0-complete.sql.'
              : 'Не удалось запустить игру: ' + describeDbError(stErr))
          : (stRes as any)?.reason === 'need_players'
            ? 'Нужно минимум 2 игрока!'
            : 'Только хост может начать игру'
      )
      return
    }

    navigatedRef.current = true
    setStarting(true)
    
    musicRef.current?.pause()
    startSoundRef.current?.play().catch(() => {})
    
    // Хост тоже переходит на карту
    setTimeout(() => router.push('/map'), 1500)
  }

  // E-22: бот в комнату — чтобы можно было играть, когда людей мало.
  // Добавляет только хост; сервер ведёт бота сам (см. supabase-bots.sql).
  const [addingBot, setAddingBot] = useState(false)
  const addBot = async () => {
    if (!session || addingBot) return
    setAddingBot(true)
    setError('')
    try {
      const { data, error } = await callRpc('add_bot', { p_session_id: session.id })
      if (error) {
        setError(
          /function|schema cache/i.test(error.message)
            ? 'База не обновлена: запустите supabase-bots.sql в Supabase SQL Editor.'
            : 'Не удалось добавить бота: ' + describeDbError(error)
        )
        return
      }
      const r = data as any
      if (!r?.ok) {
        setError(
          r?.reason === 'room_full' ? 'В комнате уже 4 игрока.' :
          r?.reason === 'not_host'  ? 'Ботов может добавлять только хост.' :
          r?.reason === 'finished'  ? 'Партия уже завершена.' :
          r?.reason === 'not_member' ? 'Сначала войдите в комнату.' :
          'Не удалось добавить бота'
        )
        return
      }
      await fetchRoomPlayers(session.id)
    } catch (e: any) {
      setError('Не удалось добавить бота: ' + describeDbError(e))
    } finally {
      setAddingBot(false)
    }
  }

  // E-31: быстрый старт — комната на 15 минут, два бота, сразу карта.
  // Нужен, чтобы человек мог попробовать игру БЕЗ друзей и без ожидания.
  const [quickBusy, setQuickBusy] = useState(false)
  const quickGame = async () => {
    if (quickBusy || loading) return
    setQuickBusy(true)
    setError('')
    try {
      const uid = authUid || await ensureAuth()
      if (!uid) { setError(authFailText()); return }

      const name = playerName.trim() || 'Правитель'
      try { localStorage.setItem('nexusLastName', name) } catch {}
      if (!playerName.trim()) setPlayerName(name)

      const args: any = {
        p_name: name, p_color: playerColor, p_gov: govType,
        p_private: false, p_password: null, p_max_players: 6, p_round_minutes: 15,
      }
      let created = await callRpc('create_game_room', args)
      // если миграция длительности ещё не применена — создаём без неё
      if (created.error && /PGRST202|schema cache|Could not find the function/i.test(created.error.message)) {
        delete args.p_round_minutes
        created = await callRpc('create_game_room', args)
      }
      if (created.error || !(created.data as any)?.ok) {
        setError('Не удалось создать комнату: ' + describeDbError(created.error || { message: 'сервер отклонил' }))
        return
      }
      const s = (created.data as any).session
      const p = (created.data as any).player
      localStorage.setItem('gameSessionId', s.id)
      localStorage.setItem('mapPlayerId', p.id)
      setSession(s)
      setMyPlayer(p)

      for (let i = 0; i < 2; i++) {
        const b = await callRpc('add_bot', { p_session_id: s.id })
        if (b.error) {
          setScreen('room')
          setError('Боты пока недоступны (запустите supabase-bots.sql). Комната создана — можно позвать друга по коду.')
          return
        }
        if (!(b.data as any)?.ok) { setScreen('room'); return }
      }

      const started = await callRpc('start_game_session', { p_session_id: s.id })
      if (started.error || !(started.data as any)?.ok) {
        setScreen('room')
        setError('Не удалось начать игру: ' + ((started.data as any)?.reason || started.error?.message || 'ошибка'))
        return
      }
      navigatedRef.current = true
      setStarting(true)
      setTimeout(() => router.push('/map'), 900)
    } catch (e: any) {
      setError('Быстрый старт не удался: ' + describeDbError(e))
    } finally {
      setQuickBusy(false)
    }
  }

  // E-05: выход из комнаты — атомарная серверная операция leave_game_room
  // (supabase-e-complete.sql). Раньше клиент делал прямой delete из players:
  // не проверялся результат, из идущей партии можно было «выйти» и сломать её,
  // а ушедший хост оставлял комнату без хоста — начать игру было некому.
  const [leaving, setLeaving] = useState(false)
  const leaveRoom = async () => {
    if (!myPlayer || leaving) return
    const ok = await confirmDialog({
      title: 'Выйти из комнаты',
      message: 'Выйти из комнаты? Ваше государство в лобби будет удалено.',
      confirmText: 'Выйти',
      danger: true,
    })
    if (!ok) return
    setLeaving(true)
    try {
      const { data, error } = await callRpc('leave_game_room', { p_player_id: myPlayer.id })
      if (error) {
        // До применения supabase-e-complete.sql функции нет — объясняем это, а не «ошибка»
        setError(
          /function|schema cache/i.test(error.message)
            ? 'База не обновлена: запустите supabase-e-complete.sql в Supabase SQL Editor.'
            : 'Не удалось выйти: ' + describeDbError(error)
        )
        return
      }
      if (!(data as any)?.ok) {
        const reason = (data as any)?.reason
        setError(
          reason === 'game_in_progress' ? 'Партия уже идёт — выйти из комнаты нельзя (можно только завершить её).' :
          reason === 'not_owner'        ? 'Это государство не принадлежит вашему аккаунту.' :
          'Не удалось выйти из комнаты.'
        )
        return
      }
      setError('')
      setPollError('')
      localStorage.removeItem('gameSessionId')
      localStorage.removeItem('mapPlayerId')
      setSession(null)
      setMyPlayer(null)
      setPlayers([])
      setScreen('home')
    } catch (e: any) {
      setError('Не удалось выйти: ' + describeDbError(e))
    } finally {
      setLeaving(false)
    }
  }

  const copyCode = () => {
    navigator.clipboard.writeText(session.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const isHost = session && myPlayer && session.host_id === myPlayer.id

  // F-08: звёзды генерируются ОДИН раз (useMemo), а не при каждом ререндере.
  // Раньше Math.random() вызывался в разметке: на каждое обновление состояния
  // (а лобби опрашивает статус раз в 5 с) звёзды прыгали по экрану.
  const stars = useMemo(
    () => Array.from({ length: 80 }, () => ({
      size: Math.random() * 2 + 1,
      left: Math.random() * 100,
      top: Math.random() * 100,
      opacity: Math.random() * 0.5 + 0.1,
      dur: 2 + Math.random() * 4,
    })),
    [],
  )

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
        {stars.map((s, i) => (
          <div key={i} className="absolute rounded-full bg-white" style={{
            width: s.size + 'px',
            height: s.size + 'px',
            left: s.left + '%',
            top: s.top + '%',
            opacity: s.opacity,
            animation: `twinkle ${s.dur}s infinite`,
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
          {/* E-27: правила, политика и обратная связь — доступны с главного экрана */}
          <Link href="/rules"
            className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-zinc-700/50 text-zinc-500 hover:text-sky-400 transition-all">
            📖 Правила
          </Link>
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
              {error && (
                <div className="bg-amber-900/30 border border-amber-600/40 p-3.5 rounded-2xl text-amber-200 text-xs text-left">
                  ⚠️ {error}
                </div>
              )}
              {savedIdsOnError && (
                <button
                  onClick={() => loadSession(savedIdsOnError.sessionId, savedIdsOnError.playerId)}
                  className="w-full py-4 rounded-2xl font-black text-base text-white bg-emerald-600 hover:bg-emerald-500 transition-all shadow-lg"
                >
                  🔄 Восстановить моё государство
                </button>
              )}
              {/* E-31: быстрый старт — сразу комната с ботами, без ожидания друзей */}
              <button onClick={quickGame} disabled={quickBusy || loading}
                className="w-full py-5 rounded-2xl font-black text-xl text-black bg-gradient-to-r from-emerald-400 to-green-500 hover:from-emerald-300 hover:to-green-400 transition-all hover:scale-[1.02] active:scale-[0.99] shadow-lg shadow-emerald-500/20 disabled:opacity-60">
                {quickBusy ? '⏳ Готовим игру…' : '⚡ Быстрая игра с ботами'}
                <span className="block text-[10px] font-bold opacity-70 normal-case tracking-normal mt-0.5">
                  15 минут · 2 бота · сразу на карту
                </span>
              </button>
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

            {roomsError && (
              <div className="bg-red-900/30 border border-red-700/40 rounded-xl p-3 mb-4 text-red-300 text-xs">
                ⚠️ {roomsError}
                <button onClick={loadRooms} className="ml-2 underline hover:text-white">Повторить</button>
              </div>
            )}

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
                      <p className="font-black text-white tracking-wider">
                        {r.code} {r.is_private && <span title="вход по паролю">🔒</span>}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        {r.status === 'lobby' ? '⏳ Ожидание игроков' : '🎮 Игра идёт'}
                        {r.is_private ? ' · по паролю' : ' · открытая'}
                        {r.round_seconds ? ` · ⏱ ${Math.round(r.round_seconds / 60)} мин` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-black text-yellow-500">{r.playerCount}<span className="text-xs text-zinc-500">/{r.max_players || 4}</span></p>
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

              {/* E-23: параметры комнаты — открытая или по паролю, сколько игроков */}
              <div className="bg-black/30 border border-zinc-700/60 rounded-2xl p-4 space-y-3">
                <p className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">Параметры комнаты</p>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => setRoomPrivate(false)}
                    className={`py-3 rounded-xl font-black text-xs uppercase transition-all border-2 ${!roomPrivate ? 'border-green-500 bg-green-500/10 text-green-300' : 'border-zinc-700 text-zinc-500'}`}>
                    🌐 Открытая
                  </button>
                  <button onClick={() => setRoomPrivate(true)}
                    className={`py-3 rounded-xl font-black text-xs uppercase transition-all border-2 ${roomPrivate ? 'border-amber-500 bg-amber-500/10 text-amber-300' : 'border-zinc-700 text-zinc-500'}`}>
                    🔒 По паролю
                  </button>
                </div>
                <p className="text-[10px] text-zinc-600 leading-relaxed">
                  {roomPrivate
                    ? 'Комната появится в списке, но войти сможет только тот, кто знает пароль.'
                    : 'Комната видна всем в «Открытых комнатах», вход по коду без пароля.'}
                </p>
                {roomPrivate && (
                  <input value={roomPassword} onChange={e => setRoomPassword(e.target.value)} maxLength={32}
                    type="text" autoComplete="off" placeholder="Пароль комнаты (мин. 4 символа)"
                    className="w-full bg-black/40 border border-amber-700/50 p-3 rounded-xl text-white font-bold outline-none focus:border-amber-500 placeholder:text-zinc-600"/>
                )}
                <div>
                  <label className="text-[10px] font-black text-zinc-500 uppercase mb-1.5 block">Игроков в комнате (2–8)</label>
                  <div className="flex gap-2">
                    {[2, 3, 4, 5, 6, 8].map(n => (
                      <button key={n} onClick={() => setMaxPlayers(n)}
                        className={`flex-1 py-2.5 rounded-xl font-black text-sm transition-all border-2 ${maxPlayers === n ? 'border-yellow-500 bg-yellow-500/10 text-yellow-300' : 'border-zinc-700 text-zinc-500'}`}>
                        {n}
                      </button>
                    ))}
                  </div>
                </div>

                {/* E-25: длительность матча — игра рассчитана на часы */}
                <div>
                  <label className="text-[10px] font-black text-zinc-500 uppercase mb-1.5 block">Длительность матча</label>
                  <div className="flex gap-1.5 flex-wrap">
                    {[10, 20, 30, 60, 120].map(m => (
                      <button key={m} onClick={() => setRoundMinutes(m)}
                        className={`flex-1 min-w-[56px] py-2.5 rounded-xl font-black text-xs transition-all border-2 ${roundMinutes === m ? 'border-emerald-500 bg-emerald-500/10 text-emerald-300' : 'border-zinc-700 text-zinc-500'}`}>
                        {m < 60 ? `${m} мин` : `${m / 60} ч`}
                      </button>
                    ))}
                  </div>
                  {/* E-28: можно ввести любое время, не только из пресетов */}
                  <div className="flex items-center gap-2 mt-2">
                    <input
                      type="number" min={5} max={180} inputMode="numeric"
                      value={roundMinutes}
                      onChange={e => {
                        const v = Number(e.target.value)
                        if (Number.isFinite(v)) setRoundMinutes(Math.max(5, Math.min(180, Math.round(v))))
                      }}
                      className="w-24 bg-black/40 border border-emerald-700/50 p-2.5 rounded-xl text-white font-black text-center outline-none focus:border-emerald-500"
                    />
                    <span className="text-[11px] text-zinc-400 font-bold">минут (5–180)</span>
                    <div className="ml-auto flex gap-1">
                      {[15, 45, 90].map(m => (
                        <button key={m} onClick={() => setRoundMinutes(m)}
                          className="text-[10px] font-black px-2.5 py-1.5 rounded-lg border border-zinc-700 text-zinc-500 hover:text-emerald-300 hover:border-emerald-600">
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="text-[10px] text-zinc-600 mt-1.5 leading-relaxed">
                    Оптимально <b className="text-zinc-400">30–60 минут</b>: за это время успевают появиться
                    промышленность, танки и ракеты. Можно и 3 часа — матч идёт, пока не истечёт время.
                  </p>
                </div>
              </div>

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
              {/* E-23: пароль нужен только для закрытых комнат; для открытых можно оставить пустым */}
              <div>
                <label className="text-[10px] font-black text-zinc-500 uppercase mb-2 block">Пароль комнаты</label>
                <input value={joinPassword} onChange={e => setJoinPassword(e.target.value)} maxLength={32}
                  type="text" autoComplete="off" placeholder="Если комната закрытая"
                  className="w-full bg-black/30 border border-zinc-700 p-3 rounded-xl text-white font-bold outline-none focus:border-yellow-500 placeholder:text-zinc-600"/>
              </div>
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
                <p className="text-[10px] font-black text-zinc-500 uppercase">Игроки {players.length}/{session?.max_players || 4}</p>
                <div className="flex items-center gap-3">
                  {/* E-22: хост может позвать бота, если людей мало */}
                  {isHost && session.status === 'lobby' && players.length < (session.max_players || 4) && (
                    <button onClick={addBot} disabled={addingBot}
                      className="text-[10px] font-black uppercase px-3 py-1.5 rounded-lg border border-sky-700/60 text-sky-300 hover:text-white hover:border-sky-400 hover:bg-sky-900/30 transition-all disabled:opacity-40">
                      {addingBot ? '⏳' : '🤖 + Бот'}
                    </button>
                  )}
                  <div className="flex gap-1">
                  {Array.from({ length: session.max_players || 4 }, (_, i) => (
                    <div key={i} className={`w-2 h-2 rounded-full ${i < players.length ? 'bg-green-500' : 'bg-zinc-800'}`}/>
                  ))}
                  </div>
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
                          {p.is_bot && <span className="text-[9px] bg-sky-700 text-sky-100 px-2 rounded-full">🤖 БОТ</span>}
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
                {Array.from({ length: Math.max(0, (session.max_players || 4) - players.length) }, (_, i) => (
                  <div key={i} className="border border-dashed border-white/5 rounded-2xl p-4 text-center text-zinc-700">
                    ⏳ Ожидание игрока...
                  </div>
                ))}
              </div>
            </div>

            {error && <div className="bg-red-900/30 p-3 rounded-xl text-red-400 text-center text-sm">⚠️ {error}</div>}
            {pollError && (
              <div className="bg-amber-900/30 border border-amber-600/40 p-2.5 rounded-xl text-amber-200 text-center text-[11px]">
                ⚠️ {pollError}
              </div>
            )}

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
              <button onClick={leaveRoom} disabled={leaving}
                className="bg-red-900/20 hover:bg-red-800/40 border border-red-700/30 px-6 rounded-2xl font-black text-red-400 transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                {leaving ? '⏳ Выходим…' : 'Выйти'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* E-27: онбординг при первом заходе — три шага и «где правила» */}
      {showGuide && (
        <div className="fixed inset-0 z-[600] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 nexus-backdrop">
          <div className="bg-[#12161c] border border-yellow-500/40 rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl nexus-fade-up">
            <p className="text-4xl mb-3 text-center">🗺️</p>
            <h2 className="text-2xl font-black text-white text-center mb-1">Как играть</h2>
            <p className="text-xs text-zinc-500 text-center mb-5">Три шага — и вы в игре</p>

            <div className="space-y-3 mb-6">
              {[
                ['1', 'Основать государство', 'клик по свободной соте → «Создать гос.» (500 $)'],
                ['2', 'Построить казарму', 'клик по своей соте → «Построить». Здания дают добычу и стабильность'],
                ['3', 'Расширяться', 'с солдатом и деньгами клик по соте рядом → «Расширить»'],
              ].map(([n, t, d]) => (
                <div key={n} className="flex gap-3">
                  <span className="shrink-0 w-7 h-7 rounded-full bg-yellow-500 text-black font-black text-sm flex items-center justify-center">{n}</span>
                  <p className="text-sm text-zinc-300"><b className="text-white">{t}</b><br /><span className="text-zinc-500">{d}</span></p>
                </div>
              ))}
            </div>

            <div className="bg-black/40 border border-zinc-800 rounded-2xl p-3 mb-4 text-[11px] text-zinc-400">
              🏆 Побеждает тот, кто <b className="text-zinc-200">уничтожит всех</b> или к концу матча имеет
              <b className="text-zinc-200"> больше всех в казне</b>.
            </div>

            <div className="flex gap-2">
              <button onClick={closeGuide}
                className="flex-1 py-3.5 rounded-2xl bg-yellow-500 hover:bg-yellow-400 text-black font-black">
                Понятно, играем
              </button>
              <Link href="/rules" onClick={closeGuide}
                className="px-4 py-3.5 rounded-2xl border border-zinc-700 text-zinc-300 hover:text-white hover:border-zinc-500 font-bold text-sm">
                Все правила
              </Link>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
