# context-sync — tus notas iguales en todos tus ordenadores

**Castellano** · [English](README.en.md)

## El problema

Tienes una carpeta de notas, planes o memoria de tu asistente de IA en un repo de git,
y trabajas en más de un ordenador (el portátil y el sobremesa, tu equipo y un servidor).
Si se te olvida un `git pull` antes de empezar o un `git push` al acabar, cada máquina
acaba con su versión y te toca mezclar a mano. Con agentes que escriben notas solos, el
olvido está garantizado.

Las soluciones de «sincronizar carpeta» (Dropbox y similares) no entienden de git: pisan
cambios, crean copias «en conflicto» y no tienen historial. Y un script que haga
`git add -A && git commit && git push` cada minuto acaba subiendo un `.env` con tus
claves o borrando trabajo con un `--force`.

## La solución

`context-sync.sh` es un script de bash que, en cada pasada:

1. **commitea** todo lo que haya cambiado en la rama de trabajo (`main` por defecto),
2. **mezcla** con la del remoto haciendo rebase, y
3. **sube** el resultado.

Lánzalo cada minuto con un timer y la carpeta estará igual en todas tus máquinas sin que
hagas nada. Lo importante es lo que **no** hace:

- **Nunca** usa `--force`, ni `git stash` a mano, ni `reset --hard`, ni `checkout` de
  ficheros. Si dos máquinas cambian la misma línea, aborta el rebase: tus commits locales
  se quedan donde estaban y el estado dice qué ficheros chocan. Lo resuelves tú.
- **Aparta** (no commitea) lo que no debe subirse solo:
  - ficheros con nombre de secreto: `.env`, `.env.*`, `*.pem`, `id_rsa*`, `id_ed25519*`;
  - ficheros cuyo contenido parece una clave: Anthropic, OpenAI, OpenRouter, DeepSeek,
    GitHub, AWS, Slack y claves privadas PEM (con pruebas contra falsos positivos como
    slugs en kebab-case o hashes);
  - ficheros de más de 20 MB;
  - scripts que no compilan (`node --check` para `.js`/`.mjs`/`.cjs`, `bash -n` para
    `.sh`), y los de JavaScript si no hay `node` con el que comprobarlos;
  - ficheros con marcadores de conflicto (`<<<<<<<`).
- **No toca** el repo si está en otra rama, con un rebase o merge a medias, o con
  ficheros sin resolver de una pasada anterior.

Lo apartado se queda en tu disco, sin commitear, y aparece en el estado hasta que lo
arregles o lo metas en `.gitignore`. El filtro de secretos es una red de seguridad, no
una garantía: una clave con un formato que no conoce sí se subiría. Lo que no deba estar
en el repo, mejor en `.gitignore`.

## Cómo funciona

- Tres scripts de bash, sin más dependencias que `git` y las utilidades de GNU:
  - `context-sync.sh [carpeta]` — la pasada. Usa un candado (`flock`) para que dos
    pasadas no se pisen.
  - `context-sync-hook.sh [carpeta]` — lanza una pasada en segundo plano y vuelve al
    instante; para el hook de cierre de sesión de tu agente.
  - `context-sync-estado.sh [--siempre]` — dice en una frase cómo fue la última pasada.
    Sin `--siempre` solo habla si hay algo que mirar; para el arranque de sesión.
- Cada pasada escribe `~/.cache/context-sync/estado.json` con el resultado (`ok`,
  `sin_cambios`, `conflicto`, `error_red`, `error_git`, `otra_rama`, `en_curso`,
  `no_es_repo`), los ficheros apartados con su motivo, los que chocan y el commit.
- Los commits automáticos se llaman `auto(<máquina>): N ficheros` y llevan como autor
  `context-sync <context-sync@localhost>` (cámbialo con `GIT_AUTHOR_NAME` y
  `GIT_AUTHOR_EMAIL`). Si la máquina no tiene identidad de git, el rebase usa la misma.
- Usa `git add -A`: todo lo que no esté en `.gitignore` entra (salvo lo apartado).
- Código de salida: `0` bien (o nada que hacer, u otra rama), `1` error (red, git, no es
  un repo), `2` conflicto.

| Variable | Por defecto | Para qué |
|---|---|---|
| `SYNC_DIR` | el argumento o la carpeta actual | qué repo sincronizar |
| `SYNC_RAMA` | `main` | rama de trabajo |
| `SYNC_REMOTO` | `origin` | remoto |
| `SYNC_CACHE` | `~/.cache/context-sync` | estado y candado (uno distinto por repo si sincronizas varios) |
| `SYNC_MAQUINA` | `hostname -s` | nombre en los commits |
| `SYNC_TOPE_MB` | `20` | tamaño máximo de un fichero |
| `SYNC_LIMITE` | `60` | segundos máximos por `fetch` o `push` |
| `SYNC_VIEJO_MIN` | `10` | minutos tras los que el estado avisa de que la última pasada es vieja |

## Instalación

Necesitas bash 4 o superior, git 2.31 o superior y las utilidades de GNU (`grep`, `stat`,
`timeout`, `date`; `flock` es opcional): Linux o WSL. En macOS harían falta las de GNU y
no está probado. `node` es opcional: sin él, los ficheros de JavaScript se apartan en vez
de subirse sin comprobar.

El repo de notas tiene que existir ya, con su remoto y la rama de trabajo subida
(`git push -u origin main`), y la máquina tiene que poder hacer `git push` sin que le
pregunten nada (clave SSH o credenciales guardadas).

