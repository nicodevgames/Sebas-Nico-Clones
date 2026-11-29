p='/opt/infinite-abyss/caddy/Caddyfile'
import sys
b=open(p,encoding='utf8').read()
if '/pp/*' in b:
    print('YA INSERTADO'); sys.exit()
clave='{$CASINO_DOMAIN} {'
if clave not in b:
    print('CLAVE NO ENCONTRADA'); sys.exit(1)
bloque=(
'\thandle_path /pp/* {'+'\n'
'\t\treverse_proxy 68.183.131.128:3100'+'\n'
'\t}'+'\n'
)
b=b.replace(clave, clave+'\n'+bloque, 1)
open(p,'w',encoding='utf8').write(b)
print('INSERTADO OK — handle_path /pp/* dentro del site del casino')
