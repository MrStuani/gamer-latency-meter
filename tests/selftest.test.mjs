/* Medidor de Latência — compila e roda os testes do autoteste (F1) do medidor no PC
   (node tests/selftest.test.mjs). Precisa de um gcc no PATH (ou em $CC). */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cc = process.env.CC || "gcc";
const dir = mkdtempSync(join(tmpdir(), "selftest-"));
const exe = join(dir, process.platform === "win32" ? "selftest_test.exe" : "selftest_test");

try {
  const build = spawnSync(cc, [
    "-std=c99", "-Wall", "-Wextra", "-Werror",
    "-I", join(root, "firmware-rp2350"),
    join(root, "tests", "selftest.test.c"),
    join(root, "firmware-rp2350", "selftest.c"),
    join(root, "firmware-rp2350", "measure.c"),
    "-o", exe
  ], { stdio: "inherit" });
  if (build.error) { console.error("gcc nao encontrado: " + build.error.message); process.exit(2); }
  if (build.status !== 0) { console.error("FALHOU a compilacao"); process.exit(1); }

  const run = spawnSync(exe, [], { stdio: "inherit" });
  process.exitCode = run.status === null ? 1 : run.status;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
