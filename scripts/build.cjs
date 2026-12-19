'use strict';
const fs = require('node:fs');
fs.mkdirSync('public', { recursive: true });
fs.copyFileSync('index.html', 'public/index.html');
console.log('Build selesai: hanya antarmuka publik disalin; sumber backend dan secrets tidak dipublikasikan.');
