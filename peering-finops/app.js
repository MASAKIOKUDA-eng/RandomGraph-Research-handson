(function () {
  'use strict';
  const G = window.PeeringGraph;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);

  let inventory = G.createInventory();
  let graph = null;
  let result = null;

  // ---------- 表示の部品（HTML を文字列で組み立てない） ----------
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function card(parent, label, value, sub, cls) {
    const box = document.createElement('div');
    box.className = 'card' + (cls ? ' ' + cls : '');
    const l = document.createElement('div'); l.className = 'label'; l.textContent = label;
    const v = document.createElement('div'); v.className = 'value'; v.textContent = value;
    box.append(l, v);
    if (sub) { const s = document.createElement('div'); s.className = 'sub'; s.textContent = sub; box.append(s); }
    parent.append(box);
  }

  function svgEl(name, attrs, text) {
    const el = document.createElementNS(SVG_NS, name);
    for (const k of Object.keys(attrs)) el.setAttribute(k, String(attrs[k]));
    if (text !== undefined) el.textContent = text;
    return el;
  }

  const fmt = (x) => Number(x).toLocaleString('ja-JP', { maximumFractionDigits: 0 });
  const usd = (x) => '$' + Number(x).toLocaleString('en-US', { maximumFractionDigits: Math.abs(x) < 1 ? 3 : Math.abs(x) < 10 ? 2 : 0 });
  const fmtGb = (x) => Number(x).toLocaleString('ja-JP', { maximumFractionDigits: x < 10 ? 2 : 0 });
  const pct = (a, b) => (b > 0 ? ((100 * a) / b).toFixed(1) + '%' : '-');

  function setStatus(text, isError) {
    const s = $('status');
    s.textContent = text;
    s.className = 'status' + (isError ? ' error' : '');
  }

  // ---------- 棒グラフ ----------
  function barChart(svg, pairs, xLabel) {
    clear(svg);
    const W = 480, H = 220, L = 40, B = 30, T = 12, R = 10;
    if (!pairs.length) return;
    const maxY = Math.max.apply(null, pairs.map((p) => p[1]));
    const bw = (W - L - R) / pairs.length;
    svg.append(svgEl('line', { x1: L, y1: H - B, x2: W - R, y2: H - B, class: 'axis' }));
    svg.append(svgEl('text', { x: 4, y: T + 4 }, fmt(maxY)));
    svg.append(svgEl('text', { x: 4, y: H - B }, '0'));
    pairs.forEach((p, i) => {
      const h = maxY ? ((H - B - T) * p[1]) / maxY : 0;
      svg.append(svgEl('rect', { x: L + i * bw + 1, y: H - B - h, width: Math.max(1, bw - 2), height: h, class: 'bar' }));
      const every = Math.ceil(pairs.length / 12);
      if (i % every === 0) svg.append(svgEl('text', { x: L + i * bw + bw / 2 - 4, y: H - B + 14 }, String(p[0])));
    });
    svg.append(svgEl('text', { x: W - R - 90, y: H - 4 }, xLabel));
  }

  // ---------- 折れ線（費用） ----------
  function costChart(svg, series) {
    clear(svg);
    const W = 960, H = 280, L = 64, B = 34, T = 16, R = 150;
    const maxGb = series[series.length - 1].gb || 1;
    const maxY = Math.max(1, ...series.map((s) => Math.max(s.peering, s.tgw)));
    const x = (gb) => L + ((W - L - R) * gb) / maxGb;
    const y = (v) => H - B - ((H - B - T) * v) / maxY;
    for (let i = 0; i <= 4; i += 1) {
      const v = (maxY * i) / 4;
      svg.append(svgEl('line', { x1: L, y1: y(v), x2: W - R, y2: y(v), class: 'grid-line' }));
      svg.append(svgEl('text', { x: 6, y: y(v) + 4 }, usd(v)));
      const gb = (maxGb * i) / 4;
      svg.append(svgEl('text', { x: x(gb) - 10, y: H - B + 16 }, fmtGb(gb)));
    }
    svg.append(svgEl('line', { x1: L, y1: H - B, x2: W - R, y2: H - B, class: 'axis' }));
    const path = (key) => series.map((s, i) => (i ? 'L' : 'M') + x(s.gb).toFixed(1) + ' ' + y(s[key]).toFixed(1)).join(' ');
    svg.append(svgEl('path', { d: path('peering'), class: 'line-peering' }));
    svg.append(svgEl('path', { d: path('tgw'), class: 'line-tgw' }));
    svg.append(svgEl('rect', { x: W - R + 16, y: T + 6, width: 12, height: 12, class: 'legend-peering' }));
    svg.append(svgEl('text', { x: W - R + 34, y: T + 16 }, 'ピアリング'));
    svg.append(svgEl('rect', { x: W - R + 16, y: T + 30, width: 12, height: 12, class: 'legend-tgw' }));
    svg.append(svgEl('text', { x: W - R + 34, y: T + 40 }, 'Transit Gateway'));
  }

  // ---------- つながり方の図 ----------
  const REGION_COLORS = ['#2f6fdb', '#e07b24', '#2a9d8f', '#9b59b6', '#c0392b', '#b8860b'];
  let selected = null;

  function components(g) {
    const comp = new Array(g.n).fill(-1);
    const adj = Array.from({ length: g.n }, () => []);
    for (const [a, b] of g.edges) { adj[a].push(b); adj[b].push(a); }
    let id = 0;
    for (let s = 0; s < g.n; s += 1) {
      if (comp[s] !== -1) continue;
      const stack = [s];
      comp[s] = id;
      while (stack.length) {
        const v = stack.pop();
        for (const w of adj[v]) if (comp[w] === -1) { comp[w] = id; stack.push(w); }
      }
      id += 1;
    }
    return { comp, adj };
  }

  function renderNetwork() {
    const svg = $('network-chart');
    const legend = $('network-legend');
    const info = $('network-info');
    clear(svg); clear(legend);
    info.textContent = '';
    if (!graph) return;
    if (graph.n > G.MAX_LAYOUT) {
      svg.append(svgEl('text', { x: 20, y: 40 }, 'VPC が ' + G.MAX_LAYOUT + ' 個を超えるため、つながり方の図は表示しません'));
      return;
    }
    const W = 960, H = 480;
    const regionOf = Array.isArray(graph.regions) && graph.regions.length === graph.n ? graph.regions : new Array(graph.n).fill('');
    const names = [];
    for (const r of regionOf) if (!names.includes(r)) names.push(r);
    const color = (r) => REGION_COLORS[names.indexOf(r)] || '#7b8794';
    const pos = G.layout(graph, W, H);
    const { comp, adj } = components(graph);
    if (selected !== null && selected >= graph.n) selected = null;
    const nb = selected !== null ? new Set(adj[selected]) : null;

    for (const [a, b] of graph.edges) {
      const on = selected !== null && (a === selected || b === selected);
      const cls = ['net-edge'];
      if (regionOf[a] !== regionOf[b]) cls.push('cross');
      if (on) cls.push('on');
      else if (selected !== null) cls.push('dim');
      svg.append(svgEl('line', { x1: pos[a].x.toFixed(1), y1: pos[a].y.toFixed(1), x2: pos[b].x.toFixed(1), y2: pos[b].y.toFixed(1), class: cls.join(' ') }));
    }
    const showLabels = graph.n <= 40;
    for (let i = 0; i < graph.n; i += 1) {
      const d = adj[i].length;
      const cls = ['net-node'];
      if (selected !== null) {
        if (i === selected) cls.push('selected');
        else if (nb.has(i)) cls.push('reach');
        else if (comp[i] === comp[selected]) cls.push('unreach');
        else cls.push('dim');
      }
      const c = svgEl('circle', { cx: pos[i].x.toFixed(1), cy: pos[i].y.toFixed(1), r: 5 + Math.min(9, d * 1.2), fill: color(regionOf[i]), class: cls.join(' '), tabindex: 0, role: 'button' });
      c.append(svgEl('title', {}, 'VPC #' + (i + 1) + (regionOf[i] ? '（' + regionOf[i] + '）' : '') + '：ピアリング ' + d + ' 本'));
      const pick = (ev) => { ev.stopPropagation(); selected = selected === i ? null : i; renderNetwork(); };
      c.addEventListener('click', pick);
      c.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(ev); } });
      svg.append(c);
      if (showLabels) svg.append(svgEl('text', { x: (pos[i].x + 9 + Math.min(9, d * 1.2)).toFixed(1), y: (pos[i].y + 4).toFixed(1), class: 'net-label' }, '#' + (i + 1)));
    }
    svg.onclick = () => { if (selected !== null) { selected = null; renderNetwork(); } };

    names.forEach((r) => {
      const item = document.createElement('span');
      item.className = 'legend-item';
      const sw = document.createElement('span');
      sw.className = 'swatch';
      sw.style.background = color(r);
      item.append(sw, document.createTextNode(r || 'リージョンなし（ランダム）'));
      legend.append(item);
    });
    if (names.length > 1) {
      const item = document.createElement('span');
      item.className = 'legend-item';
      item.textContent = '点線：リージョンをまたぐピアリング';
      legend.append(item);
    }
    if (selected !== null) {
      const same = comp.filter((x) => x === comp[selected]).length - 1;
      info.textContent = 'VPC #' + (selected + 1) + ' から直接通信できる VPC：' + nb.size + ' 個／同じかたまりにいるのに直接は届かない VPC：' + (same - nb.size) + ' 個（赤い枠）';
    } else {
      info.textContent = '点をクリックすると、その VPC から直接通信できる VPC を強調します。点の大きさはピアリングの本数です。';
    }
  }

  // ---------- 描画 ----------
  function renderInventory() {
    const cards = $('inv-cards');
    clear(cards);
    if (!result) { clear($('degree-chart')); clear($('component-chart')); return; }
    const r = result;
    card(cards, 'VPC の数', fmt(r.vpcs), '平均のピアリング数 ' + r.meanDegree.toFixed(2));
    card(cards, 'ピアリングの本数（通信できる組み合わせ）', fmt(r.peeringPairs));
    card(cards, '連結成分', fmt(r.components), '最大 ' + fmt(r.largest) + ' 個（' + pct(r.largest, r.vpcs) + '）');
    card(cards, '同じ成分にいるのに通信できない組み合わせ', fmt(r.missingInComponents), '成分内の組み合わせの ' + pct(r.missingInComponents, r.pairsInComponents));
    card(cards, 'そのうち1つ経由すれば届く組み合わせ', fmt(r.twoHopOnly), 'TGW なら直接届く');
    card(cards, 'いちばん多いピアリング数', fmt(r.maxDegree), '既定50超 ' + r.overDefaultQuota + ' 個／100以上 ' + r.nearMaxQuota + ' 個（上限125）');
    card(cards, 'フルメッシュに必要な本数', fmt(r.fullMeshPeerings), r.fullMeshPossible ? '1 VPC あたり ' + (r.vpcs - 1) + ' 本' : '1 VPC あたり125本の上限を超えるため組めない');
    const hist = new Map(r.histogram);
    const degreeBars = [];
    for (let d = 0; d <= r.maxDegree; d += 1) degreeBars.push([d, hist.get(d) || 0]);
    barChart($('degree-chart'), degreeBars, 'ピアリング数');
    barChart($('component-chart'), r.componentSizes.slice(0, 20).map((s, i) => [i + 1, s]), '順位');
  }

  function num(id, fallback) {
    const v = Number($(id).value);
    return Number.isFinite(v) && v >= 0 ? v : fallback;
  }

  function renderCost() {
    const cards = $('cost-cards');
    clear(cards);
    if (!result) { clear($('cost-chart')); return; }
    const p = {
      attachments: result.vpcs,
      attachRate: num('attach-rate', 0.07),
      hours: num('hours', 730),
      tgwProcRate: num('proc-rate', 0.02),
      peeringAzRate: num('az-rate', 0.01),
      gb: num('gb', 0),
      crossAzShare: Math.min(100, num('share', 0)) / 100,
      peerings: result.peeringPairs,
      peeringOpsRate: num('ops-rate', 0),
    };
    const period = G.PERIODS[$('period').value] ? $('period').value : 'month';
    const per = G.PERIODS[period].per;
    const unit = G.PERIODS[period].unit;
    const c = G.periodCost(p, period);
    $('cost-title').textContent = '3. 費用の比較（' + per + 'あたりの目安、USD）';
    $('cost-chart-caption').textContent = '通信量を変えたときの' + per + 'あたりの費用（横軸：GB／' + unit + '）';
    $('gb-per-period').textContent = period === 'month' ? '' : per + 'あたりの通信量：' + fmtGb(c.gb) + ' GB（1か月の通信量から換算）';
    const tgwPairs = (result.vpcs * (result.vpcs - 1)) / 2;
    card(cards, 'ピアリング（今の構成、' + per + 'あたり）', usd(c.peering), 'AZ 間の転送料 ' + usd(c.peeringData) + ' ＋ 運用費 ' + usd(c.peeringOps) + '（' + fmt(result.peeringPairs) + ' 本）', 'peering');
    card(cards, 'Transit Gateway（' + per + 'あたり）', usd(c.tgw), 'アタッチメント ' + usd(c.tgwHourly) + ' ＋ データ処理 ' + usd(c.tgwData), 'tgw');
    card(cards, '差額（TGW − ピアリング）', usd(c.tgw - c.peering));
    card(cards, '通信できる組み合わせ1つあたり（' + per + '）', usd(result.peeringPairs ? c.peering / result.peeringPairs : 0) + ' → ' + usd(tgwPairs ? c.tgw / tgwPairs : 0),
      'ピアリング ' + fmt(result.peeringPairs) + ' 組 → TGW ' + fmt(tgwPairs) + ' 組');
    const maxGb = Math.max(1000, p.gb * 2);
    costChart($('cost-chart'), G.costSeries(p, maxGb, 40, period));
  }

  function update(newGraph) {
    graph = newGraph;
    result = graph ? G.analyze(graph) : null;
    selected = null;
    renderInventory();
    renderNetwork();
    renderCost();
  }

  // ---------- 入力 ----------
  function loadTexts(texts) {
    try {
      for (const t of texts) inventory.addJson(t);
      const s = inventory.summary();
      update(inventory.toGraph());
      setStatus('読み込みました：ファイル ' + s.files + ' 個、active なピアリング ' + s.active + ' 本（active 以外 ' + s.inactive + ' 件、読めない行 ' + s.invalid + ' 件は除外）');
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  $('file-input').addEventListener('change', (ev) => {
    const files = Array.from(ev.target.files || []);
    if (!files.length) return;
    if (files.some((f) => f.size > 5 * 1024 * 1024)) { setStatus('5MB を超えるファイルは読み込みません', true); ev.target.value = ''; return; }
    Promise.all(files.map((f) => f.text()))
      .then(loadTexts)
      .catch(() => setStatus('ファイルを読めませんでした', true))
      .finally(() => { ev.target.value = ''; });
  });

  $('paste-load').addEventListener('click', () => {
    const box = $('paste-input');
    const text = box.value;
    box.value = ''; // 貼り付けた元の JSON は画面に残さない
    loadTexts([text]);
  });

  $('rand-make').addEventListener('click', () => {
    try {
      const g = G.randomGraph(num('rand-n', 60), num('rand-c', 2), Math.floor(num('rand-seed', 1)));
      inventory = G.createInventory();
      update(g);
      setStatus('ランダムに作りました：VPC ' + g.n + ' 個、ピアリング ' + g.edges.length + ' 本');
    } catch (e) {
      setStatus(e.message, true);
    }
  });

  $('clear').addEventListener('click', () => {
    inventory = G.createInventory();
    $('paste-input').value = '';
    update(null);
    setStatus('読み込んだ内容を消しました');
  });

  ['gb', 'share', 'attach-rate', 'proc-rate', 'az-rate', 'ops-rate', 'hours'].forEach((id) => $(id).addEventListener('input', renderCost));
  $('period').addEventListener('change', renderCost);

  function selectTab(which) {
    const fileOn = which === 'file';
    $('tab-file').setAttribute('aria-selected', String(fileOn));
    $('tab-random').setAttribute('aria-selected', String(!fileOn));
    $('panel-file').hidden = !fileOn;
    $('panel-random').hidden = fileOn;
  }
  $('tab-file').addEventListener('click', () => selectTab('file'));
  $('tab-random').addEventListener('click', () => selectTab('random'));
})();
