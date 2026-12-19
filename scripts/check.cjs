'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
for (const dir of ['api', 'server', 'scripts', 'tests']) {
    for (const name of fs.readdirSync(dir)) {
        if (/\.(cjs|js)$/.test(name)) execFileSync(process.execPath, ['--check', dir + '/' + name], { stdio: 'inherit' });
    }
}
const html = fs.readFileSync('index.html', 'utf8');
for (const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(match[1]);
if (/state\.pin|google\.script\.run/.test(html)) throw new Error('Transport GAS atau PIN tersimpan masih ditemukan.');
for (const file of ['package.json', 'vercel.json']) JSON.parse(fs.readFileSync(file));
console.log('Sintaks server, frontend, dan konfigurasi valid.');
