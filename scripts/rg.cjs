const { spawnSync } = require("node:child_process");
const { rgPath } = require("@vscode/ripgrep");

const { status, error } = spawnSync(rgPath, process.argv.slice(2), { stdio: "inherit" });
if (error) console.error(error.message);
process.exitCode = status ?? 2;
