import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";

/** One command from a fresh clone to a migrated, seeded database. Safe to run again. */
const run = (command, args) => {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const { status, error } = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (error || status !== 0) {
    console.error(`\nFailed: ${command} ${args.join(" ")}. ${error?.message ?? ""}`);
    process.exit(1);
  }
};

run("pnpm", ["install", "--frozen-lockfile"]);
if (!existsSync("apps/api/.dev.vars")) copyFileSync("apps/api/.dev.vars.example", "apps/api/.dev.vars");
if (process.env.DATABASE_URL) console.log("\nUsing DATABASE_URL instead of Docker.");
else run("docker", ["compose", "up", "-d", "--wait"]);
run("pnpm", ["db:migrate"]);
run("pnpm", ["db:seed"]);
console.log("\nReady. Start everything with: pnpm dev");
