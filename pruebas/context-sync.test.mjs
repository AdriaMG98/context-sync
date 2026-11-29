// Pruebas de context-sync.sh con un remoto bare y dos clones (A y B) en una carpeta temporal.
// node:test, sin red. Ejecutar: node --test pruebas/

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const AQUI = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(AQUI, "..", "context-sync.sh");
const ESTADO_SH = join(AQUI, "..", "context-sync-estado.sh");
const HOOK_SH = join(AQUI, "..", "context-sync-hook.sh");

for (const v of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_OBJECT_DIRECTORY"]) delete process.env[v];

const escenario = () => {
  const raiz = mkdtempSync(join(tmpdir(), "context-sync-"));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    SYNC_LIMITE: "20",
  };
  const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" }).trim();
  const remoto = join(raiz, "origin.git");
  git(raiz, "init", "--bare", "-b", "main", remoto);
  const semilla = join(raiz, "semilla");
  git(raiz, "init", "-b", "main", semilla);
  git(semilla, "remote", "add", "origin", remoto);
  writeFileSync(join(semilla, "nota.txt"), Array.from({ length: 10 }, (_, i) => `linea ${i + 1}`).join("\n") + "\n");
  git(semilla, "add", ".");
  git(semilla, "commit", "-m", "base");
  git(semilla, "push", "-u", "origin", "main");
  const clon = (nombre) => {
    const dir = join(raiz, nombre);
    git(raiz, "clone", "-q", remoto, dir);
    return dir;
  };
  const A = clon("A");
  const B = clon("B");
  const sync = (dir, nombre, extra = {}) => {
    const cache = join(raiz, `cache-${nombre}`);
    const r = spawnSync("bash", [SCRIPT], {
      env: { ...env, SYNC_DIR: dir, SYNC_CACHE: cache, SYNC_MAQUINA: nombre, ...extra },
      encoding: "utf8",
    });
    const f = join(cache, "estado.json");
    return { codigo: r.status, stderr: r.stderr, estado: existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null };
  };
  const escribe = (dir, f, txt) => {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), txt);
  };
  return { raiz, git, remoto, A, B, sync, escribe };
};

const lineas = (n, cambios = {}) =>
  Array.from({ length: 10 }, (_, i) => cambios[i + 1] ?? `linea ${i + 1}`).join("\n") + "\n";

test("un cambio en A llega a B tras sync en A y luego en B", () => {
  const e = escenario();
  e.escribe(e.A, "clientes/uno.md", "hola\n");
  const a = e.sync(e.A, "A");
  assert.equal(a.codigo, 0);
  assert.equal(a.estado.resultado, "ok");
  assert.match(e.git(e.remoto, "log", "-1", "--format=%s", "main"), /^auto\(A\): 1 ficheros$/);
  const b = e.sync(e.B, "B");
  assert.equal(b.estado.resultado, "ok");
  assert.equal(readFileSync(join(e.B, "clientes/uno.md"), "utf8"), "hola\n");
  assert.equal(e.sync(e.B, "B").estado.resultado, "sin_cambios");
});

test("ediciones en líneas distintas del mismo fichero se mezclan", () => {
  const e = escenario();
  e.escribe(e.A, "nota.txt", lineas(10, { 1: "A edita" }));
  e.escribe(e.B, "nota.txt", lineas(10, { 9: "B edita" }));
  assert.equal(e.sync(e.A, "A").estado.resultado, "ok");
  const b = e.sync(e.B, "B");
  assert.equal(b.codigo, 0);
  assert.equal(b.estado.resultado, "ok");
  assert.equal(e.sync(e.A, "A").codigo, 0);
  const esperado = lineas(10, { 1: "A edita", 9: "B edita" });
  assert.equal(readFileSync(join(e.B, "nota.txt"), "utf8"), esperado);
  assert.equal(readFileSync(join(e.A, "nota.txt"), "utf8"), esperado);
});

