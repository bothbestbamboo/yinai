import fs from 'node:fs';
import path from 'node:path';

const DIR = path.join(process.cwd(), 'src', 'content', 'news');
const APPLY = process.argv.includes('--apply');
const strip = (s) => s.replace(/(?<!\*)\*\*([^*\n]+?)\*\*(?!\*)/g, '$1');

let changed = 0, removed = 0;
for (const file of fs.readdirSync(DIR).filter((f) => /\.(md|mdx)$/i.test(f))) {
  const full = path.join(DIR, file), raw = fs.readFileSync(full, 'utf8');
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '', text = bom ? raw.slice(1) : raw;
  const fm = text.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!fm) continue;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let inCode = false, hits = 0;
  const body = text.slice(fm[0].length).split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (t.startsWith('\x60\x60\x60') || t.startsWith('~~~')) { inCode = !inCode; return line; }
    if (inCode || !t || t.startsWith('|') || t.startsWith('#') || t.startsWith('![') || (/^\*\*[^*\n]+\*\*$/.test(t) && t.length <= 80)) return line;
    const m = line.match(/^(\s*(?:[-*+]|\d+\.)\s+\*\*[^*\n]+?\*\*:?)([\s\S]*)$/);
    const out = m ? m[1] + strip(m[2]) : strip(line);
    if (out !== line) hits += (line.length - out.length) / 4;
    return out;
  }).join(eol);
  if (hits > 0) {
    changed++; removed += hits;
    console.log(`${APPLY ? '已清洗' : '待清洗'}: ${file} (-${hits} 处)`);
    if (APPLY) fs.writeFileSync(full, bom + fm[0] + body, 'utf8');
  }
}
console.log(`${APPLY ? '完成' : '预览'}：命中 ${changed} 篇，共去除 ${removed} 处正文加粗`);
