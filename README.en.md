# context-sync — the same notes on every computer you use

[Castellano](README.md) · **English**

## The problem

You keep a folder of notes, plans or your AI assistant's memory in a git repo, and you
work on more than one computer (laptop and desktop, your machine and a server). Forget a
`git pull` before you start or a `git push` when you finish, and each machine ends up
with its own version that you have to merge by hand. With agents writing notes on their
own, forgetting is guaranteed.

"Folder sync" tools (Dropbox and the like) don't understand git: they overwrite changes,
create "conflicted copies" and keep no history. And a script that runs
`git add -A && git commit && git push` every minute will eventually push a `.env` full of
keys, or lose work with a `--force`.

## The solution

`context-sync.sh` is a bash script that, on every run:

1. **commits** everything that changed on the working branch (`main` by default),
2. **merges** it with the remote one using rebase, and
3. **pushes** the result.

Run it every minute from a timer and the folder stays the same on all your machines
without you doing anything. What matters is what it does **not** do:

- It **never** uses `--force`, a manual `git stash`, `reset --hard` or a file `checkout`.
  If two machines change the same line, it aborts the rebase: your local commits stay
  where they were and the state file names the conflicting files. You resolve it.
- It **sets aside** (does not commit) what should not be pushed automatically:
  - files named like secrets: `.env`, `.env.*`, `*.pem`, `id_rsa*`, `id_ed25519*`;
  - files whose content looks like a key: Anthropic, OpenAI, OpenRouter, DeepSeek,
    GitHub, AWS, Slack and PEM private keys (with tests against false positives such as
    kebab-case slugs or hashes);
  - files larger than 20 MB;
  - scripts that don't parse (`node --check` for `.js`/`.mjs`/`.cjs`, `bash -n` for
    `.sh`), and JavaScript files when there is no `node` to check them with;
  - files containing conflict markers (`<<<<<<<`).
- It **leaves the repo alone** when it is on another branch, in the middle of a rebase or
  merge, or has unresolved files from a previous run.

Set-aside files stay on your disk, uncommitted, and show up in the state until you fix
them or add them to `.gitignore`. The secret filter is a safety net, not a guarantee: a
key in a format it doesn't know would still be pushed. Anything that must not be in the
repo belongs in `.gitignore`.

## How it works

- Three bash scripts, with no dependencies beyond `git` and the GNU utilities:
  - `context-sync.sh [folder]` — one run. It takes a lock (`flock`) so two runs never
    overlap.
  - `context-sync-hook.sh [folder]` — starts a run in the background and returns at once;
    meant for your agent's session-end hook.
  - `context-sync-estado.sh [--siempre]` — tells you in one sentence how the last run
    went. Without `--siempre` it only speaks when something needs a look; meant for
    session start.
- Each run writes `~/.cache/context-sync/estado.json` with the result (`ok`,
  `sin_cambios` = nothing to do, `conflicto`, `error_red` = network, `error_git`,
  `otra_rama` = other branch, `en_curso` = rebase/merge in progress, `no_es_repo` = not a
  repo), the set-aside files and why, the conflicting files and the commit.
- Automatic commits are titled `auto(<machine>): N ficheros` and authored by
  `context-sync <context-sync@localhost>` (change it with `GIT_AUTHOR_NAME` and
  `GIT_AUTHOR_EMAIL`). If the machine has no git identity, the rebase uses the same one.
- It uses `git add -A`: everything not in `.gitignore` goes in (except what is set aside).
- Exit code: `0` fine (or nothing to do, or other branch), `1` error (network, git, not a
  repo), `2` conflict.
- Messages and state values are in Spanish; the table below translates them.

| Variable | Default | Purpose |
|---|---|---|
| `SYNC_DIR` | the argument or the current folder | which repo to sync |
| `SYNC_RAMA` | `main` | working branch |
| `SYNC_REMOTO` | `origin` | remote |
| `SYNC_CACHE` | `~/.cache/context-sync` | state and lock (use a different one per repo if you sync several) |
| `SYNC_MAQUINA` | `hostname -s` | machine name in commits |
| `SYNC_TOPE_MB` | `20` | maximum file size |
| `SYNC_LIMITE` | `60` | maximum seconds per `fetch` or `push` |
| `SYNC_VIEJO_MIN` | `10` | minutes after which the state warns that the last run is old |

## Installation

You need bash 4+, git 2.31+ and the GNU utilities (`grep`, `stat`, `timeout`, `date`;
`flock` is optional): Linux or WSL. macOS would need the GNU versions and is untested.
`node` is optional: without it, JavaScript files are set aside instead of being pushed
unchecked.

The notes repo must already exist, with its remote and the working branch pushed
(`git push -u origin main`), and the machine must be able to `git push` without being
asked anything (SSH key or stored credentials).

```bash
git clone https://github.com/AdriaMG98/context-sync.git
mkdir -p ~/.local/bin
install -m 755 context-sync/context-sync*.sh ~/.local/bin/
context-sync.sh ~/notas; context-sync-estado.sh --siempre
```

Every minute, with a systemd user timer:

```bash
mkdir -p ~/.config/systemd/user
cp context-sync/systemd/context-sync.* ~/.config/systemd/user/
# edit ExecStart in context-sync.service: point it to your notes folder
systemctl --user daemon-reload
systemctl --user enable --now context-sync.timer
```

Or with cron: `* * * * * $HOME/.local/bin/context-sync.sh $HOME/notas`.

Repeat the installation on every machine.

## Check the installation

With a toy remote and two clones in a temp folder, without touching your notes:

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

Rather have your agent install it? A step-by-step guide for Claude Code, Codex and other agents is coming soon at [adriamartinez.es](https://adriamartinez.es).

## Usage

Nothing to do: write in the folder and a minute later it is on the others. To check:

```bash
context-sync-estado.sh --siempre
cat ~/.cache/context-sync/estado.json
```

On a **conflict**: go to the folder, `git pull --rebase`, resolve the files, `git add`
and `git rebase --continue`; the next run pushes the result.

To have your agent sync when a session ends and warn you when one starts, put the two
scripts in its hooks. In Claude Code, inside `~/.claude/settings.json`:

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

In other agents (Codex, OpenCode…), the same two commands in their equivalent hooks, or a
line in their instructions file: "at the start, run `context-sync-estado.sh` and tell me
if it prints anything".

## Demo

Real output of [`demo/demo.sh`](demo/demo.sh), which creates a toy remote and two clones
(`portatil` = laptop and `sobremesa` = desktop, standing in for two computers) in a
temporary folder; you can run it yourself. Lines starting with `#` come from the script
of the demo; lines starting with `[context-sync]` are warnings on standard error. The
four steps: (1) a new note on the laptop reaches the desktop; (2) both edit different
lines of the same file and it merges by itself; (3) a `.env` and a note with a pasted key
are set aside; (4) both edit the same line: conflict, nothing lost.

> **Note:** the output below is pasted as is, so it is in Spanish: the scripts have no
> language option and print their messages in Spanish. The key lines in English:
> `salto .env: parece secreto (nombre)` = skipping `.env`: looks like a secret (name);
> `apartados sin subir` = set aside, not pushed; `CONFLICTO con el remoto en: notas.md.
> Tus commits locales siguen ahí` = CONFLICT with the remote in `notas.md`, your local
> commits are still there; `código de salida` = exit code. The state values are explained
> in [How it works](#how-it-works).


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

## Tests

```bash
node --test pruebas/
```

22 tests with `node:test` (Node 18+), no network: a bare remote and two clones in a
temporary folder per test.

## License

[MIT](LICENSE) © Adrià Martínez