test("mismas líneas: conflicto, nada perdido y commit local intacto", () => {
  const e = escenario();
  e.escribe(e.A, "nota.txt", lineas(10, { 5: "version A" }));
  e.escribe(e.B, "nota.txt", lineas(10, { 5: "version B" }));
  assert.equal(e.sync(e.A, "A").estado.resultado, "ok");
  const b = e.sync(e.B, "B");
  assert.equal(b.codigo, 2);
  assert.equal(b.estado.resultado, "conflicto");
  assert.deepEqual(b.estado.conflictos, ["nota.txt"]);
  assert.match(e.git(e.B, "log", "-1", "--format=%s"), /^auto\(B\)/);
  assert.equal(readFileSync(join(e.B, "nota.txt"), "utf8"), lineas(10, { 5: "version B" }));
  assert.equal(e.git(e.B, "status", "--porcelain"), "");
  assert.ok(!existsSync(join(e.B, ".git", "rebase-merge")));
  assert.equal(e.git(e.remoto, "show", "main:nota.txt"), lineas(10, { 5: "version A" }).trim());
});

test("fichero de 21 MB saltado, el resto sube", () => {
  const e = escenario();
  e.escribe(e.A, "grande.bin", Buffer.alloc(21 * 1024 * 1024, 1));
  e.escribe(e.A, "pequeno.md", "ok\n");
  const a = e.sync(e.A, "A");
  assert.equal(a.estado.resultado, "ok");
  assert.deepEqual(a.estado.saltados.map((s) => s.fichero), ["grande.bin"]);
  assert.match(a.estado.saltados[0].motivo, /MB/);
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "pequeno.md"), "pequeno.md");
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "grande.bin"), "");
  // persiste mientras siga existiendo
  const otra = e.sync(e.A, "A");
  assert.deepEqual(otra.estado.saltados.map((s) => s.fichero), ["grande.bin"]);
});

test(".mjs y .sh rotos saltados", () => {
  const e = escenario();
  e.escribe(e.A, "roto.mjs", "const = ;\n");
  e.escribe(e.A, "roto.sh", "if then fi (\n");
  e.escribe(e.A, "bueno.mjs", "export const x = 1;\n");
  const a = e.sync(e.A, "A");
  assert.deepEqual(a.estado.saltados.map((s) => s.fichero).sort(), ["roto.mjs", "roto.sh"]);
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "bueno.mjs"), "bueno.mjs");
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "roto.mjs"), "");
  // al arreglarlo, sube y deja de estar saltado
  e.escribe(e.A, "roto.mjs", "export const y = 2;\n");
  const b = e.sync(e.A, "A");
  assert.deepEqual(b.estado.saltados.map((s) => s.fichero), ["roto.sh"]);
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "roto.mjs"), "roto.mjs");
});

test("un .mjs tracked que se rompe no impide el rebase", () => {
  const e = escenario();
  e.escribe(e.A, "h.mjs", "export const a = 1;\n");
  e.sync(e.A, "A");
  e.sync(e.B, "B");
  e.escribe(e.B, "h.mjs", "const = ;\n");
  e.escribe(e.A, "otro.md", "x\n");
  e.sync(e.A, "A");
  const b = e.sync(e.B, "B");
  assert.equal(b.codigo, 0);
  assert.deepEqual(b.estado.saltados.map((s) => s.fichero), ["h.mjs"]);
  assert.equal(readFileSync(join(e.B, "h.mjs"), "utf8"), "const = ;\n");
  assert.equal(readFileSync(join(e.B, "otro.md"), "utf8"), "x\n");
});

test(".env y contenido con clave sk-ant saltados", () => {
  const e = escenario();
  e.escribe(e.A, "cliente/.env", "X=1\n");
  e.escribe(e.A, "notas.md", `clave: ${"sk-" + "ant-api03-"}${"a".repeat(30)}\n`);
  e.escribe(e.A, "limpio.md", "nada\n");
  const a = e.sync(e.A, "A");
  assert.deepEqual(a.estado.saltados.map((s) => s.fichero).sort(), ["cliente/.env", "notas.md"]);
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").sort().join(","), "limpio.md,nota.txt");
});

test("rama distinta de la de trabajo: no hace nada", () => {
  const e = escenario();
  e.git(e.A, "checkout", "-q", "-b", "otra");
  e.escribe(e.A, "x.md", "x\n");
  const a = e.sync(e.A, "A");
  assert.equal(a.codigo, 0);
  assert.equal(a.estado.resultado, "otra_rama");
  assert.equal(e.git(e.A, "status", "--porcelain"), "?? x.md");
  assert.equal(e.git(e.A, "rev-list", "--count", "HEAD"), "1");
});

