'use client'
import { useEffect, useState } from 'react'
import { createClient } from '@supabase/supabase-js'
import Link from 'next/link'
import { confirmDialog, promptDialog } from '../components/Notifications'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
)

const SIZE = 36
const COLS = 18
const ROWS = 12

function hexCenter(col: number, row: number) {
  const w = Math.sqrt(3) * SIZE
  return { x: col * w + (row % 2) * (w / 2) + SIZE * 2, y: row * SIZE * 1.5 + SIZE * 1.5 }
}
function hexPoints(cx: number, cy: number) {
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i - Math.PI / 6
    return `${cx + SIZE * Math.cos(a)},${cy + SIZE * Math.sin(a)}`
  }).join(' ')
}

const MODS_CONFIG = [
  { group: "Позиция региона", items: [
    { id: "p_str", name: "Стратегическая", pct: 100 },
    { id: "p_good", name: "Хорошая", pct: 50 },
    { id: "p_stab", name: "Стабильная", pct: 10 },
    { id: "p_worst", name: "Худшая", pct: -50 },
    { id: "p_opp", name: "Ущемленная", pct: -30 },
  ]},
  { group: "Инфраструктура", items: [
    { id: "i_und", name: "Неразвитая", pct: -70 },
    { id: "i_weak", name: "Слабо развитая", pct: -40 },
    { id: "i_pros", name: "Благополучная", pct: -10 },
    { id: "i_dev", name: "Развитая", pct: 40 },
    { id: "i_vdev", name: "Очень развитая", pct: 100 },
  ]},
  { group: "Война", items: [
    { id: "w_no", name: "Нет войны", pct: 0 },
    { id: "w_far", name: "Далеко", pct: -30 },
    { id: "w_mid", name: "Достаточно близко", pct: -40 },
    { id: "w_close", name: "Близко", pct: -100 },
  ]},
  { group: "Кол-во игроков", items: [
    { id: "pl_0", name: "0 чел", pct: 10 },
    { id: "pl_1", name: "1 чел", pct: 30 },
    { id: "pl_2", name: "2 чел", pct: 40 },
    { id: "pl_3", name: "3 чел", pct: 50 },
    { id: "pl_4", name: "4 чел", pct: 60 },
    { id: "pl_5", name: "5 чел", pct: 70 },
  ]},
  { group: "Оценка государства", items: [
    { id: "g_neu", name: "Нейтральное", pct: 0 },
    { id: "g_dep", name: "Подавленное", pct: -50 },
    { id: "g_bad", name: "Плохое", pct: -70 },
    { id: "g_worst", name: "Худшее", pct: -100 },
    { id: "g_good", name: "Хорошее", pct: 40 },
    { id: "g_exc", name: "Отличное", pct: 120 },
    { id: "g_lead", name: "Лидирующее", pct: 200 },
  ]},
  { group: "Общие средства", items: [
    { id: "m_high", name: "Больше 1000$", pct: 30 },
    { id: "m_low", name: "Меньше 1000$", pct: -30 },
  ]}
]

type Tab = 'players' | 'stocks' | 'territories' | 'map' | 'sessions'

