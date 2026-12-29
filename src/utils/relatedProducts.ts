import { PRODUCT_SERIES } from '../data/site';
import type { ProductEntry } from './content';

export interface ArticleMatchContext {
  title?: string;
  keywords?: string;
  description?: string;
  summary?: string;
  body?: string;
}

export interface SeriesMeta {
  key: string;
  name: string;
  tabName: string;
  href: string;
}

export interface RelatedMatchResult {
  series: SeriesMeta;
  products: ProductEntry[];
}

// 排除竹筷等非地板/板材杂项，防止在地板与家具文章下乱入
const EXCLUDED_SLUGS = new Set(['zhukuai', 'shuangwanfu']);

const SERIES_SIGNALS: Array<{ key: string; signals: string[] }> = [
  {
    key: 'naifu',
    signals: [
      '户外',
      '室外',
      '耐腐',
      '栈道',
      '露台',
      '庭院',
      '公园',
      '植物园',
      '湿地',
      '森林公园',
      '防腐木',
      '菠萝格',
      '深碳',
      '中碳',
      '大波浪',
      '细波纹',
      '小沟槽',
      '双面平',
      '重竹墙板',
      '栏杆',
      '栅栏',
      '扶手',
      '慢生活街区',
    ],
  },
  {
    key: 'shisu',
    signals: [
      'spc',
      '耐石',
      '石塑',
      '石晶',
      '浴室',
      '医院',
      '养老院',
      '商场',
      '连锁门店',
      '写字楼',
      '公寓',
      '花色库',
      'b1级',
      '34440',
      '微水泥',
      '水磨石',
    ],
  },
  {
    key: 'naijiu',
    signals: [
      '耐久',
      '家具板',
      '竹板材',
      '竹集成',
      '竹表板',
      '竹单板',
      '餐桌',
      '茶几',
      '衣柜',
      '书柜',
      '抽屉',
      '柜体',
      '床架',
      '办公桌',
      '封边',
      '层板',
    ],
  },
  {
    key: 'naimo',
    signals: [
      '重竹',
      '耐磨',
      '锁扣重竹',
      '实心重竹',
      '黄花梨',
      '虎纹',
      '养猫',
      '养狗',
      '宠物',
      '地暖',
      '地热',
      '旧房翻新',
      '免砸砖',
      '专卖店',
      '酒店',
      '会所',
    ],
  },
  {
    key: 'naiyong',
    signals: [
      '普竹',
      '耐用',
      '平压',
      '侧压',
      '本色竹',
      '儿童房',
      '原木风',
      '浅色竹',
      '小区',
      '庄园',
      '花墅',
      '雅郡',
    ],
  },
];

// 细分属性信号（用于同系列内精准锁定最贴合的单品）
const DETAIL_TOKENS = [
  '锁扣',
  '实心',
  '本色',
  '碳化',
  '深碳',
  '中碳',
  '平压',
  '侧压',
  '大波浪',
  '细波纹',
  '小沟槽',
  '双面平',
  '墙板',
  '栏杆',
  '扶手',
  '黄花梨',
  '4mm',
  '5mm',
  '6mm',
  '8mm',
  '9mm',
  '10mm',
  '12mm',
  '15mm',
  '20mm',
  '30mm',
];

export function filterDisplayableProducts(allProducts: ProductEntry[]): ProductEntry[] {
  return allProducts.filter(
    (p) => p.data.category !== 'other' && !EXCLUDED_SLUGS.has(p.data.slugName)
  );
}

export function matchRelatedProducts(
  allProducts: ProductEntry[],
  ctx: ArticleMatchContext,
  limit = 3
): RelatedMatchResult {
  const candidates = filterDisplayableProducts(allProducts);

  const titleKw = `${ctx.title || ''} ${ctx.keywords || ''}`.toLowerCase();
  const descSum = `${ctx.description || ''} ${ctx.summary || ''}`.toLowerCase();
  const bodyHead = (ctx.body || '').slice(0, 1800).toLowerCase();

  // 1. 判定文章最核心的产品系列
  let bestKey = 'naimo';
  let bestScore = -1;

  for (const group of SERIES_SIGNALS) {
    let score = 0;
    for (const sig of group.signals) {
      if (titleKw.includes(sig)) score += 12;
      if (descSum.includes(sig)) score += 5;
      if (bodyHead.includes(sig)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestKey = group.key;
    }
  }

  const matchedSeriesInfo =
    PRODUCT_SERIES.find((s) => s.key === bestKey) || PRODUCT_SERIES[1];

  // 2. 给全部可展示产品打相关性分
  const scored = candidates.map((product) => {
    let score = 0;
    const pCat = product.data.category;
    const pModel = (product.data.model || '').toLowerCase();
    const pText = `${product.data.title} ${product.data.tagline} ${product.data.filters.hd} ${product.data.filters.gy} ${product.data.filters.ys} ${product.data.filters.wl}`.toLowerCase();

    // 所属系列核心权重
    if (pCat === bestKey) {
      score += 40;
    }

    // 文章若直接点名官网型号（如 E8822、E361、E96306），直接置顶
    if (pModel && (titleKw.includes(pModel) || descSum.includes(pModel) || bodyHead.includes(pModel))) {
      score += 65;
    }

    // 细分工艺 / 颜色 / 厚度匹配
    for (const tok of DETAIL_TOKENS) {
      if (!pText.includes(tok)) continue;
      if (titleKw.includes(tok)) score += 14;
      else if (descSum.includes(tok)) score += 6;
      else if (bodyHead.includes(tok)) score += 2;
    }

    if (product.data.hot) score += 4;
    if (product.data.featured) score += 2;

    return { product, score };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.product.data.order - a.product.data.order
  );

  // 避免同一厚度/同款 SPC 占满 3 格（例如 3 个都是 4mm），优先拉开梯度
  const picked: ProductEntry[] = [];
  const usedTitleKeys = new Set<string>();

  for (const { product } of scored) {
    if (picked.length >= limit) break;
    const dedupeKey = `${product.data.category}:${product.data.title}`;
    if (usedTitleKeys.has(dedupeKey) && scored.length > limit * 2) continue;
    usedTitleKeys.add(dedupeKey);
    picked.push(product);
  }

  for (const { product } of scored) {
    if (picked.length >= limit) break;
    if (!picked.some((p) => p.data.slugName === product.data.slugName)) {
      picked.push(product);
    }
  }

  return {
    series: {
      key: matchedSeriesInfo.key,
      name: matchedSeriesInfo.name,
      tabName: matchedSeriesInfo.tabName,
      href: matchedSeriesInfo.href,
    },
    products: picked,
  };
}
