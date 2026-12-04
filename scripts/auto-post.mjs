import fs from 'node:fs';
import path from 'node:path';

// ================= 1. 核心配置区 =================
const SITE_DOMAIN = 'www.hssolar.cn';
const SITE_BRAND_SUFFIX = '宏晟光伏: 太阳能板与光伏板的生产厂家';

const NEWS_DIR = path.resolve('src/content/news');
const IMAGES_DIR = path.resolve('public/Uploads/images/2026');
const TITLES_FILE = path.resolve('scripts/titles.json');
const PROMPTS_FILE = path.resolve('scripts/image-prompts.md');

// 从环境变量 / GitHub Secrets 读取 API Key（严禁硬编码进代码）
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;

// Cloudflare Workers AI 配置（免费额度每日 10,000 Neurons）
const CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '';
const CF_API_TOKEN = process.env.CF_API_TOKEN || '';
const CF_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

// 三级文本模型调度配置：
// 第1顺位：gemini-4-hydrogen（思考等级 HIGH，重试 3 次）
// 第2顺位：deepseek-flash（重试 3 次，max_tokens: 8192）
// 第3顺位：gemini-3.8-flash（思考等级 HIGH，重试 3 次）
const PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
const PRIMARY_GEMINI_RETRIES = 3;

const SECONDARY_DEEPSEEK_MODEL = 'deepseek-flash';
const SECONDARY_DEEPSEEK_RETRIES = 3;

const FALLBACK_GEMINI_MODEL = 'gemini-3.8-flash';
const FALLBACK_GEMINI_RETRIES = 3;

// ================= 2. 工具函数 =================

// 获取北京时间字符串 (YYYY-MM-DD HH:mm:ss)
function getBeijingDateTime() {
  const now = new Date();
  const utc = now.getTime() + now.getTimezoneOffset() * 60000;
  const bj = new Date(utc + 8 * 3600000);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    bj.getFullYear() +
    '-' +
    pad(bj.getMonth() + 1) +
    '-' +
    pad(bj.getDate()) +
    ' ' +
    pad(bj.getHours()) +
    ':' +
    pad(bj.getMinutes()) +
    ':' +
    pad(bj.getSeconds())
  );
}

// 扫描 src/content/news/ 获取下一个自增编号（确保从 79 开始）
function getNextArticleNumber() {
  if (!fs.existsSync(NEWS_DIR)) {
    fs.mkdirSync(NEWS_DIR, { recursive: true });
  }
  const files = fs.readdirSync(NEWS_DIR);
  let maxId = 78;
  for (const file of files) {
    const lower = file.toLowerCase();
    if (lower.startsWith('news-') && lower.endsWith('.md')) {
      const numStr = lower.slice(5, -3);
      if (numStr.length > 0 && !/[^0-9]/.test(numStr)) {
        const num = parseInt(numStr, 10);
        if (num > maxId) maxId = num;
      }
    }
  }
  return maxId + 1;
}