```bash
git clone https://github.com/AdriaMG98/context-sync.git
mkdir -p ~/.local/bin
install -m 755 context-sync/context-sync*.sh ~/.local/bin/
context-sync.sh ~/notas; context-sync-estado.sh --siempre
```

Cada minuto, con systemd de usuario:

```bash
mkdir -p ~/.config/systemd/user
cp context-sync/systemd/context-sync.* ~/.config/systemd/user/
# edita ExecStart en context-sync.service: pon la carpeta de tus notas
systemctl --user daemon-reload
systemctl --user enable --now context-sync.timer
```

O con cron: `* * * * * $HOME/.local/bin/context-sync.sh $HOME/notas`.

Repite la instalación en cada máquina.

## Comprobar la instalación

Con un remoto de juguete y dos clones en una carpeta temporal, sin tocar tus notas:

```bash
cd "$(mktemp -d)"
git init -q --bare -b main remoto.git
git clone -q remoto.git a 2>/dev/null
git -C a -c user.name=t -c user.email=t@t commit -q --allow-empty -m inicio
git -C a push -q -u origin main 2>/dev/null
git clone -q remoto.git b 2>/dev/null
echo hola > a/nota.md
SYNC_CACHE=$PWD/ca context-sync.sh a; echo "a: $?"
SYNC_CACHE=$PWD/cb context-sync.sh b; echo "b: $?"
cat b/nota.md
# a: 0
# b: 0
# hola
```

¿Prefieres que lo instale tu agente? En [adriamartinez.es](https://adriamartinez.es) hay una guía paso a paso para Claude Code, Codex y otros agentes (próximamente).

## Cómo se usa

No hay que hacer nada: escribe en la carpeta y en un minuto está en las demás. Para
saber cómo va:

```bash
context-sync-estado.sh --siempre
cat ~/.cache/context-sync/estado.json
```

Si sale un **conflicto**: ve a la carpeta, `git pull --rebase`, resuelve los ficheros,
`git add` y `git rebase --continue`; la siguiente pasada sube el resultado.

Para que tu agente sincronice al cerrar y te avise al abrir, pon los dos scripts en sus
hooks. En Claude Code, dentro de `~/.claude/settings.json`:

```json
{
  "hooks": {
    "Stop": [{ "hooks": [{ "type": "command",
      "command": "$HOME/.local/bin/context-sync-hook.sh $HOME/notas" }] }],
    "SessionStart": [{ "hooks": [{ "type": "command",
      "command": "$HOME/.local/bin/context-sync-estado.sh" }] }]
  }
}
```

En otros agentes (Codex, OpenCode…), los mismos dos comandos en sus hooks equivalentes,
o una línea en su fichero de instrucciones: «al empezar, ejecuta
`context-sync-estado.sh` y avísame si dice algo».

## Demostración

Salida real de [`demo/demo.sh`](demo/demo.sh), que crea un remoto de juguete y dos clones
(`portatil` y `sobremesa`, como si fueran dos ordenadores) en una carpeta temporal; puedes
ejecutarlo tú. Las líneas que empiezan por `#` son del guion; las que empiezan por
`[context-sync]` son avisos del script por la salida de error.

```text
## 1. Una nota nueva en el portátil llega al sobremesa

$ context-sync.sh portatil
# (código de salida: 0)

$ context-sync.sh sobremesa
# (código de salida: 0)

$ cat sobremesa/pendiente.md
Llamar al proveedor el lunes.

$ git -C sobremesa log --format=%s
auto(portatil): 1 ficheros
primer commit

## 2. Los dos tocan el mismo fichero, en líneas distintas: se mezcla solo

$ context-sync.sh portatil
# (código de salida: 0)

$ context-sync.sh sobremesa
# (código de salida: 0)

$ context-sync.sh portatil
# (código de salida: 0)

$ cat portatil/notas.md
# Notas

- idea 1 (hecha)
- idea 2
- idea 3
- idea 4
- idea 5
- idea 6
- idea 7
- idea 8 (descartada)

## 3. Un .env y una nota con una clave pegada se quedan fuera

$ context-sync.sh portatil
[context-sync] salto .env: parece secreto (nombre)
[context-sync] salto apunte.md: parece secreto (contenido)
# (código de salida: 0)

$ git -C portatil ls-files
notas.md
pendiente.md
reunion.md

$ context-sync-estado.sh
context-sync: apartados sin subir: .env (parece secreto (nombre)); apunte.md (parece secreto (contenido)).
# (código de salida: 1)

## 4. La misma línea en los dos: conflicto, sin perder nada

$ context-sync.sh portatil
# (código de salida: 0)

$ context-sync.sh sobremesa
# (código de salida: 2)

$ context-sync-estado.sh   # en el sobremesa
context-sync: CONFLICTO con el remoto en: notas.md. Tus commits locales siguen ahí; resuélvelo a mano (git pull --rebase).
# (código de salida: 1)

$ grep "idea 4" sobremesa/notas.md   # su versión sigue ahí
- idea 4: versión del sobremesa

$ git -C sobremesa log -1 --format=%s   # y su commit también
auto(sobremesa): 1 ficheros

$ git -C sobremesa status --short   # sin rebase a medias
# (sin salida: árbol limpio)
```

## Pruebas

```bash
node --test pruebas/
```

22 pruebas con `node:test` (Node 18 o superior), sin red: un remoto bare y dos clones en
una carpeta temporal por prueba.

## Licencia

[MIT](LICENSE) © Adrià Martínez
