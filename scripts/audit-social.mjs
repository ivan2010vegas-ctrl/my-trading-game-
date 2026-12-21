// АУДИТ 3/3: ЛОББИ, КОМНАТЫ, ПРАВА, ПРИВАТНОСТЬ, АДМИНКА
//
// Проверяет то, что нельзя увидеть в интерфейсе: может ли игрок сделать
// что-то запрещённое напрямую через API, и не видны ли чужие данные.
//
// ЗАПУСК: node scripts/audit-social.mjs

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const SUPA_URL = get('NEXT_PUBLIC_SUPABASE_URL')
const SUPA_KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '12345'

const mk = () => createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })
let pass = 0, fail = 0
const ok = (m) => { console.log('  ✅ ' + m); pass++ }
const bad = (m) => { console.log('  ❌ ' + m); fail++ }
const note = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(64) + '\n' + m + '\n' + '─'.repeat(64))
const is = (cond, m, detail) => cond ? ok(m) : bad(m + (detail ? ' — ' + detail : ''))

const main = async () => {
  console.log('='.repeat(64))
  console.log('АУДИТ: ЛОББИ / ПРАВА / ПРИВАТНОСТЬ / АДМИНКА')
  console.log('='.repeat(64))

  const A = mk(), B = mk(), C = mk(), ADM = mk()
  for (const c of [A, B, C, ADM]) await c.auth.signInAnonymously()

  // ── 1. Комнаты: лимит игроков, коды, статусы ──
  step('1. КОМНАТЫ И ЛОББИ')
  const { data: room, error: roomErr } = await A.rpc('create_game_room', { p_name: 'ЛОББИ-А', p_color: '#ff0000', p_gov: 'republic' })
  if (roomErr || !room?.ok) { bad('создание комнаты: ' + (roomErr?.message || '')); return }
  const sid = room.session.id, code = room.session.code, pA = room.player.id
  is(/^[A-Z0-9]{4,8}$/.test(code), 'код комнаты читаемый: ' + code)

  const bj = await B.rpc('join_game_room', { p_code: code, p_name: 'ЛОББИ-Б' })
  is(bj.data?.ok, 'второй игрок вошёл')
  const pB = bj.data?.player?.id
  is((await B.rpc('join_game_room', { p_code: code, p_name: 'ЛОББИ-Б-2' })).data?.rejoined === true,
     'повторный вход того же аккаунта возвращает того же игрока (rejoined), а не дубль')
  is((await C.rpc('join_game_room', { p_code: 'ZZZZZZ', p_name: 'Кто-то' })).data?.reason === 'not_found',
     'неверный код → not_found')

  // лимит 4 игроков
  const extra = []
  for (let i = 0; i < 3; i++) {
    const c = mk(); await c.auth.signInAnonymously()
    extra.push(await c.rpc('join_game_room', { p_code: code, p_name: 'ЛОББИ-' + (i + 2) }))
  }
  const joinedOk = extra.filter(r => r.data?.ok).length
  const full = extra.find(r => r.data?.reason === 'room_full')
  is(joinedOk === 2 && !!full, 'в комнату пускают максимум 4 игроков', `пущено ещё ${joinedOk}`)

  // ── 2. Прямая запись в таблицы (обход RPC) ──
  step('2. ПРЯМАЯ ЗАПИСЬ В ТАБЛИЦЫ ЗАПРЕЩЕНА')
  const updMoney = await A.from('players').update({ money: 999999 }).eq('id', pA)
  is(!!updMoney.error, 'players.money напрямую не изменить', updMoney.error?.message)
  const { data: myMoney } = await A.from('players').select('money').eq('id', pA).maybeSingle()
  is(Number(myMoney?.money) < 999999, 'деньги остались прежними', 'money=' + myMoney?.money)

  const updIso = await A.from('players').update({ is_admin: true }).eq('id', pA)
  is(!!updIso.error, 'players.is_admin напрямую не изменить', updIso.error?.message)

  const insPlayer = await A.from('players').insert({ game_session_id: sid, name: 'ВЗЛОМ' }).select()
  is(!!insPlayer.error, 'вставка игрока напрямую запрещена', insPlayer.error?.message)

  const updSession = await A.from('game_sessions').update({ status: 'finished' }).eq('id', sid)
  const { data: sessNow } = await A.from('game_sessions').select('status').eq('id', sid).maybeSingle()
  is(!!updSession.error || sessNow?.status !== 'finished', 'статус игры напрямую не подменить', sessNow?.status)

  const delSession = await A.from('game_sessions').delete().eq('id', sid)
  const { data: stillThere } = await A.from('game_sessions').select('id').eq('id', sid).maybeSingle()
  is(!!delSession.error || !!stillThere, 'удалить комнату напрямую нельзя')

  const updTerr = await A.from('territories').update({ owner_id: pB })
  is(!!updTerr.error, 'территории напрямую не переписать', updTerr.error?.message)

  // ── 3. Приватность ──
  step('3. ЧТО ВИДНО ЧУЖОМУ ИГРОКУ')
  const { data: profiles } = await A.from('profiles').select('*').limit(1)
  if (profiles?.length) {
    is(!('password_hash' in profiles[0]), 'хэш пароля биржи не отдаётся клиенту', Object.keys(profiles[0]).join(','))
  } else note('профилей в базе нет — проверка хэша пропущена')

  const secrets = await A.from('profile_secrets').select('*').limit(1)
  is(!!secrets.error || (secrets.data || []).length === 0, 'таблица profile_secrets закрыта')

  const supply = await A.from('money_supply').select('*').limit(1)
  is(!!supply.error || (supply.data || []).length === 0, 'money_supply закрыта от клиента')

  const gamesAll = await A.from('game_sessions').select('code,status').limit(20)
  is(!gamesAll.error, 'список комнат читается (нужен для «Открытых комнат»)')

  // event_log: чужое событие не видно
  await A.rpc('log_my_event', { p_type: 'info', p_title: 'СЕКРЕТ-А', p_message: 'только для A', p_data: {}, p_player_id: pA })
  const { data: evB } = await B.from('event_log').select('title').eq('player_id', pA).limit(5)
  is((evB || []).length === 0, 'журнал событий чужого игрока не виден')

  // chat: читается только своя комната
  await A.rpc('send_chat_message', { p_text: 'секрет комнаты', p_actor_id: pA })
  const { data: chatAll } = await B.from('chat_messages').select('message,session_id').limit(50)
  const foreign = (chatAll || []).filter(m => m.session_id && m.session_id !== sid)
  is(foreign.length === 0, 'чужие сообщения чата не видны', JSON.stringify(foreign.slice(0, 2)))

  // players: видны ли игроки других комнат
  const { data: otherPlayers } = await A.from('players').select('id,game_session_id,name').limit(200)
  const foreignPlayers = (otherPlayers || []).filter(p => p.game_session_id && p.game_session_id !== sid)
  if (foreignPlayers.length) {
    note(`⚠ игроки других комнат видны: ${foreignPlayers.length} строк (имена/деньги). Для публичного запуска это утечка`)
  } else ok('игроки других комнат не видны')

  // ── 4. Выход из комнаты и передача хоста ──
  step('4. ВЫХОД ИЗ ЛОББИ (до старта)')
  const leave = await B.rpc('leave_game_room', { p_player_id: pB })
  is(leave.data?.ok, 'игрок вышел из лобби', JSON.stringify(leave.data || leave.error))
  const { data: sessAfter } = await A.from('game_sessions').select('host_id').eq('id', sid).maybeSingle()
  is(sessAfter?.host_id === pA, 'хост остался (вышел не хост)')

  // ── 5. Админка ──
  step('5. АДМИНКА: ПАРОЛЬ, ПЕРЕБОР, ПРАВА')
  is((await A.rpc('is_admin')).data === false, 'обычный игрок не админ')
  const wrong = await A.rpc('admin_login', { p_password: 'wrong-password' })
  is(wrong.data?.reason === 'bad_password', 'неверный пароль отклонён', JSON.stringify(wrong.data))
  is((await A.rpc('is_admin')).data === false, 'после неверного пароля прав нет')
  const setPwd = await A.rpc('admin_set_password', { p_password: 'hacked' })
  is(!!setPwd.error, 'сменить пароль админа из клиента нельзя', setPwd.error?.message)

  const admIn = await ADM.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  is(admIn.data?.ok, 'верный пароль даёт права')
  is((await ADM.rpc('is_admin')).data === true, 'is_admin() = true')
  await ADM.rpc('admin_logout')
  is((await ADM.rpc('is_admin')).data === false, 'admin_logout снимает права')

  // ── Уборка ──
  step('УБОРКА')
  await ADM.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  const del = await ADM.rpc('admin_delete_session', { p_session: sid })
  del.error ? bad('удаление комнаты: ' + del.error.message) : ok('тестовая комната удалена')
  await ADM.rpc('admin_logout')

  console.log('\n' + '='.repeat(64))
  console.log(`ИТОГО: ✅ ${pass}   ❌ ${fail}`)
  console.log('='.repeat(64))
  process.exit(fail === 0 ? 0 : 2)
}

main().catch(e => { console.error('\nСбой аудита:', e.message); process.exit(1) })