test("autostash que no reaplica: la 2.ª pasada no sube marcadores, estado conflicto y stash conservado", () => {
  const e = escenario();
  e.escribe(e.A, "h.mjs", "export const a = 1;\n");
  e.sync(e.A, "A");
  e.sync(e.B, "B");
  e.escribe(e.B, "h.mjs", "const = ;\n"); // roto: se salta y queda sucio
  e.escribe(e.A, "h.mjs", "export const a = 2;\n");
  e.sync(e.A, "A");
  const b1 = e.sync(e.B, "B");
  assert.equal(b1.codigo, 2);
  assert.equal(b1.estado.resultado, "conflicto");
  assert.match(b1.estado.stash, /^[0-9a-f]{40}$/);
  e.escribe(e.B, "h.md", "nota\n");
  const antes = e.git(e.remoto, "rev-parse", "main");
  const b2 = e.sync(e.B, "B");
  assert.equal(b2.codigo, 2);
  assert.equal(b2.estado.resultado, "conflicto");
  assert.deepEqual(b2.estado.conflictos, ["h.mjs"]);
  assert.equal(b2.estado.stash, b1.estado.stash);
  assert.equal(e.git(e.remoto, "rev-parse", "main"), antes);
  assert.equal(e.git(e.B, "status", "--porcelain", "h.md"), "?? h.md"); // no se tocó el índice
});

test("fichero con marcadores de conflicto se salta (marcadores_conflicto)", () => {
  const e = escenario();
  e.escribe(e.A, "m.md", "a\n<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> otra\n");
  e.escribe(e.A, "ok.md", "ok\n");
  const a = e.sync(e.A, "A");
  assert.deepEqual(a.estado.saltados, [{ fichero: "m.md", motivo: "marcadores_conflicto" }]);
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").sort().join(","), "nota.txt,ok.md");
});

test("sin node (PATH sin node, sin nvm): los .mjs se saltan con sin_node", () => {
  const e = escenario();
  const bin = join(e.raiz, "bin");
  mkdirSync(bin);
  for (const f of readdirSync("/usr/bin")) if (f !== "node") try { symlinkSync(join("/usr/bin", f), join(bin, f)); } catch {}
  const home = join(e.raiz, "home");
  mkdirSync(home);
  e.escribe(e.A, "h.mjs", "export const a = 1;\n");
  e.escribe(e.A, "ok.md", "ok\n");
  const a = e.sync(e.A, "A", { PATH: bin, HOME: home });
  assert.deepEqual(a.estado.saltados, [{ fichero: "h.mjs", motivo: "sin_node" }]);
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").sort().join(","), "nota.txt,ok.md");
});

// Falsos positivos del filtro de contenido: `sk-(proj-)?[A-Za-z0-9_-]{40,}` sin frontera
// izquierda casaba dentro de slugs en kebab-case («…-ta[sk-detection-before-…]»). Los secretos
// de verdad, saltados.
test("slugs en kebab-case con «sk-» dentro no parecen secreto", () => {
  const e = escenario();
  e.escribe(e.A, "panel.md", "| Notas | **Por revisar: `kanban-duplicate-task-detection-before-dispatching-a-new-ec6e42.md`** | Revisar |\n");
  e.escribe(e.A, "indice.md", "- [kanban-duplicate-task-detection-before-dispatching-a-new-ec6e42](kanban-duplicate-task-detection-before-dispatching-a-new-ec6e42.md) — Kanban\n");
  e.escribe(e.A, "enlaces.md", "https://example.com/t/all-sk-hynix-p41-ssds-suffer-from-write-performance-loss\nSK Hynix: sk-hynix-8gb-ddr4-2666-sodimm-module-for-laptop-and-mini-pc\n");
  const a = e.sync(e.A, "A");
  assert.equal(a.estado.resultado, "ok");
  assert.deepEqual(a.estado.saltados, []);
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").sort().join(","), "enlaces.md,indice.md,nota.txt,panel.md");
});