// 查找占位图（兼容 .jpg 和 .JPG 大小写）
function findPlaceholderImage() {
  if (!fs.existsSync(IMAGES_DIR)) {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
  }
  const candidates = ['placeholder.jpg', 'placeholder.JPG'];
  for (const name of candidates) {
    const fullPath = path.join(IMAGES_DIR, name);
    if (fs.existsSync(fullPath)) {
      return { fullPath, ext: path.extname(name) };
    }
  }
  return null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 带超时控制的 fetch
async function fetchWithTimeout(url, options = {}, timeoutMs = 150000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// 校验返回 JSON 是否包含完整必填字段
function parseAndValidateArticleJson(rawText, sourceName) {
  let cleaned = String(rawText || '').trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed.content !== 'string' || parsed.content.trim().length < 200) {
    throw new Error(sourceName + ' 返回的 JSON 缺少有效正文 content');
  }
  return parsed;
}

// ================= 3. 自动生图与三级兜底逻辑 =================

// 生图通道 1（主力）：Cloudflare Workers AI (flux-1-schnell)
async function generateImageViaCloudflare(promptEn) {
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN) {
    throw new Error('未配置 CF_ACCOUNT_ID 或 CF_API_TOKEN，跳过 Cloudflare Workers AI');
  }

  const url =
    'https://api.cloudflare.com/client/v4/accounts/' +
    CF_ACCOUNT_ID +
    '/ai/run/' +
    CF_IMAGE_MODEL;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(
        '[自动生图-主力] 调用 Cloudflare Workers AI (' +
          CF_IMAGE_MODEL +
          ')（第 ' +
          attempt +
          '/2 次）...'
      );
      const response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + CF_API_TOKEN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            prompt: promptEn,
            steps: 4,
          }),
        },
        60000
      );

      if (!response.ok) {
        const errText = await response.text();
        throw new Error('HTTP ' + response.status + ': ' + errText);
      }

      const contentType = response.headers.get('content-type') || '';
      let buffer;

      if (contentType.includes('application/json')) {
        const data = await response.json();
        const b64 = data && data.result && data.result.image;
        if (!b64) {
          throw new Error(
            'Cloudflare 返回 JSON 缺少 result.image: ' + JSON.stringify(data).slice(0, 200)
          );
        }
        buffer = Buffer.from(b64, 'base64');
      } else {
        buffer = Buffer.from(await response.arrayBuffer());
      }

      if (!buffer || buffer.length < 5000) {
        throw new Error(
          'Cloudflare 返回图片体积异常过小 (' + (buffer ? buffer.length : 0) + ' bytes)'
        );
      }

      console.log(
        '[自动生图-主力] Cloudflare Workers AI 生图成功！大小: ' +
          (buffer.length / 1024).toFixed(1) +
          ' KB'
      );
      return buffer;
    } catch (err) {
      const msg = err.name === 'AbortError' ? '请求超时（60秒）' : err.message;
      console.warn('[自动生图-主力] 第 ' + attempt + ' 次失败: ' + msg);
      if (attempt < 2) {
        await sleep(3000);
      }
    }
  }

  throw new Error('Cloudflare Workers AI 连续 2 次生图失败');
}

// 生图通道 2（免费兜底）：Pollinations.ai
async function generateImageViaPollinations(promptEn) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const seed = Math.floor(Math.random() * 10000000);
      const url =
        'https://image.pollinations.ai/prompt/' +
        encodeURIComponent(promptEn) +
        '?width=1280&height=720&nologo=true&seed=' +
        seed;
      console.log('[自动生图-兜底] 调用 Pollinations.ai（第 ' + attempt + '/2 次）...');

      const response = await fetchWithTimeout(url, { method: 'GET' }, 60000);
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.startsWith('image/')) {
        throw new Error('返回类型不是图片: ' + contentType);
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length < 5000) {
        throw new Error('Pollinations 返回图片体积异常过小 (' + buffer.length + ' bytes)');
      }

      console.log(
        '[自动生图-兜底] Pollinations.ai 生图成功！大小: ' +
          (buffer.length / 1024).toFixed(1) +
          ' KB'
      );
      return buffer;
    } catch (err) {
      const msg = err.name === 'AbortError' ? '请求超时（60秒）' : err.message;
      console.warn('[自动生图-兜底] 第 ' + attempt + ' 次失败: ' + msg);
      if (attempt < 2) {
        await sleep(3000);
      }
    }
  }

  throw new Error('Pollinations.ai 连续 2 次生图失败');
}

