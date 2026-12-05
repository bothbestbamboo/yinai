import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT_DIR = process.cwd();
const NEWS_DIR = path.join(ROOT_DIR, 'src', 'content', 'news');
const PENDING_FILE = path.join(ROOT_DIR, 'scripts', 'pending-images.json');
const INBOX_DIR = path.resolve(process.env.INBOX_DIR || path.join(ROOT_DIR, 'gemini-inbox'));
const DONE_DIR = path.join(INBOX_DIR, 'done');
const TODO_PROMPTS_FILE = path.join(INBOX_DIR, 'TODO-prompts.txt');

const rawArgs = process.argv.slice(2);
const argSet = new Set(rawArgs);
const NO_PULL = argSet.has('--no-pull');
const NO_PUSH = argSet.has('--no-push');
const DRY_RUN = argSet.has('--dry-run');
const FORCE = argSet.has('--force');

// 支持的图片后缀（已加入 Windows 常见的 .jfif）
const IMAGE_EXT_REGEX = /\.(jpg|jpeg|jfif|png|webp)$/i;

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
  return `${bj.getFullYear()}-${pad(bj.getMonth() + 1)}-${pad(bj.getDate())} ${pad(bj.getHours())}:${pad(bj.getMinutes())}:${pad(bj.getSeconds())}`;
}

