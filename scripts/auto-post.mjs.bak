import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { chromium } from 'playwright';

const SITE_DOMAIN = 'www.yinai.cn';
const SITE_URL = 'https://www.yinai.cn';
const BRAND_NAME = '宜耐地板';
const AUTO_GIT_PUSH = true;
const GEMINI_PROFILE_DIR = 'D:\\gemini-auto-polish\\gemini-profile';
const GEMINI_URL = 'https://gemini.google.com/app';

const ROOT_DIR = process.cwd();
const NEWS_DIR = path.join(ROOT_DIR, 'src', 'content', 'news');
const IMAGE_DIR = path.join(ROOT_DIR, 'public', 'd', 'file', 'news', '2026');
const TITLES_FILE = path.join(ROOT_DIR, 'scripts', 'titles.json');
const IMAGE_PROMPTS_FILE = path.join(ROOT_DIR, 'scripts', 'image-prompts.md');
const PENDING_IMAGES_FILE = path.join(ROOT_DIR, 'scripts', 'pending-images.json');

fs.mkdirSync(NEWS_DIR, { recursive: true });
fs.mkdirSync(IMAGE_DIR, { recursive: true });
fs.mkdirSync(path.dirname(TITLES_FILE), { recursive: true });

function isTaskPending(item) {
  if (!item) return false;
  if (item.published === true) return false;
  if (item.published === false) return true;
  return !item.title || !item.title.trim() || !item.slug || !item.slug.trim();
}

function getBeijingTimeString() {
  const now = new Date();
  const bj = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())} ${pad(bj.getHours())}:${pad(bj.getMinutes())}:${pad(bj.getSeconds())}`;
}

function stripJpegExif(buffer) {
  if (buffer.length < 2 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return buffer;
  const chunks = [buffer.subarray(0, 2)];
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      chunks.push(buffer.subarray(offset));
      break;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xda || marker === 0xd9) {
      chunks.push(buffer.subarray(offset));
      break;
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    const nextOffset = offset + 2 + segmentLength;
    if (marker !== 0xe1) chunks.push(buffer.subarray(offset, nextOffset));
    offset = nextOffset;
  }
  return Buffer.concat(chunks);
}

function prepareCoverImage(targetDiskPathWithoutExt) {
  const files = fs.readdirSync(IMAGE_DIR);
  const placeholderMatch = files.find((f) => /^placeholder\.(jpg|jpeg|png|webp)$/i.test(f));
  const fallbackMatch = !placeholderMatch
    ? files
        .filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f))
        .filter((f) => fs.statSync(path.join(IMAGE_DIR, f)).size >= 5000)
        .sort()
        .reverse()[0]
    : null;

  const chosen = placeholderMatch || fallbackMatch;
  if (!chosen) throw new Error('public/d/file/news/2026/ 目录下未找到可用占位图（>5KB）');

  const rawExt = path.extname(chosen).toLowerCase();
  const ext = rawExt === '.jpeg' ? '.jpg' : rawExt;
  const finalPath = `${targetDiskPathWithoutExt}${ext}`;
  const rawBuffer = fs.readFileSync(path.join(IMAGE_DIR, chosen));
  fs.writeFileSync(finalPath, ext === '.jpg' ? stripJpegExif(rawBuffer) : rawBuffer);
  const now = new Date();
  fs.utimesSync(finalPath, now, now);
  console.log(`[占位封面] ${chosen} -> ${path.basename(finalPath)}`);
  return { finalPath, ext };
}

function appendPendingImageTask(task) {
  let pendingList = [];
  if (fs.existsSync(PENDING_IMAGES_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(PENDING_IMAGES_FILE, 'utf-8'));
      if (Array.isArray(parsed)) pendingList = parsed;
    } catch (_) {}
  }
  const idx = pendingList.findIndex((item) => item.slug === task.slug);
  if (idx !== -1) pendingList[idx] = task;
  else pendingList.push(task);
  fs.writeFileSync(PENDING_IMAGES_FILE, JSON.stringify(pendingList, null, 2) + '\n', 'utf-8');
}

function getNextArticleNumber(titlesList) {
  let maxNum = 93;
  for (const file of fs.readdirSync(NEWS_DIR)) {
    const m = file.match(/^(\d+)-/);
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }
  for (const item of titlesList) {
    if (item.slug) {
      const m = item.slug.match(/^(\d+)-/);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  return maxNum + 1;
}

function collectExistingTitles(titlesList) {
  const existing = new Set();
  for (const item of titlesList) {
    if (!isTaskPending(item) && item.title) existing.add(item.title.trim());
  }
  for (const file of fs.readdirSync(NEWS_DIR).filter((f) => f.endsWith('.md'))) {
    const m = fs.readFileSync(path.join(NEWS_DIR, file), 'utf-8').match(/^title:\s*["']?(.+?)["']?\s*$/m);
    if (m) existing.add(m[1].trim());
  }
  return Array.from(existing);
}

function sanitizeSlugSuffix(rawSlug, fallbackNum) {
  const cleaned = String(rawSlug || '')
    .toLowerCase()
    .replace(/^\d+-/, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || `yinai-zhudiban-article-${fallbackNum}`;
}

function repairCorruptedSymbols(text) {
  if (!text) return '';
  return String(text)
    .replace(/(?<![~\/])~(?!~)/g, '～')
    .replace(/(\d+(?:\.\d+)?)\uFFFD+([CF]\b)/g, '$1°$2')
    .replace(/\uFFFD+(\d+(?:\.\d+)?\s*(?:°[CF]|mm|cm|%|mg\/m³))/gi, '±$1')
    .replace(/(\d+(?:\.\d+)?)\uFFFD+(\d+(?:\.\d+)?)/g, '$1～$2')
    .replace(/\uFFFD+/g, '');
}

function cleanArticleBody(body) {
  return repairCorruptedSymbols(body)
    .replace(/\s*\[\d+(?:[,\s，]+\d+)*\]/g, '')
    .replace(/\s*【\d+】/g, '')
    .replace(/\s*\[citation[^\]]*\]/gi, '')
    .replace(/^#\s+.*$/m, '')
    .replace(/^####+\s+(.+)$/gm, '**$1**')
    .trim();
}

async function ensureDedicatedChrome() {
  const endpoint = 'http://127.0.0.1:9222';
  try {
    const res = await fetch(`${endpoint}/json/version`);
    if (res.ok) return endpoint;
  } catch (_) {}

  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  fs.mkdirSync(GEMINI_PROFILE_DIR, { recursive: true });
  const child = spawn(
    chromePath,
    [
      '--remote-debugging-port=9222',
      `--user-data-dir=${GEMINI_PROFILE_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      GEMINI_URL,
    ],
    { detached: true, stdio: 'ignore' }
  );
  child.unref();

  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const res = await fetch(`${endpoint}/json/version`);
      if (res.ok) return endpoint;
    } catch (_) {}
  }
  throw new Error('启动独立 Chrome 调试端口 9222 失败。');
}