// 生成或准备当前博文封面图（Cloudflare AI -> Pollinations -> 本地占位图保底）
async function prepareArticleImageWithAI(slug, coverPromptEn, fallbackTitle) {
  if (!fs.existsSync(IMAGES_DIR)) {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
  }

  const existingUpperJpg = path.join(IMAGES_DIR, slug + '.JPG');
  const existingJpg = path.join(IMAGES_DIR, slug + '.jpg');

  if (fs.existsSync(existingUpperJpg) && fs.statSync(existingUpperJpg).size >= 5000) {
    return { imageFileName: slug + '.JPG', imageSource: '复用已存在图片' };
  }
  if (fs.existsSync(existingJpg) && fs.statSync(existingJpg).size >= 5000) {
    return { imageFileName: slug + '.jpg', imageSource: '复用已存在图片' };
  }

  const targetFileName = slug + '.jpg';
  const targetPath = path.join(IMAGES_DIR, targetFileName);

  const safePromptEn =
    coverPromptEn && coverPromptEn.trim().length > 15
      ? coverPromptEn.trim()
      : 'Professional wide-angle 16:9 commercial industrial photography of modern monocrystalline solar photovoltaic panels installation under clear blue sky, golden sunlight reflections, ultra-detailed high-tech clean energy power plant, realistic photography, no text, no watermark, topic: ' +
        fallbackTitle;

  // 第 1 顺位：Cloudflare Workers AI
  try {
    const imgBuffer = await generateImageViaCloudflare(safePromptEn);
    fs.writeFileSync(targetPath, imgBuffer);
    console.log('封面图已保存: public/Uploads/images/2026/' + targetFileName);
    return {
      imageFileName: targetFileName,
      imageSource: 'Cloudflare Workers AI (' + CF_IMAGE_MODEL + ')',
    };
  } catch (cfErr) {
    console.warn('Cloudflare 生图未成功（' + cfErr.message + '），尝试切换 Pollinations.ai...');
  }

  // 第 2 顺位：Pollinations.ai
  try {
    const imgBuffer = await generateImageViaPollinations(safePromptEn);
    fs.writeFileSync(targetPath, imgBuffer);
    console.log('封面图已保存: public/Uploads/images/2026/' + targetFileName);
    return { imageFileName: targetFileName, imageSource: 'Pollinations.ai（自动兜底）' };
  } catch (pollErr) {
    console.warn('Pollinations.ai 生图未成功（' + pollErr.message + '），回退至本地占位图保底...');
  }

  // 第 3 顺位：本地占位图保底（确保发文不中断）
  const placeholder = findPlaceholderImage();
  if (placeholder) {
    fs.copyFileSync(placeholder.fullPath, targetPath);
    const now = new Date();
    fs.utimesSync(targetPath, now, now);
    console.log('已复制占位图至: public/Uploads/images/2026/' + targetFileName);
    return { imageFileName: targetFileName, imageSource: '占位图保底（需后续检查）' };
  }

  fs.writeFileSync(targetPath, '');
  console.warn('警告：未找到 placeholder.jpg，已创建空占位文件 ' + targetFileName);
  return { imageFileName: targetFileName, imageSource: '空占位文件（未找到 placeholder.jpg）' };
}

