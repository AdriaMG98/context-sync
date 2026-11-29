#!/usr/bin/env bash
# context-sync — mantiene igual una carpeta de notas (un repo de git) en varias máquinas.
#
# En cada pasada: commitea lo que haya en la rama de trabajo, la mezcla con la del remoto
# (rebase) y la sube. Pensado para lanzarse cada minuto (timer de systemd o cron), al
# cerrar la sesión de un agente y al abrirla.
#
# Seguridad (no negociable): nunca --force, nunca stash/reset --hard/checkout de
# ficheros. Si el rebase choca se hace `rebase --abort`: los commits locales quedan y
# el estado dice qué ficheros chocan. Fuera del índice (y sin commitear) quedan:
# ficheros grandes, scripts que no compilan y cosas con pinta de secreto.
#
# Uso:    context-sync.sh [carpeta]        (por defecto, la carpeta actual)
# Estado: $SYNC_CACHE/estado.json (léelo con context-sync-estado.sh).
# Salida: 0 ok / nada que hacer / otra rama · 1 error (red, git, no es un repo) · 2 conflicto.
#
# Variables: SYNC_DIR (carpeta), SYNC_RAMA (main), SYNC_REMOTO (origin), SYNC_CACHE,
# SYNC_MAQUINA (hostname), SYNC_TOPE_MB (20), SYNC_LIMITE (segundos por operación de red, 60).
set -uo pipefail

RAIZ="${SYNC_DIR:-${1:-$PWD}}"
RAMA="${SYNC_RAMA:-main}"
REMOTO="${SYNC_REMOTO:-origin}"
CACHE="${SYNC_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/context-sync}"
TOPE_MB="${SYNC_TOPE_MB:-20}"
LIMITE="${SYNC_LIMITE:-60}"
MAQUINA="$(printf '%s' "${SYNC_MAQUINA:-$(hostname -s 2>/dev/null || echo maquina)}" | tr -c 'A-Za-z0-9._-' '-')"
ESTADO="$CACHE/estado.json"
# Por el nombre: .env y variantes, claves privadas (.pem, id_rsa, id_ed25519).
SENSIBLE='(^|/)(\.env(\..*)?|[^/]*\.pem|id_rsa[^/]*|id_ed25519[^/]*)$'
# Por el contenido. «sk-…» exige un tramo de 20 alfanuméricos seguidos, que toda clave
# aleatoria tiene y un slug en kebab-case («…-task-detection-…», «sk-hynix-8gb-…») no.
# SIN frontera a la izquierda: en JSON escapado («\nsk-…»), URLs («%20sk-») o prefijos
# («OPENAI_sk-») lo anterior es letra/número/_/-. Un tramo solo de hex en minúsculas (un sha,
# «task-runner-3f9c…») únicamente cuenta pegado a «sk-», «sk-proj-» o «sk-or-v1-» (DeepSeek,
# OpenRouter); tras otras palabras el tramo debe llevar algo fuera de [0-9a-f] ($MIXTO: 20
# alfanuméricos, no todos hex). Pruebas: pruebas/context-sync.test.mjs.
MIXTO=""
for ((k = 0; k < 20; k++)); do MIXTO+="${MIXTO:+|}[0-9a-f]{$k}[A-Zg-z][A-Za-z0-9]{$((19 - k))}"; done
SECRETO="sk-ant-[A-Za-z0-9_-]{20,}|sk-(proj-|or-v1-)?[0-9a-f]{20}|sk-(proj-)?[A-Za-z0-9_-]*($MIXTO)|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36,}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----"

mkdir -p "$CACHE"
if command -v flock >/dev/null 2>&1; then
  exec 9>"$CACHE/candado"
  flock -n 9 || exit 0
fi

saltados=()   # "fichero<TAB>motivo"
conflictos=()
commit=""
stash=""      # referencia del stash que dejó un autostash fallido (para recuperarlo a mano)

esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\t/\\t/g'; }

