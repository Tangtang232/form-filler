// Build a ready-to-install package: release/AI-Autofill-v<version>.zip
//   extension/   built extension (what Edge loads)
//   Install.bat  double-click installer
//   install.ps1  installer logic
//   README.txt   short guide
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

execFileSync(process.execPath, ['build.mjs'], { stdio: 'inherit' });

const { version } = JSON.parse(readFileSync('static/manifest.json', 'utf8'));
const dir = 'release/AI-Autofill';
const zipName = `release/AI-Autofill-v${version}.zip`;
for (const p of [dir, zipName]) {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  } catch {
    console.error(`\n无法覆盖 ${p}：它正被占用。请关掉打开这个文件夹的资源管理器窗口 / 安装窗口后重试。`);
    process.exit(1);
  }
}
mkdirSync(dir, { recursive: true });

cpSync('dist', `${dir}/extension`, { recursive: true });
// Windows PowerShell 5.1 needs a BOM to read UTF-8 (Chinese text) correctly; bat/txt use CRLF.
writeFileSync(`${dir}/install.ps1`, '﻿' + readFileSync('scripts/install.ps1', 'utf8').replace(/\r?\n/g, '\r\n'));
writeFileSync(`${dir}/Install.bat`, readFileSync('scripts/Install.bat', 'utf8').replace(/\r?\n/g, '\r\n'));
writeFileSync(`${dir}/README.txt`, '﻿' + readFileSync('scripts/README.txt', 'utf8').replace(/\r?\n/g, '\r\n'));

const zip = zipName;
execFileSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${dir}' -DestinationPath '${zip}' -Force`], { stdio: 'inherit' });
console.log(`\n安装包：${zip}`);
