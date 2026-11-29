#!/usr/bin/env bash
# Demostración reproducible de context-sync: un remoto «de juguete» y dos clones
# (portatil y sobremesa) en una carpeta temporal, como si fueran dos ordenadores.
#
# Uso:  bash demo/demo.sh [carpeta-de-la-demo]
# Por defecto usa ${TMPDIR:-/tmp}/context-sync-demo (la borra y la rehace).
# Con un HOME y una configuración de git vacíos, para que tus hooks globales de git
# no se mezclen en el resultado.
set -u
AQUI=$(cd "$(dirname "$0")" && pwd)
SYNC="$AQUI/../context-sync.sh"
ESTADO="$AQUI/../context-sync-estado.sh"
D=${1:-${TMPDIR:-/tmp}/context-sync-demo}
# Solo se borra una carpeta que no existe o que es de una demo anterior.
if [ -e "$D" ] && [ ! -d "$D/remoto.git" ]; then
  echo "$D ya existe y no es de una demo anterior de context-sync: elige otra carpeta." >&2; exit 1
fi
rm -rf "$D"; mkdir -p "$D/casa"; cd "$D" || exit 1
export HOME="$D/casa" GIT_CONFIG_GLOBAL="$D/casa/.gitconfig" GIT_CONFIG_NOSYSTEM=1
touch "$GIT_CONFIG_GLOBAL"
git config --global init.defaultBranch main
git init -q --bare -b main remoto.git
git clone -q remoto.git portatil 2>/dev/null
( cd portatil
  git config user.name demo; git config user.email demo@example.com
  printf '# Notas\n\n' > notas.md; for i in 1 2 3 4 5 6 7 8; do echo "- idea $i" >> notas.md; done
  git add .; git commit -qm "primer commit"; git push -q -u origin main 2>/dev/null )
git clone -q remoto.git sobremesa 2>/dev/null

# Cada «ordenador» con su nombre y su propio estado (en la vida real, cada máquina tiene el suyo).
sync() { SYNC_MAQUINA=$1 SYNC_CACHE="$D/cache-$1" bash "$SYNC" "$D/$1"; echo "# (código de salida: $?)"; }
p(){ echo; echo "\$ $*"; }

echo "## 1. Una nota nueva en el portátil llega al sobremesa"
printf 'Llamar al proveedor el lunes.\n' > portatil/pendiente.md
p 'context-sync.sh portatil';   sync portatil
p 'context-sync.sh sobremesa';  sync sobremesa
p 'cat sobremesa/pendiente.md'; cat sobremesa/pendiente.md
p 'git -C sobremesa log --format=%s'; git -C sobremesa log --format=%s

echo; echo "## 2. Los dos tocan el mismo fichero, en líneas distintas: se mezcla solo"
sed -i 's/- idea 1/- idea 1 (hecha)/' portatil/notas.md
sed -i 's/- idea 8/- idea 8 (descartada)/' sobremesa/notas.md
p 'context-sync.sh portatil';   sync portatil
p 'context-sync.sh sobremesa';  sync sobremesa
p 'context-sync.sh portatil';   sync portatil
p 'cat portatil/notas.md';      cat portatil/notas.md

echo; echo "## 3. Un .env y una nota con una clave pegada se quedan fuera"
printf 'API_KEY=1234\n' > portatil/.env
printf 'clave de prueba: %s\n' "$(printf 'sk-%s' 'ant-api03-Xy7Qw3Er5Ty8Ui2Op4As6Df9Gh1Jk3')" > portatil/apunte.md
printf 'Reunión movida al martes.\n' > portatil/reunion.md
p 'context-sync.sh portatil';   sync portatil
p 'git -C portatil ls-files';   git -C portatil ls-files
p 'context-sync-estado.sh';     SYNC_CACHE="$D/cache-portatil" bash "$ESTADO"; echo "# (código de salida: $?)"
rm portatil/.env portatil/apunte.md

echo; echo "## 4. La misma línea en los dos: conflicto, sin perder nada"
sed -i 's/- idea 4/- idea 4: versión del portátil/' portatil/notas.md
sed -i 's/- idea 4/- idea 4: versión del sobremesa/' sobremesa/notas.md
p 'context-sync.sh portatil';   sync portatil
p 'context-sync.sh sobremesa';  sync sobremesa
p 'context-sync-estado.sh   # en el sobremesa'; SYNC_CACHE="$D/cache-sobremesa" bash "$ESTADO"; echo "# (código de salida: $?)"
p 'grep "idea 4" sobremesa/notas.md   # su versión sigue ahí'; grep "idea 4" sobremesa/notas.md
p 'git -C sobremesa log -1 --format=%s   # y su commit también'; git -C sobremesa log -1 --format=%s
p 'git -C sobremesa status --short   # sin rebase a medias'; git -C sobremesa status --short; echo "# (sin salida: árbol limpio)"
