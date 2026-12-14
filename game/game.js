// VPC ランダムグラフ・ゲーム
// 外部ライブラリを使わず、ブラウザの中だけで計算する。ネットワークには何も送らない。
"use strict";

(() => {
  // ---------- 文言（日本語／英語） ----------
  const TEXT = {
    ja: {
      title: "VPC ランダムグラフ・ゲーム", controls: "設定", nLabel: "VPC の数（n）",
      pLabel: "ピアリングを張る確率（p）", avgDeg: "1つの VPC あたりの平均ピアリング数（n−1）×p",
      mode: "通信のルール", modePeering: "VPC ピアリング（直接つながった相手だけ）",
      modeTransit: "推移的ルーティング（Transit Gateway のように中継できる）",
      generate: "ランダムにつなぐ", export: "JSON を書き出す", seed: "シード", board: "VPC のつながり",
      edges: "ピアリングの本数", components: "つながりのかたまり（連結成分）の数",
      giant: "いちばん大きなかたまり", reach: "通信できる VPC の組み合わせ",
      legendGiant: "いちばん大きなかたまり", legendOther: "それ以外", challenge: "予想チャレンジ",
      challengeText: "n 個の VPC の半分以上が1つのかたまりにつながるのは、平均ピアリング数がいくつを超えたときでしょう？",
      guess: "あなたの予想（平均ピアリング数）", check: "シミュレーションで確かめる",
      mesh: "全部の VPC を通信させるには？", meshPeering: "ピアリングだけ（フルメッシュ）",
      meshTgw: "Transit Gateway", meshCount: "必要な接続の数",
      meshNote: "ピアリングは推移しないので、全部の組み合わせに1本ずつ必要です。Transit Gateway は VPC ごとに1つのアタッチメントで済みます（ルートテーブルの設定によります）。",
      footer: "ブラウザの中だけで計算しています。データはどこにも送りません。",
      vpcs: "VPC", pairs: "組", lang: "English",
      resultFmt: (g, a, d) => `あなたの予想 ${g.toFixed(1)} に対して、シミュレーションでは平均ピアリング数 ${a.toFixed(1)} あたりで半分を超えました（差 ${d.toFixed(1)}）。`,
      great: " ぴったりです！", close: " かなり近いです。", far: " 曲線の立ち上がりを見てみてください。",
      axisX: "平均ピアリング数（n−1）×p", axisY: "いちばん大きなかたまりの割合"
    },
    en: {
      title: "VPC Random Graph Game", controls: "Settings", nLabel: "Number of VPCs (n)",
      pLabel: "Probability of a peering (p)", avgDeg: "Average peerings per VPC (n−1)×p",
      mode: "Routing rule", modePeering: "VPC peering (direct neighbors only)",
      modeTransit: "Transitive routing (like a Transit Gateway)",
      generate: "Connect at random", export: "Export JSON", seed: "Seed", board: "VPC connections",
      edges: "Peerings", components: "Connected components",
      giant: "Largest component", reach: "VPC pairs that can talk",
      legendGiant: "Largest component", legendOther: "Others", challenge: "Guess challenge",
      challengeText: "At what average number of peerings does more than half of the VPCs join one component?",
      guess: "Your guess (average peerings)", check: "Check with a simulation",
      mesh: "How many connections to let every VPC talk?", meshPeering: "Peering only (full mesh)",
      meshTgw: "Transit Gateway", meshCount: "Connections needed",
      meshNote: "Peering is not transitive, so every pair needs its own peering. A Transit Gateway needs one attachment per VPC (depending on your route tables).",
      footer: "Everything is computed in your browser. Nothing is sent anywhere.",
      vpcs: "VPCs", pairs: "pairs", lang: "日本語",
      resultFmt: (g, a, d) => `You guessed ${g.toFixed(1)}. In the simulation, more than half joined at about ${a.toFixed(1)} (off by ${d.toFixed(1)}).`,
      great: " Spot on!", close: " Very close.", far: " Look at where the curve shoots up.",
      axisX: "Average peerings (n−1)×p", axisY: "Share of the largest component"
    }
  };
  let lang = "ja";
  const t = (k) => TEXT[lang][k];

  // ---------- 乱数（シード付き。同じシードなら同じグラフになる） ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let x = a;
      x = Math.imul(x ^ (x >>> 15), x | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }
  function newSeed() {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0];
  }

  // ---------- グラフ（Erdős–Rényi G(n, p)） ----------
  function randomGraph(n, p, rand) {
    const edges = [];
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (rand() < p) edges.push([i, j]);
      }
    }
    return edges;
  }

  // 連結成分を Union-Find で求める
  function components(n, edges) {
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (const [a, b] of edges) {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    }
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(i);
    }
    return [...groups.values()].sort((x, y) => y.length - x.length);
  }

  // ---------- レイアウト（軽いばねモデル。固定回数だけ動かす） ----------
  function layout(n, edges, rand, w, h) {
    const pos = Array.from({ length: n }, (_, i) => {
      const ang = (2 * Math.PI * i) / n;
      return { x: w / 2 + (w * 0.38) * Math.cos(ang) + (rand() - 0.5) * 10, y: h / 2 + (h * 0.38) * Math.sin(ang) + (rand() - 0.5) * 10 };
    });
    const k = Math.sqrt((w * h) / Math.max(n, 1)) * 0.75;
    for (let it = 0; it < 220; it++) {
      const disp = pos.map(() => ({ x: 0, y: 0 }));
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y;
          const d = Math.max(Math.hypot(dx, dy), 0.01);
          const f = (k * k) / d;
          disp[i].x += (dx / d) * f; disp[i].y += (dy / d) * f;
          disp[j].x -= (dx / d) * f; disp[j].y -= (dy / d) * f;
        }
      }
      for (const [a, b] of edges) {
        const dx = pos[a].x - pos[b].x, dy = pos[a].y - pos[b].y;
        const d = Math.max(Math.hypot(dx, dy), 0.01);
        const f = (d * d) / k;
        disp[a].x -= (dx / d) * f; disp[a].y -= (dy / d) * f;
        disp[b].x += (dx / d) * f; disp[b].y += (dy / d) * f;
      }
      const temp = 12 * (1 - it / 220) + 0.5;
      for (let i = 0; i < n; i++) {
        // 中心へ少し引き寄せて、ばらばらの点が画面の外へ逃げないようにする
        disp[i].x += (w / 2 - pos[i].x) * 0.045 * k;
        disp[i].y += (h / 2 - pos[i].y) * 0.045 * k;
        const d = Math.max(Math.hypot(disp[i].x, disp[i].y), 0.01);
        pos[i].x += (disp[i].x / d) * Math.min(d, temp);
        pos[i].y += (disp[i].y / d) * Math.min(d, temp);
        pos[i].x = Math.min(w - 16, Math.max(16, pos[i].x));
        pos[i].y = Math.min(h - 16, Math.max(16, pos[i].y));
      }
    }
    return pos;
  }

  // ---------- 画面の部品 ----------
  const $ = (id) => document.getElementById(id);
  const nIn = $("n"), pIn = $("p"), guessIn = $("guess");
  const graphCv = $("graph"), curveCv = $("curve");
  const css = getComputedStyle(document.documentElement);
  const color = (name) => css.getPropertyValue(name).trim();

  // 高解像度の画面でにじまないよう、キャンバスの内部解像度を上げる
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  for (const cv of [graphCv, curveCv]) {
    const w = cv.width, h = cv.height;
    cv.width = w * DPR; cv.height = h * DPR;
    cv.dataset.w = w; cv.dataset.h = h;
    cv.getContext("2d").scale(DPR, DPR);
  }
  const cw = (cv) => Number(cv.dataset.w), ch = (cv) => Number(cv.dataset.h);

  let state = null; // { n, p, seed, edges, comps, pos }

  const mode = () => document.querySelector('input[name="mode"]:checked').value;
  const pairs = (m) => (m * (m - 1)) / 2;
  const fmt = (x) => x.toLocaleString(lang === "ja" ? "ja-JP" : "en-US");

  function updateInputs() {
    const n = Number(nIn.value), p = Number(pIn.value);
    $("nOut").textContent = n;
    $("pOut").textContent = p.toFixed(3);
    $("cOut").textContent = ((n - 1) * p).toFixed(2);
    $("guessOut").textContent = Number(guessIn.value).toFixed(1);
    $("mPeer").textContent = fmt(pairs(n));
    $("mTgw").textContent = fmt(n);
  }

  function generate() {
    const n = Number(nIn.value), p = Number(pIn.value), seed = newSeed();
    const rand = mulberry32(seed);
    const edges = randomGraph(n, p, rand);
    const comps = components(n, edges);
    const pos = layout(n, edges, rand, cw(graphCv), ch(graphCv));
    state = { n, p, seed, edges, comps, pos };
    $("seedOut").textContent = String(seed);
    render();
  }

  function render() {
    if (!state) return;
    const { n, edges, comps, pos } = state;
    const giant = new Set(comps[0] || []);
    const ctx = graphCv.getContext("2d");
    ctx.clearRect(0, 0, cw(graphCv), ch(graphCv));

    ctx.lineWidth = 1.2;
    for (const [a, b] of edges) {
      ctx.strokeStyle = giant.has(a) ? color("--accent") : color("--edge");
      ctx.globalAlpha = giant.has(a) ? 0.7 : 0.6;
      ctx.beginPath(); ctx.moveTo(pos[a].x, pos[a].y); ctx.lineTo(pos[b].x, pos[b].y); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const r = n > 120 ? 4 : 6;
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = giant.has(i) ? color("--accent") : color("--other");
      ctx.beginPath(); ctx.arc(pos[i].x, pos[i].y, r, 0, 2 * Math.PI); ctx.fill();
    }

    const reach = mode() === "peering" ? edges.length : comps.reduce((s, c) => s + pairs(c.length), 0);
    $("sEdges").textContent = fmt(edges.length);
    $("sComp").textContent = fmt(comps.length);
    $("sGiant").textContent = `${comps[0].length} / ${n} ${t("vpcs")}`;
    $("sReach").textContent = `${fmt(reach)} / ${fmt(pairs(n))} ${t("pairs")}`;
  }

  // ---------- 予想チャレンジ：相転移の曲線 ----------
  function simulateCurve(n, trials) {
    const rand = mulberry32(newSeed());
    const pts = [];
    for (let c = 0; c <= 4.0001; c += 0.1) {
      const p = c / (n - 1);
      let sum = 0;
      for (let k = 0; k < trials; k++) sum += components(n, randomGraph(n, p, rand))[0].length / n;
      pts.push({ c, share: sum / trials });
    }
    return pts;
  }

  function drawCurve(pts, guess) {
    const ctx = curveCv.getContext("2d");
    const W = cw(curveCv), H = ch(curveCv), L = 56, R = 16, T = 16, B = 44;
    const x = (c) => L + (c / 4) * (W - L - R);
    const y = (s) => T + (1 - s) * (H - T - B);
    ctx.clearRect(0, 0, W, H);
    ctx.font = "12px sans-serif";
    ctx.fillStyle = color("--muted"); ctx.strokeStyle = color("--line"); ctx.lineWidth = 1;
    for (let s = 0; s <= 1.0001; s += 0.25) {
      ctx.beginPath(); ctx.moveTo(L, y(s)); ctx.lineTo(W - R, y(s)); ctx.stroke();
      ctx.fillText(`${Math.round(s * 100)}%`, 8, y(s) + 4);
    }
    for (let c = 0; c <= 4; c += 1) ctx.fillText(String(c), x(c) - 3, H - B + 16);
    ctx.fillText(t("axisX"), L, H - 8);
    // 50% の線
    ctx.setLineDash([4, 4]); ctx.strokeStyle = color("--muted");
    ctx.beginPath(); ctx.moveTo(L, y(0.5)); ctx.lineTo(W - R, y(0.5)); ctx.stroke();
    // 予想
    ctx.strokeStyle = color("--other");
    ctx.beginPath(); ctx.moveTo(x(guess), T); ctx.lineTo(x(guess), H - B); ctx.stroke();
    ctx.setLineDash([]);
    // 曲線
    ctx.strokeStyle = color("--accent"); ctx.lineWidth = 2.5;
    ctx.beginPath();
    pts.forEach((pt, i) => (i ? ctx.lineTo(x(pt.c), y(pt.share)) : ctx.moveTo(x(pt.c), y(pt.share))));
    ctx.stroke();
  }

  function check() {
    const n = Number(nIn.value), guess = Number(guessIn.value);
    const pts = simulateCurve(n, n > 120 ? 20 : 40);
    drawCurve(pts, guess);
    const hit = pts.find((pt) => pt.share >= 0.5);
    const out = $("result");
    if (!hit) { out.textContent = ""; return; }
    const diff = Math.abs(hit.c - guess);
    out.textContent = t("resultFmt")(guess, hit.c, diff) + (diff <= 0.2 ? t("great") : diff <= 0.5 ? t("close") : t("far"));
    out.classList.toggle("ok", diff <= 0.5);
  }

  // ---------- JSON の書き出し（Lambda に渡す形） ----------
  function exportJson() {
    if (!state) return;
    const body = {
      schema: "random-graph/v1",
      n: state.n,
      p: state.p,
      seed: state.seed,
      mode: mode(),
      edges: state.edges
    };
    const blob = new Blob([JSON.stringify(body)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `graph-n${state.n}-seed${state.seed}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function applyLang() {
    document.documentElement.lang = lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.title = t("title");
    $("lang").textContent = t("lang");
    updateInputs();
    render();
    $("result").textContent = "";
  }

  // ---------- イベント ----------
  [nIn, pIn, guessIn].forEach((el) => el.addEventListener("input", updateInputs));
  document.querySelectorAll('input[name="mode"]').forEach((el) => el.addEventListener("change", render));
  $("gen").addEventListener("click", generate);
  $("export").addEventListener("click", exportJson);
  $("check").addEventListener("click", check);
  $("lang").addEventListener("click", () => { lang = lang === "ja" ? "en" : "ja"; applyLang(); });

  if (new URLSearchParams(location.search).get("lang") === "en") lang = "en";
  applyLang();
  generate();
})();
