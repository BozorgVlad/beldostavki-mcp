// Makes the two files of a release in out/: a bundle for Claude Desktop and a package for `npm install -g`.
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";

const { name, version } = JSON.parse(readFileSync("package.json", "utf8"));
const run = (command, cwd = ".") => execSync(command, { cwd, stdio: "inherit" });
const stage = "out/stage";

rmSync("out", { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
// Its own build, because running clients start from dist.
run(`npx tsc --outDir ${stage}/dist`);
rmSync(`${stage}/dist/test`, { recursive: true });
for (const file of ["package.json", "package-lock.json", "manifest.json", "README.md", "LICENSE"]) cpSync(file, `${stage}/${file}`);
run("npm pack --ignore-scripts", stage);
// The same name in every release, so that one link always leads to the latest.
renameSync(`${stage}/${name}-${version}.tgz`, `out/${name}.tgz`);
run("npm ci --omit=dev --ignore-scripts --no-audit --no-fund", stage);
run(`npx -y @anthropic-ai/mcpb@2.1.2 pack ${stage} out/${name}.mcpb`);
rmSync(stage, { recursive: true });
