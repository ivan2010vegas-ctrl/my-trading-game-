'use client'
// АДМИНКА (E-09)
//
// Что исправлено по сравнению с первой версией:
//   • единый клиент Supabase (E-01) вместо собственного createClient;
//   • «Доступ закрыт» показывается ТОЛЬКО когда сервер ответил «вы не админ».
//     Сетевой сбой / истёкший токен раньше выглядели как отказ в правах — теперь
//     это отдельный экран с причиной и кнопкой «Повторить»;
//   • данные грузятся ПО КОМНАТЕ, а не все комнаты одним списком: у PostgREST
//     лимит 1000 строк, и часть игроков/территорий молча пропадала;
//   • кнопки заблокированы на время запроса (раньше двойной клик отправлял RPC дважды);
//   • нативные confirm/prompt заменены на стилизованные confirmDialog/promptDialog;
//   • realtime с debounce и только по нужным таблицам (раньше любое изменение
//     в любой таблице базы перезагружало всю админку).
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { callRpc } from '@/lib/dbw'
import { confirmDialog, promptDialog } from '../components/Notifications'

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
// 'locked' — вход не выполнен: показываем форму пароля (E-15).
// 'denied' остаётся для случая «сервер отказал уже во время работы».
type AccessState = 'checking' | 'granted' | 'locked' | 'denied' | 'error'

/** Размер страницы: заметно больше 1000, но с запасом под лимит PostgREST на один ответ */
const PAGE = 1000
const MAX_PAGES = 50

/** Человекочитаемая причина ошибки админского запроса */
function describeAdminError(err: any): string {
  const msg = String(err?.message || err || '')
  const code = String(err?.code || '')
  if (/permission denied|недостаточно прав|требуются права/i.test(msg) || code === '42501') return 'Недостаточно прав администратора'
  if (/JWT expired|jwt.*expired/i.test(msg)) return 'Сессия истекла — перезайдите и повторите'
  if (/fetch|network|timeout/i.test(msg)) return 'Нет связи с сервером — проверьте интернет и повторите'
  return msg || 'Неизвестная ошибка сервера'
}

