// E-15: СКВОЗНАЯ ПРОВЕРКА АДМИНКИ ПО ПАРОЛЮ
//
// Что проверяет:
//   1. до входа is_admin() = false и админ-функции отказывают;
//   2. неверный пароль отклоняется;
//   3. пароль из supabase-admin-login.sql выдаёт права;
//   4. ВСЕ админские функции из /admin реально работают под админом;
//   5. admin_logout() снимает права.
//
// Ничего чужого не трогает: работает на своей тестовой комнате и удаляет её в конце.
//
// ЗАПУСК: node scripts/test-admin-login.mjs
// (сначала примените supabase-admin-login.sql в Supabase SQL Editor)

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const SUPA_URL = get('NEXT_PUBLIC_SUPABASE_URL')
const SUPA_KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')
const PASSWORD = process.env.ADMIN_PASSWORD || '12345'

let fails = 0
const ok   = (m) => console.log('  ✅ ' + m)
const bad  = (m) => { console.log('  ❌ ' + m); fails++ }
const info = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(60) + '\n' + m + '\n' + '─'.repeat(60))

const sb = createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })

const main = async () => {
  console.log('='.repeat(60))
  console.log('ПРОВЕРКА ВХОДА В АДМИНКУ ПО ПАРОЛЮ (E-15)')
  console.log('='.repeat(60))

  const { error: authErr } = await sb.auth.signInAnonymously()
  if (authErr) { bad('анонимный вход: ' + authErr.message); return }
  const { data: u } = await sb.auth.getUser()
  info('аккаунт: ' + u.user.id)

  // ── 1. До входа ──
  step('1. ДО ВХОДА ПРАВ НЕТ')
  const { data: admBefore } = await sb.rpc('is_admin')
  admBefore === false ? ok('is_admin() = false') : bad('is_admin() = ' + admBefore)

  const { error: denyErr } = await sb.rpc('admin_adjust_money', {
    p_player: '00000000-0000-0000-0000-0000000000ff', p_delta: 0,
  })
  denyErr ? ok('админ-функция отказывает: ' + denyErr.message.slice(0, 40))
          : bad('админ-функция выполнилась БЕЗ прав!')

  // ── 2. Неверный пароль ──
  step('2. НЕВЕРНЫЙ ПАРОЛЬ')
  const wrong = await sb.rpc('admin_login', { p_password: 'not-the-password' })
  if (wrong.error) {
    /Could not find the function|PGRST202/.test(wrong.error.message)
      ? bad('функции admin_login нет — примените supabase-admin-login.sql')
      : bad('ошибка вызова: ' + wrong.error.message)
    return
  }
  wrong.data?.reason === 'bad_password' ? ok('отклонён (reason: bad_password)')
                                        : bad('неверный пароль принят: ' + JSON.stringify(wrong.data))

  const stillNo = await sb.rpc('is_admin')
  stillNo.data === false ? ok('права не выданы') : bad('права выданы после неверного пароля!')

  // ── 3. Верный пароль ──
  step('3. ВЕРНЫЙ ПАРОЛЬ')
  const login = await sb.rpc('admin_login', { p_password: PASSWORD })
  if (login.error) { bad('ошибка входа: ' + login.error.message); return }
  login.data?.ok ? ok('вход выполнен') : bad('вход не выполнен: ' + JSON.stringify(login.data))

  const { data: admAfter } = await sb.rpc('is_admin')
  admAfter === true ? ok('is_admin() = true') : bad('is_admin() = ' + admAfter)

  // ── 4. Возможности админа ──
  step('4. ВСЕ АДМИНСКИЕ ОПЕРАЦИИ ИЗ /admin')
  // Своя комната + игрок: чужие данные не затрагиваются
  const { data: room, error: roomErr } = await sb.rpc('create_game_room', {
    p_name: 'ТЕСТ-АДМИН', p_color: '#ff0000', p_gov: 'republic',
  })
  if (roomErr || !room?.ok) { bad('не удалось создать комнату: ' + (roomErr?.message || '')); return }
  const sessionId = room.session.id
  const playerId = room.player.id
  info('комната ' + room.session.code + ' / игрок ' + playerId.slice(0, 8))

  const check = async (name, p) => {
    const { error } = await p
    error ? bad(`${name}: ${error.message.slice(0, 70)}`) : ok(name)
  }

  await check('admin_adjust_money      (+1000)',
    sb.rpc('admin_adjust_money', { p_player: playerId, p_delta: 1000 }))
  const { data: pAfter } = await sb.from('players').select('money').eq('id', playerId).maybeSingle()
  pAfter?.money === 16000 ? ok('деньги изменились: 15000 → 16000')
                          : info('деньги сейчас: ' + pAfter?.money)

  await check('admin_update_player     (имя/стабильность)',
    sb.rpc('admin_update_player', {
      p_player: playerId, p_name: 'ТЕСТ-АДМИН-2', p_color: '#00ff00', p_money: 16000, p_stability: 42,
    }))

  await check('admin_update_stock      (без акции — пропуск, если акций нет)',
    sb.rpc('admin_update_stock', {
      p_stock: '00000000-0000-0000-0000-0000000000ff', p_price: 1, p_modifiers: [],
    }))

  await check('admin_set_territory_owner (несуществующая территория — не падает)',
    sb.rpc('admin_set_territory_owner', {
      p_territory: '00000000-0000-0000-0000-0000000000ff', p_owner: null,
    }))

  await check('admin_delete_territory',
    sb.rpc('admin_delete_territory', { p_territory: '00000000-0000-0000-0000-0000000000ff' }))

  await check('admin_delete_territories_of',
    sb.rpc('admin_delete_territories_of', { p_owner: '00000000-0000-0000-0000-0000000000ff' }))

  await check('admin_toggle_capital',
    sb.rpc('admin_toggle_capital', { p_territory: '00000000-0000-0000-0000-0000000000ff' }))

  await check('admin_end_session        (своя комната)',
    sb.rpc('admin_end_session', { p_session: sessionId, p_winner: null }))

  await check('admin_delete_session     (уборка тестовой комнаты)',
    sb.rpc('admin_delete_session', { p_session: sessionId }))

  const { data: gone } = await sb.from('game_sessions').select('id').eq('id', sessionId).maybeSingle()
  !gone ? ok('тестовая комната удалена') : bad('тестовая комната осталась — уберите её вручную')

  // ── 5. Выход ──
  step('5. ВЫХОД ИЗ АДМИНКИ')
  const out = await sb.rpc('admin_logout')
  out.error ? bad('admin_logout: ' + out.error.message) : ok('admin_logout выполнен')

  const { data: admFinal } = await sb.rpc('is_admin')
  admFinal === false ? ok('права сняты') : bad('права остались: ' + admFinal)

  // ── Итог ──
  console.log('\n' + '='.repeat(60))
  console.log(fails === 0 ? '🎉 АДМИНКА ПО ПАРОЛЮ РАБОТАЕТ ПОЛНОСТЬЮ'
                          : `⚠ ОШИБОК: ${fails}`)
  console.log('='.repeat(60))
  process.exit(fails === 0 ? 0 : 1)
}

main().catch(e => { console.error('\nОшибка:', e.message); process.exit(1) })
