'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../graph.js');

function peering(a, b, code, region) {
  return {
    RequesterVpcInfo: { VpcId: a, OwnerId: '000000000000', CidrBlock: '10.0.0.0/16', Region: region || 'ap-northeast-1' },
    AccepterVpcInfo: { VpcId: b, OwnerId: '000000000000', CidrBlock: '10.1.0.0/16', Region: region || 'ap-northeast-1' },
    Status: { Code: code || 'active' },
  };
}

test('active なピアリングだけを数え、重複と不正な行を除く', () => {
  const inv = G.createInventory();
  inv.addJson(JSON.stringify({
    VpcPeeringConnections: [
      peering('vpc-0000000a', 'vpc-0000000b'),
      peering('vpc-0000000b', 'vpc-0000000a'),
      peering('vpc-0000000b', 'vpc-0000000c', 'deleted'),
      peering('not-a-vpc', 'vpc-0000000c'),
      null,
    ],
  }));
  const s = inv.summary();
  assert.equal(s.active, 1);
  assert.equal(s.inactive, 1);
  assert.equal(s.invalid, 2);
  const g = inv.toGraph();
  assert.equal(g.n, 2);
  assert.deepEqual(g.edges, [[0, 1]]);
});

test('番号に置き換えたグラフには元の ID やアカウント ID が残らない', () => {
  const inv = G.createInventory();
  inv.addJson(JSON.stringify({ VpcPeeringConnections: [peering('vpc-0123456789abcdef0', 'vpc-0000000b')] }));
  const text = JSON.stringify(inv.toGraph()) + JSON.stringify(inv.summary());
  assert.ok(!text.includes('vpc-'));
  assert.ok(!text.includes('000000000000'));
  assert.ok(!text.includes('10.0.0.0'));
});

test('形式の違う JSON と大きすぎる入力は読まない', () => {
  const inv = G.createInventory();
  assert.throws(() => inv.addJson('{'), /JSON/);
  assert.throws(() => inv.addJson('{"Vpcs": []}'), /VpcPeeringConnections/);
  assert.throws(() => inv.addJson('x'.repeat(5 * 1024 * 1024 + 1)), /5MB/);
});

test('連結成分と2ホップで届く組み合わせ', () => {
  // 0-1-2-3 の一列と、4-5、孤立した 6
  const g = { n: 7, edges: [[0, 1], [1, 2], [2, 3], [4, 5]] };
  const r = G.analyze(g);
  assert.equal(r.components, 3);
  assert.deepEqual(r.componentSizes, [4, 2, 1]);
  assert.equal(r.isolated, 1);
  assert.equal(r.pairsInComponents, 6 + 1);
  assert.equal(r.missingInComponents, 3); // 0-2, 1-3, 0-3
  assert.equal(r.twoHopOnly, 2); // 0-2, 1-3
  assert.equal(r.maxDegree, 2);
});

test('ハブ型では、ハブ以外の組み合わせがすべて2ホップで届く', () => {
  const edges = [];
  for (let i = 1; i < 6; i += 1) edges.push([0, i]);
  const r = G.analyze({ n: 6, edges });
  assert.equal(r.twoHopOnly, 10);
  assert.equal(r.missingInComponents, 10);
});

test('ランダムに作るグラフは同じ seed なら同じになり、平均の次数が近い', () => {
  const a = G.randomGraph(1000, 3, 42);
  const b = G.randomGraph(1000, 3, 42);
  assert.deepEqual(a.edges, b.edges);
  const r = G.analyze(a);
  assert.ok(Math.abs(r.meanDegree - 3) < 0.3);
  assert.throws(() => G.randomGraph(1, 1, 1));
});

test('月額の計算：ピアリングは AZ をまたぐ分の送受信、TGW は時間料金とデータ処理料', () => {
  const p = { attachments: 10, attachRate: 0.05, hours: 730, tgwProcRate: 0.02, peeringAzRate: 0.01, gb: 1000, crossAzShare: 0.5 };
  const c = G.monthlyCost(p);
  assert.equal(c.peering, 1000 * 0.5 * 0.01 * 2);
  assert.equal(c.tgwHourly, 10 * 0.05 * 730);
  assert.equal(c.tgwData, 1000 * 0.02);
  const series = G.costSeries(p, 2000, 4);
  assert.equal(series.length, 5);
  assert.equal(series[0].peering, 0);
});

test('検証用の小さな町（ハブ1つ＋家3つ）で期待する数字', () => {
  const inv = G.createInventory();
  inv.addJson(JSON.stringify({ VpcPeeringConnections: [
    peering('vpc-0000000a', 'vpc-0000000b'),
    peering('vpc-0000000a', 'vpc-0000000c'),
    peering('vpc-0000000a', 'vpc-0000000d'),
  ] }));
  const r = G.analyze(inv.toGraph());
  assert.equal(r.vpcs, 4);
  assert.equal(r.peeringPairs, 3);
  assert.equal(r.components, 1);
  assert.equal(r.pairsInComponents, 6);
  assert.equal(r.missingInComponents, 3);
  assert.equal(r.twoHopOnly, 3);
  assert.equal(r.maxDegree, 3);
  const c = G.monthlyCost({ attachments: 4, attachRate: 0.07, hours: 730, tgwProcRate: 0.02, peeringAzRate: 0.01, gb: 0, crossAzShare: 0.5 });
  assert.equal(c.peering, 0);
  assert.ok(Math.abs(c.tgw - 204.4) < 1e-9);
});

