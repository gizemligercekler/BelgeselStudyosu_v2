#!/usr/bin/env node
/**
 * Belgesel Stüdyosu — Cinema v5 Local Demo MP4 Generator (v4.3-C)
 *
 * Renders one (or all 5) universal Cinema v5 reference templates into real
 * 1920x1080 30fps 6-second MP4 video(s) using `motion-engine/render_motion.py`
 * with ZERO live LLM/API calls.
 *
 * Usage:
 *   node motion-engine/render_v5_demo.mjs
 *   node motion-engine/render_v5_demo.mjs --template horizon_silhouette_v5 --duration 6
 *   node motion-engine/render_v5_demo.mjs --template editorial_map_v5 --duration 6
 *   node motion-engine/render_v5_demo.mjs --template versus_split_v5 --duration 6
 *   node motion-engine/render_v5_demo.mjs --template all --out C:\Temp\v5_demos
 *   node motion-engine/render_v5_demo.mjs --template photo_callout_v5 --out C:\Temp\callout_demo.mp4
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const V5_DEMO_TEMPLATES = [
  'editorial_timeline_v5',
  'horizon_silhouette_v5',
  'photo_callout_v5',
  'editorial_map_v5',
  'versus_split_v5',
];

export const V5_TEMPLATES_DIR = path.join(__dirname, 'cinema_v5', 'templates');
export const RENDER_MOTION_SCRIPT = path.join(__dirname, 'render_motion.py');

export function resolveDemoTemplatePath(templateName = 'editorial_timeline_v5') {
  const clean = String(templateName || 'editorial_timeline_v5')
    .trim()
    .replace(/\.html$/i, '');
  if (!V5_DEMO_TEMPLATES.includes(clean)) {
    throw new Error(
      `Geçersiz Sinema v5 şablonu: "${templateName}". Geçerliler: ${V5_DEMO_TEMPLATES.join(', ')}`
    );
  }
  const htmlPath = path.join(V5_TEMPLATES_DIR, `${clean}.html`);
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`Şablon dosyası bulunamadı: ${htmlPath}`);
  }
  return { name: clean, htmlPath };
}

export function buildRenderMotionArgs({ htmlPath, outPath, durationSec = 6, dataPath = null }) {
  const dur = Math.max(1, Math.min(60, Number(durationSec) || 6));
  const args = [
    RENDER_MOTION_SCRIPT,
    '--custom-html',
    path.resolve(htmlPath),
    '--duration',
    String(dur),
    '--out',
    path.resolve(outPath),
  ];
  if (dataPath) {
    args.push('--data', path.resolve(dataPath));
  }
  return args;
}

function detectPythonBin() {
  const candidates = process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
  for (const bin of candidates) {
    const check = spawnSync(bin, ['--version'], { encoding: 'utf-8' });
    if (check.status === 0) return bin;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function parseCliArgs(argv) {
  const opts = {
    template: 'editorial_timeline_v5',
    duration: 6,
    out: '',
    data: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--template' || a === '-t') && argv[i + 1]) {
      opts.template = argv[++i];
    } else if ((a === '--duration' || a === '-d') && argv[i + 1]) {
      opts.duration = Number(argv[++i]) || 6;
    } else if ((a === '--out' || a === '-o') && argv[i + 1]) {
      opts.out = argv[++i];
    } else if (a === '--data' && argv[i + 1]) {
      opts.data = argv[++i];
    } else if (a === '--help' || a === '-h') {
      opts.help = true;
    }
  }
  return opts;
}

export function renderV5Demo({
  template = 'editorial_timeline_v5',
  durationSec = 6,
  outPath = '',
  dataPath = '',
} = {}) {
  const targets =
    String(template).trim().toLowerCase() === 'all'
      ? V5_DEMO_TEMPLATES
      : [String(template || 'editorial_timeline_v5').trim()];

  const defaultOutDir = path.join(os.tmpdir(), 'belgesel_cinema_v5_demo');
  const pythonBin = detectPythonBin();
  const rendered = [];

  for (const tplName of targets) {
    const { name, htmlPath } = resolveDemoTemplatePath(tplName);
    let targetMp4;
    if (outPath) {
      const resolvedOut = path.resolve(outPath);
      if (targets.length === 1 && resolvedOut.toLowerCase().endsWith('.mp4')) {
        targetMp4 = resolvedOut;
      } else {
        targetMp4 = path.join(resolvedOut, `${name}_demo.mp4`);
      }
    } else {
      targetMp4 = path.join(defaultOutDir, `${name}_demo.mp4`);
    }

    fs.mkdirSync(path.dirname(targetMp4), { recursive: true });
    const pyArgs = buildRenderMotionArgs({
      htmlPath,
      outPath: targetMp4,
      durationSec,
      dataPath: dataPath || null,
    });

    console.log(`[Cinema v5 Demo] Render başlatılıyor: ${name} (${durationSec}s, 1920x1080 30fps) -> ${targetMp4}`);
    const proc = spawnSync(pythonBin, pyArgs, { stdio: 'inherit' });
    if (proc.status !== 0) {
      throw new Error(`render_motion.py başarısız oldu (kod ${proc.status ?? 'unknown'}) — şablon: ${name}`);
    }
    rendered.push({ template: name, outPath: targetMp4 });
  }

  return rendered;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      [
        'Kullanım: node motion-engine/render_v5_demo.mjs [seçenekler]',
        '  --template <ad|all>  editorial_timeline_v5 | horizon_silhouette_v5 | photo_callout_v5 | editorial_map_v5 | versus_split_v5 | all',
        '  --duration <saniye>  Varsayılan: 6',
        '  --out <yol>          Hedef .mp4 dosyası veya klasör (varsayılan: os.tmpdir()/belgesel_cinema_v5_demo)',
        '  --data <json>        İsteğe bağlı özel veri JSON dosyası',
      ].join('\n')
    );
    process.exit(0);
  }
  try {
    const outputs = renderV5Demo({
      template: opts.template,
      durationSec: opts.duration,
      outPath: opts.out,
      dataPath: opts.data,
    });
    for (const item of outputs) {
      console.log(`[Cinema v5 Demo] HAZIR: ${item.template} -> ${item.outPath}`);
    }
  } catch (err) {
    console.error(`[Cinema v5 Demo] HATA: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
