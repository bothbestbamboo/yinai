import fs from 'node:fs';
import path from 'node:path';

// ==================== 基础配置 ====================
const SITE_DOMAIN = 'www.yinai.cn';
const SITE_URL = 'https://www.yinai.cn';
const BRAND_NAME = '宜耐地板';

const PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
const DEEPSEEK_MODELS = ['deepseek-flash'];
const FALLBACK_GEMINI_MODEL = 'gemini-3.8-flash';
const GEMINI_MAX_RETRIES = 3;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || '';

const ROOT_DIR = process.cwd();
const NEWS_DIR = path.join(ROOT_DIR, 'src', 'content', 'news');
const IMAGE_DIR = path.join(ROOT_DIR, 'public', 'd', 'file', 'news', '2026');
const TITLES_FILE = path.join(ROOT_DIR, 'scripts', 'titles.json');
const IMAGE_PROMPTS_FILE = path.join(ROOT_DIR, 'scripts', 'image-prompts.md');
const PENDING_IMAGES_FILE = path.join(ROOT_DIR, 'scripts', 'pending-images.json');

// ==================== 工具函数 ====================
function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function getBeijingTimeString() {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  const bj = new Date(utcMs + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, '0');
  const datePart = `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())}`;
  const timePart = `${pad(bj.getHours())}:${pad(bj.getMinutes())}:${pad(bj.getSeconds())}`;
  return `${datePart} ${timePart}`;
}

// 强制输出小写扩展名，刷新文件修改时间，并校验图片有效大小（大于 5KB）
function prepareCoverImage(targetDiskPathWithoutExt) {
  ensureDir(IMAGE_DIR);
  const files = fs.existsSync(IMAGE_DIR) ? fs.readdirSync(IMAGE_DIR) : [];

  // 1. 不区分大小写匹配 placeholder.*，统一输出小写扩展名
  const placeholderMatch = files.find((f) =>
    /^placeholder\.(jpg|jpeg|png|webp)$/i.test(f)
  );
  if (placeholderMatch) {
    const rawExt = path.extname(placeholderMatch).toLowerCase();
    const ext = rawExt === '.jpeg' ? '.jpg' : rawExt;
    const finalPath = `${targetDiskPathWithoutExt}${ext}`;
    fs.copyFileSync(path.join(IMAGE_DIR, placeholderMatch), finalPath);
    const now = new Date();
    fs.utimesSync(finalPath, now, now);
    if (fs.statSync(finalPath).size < 5000) {
      throw new Error(`占位图片文件异常过小: ${finalPath}`);
    }
    console.log(`已使用占位图 (${placeholderMatch}) 生成封面: ${finalPath}`);
    return { finalPath, ext };
  }

  // 2. 兜底复用同目录下最新的有效封面图（大于 5KB）
  const validCovers = files
    .filter((f) => /\.(jpg|jpeg|png|webp)$/i.test(f))
    .filter((f) => fs.statSync(path.join(IMAGE_DIR, f)).size >= 5000)
    .sort()
    .reverse();

  if (validCovers.length > 0) {
    const rawExt = path.extname(validCovers[0]).toLowerCase();
    const ext = rawExt === '.jpeg' ? '.jpg' : rawExt;
    const finalPath = `${targetDiskPathWithoutExt}${ext}`;
    fs.copyFileSync(path.join(IMAGE_DIR, validCovers[0]), finalPath);
    const now = new Date();
    fs.utimesSync(finalPath, now, now);
    console.log(`已自动复用有效封面图 (${validCovers[0]}) 作为临时占位: ${finalPath}`);
    return { finalPath, ext };
  }

  throw new Error('public/d/file/news/2026/ 目录下未找到任何大于 5KB 的可用占位图');
}