function runGit(gitArgs, { allowFail = false } = {}) {
  try {
    return execFileSync('git', gitArgs, {
      cwd: ROOT_DIR,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (allowFail) return null;
    const stderr = err.stderr ? String(err.stderr).trim() : err.message;
    throw new Error(`git ${gitArgs.join(' ')} 失败: ${stderr}`);
  }
}

// 解析 --range=98-104 或 --ids=98,99,101
function parseTargetIdsFromArgs() {
  const ids = new Set();

  for (const arg of rawArgs) {
    if (arg.startsWith('--range=')) {
      const val = arg.slice('--range='.length).trim();
      const match = val.match(/^(\d+)-(\d+)$/);
      if (!match) {
        throw new Error(`--range 参数格式错误: "${val}"，正确示例: --range=98-104`);
      }
      const start = parseInt(match[1], 10);
      const end = parseInt(match[2], 10);
      const min = Math.min(start, end);
      const max = Math.max(start, end);
      for (let i = min; i <= max; i++) {
        ids.add(i);
      }
    } else if (arg.startsWith('--ids=')) {
      const val = arg.slice('--ids='.length).trim();
      for (const part of val.split(',')) {
        const num = parseInt(part.trim(), 10);
        if (!Number.isNaN(num)) ids.add(num);
      }
    }
  }

  return ids.size > 0 ? Array.from(ids).sort((a, b) => a - b) : null;
}

// 直接从 src/content/news/*.md 读取指定编号文章的真实封面路径与标题
function loadTasksFromMarkdownByIds(targetIds) {
  if (!fs.existsSync(NEWS_DIR)) {
    throw new Error(`未找到博文目录: ${NEWS_DIR}`);
  }

  const idSet = new Set(targetIds);
  const mdFiles = fs.readdirSync(NEWS_DIR).filter((f) => f.endsWith('.md'));
  const foundMap = new Map();

  for (const file of mdFiles) {
    const numMatch = file.match(/^(\d+)-/);
    if (!numMatch) continue;
    const id = parseInt(numMatch[1], 10);
    if (!idSet.has(id)) continue;

    const content = fs.readFileSync(path.join(NEWS_DIR, file), 'utf-8');
    const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fmMatch) continue;
    const fm = fmMatch[1];

    const titleMatch = fm.match(/^title:\s*["']?(.+?)["']?\s*$/m);
    const coverMatch = fm.match(/^cover:\s*["']?(.+?)["']?\s*$/m);
    const slugMatch = fm.match(/^slugName:\s*["']?(.+?)["']?\s*$/m);

    if (!coverMatch) {
      console.warn(`警告：文章 #${id} (${file}) 缺少 cover 字段，已跳过。`);
      continue;
    }

    const coverWebPath = coverMatch[1].trim();
    const targetPath = coverWebPath.startsWith('/')
      ? `public${coverWebPath}`
      : coverWebPath;

    foundMap.set(id, {
      id,
      slug: slugMatch ? slugMatch[1].trim() : file.replace(/\.md$/i, ''),
      title: titleMatch ? titleMatch[1].trim() : file,
      fileName: path.basename(targetPath),
      targetPath,
      prompt: '',
      replaced: false,
    });
  }

  const missingIds = targetIds.filter((id) => !foundMap.has(id));
  if (missingIds.length > 0) {
    console.warn(`提示：src/content/news/ 中未找到以下编号的文章: ${missingIds.join(', ')}`);
  }

  return targetIds.map((id) => foundMap.get(id)).filter(Boolean);
}

async function loadSharpIfAvailable() {
  try {
    const mod = await import('sharp');
    return mod.default || mod;
  } catch {
    return null;
  }
}

function writeTodoPromptsFile(pendingTasks) {
  ensureDir(INBOX_DIR);
  if (pendingTasks.length === 0) {
    fs.writeFileSync(
      TODO_PROMPTS_FILE,
      `全部封面图均已替换完成！（更新时间：${getBeijingTimeString()}）\n`,
      'utf-8'
    );
    return;
  }

  const lines = [
    `=== 宜耐地板（www.yinai.cn）待制作封面图清单（共 ${pendingTasks.length} 张）===`,
    `更新时间：${getBeijingTimeString()}`,
    '使用说明：按下面 1、2、3 顺序在 Gemini 生图后，全部下载保存到本文件夹（gemini-inbox）即可，无需重命名（支持 .jfif / .jpg / .png / .webp）。',
    '（如果你想乱序下载，只要把图片改名为“文章编号.jfif”，例如 98.jfif，脚本会自动按编号精准匹配）',
    '====================================================================',
    '',
  ];

  pendingTasks.forEach((task, idx) => {
    lines.push(`【第 ${idx + 1} 张 | 文章编号 #${task.id}】${task.title}`);
    lines.push(`目标文件：${task.targetPath}`);
    lines.push('提示词：');
    lines.push(task.prompt || '（请在 scripts/image-prompts.md 查看该篇提示词）');
    lines.push('');
    lines.push('--------------------------------------------------------------------');
    lines.push('');
  });

  fs.writeFileSync(TODO_PROMPTS_FILE, lines.join('\n'), 'utf-8');
}

function listInboxImages() {
  ensureDir(INBOX_DIR);
  const entries = fs.readdirSync(INBOX_DIR, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && IMAGE_EXT_REGEX.test(entry.name))
    .map((entry) => {
      const fullPath = path.join(INBOX_DIR, entry.name);
      const stat = fs.statSync(fullPath);
      return {
        name: entry.name,
        fullPath,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      };
    })
    // 按下载/修改时间从早到晚排序
    .sort((a, b) => a.mtimeMs - b.mtimeMs);
}

function moveFileToDone(srcPath, fileName) {
  ensureDir(DONE_DIR);
  let destPath = path.join(DONE_DIR, fileName);
  if (fs.existsSync(destPath)) {
    const ext = path.extname(fileName);
    const base = path.basename(fileName, ext);
    destPath = path.join(DONE_DIR, `${base}-${Date.now()}${ext}`);
  }
  fs.renameSync(srcPath, destPath);
}

async function replaceCoverFile(srcPath, targetAbsPath, sharpLib) {
  ensureDir(path.dirname(targetAbsPath));
  const targetExt = path.extname(targetAbsPath).toLowerCase();

  if (sharpLib) {
    let pipeline = sharpLib(srcPath).resize({ width: 1600, withoutEnlargement: true });
    if (targetExt === '.jpg' || targetExt === '.jpeg') {
      pipeline = pipeline.jpeg({ quality: 85, mozjpeg: true });
    } else if (targetExt === '.webp') {
      pipeline = pipeline.webp({ quality: 85 });
    } else if (targetExt === '.png') {
      pipeline = pipeline.png({ compressionLevel: 8 });
    }
    await pipeline.toFile(targetAbsPath);
  } else {
    // .jfif 本身就是标准 JPEG 二进制流，直接复制写入 .jpg 即为标准 JPG 图片
    fs.copyFileSync(srcPath, targetAbsPath);
  }

  const now = new Date();
  fs.utimesSync(targetAbsPath, now, now);
}

async function main() {
  ensureDir(INBOX_DIR);
  ensureDir(DONE_DIR);

  // 1. 拉取远程最新代码（如果本地有未提交修改则自动跳过，避免报错中断）
  if (!NO_PULL) {
    const dirty = runGit(['status', '--porcelain'], { allowFail: true });
    if (dirty) {
      console.log('检测到本地有未提交修改，自动跳过 git pull，直接使用当前本地文章列表。');
    } else {
      console.log('正在拉取远程最新代码 (git pull --rebase)...');
      runGit(['pull', '--rebase', 'origin', 'main'], { allowFail: true }) ??
        runGit(['pull', '--rebase', 'origin', 'master'], { allowFail: true });
    }
  }

  // 2. 确定目标文章队列：支持 --range=98-104 / --ids=...，否则走日常 pending-images.json
  const explicitIds = parseTargetIdsFromArgs();
  let allPendingFileTasks = [];
  if (fs.existsSync(PENDING_FILE)) {
    try {
      allPendingFileTasks = JSON.parse(fs.readFileSync(PENDING_FILE, 'utf-8'));
    } catch {
      allPendingFileTasks = [];
    }
  }

  let activeTasks = [];
  if (explicitIds) {
    console.log(`\n【手动批量重换模式】目标文章编号: ${explicitIds.join(', ')}`);
    activeTasks = loadTasksFromMarkdownByIds(explicitIds);
  } else {
    if (!fs.existsSync(PENDING_FILE)) {
      console.log('未找到 scripts/pending-images.json。如需批量重换历史文章，请使用例如：node scripts/sync-images.mjs --range=98-104');
      return;
    }
    activeTasks = allPendingFileTasks.filter((item) => !item.replaced);
    writeTodoPromptsFile(activeTasks);
  }

  if (activeTasks.length === 0) {
    console.log('没有找到需要替换封面图的目标文章。');
    return;
  }

  const inboxImages = listInboxImages();
  if (inboxImages.length === 0) {
    console.log(`\n当前共有 ${activeTasks.length} 篇文章等待换图：`);
    activeTasks.forEach((t, idx) => {
      console.log(`  ${idx + 1}. [#${t.id}] ${t.title} -> ${t.targetPath}`);
    });
    console.log(`\n当前 ${INBOX_DIR} 里没有检测到图片（支持 .jfif / .jpg / .png / .webp）。`);
    console.log(`请先把下载好的图片放进 ${INBOX_DIR} 后再运行脚本。`);
    return;
  }

  // 3. 智能匹配：优先按文件名开头的文章编号匹配（如 98.jfif），其余按下载时间从早到晚 1 对 1 匹配
  const matchedPairs = [];
  const usedTaskIds = new Set();
  const unmatchedImages = [];

  for (const img of inboxImages) {
    const idMatch = img.name.match(/^(\d+)(?:[^0-9]|$)/);
    if (idMatch) {
      const num = parseInt(idMatch[1], 10);
      const exactTask = activeTasks.find((t) => t.id === num && !usedTaskIds.has(t.id));
      if (exactTask) {
        matchedPairs.push({ img, task: exactTask, mode: '编号精准匹配' });
        usedTaskIds.add(exactTask.id);
        continue;
      }
    }
    unmatchedImages.push(img);
  }

  const remainingTasks = activeTasks.filter((t) => !usedTaskIds.has(t.id));

  // 安全保护：在批量重换模式下，如果未按编号命名且图片数与文章数不一致，防止整批错位
  if (explicitIds && unmatchedImages.length > 0 && unmatchedImages.length !== remainingTasks.length) {
    console.warn(`\n⚠️ 数量不一致提醒：`);
    console.warn(`   收图箱待按顺序匹配的图片有 ${unmatchedImages.length} 张，但待替换文章有 ${remainingTasks.length} 篇（编号: ${remainingTasks.map((t) => t.id).join(', ')}）。`);
    console.warn(`   为防止图片整体错位，请核对：`);
    console.warn(`   1) 是不是范围应该是 97-104 或 98-105？或者收图箱里多放了 1 张图？`);
    console.warn(`   2) 或者把图片文件名改成“编号.jfif”（如 98.jfif、99.jfif）实现精准匹配。`);
    if (!DRY_RUN && !FORCE) {
      console.warn(`\n已暂停执行。确认无误后可加 --dry-run 先预览，或加 --force 强制按顺序只替换前 ${Math.min(unmatchedImages.length, remainingTasks.length)} 张。`);
      return;
    }
  }

  const seqCount = Math.min(unmatchedImages.length, remainingTasks.length);
  for (let i = 0; i < seqCount; i++) {
    matchedPairs.push({
      img: unmatchedImages[i],
      task: remainingTasks[i],
      mode: '按下载顺序匹配',
    });
    usedTaskIds.add(remainingTasks[i].id);
  }

  if (matchedPairs.length === 0) {
    console.log('未匹配到可替换的图片，请检查 gemini-inbox 中的文件名。');
    return;
  }

  console.log(`\n共匹配到 ${matchedPairs.length} 组图片替换任务（请核对对应关系）：`);
  for (const { img, task, mode } of matchedPairs) {
    const timeStr = new Date(img.mtimeMs).toLocaleTimeString('zh-CN', { hour12: false });
    console.log(`  [${mode}] ${img.name} (${timeStr})  ==>  ${task.targetPath}  (#${task.id} ${task.title})`);
  }

  if (DRY_RUN) {
    console.log('\n当前为 --dry-run 预览模式，未修改任何文件。确认对应关系正确后，去掉 --dry-run 再运行一次即可正式替换并推送。');
    return;
  }

  // 4. 执行替换、转存 .jpg 与归档原图
  const sharpLib = await loadSharpIfAvailable();
  if (sharpLib) {
    console.log('\n检测到 sharp，将自动把 .jfif / .png 压缩并转换为标准目标格式...');
  } else {
    console.log('\n直接写入目标 .jpg 文件（.jfif 本身即为标准 JPEG，直接改写后缀为 .jpg 即可正常显示）。');
  }

  const nowStr = getBeijingTimeString();
  const replacedPaths = [];
  let pendingFileModified = false;

  for (const { img, task } of matchedPairs) {
    const targetAbsPath = path.join(ROOT_DIR, task.targetPath);
    await replaceCoverFile(img.fullPath, targetAbsPath, sharpLib);
    moveFileToDone(img.fullPath, img.name);
    replacedPaths.push(task.targetPath.replace(/\\/g, '/'));

    // 同步更新 pending-images.json 里对应编号的状态
    const pendingItem = allPendingFileTasks.find((p) => p.id === task.id);
    if (pendingItem) {
      pendingItem.replaced = true;
      pendingItem.replacedAt = nowStr;
      pendingFileModified = true;
    }
  }

  if (pendingFileModified && fs.existsSync(PENDING_FILE)) {
    fs.writeFileSync(PENDING_FILE, JSON.stringify(allPendingFileTasks, null, 2) + '\n', 'utf-8');
    const stillPending = allPendingFileTasks.filter((item) => !item.replaced);
    writeTodoPromptsFile(stillPending);
  }

  console.log(`\n✅ 已完成 ${matchedPairs.length} 张封面图替换（原图已备份至 gemini-inbox/done/）。`);

  // 5. 自动提交并推送到 GitHub（仅提交本次替换的封面图与队列文件，不会误提其他改动）
  if (NO_PUSH) {
    console.log('已指定 --no-push，跳过 Git 自动提交与推送。');
    return;
  }

  console.log('正在自动提交并推送到 GitHub...');
  const filesToAdd = [...replacedPaths];
  if (pendingFileModified && fs.existsSync(PENDING_FILE)) {
    filesToAdd.push('scripts/pending-images.json');
  }

  runGit(['add', '-f', ...filesToAdd]);

  const diffCheck = runGit(['diff', '--staged', '--quiet'], { allowFail: true });
  if (diffCheck !== null) {
    console.log('Git 暂存区无实质文件变更，跳过提交。');
    return;
  }

  runGit(['commit', '-m', `chore(images): replace ${matchedPairs.length} cover image(s)`]);
  runGit(['push']);
  console.log('🚀 全部封面图已成功推送至 GitHub！');
}

main().catch((err) => {
  console.error('自动替换归档脚本执行失败:', err.message);
  process.exit(1);
});