test('運用費：ピアリングの本数 × 1本あたりの運用費が、ピアリングの月額に加わる', () => {
  const base = { attachments: 4, attachRate: 0.07, hours: 730, tgwProcRate: 0.02, peeringAzRate: 0.01, gb: 1000, crossAzShare: 0.5 };
  const none = G.monthlyCost(base); // 運用費を入れなければ従来どおり
  assert.equal(none.peering, 10);
  assert.equal(none.peeringOps, 0);
  const c = G.monthlyCost(Object.assign({}, base, { peerings: 3, peeringOpsRate: 50 }));
  assert.equal(c.peeringData, 10);
  assert.equal(c.peeringOps, 150);
  assert.equal(c.peering, 160);
  const bad = G.monthlyCost(Object.assign({}, base, { peerings: -2, peeringOpsRate: -50 }));
  assert.equal(bad.peeringOps, 0);
});

// README の「町の形と費用」の数字：通信量 1000 GB／月、AZ をまたぐ割合 50%、運用費 50 USD／本、東京の単価
function verifyTownCost(peerings) {
  return G.monthlyCost({ attachments: 4, attachRate: 0.07, hours: 730, tgwProcRate: 0.02, peeringAzRate: 0.01,
    gb: 1000, crossAzShare: 0.5, peerings, peeringOpsRate: 50 });
}

test('ハブ型の町（3本）はピアリングが安い', () => {
  const c = verifyTownCost(3);
  assert.ok(Math.abs(c.peering - 160) < 1e-9);
  assert.ok(Math.abs(c.tgw - 224.4) < 1e-9);
  assert.ok(c.peering < c.tgw);
});

test('全結合の町（家4つ・6本）で期待する数字と、Transit Gateway が安いこと', () => {
  const inv = G.createInventory();
  const ids = ['vpc-0000000a', 'vpc-0000000b', 'vpc-0000000c', 'vpc-0000000d'];
  const list = [];
  for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) list.push(peering(ids[i], ids[j]));
  inv.addJson(JSON.stringify({ VpcPeeringConnections: list }));
  const r = G.analyze(inv.toGraph());
  assert.equal(r.vpcs, 4);
  assert.equal(r.peeringPairs, 6);
  assert.equal(r.components, 1);
  assert.equal(r.missingInComponents, 0);
  assert.equal(r.twoHopOnly, 0);
  assert.equal(r.maxDegree, 3);
  const c = verifyTownCost(r.peeringPairs);
  assert.ok(Math.abs(c.peering - 310) < 1e-9);
  assert.ok(c.tgw < c.peering);
});

// リージョンをまたぐ町：リージョンごとに取った JSON をまとめて読む。
// リージョンをまたぐピアリングは両方のファイルに出るが、1本として数える
function regionFile(region, list) {
  return JSON.stringify({ VpcPeeringConnections: list.filter((p) =>
    p.RequesterVpcInfo.Region === region || p.AccepterVpcInfo.Region === region) });
}
function crossPeering(a, ra, b, rb) {
  const p = peering(a, b);
  p.RequesterVpcInfo.Region = ra;
  p.AccepterVpcInfo.Region = rb;
  return p;
}

test('2リージョンの町（region）：ハブ同士をまたいでつなぐと、2つ経由しないと届かない組み合わせができる', () => {
  const T = 'ap-northeast-1';
  const O = 'ap-northeast-3';
  const list = [
    crossPeering('vpc-0000000a', T, 'vpc-0000000b', T), // hub-1 - house-a
    crossPeering('vpc-0000000c', O, 'vpc-0000000d', O), // hub-2 - house-b
    crossPeering('vpc-0000000a', T, 'vpc-0000000c', O), // hub-1 - hub-2（リージョンをまたぐ）
  ];
  const inv = G.createInventory();
  inv.addJson(regionFile(T, list));
  inv.addJson(regionFile(O, list));
  assert.equal(inv.summary().active, 3);
  const r = G.analyze(inv.toGraph());
  assert.equal(r.vpcs, 4);
  assert.equal(r.peeringPairs, 3);
  assert.equal(r.components, 1);
  assert.equal(r.missingInComponents, 3);
  assert.equal(r.twoHopOnly, 2); // 残りの1組（house-a と house-b）は2つ経由
  assert.equal(r.maxDegree, 2);
});

test('同じ VPC ID でもリージョンが違えば別の VPC として数える', () => {
  const inv = G.createInventory();
  inv.addJson(JSON.stringify({ VpcPeeringConnections: [
    crossPeering('vpc-0000000a', 'ap-northeast-1', 'vpc-0000000b', 'ap-northeast-1'),
    crossPeering('vpc-0000000a', 'ap-northeast-3', 'vpc-0000000b', 'ap-northeast-3'),
  ] }));
  const r = G.analyze(inv.toGraph());
  assert.equal(r.vpcs, 4);
  assert.equal(r.components, 2);
});