escribe_estado() {
  local resultado=$1 s f m sep=""
  {
    printf '{"ts":"%s","maquina":"%s","carpeta":"%s","resultado":"%s","conflictos":[' \
      "$(date -Is)" "$(esc "$MAQUINA")" "$(esc "$RAIZ")" "$resultado"
    for f in "${conflictos[@]}"; do printf '%s"%s"' "$sep" "$(esc "$f")"; sep=","; done
    printf '],"saltados":['
    sep=""
    for s in "${saltados[@]}"; do
      f="${s%%$'\t'*}"; m="${s#*$'\t'}"
      printf '%s{"fichero":"%s","motivo":"%s"}' "$sep" "$(esc "$f")" "$(esc "$m")"; sep=","
    done
    printf '],"commit":"%s","stash":"%s"}\n' "$commit" "$(esc "$stash")"
  } >"$ESTADO.tmp"
  mv -f "$ESTADO.tmp" "$ESTADO"
}

g() { git -C "$RAIZ" "$@"; }

g_red() {
  env GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh} -o BatchMode=yes -o ConnectTimeout=10" \
    timeout "$LIMITE" git -C "$RAIZ" "$@"
}

salta() { # $1 fichero, $2 motivo: sacarlo del índice y anotarlo
  g reset -q -- "$1" 2>/dev/null
  saltados+=("$1"$'\t'"$2")
  echo "[context-sync] salto $1: $2" >&2
}

# 1. ¿es un repo?
if ! g rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  escribe_estado no_es_repo; exit 1
fi

# 2. rama y operaciones a medias (en un worktree .git es un fichero: git-path lo resuelve)
rama="$(g symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
if [[ "$rama" != "$RAMA" ]]; then
  # sin tocar nada: el repo está en otra rama (o con el HEAD suelto)
  escribe_estado otra_rama; exit 0
fi
for marca in rebase-merge rebase-apply MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD; do
  if [[ -e "$(g rev-parse --path-format=absolute --git-path "$marca")" ]]; then
    escribe_estado en_curso; exit 0
  fi
done

