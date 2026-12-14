// Neptune Serverless に、ゲームで作ったランダムグラフを入れて集計する Lambda。
// 関数 URL は作らず、著者の IAM 権限で `aws lambda invoke` して使う。
//
// イベント：
//   { "action": "load",    "graph": <ゲームが書き出した JSON> }
//   { "action": "analyze" }
//   { "action": "clear" }
import { NeptunedataClient, ExecuteOpenCypherQueryCommand } from "@aws-sdk/client-neptunedata";

const endpoint = process.env.NEPTUNE_ENDPOINT;
const MAX_NODES = Number(process.env.MAX_NODES ?? "200");

// IAM 認証（SigV4）は SDK が付ける。Lambda の実行ロールの一時的な認証情報を使う
const client = new NeptunedataClient({ endpoint });

type Graph = { schema: "random-graph/v1"; n: number; p: number; seed: number; mode: string; edges: [number, number][] };
type Event = { action: "load"; graph: unknown } | { action: "analyze" } | { action: "clear" };

async function cypher<T = Record<string, unknown>>(query: string, parameters?: Record<string, unknown>): Promise<T[]> {
  const out = await client.send(
    new ExecuteOpenCypherQueryCommand({
      openCypherQuery: query,
      parameters: parameters ? JSON.stringify(parameters) : undefined,
    }),
  );
  return (out.results ?? []) as T[];
}

// 入力は信用しない。形、型、範囲、重複を確かめてから使う
function validate(input: unknown): Graph {
  if (typeof input !== "object" || input === null) throw new Error("graph must be an object");
  const g = input as Record<string, unknown>;
  if (g.schema !== "random-graph/v1") throw new Error("unsupported schema");
  const n = g.n;
  if (!Number.isInteger(n) || (n as number) < 2 || (n as number) > MAX_NODES) throw new Error(`n must be an integer between 2 and ${MAX_NODES}`);
  const p = g.p;
  if (typeof p !== "number" || !(p >= 0 && p <= 1)) throw new Error("p must be between 0 and 1");
  if (!Number.isInteger(g.seed)) throw new Error("seed must be an integer");
  if (g.mode !== "peering" && g.mode !== "transit") throw new Error("mode must be peering or transit");
  if (!Array.isArray(g.edges)) throw new Error("edges must be an array");
  const maxEdges = ((n as number) * ((n as number) - 1)) / 2;
  if (g.edges.length > maxEdges) throw new Error("too many edges");
  const seen = new Set<string>();
  const edges: [number, number][] = [];
  for (const e of g.edges) {
    if (!Array.isArray(e) || e.length !== 2) throw new Error("each edge must be [a, b]");
    const [a, b] = e;
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= (n as number) || b >= (n as number) || a === b) {
      throw new Error("edge endpoints must be distinct integers in [0, n)");
    }
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (seen.has(key)) throw new Error("duplicate edge");
    seen.add(key);
    edges.push(a < b ? [a, b] : [b, a]);
  }
  return { schema: "random-graph/v1", n: n as number, p, seed: g.seed as number, mode: g.mode, edges };
}

async function clear() {
  await cypher("MATCH (v:Vpc) DETACH DELETE v");
}

async function load(graph: Graph) {
  await clear();
  const ids = Array.from({ length: graph.n }, (_, i) => i);
  await cypher("UNWIND $ids AS id CREATE (:Vpc {id: id})", { ids });
  // 1回のクエリが大きくなりすぎないよう、500本ずつ入れる
  for (let i = 0; i < graph.edges.length; i += 500) {
    const chunk = graph.edges.slice(i, i + 500).map(([a, b]) => ({ a, b }));
    await cypher(
      "UNWIND $edges AS e MATCH (a:Vpc {id: e.a}), (b:Vpc {id: e.b}) CREATE (a)-[:PEERING]->(b)",
      { edges: chunk },
    );
  }
  return { loaded: { vpcs: graph.n, peerings: graph.edges.length, p: graph.p, seed: graph.seed } };
}

// 連結成分は、Neptune から辺を読み出して Union-Find で数える
// （Neptune Database の openCypher には連結成分のアルゴリズムがないため。アルゴリズムは Neptune Analytics にある）
function components(n: number, edges: { a: number; b: number }[]) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  for (const { a, b } of edges) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }
  const sizes = new Map<number, number>();
  for (let i = 0; i < n; i++) sizes.set(find(i), (sizes.get(find(i)) ?? 0) + 1);
  return [...sizes.values()].sort((x, y) => y - x);
}

async function analyze() {
  const [{ vpcs }] = await cypher<{ vpcs: number }>("MATCH (v:Vpc) RETURN count(v) AS vpcs");
  const [{ peerings }] = await cypher<{ peerings: number }>("MATCH (:Vpc)-[r:PEERING]->(:Vpc) RETURN count(r) AS peerings");

  // 次数（1つの VPC が持つピアリングの数）の分布
  const degree = await cypher<{ degree: number; vpcs: number }>(
    "MATCH (v:Vpc) OPTIONAL MATCH (v)-[r:PEERING]-() WITH v, count(r) AS degree " +
      "RETURN degree, count(v) AS vpcs ORDER BY degree",
  );

  // ピアリングが推移しないことの確認：
  // 共通の相手を経由すれば届くのに、直接のピアリングがない組み合わせを数える
  const [{ twoHopOnly }] = await cypher<{ twoHopOnly: number }>(
    "MATCH (a:Vpc)-[:PEERING]-(:Vpc)-[:PEERING]-(c:Vpc) " +
      "WHERE a.id < c.id AND NOT (a)-[:PEERING]-(c) " +
      "RETURN count(DISTINCT [a.id, c.id]) AS twoHopOnly",
  );

  const edges = await cypher<{ a: number; b: number }>("MATCH (x:Vpc)-[:PEERING]->(y:Vpc) RETURN x.id AS a, y.id AS b");
  const sizes = components(vpcs, edges);
  const pairs = (m: number) => (m * (m - 1)) / 2;

  return {
    vpcs,
    peerings,
    averagePeerings: vpcs ? (2 * peerings) / vpcs : 0,
    components: sizes.length,
    largestComponent: sizes[0] ?? 0,
    reachablePairs: {
      peering: peerings, // 直接つながった組み合わせだけ
      transitive: sizes.reduce((s, m) => s + pairs(m), 0), // Transit Gateway のように中継できる場合
      all: pairs(vpcs),
    },
    pairsReachableOnlyViaOneHop: twoHopOnly,
    degreeDistribution: degree,
  };
}

export const handler = async (event: Event) => {
  if (!endpoint) throw new Error("NEPTUNE_ENDPOINT is not set");
  switch (event?.action) {
    case "load":
      return load(validate(event.graph));
    case "analyze":
      return analyze();
    case "clear":
      await clear();
      return { cleared: true };
    default:
      throw new Error("action must be load, analyze or clear");
  }
};