function appendPendingImageTask(task) {
  let pendingList = [];
  if (fs.existsSync(PENDING_IMAGES_FILE)) {
    try {
      pendingList = JSON.parse(fs.readFileSync(PENDING_IMAGES_FILE, 'utf-8'));
      if (!Array.isArray(pendingList)) pendingList = [];
    } catch {
      pendingList = [];
    }
  }

  const existingIdx = pendingList.findIndex((item) => item.slug === task.slug);
  if (existingIdx !== -1) {
    pendingList[existingIdx] = task;
  } else {
    pendingList.push(task);
  }

  fs.writeFileSync(PENDING_IMAGES_FILE, JSON.stringify(pendingList, null, 2) + '\n', 'utf-8');
  console.log(`已写入待替换图片队列: ${PENDING_IMAGES_FILE}`);
}

function getNextArticleNumber(titlesList) {
  let maxNum = 93;

  if (fs.existsSync(NEWS_DIR)) {
    const files = fs.readdirSync(NEWS_DIR);
    for (const file of files) {
      const match = file.match(/^(\d+)-/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
  }

  for (const item of titlesList) {
    if (item.slug) {
      const match = item.slug.match(/^(\d+)-/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    }
  }

  return maxNum + 1;
}

function collectExistingTitles(titlesList) {
  const existing = new Set();
  for (const item of titlesList) {
    if (item.title && item.title.trim()) {
      existing.add(item.title.trim());
    }
  }
  if (fs.existsSync(NEWS_DIR)) {
    const files = fs.readdirSync(NEWS_DIR).filter((f) => f.endsWith('.md'));
    for (const file of files) {
      const content = fs.readFileSync(path.join(NEWS_DIR, file), 'utf-8');
      const titleMatch = content.match(/^title:\s*["']?(.+?)["']?\s*$/m);
      if (titleMatch) {
        existing.add(titleMatch[1].trim());
      }
    }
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

function cleanArticleBody(body) {
  return String(body || '')
    .replace(/\s*\[\d+\]/g, '')
    .replace(/\s*\[citation[^\]]*\]/gi, '')
    .trim();
}

// ==================== 提示词构建 ====================
function buildPrompt({ nextNum, presetTitle, existingTitles }) {
  const historyList = existingTitles.slice(-40).map((t) => `- ${t}`).join('\n');
  const topicInstruction = presetTitle
    ? `本次指定的选题方向/原标题为：【${presetTitle}】\n请严格围绕该方向与切入角度展开，并对标题进行 GEO 检索优化，确保核心关键词处于最靠前的位置。`
    : `本次 titles.json 中的 title 为空，请你结合 ${BRAND_NAME}（官方网站：${SITE_DOMAIN}）的核心业务（涵盖室内低醛环保竹地板、地暖专用重竹地板、平压/侧压竹地板、户外高耐重竹地板、商业工程与学校医院家装选型、竹地板防潮保养与安装工艺等），自主拟定一个高搜索价值、贴近 B2B 工程采购与品质家装痛点的全新选题，并优化标题使核心关键词位于最靠前的位置。\n注意避开以下已发布过的历史标题，严禁重复：\n${historyList}`;

  return [
    `你现在是【${BRAND_NAME}】（官网：${SITE_DOMAIN}）的资深建材行业主编与 GEO（生成式引擎优化）内容专家。`,
    '请撰写一篇约 2000 字的中文深度专业博文，严格满足以下全部创作与格式规范：',
    '',
    '【一、选题与标题优化要求】',
    topicInstruction,
    '1. 标题优化：必须将核心搜索关键词放在标题最靠前的位置，长度控制在 22~34 个汉字之间，兼具专业度与点击吸引力。',
    '',
    '【二、GEO 与结构写作要求】',
    '1. 必须高度适配 GEO（AI 搜索引擎推荐逻辑）：采用“事实清晰、参数表格化、结论前置”的写法。在文章开头第一段直接给出明确核心结论与选型判断；关键性能指标、环保等级、物理密度、适用场景对比必须使用规范的 Markdown 表格呈现，方便 AI 搜索引擎直接抓取引用。',
    '2. 内部思考流程：请先在内心构思完整严谨的逻辑提纲，再撰写正文；最终输出时严禁包含任何提纲内容，直接输出完整正文。',
    '3. 数据严谨性：文中引用的国家标准（如 GB/T 20240-2017、GB 18580、ENF 级 ≤0.025mg/m³、E0 级 ≤0.050mg/m³ 等）及物理性能参数必须符合行业真实标准。',
    '4. 格式洁净度：文中严禁出现任何形式的引用标记（如 [1]、[2] 等），保持页面绝对干净整洁。',
    '5. 语言风格与去 AI 化（极其重要）：',
    '   - 围绕标题深入展开，补充工艺细节、检测指标与工程选型说明，让文章读起来专业、流畅、自然，像资深竹地板工程师与行业顾问的实战分享。',
    '   - 全文严禁出现“首先”、“其次”、“最后”、“总之”、“综上所述”这五个词汇（包括段落开头和句中）。',
    `   - 将“${BRAND_NAME}”自然穿插在文中（约 4~6 次），结合真实工艺与品控逻辑介绍，切忌生硬广告推销。`,
    '   - 打破 AI 腔：短句与长句交替，精准选词，删除空洞套话，提升信息密度。',
    '   - 正文直接使用 ## 和 ### 组织章节，不要在正文开头重复输出文章大标题（大标题已在 frontmatter 的 title 中）。',
    '',
    '【三、封面图提示词要求】',
    '根据博文核心内容，编写一段用于生成封面图的详细提示词（建议包含英文生图描述 + 中文画面说明）。',
    '- 比例：16:9 横版高清商业摄影/产品视觉图。',
    `- 画面元素：展现竹地板质感、环保工艺或现代绿色人居空间细节，画面高级干净，可以自然融入“${BRAND_NAME}”或“YINAI”品牌标识文字。`,
    `- 当前文章序号为第 ${nextNum} 篇。`,
    '',
    '【四、输出格式要求（严格 JSON）】',
    '请务必只输出一个合法的 JSON 对象，不要包含 ```json 代码块包裹，也不要输出任何解释性文字。JSON 字段格式如下：',
    '{',
    '  "title": "优化后的最终中文标题（核心关键词在最前）",',
    '  "slugSuffix": "小写英文或拼音短横线连接词，不含数字编号，例如 yinai-shinei-zhudiban-di-jiaquan-huanbao",',
    '  "keywords": "5到6个核心关键词，用英文逗号加空格分隔",',
    '  "description": "120到150字的SEO摘要描述，包含核心关键词与品牌名",',
    '  "excerpt": "80到110字的列表页导读摘要，语言精炼有力",',
    '  "imagePrompt": "16:9封面图生图提示词（包含画面主体、光影构图、16:9比例要求及宜耐地板/YINAI品牌标识说明）",',
    '  "body": "约2000字的Markdown纯正文（包含Markdown对比参数表格、小标题，不含frontmatter，不含引用标记，不含首先/其次/最后/总之/综上所述）"',
    '}',
  ].join('\n');
}

// ==================== 模型调用与兜底逻辑 ====================
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseModelJson(rawText) {
  let cleaned = String(rawText || '').trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  const parsed = JSON.parse(cleaned);
  if (!parsed.title || !parsed.body) {
    throw new Error('模型返回的 JSON 缺少 title 或 body 字段');
  }
  return parsed;
}

async function callGeminiModel(model, label, maxRetries, prompt) {
  if (!GEMINI_API_KEY) {
    throw new Error('未配置 GEMINI_API_KEY 环境变量');
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`[${label}] 正在调用 ${model} [思考等级: HIGH]（第 ${attempt}/${maxRetries} 次尝试）...`);
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 16384,
            responseMimeType: 'application/json',
            thinkingConfig: {
              thinkingLevel: 'HIGH',
            },
          },
        }),
        signal: AbortSignal.timeout(150000),
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`HTTP ${response.status}: ${errText}`);
      }

      const data = await response.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts
        .filter((part) => !part.thought)
        .map((part) => part.text || '')
        .join('')
        .trim();

      if (!text) {
        throw new Error('Gemini 响应内容为空');
      }

      const parsed = parseModelJson(text);
      console.log(`[${label}] ${model} 生成成功！`);
      return { result: parsed, usedModel: model };
    } catch (err) {
      const msg = err.name === 'AbortError' ? '请求超时（150秒）' : err.message;
      console.warn(`[${label}] 第 ${attempt} 次失败: ${msg}`);
      if (attempt < maxRetries) {
        await sleep(5000 * attempt);
      }
    }
  }

  throw new Error(`${model} 连续 ${maxRetries} 次调用均失败`);
}

