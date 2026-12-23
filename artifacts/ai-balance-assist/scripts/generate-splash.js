const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const outputPath = path.resolve(__dirname, '../assets/images/splash.png');
const background = '#F5F7FB';
const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="2436" viewBox="0 0 1080 2436">
  <rect width="1080" height="2436" fill="${background}"/>
  <g transform="translate(450 1065) scale(1.8)">
    <path d="M40 18c-7-5-15 1-14 9-8 1-11 11-5 16-6 7 0 17 9 17 2 8 12 11 18 5 5 6 16 3 17-5 9 0 15-10 9-17 6-5 3-15-5-16 1-8-7-14-14-9-5-7-13-7-15 0Z" fill="#EFF3FF" stroke="#6F7ED6" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M38 26c4 3 4 7 1 10m-10 1c5-1 8 2 8 6m-4 9c5-1 9 2 10 7m11-33c-4 3-4 7-1 10m10 1c-5-1-8 2-8 6m4 9c-5-1-9 2-10 7M47 19v39" fill="none" stroke="#8795E5" stroke-width="2" stroke-linecap="round"/>
    <circle cx="72" cy="51" r="6" fill="#3856BC"/>
    <path d="M72 59v19m-11-13 11-7 11 7M64 91l8-13 8 13" fill="none" stroke="#3856BC" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>
    <line x1="56" y1="92" x2="88" y2="92" stroke="#92A0E7" stroke-width="2.2" stroke-linecap="round"/>
  </g>
  <text x="540" y="1325" text-anchor="middle" fill="#17243D" font-family="Arial, sans-serif" font-size="54" font-weight="700">AI Balance Assist</text>
  <text x="540" y="1380" text-anchor="middle" fill="#5148B9" font-family="Arial, sans-serif" font-size="31" font-weight="700">Berg Balance Scale</text>
  <text x="540" y="1480" text-anchor="middle" fill="#71809A" font-family="Arial, sans-serif" font-size="31">Smarter Assessment</text>
  <text x="540" y="1530" text-anchor="middle" fill="#71809A" font-family="Arial, sans-serif" font-size="31">Better Rehabilitation</text>
</svg>`;

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
execFileSync('convert', ['svg:-', `png32:${outputPath}`], { input: svg, stdio: ['pipe', 'inherit', 'inherit'] });
console.log(`Generated ${outputPath}`);