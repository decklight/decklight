// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A long deck for perf-render (#1162): N slides from a fixed seed, so two runs
// time the same deck. The mix is what a real talk has: titles and bullets, two
// columns, a diagram every 5th slide, a chart and a code block every 10th,
// speaker notes on all, builds on half, one small inline picture. No network,
// no asset files.

/** A small seeded PRNG (mulberry32): the same seed, the same deck. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ('latency throughput queue partition replica schema contract producer consumer '
  + 'topic offset retention window join state store backlog budget release rollout canary '
  + 'tenant region quota index cache shard leader follower snapshot audit trace metric').split(' ');

// one small picture, inline: a 40×24 SVG as a data URI
const PICTURE = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24"><rect width="40" height="24" rx="4" fill="#4a7"/><circle cx="12" cy="12" r="6" fill="#fff"/></svg>');

/**
 * The slides of a deck of `n`, as HTML (the inside of `.decklight`).
 * @param {number} n
 * @param {number} [seed]
 */
export function bigDeckSlides(n, seed = 1162) {
  const r = rng(seed);
  const pick = () => WORDS[Math.floor(r() * WORDS.length)];
  const words = (k) => Array.from({ length: k }, pick).join(' ');
  const title = (i) => `${i}. ${words(3).replace(/^./, (c) => c.toUpperCase())}`;
  const bullets = (k, build) => `<ul${build ? ' data-build' : ''}>${Array.from({ length: k }, () => `<li>${words(5 + Math.floor(r() * 4))}</li>`).join('')}</ul>`;
  const notes = () => `<aside class="notes">${words(25)}. [click] ${words(12)}.</aside>`;

  const diagram = (i, build) => `<svg viewBox="0 0 800 260" width="800"${build ? ' data-build="draw"' : ''} aria-label="flow ${i}" data-static-ok>
  <defs><marker id="h${i}" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="auto"><polygon points="0 0, 6 2, 0 4" fill="var(--d-stroke)"/></marker></defs>
  ${[0, 1, 2].map((k) => `<g><rect data-node="n${k}" x="${40 + k * 270}" y="90" width="180" height="80" rx="8" fill="var(--d-fill-${k + 1})" stroke="var(--d-stroke)" stroke-width="2"/><text x="${130 + k * 270}" y="135" text-anchor="middle" fill="var(--d-text)">${pick()}</text></g>`).join('\n  ')}
  <line data-from="n0" data-to="n1" x1="220" y1="130" x2="310" y2="130" stroke="var(--d-stroke)" stroke-width="2" marker-end="url(#h${i})"/>
  <line data-from="n1" data-to="n2" x1="490" y1="130" x2="580" y2="130" stroke="var(--d-stroke)" stroke-width="2" marker-end="url(#h${i})"/>
</svg>`;
  const chart = () => `<div class="chart" data-chart="bar" data-title="${words(2)}" style="max-width:60%"><script type="application/json">${JSON.stringify({
    labels: ['Q1', 'Q2', 'Q3', 'Q4'],
    series: [{ name: pick(), data: [1, 2, 3, 4].map(() => Math.round(r() * 100)) }, { name: pick(), data: [1, 2, 3, 4].map(() => Math.round(r() * 100)) }],
  })}</script></div>`;
  const code = () => `<pre data-lines="1|2-3|all"><code class="language-js">${Array.from({ length: 6 }, (_, k) => `const ${pick()}${k} = ${Math.round(r() * 1000)};`).join('\n')}</code></pre>`;

  const out = [];
  for (let i = 1; i <= n; i++) {
    const build = i % 2 === 0;          // builds on half
    let body;
    if (i === 1) body = `<h1>A long deck</h1><p>${words(8)}</p><img src="${PICTURE}" alt="${words(3)}" width="40" height="24">`;
    else if (i % 10 === 0) body = `<h2>${title(i)}</h2>${chart()}${code()}`;
    else if (i % 5 === 0) body = `<h2>${title(i)}</h2>${diagram(i, build)}`;
    else if (i % 3 === 0) body = `<h2>${title(i)}</h2><div>${bullets(3, build)}</div><div>${bullets(3, false)}</div>`;
    else body = `<h2>${title(i)}</h2>${bullets(4, build)}`;
    const layout = i % 3 === 0 && i % 5 !== 0 && i % 10 !== 0 ? ' data-layout="split"' : '';
    out.push(`<section${layout}>${body}${notes()}</section>`);
  }
  return out.join('\n');
}
