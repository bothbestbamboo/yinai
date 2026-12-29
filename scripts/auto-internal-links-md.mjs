import fs from 'node:fs';
import path from 'node:path';

// ================= 配置区 =================
const ROOT_DIR = process.cwd();
const LINK_MAP_PATH = path.join(ROOT_DIR, 'scripts', 'link-map.json');
const REPORT_PATH = path.join(ROOT_DIR, 'scripts', 'link-preview-md.md');

const TARGET_COLLECTIONS = [
  { name: 'news', dir: path.join(ROOT_DIR, 'src', 'content', 'news'), urlPrefix: '/news/' },
  { name: 'anli', dir: path.join(ROOT_DIR, 'src', 'content', 'anli'), urlPrefix: '/anli/' },
  { name: 'faq', dir: path.join(ROOT_DIR, 'src', 'content', 'faq'), urlPrefix: '/faq/' },
];

const SITE_ORIGIN = 'https://www.yinai.cn';
const MAX_NEW_LINKS_PER_FILE = 3;      // 单篇最多新增 3 条内链
const MAX_TOTAL_LINKS_PER_FILE = 3;    // 单篇总内链上限（保证二次运行幂等）
const MAX_TIER3_GUIDE_LINKS = 1;       // Tier 3（FAQ/文章互链）最多 1 条，优先推产品与五大系列页
const MAX_NEW_LINKS_PER_LINE = 1;      // 每段最多插 1 条，避免扎堆

const APPLY_MODE = process.argv.includes('--apply');
// =========================================

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 针对中英文混排构建安全正则：ASCII 字母/数字边缘加边界保护（防 15mm 误匹配 5mm），纯中文直接精准匹配
function buildChineseSafeRegex(kw) {
  const escaped = escapeRegex(kw).replace(/[-‐‑–—]/g, '[-‐‑–—]');
  const startsAscii = /^[a-zA-Z0-9]/.test(kw);
  const endsAscii = /[a-zA-Z0-9]$/.test(kw);
  const prefix = startsAscii ? '(?<![a-zA-Z0-9.])' : '';
  const suffix = endsAscii ? '(?![a-zA-Z0-9])' : '';
  return new RegExp(`${prefix}${escaped}${suffix}`, 'i');
}

// 规范化 URL 用于防重/防自链（统一去掉尾部斜杠比对）
function normalizeUrl(url) {
  return (
    url
      .trim()
      .replace(/^https?:\/\/(www\.)?yinai\.cn/i, '')
      .replace(/\/+$/, '')
      .toLowerCase() || '/'
  );
}

function extractExistingLinks(markdownBody) {
  const targets = new Set();
  let totalInternal = 0;
  let guideLinks = 0;

  const mdLinkRegex = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const htmlLinkRegex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>/gi;

  const record = (rawHref) => {
    const isInternal =
      rawHref.startsWith('/') || rawHref.toLowerCase().startsWith(SITE_ORIGIN);
    if (!isInternal) return;
    const norm = normalizeUrl(rawHref);
    targets.add(norm);
    totalInternal++;
    if (/^\/(news|faq)\/.+/i.test(norm)) guideLinks++;
  };

  let m;
  while ((m = mdLinkRegex.exec(markdownBody)) !== null) record(m[1]);
  while ((m = htmlLinkRegex.exec(markdownBody)) !== null) record(m[1]);

  return { targets, totalInternal, guideLinks };
}

