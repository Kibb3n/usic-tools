// Production build for µsic tools.
//
// The HTML files in the repo root stay the source of truth and keep working
// when opened directly (they load Babel standalone and the Tailwind Play CDN).
// This script writes an optimised copy of the site to dist/ that Vercel serves:
//
//   * each <script type="text/babel"> is compiled ahead of time and written to
//     assets/<page>.js, loaded with `defer` (Babel standalone also runs these
//     scripts only after the page has parsed, so the timing matches);
//   * the Babel standalone <script> is removed;
//   * the Vercel Web Analytics script is added to every page;
//   * the Tailwind Play CDN <script> is removed and a prebuilt stylesheet is
//     linked at the end of <head>, where the CDN would have injected its styles.

import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

// Compile with the same @babel/standalone version and options the pages use
// in the browser, so the output behaves identically (e.g. preset-env turns
// `const` into `var`, which some page code relies on).
const Babel = createRequire(import.meta.url)('@babel/standalone');
const BROWSER_BABEL_OPTIONS = {
  presets: ['react', 'env'],
  plugins: ['transform-class-properties', 'transform-object-rest-spread', 'transform-flow-strip-types'],
  targets: { browsers: undefined },
};

const VERCEL_ANALYTICS = `    <script>window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };</script>
    <script defer src="/_vercel/insights/script.js"></script>
`;

// Pages kept out of the deployed site (still in the repo, not served). cuepoint.html is served at /cuepoint
// but nothing links to it and it asks search engines not to list it, so it's reachable only by its address.
const EXCLUDED_PAGES = new Set([]);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const assets = join(dist, 'assets');

const BABEL_STANDALONE = /[ \t]*<script[^>]*src="[^"]*@babel\/standalone[^"]*"[^>]*><\/script>[ \t]*\r?\n?/;
const TAILWIND_CDN = /[ \t]*<script[^>]*src="https:\/\/cdn\.tailwindcss\.com[^"]*"[^>]*><\/script>[ \t]*\r?\n?/;
const BABEL_BLOCK = /<script type="text\/babel">([\s\S]*?)<\/script>/g;

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 10);

rmSync(dist, { recursive: true, force: true });
mkdirSync(assets, { recursive: true });

const files = readdirSync(root, { withFileTypes: true }).filter((d) => d.isFile());
const htmlFiles = files.map((d) => d.name).filter((n) => extname(n) === '.html' && !EXCLUDED_PAGES.has(n));
const staticFiles = files
  .map((d) => d.name)
  .filter((n) => /\.(png|ico|svg|jpg|jpeg|webp|webmanifest|txt|xml|js)$/i.test(n));

// 1. Tailwind: one shared stylesheet for every page that used the CDN.
const tailwindPages = htmlFiles.filter((n) => TAILWIND_CDN.test(readFileSync(join(root, n), 'utf8')));
let tailwindHref = null;
if (tailwindPages.length) {
  const tmp = join(dist, 'tailwind.tmp.css');
  execFileSync(
    join(root, 'node_modules', '.bin', 'tailwindcss'),
    ['-c', join(root, 'tailwind.config.cjs'), '-i', join(root, 'scripts', 'tailwind.css'), '-o', tmp, '--minify'],
    { cwd: root, stdio: 'inherit' },
  );
  const css = readFileSync(tmp, 'utf8');
  rmSync(tmp);
  tailwindHref = `/assets/tailwind.${hash(css)}.css`;
  writeFileSync(join(dist, tailwindHref), css);
}

// 2. Pages.
for (const name of htmlFiles) {
  let html = readFileSync(join(root, name), 'utf8');
  const page = basename(name, '.html');

  let blockIndex = 0;
  html = html.replace(BABEL_BLOCK, (_, source) => {
    const { code } = Babel.transform(source, {
      ...BROWSER_BABEL_OPTIONS,
      filename: `${name}#script${blockIndex}.jsx`,
    });
    const file = `${page}${blockIndex ? `.${blockIndex}` : ''}.${hash(code)}.js`;
    writeFileSync(join(assets, file), code);
    blockIndex++;
    return `<script defer src="/assets/${encodeURIComponent(file)}"></script>`;
  });
  if (blockIndex) html = html.replace(BABEL_STANDALONE, '');

  if (tailwindHref && TAILWIND_CDN.test(html)) {
    html = html.replace(TAILWIND_CDN, '');
    html = html.replace('</head>', `    <link rel="stylesheet" href="${tailwindHref}">\n</head>`);
  }

  // Vercel Web Analytics (only exists on Vercel, so it's added here rather
  // than in the source files). Enable Analytics in the Vercel dashboard too.
  html = html.replace('</head>', `${VERCEL_ANALYTICS}</head>`);

  writeFileSync(join(dist, name), html);
  console.log(`built ${name}${blockIndex ? ` (${blockIndex} JSX block)` : ''}`);
}

for (const name of staticFiles) copyFileSync(join(root, name), join(dist, name));

// The homepage source is µsic.html; serve it at / as index.html too.
copyFileSync(join(dist, 'µsic.html'), join(dist, 'index.html'));
