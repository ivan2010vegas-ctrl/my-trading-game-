// Проверяем, что чат реально пишет и читает сообщения.
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

const { data: players } = await sb.from('players').select('id,name').limit(1)
if (!players?.length) { console.log('нет игроков для теста'); process.exit(0) }
const me = players[0]
console.log(`Пишем от имени: ${me.name} (${me.id})`)

const text = 'тест чата ' + new Date().toLocaleTimeString('ru')
const { data, error } = await sb.from('chat_messages')
  .insert([{ player_id: me.id, message: text }])
  .select()
  .single()

if (error) {
  console.log('❌ ОШИБКА ВСТАВКИ:', error.code, error.message)
  process.exit(1)
}
console.log('✅ сообщение записано, id =', data.id)

// Читаем обратно так же, как это делает компонент чата
// ВАЖНО: join на profiles НЕ работает — между таблицами нет
// внешнего ключа. Компонент чата грузит их отдельными запросами.
const { data: read, error: rErr } = await sb.from('chat_messages')
  .select('*')
  .order('created_at', { ascending: false })
  .limit(30)

if (rErr) { console.log('❌ ОШИБКА ЧТЕНИЯ:', rErr.message); process.exit(1) }
const found = read.find(m => m.id === data.id)
console.log(found ? '✅ сообщение читается обратно' : '❌ сообщение не найдено при чтении')
console.log(`   всего сообщений в чате: ${read.length}`)

// Проверяем, что имена подтягиваются отдельным запросом
const ids = [...new Set(read.map(m => m.player_id).filter(Boolean))]
if (ids.length) {
  const { data: pls } = await sb.from('players').select('id, name').in('id', ids)
  const { data: profs } = await sb.from('profiles').select('id, username').in('id', ids)
  console.log(`   имён найдено: players=${pls?.length || 0}, profiles=${profs?.length || 0}`)
}

// Убираем тестовое сообщение
await sb.from('chat_messages').delete().eq('id', data.id)
console.log('✅ тестовое сообщение удалено')
