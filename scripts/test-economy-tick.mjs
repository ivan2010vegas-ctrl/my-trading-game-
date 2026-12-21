// E-16: ПРОВЕРКА ЭКОНОМИЧЕСКОГО ТИКА
//
// Симптом, который ловит этот тест: в шапке карты таймер замирает на «0:00»,
// ресурсы не растут у всех игроков сразу. Причина — тик падал в базе
// (42702 "column reference b.building_type is ambiguous", см. supabase-fix-economy-tick.sql).
//
// ЗАПУСК: node scripts/test-economy-tick.mjs
//
// Тест создаёт СВОЮ комнату на двух тестовых аккаунтах, проверяет тик
// и в конце удаляет комнату через админскую функцию (нужен пароль 12345).

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const SUPA_URL = get('NEXT_PUBLIC_SUPABASE_URL')
const SUPA_KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '12345'
const TICK_WAIT_SEC = 56

let fails = 0
const ok   = (m) => console.log('  ✅ ' + m)
const bad  = (m) => { console.log('  ❌ ' + m); fails++ }
const info = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(60) + '\n' + m + '\n' + '─'.repeat(60))
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const newClient = () => createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } })

const main = async () => {
  console.log('='.repeat(60))
  console.log('ПРОВЕРКА ЭКОНОМИЧЕСКОГО ТИКА (E-16)')
  console.log('='.repeat(60))

  const A = newClient(); const B = newClient(); const ADM = newClient()
  for (const c of [A, B, ADM]) { const { error } = await c.auth.signInAnonymously(); if (error) { bad('вход: ' + error.message); return } }

  // ── 1. Своя комната ──
  step('1. ТЕСТОВАЯ КОМНАТА')
  const { data: room, error: roomErr } = await A.rpc('create_game_room', {
    p_name: 'ТИК-А', p_color: '#ff0000', p_gov: 'republic',
  })
  if (roomErr || !room?.ok) { bad('создание комнаты: ' + (roomErr?.message || '')); return }
  const sid = room.session.id
  info('комната ' + room.session.code)
  const j = await B.rpc('join_game_room', { p_code: room.session.code, p_name: 'ТИК-Б', p_color: '#00ff00', p_gov: 'monarchy' })
  j.data?.ok ? ok('второй игрок вошёл') : bad('второй игрок: ' + JSON.stringify(j.data || j.error))
  const st = await A.rpc('start_game_session', { p_session_id: sid })
  st.data?.ok ? ok('игра началась') : bad('старт: ' + JSON.stringify(st.data || st.error))

  // ── 2. Первый тик ──
  step('2. ПЕРВЫЙ ТИК')
  const t1 = await A.rpc('run_my_economy_tick', { p_session_id: sid })
  if (t1.error) {
    bad('тик падает: ' + t1.error.message)
    if (/ambiguous/i.test(t1.error.message)) {
      info('это та самая ошибка E-16 — примените supabase-fix-economy-tick.sql')
    }
  } else {
    const r = t1.data
    if (r.ok) ok('тик выполнен сразу: игроков ' + r.players)
    else if (r.reason === 'too_soon') ok(`ждём следующего: too_soon, next_in = ${r.next_in ?? 'null'}`)
    else bad('неожиданный ответ: ' + JSON.stringify(r))
  }

  // ── 3. Тик после паузы ──
  step(`3. ТИК ЧЕРЕЗ ${TICK_WAIT_SEC} С (должен начислить ресурсы)`)
  info('ждём…')
  await sleep(TICK_WAIT_SEC * 1000)
  const { data: before } = await A.from('players').select('bricks_reserve, steel_reserve, money, tax_reserve').eq('id', room.player.id).maybeSingle()
  const t2 = await A.rpc('run_my_economy_tick', { p_session_id: sid })
  if (t2.error) bad('тик падает: ' + t2.error.message)
  else if (!t2.data?.ok) bad('тик не выполнен: ' + JSON.stringify(t2.data))
  else ok(`тик выполнен, игроков обработано: ${t2.data.players}`)

  const { data: after } = await A.from('players').select('bricks_reserve, steel_reserve, money, tax_reserve').eq('id', room.player.id).maybeSingle()
  const grew = ['bricks_reserve', 'steel_reserve', 'money', 'tax_reserve']
    .some(k => Number(after?.[k] || 0) > Number(before?.[k] || 0))
  grew ? ok(`ресурсы выросли: 🧱 ${before?.bricks_reserve} → ${after?.bricks_reserve}, ⚙ ${before?.steel_reserve} → ${after?.steel_reserve}, 💰 ${before?.money} → ${after?.money}, налог ${before?.tax_reserve} → ${after?.tax_reserve}`)
       : bad('ресурсы НЕ выросли — тик прошёл вхолостую')

  // ── 4. Уборка ──
  step('4. УБОРКА ТЕСТОВОЙ КОМНАТЫ')
  const login = await ADM.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  if (login.data?.ok) {
    const del = await ADM.rpc('admin_delete_session', { p_session: sid })
    del.error ? bad('удаление: ' + del.error.message) : ok('комната удалена')
    await ADM.rpc('admin_logout')
  } else {
    info('админ-вход не удался — удалите комнату вручную: ' + room.session.code)
  }

  console.log('\n' + '='.repeat(60))
  console.log(fails === 0 ? '🎉 ТИК РАБОТАЕТ — экономика идёт' : `⚠ ОШИБОК: ${fails}`)
  console.log('='.repeat(60))
  process.exit(fails === 0 ? 0 : 1)
}

main().catch(e => { console.error('\nОшибка:', e.message); process.exit(1) })
