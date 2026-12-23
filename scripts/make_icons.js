/* Vẽ biểu tượng ứng dụng (micro + sơ đồ tư duy) từ một SVG, xuất các cỡ PNG cho bản cài PWA, Android, iPhone.
   Chạy lại sau khi sửa hình: node scripts/make_icons.js (cần Playwright + Chromium). */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const OUT = path.resolve(__dirname, '..', 'app', 'static', 'icons');

/* Hình vẽ trên khung 512×512. scale: thu nhỏ quanh tâm (biểu tượng "maskable" phải nằm trong vùng an toàn).
   rounded: bo góc nền (biểu tượng thường); không bo khi hệ điều hành tự cắt hình (maskable, iPhone). */
function svg({ scale = 1, rounded = true } = {}) {
  const shift = 256 * (1 - scale);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6366f1"/>
      <stop offset="1" stop-color="#4338ca"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" ${rounded ? 'rx="112"' : ''} fill="url(#bg)"/>
  <g transform="translate(${shift} ${shift}) scale(${scale})">
    <g stroke="#c7d2fe" stroke-width="12" stroke-linecap="round" fill="none">
      <path d="M262 170 C312 170 318 142 368 142"/>
      <path d="M314 244 C344 244 352 252 380 252"/>
      <path d="M296 306 C330 306 334 360 360 362"/>
    </g>
    <circle cx="384" cy="142" r="30" fill="#e0e7ff"/>
    <circle cx="398" cy="252" r="26" fill="#a5b4fc"/>
    <circle cx="378" cy="364" r="22" fill="#e0e7ff"/>
    <rect x="150" y="96" width="112" height="192" rx="56" fill="#ffffff"/>
    <g stroke="#ffffff" stroke-width="26" stroke-linecap="round" fill="none">
      <path d="M118 232 v16 a88 88 0 0 0 176 0 v-16"/>
      <path d="M206 338 v52"/>
      <path d="M158 404 h96"/>
    </g>
  </g>
</svg>`;
}

const TARGETS = [
  { file: 'icon-192.png', size: 192, opts: {} },
  { file: 'icon-512.png', size: 512, opts: {} },
  { file: 'icon-maskable-512.png', size: 512, opts: { scale: 0.72, rounded: false } },
  { file: 'apple-touch-icon.png', size: 180, opts: { scale: 0.84, rounded: false } },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'icon.svg'), svg() + '\n');
  const browser = await chromium.launch();
  for (const target of TARGETS) {
    const page = await browser.newPage({ viewport: { width: target.size, height: target.size }, deviceScaleFactor: 1 });
    const markup = svg(target.opts).replace('width="512" height="512"', `width="${target.size}" height="${target.size}"`);
    await page.setContent(`<html><body style="margin:0;background:transparent">${markup}</body></html>`);
    await page.screenshot({ path: path.join(OUT, target.file), omitBackground: true, clip: { x: 0, y: 0, width: target.size, height: target.size } });
    await page.close();
  }
  await browser.close();
  // Chromium xuất PNG chưa nén kỹ (cỡ 512 nặng cả trăm KB, mà bản cài phải tải hết về máy): nén lại nếu có Pillow
  const { spawnSync } = require('child_process');
  const squeeze = spawnSync('python3', ['-c', `
import sys
from PIL import Image
for name in sys.argv[1:]:
    image = Image.open(name)
    image = image.convert('RGBA').quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG)
    image.save(name, optimize=True)
`, ...TARGETS.map((t) => path.join(OUT, t.file))], { stdio: 'inherit' });
  if (squeeze.status !== 0) console.warn('Không nén được PNG (thiếu Pillow?): vẫn dùng được, chỉ nặng hơn');
  console.log(`Đã vẽ biểu tượng vào ${OUT}`);
})().catch((err) => { console.error(err); process.exit(1); });
