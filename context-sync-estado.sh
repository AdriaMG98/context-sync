#!/usr/bin/env bash
# Lee el estado de la última pasada de context-sync y lo dice en una frase.
# Pensado para el arranque de sesión de un agente: sin --siempre solo habla si hay algo
# que mirar (conflicto, error, ficheros apartados o una última pasada vieja).
#
# Uso:    context-sync-estado.sh [--siempre]
# Salida: 0 todo bien · 1 hay algo que mirar · 3 no hay estado todavía.
# Variables: SYNC_CACHE (la misma que context-sync.sh), SYNC_VIEJO_MIN (10).
set -uo pipefail
CACHE="${SYNC_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/context-sync}"
ESTADO="$CACHE/estado.json"
VIEJO_MIN="${SYNC_VIEJO_MIN:-10}"
siempre=0; [[ "${1:-}" == "--siempre" ]] && siempre=1

if [[ ! -f "$ESTADO" ]]; then
  echo "context-sync: todavía no hay estado en $ESTADO (¿se ha lanzado alguna vez?)."
  exit 3
fi
json="$(cat "$ESTADO")"
campo() { printf '%s' "$json" | sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p" | head -1; }
resultado="$(campo resultado)"; ts="$(campo ts)"; commit="$(campo commit)"; stash="$(campo stash)"
# "fichero":"x","motivo":"y" → x (y)
saltados="$(printf '%s' "$json" | grep -oE '"fichero":"[^"]*","motivo":"[^"]*"' \
  | sed -E 's/"fichero":"([^"]*)","motivo":"([^"]*)"/\1 (\2)/' | paste -sd ';' - | sed 's/;/; /g')"
conflictos="$(printf '%s' "$json" | sed -n 's/.*"conflictos":\[\([^]]*\)\].*/\1/p' | tr -d '"' | sed 's/,/, /g')"

edad_min=""
if seg="$(date -d "$ts" +%s 2>/dev/null)"; then edad_min=$(( ($(date +%s) - seg) / 60 )); fi

aviso=()
case "$resultado" in
  ok|sin_cambios) ;;
  conflicto) aviso+=("CONFLICTO con el remoto en: ${conflictos:-?}. Tus commits locales siguen ahí; resuélvelo a mano (git pull --rebase).${stash:+ Hay un stash guardado: $stash.}") ;;
  error_red) aviso+=("la última pasada no pudo hablar con el remoto (red o credenciales).") ;;
  error_git) aviso+=("git falló al mezclar con el remoto sin que hubiera conflicto; prueba a mano: git pull --rebase.") ;;
  no_es_repo) aviso+=("la carpeta configurada no es un repo de git.") ;;
  otra_rama) aviso+=("el repo no está en la rama de trabajo: no se sincroniza hasta que vuelva.") ;;
  en_curso) aviso+=("hay un rebase o merge a medias en el repo: no se sincroniza hasta que acabe.") ;;
  *) aviso+=("resultado desconocido: $resultado.") ;;
esac
[[ -n "$saltados" ]] && aviso+=("apartados sin subir: $saltados.")
[[ -n "$edad_min" ]] && ((edad_min > VIEJO_MIN)) && aviso+=("la última pasada fue hace $edad_min min (¿está parado el timer?).")

if ((${#aviso[@]} == 0)); then
  ((siempre)) && echo "context-sync: al día (${resultado}, commit ${commit:-?}, hace ${edad_min:-?} min)."
  exit 0
fi
printf 'context-sync: %s\n' "${aviso[@]}"
exit 1
