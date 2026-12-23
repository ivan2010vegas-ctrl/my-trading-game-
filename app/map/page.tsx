'use client'
import { useEffect, useRef, useState } from 'react'
import { supabase as sb } from '@/lib/supabase'
import Link from 'next/link'
import FloatingChat from '../components/FloatingChat'
import EventLog from '../components/EventLog'
import { notify, toast, confirmDialog } from '../components/Notifications'
import { ensureAuth } from '@/lib/auth'
import { TankIcon } from './components/TankIcon'
import { ForestDecor, MountainDecor, CapitalFlag, FactorySmoke, DepositIcon, SMOKE_BUILDINGS } from './components/HexDecor'
import { CityBuildings } from './components/CityBuildings'
import { CityRoads } from './components/CityRoads'
import { ExplosionEffect } from './components/ExplosionEffect'
import { TankShellAnimation } from './components/TankShellAnimation'
import {
  SIZE, COLS, ROWS, BUILDING_TYPES, BUILDING_CATEGORIES, INFRA_BUILDING_IDS,
  RESOURCE_ICONS, RESOURCE_TYPES, PLAYER_NAMES, PRESET_COLORS, hexCenter, hexPoints, hexesInRadius,
  hexDistance, areNeighbors, applyServerCosts, type BuildingCostRow, SERVER_BALANCE, stabilityMult, ROUND_DURATION
} from './constants'
import { MapHeader } from './components/MapHeader'
import { ResourcesPanel } from './components/ResourcesPanel'
import { BuildPanel } from './components/BuildPanel'
import { InfoModal } from './components/InfoModal'
import { DipModal } from './components/DipModal'
import { ResourceModal } from './components/ResourceModal'
import { CapturePanel } from './components/CapturePanel'
import { CreateModal } from './components/CreateModal'
import { MicroHexGrid, MicroHexDefs } from './components/MicroHexGrid'

// ── Правила захвата и расширения ──
const CAPTURE_MIN_SOLDIERS = 3      // минимум солдат для захвата чужой территории
const EXPAND_MIN_SOLDIERS  = 1      // минимум солдат для расширения на пустой гекс
const CAPTURE_RADIUS       = 2      // захватывать можно только в радиусе 2 от своих
const EXPAND_RADIUS        = 2      // расширяться тоже только рядом со своими

let soundEnabled = true
function playSound(freq = 440, dur = 0.08, type: OscillatorType = 'sine', vol = 0.12) {
  if (!soundEnabled) return
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    const osc = ctx.createOscillator(); const gain = ctx.createGain()
    osc.type = type; osc.frequency.value = freq
    gain.gain.setValueAtTime(vol, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur)
    osc.connect(gain); gain.connect(ctx.destination)
    osc.start(); osc.stop(ctx.currentTime + dur)
    setTimeout(() => ctx.close(), dur * 1000 + 100)
  } catch {}
}
function playExplosion() {
  if (!soundEnabled) return
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    const buf = ctx.createBuffer(1, ctx.sampleRate * 0.6, ctx.sampleRate)
    const data = buf.getChannelData(0)
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.15))
    const src = ctx.createBufferSource(); src.buffer = buf
    const gain = ctx.createGain(); gain.gain.setValueAtTime(0.4, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6)
    src.connect(gain); gain.connect(ctx.destination); src.start()
    setTimeout(() => ctx.close(), 800)
  } catch {}
}
const sfx = {
  click:   () => playSound(600, 0.07, 'sine', 0.10),
  select:  () => playSound(880, 0.10, 'sine', 0.12),
  build:   () => { playSound(440, 0.1, 'square', 0.08); setTimeout(() => playSound(660, 0.15, 'sine', 0.10), 80) },
  capture: () => { playSound(330, 0.1, 'sawtooth', 0.06); setTimeout(() => playSound(550, 0.2, 'sine', 0.10), 100) },
  error:   () => playSound(180, 0.15, 'sawtooth', 0.10),
  expand:  () => playSound(520, 0.08, 'sine', 0.09),
  launch:  () => { playSound(220, 0.3, 'sawtooth', 0.15); setTimeout(() => playSound(440, 0.2, 'sine', 0.1), 200) },
  explosion: () => playExplosion(),
  cannon:  () => { playSound(300, 0.2, 'sawtooth', 0.2); setTimeout(() => playSound(200, 0.3, 'triangle', 0.15), 50) },
  // E-30: фанфары победы — короткая восходящая последовательность
  victory: () => {
    const notes = [523, 659, 784, 1047]
    notes.forEach((f, i) => setTimeout(() => playSound(f, 0.22, 'triangle', 0.16), i * 160))
    setTimeout(() => playSound(1319, 0.5, 'sine', 0.14), 680)
  },
}


// ── Тексты ошибок серверных операций ──
const DB_NOT_UPDATED = '⚠ База данных не обновлена: выполните supabase-p0-complete.sql в Supabase (SQL Editor).'

/** Превращает сырую ошибку RPC в понятный игроку текст. */
function rpcErrorText(prefix: string, message: string): string {
  if (/schema cache|could not find the function|does not exist|permission denied for function/i.test(message)) {
    return DB_NOT_UPDATED
  }
  return `${prefix}: ${message}`
}

/**
 * C-05/E-17: цена следующего гекса — та же формула, что в claim_territory:
 *   500 × (1 + 0.25 × (занято гексов − 1))
 * Раньше клиент везде показывал фиксированные «500$», хотя 5-й гекс стоит 1000$,
 * и игрок видел «не хватает ресурсов», имея 817$ при цене 1000$.
 */
function claimCost(ownedHexes: number): number {
  return Math.round(500 * (1 + 0.25 * Math.max(0, ownedHexes - 1)))
}

/** F-05: понятная причина, почему карта не загрузилась */
function describeMapError(err: any): string {
  const msg = String(err?.message || err || '')
  if (/failed to fetch|network|load failed|timeout|abort/i.test(msg))
    return 'нет связи с сервером. Проверьте интернет и нажмите «Повторить».'
  if (/jwt|session|api key|api_key/i.test(msg))
    return 'сессия входа не подтвердилась. Обновите страницу (F5) и войдите заново.'
  if (/permission|42501|row-level security/i.test(msg))
    return 'сервер отклонил чтение карты (права доступа).'
  return msg || 'неизвестная ошибка сервера.'
}

/** Причина отказа claim_territory (основание / расширение). */
function claimFailText(reason: string | undefined, what: string, need?: { money?: number; soldiers?: number }): string {
  switch (reason) {
    case 'game_finished':   return '🏁 Партия уже завершена.'
    case 'occupied':        return '❌ Этот гекс уже занят — выберите другой.'
    case 'too_far':         return '❌ Слишком далеко от ваших земель (нужно в радиусе 2).'
    case 'no_settlement':   return '❌ Сначала основайте государство.'
    case 'already_founded': return '❌ Государство уже основано — используйте «Расширить».'
    case 'out_of_bounds':   return '❌ Гекс за пределами карты.'
    case 'no_resources': {
      // Сервер присылает точные числа (need_money / need_soldiers) — показываем их
      const parts = [
        need?.money    ? `$${need.money}`        : '',
        need?.soldiers ? `${need.soldiers} солдат` : '',
      ].filter(Boolean).join(' и ')
      return `❌ Недостаточно ресурсов для ${what}${parts ? `: нужно ${parts}` : ''}.`
    }
    default:                return `❌ Не удалось выполнить действие (${reason || 'неизвестная причина'}).`
  }
}

/** Причина отказа build_structures. */
function buildFailText(res: any): string {
  switch (res?.reason) {
    case 'game_finished': return '🏁 Партия уже завершена.'
    case 'limit':     return `❌ На гексе уже ${res?.have} из 6 зданий.`
    case 'not_owner': return '❌ Строить можно только на своей территории.'
    case 'no_resources': {
      const need = [
        res?.need_money  > 0 ? `$${res.need_money}`   : '',
        res?.need_bricks > 0 ? `🧱${res.need_bricks}` : '',
        res?.need_steel  > 0 ? `🔩${res.need_steel}`  : '',
        res?.need_energy > 0 ? `⚡${res.need_energy}`  : '',
      ].filter(Boolean).join('  ')
      return `❌ Недостаточно ресурсов. Нужно: ${need || '—'}`
    }
    default: return `❌ Постройка не удалась (${res?.reason || 'неизвестная причина'}).`
  }
}

function RocketAnimation({ from, to, onDone }: { from: {x:number,y:number}; to: {x:number,y:number}; onDone: () => void }) {
  const [progress, setProgress] = useState(0)
  const rafRef = useRef<number | null>(null)
  const startRef = useRef<number>(0)
  const DURATION = 1400

  useEffect(() => {
    const animate = (ts: number) => {
      if (!startRef.current) startRef.current = ts
      const p = Math.min((ts - startRef.current) / DURATION, 1)
      setProgress(p)
      if (p < 1) rafRef.current = requestAnimationFrame(animate)
      else onDone()
    }
    rafRef.current = requestAnimationFrame(animate)
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }
  }, [])

  // плавный разгон и торможение + высокая дуга
  const at = (p: number) => {
    const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2
    return {
      x: from.x + (to.x - from.x) * e,
      y: from.y + (to.y - from.y) * e - Math.sin(e * Math.PI) * 80,
    }
  }
  const head = at(progress)
  const prev = at(Math.max(0, progress - 0.02))
  const next = at(Math.min(1, progress + 0.02))
  const angle = Math.atan2(next.y - prev.y, next.x - prev.x) * 180 / Math.PI

  return (
    <g style={{ pointerEvents: 'none' }}>
      {Array.from({ length: 14 }, (_, i) => {
        const tp = progress - (i + 1) * 0.022
        if (tp < 0) return null
        const q = at(tp)
        return <circle key={i} cx={q.x} cy={q.y} r={2.5 + i * 0.4} fill={i < 3 ? '#f97316' : '#9ca3af'} opacity={(1 - i / 14) * 0.55} />
      })}
      <g transform={`translate(${head.x}, ${head.y}) rotate(${angle})`}>
        <path d={`M-9,-2.5 L${-17 - Math.sin(progress * 60) * 3},0 L-9,2.5 Z`} fill="#fde047" />
        <path d="M-9,-3 L-13,-7 L-4,-3 Z M-9,3 L-13,7 L-4,3 Z" fill="#dc2626" />
        <rect x={-9} y={-3.2} width={15} height={6.4} rx={1.5} fill="#e4e4e7" />
        <path d="M6,-3.2 Q14,0 6,3.2 Z" fill="#dc2626" />
        <circle cx={1} cy={0} r={1.6} fill="#38bdf8" />
      </g>
    </g>
  )
}


