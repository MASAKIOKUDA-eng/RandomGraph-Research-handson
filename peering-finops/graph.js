/*
 * VPC ピアリングの棚卸しと費用の計算（ブラウザと Node の両方で使う）
 * - 外部と通信しない。読み込んだ ID は番号に置き換え、元の ID は保持しない
 * - アカウント ID、CIDR、タグは読まずに捨てる
 */
(function (root) {
  'use strict';

  const MAX_BYTES = 5 * 1024 * 1024;
  const MAX_VPCS = 3000;
  const VPC_ID = /^vpc-[0-9a-f]{8,17}$/;
  const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;
  const DEFAULT_QUOTA = 50;
  const MAX_QUOTA = 125;

  function createInventory() {
    // 元の ID と番号の対応は、この関数の中だけに閉じ込める
    const ids = new Map();
    const regions = []; // 番号ごとのリージョン（図の色分けに使う。ID は持たない）
    const edges = new Set();
    const counts = { active: 0, inactive: 0, invalid: 0, files: 0 };

    function keyOf(info) {
      if (!info || typeof info !== 'object') return null;
      const vpcId = info.VpcId;
      if (typeof vpcId !== 'string' || !VPC_ID.test(vpcId)) return null;
      const region = typeof info.Region === 'string' && REGION.test(info.Region) ? info.Region : 'unknown';
      return region + '|' + vpcId;
    }

    function indexOf(key) {
      if (!ids.has(key)) {
        if (ids.size >= MAX_VPCS) throw new Error('VPC が ' + MAX_VPCS + ' 個を超えたため読み込みを止めました');
        ids.set(key, ids.size);
        regions.push(key.slice(0, key.indexOf('|')));
      }
      return ids.get(key);
    }

    function addJson(text) {
      if (typeof text !== 'string') throw new Error('テキストを読み込めませんでした');
      if (text.length > MAX_BYTES) throw new Error('5MB を超えるファイルは読み込みません');
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error('JSON として読めませんでした');
      }
      const list = data && Array.isArray(data.VpcPeeringConnections) ? data.VpcPeeringConnections : null;
      if (!list) throw new Error('VpcPeeringConnections が見つかりません（describe-vpc-peering-connections の出力を使ってください）');
      counts.files += 1;
      for (const item of list) {
        if (!item || typeof item !== 'object') { counts.invalid += 1; continue; }
        const code = item.Status && typeof item.Status.Code === 'string' ? item.Status.Code : '';
        if (code !== 'active') { counts.inactive += 1; continue; }
        const ka = keyOf(item.RequesterVpcInfo);
        const kb = keyOf(item.AccepterVpcInfo);
        if (!ka || !kb || ka === kb) { counts.invalid += 1; continue; }
        const a = indexOf(ka);
        const b = indexOf(kb);
        const key = a < b ? a + '-' + b : b + '-' + a;
        if (!edges.has(key)) { edges.add(key); counts.active += 1; }
      }
    }

    function toGraph() {
      return {
        n: ids.size,
        edges: Array.from(edges, (k) => k.split('-').map(Number)),
        regions: regions.slice(),
      };
    }

    function summary() {
      return Object.assign({}, counts);
    }

    return { addJson, toGraph, summary };
  }

  // 再現できる乱数（mulberry32）
  function rng(seed) {
    let t = seed >>> 0;
    return function () {
      t += 0x6d2b79f5;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  // G(n, p)：平均の次数 c から p = c / (n - 1)
  function randomGraph(n, c, seed) {
    n = Math.floor(n);
    if (!(n >= 2 && n <= 2000)) throw new Error('VPC の数は 2〜2000 にしてください');
    if (!(c >= 0 && c <= n - 1)) throw new Error('平均のピアリング数は 0〜' + (n - 1) + ' にしてください');
    const p = c / (n - 1);
    const rand = rng(seed);
    const edges = [];
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        if (rand() < p) edges.push([i, j]);
      }
    }
    return { n, edges };
  }

  function analyze(graph) {
    const n = graph.n;
    const adj = Array.from({ length: n }, () => new Set());
    for (const [a, b] of graph.edges) {
      adj[a].add(b);
      adj[b].add(a);
    }
    // 連結成分（union-find）
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x) => {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    };
    for (const [a, b] of graph.edges) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    }
    const sizeMap = new Map();
    for (let i = 0; i < n; i += 1) {
      const r = find(i);
      sizeMap.set(r, (sizeMap.get(r) || 0) + 1);
    }
    const components = Array.from(sizeMap.values()).sort((x, y) => y - x);
    const pairsInComponents = components.reduce((s, k) => s + (k * (k - 1)) / 2, 0);
    const peeringPairs = graph.edges.length;

    // 直接のピアリングはないが、1つ経由すれば届く組み合わせ
    const twoHop = new Set();
    for (let v = 0; v < n; v += 1) {
      const nb = Array.from(adj[v]);
      for (let i = 0; i < nb.length; i += 1) {
        for (let j = i + 1; j < nb.length; j += 1) {
          const a = Math.min(nb[i], nb[j]);
          const c = Math.max(nb[i], nb[j]);
          if (!adj[a].has(c)) twoHop.add(a * n + c);
        }
      }
    }

    const degrees = adj.map((s) => s.size);
    const histogram = new Map();
    for (const d of degrees) histogram.set(d, (histogram.get(d) || 0) + 1);

    return {
      vpcs: n,
      peeringPairs,
      components: components.length,
      componentSizes: components,
      largest: components.length ? components[0] : 0,
      isolated: degrees.filter((d) => d === 0).length,
      pairsInComponents,
      missingInComponents: pairsInComponents - peeringPairs,
      twoHopOnly: twoHop.size,
      maxDegree: degrees.length ? Math.max.apply(null, degrees) : 0,
      meanDegree: n ? (2 * peeringPairs) / n : 0,
      overDefaultQuota: degrees.filter((d) => d > DEFAULT_QUOTA).length,
      nearMaxQuota: degrees.filter((d) => d >= MAX_QUOTA * 0.8).length,
      fullMeshPeerings: (n * (n - 1)) / 2,
      fullMeshPossible: n - 1 <= MAX_QUOTA,
      histogram: Array.from(histogram.entries()).sort((x, y) => x[0] - y[0]),
    };
  }

  /*
   * つながり方の図の配置（力学モデル：Fruchterman-Reingold）
   * - 同じ入力なら毎回同じ配置になるよう、乱数の種を固定する
   * - リージョンごとに中心を決め、同じリージョンの VPC をその近くに寄せる
   * - 戻り値：番号ごとの { x, y }（0〜width、0〜height）
   */
  const MAX_LAYOUT = 300;

  function layout(graph, width, height, iterations) {
    const n = graph.n;
    if (n > MAX_LAYOUT) throw new Error('VPC が ' + MAX_LAYOUT + ' 個を超えるため配置しません');
    const W = width;
    const H = height;
    const margin = 28;
    const regionOf = Array.isArray(graph.regions) && graph.regions.length === n ? graph.regions : new Array(n).fill('');
    const names = [];
    for (const r of regionOf) if (!names.includes(r)) names.push(r);
    const centers = new Map();
    names.forEach((r, i) => {
      if (names.length === 1) { centers.set(r, { x: W / 2, y: H / 2 }); return; }
      const a = (2 * Math.PI * i) / names.length - Math.PI / 2;
      centers.set(r, { x: W / 2 + (W * 0.3) * Math.cos(a), y: H / 2 + (H * 0.28) * Math.sin(a) });
    });
    const rand = rng(20261220);
    const pos = regionOf.map((r) => {
      const c = centers.get(r);
      return { x: c.x + (rand() - 0.5) * 60, y: c.y + (rand() - 0.5) * 60 };
    });
    if (n === 0) return pos;
    const area = (W - 2 * margin) * (H - 2 * margin);
    const k = Math.sqrt(area / n) * 0.4;
    const iters = iterations || 300;
    let temp = W / 10;
    const cool = temp / (iters + 1);
    const disp = pos.map(() => ({ x: 0, y: 0 }));
    for (let it = 0; it < iters; it += 1) {
      for (const d of disp) { d.x = 0; d.y = 0; }
      for (let i = 0; i < n; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          let dx = pos[i].x - pos[j].x;
          let dy = pos[i].y - pos[j].y;
          let dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 0.01) { dx = 0.01 * (i - j); dy = 0.01; dist = Math.sqrt(dx * dx + dy * dy); }
          const f = (k * k) / dist;
          disp[i].x += (dx / dist) * f; disp[i].y += (dy / dist) * f;
          disp[j].x -= (dx / dist) * f; disp[j].y -= (dy / dist) * f;
        }
      }
      for (const [a, b] of graph.edges) {
        const dx = pos[a].x - pos[b].x;
        const dy = pos[a].y - pos[b].y;
        const dist = Math.max(0.01, Math.sqrt(dx * dx + dy * dy));
        const f = (dist * dist) / k;
        disp[a].x -= (dx / dist) * f; disp[a].y -= (dy / dist) * f;
        disp[b].x += (dx / dist) * f; disp[b].y += (dy / dist) * f;
      }
      for (let i = 0; i < n; i += 1) {
        const c = centers.get(regionOf[i]);
        disp[i].x += (c.x - pos[i].x) * 1.5;
        disp[i].y += (c.y - pos[i].y) * 1.5;
        const len = Math.max(0.01, Math.sqrt(disp[i].x * disp[i].x + disp[i].y * disp[i].y));
        const step = Math.min(len, temp);
        pos[i].x = Math.min(W - margin, Math.max(margin, pos[i].x + (disp[i].x / len) * step));
        pos[i].y = Math.min(H - margin, Math.max(margin, pos[i].y + (disp[i].y / len) * step));
      }
      temp -= cool;
    }
    return pos;
  }

  /*
   * 月額の目安（USD）
   * peering：AZ をまたぐ通信だけ、送信側と受信側の両方に転送料
   *          + ピアリングの本数 × 1本あたりの運用費（ルートテーブルやセキュリティグループの管理など、利用者が見積もる値）
   * tgw：アタッチメントの時間料金 + 送信側のデータ処理料（同じリージョン内の AZ 間転送は無料）
   */
  function monthlyCost(p) {
    const gb = Math.max(0, Number(p.gb) || 0);
    const share = Math.min(1, Math.max(0, Number(p.crossAzShare) || 0));
    const links = Math.max(0, Math.floor(Number(p.peerings) || 0));
    const opsRate = Math.max(0, Number(p.peeringOpsRate) || 0);
    const peeringData = gb * share * p.peeringAzRate * 2;
    const peeringOps = links * opsRate;
    const tgwHourly = p.attachments * p.attachRate * p.hours;
    const tgwData = gb * p.tgwProcRate;
    return { peering: peeringData + peeringOps, peeringData, peeringOps, tgw: tgwHourly + tgwData, tgwHourly, tgwData };
  }

  /*
   * 比べる単位（時間／日／週／月）への換算
   * 入力（通信量と運用費）は1か月あたりの値。通信と運用の手間が期間の中で均等に起きるとみなし、
   * 月額に「その単位の時間 ÷ 1か月の時間」を掛ける（どの項目も時間に比例するため、比べた結果の大小は変わらない）
   */
  const PERIODS = {
    hour: { per: '1時間', unit: '時間', hours: 1 },
    day: { per: '1日', unit: '日', hours: 24 },
    week: { per: '1週間', unit: '週', hours: 24 * 7 },
    month: { per: '1か月', unit: '月', hours: null }, // 1か月の時間（入力値）を使う
  };

  function periodFactor(period, hoursPerMonth) {
    const def = PERIODS[period];
    if (!def) throw new Error('比べる単位が違います: ' + period);
    const month = Number(hoursPerMonth) > 0 ? Number(hoursPerMonth) : 730;
    return def.hours === null ? 1 : def.hours / month;
  }

  function scaleCost(c, factor) {
    const out = {};
    for (const k of Object.keys(c)) out[k] = c[k] * factor;
    return out;
  }

  function periodCost(p, period) {
    const f = periodFactor(period, p.hours);
    return Object.assign(scaleCost(monthlyCost(p), f), { gb: Math.max(0, Number(p.gb) || 0) * f, factor: f });
  }

  function costSeries(p, maxGb, steps, period) {
    // maxGb は1か月あたり。period を指定すると、横軸（GB）も縦軸（USD）もその単位に換算する
    const f = period ? periodFactor(period, p.hours) : 1;
    const out = [];
    for (let i = 0; i <= steps; i += 1) {
      const gb = (maxGb * i) / steps;
      const c = monthlyCost(Object.assign({}, p, { gb }));
      out.push({ gb: gb * f, peering: c.peering * f, tgw: c.tgw * f });
    }
    return out;
  }

  const api = { createInventory, randomGraph, analyze, layout, monthlyCost, periodCost, periodFactor, costSeries, PERIODS, DEFAULT_QUOTA, MAX_QUOTA, MAX_LAYOUT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PeeringGraph = api;
})(typeof window !== 'undefined' ? window : globalThis);