function maskProtectedSpans(line) {
  const masks = [];
  const maskPattern =
    /<a\b[^>]*>[\s\S]*?<\/a>|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|`[^`]+`|<[^>]+>|https?:\/\/[^\s)]+/gi;

  const masked = line.replace(maskPattern, (match) => {
    const token = `@@MASK_${masks.length}@@`;
    masks.push(match);
    return token;
  });

  return { masked, masks };
}

function unmaskSpans(line, masks) {
  return line.replace(/@@MASK_(\d+)@@/g, (_, idx) => masks[Number(idx)]);
}

function loadLinkRules() {
  if (!fs.existsSync(LINK_MAP_PATH)) {
    throw new Error(`找不到映射表: ${LINK_MAP_PATH}`);
  }
  const raw = JSON.parse(fs.readFileSync(LINK_MAP_PATH, 'utf8'));

  const rules = [];
  for (const item of raw) {
    const normUrl = normalizeUrl(item.url);
    const priority = item.priority ?? 50;
    const tier = item.tier ?? 3;
    for (const kw of item.keywords || []) {
      const cleanKw = kw.trim();
      if (!cleanKw) continue;
      rules.push({
        url: item.url.trim(),
        normUrl,
        priority,
        tier,
        keyword: cleanKw,
        regex: buildChineseSafeRegex(cleanKw),
      });
    }
  }

  // 优先级降序 -> 同优先级长词优先（确保“碳化锁扣重竹地板”优先于“重竹地板”）
  rules.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.keyword.length - a.keyword.length;
  });

  return rules;
}

function extractSlugName(frontmatter, filePath) {
  const m = frontmatter.match(/^slugName:\s*["']?([^"'\r\n]+)["']?/m);
  if (m) return m[1].trim();
  return path.basename(filePath, path.extname(filePath));
}

function collectMarkdownFiles(dir) {
  const result = [];
  if (!fs.existsSync(dir)) return result;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...collectMarkdownFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      result.push(full);
    }
  }
  return result.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

function processMarkdownFile(filePath, collection, rules) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';

  const fmMatch = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  const frontmatter = fmMatch ? fmMatch[0] : '';
  const body = fmMatch ? raw.slice(frontmatter.length) : raw;

  const slugName = extractSlugName(frontmatter, filePath);

  // 跳过 50_2~50_6 这类老文章内部分页碎片
  if (collection.name === 'news' && /^\d+_\d+$/.test(slugName)) {
    return { skipped: true, additions: [] };
  }

  const selfUrlNorm = normalizeUrl(`${collection.urlPrefix}${slugName}`);
  const { targets: existingTargets, totalInternal, guideLinks } =
    extractExistingLinks(body);

  const allowedNewLinks = Math.min(
    MAX_NEW_LINKS_PER_FILE,
    Math.max(0, MAX_TOTAL_LINKS_PER_FILE - totalInternal)
  );
  if (allowedNewLinks <= 0) {
    return { skipped: false, changed: false, additions: [] };
  }

  const lines = body.split(/\r?\n/);
  const additions = [];
  let inCodeFence = false;
  let newLinksAdded = 0;
  let tier3Added = guideLinks;

  const newLines = lines.map((line, lineIdx) => {
    const trimmed = line.trim();

    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inCodeFence = !inCodeFence;
      return line;
    }
    if (inCodeFence || newLinksAdded >= allowedNewLinks) return line;

    // 跳过空行、标题、表格、纯图片、引用、分割线、原生 HTML 块行、纯加粗短小标题
    if (
      !trimmed ||
      /^#{1,6}\s/.test(trimmed) ||
      trimmed.startsWith('|') ||
      trimmed.startsWith('![') ||
      trimmed.startsWith('>') ||
      /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) ||
      /^<[a-zA-Z!/]/.test(trimmed) ||
      (/^\*\*[^*]+\*\*$/.test(trimmed) && trimmed.length <= 45)
    ) {
      return line;
    }

    let { masked, masks } = maskProtectedSpans(line);
    let addedInThisLine = 0;

    for (const rule of rules) {
      if (newLinksAdded >= allowedNewLinks) break;
      if (addedInThisLine >= MAX_NEW_LINKS_PER_LINE) break;

      if (rule.normUrl === selfUrlNorm) continue;
      if (existingTargets.has(rule.normUrl)) continue;
      if (rule.tier === 3 && tier3Added >= MAX_TIER3_GUIDE_LINKS) continue;

      const match = rule.regex.exec(masked);
      if (!match) continue;

      const matchedText = match[0];
      const replacement = `[${matchedText}](${rule.url})`;
      const token = `@@MASK_${masks.length}@@`;
      masks.push(replacement);

      masked =
        masked.slice(0, match.index) +
        token +
        masked.slice(match.index + matchedText.length);

      existingTargets.add(rule.normUrl);
      newLinksAdded++;
      addedInThisLine++;
      if (rule.tier === 3) tier3Added++;

      const previewStart = Math.max(0, match.index - 22);
      const previewEnd = Math.min(masked.length, match.index + token.length + 22);
      const snippet = unmaskSpans(masked.slice(previewStart, previewEnd), masks);

      additions.push({
        lineNumber: lineIdx + 1,
        tier: rule.tier,
        anchor: matchedText,
        url: rule.url,
        snippet: `...${snippet}...`,
      });
    }

    return addedInThisLine > 0 ? unmaskSpans(masked, masks) : line;
  });

  if (additions.length === 0) {
    return { skipped: false, changed: false, additions: [] };
  }

  if (APPLY_MODE) {
    fs.writeFileSync(filePath, frontmatter + newLines.join(eol), 'utf8');
  }

  return { skipped: false, changed: true, existingInternalCount: totalInternal, additions };
}

function main() {
  const rules = loadLinkRules();

  const report = [
    `# 宜耐地板 (yinai.cn) 三目录内链批量补全${APPLY_MODE ? '执行报告' : '预览报告（未修改文件）'}`,
    ``,
    `- 生成时间: ${new Date().toLocaleString()}`,
    `- 扫描范围: \`news\` + \`anli\` + \`faq\``,
    ``,
  ];

  let totalScanned = 0;
  let totalSkipped = 0;
  let totalModified = 0;
  let totalLinksAdded = 0;

  for (const col of TARGET_COLLECTIONS) {
    const files = collectMarkdownFiles(col.dir);
    totalScanned += files.length;

    let colModified = 0;
    const colLines = [];

    for (const fullPath of files) {
      const res = processMarkdownFile(fullPath, col, rules);
      if (res.skipped) {
        totalSkipped++;
        continue;
      }
      if (res.changed) {
        colModified++;
        totalModified++;
        totalLinksAdded += res.additions.length;
        const relName = path.relative(col.dir, fullPath);
        colLines.push(`### [${col.name}] ${relName}（原有 ${res.existingInternalCount} 条，新增 ${res.additions.length} 条）`);
        for (const add of res.additions) {
          colLines.push(`- 正文第 ${add.lineNumber} 行 [Tier ${add.tier}]：\`[${add.anchor}](${add.url})\``);
          colLines.push(`  > ${add.snippet}`);
        }
        colLines.push('');
      }
    }

    report.push(`## 栏目：${col.name}（扫描 ${files.length} 篇，命中 ${colModified} 篇）`, ``, ...colLines);
  }

  report.splice(
    4,
    0,
    `- 扫描文件总数: **${totalScanned}** 篇（跳过碎片 ${totalSkipped} 篇）`,
    `- 命中补链文件数: **${totalModified}** 篇`,
    `- 新增内链总数: **${totalLinksAdded}** 条`
  );

  fs.writeFileSync(REPORT_PATH, report.join('\n'), 'utf8');

  console.log('========================================');
  console.log(APPLY_MODE ? '✅ yinai.cn 已执行真实写入 (--apply)' : '👀 yinai.cn 预览完成（未修改任何文件）');
  console.log(`扫描: ${totalScanned} 篇 | 命中: ${totalModified} 篇 | 新增内链: ${totalLinksAdded} 条`);
  console.log(`预览报告: ${REPORT_PATH}`);
  if (!APPLY_MODE) {
    console.log('确认无误后执行: node scripts/auto-internal-links-md.mjs --apply');
  }
  console.log('========================================');
}

main();
