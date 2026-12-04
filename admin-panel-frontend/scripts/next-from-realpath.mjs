import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = fs.realpathSync.native(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
);
const nextBin = path.join(projectDir, "node_modules", "next", "dist", "bin", "next");

if (!fs.existsSync(nextBin)) {
  console.error(`Next.js binary not found: ${nextBin}`);
  process.exit(1);
}

const child = spawn(process.execPath, [nextBin, ...process.argv.slice(2)], {
  cwd: projectDir,
  stdio: "inherit",
  env: process.env,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});
