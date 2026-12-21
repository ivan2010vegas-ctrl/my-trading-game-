// E-29: ПРОВЕРКА ПРАВИЛА «ПОСЛЕДНИЙ ВЫЖИВШИЙ»
//
// Ловит регрессию, которую поймали вручную: раньше партия завершалась
// на ПЕРВОМ тике, если бот основал столицу, а человек ещё не успел.
//
// Сценарий:
//   1. человек + бот, старт, сразу тик  → игра НЕ должна завершиться;
//   2. человек основывает столицу      → оба играют;
//   3. админ отдаёт человеку второй гекс и снимает земли у бота
//      (имитация «человек уничтожил соперника»);
//   4. тик → победа человека.
//
// ЗАПУСК: node scripts/test-elimination.mjs

import { signIn, ADMIN_PASSWORD, sleep } from './lib/supa.mjs'

let pass = 0, fail = 0
const ok = (m) => { console.log('  ✅ ' + m); pass++ }
const bad = (m) => { console.log('  ❌ ' + m); fail++ }
const note = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(64) + '\n' + m + '\n' + '─'.repeat(64))
const is = (c, m, d) => c ? ok(m) : bad(m + (d ? ' — ' + d : ''))

const main = async () => {
  console.log('='.repeat(64))
  console.log('ПРАВИЛО «ПОСЛЕДНИЙ ВЫЖИВШИЙ» (E-29)')
  console.log('='.repeat(64))

  const A = await signIn('человек')
  const created = await A.rpc('create_game_room', { p_name: 'ЭЛИМ-ЧЕЛ', p_color: '#38bdf8', p_gov: 'republic', p_round_minutes: 30 })
  if (!created.data?.ok) { bad('комната: ' + JSON.stringify(created.data || created.error)); return }
  const sid = created.data.session.id
  const pA = created.data.player.id
  const bot = await A.rpc('add_bot', { p_session_id: sid })
  const pBot = bot.data?.player?.id
  await A.rpc('start_game_session', { p_session_id: sid })

  const status = async () => (await A.from('game_sessions').select('status,winner_id').eq('id', sid).maybeSingle()).data

  step('1. ПЕРВЫЙ ТИК: ЧЕЛОВЕК ЕЩЁ НЕ ОСНОВАЛ СТОЛИЦУ')
  await sleep(600)
  const t1 = await A.rpc('run_my_economy_tick', { p_session_id: sid })
  note('тик: ' + JSON.stringify(t1.data).slice(0, 200))
  let st = await status()
  is(st?.status === 'active', 'партия НЕ завершилась на первом тике', JSON.stringify(st))
  is(t1.data?.finished !== true, 'elimination не сработал раньше времени', JSON.stringify(t1.data))

  step('2. ЧЕЛОВЕК ОСНОВАЛ СТОЛИЦУ')
  const cap = await A.rpc('claim_territory', { p_player_id: pA, p_x: 3, p_y: 3, p_capital: true, p_soldiers: 0 })
  is(cap.data?.ok === true, 'столица человека основана', JSON.stringify(cap.data))
  await sleep(600)
  const t2 = await A.rpc('run_my_economy_tick', { p_session_id: sid })
  st = await status()
  is(st?.status === 'active', 'оба играют — партия идёт', JSON.stringify(st))
  note('тик: ' + JSON.stringify(t2.data).slice(0, 160))

  step('3. ЧЕЛОВЕК «УНИЧТОЖИЛ» БОТА (админ-операции)')
  await A.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  const { data: botTerr } = await A.from('territories').select('id').eq('owner_id', pBot).limit(1)
  const { data: myTerr } = await A.from('territories').select('id').eq('owner_id', pA).limit(1)
  if (botTerr?.[0] && myTerr?.[0]) {
    const moved = await A.rpc('admin_set_territory_owner', { p_territory: botTerr[0].id, p_owner: pA })
    if (moved.error) note('перенос гекса: ' + moved.error.message)
    // у человека теперь 2 гекса, у бота 0
    const { data: left } = await A.from('territories').select('id').eq('owner_id', pBot)
    is((left || []).length === 0, 'у бота не осталось земель')
  } else note('не удалось подготовить территории')

  step('4. ТИК → ДОСРОЧНАЯ ПОБЕДА')
  await sleep(600)
  const t3 = await A.rpc('run_my_economy_tick', { p_session_id: sid })
  note('тик: ' + JSON.stringify(t3.data).slice(0, 220))
  st = await status()
  is(st?.status === 'finished', 'партия завершена', JSON.stringify(st))
  is(st?.winner_id === pA, 'победитель — человек, уничтоживший соперника', JSON.stringify(st))

  step('УБОРКА')
  const del = await A.rpc('admin_delete_session', { p_session: sid })
  del.error ? bad('удаление комнаты: ' + del.error.message) : ok('тестовая комната удалена')
  await A.rpc('admin_logout')

  console.log('\n' + '='.repeat(64))
  console.log(`ИТОГО: ✅ ${pass}   ❌ ${fail}`)
  console.log('='.repeat(64))
  process.exit(fail === 0 ? 0 : 2)
}

main().catch(e => { console.error('\nСбой проверки:', e.message); process.exit(1) })
