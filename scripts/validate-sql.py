import re, glob

ok = True
print('=== ВАЛИДНОСТЬ SQL ===')
for f in sorted(glob.glob('*.sql')):
    n = re.sub(r'--[^\n]*', '', open(f, encoding='utf-8').read())
    p = n.count('(') - n.count(')')
    b = n.count('{') - n.count('}')
    q = n.count("'") % 2
    d = n.count('$$') % 2
    bad = bool(p or b or q or d)
    if bad:
        ok = False
    status = 'ПРОБЛЕМА' if bad else 'OK'
    print(f'  {f:34} () {p:+d}  {{}} {b:+d}  кавычки {q}  $$ {d}  {status}')

print()
src = open('supabase-admin.sql', encoding='utf-8').read()
n = re.sub(r'--[^\n]*', '', src)
print('=== supabase-admin.sql ===')
print('  функций admin_*        :', len(re.findall(r'create or replace function public\.admin_', n)))
print('  is_admin создана       :', 'function public.is_admin' in n)
print('  триггер защиты         :', 'trg_guard_player_columns' in n)
print('  trusted-флаг ставится  :', n.count("set_config('nexus.trusted'"), 'раз')
print('  FOREACH в коде         :', 'FOREACH' in n.upper())
print('  политик на admins      :', len(re.findall(r'create policy.*admins', n)), '(должно 0)')

print()
print('OK' if ok else 'FAIL')