test("secretos falsos con formato realista siguen saltados", () => {
  const e = escenario();
  // concatenados para que este fichero no case con el propio filtro
  const falsos = {
    "openai.md": `OPENAI_API_KEY=${"sk-"}4fG7hK2mPq9Rt3VwXy8Za1Bc5De6Fg0Hj2Kl4Mn7Op9Qr1St\n`,
    "openai-proj.md": `clave: "${"sk-" + "proj-"}Ab3_dE5-fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3kL5mN7pQ9rS1tU3vW5xY7zA9"\n`,
    "anthropic.md": `${"sk-" + "ant-api03-"}Xy7_Qw3-Er5Ty8Ui2Op4As6Df9Gh1Jk3Lz5Xc7Vb9Nm2\n`,
    "github.md": `GH_TOKEN=${"gh" + "p_"}aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5b\n`,
    "bearer.md": `curl -H "Authorization: Bearer ${"gh" + "o_"}Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe9Dc8Ba7"\n`,
    "bearer-sk.md": `Authorization: Bearer ${"sk-"}Pq9Rt3VwXy8Za1Bc5De6Fg0Hj2Kl4Mn7Op9Qr1St4fG7hK2m\n`,
    "pem.md": `${"-----BEGIN " + "RSA PRIVATE KEY-----"}\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----\n`,
    "aws.md": `aws_access_key_id = ${"AK" + "IA"}Q3EGRT5YHW2XZK7P\n`,
  };
  for (const [f, txt] of Object.entries(falsos)) e.escribe(e.A, f, txt);
  e.escribe(e.A, "limpio.md", "nada\n");
  const a = e.sync(e.A, "A");
  assert.deepEqual(a.estado.saltados.map((s) => s.fichero).sort(), Object.keys(falsos).sort());
  for (const s of a.estado.saltados) assert.equal(s.motivo, "parece secreto (contenido)");
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").sort().join(","), "limpio.md,nota.txt");
});

test("secretos pegados a letra, número, _ o - (JSON escapado, URL, prefijos) siguen saltados", () => {
  const e = escenario();
  // el carácter anterior a «sk-» es letra/número/_/-: no vale una frontera a la izquierda
  const falsos = {
    "transcript.jsonl": `{"text":"hola\\n${"sk-"}4fG7hK2mPq9Rt3VwXy8Za1Bc5De6Fg0Hj2Kl4Mn7Op9Qr1St"}\n`,
    "transcript-proj.jsonl": `{"text":"clave:\\n${"sk-" + "proj-"}Ab3_dE5-fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9fG1hJ3kL5mN7pQ9rS1tU3vW5xY7zA9"}\n`,
    "tab.json": `{"k":"x\\t${"sk-" + "ant-api03-"}Xy7_Qw3-Er5Ty8Ui2Op4As6Df9Gh1Jk3Lz5Xc7Vb9Nm2"}\n`,
    "url.md": `https://api.example.com/v1?auth=Bearer%20${"sk-"}Pq9Rt3VwXy8Za1Bc5De6Fg0Hj2Kl4Mn7Op9Qr1St4fG7hK2m\n`,
    "guion-bajo.md": `OPENAI_${"sk-"}Za1Bc5De6Fg0Hj2Kl4Mn7Op9Qr1St4fG7hK2mPq9Rt3VwXy8\n`,
    "doble-guion.md": `mi-cli --${"sk-"}Hj2Kl4Mn7Op9Qr1St4fG7hK2mPq9Rt3VwXy8Za1Bc5De6Fg0\n`,
  };
  for (const [f, txt] of Object.entries(falsos)) e.escribe(e.A, f, txt);
  e.escribe(e.A, "limpio.md", "nada\n");
  const a = e.sync(e.A, "A");
  assert.deepEqual(a.estado.saltados.map((s) => s.fichero).sort(), Object.keys(falsos).sort());
  for (const s of a.estado.saltados) assert.equal(s.motivo, "parece secreto (contenido)");
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").sort().join(","), "limpio.md,nota.txt");
});

// Falso positivo: «ta[sk-]runner-<sha>» casaba porque el tramo de 20 era el sha.
// Un tramo solo de hex en minúsculas cuenta únicamente pegado a «sk-», «sk-proj-» o «sk-or-v1-».
const SHA40 = "3f9c2a7b1e4d5f60718293a4b5c6d7e8f9012345";
const SHA64 = SHA40 + "a1b2c3d4e5f60718293a4b5c";

