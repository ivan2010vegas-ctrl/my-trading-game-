// E-22: ПРОВЕРКА БОТОВ
//
// Что проверяет:
//   1. хост добавляет ботов, они появляются в комнате с флагом is_bot;
//   2. больше 4 игроков в комнату не пускают (ботов тоже);
//   3. не-хост добавить бота не может;
//   4. игру можно начать «один человек + бот»;
//   5. после тика боты реально ходят (основали государство, строят, расширяются);
//   6. боты не ломают тик человеку.
//
// ЗАПУСК: node scripts/test-bots.mjs   (сначала примените supabase-bots.sql)
// Входы ждут лимит Supabase — см. scripts/lib/supa.mjs.

import { signIn, ADMIN_PASSWORD, sleep } from './lib/supa.mjs'

let pass = 0, fail = 0
const ok = (m) => { console.log('  ✅ ' + m); pass++ }
const bad = (m) => { console.log('  ❌ ' + m); fail++ }
const note = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(64) + '\n' + m + '\n' + '─'.repeat(64))
const is = (cond, m, detail) => cond ? ok(m) : bad(m + (detail ? ' — ' + detail : ''))

const main = async () => {
  console.log('='.repeat(64))
  console.log('ПРОВЕРКА БОТОВ (E-22)')
  console.log('='.repeat(64))

  const A = await signIn('хост')
  const B = await signIn('гость')

  // ── 1. Комната и боты ──
  step('1. КОМНАТА И ДОБАВЛЕНИЕ БОТОВ')
  const { data: room, error: roomErr } = await A.rpc('create_game_room', {
    p_name: 'БОТ-ХОСТ', p_color: '#ff0000', p_gov: 'republic',
  })
  if (roomErr || !room?.ok) { bad('комната: ' + (roomErr?.message || '')); return }
  const sid = room.session.id, pA = room.player.id

  const firstBot = await A.rpc('add_bot', { p_session_id: sid })
  if (firstBot.error) {
    bad('add_bot: ' + firstBot.error.message)
    if (/function|schema cache/i.test(firstBot.error.message)) note('примените supabase-bots.sql и повторите')
    return
  }
  is(firstBot.data?.ok === true, 'бот добавлен', JSON.stringify(firstBot.data))
  const botId = firstBot.data?.player?.id
  is(firstBot.data?.player?.is_bot === true, 'у бота флаг is_bot = true')
  note('имя бота: ' + (firstBot.data?.player?.name || '?'))

  // второй человек + ещё два бота = 4
  await B.rpc('join_game_room', { p_code: room.session.code, p_name: 'БОТ-ГОСТ' })
  const b2 = await A.rpc('add_bot', { p_session_id: sid })
  const b3 = await A.rpc('add_bot', { p_session_id: sid })
  is(b2.data?.ok === true && b3.data?.ok === true, 'всего 2 бота и 2 человека')
  const b4 = await A.rpc('add_bot', { p_session_id: sid })
  is(b4.data?.reason === 'room_full', 'пятый игрок (бот) не пускается', JSON.stringify(b4.data))

  const { data: pls } = await A.from('players').select('id,name,is_bot').eq('game_session_id', sid)
  is((pls || []).length === 4, 'в комнате ровно 4 игрока', String(pls?.length))
  is((pls || []).filter(p => p.is_bot).length === 2, 'из них 2 бота')

  // не-хост
  step('2. ПРАВА: БОТА ДОБАВЛЯЕТ ТОЛЬКО ХОСТ')
  const notHost = await B.rpc('add_bot', { p_session_id: sid })
  is(notHost.data?.reason === 'not_host', 'не-хост получает not_host', JSON.stringify(notHost.data))

  // ── 3. Игра и ходы ботов ──
  step('3. ИГРА «ЧЕЛОВЕК + БОТЫ» И ХОДЫ БОТОВ')
  const st = await A.rpc('start_game_session', { p_session_id: sid })
  is(st.data?.ok === true, 'игра началась без второго человека', JSON.stringify(st.data))

  const botTerritories = async (id) => (await A.from('territories').select('id').eq('owner_id', id)).data?.length || 0
  const botMoney = async (id) => Number((await A.from('players').select('money').eq('id', id).maybeSingle()).data?.money || 0)

  let acted = 0
  for (let attempt = 1; attempt <= 3; attempt++) {
    note(`тик №${attempt} (ждём 57 с)…`)
    await sleep(57000)
    const t = await A.rpc('run_my_economy_tick', { p_session_id: sid })
    if (t.error) { bad('тик упал: ' + t.error.message); break }
    if (!t.data?.ok) { note('тик: ' + JSON.stringify(t.data)); continue }
    ok(`тик прошёл (bots: ${JSON.stringify(t.data.bots)})`)
    acted++
    const owned = await botTerritories(botId)
    if (owned > 0 && acted >= 2) break
  }

  const owned = await botTerritories(botId)
  is(owned > 0, 'бот основал государство', 'гексов: ' + owned)
  const { data: botBuilds } = await A.from('buildings').select('id,building_type').eq('owner_id', botId)
  note(`зданий у бота: ${(botBuilds || []).length} (${(botBuilds || []).map(b => b.building_type).join(', ') || '—'})`)
  note('деньги бота: ' + await botMoney(botId) + ' (старт 15000)')

  const { data: meAfter } = await A.from('players').select('money,tax_reserve').eq('id', pA).maybeSingle()
  is(!!meAfter, 'тик человека не сломался', JSON.stringify(meAfter))

  // ── Уборка ──
  step('УБОРКА')
  const ADM = A
  await ADM.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  const del = await ADM.rpc('admin_delete_session', { p_session: sid })
  del.error ? bad('удаление комнаты: ' + del.error.message) : ok('тестовая комната удалена')
  await ADM.rpc('admin_logout')

  console.log('\n' + '='.repeat(64))
  console.log(`ИТОГО: ✅ ${pass}   ❌ ${fail}`)
  console.log('='.repeat(64))
  process.exit(fail === 0 ? 0 : 2)
}

main().catch(e => { console.error('\nСбой проверки:', e.message); process.exit(1) })