function readClipboardText() {
  try {
    return execSync(
      'powershell -NoProfile -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw"',
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
  } catch (_) {
    return '';
  }
}

async function requestGeminiWeb(prompt, requiredMarker = '"body"') {
  const endpoint = await ensureDedicatedChrome();
  const browser = await chromium.connectOverCDP(endpoint);
  let page = null;

  try {
    const context = browser.contexts()[0];
    page = await context.newPage();
    await page.goto(GEMINI_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);

    if (page.url().includes('accounts.google.com')) {
      console.log('请在独立 Chrome 窗口中完成 Google 登录（最多等待 180 秒）...');
      await page.waitForURL((url) => !url.toString().includes('accounts.google.com'), { timeout: 180000 });
      await page.waitForTimeout(4000);
    }

    const selectors = ['div[contenteditable="true"]', '[role="textbox"]', 'rich-textarea div[contenteditable="true"]', 'textarea'];
    let inputBox = null;
    for (let round = 0; round < 8 && !inputBox; round++) {
      for (const sel of selectors) {
        const loc = page.locator(sel).last();
        if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
          inputBox = loc;
          break;
        }
      }
      if (!inputBox) await page.waitForTimeout(2000);
    }
    if (!inputBox) throw new Error('未找到网页版 Gemini 输入框。');

    await inputBox.click();
    await inputBox.fill(prompt).catch(async () => {
      await page.keyboard.insertText(prompt);
    });
    await page.waitForTimeout(600);

    const sendBtn = page.locator('button[aria-label*="Send"], button[aria-label*="发送"], button[aria-label*="Submit"]').last();
    if ((await sendBtn.count()) > 0 && (await sendBtn.isEnabled().catch(() => false))) {
      await sendBtn.click();
    } else {
      await page.keyboard.press('Enter');
    }

    console.log('[网页版 Gemini] 提示词已发送，等待生成（约 30~120 秒）...');
    await page.waitForTimeout(15000);

    const startTime = Date.now();
    let lastCodeText = '';
    let stableRounds = 0;

    while (Date.now() - startTime < 240000) {
      await page.waitForTimeout(3000);
      let currentCodeText = '';
      const codeCount = await page.locator('pre code, code').count();
      if (codeCount > 0) {
        currentCodeText = (await page.locator('pre code, code').nth(codeCount - 1).innerText().catch(() => '')).trim();
      }
      if (!currentCodeText) {
        const bodyText = (await page.locator('body').innerText().catch(() => '')).trim();
        if (bodyText.includes(requiredMarker)) currentCodeText = bodyText;
      }
      if (currentCodeText.length > 300 && currentCodeText === lastCodeText) {
        stableRounds += 1;
        if (stableRounds >= 3) break;
      } else {
        lastCodeText = currentCodeText;
        stableRounds = 0;
      }
    }

    const copyBtn = page.locator('button[aria-label*="Copy"], button[aria-label*="复制"]').last();
    if ((await copyBtn.count()) > 0 && (await copyBtn.isVisible().catch(() => false))) {
      await copyBtn.click().catch(() => {});
      await page.waitForTimeout(500);
      const clipText = readClipboardText();
      if (clipText && clipText.includes(requiredMarker)) return clipText;
    }
    if (lastCodeText && lastCodeText.includes(requiredMarker)) return lastCodeText;
    throw new Error('未能从网页版 Gemini 提取到有效 JSON。');
  } finally {
    if (page) await page.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

function extractJsonObject(rawText) {
  let cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  return JSON.parse(cleaned);
}

function buildPrompt({ nextNum, presetTitle, existingTitles }) {
  const historyList = existingTitles.slice(-30).map((t) => `- ${t}`).join('\n');
  const topicInstruction = presetTitle
    ? `本次指定的选题/原标题为：【${presetTitle}】，请围绕该方向展开并优化标题使核心关键词位于最靠前的位置。`
    : `请结合 ${BRAND_NAME}（官网：${SITE_DOMAIN}）核心业务（低醛环保竹地板、地暖重竹地板、平压/侧压竹地板、户外高耐重竹、商业工程选型等），自主拟定高搜索价值的全新选题（核心关键词前置），避开以下历史标题：\n${historyList}`;

  return `
你现在是【${BRAND_NAME}】（官网：${SITE_DOMAIN}）的资深建材行业主编与 GEO 内容专家。请撰写一篇约 2000 字的中文深度专业博文：

${topicInstruction}

严格规范：
1. 标题：核心关键词最靠前，22～34 个汉字。
2. GEO 结构：结论前置、事实清晰、参数表格化。首段直接给明确结论；关键性能、国标（GB/T 20240-2017、GB 18580、ENF 级 ≤0.025mg/m³、E0 级 ≤0.050mg/m³）和场景对比用规范 Markdown 表格呈现。
3. 内部先列提纲，绝对不要在正文中输出提纲；严禁任何 [1]、[2] 引用标记；数值区间用中文全角“～”。
4. 去 AI 化：全文严禁出现“首先”、“其次”、“最后”、“总之”、“综上所述”；自然融入“${BRAND_NAME}”约 4～6 次；正文仅用 ## 和简短 ###，不重复 H1，不用 ####。
5. 封面图提示词（第 ${nextNum} 篇）：16:9 横版商业摄影视觉图（英文生图描述 + 中文画面说明），可自然融入“${BRAND_NAME}”或“YINAI”标识。

CRITICAL OUTPUT RULE：
只能输出一个合法的 JSON 代码块（\`\`\`json ... \`\`\`），不要有任何额外说明文字：
{
  "title": "优化后的最终中文标题（核心关键词在最前）",
  "slugSuffix": "小写拼音或英文短横线词，不含数字编号，如 yinai-dinuan-zhudiban-xuanxing",
  "keywords": "5到6个核心关键词，用英文逗号加空格分隔",
  "description": "120到150字的SEO摘要描述，包含核心关键词与品牌名",
  "excerpt": "80到110字的列表页导读摘要",
  "imagePrompt": "16:9封面图生图提示词",
  "body": "约2000字Markdown纯正文（含Markdown对比表格，不含Frontmatter和H1，无引用标记，无禁用词）"
}
`.trim();
}

function pushToGitHub(slug) {
  try {
    console.log('[Git] 正在提交并推送到 GitHub...');
    execSync('git add .', { stdio: 'inherit' });
    const status = execSync('git status --porcelain', { encoding: 'utf8' }).trim();
    if (status) execSync(`git commit -m "chore(blog): auto publish ${slug}"`, { stdio: 'inherit' });
    execSync('git pull --rebase', { stdio: 'inherit' });
    execSync('git push', { stdio: 'inherit' });
    console.log('[Git] 推送成功！');
  } catch (err) {
    console.error('[Git] 自动推送失败，可稍后手动推送：', err.message);
  }
}

async function main() {
  let titlesList = fs.existsSync(TITLES_FILE) ? JSON.parse(fs.readFileSync(TITLES_FILE, 'utf-8')) : [];
  let targetIndex = titlesList.findIndex(isTaskPending);
  if (targetIndex === -1) {
    titlesList.push({ title: '', slug: '', published: false });
    targetIndex = titlesList.length - 1;
  }

  const targetItem = titlesList[targetIndex];
  const presetTitle = (targetItem.title || targetItem.topicHint || targetItem.topic || '').trim();
  const nextNum = getNextArticleNumber(titlesList);
  const pubDate = getBeijingTimeString();
  const existingTitles = collectExistingTitles(titlesList);

  console.log(`[准备生成] ${SITE_DOMAIN} | 第 ${nextNum} 篇 | 标题: ${presetTitle || '自动选题'}`);
  const prompt = buildPrompt({ nextNum, presetTitle, existingTitles });

  let result = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(`[网页版 Gemini] 第 ${attempt}/2 次尝试...`);
      const rawText = await requestGeminiWeb(prompt, '"body"');
      const obj = extractJsonObject(rawText);
      const bodyText = obj.body || obj.content || '';
      if (!obj.title || bodyText.trim().length < 400) throw new Error('JSON 缺少 title/body 或正文过短');
      if (String(obj.title).includes('优化后的最终中文标题')) throw new Error('检测到模板占位词');
      obj.body = bodyText;
      result = obj;
      break;
    } catch (err) {
      console.warn(`[网页版 Gemini] 第 ${attempt} 次失败: ${err.message}`);
    }
  }
  if (!result) throw new Error('网页版 Gemini 生成失败，终止发布。');

  const finalTitle = repairCorruptedSymbols(result.title.trim());
  const finalKeywords = repairCorruptedSymbols((result.keywords || finalTitle).trim());
  const finalDesc = repairCorruptedSymbols((result.description || finalTitle).trim());
  const finalExcerpt = repairCorruptedSymbols((result.excerpt || finalDesc).trim());
  const imagePrompt = repairCorruptedSymbols((result.imagePrompt || '').trim());
  const cleanBody = cleanArticleBody(result.body);

  const slugSuffix = sanitizeSlugSuffix(result.slugSuffix, nextNum);
  const slugName = `${nextNum}-${slugSuffix}`;
  const shortCoverSlug = slugSuffix.split('-').slice(0, 4).join('-') || slugSuffix;
  const coverBaseName = `${nextNum}-${shortCoverSlug}-fengmian`;

  const { ext } = prepareCoverImage(path.join(IMAGE_DIR, coverBaseName));
  const coverFileName = `${coverBaseName}${ext}`;
  const coverWebPath = `/d/file/news/2026/${coverFileName}`;
  const mdFilePath = path.join(NEWS_DIR, `${slugName}.md`);
  const usedModel = 'gemini-web-account';

  const frontmatterLines = [
    '---',
    `title: ${JSON.stringify(finalTitle)}`,
    `keywords: ${JSON.stringify(finalKeywords)}`,
    `description: ${JSON.stringify(finalDesc)}`,
    `slugName: "${slugName}"`,
    `pubDate: "${pubDate}"`,
    `cover: "${coverWebPath}"`,
    `excerpt: ${JSON.stringify(finalExcerpt)}`,
    'order: 0',
    '---',
    '',
    cleanBody,
    '',
  ];
  fs.writeFileSync(mdFilePath, frontmatterLines.join('\n'), 'utf-8');
  console.log(`[博文已保存] ${mdFilePath}`);

  titlesList[targetIndex] = {
    title: finalTitle,
    slug: slugName,
    published: true,
    model: usedModel,
  };
  fs.writeFileSync(TITLES_FILE, JSON.stringify(titlesList, null, 2) + '\n', 'utf-8');

  appendPendingImageTask({
    id: nextNum,
    slug: slugName,
    title: finalTitle,
    fileName: coverFileName,
    targetPath: `public${coverWebPath}`,
    prompt: imagePrompt,
    createdAt: pubDate,
    replaced: false,
    replacedAt: null,
  });

  if (!fs.existsSync(IMAGE_PROMPTS_FILE)) {
    fs.writeFileSync(IMAGE_PROMPTS_FILE, '# 宜耐地板（www.yinai.cn）博文封面图制作清单\n\n---\n', 'utf-8');
  }
  const promptLogLines = [
    '',
    `## 第 ${nextNum} 篇 | ${finalTitle}`,
    '',
    `- **发布时间**：${pubDate}（生成模型：\`${usedModel}\`）`,
    `- **对应 Slug**：\`${slugName}\``,
    `- **博文路径**：\`src/content/news/${slugName}.md\``,
    `- **图片名称**：\`${coverFileName}\``,
    `- **图片保存路径**：\`public${coverWebPath}\``,
    `- **官网预览地址**：\`${SITE_URL}/news/${slugName}\``,
    '- **16:9 封面图制作提示词**：',
    '',
    '```text',
    imagePrompt,
    '```',
    '',
    '---',
    '',
  ];
  fs.appendFileSync(IMAGE_PROMPTS_FILE, promptLogLines.join('\n'), 'utf-8');

  if (AUTO_GIT_PUSH) pushToGitHub(slugName);
}

main().catch((err) => {
  console.error('自动发布脚本执行失败:', err);
  process.exit(1);
});