test('VPC 10個・3リージョンの町（ten）で期待する数字', () => {
  const T = 'ap-northeast-1';
  const O = 'ap-northeast-3';
  const S = 'ap-northeast-2';
  const id = (i) => 'vpc-' + String(i).padStart(8, '0');
  const where = [T, T, T, T, O, O, O, S, S, S];
  const pairs = [[0, 1], [0, 2], [0, 3], [4, 5], [4, 6], [4, 7], [4, 8], [4, 9], [0, 4]];
  const list = pairs.map(([a, b]) => crossPeering(id(a), where[a], id(b), where[b]));
  const inv = G.createInventory();
  for (const reg of [T, O, S]) inv.addJson(regionFile(reg, list));
  assert.equal(inv.summary().active, 9);
  const r = G.analyze(inv.toGraph());
  assert.equal(r.vpcs, 10);
  assert.equal(r.peeringPairs, 9);
  assert.equal(r.components, 1);
  assert.equal(r.pairsInComponents, 45);
  assert.equal(r.missingInComponents, 36); // 80.0%
  assert.equal(r.twoHopOnly, 21);
  assert.equal(r.maxDegree, 6);
});

test('比べる単位：時間・日・週・月に換算しても、どちらが安いかは変わらない', () => {
  const p = { attachments: 4, attachRate: 0.07, hours: 730, tgwProcRate: 0.02, peeringAzRate: 0.01,
    gb: 1000, crossAzShare: 0.5, peerings: 6, peeringOpsRate: 50 };
  const month = G.periodCost(p, 'month');
  assert.ok(Math.abs(month.peering - 310) < 1e-9);
  assert.ok(Math.abs(month.tgw - 224.4) < 1e-9);
  assert.equal(month.gb, 1000);
  const hour = G.periodCost(p, 'hour');
  assert.ok(Math.abs(hour.tgwHourly - 0.28) < 1e-9); // アタッチメント 4 × 0.07 USD
  assert.ok(Math.abs(hour.tgw - 224.4 / 730) < 1e-9);
  assert.ok(Math.abs(hour.gb - 1000 / 730) < 1e-9);
  const day = G.periodCost(p, 'day');
  assert.ok(Math.abs(day.tgwHourly - 0.28 * 24) < 1e-9);
  assert.ok(Math.abs(day.peering - (310 * 24) / 730) < 1e-9);
  const week = G.periodCost(p, 'week');
  assert.ok(Math.abs(week.peeringOps - (300 * 168) / 730) < 1e-9);
  for (const c of [hour, day, week, month]) assert.ok(c.tgw < c.peering);
  assert.throws(() => G.periodCost(p, 'year'), /比べる単位/);
});

test('比べる単位を指定したグラフの系列は、横軸も縦軸も換算する', () => {
  const p = { attachments: 4, attachRate: 0.07, hours: 730, tgwProcRate: 0.02, peeringAzRate: 0.01, crossAzShare: 0.5 };
  const m = G.costSeries(p, 730, 2);
  const h = G.costSeries(p, 730, 2, 'hour');
  assert.equal(h.length, 3);
  assert.ok(Math.abs(h[2].gb - 1) < 1e-9);
  assert.ok(Math.abs(h[2].tgw - m[2].tgw / 730) < 1e-9);
  assert.equal(G.periodFactor('month', 720), 1);
  assert.equal(G.periodFactor('week', 0), 168 / 730); // 1か月の時間が不正なら 730 とみなす
});

test('つながり方の図：リージョンを番号ごとに持ち、配置は毎回同じで図の中に収まる', () => {
  const inv = G.createInventory();
  inv.addJson(JSON.stringify({ VpcPeeringConnections: [
    crossPeering('vpc-0000000a', 'ap-northeast-1', 'vpc-0000000b', 'ap-northeast-1'),
    crossPeering('vpc-0000000a', 'ap-northeast-1', 'vpc-0000000c', 'ap-northeast-3'),
  ] }));
  const g = inv.toGraph();
  assert.deepEqual(g.regions, ['ap-northeast-1', 'ap-northeast-1', 'ap-northeast-3']);
  assert.ok(!JSON.stringify(g).includes('vpc-'));
  const p1 = G.layout(g, 960, 480);
  const p2 = G.layout(g, 960, 480);
  assert.deepEqual(p1, p2);
  for (const p of p1) {
    assert.ok(p.x >= 0 && p.x <= 960 && p.y >= 0 && p.y <= 480);
  }
});

test('つながり方の図：リージョンのないランダムなグラフも配置でき、多すぎると配置しない', () => {
  const g = G.randomGraph(60, 2, 1);
  const pos = G.layout(g, 960, 480);
  assert.equal(pos.length, 60);
  assert.ok(pos.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.throws(() => G.layout(G.randomGraph(G.MAX_LAYOUT + 1, 1, 1), 960, 480), /配置しません/);
});
