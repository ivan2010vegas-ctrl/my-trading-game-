// Читаем реальные колонки таблиц карты
import { createClient } from '@supabase/supabase-js'
import fs from 'fs'

const env = fs.readFileSync('.env.local', 'utf8')
const get = (k) => (env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
const sb = createClient(get('NEXT_PUBLIC_SUPABASE_URL'), get('NEXT_PUBLIC_SUPABASE_ANON_KEY'))

const main = async () => {
  await sb.auth.signInAnonymously()
  for (const t of ['map_terrain', 'hex_resources', 'territories', 'buildings', 'map_tanks']) {
    const { data, error } = await sb.from(t).select('*').limit(1)
    if (error) { console.log(`  ${t}: ошибка ${error.message}`); continue }
    const cols = data && data[0] ? Object.keys(data[0]).join(', ') : '(пусто — колонки не видны)'
    console.log(`  ${t}:\n     ${cols}`)
  }
  process.exit(0)
}
main().catch(e => { console.error(e.message); process.exit(1) })