test("slugs con «sk-» y un sha hexadecimal no parecen secreto", () => {
  const e = escenario();
  e.escribe(e.A, `notas/task-runner-${SHA40}.md`, "nota\n");
  e.escribe(e.A, "sha20.md", `ver task-runner-${SHA40.slice(0, 20)}\n`);
  e.escribe(e.A, "sha32.md", `ver task-runner-${SHA40.slice(0, 32)}\n`);
  e.escribe(e.A, "sha64.md", `ver task-runner-${SHA64}\n`);
  e.escribe(e.A, "ruta.md", `notas/archivo/task-runner-${SHA40}.md\n`);
  e.escribe(e.A, "enlace.md", `- [task-runner](notas/task-runner-${SHA40}.md) — runner\n`);
  e.escribe(e.A, "tabla.md", `| Plan | \`desk-cleanup-task-runner-${SHA40}\` | Revisar |\n`);
  const a = e.sync(e.A, "A");
  assert.equal(a.estado.resultado, "ok");
  assert.deepEqual(a.estado.saltados, []);
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").length, 8);
});

test("claves de solo hex pegadas al prefijo (DeepSeek, OpenRouter) y tramos mixtos tras palabras siguen saltados", () => {
  const e = escenario();
  // concatenados para que este fichero no case con el propio filtro
  const falsos = {
    "openrouter.md": `OPENROUTER_API_KEY=${"sk-" + "or-v1-"}${SHA64}\n`,
    "deepseek32.md": `DEEPSEEK_API_KEY=${"sk-"}${SHA40.slice(0, 32)}\n`,
    "deepseek48.md": `clave: ${"sk-"}${SHA40}${SHA40.slice(0, 8)}\n`,
    "proj-hex.md": `${"sk-" + "proj-"}${SHA40}\n`,
    "pegado-hex.jsonl": `{"text":"x\\n${"sk-" + "or-v1-"}${SHA64}"}\n`,
    "mixto-tras-palabras.md": `${"sk-" + "svcacct-"}${"Ab3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1x"}\n`,
    "hex-mayusculas.md": `${"sk-"}${SHA40.toUpperCase()}\n`,
  };
  for (const [f, txt] of Object.entries(falsos)) e.escribe(e.A, f, txt);
  e.escribe(e.A, "limpio.md", "nada\n");
  const a = e.sync(e.A, "A");
  assert.deepEqual(a.estado.saltados.map((s) => s.fichero).sort(), Object.keys(falsos).sort());
  for (const s of a.estado.saltados) assert.equal(s.motivo, "parece secreto (contenido)");
  assert.equal(e.git(e.remoto, "ls-tree", "-r", "--name-only", "main").split("\n").sort().join(","), "limpio.md,nota.txt");
});

// Lo que añade la versión publicable: carpeta por argumento, rama y remoto configurables,
// estado legible y hook desacoplado.

test("la carpeta llega como argumento (sin SYNC_DIR)", () => {
  const e = escenario();
  e.escribe(e.A, "arg.md", "x\n");
  const cache = join(e.raiz, "cache-arg");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", SYNC_CACHE: cache, SYNC_MAQUINA: "arg" };
  delete env.SYNC_DIR;
  const r = spawnSync("bash", [SCRIPT, e.A], { env, encoding: "utf8", cwd: e.raiz });
  assert.equal(r.status, 0);
  const estado = JSON.parse(readFileSync(join(cache, "estado.json"), "utf8"));
  assert.equal(estado.resultado, "ok");
  assert.equal(estado.carpeta, e.A);
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "arg.md"), "arg.md");
});

test("SYNC_RAMA y SYNC_REMOTO: sincroniza otra rama con otro remoto", () => {
  const e = escenario();
  for (const d of [e.A, e.B]) {
    e.git(d, "remote", "rename", "origin", "nube");
    e.git(d, "checkout", "-q", "-b", "notas");
  }
  e.git(e.A, "push", "-q", "nube", "notas");
  e.git(e.B, "fetch", "-q", "nube");
  e.git(e.B, "branch", "-q", "-u", "nube/notas");
  const extra = { SYNC_RAMA: "notas", SYNC_REMOTO: "nube" };
  e.escribe(e.A, "n.md", "desde A\n");
  assert.equal(e.sync(e.A, "A", extra).estado.resultado, "ok");
  assert.equal(e.sync(e.B, "B", extra).estado.resultado, "ok");
  assert.equal(readFileSync(join(e.B, "n.md"), "utf8"), "desde A\n");
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "n.md"), "");
  // con la rama por defecto (main) no toca nada
  assert.equal(e.sync(e.A, "A").estado.resultado, "otra_rama");
});

