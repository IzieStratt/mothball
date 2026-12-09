// Shared by build.mjs (static HTML) and the page itself (inlined, `export` stripped).
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const chanUrl = (n) => 'https://hackclub.slack.com/app_redirect?channel=' + encodeURIComponent(n);
// it: { n: channel name, title: program name, d: description, url: fallback link, tag, members }
export function renderItem(it, hl = esc) {
  const href = it.n ? chanUrl(it.n) : it.url;
  const lead = it.title ? hl(it.title) : '#' + hl(it.n);
  const chan = it.title && it.n ? ` <span class="dim">#${hl(it.n)}</span>` : '';
  const members = it.members ? ` <span class="dim">(${fmt(it.members)})</span>` : '';
  const act = it.act != null ? ` <span class="dim">${it.act >= 1000 ? '1000+' : it.act}/wk</span>` : '';
  const tag = it.tag ? ` <span class="tag">${esc(it.tag)}</span>` : '';
  const d = it.d ? ': ' + hl(it.d) : '';
  return `<li><a href="${esc(href)}">${lead}</a>${chan}${members}${act}${tag}${d}</li>`;
}
export const fmt = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(n));
export function renderSection(s, i) {
  return `<section id="${esc(s.key)}"><h2>${esc(s.title)}</h2>\n${s.note ? `<p>${esc(s.note)}</p>\n` : ''}<ul>\n${s.items.map((it) => renderItem(it)).join('\n')}\n</ul></section>`;
}