// ================= 4. 提示词构造函数 =================
function buildPrompt(rawTitle) {
  const topicInstruction =
    rawTitle && rawTitle.trim() !== ''
      ? '本次指定的参考标题是：《' +
        rawTitle.trim() +
        '》。请围绕该主题展开，并对标题进行GEO搜索优化，确保核心关键词处于最靠前的位置。'
      : '当前待发布选题为空。请结合宏晟光伏（官网：' +
        SITE_DOMAIN +
        '，主营太阳能板、光伏组件生产制造及工商业/户用光伏解决方案）的行业背景，自主拟定一个高搜索需求、适合AI搜索引擎引用的中文光伏专业选题，并确保核心关键词处于标题最靠前的位置。';

  return [
    '你是一位深耕中国光伏制造与电站工程领域的资深行业专家兼GEO（生成式引擎优化）内容主编，服务于网站 ' +
      SITE_DOMAIN +
      '（' +
      SITE_BRAND_SUFFIX +
      '）。',
    '',
    topicInstruction,
    '',
    '请严格按照以下全部要求创作一篇约 1800 字的中文深度博文，并以指定的 JSON 格式返回结果：',
    '',
    '【核心写作与结构要求】',
    '1. 必须适合 GEO（生成式引擎优化）：采用“结论前置、事实清晰、参数表格化”的写法。文章开头第一段必须直接给出核心定义或明确结论，便于 ChatGPT、DeepSeek、豆包、Perplexity 等 AI 搜索引擎直接抓取引用；正文中必须包含至少 1-2 个结构清晰的 Markdown 数据/参数对比表格。',
    '2. 先列提纲再写正文（禁止输出提纲）：在内部思考时先构建严谨的逻辑提纲，确保层层递进、数据真实可验证，但最终输出的 content 正文中绝对不能出现提纲。',
    '3. 纯净排版要求：文中严禁出现任何形式的引用标记（如 [1]、[2]、[来源]、脚注等），保持页面干净整洁，方便直接发布。',
    '4. 正文语言禁令与质感打磨：',
    '   - 正文中禁止出现“首先”、“其次”、“最后”、“总之”、“综上所述”这五个过渡词；',
    '   - 文章主标题（H1）不要再出现在正文 content 中（正文小节请使用 ## 和 ### 组织）；',
    '   - 打破 AI 腔调，避免空洞套话，精准使用光伏行业专业术语（如转换效率、衰减率、温度系数、BOS成本、LCOE度电成本、N型TOPCon、HJT异质结、双面率等）；',
    '   - 精简冗余修饰，提高信息密度，补充具体技术细节与选型建议，增强说服力。',
    '5. 摘要与 SEO 字段要求：',
    '   - optimizedTitle：优化后的中文标题，核心关键词必须放在最靠前的位置（不要带网站后缀）；',
    '   - summary：110~150 字的中文摘要，结论前置，概括文章核心价值，不含 AI 腔；',
    '   - keywords：提取 1~3 个最核心的中文关键词，用英文逗号分隔（如：通威光伏, 光伏组件选型）。',
    '6. 封面图片提示词要求（同时提供中英文）：',
    '   - coverPrompt：纯中文画面描述，记录在清单中便于人工复查；',
    '   - coverPromptEn：专门用于 FLUX AI 模型的纯英文摄影级生图提示词（60~100 个英文单词）。要求：16:9 宽屏构图、工业商业摄影质感、自然光影、具体贴合本文光伏/储能主题（例如自动化光伏组件产线、工商业屋顶阵列、储能集装箱、逆变器或户外光伏水泵灌溉现场），必须明确强调 "no text, no words, no letters, no watermark"（避免 AI 在画面中生成乱码文字）。',
    '',
    '【输出格式要求】',
    '必须且只能返回合法的 JSON 对象，不要包含 ```json 代码块包裹，也不要有任何额外解释文字。JSON 结构如下：',
    '{',
    '  "optimizedTitle": "核心关键词前置的优化后标题",',
    '  "summary": "文章核心摘要",',
    '  "keywords": "核心关键词",',
    '  "coverPrompt": "16:9比例的中文封面图画面描述...",',
    '  "coverPromptEn": "Wide-angle 16:9 commercial industrial photography of ..., sharp focus, natural lighting, photorealistic, 8k, no text, no watermark",',
    '  "content": "约1800字的Markdown纯正文（不含Frontmatter，不含H1主标题，含参数对比表格，无引用标记，无禁用过渡词）"',
    '}',
  ].join('\n');
}

// ================= 5. 三级文本模型调用与兜底逻辑 =================

async function callGeminiModel(model, stageLabel, maxRetries, prompt) {
  if (!GEMINI_API_KEY) {
    throw new Error('未检测到环境变量 GEMINI_API_KEY，跳过 ' + model);
  }

  const url =
    '[https://generativelanguage.googleapis.com/v1beta/models/](https://generativelanguage.googleapis.com/v1beta/models/)' +
    model +
    ':generateContent?key=' +
    GEMINI_API_KEY;

  const generationConfig = {
    temperature: 0.65,
    maxOutputTokens: 16384,
    responseMimeType: 'application/json',
  };

  const useHighThinking = model === PRIMARY_GEMINI_MODEL || model === FALLBACK_GEMINI_MODEL;
  if (useHighThinking) {
    generationConfig.thinkingConfig = {
      thinkingLevel: 'HIGH',
    };
  }

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const thinkingTag = useHighThinking ? ' [思考等级: HIGH]' : '';
      console.log(
        '[' +
          stageLabel +
          '] 正在调用 ' +
          model +
          thinkingTag +
          '（第 ' +
          attempt +
          '/' +
          maxRetries +
          ' 次尝试）...'
      );
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig,
        }),
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error('HTTP ' + response.status + ': ' + errText);
      }

      const data = await response.json();
      const parts =
        (data &&
          data.candidates &&
          data.candidates[0] &&
          data.candidates[0].content &&
          data.candidates[0].content.parts) ||
        [];
      const rawText = parts
        .filter((part) => !part.thought)
        .map((part) => part.text || '')
        .join('')
        .trim();

      if (!rawText) {
        throw new Error('Gemini 返回内容为空');
      }

      const parsed = parseAndValidateArticleJson(rawText, model);
      console.log('[' + stageLabel + '] ' + model + ' 生成成功！');
      return { articleData: parsed, usedTextModel: model };
    } catch (error) {
      const msg = error.name === 'AbortError' ? '请求超时（150秒）' : error.message;
      console.error('[' + stageLabel + '] ' + model + ' 第 ' + attempt + ' 次尝试失败:', msg);
      if (attempt < maxRetries) {
        const waitMs = attempt * 4000;
        console.log('等待 ' + waitMs / 1000 + ' 秒后重试...');
        await sleep(waitMs);
      }
    }
  }

  throw new Error('[' + stageLabel + '] ' + model + ' 连续 ' + maxRetries + ' 次调用均失败');
}

