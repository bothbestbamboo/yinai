import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { unified } from '@astrojs/markdown-remark';
import remarkGfm from 'remark-gfm';

function lazyLoadContentImages() {
  return {
    name: 'lazy-load-content-images',
    hooks: {
      'astro:build:done': ({ dir }) => {
        const distDir = fileURLToPath(dir);
        let updatedFiles = 0;

        const walk = (currentDir) => {
          for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
            const fullPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
              walk(fullPath);
            } else if (entry.name.endsWith('.html')) {
              const html = fs.readFileSync(fullPath, 'utf8');
              const next = html.replace(
                /<img(?![^>]*\bloading=)(?=[^>]*\/d\/file\/)/gi,
                '<img loading="lazy" decoding="async"'
              );
              if (next !== html) {
                fs.writeFileSync(fullPath, next, 'utf8');
                updatedFiles++;
              }
            }
          }
        };

        walk(distDir);
        console.log(`[lazy-load] 已为 ${updatedFiles} 个静态页面自动补全图片懒加载`);
      },
    },
  };
}

function generateBaiduSitemapAndCanonical() {
  const SITE = 'https://www.yinai.cn';
  const IGNORE_FILE_RE =
    /^(404\.html|baidu_verify.*|google[a-z0-9]+\.html|sogousiteverification.*|360.*|shenma.*|yandex.*|BingSiteAuth.*)$/i;

  const xmlEscape = (str) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  return {
    name: 'generate-baidu-sitemap-and-canonical',
    hooks: {
      'astro:build:done': ({ dir }) => {
        const distDir = fileURLToPath(dir);
        const urls = new Set();
        let canonicalAdded = 0;

        const walk = (currentDir) => {
          for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
            if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
            const fullPath = path.join(currentDir, entry.name);
            if (entry.isDirectory()) {
              if (entry.name === '404') continue;
              walk(fullPath);
            } else if (entry.name.endsWith('.html')) {
              if (IGNORE_FILE_RE.test(entry.name)) continue;

              const rel = path.relative(distDir, fullPath).replace(/\\/g, '/');
              let pathname = '';
              if (rel === 'index.html') {
                pathname = '/';
              } else if (rel.endsWith('/index.html')) {
                pathname = `/${rel.slice(0, -'index.html'.length)}`;
              } else {
                pathname = `/${rel.slice(0, -'.html'.length)}`;
              }

              const fullUrl = `${SITE}${pathname}`;
              urls.add(fullUrl);

              const html = fs.readFileSync(fullPath, 'utf8');
              if (!/<link\s+[^>]*rel=["']canonical["']/i.test(html) && /<\/head>/i.test(html)) {
                const canonicalTag = `<link rel="canonical" href="${xmlEscape(fullUrl)}">`;
                fs.writeFileSync(fullPath, html.replace(/<\/head>/i, `${canonicalTag}</head>`), 'utf8');
                canonicalAdded++;
              }
            }
          }
        };

        walk(distDir);

        const sortedUrls = [...urls].sort((a, b) => {
          if (a === `${SITE}/`) return -1;
          if (b === `${SITE}/`) return 1;
          return a.localeCompare(b);
        });

        const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
        const xmlBody = sortedUrls
          .map(
            (u) =>
              `  <url>\n    <loc>${xmlEscape(u)}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`
          )
          .join('\n');

        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlBody}\n</urlset>\n`;
        fs.writeFileSync(path.join(distDir, 'sitemap.xml'), xml, 'utf8');

        const robotsPath = path.join(distDir, 'robots.txt');
        const sitemapLine = `Sitemap: ${SITE}/sitemap.xml`;
        if (fs.existsSync(robotsPath)) {
          const robots = fs.readFileSync(robotsPath, 'utf8');
          if (!/^\s*Sitemap:/im.test(robots)) {
            fs.writeFileSync(robotsPath, `${robots.trimEnd()}\n\n${sitemapLine}\n`, 'utf8');
          }
        } else {
          fs.writeFileSync(robotsPath, `User-agent: *\nAllow: /\n\n${sitemapLine}\n`, 'utf8');
        }

        console.log(
          `[seo] 已生成 sitemap.xml（${sortedUrls.length} 条链接），并为 ${canonicalAdded} 个页面补全 canonical 标签`
        );
      },
    },
  };
}

export default defineConfig({
  site: 'https://www.yinai.cn',
  build: {
    format: 'preserve',
  },
  trailingSlash: 'ignore',
  markdown: {
    processor: unified({
      gfm: false,
      remarkPlugins: [[remarkGfm, { singleTilde: false }]],
    }),
  },
  integrations: [lazyLoadContentImages(), generateBaiduSitemapAndCanonical()],
});
