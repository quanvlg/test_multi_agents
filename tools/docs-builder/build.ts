// Web master builder: docs/*.md (nguồn chủ đạo) -> site/*.html (tĩnh). Chạy: node tools/docs-builder/build.ts [--watch]
// Cấu hình tùy chọn: docs/web-master.json { name, logview, pages: [{ md, html, label }] }
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, readdirSync, watch } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DOCS = join(ROOT, 'docs');
const OUT = join(ROOT, 'site');
const TPL = join(ROOT, 'tools/docs-builder/templates');

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const slug = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const md = new MarkdownIt({ html: false, linkify: true, typographer: false });
const defaultFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, idx, opts, env, self) => {
  const t = tokens[idx];
  if (t.info.trim() === 'mermaid') return `<pre class="mermaid">${esc(t.content)}</pre>\n`;
  return defaultFence(tokens, idx, opts, env, self);
};
md.renderer.rules.heading_open = (tokens, idx, opts, _env, self) => {
  const t = tokens[idx];
  const text = tokens[idx + 1].children?.map((c) => c.content).join('') ?? '';
  t.attrSet('id', slug(text));
  return self.renderToken(tokens, idx, opts);
};
md.renderer.rules.table_open = () => '<div class="tbl"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

type Cfg = { name: string; logview: boolean; pages: Array<{ md: string; html: string; label: string }> };
const DEFAULT_PAGES = [
  { md: 'DATABASE.md', html: 'database.html', label: 'Cơ sở dữ liệu' }, { md: 'API.md', html: 'api.html', label: 'API' },
  { md: 'CHANGELOG.md', html: 'changelog.html', label: 'Nhật ký thay đổi' },
];
const cfg: Cfg = { name: 'Dự án', logview: false, pages: DEFAULT_PAGES,
  ...(existsSync(join(DOCS, 'web-master.json')) ? JSON.parse(readFileSync(join(DOCS, 'web-master.json'), 'utf8')) : {}) };

const read = (f: string) => (existsSync(join(DOCS, f)) ? readFileSync(join(DOCS, f), 'utf8') : '');