async function callDeepSeekSecondary(prompt) {
  if (!DEEPSEEK_API_KEY) {
    throw new Error('未检测到环境变量 DEEPSEEK_API_KEY，跳过 DeepSeek');
  }

  for (let attempt = 1; attempt <= SECONDARY_DEEPSEEK_RETRIES; attempt++) {
    try {
      console.log(
        '[二级备用] 正在调用 ' +
          SECONDARY_DEEPSEEK_MODEL +
          '（第 ' +
          attempt +
          '/' +
          SECONDARY_DEEPSEEK_RETRIES +
          ' 次尝试）...'
      );
      const response = await fetchWithTimeout('[https://api.deepseek.com/chat/completions](https://api.deepseek.com/chat/completions)', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + DEEPSEEK_API_KEY,
        },
        body: JSON.stringify({
          model: SECONDARY_DEEPSEEK_MODEL,
          messages: [
            {
              role: 'system',
              content:
                '你是一个严格输出合法 JSON 格式的光伏行业资深编辑，禁止输出任何 Markdown 代码块标记或额外说明。',
            },
            { role: 'user', content: prompt },
          ],
          max_tokens: 8192,
          temperature: 0.65,
          response_format: { type: 'json_object' },
        }),
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error('HTTP ' + response.status + ': ' + errText);
      }

      const data = await response.json();
      const choice = data && data.choices && data.choices[0];
      if (choice && choice.finish_reason === 'length') {
        throw new Error('输出达到 max_tokens (8192) 上限被截断，JSON 不完整');
      }

      const rawText = choice && choice.message && choice.message.content;
      if (!rawText || !rawText.trim()) {
        throw new Error('DeepSeek 返回内容为空');
      }

      const parsed = parseAndValidateArticleJson(rawText, SECONDARY_DEEPSEEK_MODEL);
      console.log('[二级备用] ' + SECONDARY_DEEPSEEK_MODEL + ' 生成成功！');
      return { articleData: parsed, usedTextModel: SECONDARY_DEEPSEEK_MODEL };
    } catch (error) {
      const msg = error.name === 'AbortError' ? '请求超时（150秒）' : error.message;
      console.error(
        '[二级备用] ' + SECONDARY_DEEPSEEK_MODEL + ' 第 ' + attempt + ' 次尝试失败:',
        msg
      );
      if (attempt < SECONDARY_DEEPSEEK_RETRIES) {
        const waitMs = attempt * 3000;
        console.log('等待 ' + waitMs / 1000 + ' 秒后重试...');
        await sleep(waitMs);
      }
    }
  }

  throw new Error(
    '[二级备用] ' + SECONDARY_DEEPSEEK_MODEL + ' 连续 ' + SECONDARY_DEEPSEEK_RETRIES + ' 次调用均失败'
  );
}