# 2b. ficheros sin resolver de una pasada anterior (p. ej. un autostash que no reaplicó):
# no se toca nada, para no subir marcadores de conflicto con `git add -A`
mapfile -t conflictos < <(g ls-files -u | cut -f2 | sort -u)
if ((${#conflictos[@]} > 0)); then
  [[ -f "$ESTADO" ]] && stash="$(sed -n 's/.*"stash":"\([^"]*\)".*/\1/p' "$ESTADO" | head -1)"
  escribe_estado conflicto; exit 2
fi

# 3. índice: todo dentro, y fuera lo que no debe subirse solo
g add -A
tope=$((TOPE_MB * 1024 * 1024))
# bajo systemd o cron node puede no estar en el PATH (p. ej. si vive en ~/.nvm): buscarlo;
# sin node no se suben scripts de JavaScript, porque no se pueden comprobar
NODE=""
if command -v node >/dev/null 2>&1; then NODE="$(command -v node)"
else
  NODE="$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -1)"
  [[ -n "$NODE" && -x "$NODE" ]] || NODE=""
fi
while IFS= read -r -d '' f; do
  ruta="$RAIZ/$f"
  [[ -f "$ruta" ]] || continue
  if LC_ALL=C grep -I -E -q -e '^(<<<<<<< |>>>>>>> )' "$ruta" 2>/dev/null; then salta "$f" "marcadores_conflicto"; continue; fi
  if [[ "$f" =~ $SENSIBLE ]]; then salta "$f" "parece secreto (nombre)"; continue; fi
  tam="$(stat -c %s "$ruta" 2>/dev/null || echo 0)"
  if ((tam > tope)); then salta "$f" "pesa más de ${TOPE_MB} MB"; continue; fi
  case "$f" in
    *.mjs | *.js | *.cjs)
      if [[ -z "$NODE" ]]; then salta "$f" "sin_node"; continue; fi
      if ! "$NODE" --check "$ruta" >/dev/null 2>&1; then salta "$f" "node --check falla"; continue; fi ;;
    *.sh)
      if ! bash -n "$ruta" >/dev/null 2>&1; then salta "$f" "bash -n falla"; continue; fi ;;
  esac
  if LC_ALL=C grep -I -E -q -e "$SECRETO" "$ruta" 2>/dev/null; then salta "$f" "parece secreto (contenido)"; continue; fi
done < <(g diff --cached --name-only --diff-filter=ACMR -z)

# 4. commit
n="$(g diff --cached --name-only | wc -l | tr -d ' ')"
if ((n > 0)); then
  if ! g -c user.name="${GIT_AUTHOR_NAME:-context-sync}" -c user.email="${GIT_AUTHOR_EMAIL:-context-sync@localhost}" \
    commit -q --no-verify -m "auto($MAQUINA): $n ficheros"; then
    escribe_estado error_red; exit 1
  fi
fi
cabeza_antes="$(g rev-parse HEAD)"

# 5. traer y mezclar (autostash: los ficheros saltados y modificados no impiden el rebase).
# El rebase y el autostash crean commits: en una máquina sin identidad de git configurada
# (un servidor, un usuario de servicio) fallarían sin ningún conflicto. Se les da la misma
# identidad de reserva que a los commits automáticos.
ident=()
if [[ -z "$(g config user.email 2>/dev/null)" ]]; then
  ident=(-c user.name="${GIT_AUTHOR_NAME:-context-sync}" -c user.email="${GIT_AUTHOR_EMAIL:-context-sync@localhost}")
fi
integrar() {
  g_red fetch --quiet "$REMOTO" "$RAMA" 2>/dev/null || return 3
  g rev-parse --verify --quiet "refs/remotes/$REMOTO/$RAMA" >/dev/null || return 3
  if ! g "${ident[@]}" -c rebase.autoStash=true rebase --quiet "$REMOTO/$RAMA" >/dev/null 2>&1; then
    mapfile -t conflictos < <(g diff --name-only --diff-filter=U)
    g rebase --abort >/dev/null 2>&1
    # sin ficheros en conflicto, el rebase falló por otra cosa: no es un conflicto
    ((${#conflictos[@]} > 0)) && return 2
    return 4
  fi
  # un autostash que no reaplica limpio deja ficheros sin resolver
  if [[ -n "$(g ls-files -u | head -1)" ]]; then
    mapfile -t conflictos < <(g diff --name-only --diff-filter=U)
    stash="$(g rev-parse --verify --quiet refs/stash 2>/dev/null || true)"
    return 2
  fi
  return 0
}

integrar; rc=$?
commit="$(g rev-parse --short HEAD)"
if ((rc == 2)); then escribe_estado conflicto; exit 2; fi
if ((rc == 4)); then escribe_estado error_git; exit 1; fi
if ((rc != 0)); then escribe_estado error_red; exit 1; fi

# 6. subir (sin force); una carrera con otra máquina se reintenta una vez
if [[ "$(g rev-list --count "$REMOTO/$RAMA..HEAD")" -gt 0 ]]; then
  if ! g_red push --quiet "$REMOTO" "$RAMA" 2>/dev/null; then
    integrar; rc=$?
    commit="$(g rev-parse --short HEAD)"
    if ((rc == 2)); then escribe_estado conflicto; exit 2; fi
    if ((rc == 4)); then escribe_estado error_git; exit 1; fi
    if ((rc != 0)) || ! g_red push --quiet "$REMOTO" "$RAMA" 2>/dev/null; then escribe_estado error_red; exit 1; fi
  fi
  commit="$(g rev-parse --short HEAD)"
  escribe_estado ok; exit 0
fi

if ((n == 0)) && [[ "$(g rev-parse HEAD)" == "$cabeza_antes" ]]; then
  escribe_estado sin_cambios
else
  escribe_estado ok
fi
exit 0
