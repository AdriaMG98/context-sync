#!/usr/bin/env bash
# Para el hook de cierre (o de arranque) de un agente: lanza context-sync.sh desacoplado
# y vuelve al instante. No imprime nada ni espera: el sync lleva su propio candado y
# deja su resultado en el estado.
#
# Uso: context-sync-hook.sh [carpeta]   (por defecto SYNC_DIR o la carpeta actual)
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
setsid nohup "$dir/context-sync.sh" "${1:-${SYNC_DIR:-$PWD}}" >/dev/null 2>&1 </dev/null &
exit 0