export default function AdminPanel() {
  const [players, setPlayers]         = useState<any[]>([])
  const [stocks, setStocks]           = useState<any[]>([])
  const [territories, setTerritories] = useState<any[]>([])
  const [sessions, setSessions]       = useState<any[]>([])
  // Доступ проверяется НА СЕРВЕРЕ. Прятать ссылку бесполезно —
  // любой может открыть /admin вручную, но данные не загрузятся.
  const [isAdmin, setIsAdmin]         = useState<boolean | null>(null)
  const [accessState, setAccessState] = useState<AccessState>('checking')
  const [accessError, setAccessError] = useState('')
  // E-15: вход в админку по паролю (проверяется на сервере, см. supabase-admin-login.sql)
  const [password, setPassword]       = useState('')
  const [loginBusy, setLoginBusy]     = useState(false)
  const [loginError, setLoginError]   = useState('')
  const [selectedSessionId, setSelectedSessionId] = useState<string>('')
  const [editingStock, setEditingStock]   = useState<any>(null)
  const [loading, setLoading]             = useState(true)
  const [busy, setBusy]                   = useState<string | null>(null)
  const [activeTab, setActiveTab]         = useState<Tab>('players')
  const [editingPlayer, setEditingPlayer] = useState<any>(null)
  const [editForm, setEditForm]           = useState({ name: '', color: '', money: '', stability: '' })
  const [changingOwner, setChangingOwner] = useState<any>(null)
  const [newOwnerId, setNewOwnerId]       = useState('')
  const [endingSession, setEndingSession] = useState<any>(null)
  const [toastMsg, setToastMsg]           = useState('')
  const toastRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reloadRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const busyRef = useRef(false)
  busyRef.current = busy !== null

  const showToast = (msg: string) => {
    setToastMsg(msg)
    if (toastRef.current) clearTimeout(toastRef.current)
    toastRef.current = setTimeout(() => setToastMsg(''), 3200)
  }
  useEffect(() => () => { if (toastRef.current) clearTimeout(toastRef.current); if (reloadRef.current) clearTimeout(reloadRef.current) }, [])

  /**
   * E-15: вход по паролю. Пароль проверяет функция admin_login на сервере
   * (в браузере его нет). При успехе сервер добавляет ТЕКУЩИЙ аккаунт в
   * таблицу admins, после чего обычные админ-проверки начинают работать.
   */
  const submitPassword = async () => {
    if (loginBusy) return
    setLoginError('')
    if (!password.trim()) { setLoginError('Введите пароль'); return }
    setLoginBusy(true)
    try {
      const { data, error } = await callRpc('admin_login', { p_password: password })
      if (error) {
        // Функции нет в базе — миграция не применена
        if (/PGRST202|Could not find the function|schema cache/i.test(String(error.message || ''))) {
          setLoginError('База не обновлена: запустите supabase-admin-login.sql в Supabase SQL Editor и повторите.')
        } else if (/JWT|jwt|session|no api key|Требуется вход|permission denied for function/i.test(String(error.message || ''))) {
          setLoginError('Сессия входа не подтвердилась — обновите страницу (F5) и повторите.')
        } else {
          setLoginError(describeAdminError(error))
        }
        return
      }
      const res = data as { ok?: boolean; reason?: string } | null
      if (!res?.ok) {
        setLoginError(
          res?.reason === 'bad_password'       ? 'Неверный пароль' :
          res?.reason === 'too_many_attempts'  ? 'Слишком много попыток — подождите 10 минут' :
          res?.reason === 'no_password_set'    ? 'Пароль не задан в базе: запустите supabase-admin-login.sql' :
          res?.reason === 'no_auth'            ? 'Сессия входа не подтвердилась — обновите страницу (F5)' :
          'Не удалось войти'
        )
        return
      }
      setPassword('')
      showToast('🔓 Добро пожаловать, админ')
      // Перечитываем данные: is_admin теперь true → accessState = 'granted'
      setAccessState('checking')
      await fetchData(selectedSessionId)
    } catch (e: any) {
      setLoginError(describeAdminError(e))
    } finally {
      setLoginBusy(false)
    }
  }

  /** E-15: снять права админа с этого аккаунта и вернуться к экрану пароля */
  const logoutAdmin = async () => {
    const ok = await confirmDialog({
      title: 'Выйти из админки',
      message: 'Снять права администратора с этого аккаунта? Понадобится пароль, чтобы войти снова.',
      confirmText: 'Выйти',
      danger: true,
    })
    if (!ok) return
    const { error } = await callRpc('admin_logout')
    if (error) { showToast('❌ ' + describeAdminError(error)); return }
    setIsAdmin(false)
    setPlayers([]); setTerritories([]); setStocks([]); setSessions([])
    setAccessState('locked')
    setPassword('')
    setLoginError('')
    showToast('🔒 Вы вышли из админки')
  }

  /** Загрузить все страницы выборки (обход лимита PostgREST 1000 строк) */
  const fetchAllPages = async (build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>) => {
    const all: any[] = []
    for (let page = 0; page < MAX_PAGES; page++) {
      const from = page * PAGE
      const { data, error } = await build(from, from + PAGE - 1)
      if (error) throw error
      const rows = data || []
      all.push(...rows)
      if (rows.length < PAGE) break
    }
    return all
  }

  const fetchData = useCallback(async (sessionId?: string, opts?: { silent?: boolean }) => {
    const sid = sessionId !== undefined ? sessionId : selectedSessionId
    if (!opts?.silent) setLoading(true)
    try {
      // Проверяем права серверной функцией (не по флагу в React!)
      const { data: adminFlag, error: adminErr } = await callRpc('is_admin')
      if (adminErr) {
        console.error('is_admin:', adminErr.message)
        setAccessError(describeAdminError(adminErr))
        setAccessState('error')
        setIsAdmin(false)
        return
      }
      if (adminFlag !== true) {
        // E-15: не админ — не тупик, а экран входа по паролю
        setAccessState('locked')
        setIsAdmin(false)
        return
      }
      setAccessState('granted')
      setIsAdmin(true)

      const [sess, p, s, t] = await Promise.all([
        fetchAllPages((from, to) =>
          supabase.from('game_sessions').select('*').order('created_at', { ascending: false }).range(from, to)),
        fetchAllPages((from, to) =>
          supabase.from('players').select('*').order('money', { ascending: false }).range(from, to)),
        fetchAllPages((from, to) =>
          supabase.from('stocks').select('*').order('id').range(from, to)),
        fetchAllPages((from, to) => {
          let q = supabase.from('territories').select('*').order('id')
          if (sid) q = q.eq('session_id', sid)
          return q.range(from, to)
        }),
      ])
      setSessions(sess)
      setPlayers(sid ? p.filter((pl: any) => pl.game_session_id === sid) : p)
      setStocks(s)
      setTerritories(t)
    } catch (e: any) {
      console.error('admin fetch error:', e)
      setAccessError(describeAdminError(e))
      setAccessState('error')
      showToast('❌ ' + describeAdminError(e))
    } finally {
      setLoading(false)
    }
  }, [selectedSessionId])

  // Первичная загрузка + выбор комнаты + realtime с debounce
  useEffect(() => { fetchData(selectedSessionId) }, [selectedSessionId])
  useEffect(() => {
    if (accessState !== 'granted') return
    let reloadTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => { fetchData(selectedSessionId, { silent: true }) }, 900)
    }
    const ch = supabase.channel('admin_sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'territories' }, scheduleReload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'game_sessions' }, scheduleReload)
      .subscribe()
    return () => { if (reloadTimer) clearTimeout(reloadTimer); supabase.removeChannel(ch) }
  }, [accessState, selectedSessionId, fetchData])

  /**
   * Обёртка админской операции: блокирует кнопки на время запроса,
   * проверяет ошибку и перечитывает данные. Раньше двойной клик отправлял RPC дважды,
   * а результат большинства запросов не проверялся вовсе.
   */
  const runOp = async (key: string, fn: () => PromiseLike<{ error: any }>, okText?: string) => {
    if (busyRef.current) return false
    setBusy(key)
    try {
      const { error } = await fn()
      if (error) {
        showToast('❌ ' + describeAdminError(error))
        if (/требуются права|permission denied/i.test(String(error.message))) setAccessState('denied')
        return false
      }
      if (okText) showToast(okText)
      await fetchData(selectedSessionId, { silent: true })
      return true
    } catch (e: any) {
      showToast('❌ ' + describeAdminError(e))
      return false
    } finally {
      setBusy(null)
    }
  }

  // ── Редактирование игрока ──
  const openEditPlayer = (p: any) => {
    setEditingPlayer(p)
    setEditForm({
      name: p.name,
      color: p.color || '#808080',
      money: String(p.money ?? 0),
      // E-09: `p.stability || 100` превращал стабильность 0 в 100. Теперь 0 остаётся 0.
      stability: String(p.stability ?? 100),
    })
  }
  const saveEditPlayer = async () => {
    if (!editingPlayer) return
    // Пустое поле стабильности → оставить как есть (не 100)
    const stabilityRaw = editForm.stability.trim()
    const stability = stabilityRaw === '' ? Number(editingPlayer.stability ?? 100) : Number(stabilityRaw)
    // Через серверную функцию: она сама проверит права
    const ok = await runOp('savePlayer', () => supabase.rpc('admin_update_player', {
      p_player: editingPlayer.id,
      p_name: editForm.name,
      p_color: editForm.color,
      p_money: Number(editForm.money) || 0,
      p_stability: Math.min(100, Math.max(0, Number.isFinite(stability) ? stability : 0)),
    }), '✅ Игрок сохранён')
    if (ok) setEditingPlayer(null)
  }
  const deletePlayer = async (id: string, name: string) => {
    if (!(await confirmDialog({
      title: 'Удаление игрока',
      message: `Удалить "${name}" и все его данные?`,
      confirmText: 'Удалить',
      danger: true,
    }))) return
    await runOp('delPlayer:' + id, () => supabase.rpc('admin_delete_player', { p_player: id }), '🗑 Игрок удалён')
  }
  const adjustBalance = async (id: string, current: number) => {
    const val = await promptDialog({
      title: 'Изменить баланс',
      message: `Текущий баланс: $${current}. Введите изменение (например: 1000 или -500):`,
      placeholder: '1000 или -500',
      confirmText: 'Применить',
    })
    if (!val) return
    const delta = Number(val)
    if (!Number.isFinite(delta)) { showToast('❌ Введите число'); return }
    await runOp('money:' + id, () => supabase.rpc('admin_adjust_money', { p_player: id, p_delta: delta }))
  }

  // ── Территории ──
  const deleteTerritory = async (id: string) => {
    await runOp('delTerr:' + id, () => supabase.rpc('admin_delete_territory', { p_territory: id }))
  }
  const deleteAllTerritories = async (ownerId: string, name: string) => {
    if (!(await confirmDialog({
      title: 'Удаление территорий',
      message: `Удалить ВСЕ территории "${name}"?`,
      confirmText: 'Удалить все',
      danger: true,
    }))) return
    await runOp('delTerrs:' + ownerId, () => supabase.rpc('admin_delete_territories_of', { p_owner: ownerId }), '🗑 Территории удалены')
  }
  const toggleCapital = async (t: any) => {
    await runOp('capital:' + t.id, () => supabase.rpc('admin_toggle_capital', { p_territory: t.id }))
  }
  const saveChangeOwner = async () => {
    if (!changingOwner) return
    const ok = await runOp('owner:' + changingOwner.id, () => supabase.rpc('admin_set_territory_owner', {
      p_territory: changingOwner.id, p_owner: newOwnerId || null,
    }))
    if (ok) setChangingOwner(null)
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
    if (!editingStock) return
    const { price } = getCalc(editingStock)
    const ok = await runOp('stock:' + editingStock.id, () => supabase.rpc('admin_update_stock', {
      p_stock: editingStock.id,
      p_price: price,
      p_modifiers: editingStock.active_modifiers,
    }), '✅ Акция обновлена')
    if (ok) setEditingStock(null)
  }

  // ── Сессии ──
  const endSession = async (sess: any) => {
    setEndingSession(sess)
  }
  const confirmEndSession = async (winnerId: string | null) => {
    if (!endingSession) return
    // Завершение игры и уведомления — одной серверной операцией
    const ok = await runOp('endSession:' + endingSession.id, () => supabase.rpc('admin_end_session', {
      p_session: endingSession.id,
      p_winner: winnerId,
    }), '🏁 Игра завершена!')
    if (ok) setEndingSession(null)
  }
  const deleteSession = async (id: string) => {
    if (!(await confirmDialog({
      title: 'Удаление сессии',
      message: 'Удалить сессию?',
      confirmText: 'Удалить',
      danger: true,
    }))) return
    await runOp('delSession:' + id, () => supabase.rpc('admin_delete_session', { p_session: id }), '🗑 Сессия удалена')
  }

  if (accessState === 'checking' || (accessState === 'granted' && loading && sessions.length === 0)) return (
    <div className="h-screen bg-black flex items-center justify-center font-black text-white text-2xl animate-pulse">
      ADMIN_LOADING...
    </div>
  )

  // E-09: ошибка ПРОВЕРКИ ДОСТУПА (сеть/JWT/сервер) ≠ «Доступ закрыт».
  // Раньше любая ошибка is_admin показывала «Доступ закрыт», и админ думал, что у него нет прав.
  if (accessState === 'error') return (
    <div className="h-screen bg-[#0a0a0c] flex items-center justify-center p-6">
      <div className="text-center max-w-md">
        <p className="text-6xl mb-4">⚠️</p>
        <h1 className="text-2xl font-black text-white mb-2">Не удалось проверить доступ</h1>
        <p className="text-zinc-500 text-sm mb-2">Это сетевая ошибка или истёкшая сессия, а не отказ в правах.</p>
        <p className="text-red-400/90 text-xs font-mono mb-6 break-words">{accessError || 'Нет связи с сервером'}</p>
        <div className="flex items-center justify-center gap-3">
          <button onClick={() => fetchData(selectedSessionId)} disabled={loading}
            className="bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 text-black px-6 py-3 rounded-xl font-black transition-all">
            {loading ? 'Повторяем…' : 'Повторить'}
          </button>
          <Link href="/" className="inline-block bg-zinc-800 text-zinc-300 px-6 py-3 rounded-xl font-black hover:bg-zinc-700 transition-all">
            ← В игру
          </Link>
        </div>
      </div>
    </div>
  )

  // Сервер ответил «вы не админ» — только теперь заглушка. Данные даже не запрашивались,
  // а любые админ-операции сервер отклонит в любом случае.
  // E-15: но сначала предлагаем войти по паролю — это и есть вход в админку.
  if (accessState === 'locked') return (
    <div className="min-h-screen bg-[#0a0a0c] flex items-center justify-center p-6">
      <div className="w-full max-w-sm bg-[#121217] border border-zinc-800 rounded-[28px] p-8">
        <div className="text-center mb-7">
          <p className="text-5xl mb-4">🔐</p>
          <h1 className="text-2xl font-black italic text-white uppercase">
            Nexus <span className="text-red-600">Admin</span>
          </h1>
          <p className="text-zinc-500 text-xs mt-2">Вход только по паролю администратора</p>
        </div>

        <form onSubmit={e => { e.preventDefault(); submitPassword() }} className="space-y-4">
          <div>
            <label htmlFor="admin-password"
              className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">
              Пароль
            </label>
            <input
              id="admin-password"
              type="password"
              value={password}
              onChange={e => { setPassword(e.target.value); setLoginError('') }}
              placeholder="••••••"
              autoComplete="current-password"
              autoFocus
              className="w-full bg-black/40 border border-zinc-700 p-4 rounded-2xl text-white font-black text-lg text-center tracking-[0.3em] outline-none focus:border-red-500 transition-all placeholder:text-zinc-700"
            />
          </div>

          {loginError && (
            <div className="bg-red-900/30 border border-red-700/40 rounded-xl p-3 text-red-300 text-xs">
              ⚠️ {loginError}
            </div>
          )}

          <button type="submit" disabled={loginBusy}
            className="w-full py-4 rounded-2xl font-black text-black bg-gradient-to-r from-red-500 to-red-600 hover:from-red-400 hover:to-red-500 disabled:opacity-50 transition-all">
            {loginBusy ? '⏳ Проверяем…' : '🔓 Войти'}
          </button>
        </form>

        <div className="mt-6 text-center space-y-2">
          <Link href="/" className="text-[10px] font-black uppercase text-zinc-600 hover:text-zinc-400 transition-all">
            ← Вернуться в игру
          </Link>
          <p className="text-[10px] text-zinc-700 leading-relaxed">
            Пароль хранится в базе (bcrypt), не в браузере. Права получает текущий аккаунт —
            на другом устройстве просто введите пароль снова.
          </p>
        </div>
      </div>
    </div>
  )

  if (accessState === 'denied' || isAdmin !== true) return (
    <div className="h-screen bg-[#0a0a0c] flex items-center justify-center p-6">
      <div className="text-center max-w-md">
        <p className="text-6xl mb-4">🔒</p>
        <h1 className="text-2xl font-black text-white mb-2">Доступ закрыт</h1>
        <p className="text-zinc-500 text-sm mb-6">
          Эта страница доступна только администраторам игры.
        </p>
        <div className="flex items-center justify-center gap-3 flex-wrap">
          {/* E-15: возврат к экрану пароля (например, если права только что сняли) */}
          <button onClick={() => { setAccessState('locked'); setLoginError(''); setPassword('') }}
            className="bg-red-600 text-white px-6 py-3 rounded-xl font-black hover:bg-red-500 transition-all">
            🔐 Ввести пароль
          </button>
          <Link href="/" className="inline-block bg-yellow-500 text-black px-6 py-3 rounded-xl font-black hover:bg-yellow-400 transition-all">
            ← Вернуться в игру
          </Link>
        </div>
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
      {toastMsg && (
        <div className={`fixed top-6 right-6 z-[999] text-white px-6 py-3 rounded-2xl font-black shadow-2xl animate-bounce ${toastMsg.startsWith('❌') ? 'bg-red-600' : 'bg-green-600'}`}>
          {toastMsg}
        </div>
      )}

      {/* Шапка */}
      <header className="border-b border-zinc-800 bg-[#121217] px-6 py-3 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto flex justify-between items-center">
          <h1 className="text-2xl font-black italic text-white uppercase">
            Nexus <span className="text-red-600">Admin</span>
          </h1>
          <div className="flex items-center gap-3">
            {/* E-09: данные грузятся по комнате — без этого в одном списке шли все партии (и лимит 1000 строк) */}
            <select
              value={selectedSessionId}
              onChange={e => setSelectedSessionId(e.target.value)}
              className="bg-zinc-900 border border-zinc-700 text-zinc-300 text-[11px] font-bold rounded-xl px-3 py-2 outline-none focus:border-red-500 max-w-[260px]"
              aria-label="Комната для управления"
            >
              <option value="">Все комнаты (только обзор)</option>
              {sessions.map((s: any) => (
                <option key={s.id} value={s.id}>
                  {s.code} · {s.status === 'active' ? 'активна' : s.status === 'lobby' ? 'лобби' : 'завершена'}
                </option>
              ))}
            </select>
            <button onClick={() => fetchData(selectedSessionId)} disabled={loading}
              className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-yellow-500 hover:border-yellow-500 transition-all disabled:opacity-40">
              {loading ? '⏳' : '🔄 Обновить'}
            </button>
            <Link href="/" className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-yellow-500 hover:border-yellow-500 transition-all">
              🏠 Сайт
            </Link>
            <Link href="/map" className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-blue-400 hover:border-blue-400 transition-all">
              🗺️ Карта
            </Link>
            <Link href="/lobby" className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-zinc-700 text-zinc-400 hover:text-green-400 hover:border-green-400 transition-all">
              🎮 Лобби
            </Link>
            {/* E-15: снять права админа с этого аккаунта и вернуться к экрану пароля */}
            <button onClick={logoutAdmin}
              className="text-[10px] font-black uppercase px-4 py-2 rounded-xl border border-red-900/60 text-red-500/80 hover:text-red-400 hover:border-red-600 transition-all">
              🔒 Выйти
            </button>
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
                        <button onClick={() => adjustBalance(p.id, p.money)} disabled={busy !== null}
                          className="px-3 py-1.5 bg-zinc-800 hover:bg-emerald-700 text-xs font-bold rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed">💰±</button>
                        <button onClick={() => openEditPlayer(p)} disabled={busy !== null}
                          className="px-3 py-1.5 bg-zinc-800 hover:bg-blue-700 text-xs font-bold rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed">✏️ Ред.</button>
                        <button onClick={() => deletePlayer(p.id, p.name)} disabled={busy !== null}
                          className="px-3 py-1.5 bg-zinc-800 hover:bg-red-700 text-xs font-bold rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed">🗑</button>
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
                    <button onClick={() => deleteAllTerritories(player.id, player.name)} disabled={busy !== null}
                      className="text-xs bg-red-900/30 hover:bg-red-600 text-red-400 hover:text-white px-3 py-1.5 rounded-lg font-bold border border-red-800 hover:border-red-500 transition-all disabled:opacity-40 disabled:cursor-not-allowed">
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
                            <button onClick={() => toggleCapital(t)} disabled={busy !== null}
                              className="text-[9px] bg-zinc-800 hover:bg-yellow-700 px-2 py-1 rounded-lg font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                              {t.has_capital ? '★' : '☆'} Столица
                            </button>
                            <button onClick={() => { setChangingOwner(t); setNewOwnerId(t.owner_id || '') }} disabled={busy !== null}
                              className="text-[9px] bg-zinc-800 hover:bg-blue-700 px-2 py-1 rounded-lg font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed">
                              👤
                            </button>
                            <button onClick={() => deleteTerritory(t.id)} disabled={busy !== null}
                              className="text-[9px] bg-zinc-800 hover:bg-red-700 px-2 py-1 rounded-lg font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed">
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
                        <button onClick={() => endSession(sess)} disabled={busy !== null}
                          className="px-5 py-3 bg-red-600 hover:bg-red-500 text-white font-black rounded-2xl text-sm transition-all active:scale-95 shadow-lg shadow-red-900/50 disabled:opacity-40 disabled:cursor-not-allowed">
                          🏁 ЗАВЕРШИТЬ ИГРУ
                        </button>
                      )}
                      <button onClick={() => deleteSession(sess.id)} disabled={busy !== null}
                        className="px-5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-400 font-bold rounded-2xl text-xs transition-all disabled:opacity-40 disabled:cursor-not-allowed">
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
                <button onClick={() => setEditingPlayer(null)} disabled={busy !== null} className="flex-1 bg-zinc-800 hover:bg-zinc-700 py-3 rounded-xl font-bold text-sm transition-all disabled:opacity-40">Отмена</button>
                <button onClick={saveEditPlayer} disabled={busy !== null} className="flex-1 bg-blue-600 hover:bg-blue-500 text-white py-3 rounded-xl font-bold text-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed">{busy === 'savePlayer' ? '⏳ Сохранение…' : 'Сохранить'}</button>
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
              <button onClick={() => setChangingOwner(null)} disabled={busy !== null} className="flex-1 bg-zinc-800 py-3 rounded-xl font-bold text-sm disabled:opacity-40">Отмена</button>
              <button onClick={saveChangeOwner} disabled={busy !== null} className="flex-1 bg-blue-600 text-white py-3 rounded-xl font-bold text-sm disabled:opacity-40 disabled:cursor-not-allowed">{busy ? '⏳…' : 'Сохранить'}</button>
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
                <button key={p.id} onClick={() => confirmEndSession(p.id)} disabled={busy !== null}
                  className="w-full flex items-center justify-between p-4 rounded-2xl border border-zinc-700 bg-zinc-900 hover:border-yellow-500 hover:bg-yellow-500/10 font-bold text-sm transition-all text-white disabled:opacity-40 disabled:cursor-not-allowed">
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
              <button onClick={() => setEndingSession(null)} disabled={busy !== null} className="flex-1 bg-zinc-800 py-3 rounded-xl font-bold text-sm disabled:opacity-40">Отмена</button>
              <button onClick={() => confirmEndSession(null)} disabled={busy !== null}
                className="flex-1 bg-red-600 hover:bg-red-500 text-white py-3 rounded-xl font-bold text-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed">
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
              <button onClick={saveChanges} disabled={busy !== null}
                className="bg-white text-black px-12 py-4 rounded-2xl font-black uppercase italic hover:bg-red-600 hover:text-white transition-all active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed">
                {busy === 'saveChanges' ? '⏳ Обновляем…' : 'Обновить'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
