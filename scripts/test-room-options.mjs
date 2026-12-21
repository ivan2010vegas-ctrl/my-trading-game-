// E-23: ПРОВЕРКА ПАРАМЕТРОВ КОМНАТЫ (пароль, приватность, размер, цвет)
//
// Проверяет:
//   1. закрытая комната без пароля / с неверным паролем не пускает;
//   2. с верным паролем — пускает;
//   3. открытая комната пускает без пароля;
//   4. лимит max_players работает (2 → третий не входит);
//   5. цвет принимается любой (#rrggbb), мусор превращается в дефолтный;
//   6. открытые комнаты видны в lobby_rooms() с флагом приватности.
//
// ЗАПУСК: node scripts/test-room-options.mjs  (сначала supabase-rooms-options.sql)

import { signIn, ADMIN_PASSWORD } from './lib/supa.mjs'

let pass = 0, fail = 0
const ok = (m) => { console.log('  ✅ ' + m); pass++ }
const bad = (m) => { console.log('  ❌ ' + m); fail++ }
const note = (m) => console.log('  ·  ' + m)
const step = (m) => console.log('\n' + '─'.repeat(64) + '\n' + m + '\n' + '─'.repeat(64))
const is = (cond, m, detail) => cond ? ok(m) : bad(m + (detail ? ' — ' + detail : ''))

const main = async () => {
  console.log('='.repeat(64))
  console.log('ПРОВЕРКА ПАРАМЕТРОВ КОМНАТЫ (E-23)')
  console.log('='.repeat(64))

  const A = await signIn('хост')
  const B = await signIn('гость1')
  const C = await signIn('гость2')

  // ── 1. Закрытая комната на 2 игрока ──
  step('1. ЗАКРЫТАЯ КОМНАТА С ПАРОЛЕМ (2 игрока)')
  const secret = 'пароль42'
  const created = await A.rpc('create_game_room', {
    p_name: 'ЗАКРЫТАЯ', p_color: '#12ab34', p_gov: 'monarchy',
    p_private: true, p_password: secret, p_max_players: 2,
  })
  if (created.error) {
    bad('создание: ' + created.error.message)
    if (/function|schema cache/i.test(created.error.message)) note('примените supabase-rooms-options.sql и повторите')
    return
  }
  is(created.data?.ok === true, 'комната создана', JSON.stringify(created.data))
  const privId = created.data.session.id
  const code = created.data.session.code
  note('код: ' + code)
  is(created.data.session.is_private === true, 'флаг приватности сохранён')
  is(Number(created.data.session.max_players) === 2, 'лимит игроков сохранён (2)')
  is(created.data.player.color === '#12ab34', 'свой цвет сохранён', created.data.player.color)

  const noPass = await B.rpc('join_game_room', { p_code: code, p_name: 'БЕЗ-ПАРОЛЯ' })
  is(noPass.data?.reason === 'bad_password', 'без пароля не пускает', JSON.stringify(noPass.data))
  const wrongPass = await B.rpc('join_game_room', { p_code: code, p_name: 'НЕВЕРНЫЙ', p_password: 'не-тот' })
  is(wrongPass.data?.reason === 'bad_password', 'неверный пароль отклонён', JSON.stringify(wrongPass.data))
  const goodPass = await B.rpc('join_game_room', { p_code: code, p_name: 'ВЕРНЫЙ', p_password: secret })
  is(goodPass.data?.ok === true, 'с верным паролем пускает', JSON.stringify(goodPass.data))

  const third = await C.rpc('join_game_room', { p_code: code, p_name: 'ТРЕТИЙ', p_password: secret })
  is(third.data?.reason === 'room_full', 'третий не пускается (лимит 2)', JSON.stringify(third.data))

  // ── 2. Открытая комната и «мусорный» цвет ──
  step('2. ОТКРЫТАЯ КОМНАТА, ЛИМИТ 3, ПРОВЕРКА ЦВЕТА')
  const open = await A.rpc('create_game_room', {
    p_name: 'ОТКРЫТАЯ', p_color: 'javascript:alert(1)', p_gov: 'republic',
    p_private: false, p_password: null, p_max_players: 3,
  })
  is(open.data?.ok === true, 'открытая комната создана', JSON.stringify(open.data))
  const openId = open.data.session.id
  is(open.data.player.color === '#ef4444', 'мусорный цвет заменён дефолтным', open.data.player.color)

  const joinOpen = await B.rpc('join_game_room', {
    p_code: open.data.session.code, p_name: 'БЕЗ-ПАРОЛЯ-2', p_color: '#00ff00',
  })
  is(joinOpen.data?.ok === true, 'в открытую пускает без пароля', JSON.stringify(joinOpen.data))
  is(joinOpen.data.player.color === '#00ff00', 'цвет из хэша сохранён', joinOpen.data.player.color)

  // ── 3. Список комнат ──
  step('3. СПИСОК «ОТКРЫТЫХ КОМНАТ»')
  const rooms = await A.rpc('lobby_rooms', {})
  if (rooms.error) note('lobby_rooms: ' + rooms.error.message)
  else {
    const list = rooms.data || []
    const mine = list.find(r => r.code === code)
    is(!!mine, 'закрытая комната видна в списке (но с замком)')
    if (mine) {
      is(mine.is_private === true, 'у неё флаг is_private')
      is(Number(mine.max_players) === 2, 'у неё лимит 2')
      is(Number(mine.players) === 2, 'счётчик игроков 2')
    }
    const openRow = list.find(r => r.code === open.data.session.code)
    is(!!openRow && openRow.is_private === false, 'открытая комната без замка')
  }

  // ── Уборка ──
  step('УБОРКА')
  await A.rpc('admin_login', { p_password: ADMIN_PASSWORD })
  for (const id of [privId, openId]) {
    const del = await A.rpc('admin_delete_session', { p_session: id })
    if (del.error) bad('удаление комнаты: ' + del.error.message)
  }
  await A.rpc('admin_logout')
  ok('тестовые комнаты удалены')

  console.log('\n' + '='.repeat(64))
  console.log(`ИТОГО: ✅ ${pass}   ❌ ${fail}`)
  console.log('='.repeat(64))
  process.exit(fail === 0 ? 0 : 2)
}

main().catch(e => { console.error('\nСбой проверки:', e.message); process.exit(1) })