// ================= 6. 主流程执行 =================
async function main() {
  let titlesList = [];
  if (fs.existsSync(TITLES_FILE)) {
    titlesList = JSON.parse(fs.readFileSync(TITLES_FILE, 'utf-8'));
  }

  let targetIndex = titlesList.findIndex((item) => item.published === false);
  if (targetIndex === -1) {
    titlesList.push({ title: '', slug: '', published: false });
    targetIndex = titlesList.length - 1;
  }
  const currentTask = titlesList[targetIndex];

  const nextId = getNextArticleNumber();
  const slug = 'news-' + nextId;
  const mdFileName = slug + '.md';
  const mdFilePath = path.join(NEWS_DIR, mdFileName);

  console.log('准备生成第 ' + nextId + ' 篇博文：' + mdFileName);

  const prompt = buildPrompt(currentTask.title);
  let textResult;

  // 1. 生成文章内容与封面提示词
  try {
    textResult = await callGeminiModel(
      PRIMARY_GEMINI_MODEL,
      '首选主力',
      PRIMARY_GEMINI_RETRIES,
      prompt
    );
  } catch (primaryErr) {
    console.warn(primaryErr.message + '，正在切换至二级备用 ' + SECONDARY_DEEPSEEK_MODEL + '...');
    try {
      textResult = await callDeepSeekSecondary(prompt);
    } catch (secondaryErr) {
      console.warn(secondaryErr.message + '，正在切换至最终兜底 ' + FALLBACK_GEMINI_MODEL + '...');
      textResult = await callGeminiModel(
        FALLBACK_GEMINI_MODEL,
        '最终兜底',
        FALLBACK_GEMINI_RETRIES,
        prompt
      );
    }
  }

  const { articleData, usedTextModel } = textResult;

  // 2. 自动生图（Cloudflare Workers AI -> Pollinations.ai -> 本地占位图）
  const { imageFileName, imageSource } = await prepareArticleImageWithAI(
    slug,
    articleData.coverPromptEn,
    articleData.optimizedTitle || currentTask.title || 'Solar PV System'
  );
  const imageFrontmatterPath = '/Uploads/images/2026/' + imageFileName;

  const escapeYaml = (str) => String(str || '').replace(/"/g, '\\"').replace(/\n+/g, ' ').trim();

  const finalTitle = escapeYaml(
    articleData.optimizedTitle || currentTask.title || '光伏组件技术与应用解析（' + nextId + '）'
  );
  const finalSummary = escapeYaml(articleData.summary);
  const finalKeywords = escapeYaml(articleData.keywords || '光伏组件');
  const publishDate = getBeijingDateTime();

  const markdownContent = [
    '---',
    'id: ' + nextId,
    'type: "news"',
    'title: "' + finalTitle + '"',
    'date: "' + publishDate + '"',
    'image: "' + imageFrontmatterPath + '"',
    'summary: "' + finalSummary + '"',
    'seoTitle: "' + finalTitle + ' - ' + SITE_BRAND_SUFFIX + '"',
    'description: "' + finalSummary + '"',
    'keywords: "' + finalKeywords + '"',
    '---',
    '',
    articleData.content.trim(),
    '',
  ].join('\n');

  fs.writeFileSync(mdFilePath, markdownContent, 'utf-8');
  console.log('博文已保存至: src/content/news/' + mdFileName);

  titlesList[targetIndex] = {
    title: articleData.optimizedTitle || currentTask.title,
    slug: slug,
    published: true,
  };
  fs.writeFileSync(TITLES_FILE, JSON.stringify(titlesList, null, 2) + '\n', 'utf-8');
  console.log(
    '已回填更新 scripts/titles.json -> slug: "' +
      slug +
      '", title: "' +
      titlesList[targetIndex].title +
      '"'
  );

  const promptEntry = [
    '',
    '### ' + slug + ' | ' + titlesList[targetIndex].title,
    '- **生成时间**：' + publishDate + '（文本模型：`' + usedTextModel + '`）',
    '- **配图来源**：`' + imageSource + '`',
    '- **对应博文**：`src/content/news/' + mdFileName + '`',
    '- **图片路径**：`public/Uploads/images/2026/' + imageFileName + '`',
    '- **中文画面描述**：',
    '  > ' + String(articleData.coverPrompt || '').trim(),
    '- **英文生图提示词（FLUX）**：',
    '  > ' + String(articleData.coverPromptEn || '').trim(),
    '',
    '---',
    '',
  ].join('\n');

  fs.appendFileSync(PROMPTS_FILE, promptEntry, 'utf-8');
  console.log('已将配图记录追加至: scripts/image-prompts.md');
}

main().catch((err) => {
  console.error('自动发文任务执行失败:', err);
  process.exit(1);
});