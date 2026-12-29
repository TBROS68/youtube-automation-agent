// Installs the packages of LumReels, which lives in studio/ with its own package.json.
// The main app still runs when this fails, so a failure is reported without stopping npm install.
const { spawnSync } = require('child_process');
const path = require('path');

const directory = path.join(__dirname, '..', 'studio');
// npm sets npm_execpath to its own script, which avoids needing a shell to run npm.cmd on Windows
const npm = process.env.npm_execpath;
const result = npm
  ? spawnSync(process.execPath, [npm, 'ci'], { cwd: directory, stdio: 'inherit' })
  : spawnSync('npm ci', { cwd: directory, stdio: 'inherit', shell: true });

if (result.status !== 0) {
  console.error('\nLumReels was not installed, so the video studio will be off. Try again with: npm run studio:install');
}
