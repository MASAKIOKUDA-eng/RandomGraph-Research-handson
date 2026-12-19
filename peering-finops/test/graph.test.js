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
