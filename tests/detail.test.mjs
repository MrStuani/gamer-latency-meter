/* Medidor de Latência — compila e roda os testes dos detalhes do report (F3), CH32 e medidor juntos no PC
   (node tests/detail.test.mjs). Precisa de um gcc no PATH (ou em $CC). */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cc = process.env.CC || "gcc";
const dir = mkdtempSync(join(tmpdir(), "detail-"));
const exe = join(dir, process.platform === "win32" ? "detail_test.exe" : "detail_test");

try {
  const build = spawnSync(cc, [
    "-std=c99", "-Wall", "-Wextra", "-Werror",
    "-I", join(root, "firmware-rp2350"),
    "-I", join(root, "firmware-ch32v307", "src"),
    join(root, "tests", "detail.test.c"),
    join(root, "firmware-rp2350", "detail.c"),
    join(root, "firmware-rp2350", "proto.c"),
    join(root, "firmware-ch32v307", "src", "detail_pkt.c"),
    "-o", exe
  ], { stdio: "inherit" });
  if (build.error) { console.error("gcc nao encontrado: " + build.error.message); process.exit(2); }
  if (build.status !== 0) { console.error("FALHOU a compilacao"); process.exit(1); }

  const run = spawnSync(exe, [], { stdio: "inherit" });
  process.exitCode = run.status === null ? 1 : run.status;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
