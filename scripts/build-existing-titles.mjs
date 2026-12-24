import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const NEWS_DIR = path.join(ROOT_DIR, 'src', 'content', 'news');
const TITLES_JSON_PATH = path.join(ROOT_DIR, 'scripts', 'titles.json');
const OUTPUT_PATH = path.join(ROOT_DIR, 'scripts', 'existing-titles.json');
const LOW_WATERMARK = 15;
const START_NUM_FLOOR = 93;

function stripBom(str) {
  return String(str || '').replace(/^\uFEFF/, '');
}

function unquoteYaml(raw) {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1).replace(/\\"/g, '"').trim();
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'").trim();
  }
  return s;
}

function extractTitleFromMarkdown(content) {
  const clean = stripBom(content);
  const fmMatch = clean.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const titleLine = fmMatch[1].match(/^title:\s*(.+)$/m);
    if (titleLine) return unquoteYaml(titleLine[1]);
  }
  const h1Match = clean.match(/^#\s+(.+)$/m);
  return h1Match ? h1Match[1].trim() : '';
}

function isTaskPending(item) {
  if (!item) return false;
  if (item.published === true) return false;
  if (item.published === false) return true;
  return !item.title || !item.title.trim() || !item.slug || !item.slug.trim();
}

function main() {
  if (!fs.existsSync(NEWS_DIR)) {
    throw new Error(`找不到文章目录: ${NEWS_DIR}`);
  }
  if (!fs.existsSync(TITLES_JSON_PATH)) {
    throw new Error(`未找到 titles.json: ${TITLES_JSON_PATH}`);
  }

  const files = fs.readdirSync(NEWS_DIR).filter((f) => /\.(md|mdx)$/i.test(f) && !/^_?index\.(md|mdx)$/i.test(f));
  const byKey = new Map();
  const failed = [];
  let maxNum = START_NUM_FLOOR;

  for (const file of files) {
    const slug = file.replace(/\.(md|mdx)$/i, '');
    const m = slug.match(/^(\d+)-/);
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));

    const content = fs.readFileSync(path.join(NEWS_DIR, file), 'utf8');
    const title = extractTitleFromMarkdown(content);
    if (title) {
      byKey.set(slug, {
        slug,
        finalTitle: title,
        plannedTitle: '',
        published: true,
      });
    } else {
      failed.push(file);
    }
  }

  let unpublishedCount = 0;
  const list = JSON.parse(stripBom(fs.readFileSync(TITLES_JSON_PATH, 'utf8')));
  list.forEach((row, idx) => {
    const pending = isTaskPending(row);
    if (pending) unpublishedCount++;

    const rowSlug = String(row.slug || '').trim();
    const sm = rowSlug.match(/^(\d+)-/);
    if (sm) maxNum = Math.max(maxNum, parseInt(sm[1], 10));

    const rowTitle = String(row.title || row.topicHint || row.topic || '').trim();
    const existing = rowSlug ? byKey.get(rowSlug) : null;

    if (existing) {
      if (rowTitle && rowTitle !== existing.finalTitle) {
        existing.plannedTitle = rowTitle;
      }
      existing.published = !pending;
    } else {
      const key = rowSlug || `pending-${idx + 1}`;
      byKey.set(key, {
        slug: rowSlug,
        finalTitle: rowTitle,
        plannedTitle: '',
        published: !pending,
      });
    }
  });

  const allEntries = Array.from(byKey.values());
  const uniqueTitleSet = new Set();
  for (const e of allEntries) {
    if (e.finalTitle) uniqueTitleSet.add(e.finalTitle);
    if (e.plannedTitle) uniqueTitleSet.add(e.plannedTitle);
  }

  const output = {
    updatedAt: new Date().toISOString(),
    stats: {
      mdFiles: files.length,
      mdExtracted: files.length - failed.length,
      mdFailed: failed.length,
      totalRecords: allEntries.length,
      uniqueTitlesForDedup: uniqueTitleSet.size,
      unpublishedInQueue: unpublishedCount,
      lowWatermark: LOW_WATERMARK,
      needReplenish: unpublishedCount < LOW_WATERMARK,
      nextArticleNumber: maxNum + 1,
    },
    entries: allEntries,
    dedupTitles: Array.from(uniqueTitleSet),
  };

  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(output, null, 2)}\n`, 'utf8');

  console.log('=== 扫描完成 (yinai.cn) ===');
  console.log(`MD/MDX 文件总数: ${output.stats.mdFiles} | 成功提取标题: ${output.stats.mdExtracted} | 失败: ${output.stats.mdFailed}`);
  if (failed.length > 0) console.log('提取失败文件（前10个）:', failed.slice(0, 10));
  console.log(`合并后总记录(含待发): ${output.stats.totalRecords} | 去重标题池: ${output.stats.uniqueTitlesForDedup}`);
  console.log(`当前待发布条数: ${unpublishedCount}（阈值 < ${LOW_WATERMARK}，是否需要补货: ${output.stats.needReplenish ? '是' : '否'}）`);
  console.log(`下一个文章编号: ${output.stats.nextArticleNumber}`);
  console.log(`已输出至: ${OUTPUT_PATH}`);
}

main();