export default function MapPage() {
  const [terrain, setTerrain]           = useState<any[]>([])
  const [territories, setTerritories]   = useState<any[]>([])
  const [players, setPlayers]           = useState<any[]>([])
  const [buildings, setBuildings]       = useState<any[]>([])
  const [hexRes, setHexRes]             = useState<any[]>([])
  const [diplomacy, setDiplomacy]       = useState<any[]>([])
  const [mapTanks, setMapTanks]         = useState<any[]>([])
  const [logs, setLogs]                 = useState<string[]>([])
  // Серверный справочник цен (building_costs) — источник истины для цен зданий
  const [serverCosts, setServerCosts]   = useState<BuildingCostRow[] | null>(null)
  const buildBusy = useRef(false)
  const [buildingInFlight, setBuildingInFlight] = useState<string | null>(null)
  // true, если у комнаты нет карты (раньше из-за этого клиент уходил в бесконечный цикл запросов)
  const [terrainMissing, setTerrainMissing] = useState(false)
  // F-05: состояние загрузки и понятная причина, если карта не загрузилась
  const [mapLoading, setMapLoading]       = useState(true)
  const [mapError, setMapError]           = useState('')
  // Состояние текущей игровой сессии (для обработки завершения игры — A-18)
  const [gameSession, setGameSession]   = useState<any>(null)
  const [dismissedFinishModal, setDismissedFinishModal] = useState(false)
  // E-30: фанфары звучат один раз на партию
  const victoryPlayedRef = useRef<string | null>(null)
  const [realAdmin, setRealAdmin]       = useState(false)

  // Состояния для истории событий
  const [events, setEvents]             = useState<any[]>([])
  const [showEventLog, setShowEventLog] = useState(false)

  const [expandMode, setExpandMode]     = useState(false)
  const [expandId, setExpandId]         = useState<string | null>(null)
  const [deleteMode, setDeleteMode]     = useState(false)
  const [ctxMenu, setCtxMenu]           = useState<any>(null)

  const [rocketMode, setRocketMode]     = useState(false)
  const [rocketSrc, setRocketSrc]       = useState<{col:number,row:number}|null>(null)
  const [rocketTarget, setRocketTarget] = useState<{col:number,row:number}|null>(null)
  const [rocketAnim, setRocketAnim]     = useState<{from:{x:number,y:number},to:{x:number,y:number}}|null>(null)
  const [explosionCells, setExplosionCells] = useState<{col:number,row:number}[]>([])
  const [redFlashCells, setRedFlashCells] = useState<{col:number,row:number}[]>([])

  const [tankMoveMode, setTankMoveMode] = useState(false)
  const [selectedTank, setSelectedTank] = useState<any>(null)

  // Состояния для стрельбы танка
  const [tankFireMode, setTankFireMode] = useState(false)
  const [firingTank, setFiringTank]     = useState<any>(null)
  const [tankTarget, setTankTarget]     = useState<{col:number,row:number}|null>(null)
  const [tankFireAnim, setTankFireAnim] = useState<{from:{x:number,y:number},to:{x:number,y:number}}|null>(null)

  const [captureMode, setCaptureMode]   = useState(false)
  const [capturePanel, setCapturePanel] = useState<any>(null)

  const [createModal, setCreateModal]   = useState<any>(null)
  const [buildPanel, setBuildPanel]     = useState<any>(null)
  const [buildTab, setBuildTab]         = useState<'military'|'infrastructure'|'industry'>('industry')
  const [buildCount, setBuildCount]     = useState(1)
  const [infoModal, setInfoModal]       = useState<any>(null)
  const [dipModal, setDipModal]         = useState<any>(null)
  const [resourceModal, setResourceModal] = useState<any>(null)
  const [resourcesPanel, setResourcesPanel] = useState(false)
  const [statsPanel, setStatsPanel]     = useState(false)
  const [rocketPanel, setRocketPanel]   = useState<any>(null)
  const [tankPanel, setTankPanel]       = useState<any>(null)
  const [demolishPanel, setDemolishPanel] = useState<any>(null)

  const [selPlayer, setSelPlayer] = useState('')
  const [selColor, setSelColor]   = useState('#ef4444')
  const [myGP, setMyGP]           = useState<any>(null)
  const [timeLeft, setTimeLeft]   = useState(-1)   // -1 = тик ещё не наблюдали
  // F-05: сколько секунд до конца раунда (сервер завершает партию через ROUND_DURATION)
  const [roundLeft, setRoundLeft] = useState<number | null>(null)
  const lastTickAt   = useRef<number | null>(null)
  const prevTickSnap = useRef<number[] | null>(null)
  // E-16: чтобы не засыпать игрока одинаковыми ошибками тика — не чаще раза в минуту
  const tickErrorAt  = useRef(0)
  const [soundOn, setSoundOn]     = useState(true)

  const [myResources, setMyResources] = useState({
    bricks:0,steel:0,energy:0,bombs:0,details:0,tax:0,population:0,soldiers:0,rockets:0,tanks:0,
    bricksPerCycle:0,steelPerCycle:0,energyPerCycle:0,bombsPerCycle:0,detailsPerCycle:0,
    taxPerCycle:0,popPerCycle:0,soldiersPerCycle:0,rocketsPerCycle:0,tanksPerCycle:0,
    productionCosts:{bricks:0,steel:0,energy:0},
    businessCount:0, detailsNeed:0, supplyRatio:1, upkeepPerCycle:0, planesPerCycle:0,
  })
  const [bonusSources, setBonusSources] = useState({ brickTerritories:0,steelTerritories:0,energyTerritories:0,energyExtra:0 })
  const [cityAnimCounts, setCityAnimCounts] = useState<Record<string,number>>({})

  // Добавляем ref для контейнера карты
  const mapContainerRef = useRef<HTMLDivElement>(null)

  // E-26: карта НЕ уменьшается — её двигают и приближают двумя пальцами.
  // Один палец/мышь — панорамирование, два пальца — зум, клик без движения — меню гекса.
  const [view, setView] = useState({ s: 1, x: 0, y: 0 })
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const gestureRef = useRef({ mode: 'none' as 'none' | 'pan' | 'pinch', dist: 0, scale: 1, cx: 0, cy: 0, tx: 0, ty: 0, moved: false })
  const lastGestureAt = useRef(0)
  const clampScale = (s: number) => Math.min(3, Math.max(0.4, s))

  useEffect(() => {
    // на телефоне стартуем чуть отдалённо, чтобы карту было видно целиком
    if (typeof window !== 'undefined' && window.innerWidth < 720) setView({ s: 0.55, x: 0, y: 0 })
  }, [])

  const mapPointerDown = (e: React.PointerEvent) => {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gestureRef.current
    const pts = [...pointersRef.current.values()]
    if (pts.length === 2) {
      g.mode = 'pinch'
      g.dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1
      g.scale = view.s
      g.cx = (pts[0].x + pts[1].x) / 2
      g.cy = (pts[0].y + pts[1].y) / 2
      g.tx = view.x; g.ty = view.y
      g.moved = true
    } else if (pts.length === 1) {
      g.mode = 'pan'
      g.cx = e.clientX; g.cy = e.clientY
      g.tx = view.x; g.ty = view.y
      g.moved = false
    }
  }

  const mapPointerMove = (e: React.PointerEvent) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gestureRef.current
    const pts = [...pointersRef.current.values()]
    if (g.mode === 'pinch' && pts.length >= 2) {
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1
      const s = clampScale(g.scale * (dist / g.dist))
      const mx = (pts[0].x + pts[1].x) / 2, my = (pts[0].y + pts[1].y) / 2
      setView({ s, x: g.tx + (mx - g.cx), y: g.ty + (my - g.cy) })
      g.moved = true
      lastGestureAt.current = Date.now()
    } else if (g.mode === 'pan' && pts.length === 1) {
      const dx = e.clientX - g.cx, dy = e.clientY - g.cy
      if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true
      if (g.moved) {
        setView(v => ({ ...v, x: g.tx + dx, y: g.ty + dy }))
        lastGestureAt.current = Date.now()
      }
    }
  }

  const mapPointerUp = (e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId)
    const g = gestureRef.current
    if (g.moved) lastGestureAt.current = Date.now()
    const pts = [...pointersRef.current.values()]
    if (pts.length === 1) {
      g.mode = 'pan'
      g.cx = pts[0].x; g.cy = pts[0].y
      g.tx = view.x; g.ty = view.y
      g.moved = false
    } else if (pts.length === 0) {
      g.mode = 'none'; g.moved = false
    }
  }

  const zoomBy = (delta: number) => setView(v => ({ ...v, s: clampScale(v.s + delta) }))
  // Таймеры анимации городов — чтобы очищать их при размонтировании
  const cityTimers = useRef<ReturnType<typeof setTimeout>[]>([])

  // Здания с актуальными (серверными) ценами
  const buildingTypes = applyServerCosts(BUILDING_TYPES, serverCosts)

  // id игрока для серверных операций: сервер сверяет его с владельцем аккаунта
  const myPlayerId = (): string | null => myGP?.id || localStorage.getItem('mapPlayerId')

  const doUpgrade = async (building: any) => {
    if (!myGP || building.owner_id !== myGP.id) {
      sfx.error()
      toast.error('Это не ваше здание!')
      return
    }
    const bt = buildingTypes.find(t => t.id === building.building_type)
    if (!bt) return

    const currentLevel = building.level || 1
    if (currentLevel >= 3) {
      sfx.error()
      toast.warning('Максимальный уровень здания — 3')
      return
    }

    // A-12: Улучшение выполняется одной серверной RPC с проверкой владельца, цены и лимита 3
    const { data: upRes, error: upErr } = await sb.rpc('upgrade_building', {
      p_building_id: building.id,
      p_player_id: myPlayerId(),
    })
    if (upErr) {
      sfx.error()
      notify(rpcErrorText('Ошибка улучшения', upErr.message))
      return
    }
    if (!(upRes as any)?.ok) {
      sfx.error()
      const reason = (upRes as any)?.reason
      if (reason === 'max_level') toast.warning('Максимальный уровень здания — 3')
      else if (reason === 'game_finished') toast.warning('Партия уже завершена')
      else if (reason === 'no_resources') toast.error('Недостаточно ресурсов для улучшения!')
      else toast.error('Не удалось улучшить здание')
      return
    }

    const newLevel = Number((upRes as any)?.level || currentLevel + 1)
    sfx.build()
    fetchAll()
    toast.success(`${bt.label} улучшено до Ур.${newLevel}!`)
    addLog(`⬆️ Здание ${bt.label} улучшено до ${newLevel} уровня на (${building.hex_x},${building.hex_y})`)
    addEvent('success', '⬆️ Улучшение', `${bt.label} улучшен до ${newLevel} уровня на (${building.hex_x},${building.hex_y})`, { building: building.id, level: newLevel })
  }

  // Функция для записи события в БД
  const addEvent = async (type: string, title: string, message: string, data?: any) => {
    if (!myGP) return
    try {
      // Запись в журнал — только через сервер (прямой INSERT закрыт)
      const { data: res, error } = await sb.rpc('log_my_event', {
        p_type: type,
        p_title: title,
        p_message: message,
        p_data: data || {},
        p_player_id: myGP.id,
      })
      if (error) console.error('Error adding event:', error)
      // E-11: сервер возвращает вставленную запись — кладём её сразу (без перечитывания
      // всего списка), а дубль из realtime отсеиваем по id. Раньше после вставки шёл
      // полный refetch, и realtime добавлял то же событие второй раз (дубли ключей).
      const row = (res as any)?.event
      if (row?.id) {
        setEvents(prev => [row, ...prev.filter(e => e.id !== row.id)].slice(0, 50))
      } else {
        fetchEvents()
      }
    } catch (e) {
      console.error('addEvent error:', e)
    }
  }

  // Загрузка событий текущего игрока
  const fetchEvents = async () => {
    if (!myGP) return
    const { data, error } = await sb
      .from('event_log')
      .select('*')
      .eq('player_id', myGP.id)
      .order('created_at', { ascending: false })
      .limit(50)
    if (!error && data) setEvents(data)
  }

  /** E-11: вставка события из realtime — по id, без дублей */
  const prependEvent = (row: any) => {
    if (!row?.id) return
    setEvents(prev => (prev.some(e => e.id === row.id) ? prev : [row, ...prev].slice(0, 50)))
  }

  // ── Проверка правил захвата/расширения ──
  // Возвращает { ok, reason } — можно ли захватить этот гекс.
  const canCapture = (col: number, row: number, opts?: { expand?: boolean }): { ok: boolean; reason?: string } => {
    const me = players.find(p => p.id === myGP?.id) || myGP
    if (!me) return { ok: false, reason: 'Игрок не найден' }

    // 1. Сначала нужно основать поселение — нельзя захватывать без своих территорий
    const myTerrs = territories.filter(t => t.owner_id === me.id)
    if (myTerrs.length === 0) {
      return { ok: false, reason: 'Сначала основайте поселение (меню → Основать государство)' }
    }

    // 2. Захватывать можно только рядом со своими территориями
    const radius = opts?.expand ? EXPAND_RADIUS : CAPTURE_RADIUS
    const nearOwn = myTerrs.some(t => hexDistance(t.x, t.y, col, row) <= radius)
    if (!nearOwn) {
      return { ok: false, reason: `Слишком далеко от ваших земель (нужно в радиусе ${radius})` }
    }

    // 3. Нужны солдаты
    const needSoldiers = opts?.expand ? EXPAND_MIN_SOLDIERS : CAPTURE_MIN_SOLDIERS
    if ((me.soldiers || 0) < needSoldiers) {
      return { ok: false, reason: `Нужно минимум ${needSoldiers} солдат (у вас ${Math.floor(me.soldiers || 0)})` }
    }

    // 4. E-17: цена гекса растёт с числом своих гексов (C-05) — проверяем ДО запроса
    //    и говорим точную сумму, иначе игрок видит «не хватает 500$», имея 817$ при цене 1000$.
    if (opts?.expand) {
      const cost = claimCost(myTerrs.length)
      const money = Number(me.money || 0)
      if (money < cost) {
        return { ok: false, reason: `Следующий гекс стоит $${cost} (у вас $${Math.floor(money)}). Соберите налоги или подождите тик.` }
      }
    }

    return { ok: true }
  }

  const fetchAll = async () => {
    const sid = localStorage.getItem('gameSessionId')
    const sessPromise = sid
      ? sb.from('game_sessions').select('*').eq('id', sid).maybeSingle()
      : Promise.resolve({ data: null })

    // E-03: все выборки карты ограничены ТЕКУЩЕЙ комнатой на сервере (а не только фильтром на клиенте).
    // Строки со session_id IS NULL — старые общие данные (легаси), их разрешает комнатаNULL-политика БД.
    const roomQuery = (table: string, cols = '*') => {
      const q = sb.from(table).select(cols)
      return sid ? q.or(`session_id.eq.${sid},session_id.is.null`) : q
    }
    const playersQuery = sid
      ? sb.from('players').select('*').or(`game_session_id.eq.${sid},game_session_id.is.null`)
      : sb.from('players').select('*')

    // F-05: раньше ошибки запросов терялись (брали только data), и при сбое сети
    // карта просто оказывалась пустой без объяснения. Теперь показываем причину.
    setMapLoading(true)
    const rs = await Promise.all([
      roomQuery('territories'),
      playersQuery,
      roomQuery('buildings').neq('status','destroyed'),
      roomQuery('hex_resources'),
      // В таблице diplomacy НЕТ колонки session_id (изоляция обеспечивается серверной RLS-политикой diplomacy_read_room).
      // Попытка фильтровать её по session_id вызывала HTTP 400 при каждом fetchAll().
      sb.from('diplomacy').select('*'),
      roomQuery('map_tanks'),
      roomQuery('map_terrain'),
      sb.from('building_costs').select('*'),
      sessPromise,
    ])
    const errs = rs.map((r: any) => r?.error).filter(Boolean)
    setMapError(errs.length ? describeMapError(errs[0]) : '')
    setMapLoading(false)
    const [{ data:t },{ data:p },{ data:b },{ data:hr },{ data:dip },{ data:mt },{ data:terrData },{ data:costs },{ data:sess }] = rs as any[]
    if (sess) setGameSession(sess)
    // Фильтруем объекты по текущей комнате (если задана), сохраняя совместимость с общими строками (session_id === null)
    if (t) setTerritories(sid ? t.filter((row: any) => !row.session_id || row.session_id === sid) : t)
    if (p) {
      const roomPlayers = sid ? p.filter((pl: any) => !pl.game_session_id || pl.game_session_id === sid) : p
      setPlayers(roomPlayers.length > 0 ? roomPlayers : p)
      setMyGP((prev:any) => prev ? p.find((pl:any)=>pl.id===prev.id)||prev : null)
    }
    if (b) setBuildings(sid ? b.filter((row: any) => !row.session_id || row.session_id === sid) : b)
    if (hr) setHexRes(sid ? hr.filter((row: any) => !row.session_id || row.session_id === sid) : hr)
    if (dip) setDiplomacy(dip)
    if (mt) setMapTanks(sid ? mt.filter((row: any) => !row.session_id || row.session_id === sid) : mt)
    if (costs && costs.length > 0) setServerCosts(costs as BuildingCostRow[])
    if (terrData) {
      // Карта создаётся СЕРВЕРОМ. Раньше при пустой карте клиент вызывал
      // init_session_map (клиенту она недоступна) и тут же снова fetchAll —
      // бесконечный цикл запросов. Теперь просто показываем понятное сообщение.
      const roomTerrain = sid ? terrData.filter((row: any) => !row.session_id || row.session_id === sid) : terrData
      const effectiveTerrain = roomTerrain.length > 0 ? roomTerrain : terrData
      setTerrainMissing(effectiveTerrain.length === 0)
      if (effectiveTerrain.length > 0) setTerrain(effectiveTerrain)
    }
  }

  useEffect(() => {
    const savedId = localStorage.getItem('mapPlayerId')
    if (!savedId) { window.location.href = '/lobby'; return }

    let disposed = false
    let activeChannel: ReturnType<typeof sb.channel> | null = null

    // A-17: Сначала дожидаемся входа в Auth, а при сетевой ошибке НЕ стираем localStorage!
    ;(async () => {
      await ensureAuth()
      if (disposed) return
      const { data, error } = await sb.from('players').select('*').eq('id', savedId).maybeSingle()
      if (disposed) return
      if (error) {
        console.error('Ошибка загрузки государства:', error)
        toast.warning('Временный сбой связи с сервером. Ваше государство сохранено — обновите страницу при восстановлении сети.')
      } else if (data) {
        setMyGP(data)
        if (data.game_session_id && !localStorage.getItem('gameSessionId')) {
          localStorage.setItem('gameSessionId', data.game_session_id)
        }
      } else {
        // Запись действительно удалена из базы
        localStorage.removeItem('mapPlayerId')
        localStorage.removeItem('gameSessionId')
        window.location.href = '/lobby'
        return
      }
      const { data: adm } = await sb.rpc('is_admin')
      if (!disposed && adm === true) setRealAdmin(true)
      await fetchAll()
      if (disposed) return

      // E-03: Подписываемся ПОСЛЕ ensureAuth() и восстановления gameSessionId,
      // чтобы канал открывался с валидным JWT (RLS требует authenticated).
      // ВАЖНО: у таблицы diplomacy НЕТ колонки session_id — передача фильтра
      // session_id=eq.<sid> для diplomacy ломала подписку всего канала map-rt-v3!
      const sid = localStorage.getItem('gameSessionId')
      const roomFilter = (table: string, column: string) =>
        sid ? { event: '*' as const, schema: 'public' as const, table, filter: `${column}=eq.${sid}` }
            : { event: '*' as const, schema: 'public' as const, table }
      const forRoom = (p: any, column: string) => !sid || p.eventType === 'DELETE' || (!!p.new?.[column] && p.new[column] === sid)

      activeChannel = sb.channel(`map-rt-v3-${sid ?? 'global'}`)
        .on('postgres_changes', roomFilter('territories', 'session_id'),   p => { if (forRoom(p, 'session_id')) applyChange('territories', p) })
        .on('postgres_changes', roomFilter('buildings', 'session_id'),     p => { if (forRoom(p, 'session_id')) applyChange('buildings', p) })
        .on('postgres_changes', roomFilter('hex_resources', 'session_id'), p => { if (forRoom(p, 'session_id')) applyChange('hex_resources', p) })
        .on('postgres_changes', roomFilter('players', 'game_session_id'), p => { if (forRoom(p, 'game_session_id')) applyChange('players', p) })
        .on('postgres_changes', roomFilter('map_tanks', 'session_id'),     p => { if (forRoom(p, 'session_id')) applyChange('map_tanks', p) })
        .on('postgres_changes', roomFilter('map_terrain', 'session_id'),   p => { if (forRoom(p, 'session_id')) applyChange('map_terrain', p) })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'diplomacy' }, p => applyChange('diplomacy', p))
        .on('postgres_changes', sid ? { event: '*', schema: 'public', table: 'game_sessions', filter: `id=eq.${sid}` }
                                    : { event: '*', schema: 'public', table: 'game_sessions' }, p => applyChange('game_sessions', p))
        .subscribe()
    })()

    // ── Realtime: обновляем ТОЛЬКО изменившуюся таблицу ──
    // Раньше на любое изменение перезагружались все 7 таблиц сразу —
    // это вызывало "мигание" карты и рассинхрон между игроками.
    const applyChange = (table: string, payload: any) => {
      const ev = payload.eventType
      const row = payload.new
      const old = payload.old

      const upsert = (list: any[], item: any, key = 'id') => {
        if (!item) return list
        const i = list.findIndex(x => x[key] === item[key])
        if (i === -1) return [...list, item]
        const copy = list.slice(); copy[i] = item; return copy
      }
      const remove = (list: any[], item: any, key = 'id') =>
        item ? list.filter(x => x[key] !== item[key]) : list

      if (table === 'territories') {
        if (ev === 'DELETE') setTerritories(l => remove(l, old))
        else setTerritories(l => upsert(l, row))
      } else if (table === 'buildings') {
        if (ev === 'DELETE') setBuildings(l => remove(l, old))
        else setBuildings(l => upsert(l, row))
      } else if (table === 'hex_resources') {
        if (ev === 'DELETE') setHexRes(l => remove(l, old))
        else setHexRes(l => upsert(l, row))
      } else if (table === 'players') {
        if (ev === 'DELETE') {
          setPlayers(l => remove(l, old))
        } else {
          setPlayers(l => upsert(l, row))
          // Обновляем и «своего» игрока, чтобы деньги/армия были актуальны
          setMyGP((prev: any) => (prev && row && prev.id === row.id) ? row : prev)
        }
      } else if (table === 'map_tanks') {
        if (ev === 'DELETE') setMapTanks(l => remove(l, old))
        else setMapTanks(l => upsert(l, row))
      } else if (table === 'map_terrain') {
        if (ev === 'DELETE') setTerrain(l => remove(l, old))
        else setTerrain(l => upsert(l, row))
      } else if (table === 'diplomacy') {
        if (ev === 'DELETE') setDiplomacy(l => remove(l, old))
        else setDiplomacy(l => upsert(l, row))
      } else if (table === 'game_sessions') {
        const sid = localStorage.getItem('gameSessionId')
        if (row && (!sid || row.id === sid)) {
          setGameSession(row)
          if (row.status === 'finished') setDismissedFinishModal(false)
        }
      }
    }

    return () => {
      disposed = true
      if (activeChannel) sb.removeChannel(activeChannel)
    }
  }, [])

  // Подписка на новые события
  useEffect(() => {
    if (!myGP) return
    fetchEvents()
    const subscription = sb
      .channel('event-log')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'event_log', filter: `player_id=eq.${myGP.id}` },
        (payload) => {
          // E-11: дедупликация по id (событие могло прийти из ответа RPC и из realtime)
          prependEvent(payload.new)
        }
      )
      .subscribe()

    return () => {
      sb.removeChannel(subscription)
    }
    // Зависимость по id, а не по объекту: myGP пересоздаётся при каждом
    // обновлении игрока (раз в минуту и чаще), и канал рвался бы заново,
    // теряя события в момент переподключения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myGP?.id])

  useEffect(() => {
    const h = () => setCtxMenu(null)
    window.addEventListener('click', h)
    // F-06: Esc тоже закрывает меню (раньше закрыть можно было только кликом)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setCtxMenu(null); setDeleteMode(false); setExpandMode(false) } }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', h)
      window.removeEventListener('keydown', onKey)
    }
  },[])

  // Города появляются постепенно + распространение на соседей
  useEffect(() => {
    territories.forEach(t => {
      const stab = t.stability || 0
      const targetCount = stab >= 100 ? 3 : stab >= 75 ? 2 : stab >= 50 ? 1 : 0
      const key = `${t.x}_${t.y}`
      const current = cityAnimCounts[key] ?? 0
      
      if (targetCount > current) {
        // Задержка считается ОДИН раз на весь цикл — иначе здание №2
        // могло появиться раньше здания №1 (задержки не упорядочены).
        const baseDelay = Math.random() * 3000 + 500
        for (let i = current; i < targetCount; i++) {
          const timer = setTimeout(() => {
            setCityAnimCounts(prev => ({ ...prev, [key]: Math.max(prev[key]??0, i+1) }))
          }, baseDelay * (i - current + 1))
          cityTimers.current.push(timer)
        }
      }
      
      // Если стабильность 100 — распространяем города на соседние гексы
      if (stab >= 100) {
        const neighbors = [
          {dx:-1,dy:0},{dx:1,dy:0},{dx:0,dy:-1},{dx:0,dy:1},{dx:-1,dy:-1},{dx:1,dy:1}
        ]
        neighbors.forEach(({dx,dy}) => {
          const nx = t.x + dx, ny = t.y + dy
          if (nx >= 0 && nx < COLS && ny >= 0 && ny < ROWS) {
            const neighborTerr = territories.find(nt => nt.x === nx && nt.y === ny)
            if (neighborTerr && neighborTerr.owner_id === t.owner_id) {
              const nkey = `${nx}_${ny}`
              const nStab = neighborTerr.stability || 0
              if (nStab >= 50 && !cityAnimCounts[nkey]) {
                const delay = Math.random() * 10000 + 2000
                const timer = setTimeout(() => {
                  setCityAnimCounts(prev => ({ ...prev, [nkey]: 1 }))
                }, delay)
                cityTimers.current.push(timer)
              }
            }
          }
        })
      }
    })
    // Чистим таймеры при размонтировании, иначе они копятся
    return () => { cityTimers.current.forEach(clearTimeout); cityTimers.current = [] }
  }, [territories])

  // 4-е здание появляется после 100%
  useEffect(() => {
    territories.forEach(t => {
      const key = `${t.x}_${t.y}`
      if ((t.stability||0) >= 100 && (cityAnimCounts[key]??0) === 3) {
        const delay = Math.random() * 9000 + 1000
        const timer = setTimeout(() => {
          setCityAnimCounts(prev => {
            if ((prev[key]??0) >= 4) return prev
            return { ...prev, [key]: 4 }
          })
        }, delay)
        cityTimers.current.push(timer)
      }
    })
  }, [territories, cityAnimCounts])

  // A-14: Стабильность пересчитывается триггером на сервере (trg_buildings_recalc_stability);
  // клиент больше не перезаписывает territories.stability напрямую.
  const recalculateAllStability = async () => {
    await fetchAll()
  }

  useEffect(() => {
    // Тик производства ГЛОБАЛЬНЫЙ (app/components/GlobalProduction.tsx, считает сервер).
    // Инициализируем отметку последнего тика из sessionStorage или текущего момента,
    // и синхронизируемся по событиям GlobalProduction + Realtime.
    try {
      const savedTs = Number(sessionStorage.getItem('nexusLastTickAt'))
      if (savedTs > 0 && Date.now() - savedTs < SERVER_BALANCE.TICK_SECONDS * 1000) {
        lastTickAt.current = savedTs
      } else if (lastTickAt.current === null) {
        lastTickAt.current = Date.now()
      }
    } catch {
      if (lastTickAt.current === null) lastTickAt.current = Date.now()
    }

    const onEconomyTick = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail
      if (!detail) return
      const now = Date.now()
      if (detail.ok) {
        lastTickAt.current = now
        setTimeLeft(SERVER_BALANCE.TICK_SECONDS)
        fetchAll()
      } else if (detail.reason === 'too_soon') {
        if (typeof detail.nextIn === 'number' && detail.nextIn > 0) {
          lastTickAt.current = now - Math.max(0, SERVER_BALANCE.TICK_SECONDS - detail.nextIn) * 1000
        } else if (
          lastTickAt.current === null ||
          now - lastTickAt.current >= SERVER_BALANCE.TICK_SECONDS * 1000
        ) {
          // Если сервер ещё не вернул next_in, но отсчёт дошёл до 0:00 и сервер ответил too_soon,
          // сдвигаем цикл на шаг опроса (15 с), чтобы таймер не зависал на 0:00.
          lastTickAt.current = now - (SERVER_BALANCE.TICK_SECONDS - 15) * 1000
        }
      } else if (detail.reason === 'session_finished' || detail.reason === 'round_finished') {
        fetchAll()
      } else {
        // E-16: тик не прошёл по другой причине (ошибка базы, нет сессии, не участник).
        // Раньше здесь просто ничего не происходило: таймер навсегда замирал на 0:00,
        // ресурсы не росли, и понять причину было нельзя.
        setTimeLeft(-1)
        if (Date.now() - tickErrorAt.current > 60_000) {
          tickErrorAt.current = Date.now()
          toast.error(
            detail.reason === 'rpc_error'
              ? `Экономика не тикает: ${detail.message || 'ошибка базы'}`
              : detail.reason === 'not_member'
                ? 'Экономика не тикает: ваше государство не в этой комнате'
                : detail.reason === 'game_finished'
                  ? 'Партия завершена — экономика остановлена'
                  : 'Экономика не тикает: нет активной комнаты'
          )
        }
      }
    }

    window.addEventListener('nexus:economy-tick', onEconomyTick)

    const interval = setInterval(() => {
      if (lastTickAt.current === null) { setTimeLeft(-1); return }
      const elapsed = Math.floor((Date.now() - lastTickAt.current) / 1000)
      const remaining = Math.max(0, SERVER_BALANCE.TICK_SECONDS - elapsed)
      setTimeLeft(remaining)
      if (remaining === 0) {
        window.dispatchEvent(new Event('nexus:request-economy-tick'))
      }
    }, 1000)

    return () => {
      window.removeEventListener('nexus:economy-tick', onEconomyTick)
      clearInterval(interval)
    }
  }, [])

  // F-05: отсчёт до конца раунда. Сервер завершает партию через ROUND_DURATION
  // секунд после started_at (правило C-09), но игрок этого не видел: в шапке была
  // только минутная шкала тика, а он думал, что она и есть время партии.
  useEffect(() => {
    const started = gameSession?.started_at ? new Date(gameSession.started_at).getTime() : null
    if (!started || gameSession?.status !== 'active') { setRoundLeft(null); return }
    // E-25: длительность задаётся при создании комнаты (round_seconds);
    // ROUND_DURATION — запасной вариант для старых комнат и оффлайна.
    const roundSec = Number(gameSession?.round_seconds) || ROUND_DURATION
    const endsAt = started + roundSec * 1000
    const tick = () => setRoundLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)))
    tick()
    const iv = setInterval(tick, 1000)
    return () => clearInterval(iv)
  }, [gameSession?.started_at, gameSession?.status])

  // Определяем момент тика от других клиентов по росту ресурсов, которые увеличивает ТОЛЬКО тик
  // (налоги и население — они не начисляются разовым бонусом при захвате гекса).
  useEffect(() => {
    if (!myGP) return
    const snap = [myGP.tax_reserve, myGP.population].map(v => Number(v) || 0)
    const prev = prevTickSnap.current
    if (prev && snap.some((v, i) => v > prev[i])) {
      lastTickAt.current = Date.now()
      try { sessionStorage.setItem('nexusLastTickAt', String(lastTickAt.current)) } catch {}
    }
    prevTickSnap.current = snap
  }, [myGP])

  const updateLocalResources = () => {
    if (!myGP) return
    const cp = players.find(p=>p.id===myGP.id)||myGP
    const myTerrs  = territories.filter(t=>t.owner_id===cp.id)
    const myBuilds = buildings.filter(b=>b.owner_id===cp.id&&b.status==='completed')

    // ── Зеркало серверного run_economy_tick (см. SERVER_BALANCE в constants.ts) ──
    const B = SERVER_BALANCE
    let bricksPerCycle=0, steelPerCycle=0, energyPerCycle=0, taxPerCycle=0
    let brickCount=0, steelCount=0, energyCount=0

    // 1) база с территорий: зависит от стабильности гекса
    myTerrs.forEach(terr => {
      const m = stabilityMult(terr.stability || 0)
      bricksPerCycle += B.TERRITORY_BASE.bricks * m
      steelPerCycle  += B.TERRITORY_BASE.steel  * m
      energyPerCycle += B.TERRITORY_BASE.energy * m
      taxPerCycle    += B.TERRITORY_BASE.tax    * m
      // 2) месторождение даёт добавку независимо от стабильности
      const res = hexRes.find(r=>r.x===terr.x&&r.y===terr.y)
      if (res?.resource_type==='bricks') { bricksPerCycle += B.DEPOSIT_BONUS.bricks; brickCount++ }
      if (res?.resource_type==='steel')  { steelPerCycle  += B.DEPOSIT_BONUS.steel;  steelCount++ }
      if (res?.resource_type==='energy') { energyPerCycle += B.DEPOSIT_BONUS.energy; energyCount++ }
    })
    setBonusSources({
      brickTerritories: brickCount, steelTerritories: steelCount, energyTerritories: energyCount,
      energyExtra: energyCount * B.DEPOSIT_BONUS.energy,
    })

    // 3) здания (выпуск умножается на уровень)
    let bombsPerCycle=0, detailsPerCycle=0, soldiersPerCycle=0, rocketsPerCycle=0, tanksPerCycle=0, planesPerCycle=0
    let businessCount=0, businessTax=0
    myBuilds.forEach(b => {
      const bt = buildingTypes.find(t=>t.id===b.building_type)
      if(!bt) return
      const lvl = b.level || 1
      const amt = bt.produceAmount * lvl
      if(bt.produces==='bombs')    bombsPerCycle    += amt
      if(bt.produces==='details')  detailsPerCycle  += amt
      if(bt.produces==='energy')   energyPerCycle   += amt
      if(bt.produces==='bricks')   bricksPerCycle   += amt
      if(bt.produces==='steel')    steelPerCycle    += amt
      if(bt.produces==='soldiers') soldiersPerCycle += amt
      if(bt.produces==='rockets')  rocketsPerCycle  += amt
      if(bt.produces==='tanks')    tanksPerCycle    += amt
      if(bt.produces==='planes')   planesPerCycle   += amt
      if(bt.id==='small_business') { businessCount++; businessTax += amt }
    })

    // 4) малый бизнес приносит налог только за ту часть, что обеспечена деталями
    //    (запас на складе + то, что завод произведёт в этом тике)
    const detailsNeed = businessCount * B.DETAILS_PER_BUSINESS
    const detailsAvail = (cp.details_reserve||0) + detailsPerCycle
    const supplyRatio = detailsNeed > 0 ? Math.min(1, detailsAvail / detailsNeed) : 1
    taxPerCycle += Math.round(businessTax * supplyRatio)

    const highStabCount = myTerrs.filter(t=>(t.stability||0)>=50).length
    const popPerCycle = parseFloat((highStabCount*B.POP_PER_STABLE_HEX).toFixed(4))

    // 5) содержание армии списывается деньгами каждый тик
    const upkeepPerCycle = (cp.soldiers||0)*B.UPKEEP.soldiers + (cp.tanks||0)*B.UPKEEP.tanks +
                           (cp.rockets||0)*B.UPKEEP.rockets + (cp.planes||0)*B.UPKEEP.planes

    setMyResources({
      bricks:cp.bricks_reserve||0, steel:cp.steel_reserve||0, energy:cp.energy_reserve||0,
      bombs:cp.bombs_reserve||0,   details:cp.details_reserve||0, tax:cp.tax_reserve||0,
      population:cp.population||0, soldiers:cp.soldiers||0, rockets:cp.rockets||0, tanks:cp.tanks||0,
      bricksPerCycle,steelPerCycle,energyPerCycle,bombsPerCycle,detailsPerCycle,
      taxPerCycle,popPerCycle,soldiersPerCycle,rocketsPerCycle,tanksPerCycle,
      productionCosts:{bricks:0,steel:0,energy:0},
      businessCount, detailsNeed, supplyRatio, upkeepPerCycle, planesPerCycle,
    })
  }
  useEffect(() => { updateLocalResources() },[buildings,territories,hexRes,myGP,players])

  const getT  = (col:number,row:number) => territories.find(t=>t.x===col&&t.y===row)
  const getP  = (id:string) => players.find(p=>p.id===id)
  const getBs = (col:number,row:number) => buildings.filter(b=>b.hex_x===col&&b.hex_y===row&&b.status==='completed')
  const getR  = (col:number,row:number) => hexRes.find(r=>r.x===col&&r.y===row)
  const getTerrain = (col:number,row:number) => terrain.find(t=>t.x===col&&t.y===row)?.terrain || 'plain'
  const getTanksAt = (col:number,row:number) => mapTanks.filter(t=>t.hex_x===col&&t.hex_y===row)
  const addLog = (msg:string) => setLogs(prev=>[msg,...prev].slice(0,12))

  const onHex = async (col:number,row:number,e:React.MouseEvent) => {
    e.stopPropagation()
    // E-26: если только что был зум/панорамирование пальцем — это не клик по гексу
    if (Date.now() - lastGestureAt.current < 350) return
    sfx.click()
    if (gameSession?.status === 'finished') {
      const terr = getT(col, row)
      setInfoModal({ col, row, terr, player: terr ? getP(terr.owner_id) : null })
      return
    }
    const terr = getT(col,row)

    // Режим стрельбы танка
    if (tankFireMode && firingTank) {
      if (areNeighbors(col, row, firingTank.hex_x, firingTank.hex_y)) {
        const targetTerr = getT(col, row)
        if (!targetTerr || targetTerr.owner_id === myGP?.id) {
          sfx.error()
          toast.error('Цель должна быть вражеской территорией!')
          return
        }

        // A-13: Выстрел из танка выполняется через серверную RPC
        const { data: fireRes, error: fireErr } = await sb.rpc('fire_tank', {
          p_tank_id: firingTank.id,
          p_target_x: col,
          p_target_y: row,
          p_player_id: myPlayerId(),
        })
        if (fireErr) {
          sfx.error()
          notify(rpcErrorText('Ошибка выстрела танка', fireErr.message))
          return
        }
        if (!(fireRes as any)?.ok) {
          sfx.error()
          const reason = (fireRes as any)?.reason
          toast.error(
            reason === 'too_far'   ? 'Танк может стрелять только по соседнему гексу!' :
            reason === 'not_enemy' ? 'Цель должна быть вражеской территорией!' :
            'Не удалось произвести выстрел'
          )
          return
        }

        setTankTarget({ col, row })
        const fromPos = hexCenter(firingTank.hex_x, firingTank.hex_y)
        const toPos = hexCenter(col, row)
        setTankFireAnim({ from: fromPos, to: toPos })
        sfx.cannon()

        setTimeout(async () => {
          setExplosionCells([{ col, row }])
          setTimeout(() => setExplosionCells([]), 2000)
          setTankFireAnim(null)
          setTankFireMode(false)
          setFiringTank(null)
          fetchAll()
          addLog(`💥 Танк уничтожил укрепления на (${col},${row})`)
          addEvent('danger', '💥 Танковый выстрел', `Танк уничтожил здания на (${col},${row})`, { col, row })
        }, 600)
      } else {
        sfx.error()
        toast.error('Танк может стрелять только по соседнему гексу!')
      }
      return
    }

    if (tankMoveMode && selectedTank) {
      if (terr && terr.owner_id === myGP?.id) {
        const { data: mvRes, error: mvErr } = await sb.rpc('move_tank', {
          p_tank_id: selectedTank.id,
          p_to_x: col,
          p_to_y: row,
          p_player_id: myPlayerId(),
        })
        if (mvErr) {
          sfx.error()
          notify(rpcErrorText('Ошибка перемещения танка', mvErr.message))
        } else if (!(mvRes as any)?.ok) {
          sfx.error()
          toast.error('Танк может двигаться только по своим гексам!')
        } else {
          fetchAll()
          addLog(`🛡️ Танк перемещён на (${col},${row})`)
        }
        setTankMoveMode(false); setSelectedTank(null)
      } else { sfx.error(); toast.error('Танк может двигаться только по своим гексам!') }
      return
    }

    if (rocketMode && rocketSrc) {
      const targetTerr = getT(col,row)
      if (!targetTerr || targetTerr.owner_id === myGP?.id) { sfx.error(); toast.error('Выберите территорию врага!'); return }
      setRocketTarget({col,row})
      return
    }

    if (deleteMode && terr) {
      // Удалять территории может только администратор.
      if (!realAdmin && !myGP?.is_admin) {
        sfx.error()
        toast.error('Удалять территории может только администратор.')
        setDeleteMode(false)
        return
      }
      const okDel = await confirmDialog({
        title: 'Удаление территории',
        message: `Удалить территорию (${col},${row}) вместе со зданиями?`,
        confirmText: 'Удалить',
        danger: true,
      })
      if (!okDel) return

      const { error: delErr } = await sb.rpc('admin_delete_territory', { p_territory: terr.id })
      if (delErr) { sfx.error(); notify(rpcErrorText('Ошибка удаления территории', delErr.message)); return }

      await fetchAll()
      addLog(`🗑 Территория (${col},${row}) удалена`)
      addEvent('warning', '🗑 Территория удалена', `Территория (${col},${row}) удалена администратором`, { col, row })
      return
    }

    if (expandMode && expandId) {
      if (!terr) {
        const player = players.find(p=>p.id===expandId)
        if (!player) return
        // ── Ограничения расширения ──
        const check = canCapture(col, row, { expand: true })
        if (!check.ok) { sfx.error(); toast.error(check.reason || 'Невозможно расшириться'); return }
        sfx.expand()

        // ОДНА серверная операция: списание денег и солдата + занятие гекса.
        // Раньше это были отдельные шаги с «возвратом ресурсов» при ошибке —
        // а возврат клиент мог запросить и без ошибки. Теперь при неудаче
        // транзакция откатывается целиком: списывать и возвращать нечего.

        // Одна серверная операция: проверка владельца и правил (радиус, солдат,
        // границы карты), списание ресурсов и занятие гекса.
        const playerId = myPlayerId()
        if (!playerId) {
          sfx.error()
          toast.error('Не найден ID вашего государства. Вернитесь в лобби и войдите в комнату заново.')
          return
        }
        const { data: claimRes, error: claimErr } = await sb.rpc('claim_territory', {
          p_player_id: playerId,
          p_x: col,
          p_y: row,
          p_capital: false,
          p_soldiers: EXPAND_MIN_SOLDIERS,
        })

        if (claimErr) {
          sfx.error()
          notify(rpcErrorText('Ошибка расширения', claimErr.message))
          return
        }
        if (!(claimRes as any)?.ok) {
          sfx.error()
          notify(claimFailText((claimRes as any)?.reason, 'расширения', {
            money:    Number((claimRes as any)?.need_money) || undefined,
            soldiers: Number((claimRes as any)?.need_soldiers) || undefined,
          }))
          fetchAll()
          return
        }

        // Выключаем режим, иначе можно расширяться бесконечно подряд
        setExpandMode(false); setExpandId(null)
        const res=getR(col,row)
        if(res) applyResourceBonus(expandId,res.resource_type,col,row)
        else fetchAll()
        recalculateAllStability(); addLog(`🟢 Территория (${col},${row}) захвачена`)
        addEvent('success', '🟢 Расширение', `Новая территория (${col},${row})`, { col, row })
      } else if(terr.owner_id===expandId){ setExpandMode(false); setExpandId(null) }
      return
    }

    setCtxMenu({col,row,x:e.clientX,y:e.clientY,terr})
  }

  const ctxDo = (action:string) => {
    const {col,row,terr} = ctxMenu; setCtxMenu(null)
    if(action==='info')   { sfx.select(); setInfoModal({col,row,terr,player:terr?getP(terr.owner_id):null}) }
    if(action==='build')  {
      if(terr){
        if(!myGP||terr.owner_id!==myGP.id){sfx.error();toast.error('Только на своих территориях!');return}
        const freeOnHex = Math.max(0, 6 - getBs(col,row).length)
        if(freeOnHex >= 1) setBuildCount(prev => Math.min(prev, freeOnHex))
        sfx.select(); setBuildPanel({col,row,terr})
      }
    }
    if(action==='expand') { if(terr&&terr.owner_id===myGP?.id){sfx.select();setExpandMode(true);setExpandId(terr.owner_id)}else{sfx.error();toast.error('Только со своей территории!')} }
    if(action==='create') { sfx.select(); setCreateModal({col,row}) }
    if(action==='diplo')  { if(terr){sfx.select();setDipModal({col,row,terr,player:getP(terr.owner_id)})} }
    if(action==='resource'){ setResourceModal({col,row}) }
    if(action==='capture') { if(terr&&terr.owner_id!==myGP?.id){ sfx.select(); setCapturePanel({col,row,terr,player:getP(terr.owner_id)}) } }
    if(action==='rocket') {
      const rocketBuild = getBs(col,row).find(b=>b.building_type==='rocket_launcher')
      if(rocketBuild){ sfx.select(); setRocketPanel({col,row,building:rocketBuild}) }
    }
    if(action==='tank') {
      // В интерфейсе строится «Стратег. завод» (strategic_factory),
      // а не устаревший tank_factory — раньше пункт меню не появлялся
      // никогда, и вся танковая механика была недостижима.
      const tankBuild = getBs(col,row).find(b =>
        b.building_type === 'strategic_factory' || b.building_type === 'tank_factory'
      )
      if(tankBuild){ sfx.select(); setTankPanel({col,row,building:tankBuild}) }
    }
    if(action==='movetank') {
      const tank = getTanksAt(col,row).find(t=>t.owner_id===myGP?.id)
      if(tank){ sfx.select(); setSelectedTank(tank); setTankMoveMode(true) }
    }
    if(action==='tankfire') {
      const tank = getTanksAt(col,row).find(t=>t.owner_id===myGP?.id)
      if(tank){ sfx.select(); setFiringTank(tank); setTankFireMode(true) }
    }
    if(action==='demolish') {
      if(terr && terr.owner_id === myGP?.id) {
        const myBuildings = getBs(col,row).filter(b=>b.owner_id===myGP?.id)
        if(myBuildings.length>0){ sfx.select(); setDemolishPanel({col,row,terr,buildings:myBuildings}) }
      }
    }
  }

  const applyResourceBonus = async (playerId:string,type:string,col:number,row:number) => {
    // Бонус выдаёт СЕРВЕР: он сам проверяет, что гекс принадлежит игроку
    // и что на нём есть месторождение. Клиент больше не решает,
    // сколько ресурсов начислить и за что.
    await sb.rpc('claim_hex_bonus', { p_x: col, p_y: row, p_player_id: myPlayerId() })
    fetchAll()
  }

  const doCreate = async () => {
    if (!myGP || !createModal) return
    const cp = players.find(p => p.id === myGP.id) || myGP

    if (territories.some(t => t.owner_id === myGP.id)) {
      sfx.error(); toast.warning('Государство уже основано! Используйте «Расширить» или «Захватить».')
      setCreateModal(null); return
    }
    if ((cp.money || 0) < 500) { sfx.error(); toast.error('Нужно 500$'); return }

    // Списываем деньги АТОМАРНО — защита от двойного клика
    // ОДНА серверная операция: списание 500$ + основание государства.
    // Раньше при ошибке клиент просил вернуть деньги через add_my_resources —
    // то есть мог попросить возврат и без ошибки.

    const playerId = myPlayerId()
    if (!playerId) {
      sfx.error()
      toast.error('Не найден ID вашего государства. Вернитесь в лобби и войдите в комнату заново.')
      return
    }

    // Сервер сам проверит владельца, доступность гекса и спишет стоимость основания.
    const { data: foundRes, error: foundErr } = await sb.rpc('claim_territory', {
      p_player_id: playerId,
      p_x: createModal.col,
      p_y: createModal.row,
      p_capital: true,
      p_soldiers: 0,
    })

    if (foundErr) {
      sfx.error(); notify(rpcErrorText('Ошибка основания', foundErr.message))
      setCreateModal(null); fetchAll(); return
    }
    if (!(foundRes as any)?.ok) {
      sfx.error()
      notify(claimFailText((foundRes as any)?.reason, 'основания'))
      setCreateModal(null); fetchAll(); return
    }

    const res = getR(createModal.col, createModal.row)
    if (res) await sb.rpc('claim_hex_bonus', { p_x: createModal.col, p_y: createModal.row, p_player_id: playerId })
    sfx.capture(); setCreateModal(null); recalculateAllStability()
    addLog(`🎉 Государство основано на (${createModal.col},${createModal.row})`)
  }

  const doBuild = async (bt: typeof BUILDING_TYPES[0]) => {
    if(!buildPanel) return
    if(buildBusy.current) return   // защита от двойного клика
    buildBusy.current = true
    setBuildingInFlight(bt.id)
    try {
      await doBuildInner(bt)
    } finally {
      buildBusy.current = false
      setBuildingInFlight(null)
    }
  }

  const doBuildInner = async (bt: typeof BUILDING_TYPES[0]) => {
    if(!buildPanel) return
    if(!myGP||buildPanel.terr.owner_id!==myGP.id){ sfx.error(); toast.error('Только на своих территориях!'); return }
    const existingOnHex = getBs(buildPanel.col, buildPanel.row).length
    if(existingOnHex + buildCount > 6){
      sfx.error()
      toast.warning(`На гексе уже ${existingOnHex} из 6 зданий.`)
      return
    }
    const cp = players.find(p=>p.id===myGP.id)||myGP
    const totalBricks = bt.costBricks * buildCount
    const totalSteel  = bt.costSteel  * buildCount
    const totalEnergy = bt.costEnergy * buildCount
    const totalMoney  = bt.costMoney  * buildCount
    if((cp.bricks_reserve||0)<totalBricks||(cp.steel_reserve||0)<totalSteel||(cp.energy_reserve||0)<totalEnergy||(cp.money||0)<totalMoney){
      sfx.error(); toast.error(`Недостаточно ресурсов для ${buildCount} зданий!`); return
    }
    // Массив для вставки больше не нужен: постройку делает серверная
    // функция build_structures — она сама берёт цены из справочника.

    // ── ПОРЯДОК ВАЖЕН ──
    // 1) Сначала атомарно списываем ресурсы. База сама проверит, что их
    //    хватает, поэтому двойной клик не построит дважды.
    // 2) Затем строим. Если вставка упадёт — возвращаем ресурсы.
    // Раньше было наоборот: строили, потом списывали, а при неудаче
    // здания НЕ удалялись — получались бесплатные постройки.
    // ОДНА серверная операция: проверка лимита, списание ресурсов и
    // постройка. Цены берутся из справочника НА СЕРВЕРЕ — клиент их
    // не присылает, иначе можно было бы построить завод за один доллар.
    // Возвраты больше не нужны: при любой ошибке транзакция откатывается.
    const { data: buildRes, error: buildErr } = await sb.rpc('build_structures', {
      p_territory: buildPanel.terr.id,
      p_hex_x: buildPanel.col,
      p_hex_y: buildPanel.row,
      p_type: bt.id,
      p_count: buildCount,
      p_player_id: myPlayerId(),
    })
    if (buildErr) {
      console.error('Build error:', buildErr)
      sfx.error(); notify(rpcErrorText('Ошибка постройки', buildErr.message))
      fetchAll(); return
    }
    if (!(buildRes as any)?.ok) {
      sfx.error()
      notify(buildFailText(buildRes))
      fetchAll(); return
    }

    // Стабильность и модификатор инфраструктуры теперь считает сервер
    // (внутри build_structures) — клиент больше не пишет их напрямую.
    const newStab = Number((buildRes as any)?.stability ?? 0)
    sfx.build(); setBuildPanel(null); fetchAll()
    toast.success(`Построено ×${buildCount} ${bt.label} (стаб. ${newStab}%)`)
    addLog(`🏗️ ×${buildCount} ${bt.label} на (${buildPanel.col},${buildPanel.row}) — стаб.${newStab}%`)
    addEvent('success', '🏗️ Постройка', `Построено ×${buildCount} ${bt.label} на (${buildPanel.col},${buildPanel.row})`, { col: buildPanel.col, row: buildPanel.row, building: bt.id, count: buildCount })
  }

  const doCapture = async () => {
    if(!myGP||!capturePanel) return
    const {col,row} = capturePanel
    const cp = players.find(p=>p.id===myGP.id)||myGP

    const fortOnTarget = getBs(col,row).find(b=>b.building_type==='fortification')
    if(fortOnTarget){ sfx.error(); toast.warning('На этом гексе стоит укрепление! Используйте танк для прорыва.'); setCapturePanel(null); return }

    // ── Ограничения захвата ──
    const check = canCapture(col,row)
    if(!check.ok){ sfx.error(); toast.error(check.reason || 'Невозможно захватить'); return }

    const costMoney    = 800
    const costSoldiers = CAPTURE_MIN_SOLDIERS
    if((cp.money||0)<costMoney||(cp.soldiers||0)<costSoldiers){
      sfx.error(); toast.error(`Для захвата нужно ${costMoney}$ и ${costSoldiers} солдат.`); return
    }

    // A-13: Атомарный захват территории через серверную RPC (без гонок и прямого UPDATE)
    const { data: capRes, error: capErr } = await sb.rpc('capture_territory', {
      p_x: col,
      p_y: row,
      p_player_id: myPlayerId(),
    })
    if (capErr) {
      sfx.error()
      notify(rpcErrorText('Ошибка захвата', capErr.message))
      return
    }
    if (!(capRes as any)?.ok) {
      sfx.error()
      const reason = (capRes as any)?.reason
      if (reason === 'fortified') toast.warning('На этом гексе стоит укрепление! Используйте танк для прорыва.')
      else if (reason === 'too_far') toast.error('Слишком далеко от ваших земель (нужно в радиусе 2).')
      else if (reason === 'no_resources') toast.error(`Для захвата нужно ${costMoney}$ и ${costSoldiers} солдат.`)
      else if (reason === 'game_finished') toast.warning('Партия уже завершена.')
      else toast.warning('Гекс уже занят или больше не доступен — обновите карту.')
      setCapturePanel(null); fetchAll(); return
    }

    sfx.capture(); setCapturePanel(null); fetchAll()
    toast.success(`Территория (${col},${row}) захвачена!`)
    addLog(`⚔️ Территория (${col},${row}) захвачена!`)
    addEvent('success', '⚔️ Захват', `Территория (${col},${row}) захвачена у ${capturePanel.player?.name || 'врага'}`, { col, row, from: capturePanel.player?.id })
  }

  const launchRocket = async () => {
    if(!myGP||!rocketTarget||!rocketSrc) return

    const targetSnap = { col: rocketTarget.col, row: rocketTarget.row }
    const srcSnap = { col: rocketSrc.col, row: rocketSrc.row }

    // A-13: Списание ракеты и расчёт разрушений выполняется атомарно на сервере
    const { data: rRes, error: rErr } = await sb.rpc('fire_rocket', {
      p_src_x: srcSnap.col,
      p_src_y: srcSnap.row,
      p_target_x: targetSnap.col,
      p_target_y: targetSnap.row,
      p_player_id: myPlayerId(),
    })
    if (rErr) {
      sfx.error()
      notify(rpcErrorText('Ошибка запуска ракеты', rErr.message))
      return
    }
    if (!(rRes as any)?.ok) {
      sfx.error()
      const reason = (rRes as any)?.reason
      toast.error(
        reason === 'no_launcher' ? 'На выбранном гексе нет ракетной установки!' :
        reason === 'not_enemy'   ? 'Цель должна быть вражеской территорией!' :
        reason === 'game_finished' ? 'Партия уже завершена!' :
        'Нет готовых ракет!'
      )
      return
    }

    const fromHex = hexCenter(srcSnap.col,srcSnap.row)
    const toHex   = hexCenter(targetSnap.col,targetSnap.row)
    setRocketAnim({from:fromHex,to:toHex})
    sfx.launch()
    setRocketMode(false)

    setTimeout(async () => {
      setRocketAnim(null)
      sfx.explosion()
      const affected = hexesInRadius(targetSnap.col,targetSnap.row,3)
      setRedFlashCells(affected)
      setExplosionCells(affected)

      setTimeout(()=>{ setRedFlashCells([]); setExplosionCells([]) },2500)
      setRocketSrc(null); setRocketTarget(null); fetchAll()
      addLog(`🚀 Ракетный удар по (${targetSnap.col},${targetSnap.row})!`)
      addEvent('danger', '🚀 Ракетный удар', `Удар по (${targetSnap.col},${targetSnap.row})! Разрушено зданий: ${(rRes as any)?.destroyed ?? 0}`, { target: targetSnap, radius: 3 })
    },1500)
  }

  const deployTank = async () => {
    if(!myGP||!tankPanel) return

    // Перечитываем список танков с сервера — иначе двойной клик
    // обходил лимит (оба вызова видели старое число).
    const { data: freshTanks } = await sb.from('map_tanks').select('id').eq('owner_id', myGP.id)
    const myTanksCount = freshTanks?.length || 0
    if(myTanksCount>=5){ sfx.error(); toast.warning('Максимум 5 танков на карте!'); return }

    // ОДНА серверная операция: списание танка из резерва + вывод на карту.
    // Раньше при ошибке вставки клиент просил вернуть танк — и мог
    // попросить возврат без ошибки, получив танк бесплатно.
    const { data: tankRes, error: tankErr } = await sb.rpc('place_tank', {
      p_hex_x: tankPanel.col, p_hex_y: tankPanel.row, p_player_id: myPlayerId(),
    })
    if (tankErr) { sfx.error(); notify(rpcErrorText('Не удалось вывести танк', tankErr.message)); return }
    if (!(tankRes as any)?.ok) {
      sfx.error()
      const reason = (tankRes as any)?.reason
      toast.error(reason === 'limit'      ? 'Максимум 5 танков на карте!'
          : reason === 'no_factory' ? 'На этом гексе нет завода танков.'
          : reason === 'not_owner'  ? 'Это не ваша территория.'
          : 'Нет готовых танков!')
      return
    }
    setTankPanel(null); fetchAll(); addLog(`🛡️ Танк выведен на (${tankPanel.col},${tankPanel.row})`)
    addEvent('info', '🛡️ Танк', `Танк выведен на (${tankPanel.col},${tankPanel.row})`, { col: tankPanel.col, row: tankPanel.row })
  }

  const doDemolish = async (buildingId: string) => {
    if(!myGP||!demolishPanel) return
    const building = demolishPanel.buildings.find((b:any)=>b.id===buildingId)
    const { data: demRes, error: demErr } = await sb.rpc('demolish_building', {
      p_building_id: buildingId,
      p_player_id: myPlayerId(),
    })
    if (demErr) {
      sfx.error()
      notify(rpcErrorText('Ошибка разбора постройки', demErr.message))
      return
    }
    if (!(demRes as any)?.ok) {
      sfx.error()
      toast.error('Не удалось разобрать здание')
      return
    }
    const remainingList = demolishPanel.buildings.filter((b: any) => b.id !== buildingId)
    if (remainingList.length === 0) setDemolishPanel(null)
    else setDemolishPanel({ ...demolishPanel, buildings: remainingList })
    fetchAll(); addLog(`💥 Здание разобрано на (${demolishPanel.col},${demolishPanel.row})`)
    addEvent('warning', '💥 Разбор', `Здание ${building?.name || ''} разобрано на (${demolishPanel.col},${demolishPanel.row})`, { col: demolishPanel.col, row: demolishPanel.row })
  }

  const doAddResource = async (type:string) => {
    if(!resourceModal) return
    const { error } = await sb.rpc('admin_set_hex_resource', {
      p_x: resourceModal.col,
      p_y: resourceModal.row,
      p_type: type,
      p_session_id: gameSession?.id || localStorage.getItem('gameSessionId'),
    })
    if (error) { sfx.error(); notify(rpcErrorText('Ошибка изменения ресурса', error.message)); return }
    setResourceModal(null); fetchAll()
  }

  const doDiplo = async (type:'alliance'|'trade_war') => {
    if(!myGP||!dipModal) return
    const { data: dipRes, error: dipErr } = await sb.rpc('propose_diplomacy', {
      p_to_player: dipModal.player.id,
      p_type: type,
      p_player_id: myPlayerId(),
    })
    if (dipErr || !(dipRes as any)?.ok) {
      sfx.error()
      notify(rpcErrorText('Ошибка дипломатии', dipErr?.message || 'не удалось отправить'))
      return
    }
    sfx.select(); setDipModal(null); addLog(`📨 Дипломатия: ${type} с ${dipModal.player.name}`)
    addEvent('info', '🌐 Дипломатия', type === 'alliance' ? `Предложение союза отправлено ${dipModal.player.name}` : `Торговая война объявлена ${dipModal.player.name}`, { with: dipModal.player.id, type })
  }

  const handleCollectResources = async () => {
    if(!myGP) return
    const cp = players.find(p=>p.id===myGP.id) || myGP
    const tax = Math.floor(cp.tax_reserve || 0)

    // РАНЬШЕ эта кнопка ОБНУЛЯЛА все запасы — игрок терял всё накопленное,
    // ничего не получая. Теперь она собирает налоги в деньги,
    // а сырьё (бетон, сталь, энергия, бомбы, детали) остаётся на складе.
    if (tax <= 0) {
      sfx.error()
      toast.info('Налогов пока нет — сумма собирается со временем.')
      return
    }

    // Переводим налоги в деньги АТОМАРНО.
    // ВАЖНО: раньше это были ДВЕ операции — начислить деньги и обнулить
    // резерв. Но обнуление отклонялось защитным триггером, поэтому налог
    // можно было собирать повторно, нажимая кнопку.
    // Теперь сервер делает всё одной транзакцией: читает резерв,
    // обнуляет его и начисляет ровно ту же сумму. Повтор невозможен.
    const { data: collectRes, error: colErr } = await sb.rpc('collect_my_taxes', { p_player_id: myPlayerId() })
    if (colErr) {
      sfx.error()
      notify(rpcErrorText('Не удалось собрать налоги', colErr.message))
      return
    }
    const collected = Number((collectRes as any)?.collected || 0)
    if (!(collectRes as any)?.ok || collected <= 0) {
      sfx.error()
      toast.info('Налогов пока нет — сумма собирается со временем.')
      return
    }

    sfx.capture()
    fetchAll()
    toast.success(`Собраны налоги: +$${collected}`)
    addLog(`💰 Собраны налоги: +${collected}$`)
    addEvent('success', '💰 Налоги собраны', `+${collected}$ в казну`, { amount: collected })
  }

  const sortedPlayers = [...players].sort((a,b)=>((b.bricks_reserve||0)+(b.steel_reserve||0)+(b.energy_reserve||0)+(b.money||0))-((a.bricks_reserve||0)+(a.steel_reserve||0)+(a.energy_reserve||0)+(a.money||0)))
  const dispPlayer = myGP ? (players.find(p=>p.id===myGP.id)||myGP) : null
  // E-17: реальная цена следующего гекса (растёт с числом своих гексов, C-05)
  const myHexCount  = dispPlayer ? territories.filter(t => t.owner_id === dispPlayer.id).length : 0
  const nextHexCost = claimCost(myHexCount)
  const mapWidth = COLS * Math.sqrt(3) * SIZE + SIZE * 4
  const mapHeight = ROWS * SIZE * 1.5 + SIZE * 2
  const buildCategoryIds = (BUILDING_CATEGORIES as any)[buildTab]?.ids||[]
  const buildingsForTab  = buildingTypes.filter(b=>buildCategoryIds.includes(b.id)&&b.id!=='capital')

  // ── E-27: умная подсказка — один следующий полезный шаг с реальными числами.
  //    Раньше было 5 статических фраз; теперь учитывает деньги, стабильность,
  //    соседей, свободные слоты и время до конца матча.
  const startHint: string | null = (() => {
    if (!dispPlayer) return null
    const myTerrList = territories.filter(t => t.owner_id === dispPlayer.id)
    const money = Number(dispPlayer.money || 0)
    if (myTerrList.length === 0)
      return money >= 500
        ? 'Кликните по свободной соте → «Создать гос.» (500$) — это ваша столица.'
        : 'На столицу нужно 500$, а в казне меньше. Откройте «Мои ресурсы» и нажмите «Собрать налоги» или подождите тик.'
    const myBuilds = buildings.filter(b => b.owner_id === dispPlayer.id && b.status === 'completed')
    if (myBuilds.length === 0)
      return 'На вашей земле нет зданий — добыча почти нулевая. Кликните по своей соте → «Построить» (например, «Малый бизнес»): 1 здание = стабильность 25% (добыча ×0.5), 2 здания = 50% (×1).'
    const has = (id: string) => myBuilds.some(b => b.building_type === id)
    const stability = Math.max(...myTerrList.map(t => Number(t.stability) || 0))
    const freeSlots = myTerrList.reduce((n, t) => n + Math.max(0, 6 - getBs(t.x, t.y).length), 0)
    const soldiers = Number(dispPlayer.soldiers || 0)
    const taxReserve = Number(dispPlayer.tax_reserve || 0)

    // 1) конец матча близко — важнее казна, чем экспансия
    if (roundLeft !== null && roundLeft <= 120)
      return `До конца матча ${Math.floor(roundLeft / 60)}:${String(roundLeft % 60).padStart(2, '0')}. Побеждает самый богатый: соберите налоги${taxReserve >= 1 ? ` (в резерве $${Math.floor(taxReserve)})` : ''} и не тратьте казну на войну.`

    // 2) налоги собрать — самый дешёвый шаг
    if (taxReserve >= 50 && money < nextHexCost)
      return `В резерве налог $${Math.floor(taxReserve)} — откройте «Мои ресурсы» и нажмите «Собрать налоги», иначе не хватит на следующий гекс ($${nextHexCost}).`

    // 3) солдаты
    if (soldiers < 1 && !has('barracks'))
      return 'Для расширения нужен 1 солдат. Постройте «Казарму» (Военная промышленность) — она даёт +1.5 солдата в минуту.'
    if (soldiers < 1)
      return 'Казарма есть — солдат придёт со следующим тиком (примерно через минуту).'

    // 4) стабильность: 2 здания = ×1
    if (stability < 50 && freeSlots > 0)
      return `Стабильность лучшего гекса ${Math.floor(stability)}% — добыча ×0.5. Постройте ещё здание (свободно ${freeSlots} мест): на 50% добыча удваивается.`

    // 5) расширение
    if (soldiers >= 1 && money >= nextHexCost)
      return `Можно расшириться: клик по пустой соте в радиусе 2 → «Расширить» ($${nextHexCost} + 1 солдат).`

    // 6) расширяться некуда/дорого — война или экономика
    const enemyNear = myTerrList.some(t => territories.some(e =>
      e.owner_id && e.owner_id !== dispPlayer.id && hexDistance(t.x, t.y, e.x, e.y) === 1))
    if (enemyNear && soldiers >= 3 && money >= 800)
      return 'Рядом чужой гекс. С 3 солдатами и 800$ его можно захватить: клик по гексу → «Захватить».'
    if (money < nextHexCost && taxReserve < 1)
      return `На следующий гекс нужно $${nextHexCost}, в казне $${Math.floor(money)}. Подождите тик или постройте малый бизнес — налог идёт в резерв.`
    if (has('small_business') && !has('factory') && (dispPlayer.details_reserve || 0) < 2)
      return 'Малому бизнесу нужны детали (2 ⚙️/мин), иначе налог не растёт. Постройте «Завод деталей» (Промышленность).'
    return null
  })()

  // Получить все города для рисования дорог
  const citiesWithRoads = territories
    .filter(t => (t.stability || 0) >= 50 && (cityAnimCounts[`${t.x}_${t.y}`] ?? 0) > 0)
    .map(t => ({...hexCenter(t.x, t.y), col: t.x, row: t.y}))
    .sort((a, b) => a.col - b.col || a.row - b.row)

  return (
    <main className="min-h-screen bg-[#0b0e11] text-white" onClick={()=>setCtxMenu(null)}>

      <MapHeader
        soundOn={soundOn}
        onToggleSound={() => { setSoundOn(!soundOn); soundEnabled = !soundOn; sfx.click() }}
        onOpenStats={() => setStatsPanel(true)}
        onOpenHistory={() => setShowEventLog(true)}
        onOpenResources={() => setResourcesPanel(true)}
        dispPlayer={dispPlayer}
        myResources={myResources}
        timeLeft={timeLeft}
        roundLeft={roundLeft}
        players={players}
        myGP={myGP}
        deleteMode={deleteMode}
        onToggleDelete={() => { setDeleteMode(v => !v); setExpandMode(false); sfx.click() }}
        isAdmin={realAdmin || myGP?.is_admin === true}
        expandMode={expandMode}
        onCancelExpand={() => { setExpandMode(false); setExpandId(null); sfx.click() }}
        tankMoveMode={tankMoveMode}
        onCancelTankMove={() => { setTankMoveMode(false); setSelectedTank(null); sfx.click() }}
        tankFireMode={tankFireMode}
        onCancelTankFire={() => { setTankFireMode(false); setFiringTank(null); sfx.click() }}
        rocketMode={rocketMode}
        onCancelRocket={() => { setRocketMode(false); setRocketSrc(null); setRocketTarget(null); sfx.click() }}
      />

      {resourcesPanel && (
          <ResourcesPanel
            myResources={myResources}
            bonusSources={bonusSources}
            dispPlayer={dispPlayer}
            businessCount={myGP ? buildings.filter(b =>
              b.owner_id === myGP.id && b.building_type === 'small_business' && b.status === 'completed'
            ).length : 0}
            onClose={() => setResourcesPanel(false)}
            onCollect={handleCollectResources}
          />
      )}
      {buildPanel && (
        <BuildPanel
          buildPanel={buildPanel}
          dispPlayer={dispPlayer}
          myResources={myResources}
            buildCount={buildCount}
            buildTab={buildTab}
            buildingsForTab={buildingsForTab}
            hexBuildingsCount={getBs(buildPanel.col, buildPanel.row).length}
            buildingInFlight={buildingInFlight}
            onClose={() => setBuildPanel(null)}
          onSetBuildCount={setBuildCount}
          onSetBuildTab={setBuildTab}
          onBuild={doBuild}
        />
      )}

      {statsPanel && (
        <div className="fixed inset-0 bg-black/50 z-[200] flex justify-center items-center" onClick={()=>setStatsPanel(false)}>
          <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-6 w-full max-w-2xl max-h-[80vh] overflow-y-auto" onClick={e=>e.stopPropagation()}>
            <div className="flex justify-between items-center mb-4"><h2 className="text-xl font-black text-yellow-500">📊 РЕЙТИНГ</h2><button onClick={()=>setStatsPanel(false)} className="text-zinc-500 hover:text-white text-xl">✕</button></div>
            <table className="w-full text-sm"><thead className="text-zinc-500 text-[10px] uppercase border-b border-zinc-800"><tr><th className="text-left py-2">Игрок</th><th className="text-right">Терр.</th><th className="text-right">🧱</th><th className="text-right">🔩</th><th className="text-right">⚡</th><th className="text-right">🪖</th><th className="text-right">🚀</th><th className="text-right">👶</th><th className="text-right">💰</th></tr></thead>
              <tbody>{sortedPlayers.map(p=>{const tc=territories.filter(t=>t.owner_id===p.id).length;return(
                <tr key={p.id} className="border-b border-zinc-800/50">
                        <td className="py-2"><div className="flex items-center gap-2"><div className="w-3 h-3 rounded-full flex-shrink-0" style={{backgroundColor:p.color}}/><span className="font-bold">{p.name}</span>{p.is_bot && <span className="text-[9px] bg-sky-700 text-sky-100 px-1.5 rounded">🤖</span>}</div></td>
                  <td className="text-right text-zinc-400">{tc}</td>
                  <td className="text-right text-yellow-400">{Math.floor(p.bricks_reserve||0)}</td>
                  <td className="text-right text-blue-400">{Math.floor(p.steel_reserve||0)}</td>
                  <td className="text-right text-green-400">{Math.floor(p.energy_reserve||0)}</td>
                  <td className="text-right text-orange-400">{(p.soldiers||0).toFixed(1)}</td>
                  <td className="text-right text-red-400">{(p.rockets||0).toFixed(1)}</td>
                  <td className="text-right text-pink-400">{(p.population||0).toFixed(1)}</td>
                  <td className="text-right text-emerald-400">{Math.floor(p.money||0)}</td>
                </tr>
              )})}</tbody>
            </table>
          </div>
        </div>
      )}

      <div className="max-w-[1600px] mx-auto p-3">
        {gameSession?.status === 'finished' && (
          <div className="rounded-2xl p-4 mb-3 border border-yellow-500/50 bg-gradient-to-r from-yellow-950/50 to-amber-950/30 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="text-2xl">🏆</span>
              <div>
                <p className="text-sm font-black text-yellow-400 uppercase">Партия завершена</p>
                <p className="text-xs text-zinc-300">
                  {gameSession.winner_id
                    ? `Победитель: ${players.find(p => p.id === gameSession.winner_id)?.name || 'Определён'}`
                    : 'Результат: Ничья / Игра остановлена'}
                  {' · '}Карта доступна в режиме просмотра.
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => setDismissedFinishModal(false)}
                className="px-4 py-2 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-black font-black text-xs transition-all"
              >
                🏆 Итоги
              </button>
              <button
                onClick={() => {
                  localStorage.removeItem('gameSessionId')
                  localStorage.removeItem('mapPlayerId')
                  window.location.href = '/lobby'
                }}
                className="px-4 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-white font-bold text-xs transition-all"
              >
                В лобби →
              </button>
            </div>
          </div>
        )}

        <div className={`rounded-xl p-2.5 mb-3 border text-xs font-medium transition-all ${
          deleteMode?'bg-red-900/20 border-red-500/30 text-red-400':
          tankMoveMode?'bg-yellow-900/20 border-yellow-500/30 text-yellow-300':
          tankFireMode?'bg-red-900/20 border-red-500/30 text-red-300':
          rocketMode?'bg-red-900/20 border-red-500/30 text-red-300':
          expandMode?'bg-green-900/20 border-green-500/30 text-green-400':
          'bg-yellow-500/10 border-yellow-500/20 text-yellow-400'
        }`}>
          {deleteMode?'🗑 Режим удаления (клик удаляет гекс)':
           tankMoveMode?'🛡️ Выберите гекс для перемещения танка (только свои)':
           tankFireMode?'🔥 Кликните на вражеский гекс (соседний), чтобы выстрелить из танка':
           rocketMode?rocketTarget?`🚀 Цель выбрана (${rocketTarget.col},${rocketTarget.row}) — нажмите ЗАПУСТИТЬ`:'🚀 Кликните на вражеский гекс для выбора цели':
           expandMode?`🟢 Расширение (следующий гекс $${nextHexCost}). Клик на своей территории — выход.`:
           '💡 Клик по соте → меню'}
        </div>

        {startHint && (
          <div className="rounded-xl p-3 mb-3 border border-sky-500/30 bg-sky-900/20 text-sky-200 text-xs font-medium">
            <span className="font-black uppercase text-sky-400 mr-2">🧭 Подсказка:</span>{startHint}
          </div>
        )}

        {terrainMissing && (
          <div className="rounded-xl p-3 mb-3 border border-amber-500/40 bg-amber-900/20 text-amber-300 text-xs font-medium">
            ⚠ У этой комнаты нет карты (рельеф не создан). Попросите администратора проверить базу данных —
            без карты территории отображаются на пустом поле.
          </div>
        )}

        {/* F-05: раньше при сбое сети карта была просто пустой без пояснений */}
        {mapLoading && !mapError && (
          <div className="rounded-xl p-3 mb-3 border border-zinc-700 bg-zinc-900/40 text-zinc-400 text-xs font-medium animate-pulse">
            ⏳ Загружаем карту…
          </div>
        )}

        {mapError && (
          <div className="rounded-xl p-3 mb-3 border border-red-500/40 bg-red-900/20 text-red-300 text-xs font-medium flex items-center justify-between gap-3 flex-wrap">
            <span>⚠ Карта не загрузилась: {mapError}</span>
            <button onClick={() => fetchAll()} className="px-3 py-1.5 rounded-lg bg-red-800/60 hover:bg-red-700 text-white font-black">
              🔄 Повторить
            </button>
          </div>
        )}

        {/* E-26: карта в натуральную величину, двигается и приближается пальцами.
            Раньше (F-07) она сжималась по ширине экрана — на телефоне становилась
            мелкой; теперь зум/пан, как в обычных картах. */}
        <div
          ref={mapContainerRef}
          onPointerDown={mapPointerDown}
          onPointerMove={mapPointerMove}
          onPointerUp={mapPointerUp}
          onPointerCancel={mapPointerUp}
          onPointerLeave={mapPointerUp}
          style={{ touchAction: 'none' }}
          className="bg-[#12161c] border border-zinc-800 rounded-2xl p-0 overflow-hidden relative flex items-center justify-center select-none"
        >
          {/* подсказка по жестам + кнопки зума */}
          <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5 pointer-events-none">
            <span className="text-[9px] font-bold text-zinc-500 bg-black/60 px-2 py-1 rounded-lg">
              🤏 два пальца — зум · один — двигать
            </span>
          </div>
          <div className="absolute top-2 right-2 z-10 flex flex-col gap-1.5">
            <button onClick={() => zoomBy(0.2)} aria-label="Приблизить"
              className="w-9 h-9 rounded-xl bg-black/70 border border-zinc-700 text-white font-black hover:border-yellow-500">+</button>
            <button onClick={() => zoomBy(-0.2)} aria-label="Отдалить"
              className="w-9 h-9 rounded-xl bg-black/70 border border-zinc-700 text-white font-black hover:border-yellow-500">−</button>
            <button onClick={() => setView({ s: 1, x: 0, y: 0 })} aria-label="Сбросить масштаб"
              className="w-9 h-9 rounded-xl bg-black/70 border border-zinc-700 text-zinc-300 text-xs font-black hover:border-yellow-500">⤢</button>
          </div>
          <div style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, transformOrigin: '0 0', willChange: 'transform' }}>
          <svg
            width={mapWidth}
            height={mapHeight}
            style={{ display: 'block', flexShrink: 0 }}
            onClick={e=>e.stopPropagation()}
          >
            <defs>
              <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="4" result="coloredBlur"/>
                <feMerge><feMergeNode in="coloredBlur"/><feMergeNode in="SourceGraphic"/></feMerge>
              </filter>
              {/* Микро-сетка (19 гексов) — определяется ОДИН раз на карту,
                  каждый гекс ссылается на неё через <use>. */}
              <MicroHexDefs />
            </defs>
            
            <CityRoads cities={citiesWithRoads} />
            
            {Array.from({length:ROWS},(_,row)=>Array.from({length:COLS},(_,col)=>{
              const {x,y}=hexCenter(col,row)
              const terr=getT(col,row); const pl=terr?getP(terr.owner_id):null
              const bs=getBs(col,row); const res=getR(col,row)
              const terrainType = getTerrain(col,row)
              const expanding=expandMode&&terr?.owner_id===expandId
              const selected=ctxMenu?.col===col&&ctxMenu?.row===row
              const stability=terr?.stability||0
              const cityCount=cityAnimCounts[`${col}_${row}`]??0
              const showCity=terr&&stability>=50&&cityCount>0
              const isRedFlash=redFlashCells.some(c=>c.col===col&&c.row===row)
              const isRocketTarget=rocketTarget?.col===col&&rocketTarget?.row===row
              const hasFort=bs.some(b=>b.building_type==='fortification')
              const tanksHere=getTanksAt(col,row)
              const seed=col*1000+row
              const isExplosion=explosionCells.some(c=>c.col===col&&c.row===row)

              // Определяем цвет фона гекса
              let fillColor = '#1e2329' // равнина
              if (!terr) {
                if (terrainType === 'mountain') fillColor = '#414140'
                else if (terrainType === 'forest') fillColor = '#001d00'
              } else {
                fillColor = pl?.color || '#1e2329'
              }
              if (isRedFlash) fillColor = '#7f1d1d'

              return(
                <g key={`${col}-${row}`} onClick={e=>onHex(col,row,e)} className="cursor-pointer">
                  <polygon
                    points={hexPoints(x,y)}
                    fill={fillColor}
                    stroke={selected?'#fbbf24':isRocketTarget?'#ef4444':expanding?'#22c55e':deleteMode&&terr?'#ef4444':'#09090b'}
                    strokeWidth={selected||expanding||isRocketTarget?3:1}
                    opacity={!terr?0.6:1}
                    className="transition-all hover:brightness-125"
                    style={{filter:selected?'url(#glow)':'none'}}
                  />

                  {/* Микро-сетка: 19 маленьких гексов внутри одного.
                      Чисто визуальный слой — логика работает с большим гексом.
                      В будущем пригодится для рек и микро-рельефа. */}
                  <MicroHexGrid cx={x} cy={y} stroke="rgba(255,255,255,0.09)" strokeWidth={0.5} />
                  
                  {/* E-30: рельеф читается сразу — лес это лес, горы это горы */}
                  {!terr&&terrainType==='forest'&&<ForestDecor x={x} y={y} seed={seed}/>}
                  {!terr&&terrainType==='mountain'&&<MountainDecor x={x} y={y} seed={seed}/>}

                  {showCity&&<CityBuildings x={x} y={y-5} seed={seed} count={cityCount}/>}

                  {terr?.has_capital&&<CapitalFlag x={x} y={y} color={pl?.color||'#a1a1aa'}/>}
                  {bs.some(b=>SMOKE_BUILDINGS.includes(b.building_type))&&<FactorySmoke x={x} y={y} seed={seed}/>}
                  
                  {hasFort&&(
                    <g style={{pointerEvents:'none',userSelect:'none'}}>
                      <rect x={x-12} y={y-8} width={24} height={14} rx={2} fill="#92400e" opacity={0.9}/>
                      <rect x={x-14} y={y-12} width={6} height={8} rx={1} fill="#78350f" opacity={0.95}/>
                      <rect x={x+8}  y={y-12} width={6} height={8} rx={1} fill="#78350f" opacity={0.95}/>
                      <rect x={x-4}  y={y-11} width={8} height={3} fill="#fbbf24" opacity={0.4}/>
                    </g>
                  )}
                  {res&&!terr&&(['bricks','steel','energy'].includes(res.resource_type)
                    ? <DepositIcon x={x} y={y} type={res.resource_type}/>
                    : <text x={x} y={y+7} textAnchor="middle" fontSize="18" style={{userSelect:'none',pointerEvents:'none'}}>{RESOURCE_ICONS[res.resource_type]||'✨'}</text>)}
                  {res&&terr&&<text x={x+13} y={y-12} textAnchor="middle" fontSize="13" style={{userSelect:'none',pointerEvents:'none'}}>{RESOURCE_ICONS[res.resource_type]||'✨'}</text>}
                  {terr?.has_capital&&bs.length===0&&<text x={x} y={y+7} textAnchor="middle" fontSize="16" fill="gold" style={{userSelect:'none',pointerEvents:'none'}}>⭐</text>}
                  {bs.filter(b=>b.building_type!=='fortification').slice(0,3).map((b,bi)=>{
                    const bt=BUILDING_TYPES.find(t=>t.id===b.building_type); if(!bt) return null
                    const offsets=[{dx:0,dy:-22},{dx:-12,dy:-25},{dx:12,dy:-25}]; const o=offsets[bi]||offsets[0]
                    return <text key={b.id} x={x+o.dx} y={y+7+o.dy} textAnchor="middle" fontSize="14" fill="white" style={{userSelect:'none',pointerEvents:'none'}}>{bt.icon}</text>
                  })}
                  {tanksHere.map((tank,ti)=>{
                    const owner=getP(tank.owner_id); const col2=owner?.color||'#22c55e'
                    return <TankIcon key={tank.id} x={x+(ti-tanksHere.length/2)*10} y={y-20} color={col2}/>
                  })}
                  {terr&&stability>0&&(
                    <text x={x} y={y-27} textAnchor="middle" fontSize="8" fill={stability>=50?'#86efac':'#ffd966'} fontWeight="bold" style={{userSelect:'none',pointerEvents:'none'}}>{stability}%</text>
                  )}
                  {isExplosion&&<ExplosionEffect x={x} y={y} onDone={()=>{}}/>}
                </g>
              )
            }))}
            {rocketAnim&&<RocketAnimation from={rocketAnim.from} to={rocketAnim.to} onDone={()=>setRocketAnim(null)}/>}
            {tankFireAnim&&<TankShellAnimation from={tankFireAnim.from} to={tankFireAnim.to} onDone={()=>setTankFireAnim(null)}/>}
          </svg>
          </div>

          {rocketMode&&rocketTarget&&(
            <div className="absolute bottom-6 right-6 flex gap-3">
              <button onClick={()=>{setRocketTarget(null)}} className="bg-zinc-700 text-white px-5 py-3 rounded-xl font-black text-sm">Отмена цели</button>
              <button onClick={launchRocket} className="bg-red-600 hover:bg-red-500 text-white px-6 py-3 rounded-xl font-black text-sm animate-pulse">🚀 ЗАПУСТИТЬ!</button>
            </div>
          )}

          {ctxMenu&&(
            <div className="fixed z-[999] bg-[#12161c] border border-zinc-700 rounded-2xl shadow-2xl p-1.5 min-w-[190px] nexus-fade-up-95 duration-100"
              // F-06: не выпускаем меню за край экрана (на ноутбуках и телефонах
              // старое top-450 уезжало вверх), и даём прокрутку, если не влезает
              style={{
                left: Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 210)),
                top:  Math.max(8, Math.min(ctxMenu.y - 20, window.innerHeight - 240)),
                maxHeight: 'calc(100vh - 16px)',
                overflowY: 'auto',
              }}
              onClick={e=>e.stopPropagation()}>
              {([
                {a:'info',    icon:'ℹ️',  label:'Информация',    cls:'text-white',    always:true},
                {a:'build',   icon:'🏗️', label:'Построить',     cls:'text-yellow-400',always:false,needTerr:true,needOwn:true},
                {a:'demolish',icon:'💥',  label:'Разобрать',     cls:'text-orange-400',always:false,needTerr:true,needOwn:true,needBuilding:true},
                {a:'expand',  icon:'🟢',  label:`Расширить ($${nextHexCost})`, cls:'text-green-400', always:false,needTerr:true,needOwn:true},
                {a:'create',  icon:'➕',  label:'Создать гос.',  cls:'text-yellow-400',always:false,needTerr:false,needEmpty:true,needNoSettlement:true},
                {a:'diplo',   icon:'🌐',  label:'Дипломатия',    cls:'text-blue-400',  always:false,needTerr:true,needOther:true},
                {a:'capture', icon:'⚔️', label:'Захватить',     cls:'text-red-400',   always:false,needTerr:true,needOther:true},
                {a:'rocket',  icon:'🚀',  label:'Ракетная уст.', cls:'text-orange-400',always:false,needTerr:true,needOwn:true,needBuildingType:'rocket_launcher'},
                {a:'tank',    icon:'🛡️',  label:'Завод танков',  cls:'text-cyan-400',  always:false,needTerr:true,needOwn:true,needBuildingType:['strategic_factory','tank_factory']},
                {a:'movetank',icon:'➡️',  label:'Двигать танк',  cls:'text-yellow-300',always:false,needTerr:true,needOwn:true,needTank:true},
                {a:'tankfire',icon:'🔥',  label:'Стрелять из танка', cls:'text-red-400',always:false,needTerr:true,needOwn:true,needTank:true},
                ...(myGP?.is_admin?[{a:'resource',icon:'🛢️',label:'Ресурс (adm)',cls:'text-zinc-500',always:true}]:[]),
              ] as any[]).filter((item:any)=>{
                if(item.always) return true
                if(item.needEmpty&&!ctxMenu.terr){
  if(item.needNoSettlement && territories.some(t=>t.owner_id===myGP?.id)) return false
  return true
}
                if(item.needTerr&&ctxMenu.terr){
                  const isOwn=ctxMenu.terr.owner_id===myGP?.id
                  if(item.needOwn&&!isOwn) return false
                  if(item.needOther&&isOwn) return false
                  if(item.needBuilding&&getBs(ctxMenu.col,ctxMenu.row).filter(b=>b.owner_id===myGP?.id).length===0) return false
                  if(item.needBuildingType){
                    const need: string[] = Array.isArray(item.needBuildingType) ? item.needBuildingType : [item.needBuildingType]
                    if(!getBs(ctxMenu.col,ctxMenu.row).some((b:any)=>need.includes(b.building_type))) return false
                  }
                  if(item.needTank&&!getTanksAt(ctxMenu.col,ctxMenu.row).some((t:any)=>t.owner_id===myGP?.id)) return false
                  return true
                }
                return false
              }).map((item:any)=>(
                <button key={item.a} onClick={()=>ctxDo(item.a)} className={`w-full text-left px-4 py-2.5 rounded-xl hover:bg-zinc-800 text-sm font-bold transition-all flex items-center gap-2 ${item.cls}`}>
                  {item.icon} {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="mt-3 bg-[#12161c] border border-zinc-800 rounded-2xl p-2 text-[10px] text-zinc-500 overflow-x-auto whitespace-nowrap">
          <span className="font-bold uppercase mr-2">📋 События:</span>
          {logs.map((log,i)=><span key={i} className="mr-3 opacity-70">{log}</span>)}
          {logs.length===0&&<span className="opacity-40">Пока тихо...</span>}
        </div>
      </div>

      {rocketPanel&&(
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[200]" onClick={()=>setRocketPanel(null)}>
          <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4 shadow-2xl nexus-fade-up-95" onClick={e=>e.stopPropagation()}>
            <h2 className="text-xl font-black text-white mb-2">🚀 Ракетная установка</h2>
            <p className="text-zinc-500 text-sm mb-4">Позиция ({rocketPanel.col},{rocketPanel.row})</p>
            <div className="bg-red-900/20 border border-red-800/40 rounded-xl p-4 mb-6">
              <p className="text-red-300 font-bold text-sm">Командир, у нас готово <span className="text-red-400 font-black text-lg">{Math.floor(myResources.rockets)}</span> ракет.</p>
              <p className="text-zinc-400 text-xs mt-1">Мы можем нанести удар по территории врага. Радиус поражения — 3 гекса во все стороны (считая цель).</p>
            </div>
            {Math.floor(myResources.rockets)>0?(
              <button onClick={()=>{ setRocketPanel(null); setRocketMode(true); setRocketSrc({col:rocketPanel.col,row:rocketPanel.row}) }} className="w-full bg-red-600 hover:bg-red-500 text-white py-4 rounded-xl font-black text-sm mb-3 transition-all">⚔️ ВЫБРАТЬ ЦЕЛЬ</button>
            ):(
              <div className="text-center py-3 text-zinc-500 text-sm mb-3">Нет готовых ракет (нужно ≥1.00)</div>
            )}
            <button onClick={()=>setRocketPanel(null)} className="w-full bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">Отмена</button>
          </div>
        </div>
      )}

      {tankPanel&&(
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[200]" onClick={()=>setTankPanel(null)}>
          <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4 shadow-2xl nexus-fade-up-95" onClick={e=>e.stopPropagation()}>
            <h2 className="text-xl font-black text-white mb-2">🛡️ Завод танков</h2>
            <p className="text-zinc-500 text-sm mb-4">Позиция ({tankPanel.col},{tankPanel.row})</p>
            <div className="bg-cyan-900/20 border border-cyan-800/40 rounded-xl p-4 mb-3">
              <p className="text-cyan-300 font-bold text-sm">Танков в резерве: <span className="text-cyan-400 font-black text-lg">{myResources.tanks.toFixed(2)}</span></p>
              <p className="text-zinc-400 text-xs mt-1">На карте: {mapTanks.filter(t=>t.owner_id===myGP?.id).length}/5 танков</p>
            </div>
            {myResources.tanks>=1&&mapTanks.filter(t=>t.owner_id===myGP?.id).length<5?(
              <button onClick={deployTank} className="w-full bg-cyan-700 hover:bg-cyan-600 text-white py-4 rounded-xl font-black text-sm mb-3 transition-all">🛡️ ВЫВЕСТИ ТАНК НА ПОЛЕ</button>
            ):(
              <div className="text-center py-3 text-zinc-500 text-sm mb-3">{mapTanks.filter(t=>t.owner_id===myGP?.id).length>=5?'Достигнут лимит (5 танков)':'Нет готовых танков (нужно ≥1.00)'}</div>
            )}
            <button onClick={()=>setTankPanel(null)} className="w-full bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">Закрыть</button>
          </div>
        </div>
      )}

      {demolishPanel&&(
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[200]" onClick={()=>setDemolishPanel(null)}>
          <div className="bg-[#12161c] border border-zinc-800 rounded-3xl p-8 max-w-md w-full mx-4 shadow-2xl nexus-fade-up-95" onClick={e=>e.stopPropagation()}>
            <h2 className="text-xl font-black text-orange-400 mb-2">💥 Разобрать постройку</h2>
            <p className="text-zinc-500 text-sm mb-4">Гекс ({demolishPanel.col},{demolishPanel.row})</p>
            <div className="bg-orange-900/20 border border-orange-700/40 rounded-xl p-3 mb-4 text-xs text-orange-300">
              ⚠️ Здания будут разобраны БЕЗ возврата ресурсов и денег
            </div>
            <div className="space-y-2 mb-4 max-h-60 overflow-y-auto">
              {demolishPanel.buildings.map((b:any)=>{
                const bt = BUILDING_TYPES.find(t=>t.id===b.building_type)
                return(
                  <button key={b.id} onClick={()=>doDemolish(b.id)}
                    className="w-full p-3 rounded-xl bg-zinc-900 hover:bg-red-900/50 border border-zinc-700 hover:border-red-600 text-left transition-all">
                    <div className="flex items-center gap-3">
                      <span className="text-2xl">{bt?.icon}</span>
                      <div className="flex-1">
                        <p className="font-bold text-white text-sm">{bt?.label}</p>
                        <p className="text-xs text-zinc-500">Кликните для разбора</p>
                      </div>
                      <span className="text-red-400 text-xl">🗑</span>
                    </div>
                  </button>
                )
              })}
            </div>
            <button onClick={()=>setDemolishPanel(null)} className="w-full bg-zinc-800 border border-zinc-700 py-3 rounded-xl font-bold text-sm">Отмена</button>
          </div>
        </div>
      )}

      {capturePanel && (
        <CapturePanel
          capturePanel={capturePanel}
          onCapture={doCapture}
          onClose={() => setCapturePanel(null)}
        />
      )}

      <CreateModal
        createModal={createModal}
        myGP={myGP}
        onCreate={doCreate}
        onClose={() => setCreateModal(null)}
      />

      {infoModal && (
        <InfoModal
          infoModal={infoModal}
          myGP={myGP}
          buildingTypes={buildingTypes}
          getBs={getBs}
          getR={getR}
          onUpgrade={gameSession?.status === 'finished' ? undefined : doUpgrade}
          onClose={() => setInfoModal(null)}
        />
      )}

      {dipModal && (
        <DipModal
          dipModal={dipModal}
          territories={territories}
          onDiplo={doDiplo}
          onClose={() => setDipModal(null)}
        />
      )}

      {resourceModal && (
        <ResourceModal
          resourceModal={resourceModal}
          getR={getR}
          onAddResource={doAddResource}
          onDeleteResource={async () => {
            const { error } = await sb.rpc('admin_set_hex_resource', {
              p_x: resourceModal.col,
              p_y: resourceModal.row,
              p_type: null,
              p_session_id: gameSession?.id || localStorage.getItem('gameSessionId'),
            })
            if (error) { sfx.error(); notify(rpcErrorText('Ошибка удаления ресурса', error.message)); return }
            setResourceModal(null); fetchAll()
          }}
          onClose={() => setResourceModal(null)}
        />
      )}

      {/* A-18: Полноценный экран победителя и завершения партии */}
      {gameSession?.status === 'finished' && !dismissedFinishModal && (() => {
        const winner = gameSession.winner_id ? players.find(p => p.id === gameSession.winner_id) : null
        const isWinner = Boolean(winner && myGP && winner.id === myGP.id)
        if (soundOn && victoryPlayedRef.current !== gameSession.id) {
          victoryPlayedRef.current = gameSession.id
          sfx.victory()
        }
        return (
          <div className="fixed inset-0 bg-black/85 backdrop-blur-md flex items-center justify-center z-[500] p-4 nexus-backdrop">
            <div className="bg-gradient-to-b from-[#1a1f2a] to-[#0f1219] border border-yellow-500/40 rounded-3xl p-8 max-w-lg w-full shadow-2xl nexus-fade-up text-center">
              <div className="text-6xl mb-3">{winner ? '🏆' : '🤝'}</div>
              <p className="text-xs font-black uppercase tracking-widest text-yellow-500 mb-1">Партия завершена</p>
              <h2 className="text-3xl font-black text-white mb-2">
                {winner ? `Победа: ${winner.name}` : 'Ничья!'}
              </h2>
              {winner && (
                <p className="text-sm text-zinc-400 mb-5">
                  {isWinner ? 'Поздравляем! Ваша держава одержала верх!' : 'Экономика остановлена, итоги зафиксированы.'}
                </p>
              )}

              <div className="bg-black/40 border border-zinc-800 rounded-2xl p-4 mb-6 text-left max-h-56 overflow-y-auto">
                <p className="text-[10px] font-black uppercase text-zinc-500 mb-2">Итоговый рейтинг</p>
                <div className="space-y-2">
                  {sortedPlayers.map((p, idx) => {
                    const tc = territories.filter(t => t.owner_id === p.id).length
                    const isW = winner && p.id === winner.id
                    return (
                      <div key={p.id} className={`flex items-center justify-between px-3 py-2 rounded-xl border ${isW ? 'border-yellow-500/50 bg-yellow-500/10' : 'border-zinc-800/80 bg-zinc-900/50'}`}>
                        <div className="flex items-center gap-2.5">
                          <span className="text-xs font-black text-zinc-400 w-5">{idx + 1}.</span>
                          <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: p.color }} />
                          <span className="text-sm font-bold text-white">{p.name}</span>
                          {p.is_bot && <span className="text-[9px] bg-sky-700 text-sky-100 px-1.5 rounded">🤖</span>}
                          {isW && <span className="text-xs">👑</span>}
                        </div>
                        <div className="text-xs font-mono text-zinc-300">
                          🗺️{tc} · <span className="text-emerald-400 font-bold">${Math.floor(p.money || 0).toLocaleString()}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div className="flex gap-3">
                {/* QoL: сразу новая партия с ботами, без ручного лобби */}
                <button
                  onClick={() => {
                    try { localStorage.setItem('nexusPlayAgain', '1') } catch {}
                    localStorage.removeItem('gameSessionId')
                    localStorage.removeItem('mapPlayerId')
                    window.location.href = '/lobby'
                  }}
                  className="flex-1 py-3.5 rounded-2xl bg-emerald-500 hover:bg-emerald-400 text-black font-black text-sm transition-all"
                >
                  ⚡ Играть ещё
                </button>
                <button
                  onClick={() => setDismissedFinishModal(true)}
                  className="flex-1 py-3.5 rounded-2xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 font-bold text-sm transition-all"
                >
                  Осмотреть карту
                </button>
                <button
                  onClick={() => {
                    localStorage.removeItem('gameSessionId')
                    localStorage.removeItem('mapPlayerId')
                    window.location.href = '/lobby'
                  }}
                  className="flex-1 py-3.5 rounded-2xl bg-gradient-to-r from-yellow-500 to-yellow-600 hover:from-yellow-400 hover:to-yellow-500 text-black font-black text-sm transition-all"
                >
                  Новая игра →
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {showEventLog && (
        <EventLog events={events} onClose={() => setShowEventLog(false)} />
      )}

      <FloatingChat />
    </main>
  )
}