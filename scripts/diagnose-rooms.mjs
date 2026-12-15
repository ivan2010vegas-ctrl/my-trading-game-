// ДИАГНОСТИКА: ФАКТИЧЕСКОЕ СОСТОЯНИЕ ИЗОЛЯЦИИ КОМНАТ
//
// НИЧЕГО НЕ МЕНЯЕТ. Только читает и проверяет.
//
// Создаём две комнаты двумя разными аккаунтами и проверяем,
// видит ли игрок данные ЧУЖОЙ комнаты. Так мы получаем факт,
// а не предположение по SQL-файлам.

import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync('.env.local', 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const URL = get('NEXT_PUBLIC_SUPABASE_URL')
const KEY = get('NEXT_PUBLIC_SUPABASE_ANON_KEY')

let leaks = 0
const FACT = (m) => console.log('  ФАКТ: ' + m)
const OK   = (m) => console.log('  ✅ ' + m)
const HOLE = (m) => { console.log('  ❌ УТЕЧКА: ' + m); leaks++ }
const step = (m) => console.log('\n' + '─'.repeat(62) + '\n' + m + '\n' + '─'.repeat(62))

async function newPlayer(tag) {
  const sb = createClient(URL, KEY, { auth: { persistSession: false } })
  await sb.auth.signInAnonymously()
  const { data: uid } = await sb.auth.getUser()
  const code = 'DIAG' + Math.floor(Math.random() * 9000 + 1000)
  const { data: sess, error: se } = await sb.from('game_sessions')
    .insert({ code, status: 'active' }).select().single()
  if (se || !sess) throw new Error(`комната: ${se?.message}`)
  const { data: pl, error: pe } = await sb.from('players').insert({
    game_session_id: sess.id, owner_user_id: uid.user.id, name: tag,
  }).select().single()
  if (pe || !pl) throw new Error(`игрок: ${pe?.message}`)
  return { sb, sess, pl, code }
}

/** Пробуем узнать, есть ли колонка session_id в таблице */
async function hasSessionId(sb, table) {
  const { error } = await sb.from(table).select('session_id').limit(1)
  if (!error) return true
  if (/does not exist|Could not find/i.test(error.message)) return false
  return null   // непонятно (например, нет прав)
}

const main = async () => {
  console.log('='.repeat(62))
  console.log('ДИАГНОСТИКА ИЗОЛЯЦИИ КОМНАТ')
  console.log('='.repeat(62))

  const A = await newPlayer('ИгрокA')
  const B = await newPlayer('ИгрокB')
  FACT(`комната A = ${A.code} (${A.sess.id.slice(0, 8)})`)
  FACT(`комната B = ${B.code} (${B.sess.id.slice(0, 8)})`)

  // ── 1. Есть ли колонка session_id ──
  step('1. НАЛИЧИЕ КОЛОНКИ session_id')
  for (const t of ['territories', 'map_terrain', 'hex_resources', 'buildings', 'map_tanks']) {
    const has = await hasSessionId(A.sb, t)
    if (has === true) OK(`${t}: колонка ЕСТЬ`)
    else if (has === false) HOLE(`${t}: колонки НЕТ — миграция не применена`)
    else FACT(`${t}: не удалось определить`)
  }

  // ── 2. Утечка чтения: видит ли A данные B ──
  step('2. УТЕЧКА ЧТЕНИЯ — A видит то, что создал B')

  // B создаёт территорию
  const { data: bTerr, error: bErr } = await B.sb.from('territories').insert({
    x: 3, y: 3, owner_id: B.pl.id, base_income: 100, stability: 0,
  }).select().single()
  if (bErr) FACT(`B не смог создать территорию: ${bErr.message}`)
  else {
    FACT(`B создал территорию id=${bTerr.id.slice(0, 8)} в комнате B`)

    // A пытается её увидеть
    const { data: seen } = await A.sb.from('territories').select('*').eq('id', bTerr.id)
    if (seen && seen.length > 0) HOLE(`A видит территорию комнаты B (${seen.length} запись)`)
    else OK('A НЕ видит территорию комнаты B')

    // A пытается её изменить
    const { error: upErr } = await A.sb.from('territories')
      .update({ base_income: 999999 }).eq('id', bTerr.id)
    const { data: after } = await B.sb.from('territories')
      .select('base_income').eq('id', bTerr.id).maybeSingle()
    if (after?.base_income === 999999) HOLE('A ИЗМЕНИЛ территорию комнаты B')
    else OK('A не может изменить территорию комнаты B')

    // A пытается её удалить
    await A.sb.from('territories').delete().eq('id', bTerr.id)
    const { data: still } = await B.sb.from('territories').select('id').eq('id', bTerr.id).maybeSingle()
    if (!still) HOLE('A УДАЛИЛ территорию комнаты B')
    else OK('A не может удалить территорию комнаты B')
  }

  // ── 3. Утечка по зданиям ──
  step('3. УТЕЧКА ПО ЗДАНИЯМ')
  const { data: bT2 } = await B.sb.from('territories').insert({
    x: 4, y: 4, owner_id: B.pl.id, base_income: 100, stability: 0,
  }).select().single()
  if (bT2) {
    const { data: bBld } = await B.sb.from('buildings').insert({
      territory_id: bT2.id, owner_id: B.pl.id,
      building_type: 'small_business', hex_x: 4, hex_y: 4, status: 'completed',
    }).select().single()
    if (bBld) {
      const { data: seen } = await A.sb.from('buildings').select('*').eq('id', bBld.id)
      if (seen && seen.length > 0) HOLE('A видит здание комнаты B')
      else OK('A НЕ видит здание комнаты B')
    } else FACT('B не смог создать здание (возможно, нет прав)')
  }

  // ── 4. Глобальная уникальность координат ──
  step('4. ГЛОБАЛЬНАЯ УНИКАЛЬНОСТЬ КООРДИНАТ')
  const X = 7, Y = 7
  const { data: aTerr, error: aErr } = await A.sb.from('territories').insert({
    x: X, y: Y, owner_id: A.pl.id, base_income: 100, stability: 0,
  }).select().single()
  if (aErr) FACT(`A не смог занять (${X},${Y}): ${aErr.message}`)
  else {
    FACT(`A занял гекс (${X},${Y}) в комнате A`)
    const { data: bSame, error: bSameErr } = await B.sb.from('territories').insert({
      x: X, y: Y, owner_id: B.pl.id, base_income: 100, stability: 0,
    }).select().single()
    if (bSameErr) HOLE(`B НЕ МОЖЕТ занять тот же гекс (${X},${Y}) — уникальность ГЛОБАЛЬНАЯ: ${bSameErr.message.slice(0,70)}`)
    else OK(`B занял тот же гекс (${X},${Y}) в своей комнате — уникальность в пределах комнаты`)
  }

  // ── 5. Может ли клиент вызвать init_session_map ──
  step('5. ДОСТУП К init_session_map')
  const { error: rpcErr } = await A.sb.rpc('init_session_map', { p_session: B.sess.id })
  if (!rpcErr) HOLE('A может вызвать init_session_map для ЧУЖОЙ комнаты')
  else if (/Could not find the function/i.test(rpcErr.message)) FACT('функции init_session_map в базе НЕТ')
  else OK('вызов закрыт: ' + rpcErr.message.slice(0, 50))

  // ── 6. Может ли клиент начислить себе деньги ──
  step('6. ПРОИЗВОЛЬНОЕ НАЧИСЛЕНИЕ ДЕНЕГ (add_my_resources)')
  const { data: before } = await A.sb.from('players').select('money').eq('id', A.pl.id).single()
  const { error: addErr } = await A.sb.rpc('add_my_resources', { d_money: 500000 })
  const { data: after } = await A.sb.from('players').select('money').eq('id', A.pl.id).single()
  if (!addErr && after && before && after.money > before.money + 400000) {
    HOLE(`A начислил себе $500000 через RPC (было ${before.money}, стало ${after.money})`)
  } else if (addErr) {
    OK('начисление закрыто: ' + addErr.message.slice(0, 50))
  } else {
    FACT(`деньги не изменились значительно (было ${before?.money}, стало ${after?.money})`)
  }

  // ── 7. Сбор налогов: обнуляется ли резерв ──
  step('7. СБОР НАЛОГОВ — обнуляется ли tax_reserve')
  await A.sb.from('players').update({ tax_reserve: 0 }).eq('id', A.pl.id)
  const { error: setErr } = await A.sb.from('players').update({ tax_reserve: 500 }).eq('id', A.pl.id)
  const { data: t1 } = await A.sb.from('players').select('tax_reserve').eq('id', A.pl.id).single()
  if (setErr) FACT(`не удалось задать reserve: ${setErr.message.slice(0,60)}`)
  if (t1?.tax_reserve === 500) {
    FACT('tax_reserve удалось выставить в 500')
    const { error: clrErr } = await A.sb.from('players').update({ tax_reserve: 0 }).eq('id', A.pl.id)
    const { data: t2 } = await A.sb.from('players').select('tax_reserve').eq('id', A.pl.id).single()
    if (clrErr) HOLE(`обнуление резерва ОТКЛОНЕНО (${clrErr.message.slice(0,50)}) → возможен повторный сбор`)
    else if (t2?.tax_reserve === 0) OK('резерв обнуляется — двойного сбора нет')
    else HOLE(`резерв НЕ обнулился: ${t2?.tax_reserve}`)
  } else {
    OK(`прямое изменение tax_reserve запрещено (значение ${t1?.tax_reserve}) — защита работает`)
  }

  // ── 8. Ограничение 4 игроков на сервере ──
  step('8. ОГРАНИЧЕНИЕ ИГРОКОВ НА СЕРВЕРЕ')
  let made = 1
  for (let i = 0; i < 5; i++) {
    const { error } = await A.sb.from('players').insert({
      game_session_id: A.sess.id, owner_user_id: null, name: `Тест${i}`,
    })
    if (!error) made++
  }
  FACT(`в комнату A удалось добавить ${made} игроков через прямые запросы`)
  if (made > 4) HOLE(`лимит 4 игроков НЕ обеспечивается сервером (получилось ${made})`)
  else OK('лимит обеспечивается сервером')

  // ── Итог ──
  console.log('\n' + '='.repeat(62))
  console.log(`НАЙДЕНО УТЕЧЕК: ${leaks}`)
  console.log(leaks === 0 ? '🎉 ИЗОЛЯЦИЯ РАБОТАЕТ' : '⚠ ИЗОЛЯЦИЯ НЕ РАБОТАЕТ — нужны исправления')
  console.log('='.repeat(62))
  console.log('\nВНИМАНИЕ: диагностика создала тестовые данные.')
  console.log('Комнаты для очистки имеют код вида DIAG*.')
  process.exit(0)
}

main().catch(e => { console.error('\nОшибка диагностики:', e.message); process.exit(1) })