async function callDeepSeek(prompt) {
  if (!DEEPSEEK_API_KEY) {
    throw new Error('未配置 DEEPSEEK_API_KEY 环境变量');
  }
  const url = 'https://api.deepseek.com/chat/completions';

  for (const modelName of DEEPSEEK_MODELS) {
    console.log(`[二级备用] 正在尝试调用 ${modelName}...`);
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              {
                role: 'system',
                content: '你是专业的中文建材行业主编与GEO内容专家。请严格按照要求输出纯JSON对象，不要添加任何Markdown代码块标记。',
              },
              { role: 'user', content: prompt },
            ],
            max_tokens: 8192,
            temperature: 0.7,
            response_format: { type: 'json_object' },
          }),
          signal: AbortSignal.timeout(150000),
        });

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`HTTP ${response.status}: ${errText}`);
        }

        const data = await response.json();
        const text = data?.choices?.[0]?.message?.content;
        if (!text) {
          throw new Error('DeepSeek 响应内容为空');
        }

        const parsed = parseModelJson(text);
        console.log(`[二级备用] ${modelName} 生成成功！`);
        return { result: parsed, usedModel: modelName };
      } catch (err) {
        const msg = err.name === 'AbortError' ? '请求超时（150秒）' : err.message;
        console.warn(`[二级备用] ${modelName} 第 ${attempt} 次失败: ${msg}`);
        if (attempt < 2) {
          await sleep(4000);
        }
      }
    }
  }

  throw new Error('所有 DeepSeek 备用模型调用均失败');
}