// ---------- Tách section markdown ----------
function sections(src: string, level = 2): { title: string; body: string }[] {
  const re = new RegExp(`^${'#'.repeat(level)} (.*)$`, 'gm');
  const out: { title: string; body: string }[] = [];
  let m: RegExpExecArray | null;
  const marks: { title: string; start: number; end: number }[] = [];
  while ((m = re.exec(src))) marks.push({ title: m[1], start: m.index, end: m.index + m[0].length });
  marks.forEach((k, i) => out.push({ title: k.title, body: src.slice(k.end, marks[i + 1]?.start ?? src.length).trim() }));
  return out;
}
const bodyWithoutH1 = (src: string) => src.replace(/^# .*\n/, '');
const h1 = (src: string, fallback: string) => src.match(/^# (.*)$/m)?.[1] ?? fallback;

// ---------- Tiến độ ----------
type Phase = { title: string; status: string; start: string; end: string; owner: string; intro: string; tasks: { done: boolean; text: string }[] };
function parseProgress(src: string) {
  const phases: Phase[] = [];
  const extra: { title: string; body: string }[] = [];
  for (const s of sections(src)) {
    if (!/^Phase /.test(s.title)) {
      if (!/^$/.test(s.title) && s.title !== '') extra.push(s);
      continue;
    }
    const meta: Record<string, string> = {};
    const mm = s.body.match(/<!--\s*(.*?)\s*-->/);
    if (mm) for (const kv of mm[1].matchAll(/(\w+)=(\S*)/g)) meta[kv[1]] = kv[2];
    const tasks = [...s.body.matchAll(/^- \[( |x|X)\] (.*)$/gm)].map((t) => ({ done: t[1] !== ' ', text: t[2] }));
    const intro = s.body.replace(/<!--.*?-->/s, '').replace(/^- \[.*$/gm, '').trim();
    phases.push({ title: s.title, status: meta.status ?? 'todo', start: meta.start ?? '', end: meta.end ?? '', owner: meta.owner ?? '', intro, tasks });
  }
  return { phases, extra };
}
const pct = (p: Phase) => (p.tasks.length ? Math.round((p.tasks.filter((t) => t.done).length / p.tasks.length) * 100) : 0);
const STATUS: Record<string, string> = { todo: 'Chưa bắt đầu', 'in-progress': 'Đang làm', done: 'Hoàn thành', blocked: 'Bị chặn' };

function renderPhases(phases: Phase[]): string {
  return phases
    .map((p) => {
      const done = p.tasks.filter((t) => t.done).length;
      return `<section class="phase st-${esc(p.status)}">
  <header><h3 id="${slug(p.title)}">${esc(p.title)}</h3><span class="badge">${esc(STATUS[p.status] ?? p.status)}</span></header>
  <div class="bar" role="progressbar" aria-valuenow="${pct(p)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct(p)}%"></i></div>
  <p class="meta">${done}/${p.tasks.length} task · ${pct(p)}%${p.start ? ` · bắt đầu ${esc(p.start)}` : ''}${p.end ? ` · kết thúc ${esc(p.end)}` : ''}${p.owner ? ` · phụ trách ${esc(p.owner)}` : ''}</p>
  ${p.intro ? `<p>${esc(p.intro)}</p>` : ''}
  <ul class="tasks">${p.tasks.map((t) => `<li class="${t.done ? 'done' : ''}"><span>${t.done ? '✓' : '○'}</span> ${esc(t.text)}</li>`).join('')}</ul>
</section>`;
    })
    .join('\n');
}

// ---------- Khung trang ----------
const NAV: string[][] = [
  ['index.html', 'Tổng quan'], ['modules.html', 'Module & chức năng'], ['progress.html', 'Kế hoạch & tiến độ'],
  ...cfg.pages.filter((p) => existsSync(join(DOCS, p.md))).map((p) => [p.html, p.label]),
  ['ops.html', 'Vận hành & Log'], ['design.html', 'Thiết kế đầy đủ'],
];
const layout = readFileSync(join(TPL, 'layout.html'), 'utf8');
const searchIndex: { url: string; title: string; text: string }[] = [];

function toc(html: string): string {
  const items = [...html.matchAll(/<h([23]) id="([^"]+)">(.*?)<\/h\1>/g)];
  if (items.length < 3) return '';
  return `<nav class="toc" aria-label="Mục lục"><b>Trong trang</b>${items.map((i) => `<a class="l${i[1]}" href="#${i[2]}">${i[3].replace(/<[^>]+>/g, '')}</a>`).join('')}</nav>`;
}

function page(file: string, title: string, html: string, built: string) {
  const nav = NAV.map(([f, label]) => `<a href="${f}"${f === file ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('');
  const out = layout
    .replace(/{{TITLE}}/g, esc(title))
    .replace(/{{BRAND}}/g, esc(cfg.name))
    .replace('{{NAV}}', nav)
    .replace('{{TOC}}', toc(html))
    .replace('{{CONTENT}}', html)
    .replace('{{BUILT}}', built);
  writeFileSync(join(OUT, file), out);
  searchIndex.push({ url: file, title, text: html.replace(/<pre class="mermaid">[\s\S]*?<\/pre>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 20000) });
}

function build() {
  mkdirSync(join(OUT, 'assets'), { recursive: true });
  searchIndex.length = 0;
  const built = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

  const design = read('DESIGN.md');
  const progressSrc = read('PROGRESS.md');
  const { phases, extra } = parseProgress(progressSrc);
  const allTasks = phases.flatMap((p) => p.tasks);
  const total = allTasks.length ? Math.round((allTasks.filter((t) => t.done).length / allTasks.length) * 100) : 0;
  const dSecs = sections(design);
  const find = (prefix: string) => dSecs.find((s) => s.title.startsWith(prefix));

  // Tổng quan
  const overview = ['1.', '2.', '3.'].map((p) => find(p)).filter(Boolean).map((s) => `## ${s!.title}\n\n${s!.body}`).join('\n\n');
  const summaryCards = `<div class="cards">${phases
    .map((p) => `<a class="card st-${esc(p.status)}" href="progress.html#${slug(p.title)}"><b>${esc(p.title)}</b><span class="badge">${esc(STATUS[p.status] ?? p.status)}</span><div class="bar"><i style="width:${pct(p)}%"></i></div><small>${pct(p)}%</small></a>`)
    .join('')}</div>`;
  page(
    'index.html',
    h1(design, cfg.name) + ' — Tổng quan',
    `<h1>${esc(h1(design, cfg.name))}</h1>
<div class="hero"><div><small>Tiến độ tổng</small><strong>${total}%</strong></div><div class="bar big"><i style="width:${total}%"></i></div></div>
${summaryCards}
${md.render(overview)}`,
    built,
  );

  // Module & chức năng
  const modules = find('4.');
  const mcpNote = find('9.');
  page(
    'modules.html',
    'Module & chức năng',
    `<h1>Module &amp; chức năng</h1>${md.render(modules ? modules.body.replace(/^### /gm, '## ') : '_Chưa có mục 4 trong DESIGN.md_')}${mcpNote ? md.render(`## ${mcpNote.title}\n\n${mcpNote.body}`) : ''}`,
    built,
  );

  // Tiến độ
  page(
    'progress.html',
    'Kế hoạch & tiến độ',
    `<h1>Kế hoạch &amp; tiến độ</h1>
<div class="hero"><div><small>Tổng</small><strong>${total}%</strong><small>${allTasks.filter((t) => t.done).length}/${allTasks.length} task</small></div><div class="bar big"><i style="width:${total}%"></i></div></div>
${renderPhases(phases)}
${extra.map((e) => md.render(`## ${e.title}\n\n${e.body}`)).join('\n')}`,
    built,
  );

  // Cơ sở dữ liệu, nhật ký, thiết kế
  for (const p of cfg.pages) { const src = read(p.md); if (src) page(p.html, h1(src, p.label), md.render(src), built); }
  page('design.html', 'Thiết kế đầy đủ', md.render(design), built);

  // Vận hành: RUNBOOK.md (nếu có) + khu vực log
  const runbook = read('RUNBOOK.md');
  page(
    'ops.html',
    'Vận hành & Log',
    `<h1>Vận hành &amp; Log</h1>
${cfg.logview ? `<div class="note"><b>Xem log vận hành:</b> <a href="logview/">mở trang Log</a> (chỉ đọc, cần token <code>LOGVIEW_TOKEN</code> trong <code>.env</code>). Lọc theo service, mức log, <code>correlationId</code>, thời gian; tải <code>.ndjson</code> để đính kèm bug.</div>` : ''}
${runbook ? md.render(bodyWithoutH1(runbook)) : '<p>Chưa có <code>docs/RUNBOOK.md</code>. Thêm file này để hiển thị quy trình vận hành và ghi nhận sự cố.</p>'}`,
    built,
  );

  writeFileSync(join(OUT, 'search.json'), JSON.stringify(searchIndex));
  copyFileSync(join(TPL, 'style.css'), join(OUT, 'assets/style.css'));
  copyFileSync(join(TPL, 'app.js'), join(OUT, 'assets/app.js'));
  const mm = join(ROOT, 'node_modules/mermaid/dist/mermaid.min.js');
  if (existsSync(mm)) copyFileSync(mm, join(OUT, 'assets/mermaid.min.js'));
  else writeFileSync(join(OUT, 'assets/mermaid.min.js'), '/* mermaid chưa cài: npm i -D mermaid */');
  console.log(`[docs] built ${searchIndex.length} pages · tổng ${total}% · ${readdirSync(OUT).length} files`);
}

build();
if (process.argv.includes('--watch')) {
  let t: ReturnType<typeof setTimeout>;
  const rebuild = () => { clearTimeout(t); t = setTimeout(() => { try { build(); } catch (e) { console.error(e); } }, 200); };
  watch(DOCS, rebuild);
  watch(TPL, rebuild);
  console.log('[docs] watching docs/ và templates/ ...');
}