test("carpeta que no es un repo: código 1 y estado no_es_repo", () => {
  const e = escenario();
  const suelta = join(e.raiz, "suelta");
  mkdirSync(suelta);
  const s = e.sync(suelta, "S");
  assert.equal(s.codigo, 1);
  assert.equal(s.estado.resultado, "no_es_repo");
});

const leeEstado = (cache, ...args) =>
  spawnSync("bash", [ESTADO_SH, ...args], { env: { ...process.env, SYNC_CACHE: cache }, encoding: "utf8" });

test("context-sync-estado: calla si todo va bien y avisa de saltados y conflictos", () => {
  const e = escenario();
  e.escribe(e.A, "ok.md", "ok\n");
  e.sync(e.A, "A");
  const cacheA = join(e.raiz, "cache-A");
  let r = leeEstado(cacheA);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  r = leeEstado(cacheA, "--siempre");
  assert.match(r.stdout, /^context-sync: al día \(ok, commit [0-9a-f]+, hace 0 min\)\.$/m);
  e.escribe(e.A, "cliente/.env", "X=1\n");
  e.sync(e.A, "A");
  r = leeEstado(cacheA);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /apartados sin subir: cliente\/\.env \(parece secreto \(nombre\)\)\./);
  // conflicto
  e.escribe(e.A, "nota.txt", lineas(10, { 5: "version A" }));
  e.escribe(e.B, "nota.txt", lineas(10, { 5: "version B" }));
  e.sync(e.A, "A");
  e.sync(e.B, "B");
  r = leeEstado(join(e.raiz, "cache-B"));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /CONFLICTO con el remoto en: nota\.txt\./);
  assert.equal(leeEstado(join(e.raiz, "no-existe")).status, 3);
});

test("context-sync-hook: vuelve al instante y la pasada acaba en segundo plano", async () => {
  const e = escenario();
  e.escribe(e.A, "hook.md", "x\n");
  const cache = join(e.raiz, "cache-hook");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", SYNC_CACHE: cache, SYNC_MAQUINA: "hook" };
  const r = spawnSync("bash", [HOOK_SH, e.A], { env, encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  const f = join(cache, "estado.json");
  for (let i = 0; i < 100 && !existsSync(f); i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(JSON.parse(readFileSync(f, "utf8")).resultado, "ok");
  assert.equal(e.git(e.remoto, "ls-tree", "--name-only", "main", "hook.md"), "hook.md");
});

test("máquina sin identidad de git: el rebase y el autostash no fallan", () => {
  const e = escenario();
  const sinId = { GIT_AUTHOR_NAME: "", GIT_AUTHOR_EMAIL: "", GIT_COMMITTER_NAME: "", GIT_COMMITTER_EMAIL: "", HOME: join(e.raiz, "home-vacio") };
  mkdirSync(sinId.HOME);
  const limpio = (extra) => { const r = { ...extra }; for (const k of Object.keys(sinId)) if (k !== "HOME") delete r[k]; return r; };
  const syncSinId = (dir, nombre) => {
    const cache = join(e.raiz, `cache-${nombre}`);
    const env = limpio({ ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", HOME: sinId.HOME, SYNC_DIR: dir, SYNC_CACHE: cache, SYNC_MAQUINA: nombre, EMAIL: "" });
    const r = spawnSync("bash", [SCRIPT], { env, encoding: "utf8" });
    return { codigo: r.status, estado: JSON.parse(readFileSync(join(cache, "estado.json"), "utf8")) };
  };
  e.escribe(e.A, "nota.txt", lineas(10, { 1: "A edita" }));
  e.escribe(e.B, "nota.txt", lineas(10, { 9: "B edita" }));
  e.escribe(e.B, "roto.mjs", "const = ;\n"); // saltado y sucio: obliga al autostash
  assert.equal(syncSinId(e.A, "A").estado.resultado, "ok");
  const b = syncSinId(e.B, "B");
  assert.equal(b.estado.resultado, "ok");
  assert.equal(b.codigo, 0);
  assert.equal(readFileSync(join(e.B, "nota.txt"), "utf8"), lineas(10, { 1: "A edita", 9: "B edita" }));
});