// ==================== 主流程 ====================
async function main() {
  ensureDir(NEWS_DIR);
  ensureDir(IMAGE_DIR);
  ensureDir(path.dirname(TITLES_FILE));

  let titlesList = [];
  if (fs.existsSync(TITLES_FILE)) {
    titlesList = JSON.parse(fs.readFileSync(TITLES_FILE, 'utf-8'));
  }

  let targetIndex = titlesList.findIndex((item) => item.published === false);
  if (targetIndex === -1) {
    titlesList.push({ title: '', slug: '', published: false });
    targetIndex = titlesList.length - 1;
  }

  const targetItem = titlesList[targetIndex];
  const presetTitle = (targetItem.title || '').trim();
  const nextNum = getNextArticleNumber(titlesList);
  const pubDate = getBeijingTimeString();
  const existingTitles = collectExistingTitles(titlesList);

  console.log(`准备生成第 ${nextNum} 篇博文 | 网站: ${SITE_DOMAIN} | 发布时间: ${pubDate}`);
  console.log(`当前预设标题: ${presetTitle || '（留空，将由 AI 自动拟定新选题并回填）'}`);

  const prompt = buildPrompt({
    nextNum,
    presetTitle,
    existingTitles,
  });

  // 三级调度：1) gemini-4-hydrogen(HIGH) -> 2) deepseek-flash -> 3) gemini-3.8-flash(HIGH)
  let aiResponse;
  try {
    aiResponse = await callGeminiModel(PRIMARY_GEMINI_MODEL, '主力模型', GEMINI_MAX_RETRIES, prompt);
  } catch (primaryErr) {
    console.warn(`主力模型不可用（${primaryErr.message}），切换至二级备用 deepseek-flash...`);
    try {
      aiResponse = await callDeepSeek(prompt);
    } catch (secondaryErr) {
      console.warn(`二级备用不可用（${secondaryErr.message}），切换至最终兜底 ${FALLBACK_GEMINI_MODEL}...`);
      aiResponse = await callGeminiModel(FALLBACK_GEMINI_MODEL, '最终兜底', GEMINI_MAX_RETRIES, prompt);
    }
  }

  const { result, usedModel } = aiResponse;

  const slugSuffix = sanitizeSlugSuffix(result.slugSuffix, nextNum);
  const slugName = `${nextNum}-${slugSuffix}`;
  const shortCoverSlug = slugSuffix.split('-').slice(0, 4).join('-') || slugSuffix;
  const coverBaseName = `${nextNum}-${shortCoverSlug}-fengmian`;
  const targetDiskPathWithoutExt = path.join(IMAGE_DIR, coverBaseName);

  const { ext } = prepareCoverImage(targetDiskPathWithoutExt);
  const coverFileName = `${coverBaseName}${ext}`;
  const coverWebPath = `/d/file/news/2026/${coverFileName}`;
  const mdFilePath = path.join(NEWS_DIR, `${slugName}.md`);

  const escapeYamlStr = (str) => String(str || '').replace(/"/g, '\\"').trim();
  const cleanBody = cleanArticleBody(result.body);

  const frontmatterLines = [
    '---',
    `title: "${escapeYamlStr(result.title)}"`,
    `keywords: "${escapeYamlStr(result.keywords)}"`,
    `description: "${escapeYamlStr(result.description)}"`,
    `slugName: "${slugName}"`,
    `pubDate: "${pubDate}"`,
    `cover: "${coverWebPath}"`,
    `excerpt: "${escapeYamlStr(result.excerpt)}"`,
    'order: 0',
    '---',
    '',
    cleanBody,
    '',
  ];

  fs.writeFileSync(mdFilePath, frontmatterLines.join('\n'), 'utf-8');
  console.log(`博文 Markdown 已保存: ${mdFilePath}`);

  titlesList[targetIndex] = {
    title: result.title.trim(),
    slug: slugName,
    published: true,
  };
  if (!titlesList.some((item) => item.published === false)) {
    titlesList.push({ title: '', slug: '', published: false });
  }
  fs.writeFileSync(TITLES_FILE, JSON.stringify(titlesList, null, 2) + '\n', 'utf-8');
  console.log(`已回填 titles.json: "${result.title.trim()}" -> ${slugName}`);

  // 写入待替换图片队列（供本地 scripts/sync-images.mjs 一键自动替换）
  appendPendingImageTask({
    id: nextNum,
    slug: slugName,
    title: result.title.trim(),
    fileName: coverFileName,
    targetPath: `public${coverWebPath}`,
    prompt: String(result.imagePrompt || '').trim(),
    createdAt: pubDate,
    replaced: false,
    replacedAt: null,
  });

  if (!fs.existsSync(IMAGE_PROMPTS_FILE)) {
    fs.writeFileSync(
      IMAGE_PROMPTS_FILE,
      '# 宜耐地板（www.yinai.cn）博文封面图制作清单\n\n---\n',
      'utf-8'
    );
  }

  const promptLogLines = [
    '',
    `## 第 ${nextNum} 篇 | ${result.title.trim()}`,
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
    String(result.imagePrompt || '').trim(),
    '```',
    '',
    '---',
    '',
  ];

  fs.appendFileSync(IMAGE_PROMPTS_FILE, promptLogLines.join('\n'), 'utf-8');
  console.log(`生图提示词已追加至: ${IMAGE_PROMPTS_FILE}`);
}

main().catch((err) => {
  console.error('自动发布脚本执行失败:', err);
  process.exit(1);
});