export default function AdminPanel() {
  const [players, setPlayers]         = useState<any[]>([])
  const [stocks, setStocks]           = useState<any[]>([])
  const [territories, setTerritories] = useState<any[]>([])
  const [sessions, setSessions]       = useState<any[]>([])
  // Доступ проверяется НА СЕРВЕРЕ. Прятать ссылку бесполезно —
  // любой может открыть /admin вручную, но данные не загрузятся.
  const [isAdmin, setIsAdmin]         = useState<boolean | null>(null)
  const [editingStock, setEditingStock]   = useState<any>(null)
  const [loading, setLoading]             = useState(true)
  const [activeTab, setActiveTab]         = useState<Tab>('players')
  const [editingPlayer, setEditingPlayer] = useState<any>(null)
  const [editForm, setEditForm]           = useState({ name: '', color: '', money: '', stability: '' })
  const [changingOwner, setChangingOwner] = useState<any>(null)
  const [newOwnerId, setNewOwnerId]       = useState('')
  const [endingSession, setEndingSession] = useState<any>(null)
  const [toast, setToast]                 = useState('')

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 3000)
  }

  const fetchData = async () => {
    // Проверяем права серверной функцией (не по флагу в React!)
    const { data: adminFlag, error: adminErr } = await supabase.rpc('is_admin')
    if (adminErr) {
      console.error('is_admin:', adminErr.message)
      setIsAdmin(false)
      setLoading(false)
      return
    }
    if (adminFlag !== true) {
      setIsAdmin(false)
      setLoading(false)
      return
    }
    setIsAdmin(true)

    const [p, s, t, sess] = await Promise.all([
      supabase.from('players').select('*').order('money', { ascending: false }),
      supabase.from('stocks').select('*').order('id'),
      supabase.from('territories').select('*'),
      supabase.from('game_sessions').select('*').order('created_at', { ascending: false }),
    ])
    if (p.data) setPlayers(p.data)
    if (s.data) setStocks(s.data)
    if (t.data) setTerritories(t.data)
    if (sess.data) setSessions(sess.data)
    setLoading(false)
  }

  useEffect(() => {
    fetchData()
    const sub = supabase.channel('admin_sync')
      .on('postgres_changes', { event: '*', schema: 'public' }, fetchData)
      .subscribe()
    return () => { supabase.removeChannel(sub) }
  }, [])

  // ── Редактирование игрока ──
  const openEditPlayer = (p: any) => {
    setEditingPlayer(p)
    setEditForm({ name: p.name, color: p.color || '#808080', money: String(p.money || 0), stability: String(p.stability || 100) })
  }
  const saveEditPlayer = async () => {
    if (!editingPlayer) return
    // Через серверную функцию: она сама проверит права
    const { error } = await supabase.rpc('admin_update_player', {
      p_player: editingPlayer.id,
      p_name: editForm.name,
      p_color: editForm.color,
      p_money: parseInt(editForm.money) || 0,
      p_stability: Math.min(100, Math.max(0, parseInt(editForm.stability) || 100)),
    })
    if (error) { showToast('❌ ' + error.message); return }
    setEditingPlayer(null)
    showToast('✅ Игрок сохранён')
    fetchData()
  }
  const deletePlayer = async (id: string, name: string) => {
    if (!(await confirmDialog({
      title: 'Удаление игрока',
      message: `Удалить "${name}" и все его данные?`,
      confirmText: 'Удалить',
      danger: true,
    }))) return
    const { error } = await supabase.rpc('admin_delete_player', { p_player: id })
    if (error) { showToast('❌ ' + error.message); return }
    showToast('🗑 Игрок удалён')
    fetchData()
  }
  const adjustBalance = async (id: string, current: number) => {
    const val = await promptDialog({
      title: 'Изменить баланс',
      message: `Текущий баланс: $${current}. Введите изменение (например: 1000 или -500):`,
      placeholder: '1000 или -500',
      confirmText: 'Применить',
    })
    if (!val) return
    const delta = parseInt(val, 10)
    if (isNaN(delta)) { showToast('❌ Введите целое число'); return }
    const { error } = await supabase.rpc('admin_adjust_money', {
      p_player: id, p_delta: delta,
    })
    if (error) { showToast('❌ ' + error.message); return }
    fetchData()
  }

  // ── Территории ──
  const deleteTerritory = async (id: string) => {
    const { error } = await supabase.rpc('admin_delete_territory', { p_territory: id })
    if (error) { showToast('❌ ' + error.message); return }
    fetchData()
  }
  const deleteAllTerritories = async (ownerId: string, name: string) => {
    if (!(await confirmDialog({
      title: 'Удаление территорий',
      message: `Удалить ВСЕ территории "${name}"?`,
      confirmText: 'Удалить все',
      danger: true,
    }))) return
    const { error } = await supabase.rpc('admin_delete_territories_of', { p_owner: ownerId })
    if (error) { showToast('❌ ' + error.message); return }
    showToast('🗑 Территории удалены')
    fetchData()
  }
  const toggleCapital = async (t: any) => {
    const { error } = await supabase.rpc('admin_toggle_capital', { p_territory: t.id })
    if (error) { showToast('❌ ' + error.message); return }
    fetchData()
  }
  const saveChangeOwner = async () => {
    if (!changingOwner) return
    const { error } = await supabase.rpc('admin_set_territory_owner', {
      p_territory: changingOwner.id, p_owner: newOwnerId || null,
    })
    if (error) { showToast('❌ ' + error.message); return }
    setChangingOwner(null)
    fetchData()
  }

  // ── Акции ──
  const toggleMod = (modId: string) => {
    const cur = editingStock.active_modifiers || []
    setEditingStock({ ...editingStock, active_modifiers: cur.includes(modId) ? cur.filter((i: string) => i !== modId) : [...cur, modId] })
  }
  const getCalc = (stock: any) => {
    let pct = 0
    MODS_CONFIG.forEach(g => g.items.forEach(i => { if (stock.active_modifiers?.includes(i.id)) pct += i.pct }))
    const base = stock.base_price || stock.price
    return { price: Math.max(1, Math.round(base + base * pct / 100)), pct }
  }
  const saveChanges = async () => {
    const { price } = getCalc(editingStock)
    const { error } = await supabase.rpc('admin_update_stock', {
      p_stock: editingStock.id,
      p_price: price,
      p_modifiers: editingStock.active_modifiers,
    })
    if (error) { showToast('❌ ' + error.message); return }
    setEditingStock(null)
    showToast('✅ Акция обновлена')
    fetchData()
  }

  // ── Сессии ──
  const endSession = async (sess: any) => {
    setEndingSession(sess)
  }
  const confirmEndSession = async (winnerId: string | null) => {
    if (!endingSession) return
    // Завершение игры и уведомления — одной серверной операцией
    const { error } = await supabase.rpc('admin_end_session', {
      p_session: endingSession.id,
      p_winner: winnerId,
    })
    if (error) { showToast('❌ ' + error.message); return }
    setEndingSession(null)
    showToast('🏁 Игра завершена!')
    fetchData()
  }
  const deleteSession = async (id: string) => {
    if (!(await confirmDialog({
      title: 'Удаление сессии',
      message: 'Удалить сессию?',
      confirmText: 'Удалить',
      danger: true,
    }))) return
    const { error } = await supabase.rpc('admin_delete_session', { p_session: id })
    if (error) { showToast('❌ ' + error.message); return }
    fetchData()
  }

  if (loading) return (
    <div className="h-screen bg-black flex items-center justify-center font-black text-white text-2xl animate-pulse">
      ADMIN_LOADING...
    </div>
  )

  // Нет прав — показываем заглушку. Данные даже не запрашивались,
  // а любые админ-операции сервер отклонит в любом случае.
  if (isAdmin !== true) return (
    <div className="h-screen bg-[#0a0a0c] flex items-center justify-center p-6">
      <div className="text-center max-w-md">
        <p className="text-6xl mb-4">🔒</p>
        <h1 className="text-2xl font-black text-white mb-2">Доступ закрыт</h1>
        <p className="text-zinc-500 text-sm mb-6">
          Эта страница доступна только администраторам игры.
        </p>
        <Link href="/" className="inline-block bg-yellow-500 text-black px-6 py-3 rounded-xl font-black hover:bg-yellow-400 transition-all">
          ← Вернуться в игру
        </Link>
      </div>
    </div>
  )

  const svgW = COLS * Math.sqrt(3) * SIZE + SIZE * 4
  const svgH = ROWS * SIZE * 1.5 + SIZE * 2

  const TABS: { id: Tab; label: string }[] = [
    { id: 'players', label: '👤 Игроки' },
    { id: 'stocks', label: '📈 Акции' },
    { id: 'territories', label: '🗂️ Территории' },
    { id: 'map', label: '🗺️ Карта' },
    { id: 'sessions', label: '🎮 Сессии' },
  ]

  return (
    <main className="min-h-screen bg-[#0a0a0c] text-zinc-400 font-sans">
      {/* Toast */}
      {toast && (
        <div className="fixed top-6 right-6 z-[999] bg-green-600 text-white px-6 py-3 rounded-2xl font-black shadow-2xl animate-bounce">
          {toast}
        </div>
      )}

      {/* Шапка */}
      <header className="border-b border-zinc-800 bg-[#121217] px-6 py-3 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto flex justify-between items-center">
          <h1 className="text-2xl font-black italic text-white uppercase">
            Nexus <span className="text-red-600">Admin</span>
          </h1>
          <div className="flex items-center gap-3">
            <Link href="/" className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-yellow-500 hover:border-yellow-500 transition-all">
              🏠 Сайт
            </Link>
            <Link href="/map" className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-blue-400 hover:border-blue-400 transition-all">
              🗺️ Карта
            </Link>
            <Link href="/lobby" className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-green-400 hover:border-green-400 transition-all">
              🎮 Лобби
            </Link>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto p-6">
        {/* Табы */}
        <div className="flex gap-2 mb-8 bg-[#121217] border border-zinc-800 rounded-2xl p-2 flex-wrap">
          {TABS.map(tab => (
            <button key={tab.id} onClick={() => setActiveTab(tab.id)}
              className={`px-5 py-2.5 rounded-xl text-[11px] font-black uppercase transition-all ${activeTab === tab.id ? 'bg-red-600 text-white shadow-lg' : 'text-zinc-500 hover:text-zinc-300'}`}>
              {tab.label}
            </button>
          ))}
        </div>

        {/* ═══ ТАБ: ИГРОКИ ═══ */}
        {activeTab === 'players' && (
          <div className="bg-[#121217] border border-zinc-800 rounded-[32px] p-6">
            <h2 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest mb-6">
              Игровые государства ({players.length})
            </h2>
            <div className="space-y-3">
              {players.map(p => {
                const terrCount = territories.filter(t => t.owner_id === p.id).length
                return (
                  <div key={p.id} className="bg-zinc-900/40 p-4 rounded-2xl border border-zinc-800 hover:border-zinc-600 transition-all">
                    <div className="flex justify-between items-start flex-wrap gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-6 h-6 rounded-full border-2 border-white/30 flex-shrink-0" style={{ backgroundColor: p.color }}/>
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-black text-white">{p.name}</p>
                            {p.government_type && <span className="text-[9px] bg-zinc-700 text-zinc-300 px-2 py-0.5 rounded font-bold capitalize">{p.government_type}</span>}
                          </div>
                          <p className="text-xs text-zinc-500">{terrCount} терр. • Стаб: {p.stability}% • 🪖{Math.floor(p.soldiers || 0)} • 🛡️{Math.floor(p.tanks || 0)} • ✈️{Math.floor(p.planes || 0)}</p>
                          <p className="text-sm font-mono text-emerald-400 font-black">${p.money?.toLocaleString()}</p>
                        </div>
                      </div>
                      <div className="flex gap-2 flex-wrap">
                        <button onClick={() => adjustBalance(p.id, p.money)}
                          className="px-3 py-1.5 bg-zinc-800 hover:bg-emerald-700 text-xs font-bold rounded-lg transition-all">💰±</button>
                        <button onClick={() => openEditPlayer(p)}
                          className="px-3 py-1.5 bg-zinc-800 hover:bg-blue-700 text-xs font-bold rounded-lg transition-all">✏️ Ред.</button>
                        <button onClick={() => deletePlayer(p.id, p.name)}
                          className="px-3 py-1.5 bg-zinc-800 hover:bg-red-700 text-xs font-bold rounded-lg transition-all">🗑</button>
                      </div>
                    </div>
                  </div>
                )
              })}
              {players.length === 0 && <p className="text-zinc-600 text-sm">Нет игроков. Создайте через лобби.</p>}
            </div>
          </div>
        )}

        {/* ═══ ТАБ: АКЦИИ ═══ */}
        {activeTab === 'stocks' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {stocks.map(s => {
              const { pct } = getCalc(s)
              return (
                <button key={s.id} onClick={() => setEditingStock(s)}
                  className={`bg-[#121217] border p-6 rounded-[32px] text-left transition-all relative overflow-hidden ${editingStock?.id === s.id ? 'border-red-600 ring-2 ring-red-600/20' : 'border-zinc-800 hover:border-zinc-600'}`}>
                  <div className="flex justify-between items-start">
                    <div>
                      <span className="text-[9px] font-black text-yellow-500 uppercase">{s.type}</span>
                      <h3 className="text-xl font-black italic text-white uppercase">{s.name}</h3>
                      <p className={`text-[10px] font-bold mt-1 ${pct < 0 ? 'text-red-500' : 'text-emerald-500'}`}>
                        Эффект: {pct > 0 ? '+' : ''}{pct}%
                      </p>
                    </div>
                    <p className={`text-2xl font-mono font-black ${pct < 0 ? 'text-red-500' : 'text-emerald-400'}`}>${s.price}</p>
                  </div>
                  <div className="absolute bottom-0 left-0 h-1 bg-red-600" style={{ width: `${Math.min(100, (s.active_modifiers?.length || 0) * 20)}%` }}/>
                </button>
              )
            })}
          </div>
        )}

        {/* ═══ ТАБ: ТЕРРИТОРИИ ═══ */}
        {activeTab === 'territories' && (
          <div className="space-y-6">
            {players.map(player => {
              const playerTerrs = territories.filter(t => t.owner_id === player.id)
              return (
                <div key={player.id} className="bg-[#121217] border border-zinc-800 rounded-[32px] p-6">
                  <div className="flex justify-between items-center mb-4 flex-wrap gap-2">
                    <div className="flex items-center gap-3">
                      <div className="w-5 h-5 rounded-full" style={{ backgroundColor: player.color }}/>
                      <h3 className="font-black text-white">{player.name}</h3>
                      <span className="text-zinc-500 text-sm">({playerTerrs.length})</span>
                    </div>
                    <button onClick={() => deleteAllTerritories(player.id, player.name)}
                      className="text-xs bg-red-900/30 hover:bg-red-600 text-red-400 hover:text-white px-3 py-1.5 rounded-lg font-bold border border-red-800 hover:border-red-500 transition-all">
                      🗑 Удалить все
                    </button>
                  </div>
                  {playerTerrs.length === 0 ? (
                    <p className="text-zinc-600 text-sm">Нет территорий</p>
                  ) : (
                    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                      {playerTerrs.map(t => (
                        <div key={t.id} className="bg-zinc-900/50 border border-zinc-800 rounded-2xl p-3">
                          <div className="flex justify-between mb-2">
                            <div>
                              <p className="text-xs font-bold text-white">{t.name || `(${t.x}, ${t.y})`}</p>
                              <p className="text-[10px] text-zinc-500">Стаб: {t.stability}%</p>
                            </div>
                            {t.has_capital && <span>⭐</span>}
                          </div>
                          <div className="flex gap-1 flex-wrap">
                            <button onClick={() => toggleCapital(t)}
                              className="text-[9px] bg-zinc-800 hover:bg-yellow-700 px-2 py-1 rounded-lg font-bold transition-all">
                              {t.has_capital ? '★' : '☆'} Столица
                            </button>
                            <button onClick={() => { setChangingOwner(t); setNewOwnerId(t.owner_id || '') }}
                              className="text-[9px] bg-zinc-800 hover:bg-blue-700 px-2 py-1 rounded-lg font-bold transition-all">
                              👤
                            </button>
                            <button onClick={() => deleteTerritory(t.id)}
                              className="text-[9px] bg-zinc-800 hover:bg-red-700 px-2 py-1 rounded-lg font-bold transition-all">
                              🗑
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* ═══ ТАБ: КАРТА ═══ */}
        {activeTab === 'map' && (
          <div className="bg-[#121217] border border-zinc-800 rounded-[32px] p-6">
            <p className="text-xs text-zinc-500 mb-4">Кликните на территорию чтобы сменить владельца.</p>
            <div className="overflow-auto">
              <svg width={svgW} height={svgH} className="mx-auto">
                {Array.from({ length: ROWS }, (_, row) =>
                  Array.from({ length: COLS }, (_, col) => {
                    const { x, y } = hexCenter(col, row)
                    const terr = territories.find(t => t.x === col && t.y === row)
                    const player = terr ? players.find(p => p.id === terr.owner_id) : null
                    return (
                      <g key={`${col}-${row}`} onClick={() => terr && (setChangingOwner(terr), setNewOwnerId(terr.owner_id || ''))} className="cursor-pointer">
                        <polygon points={hexPoints(x, y)} fill={player ? player.color : '#1e2329'}
                          stroke="#52525b" strokeWidth={1} opacity={!terr ? 0.3 : 1}
                          className="transition-all hover:brightness-125 hover:stroke-red-500"/>
                        {terr?.has_capital && <text x={x} y={y + 6} textAnchor="middle" fontSize="14" fill="white">⭐</text>}
                      </g>
                    )
                  })
                )}
              </svg>
            </div>
            <div className="flex flex-wrap gap-3 mt-6 pt-4 border-t border-zinc-800">
              {players.map(p => (
                <div key={p.id} className="flex items-center gap-2 px-3 py-1.5 bg-zinc-900/50 rounded-xl border border-zinc-700">
                  <div className="w-3 h-3 rounded-full" style={{ backgroundColor: p.color }}/>
                  <span className="text-xs font-bold text-white">{p.name}</span>
                  <span className="text-[10px] text-zinc-500">{territories.filter(t => t.owner_id === p.id).length} терр.</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ═══ ТАБ: СЕССИИ ═══ */}
        {activeTab === 'sessions' && (
          <div className="space-y-4">
            <h2 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">
              Игровые сессии ({sessions.length})
            </h2>
            {sessions.length === 0 && (
              <div className="bg-[#121217] border border-zinc-800 rounded-[32px] p-12 text-center text-zinc-600">
                Нет сессий. Создайте через лобби.
              </div>
            )}
            {sessions.map(sess => {
              const sessPlayers = players.filter(p => p.game_session_id === sess.id)
              const statusColor = sess.status === 'active' ? 'text-green-400' : sess.status === 'lobby' ? 'text-yellow-400' : 'text-zinc-500'
              const statusLabel = sess.status === 'active' ? '🟢 АКТИВНА' : sess.status === 'lobby' ? '🟡 ЛОББИ' : '⚫ ЗАВЕРШЕНА'
              return (
                <div key={sess.id} className="bg-[#121217] border border-zinc-800 rounded-[32px] p-6">
                  <div className="flex justify-between items-start flex-wrap gap-4">
                    <div>
                      <div className="flex items-center gap-3 mb-2">
                        <span className="text-3xl font-black font-mono text-yellow-500 tracking-widest">{sess.code}</span>
                        <span className={`text-xs font-black uppercase ${statusColor}`}>{statusLabel}</span>
                      </div>
                      <p className="text-xs text-zinc-500">
                        Создана: {new Date(sess.created_at).toLocaleString('ru')}
                        {sess.started_at && ` • Старт: ${new Date(sess.started_at).toLocaleString('ru')}`}
                        {sess.ends_at && ` • Конец: ${new Date(sess.ends_at).toLocaleString('ru')}`}
                      </p>
                      <p className="text-xs text-zinc-500 mt-1">Раунд #{sess.round_number || 0}</p>
                      <div className="flex gap-2 mt-3 flex-wrap">
                        {sessPlayers.map(p => (
                          <div key={p.id} className="flex items-center gap-1.5 bg-zinc-900 px-2 py-1 rounded-lg border border-zinc-700">
                            <div className="w-3 h-3 rounded-full" style={{ backgroundColor: p.color }}/>
                            <span className="text-[10px] font-bold text-white">{p.name}</span>
                            <span className="text-[9px] text-zinc-500">${p.money?.toLocaleString()}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="flex gap-2 flex-col">
                      {sess.status === 'active' && (
                        <button onClick={() => endSession(sess)}
                          className="px-5 py-3 bg-red-600 hover:bg-red-500 text-white font-black rounded-2xl text-sm transition-all active:scale-95 shadow-lg shadow-red-900/50">
                          🏁 ЗАВЕРШИТЬ ИГРУ
                        </button>
                      )}
                      <button onClick={() => deleteSession(sess.id)}
                        className="px-5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-400 font-bold rounded-2xl text-xs transition-all">
                        🗑 Удалить
                      </button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* ═══ МОДАЛКА: Редактирование игрока ═══ */}
      {editingPlayer && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[200]">
          <div className="bg-[#121217] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4">
            <h2 className="text-xl font-black text-white mb-6">✏️ {editingPlayer.name}</h2>
            <div className="space-y-4">
              {[
                { label: 'Имя', key: 'name', type: 'text' },
                { label: 'Деньги', key: 'money', type: 'number' },
                { label: 'Стабильность (0–100)', key: 'stability', type: 'number' },
              ].map(f => (
                <div key={f.key}>
                  <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">{f.label}</label>
                  <input type={f.type} value={(editForm as any)[f.key]}
                    onChange={e => setEditForm({ ...editForm, [f.key]: e.target.value })}
                    className="w-full bg-zinc-900 border border-zinc-700 p-3 rounded-xl text-white font-bold outline-none focus:border-zinc-500"/>
                </div>
              ))}
              <div>
                <label className="text-[10px] text-zinc-500 font-bold uppercase mb-1 block">Цвет</label>
                <div className="flex gap-2">
                  <input type="color" value={editForm.color} onChange={e => setEditForm({ ...editForm, color: e.target.value })} className="w-12 h-10 rounded cursor-pointer bg-transparent border-0"/>
                  <input value={editForm.color} onChange={e => setEditForm({ ...editForm, color: e.target.value })}
                    className="flex-1 bg-zinc-900 border border-zinc-700 p-3 rounded-xl text-white font-mono outline-none"/>
                </div>
              </div>
              <div className="flex gap-3 pt-2">
                <button onClick={() => setEditingPlayer(null)} className="flex-1 bg-zinc-800 hover:bg-zinc-700 py-3 rounded-xl font-bold text-sm transition-all">Отмена</button>
                <button onClick={saveEditPlayer} className="flex-1 bg-blue-600 hover:bg-blue-500 text-white py-3 rounded-xl font-bold text-sm transition-all">Сохранить</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══ МОДАЛКА: Смена владельца ═══ */}
      {changingOwner && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-[200]">
          <div className="bg-[#121217] border border-zinc-800 rounded-3xl p-8 max-w-sm w-full mx-4">
            <h2 className="text-xl font-black text-white mb-2">👤 Сменить владельца</h2>
            <p className="text-zinc-500 text-sm mb-6">Гекс ({changingOwner.x}, {changingOwner.y})</p>
            <div className="space-y-2 mb-6 max-h-60 overflow-y-auto">
              {players.map(p => (
                <button key={p.id} onClick={() => setNewOwnerId(p.id)}
                  className={`w-full flex items-center gap-3 p-3 rounded-xl border font-bold text-sm transition-all ${newOwnerId === p.id ? 'border-blue-500 bg-blue-900/20 text-white' : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'}`}>
                  <div className="w-4 h-4 rounded-full" style={{ backgroundColor: p.color }}/>{p.name}
                </button>
              ))}
              <button onClick={() => setNewOwnerId('')}
                className={`w-full p-3 rounded-xl border font-bold text-sm transition-all ${newOwnerId === '' ? 'border-zinc-400 bg-zinc-800 text-white' : 'border-zinc-700 bg-zinc-900 text-zinc-500'}`}>
                🚫 Нейтральная
              </button>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setChangingOwner(null)} className="flex-1 bg-zinc-800 py-3 rounded-xl font-bold text-sm">Отмена</button>
              <button onClick={saveChangeOwner} className="flex-1 bg-blue-600 text-white py-3 rounded-xl font-bold text-sm">Сохранить</button>
            </div>
          </div>
        </div>
      )}

      {/* ═══ МОДАЛКА: Завершить игру ═══ */}
      {endingSession && (
        <div className="fixed inset-0 bg-black/90 flex items-center justify-center z-[300]">
          <div className="bg-[#121217] border border-red-600/50 rounded-3xl p-8 max-w-md w-full mx-4">
            <h2 className="text-2xl font-black text-white mb-2">🏁 Завершить игру</h2>
            <p className="text-zinc-500 text-sm mb-6">Выберите победителя или завершите как ничью</p>
            <div className="space-y-2 mb-6">
              {players.filter(p => p.game_session_id === endingSession.id)
                .sort((a, b) => b.money - a.money)
                .map((p, i) => (
                <button key={p.id} onClick={() => confirmEndSession(p.id)}
                  className="w-full flex items-center justify-between p-4 rounded-2xl border border-zinc-700 bg-zinc-900 hover:border-yellow-500 hover:bg-yellow-500/10 font-bold text-sm transition-all text-white">
                  <div className="flex items-center gap-3">
                    <span className="text-lg">{i === 0 ? '🥇' : i === 1 ? '🥈' : '🥉'}</span>
                    <div className="w-4 h-4 rounded-full" style={{ backgroundColor: p.color }}/>
                    <span>{p.name}</span>
                  </div>
                  <span className="text-emerald-400 font-mono">${p.money?.toLocaleString()}</span>
                </button>
              ))}
            </div>
            <div className="flex gap-3">
              <button onClick={() => setEndingSession(null)} className="flex-1 bg-zinc-800 py-3 rounded-xl font-bold text-sm">Отмена</button>
              <button onClick={() => confirmEndSession(null)}
                className="flex-1 bg-red-600 hover:bg-red-500 text-white py-3 rounded-xl font-bold text-sm transition-all">
                🤝 Ничья
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ═══ МОДАЛКА: Модификаторы акции ═══ */}
      {editingStock && (
        <div className="fixed inset-0 bg-black/95 backdrop-blur-sm z-[100] flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-[#121217] border border-zinc-800 w-full max-w-5xl rounded-[40px] shadow-2xl flex flex-col my-auto">
            <div className="p-8 border-b border-zinc-800 flex justify-between items-center">
              <div>
                <h2 className="text-3xl font-black italic text-white uppercase">{editingStock.name}</h2>
                <p className="text-zinc-500 text-[10px] font-black uppercase tracking-[0.2em] mt-1">Модификаторы актива</p>
              </div>
              <button onClick={() => setEditingStock(null)} className="text-zinc-500 hover:text-white text-3xl font-light transition-colors">✕</button>
            </div>
            <div className="p-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8 overflow-y-auto max-h-[55vh]">
              {MODS_CONFIG.map(group => (
                <div key={group.group} className="space-y-2">
                  <h4 className="text-[10px] font-black text-zinc-500 uppercase tracking-widest border-l-2 border-red-600 pl-2">{group.group}</h4>
                  {group.items.map(item => {
                    const isActive = editingStock.active_modifiers?.includes(item.id)
                    return (
                      <button key={item.id} onClick={() => toggleMod(item.id)}
                        className={`w-full flex justify-between items-center p-3 rounded-2xl border-2 transition-all font-bold text-[11px] uppercase ${isActive ? 'bg-red-600 border-red-500 text-white' : 'bg-zinc-900 border-zinc-800 text-zinc-500 hover:border-zinc-600'}`}>
                        <span>{item.name}</span>
                        <span className={!isActive ? (item.pct >= 0 ? 'text-emerald-500' : 'text-red-500') : 'text-white'}>
                          {item.pct > 0 ? '+' : ''}{item.pct}%
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
            <div className="p-8 border-t border-zinc-800 bg-zinc-900/30 rounded-b-[40px] flex justify-between items-center flex-wrap gap-4">
              <div className="flex items-center gap-8">
                <div>
                  <p className="text-[10px] font-black text-zinc-500 uppercase mb-1">Итог</p>
                  <p className={`text-3xl font-black italic ${getCalc(editingStock).pct < 0 ? 'text-red-600' : 'text-emerald-500'}`}>
                    {getCalc(editingStock).pct > 0 ? '+' : ''}{getCalc(editingStock).pct}%
                  </p>
                </div>
                <div>
                  <p className="text-[10px] font-black text-zinc-500 uppercase mb-1">Новая цена</p>
                  <p className="text-3xl font-mono font-black text-white italic">${getCalc(editingStock).price}</p>
                </div>
              </div>
              <button onClick={saveChanges}
                className="bg-white text-black px-12 py-4 rounded-2xl font-black uppercase italic hover:bg-red-600 hover:text-white transition-all active:scale-95">
                Обновить
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
