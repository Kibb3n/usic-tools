# µsic tools

Free, browser-based music tools by [kibben](https://kibben.neocities.org/).
Live at **https://usic-tools.vercel.app**

| Tool | What it does |
| --- | --- |
| [Guesser](https://usic-tools.vercel.app/guesser) | Wordle-style game: guess a random song from an artist's discography |
| [Ranker](https://usic-tools.vercel.app/ranker) | Rank an artist's or album's songs through head-to-head picks |
| [Topsters](https://usic-tools.vercel.app/topsters) | Build album-cover collage charts and export them as images |
| [Tier List](https://usic-tools.vercel.app/tierlist) | Drag-and-drop tier lists for albums or songs |

## How it's built

Each tool is a single self-contained HTML file in the repo root (`µsic.html` is the homepage).
The tool pages use React with in-browser JSX and Tailwind, loaded from CDNs, so you can
edit a file and open it straight in a browser without installing anything.

Album and track data comes from the iTunes Search API and Last.fm. The Ranker also reads
Bandcamp pages through a small serverless function in [`api/bandcamp.js`](api/bandcamp.js).

## Deploying

Vercel runs `npm run build` on every push. [`scripts/build.mjs`](scripts/build.mjs) writes an
optimised copy of the site to `dist/`. It compiles each page's JSX ahead of time and swaps the
Tailwind CDN for a prebuilt stylesheet, so visitors don't download a ~3 MB compiler on every
page load. The source HTML files don't change.

To check a production build locally:

```sh
npm install
npm run build
npx serve dist
```

URLs are extensionless (`/guesser`, not `/guesser.html`) via `cleanUrls` in
[`vercel.json`](vercel.json).
