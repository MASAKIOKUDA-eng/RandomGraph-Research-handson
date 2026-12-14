# RandomGraph-Research-handson

AWS Community Builders Advent Calendar 2026（12/16）の記事「ランダムグラフネットワークを AWS リソースとゲームで体感してみよう」の資材です。VPC を点、VPC ピアリングを線に見立てたランダムグラフ（Erdős–Rényi モデル）を、ブラウザのゲームと Amazon Neptune Serverless で試します。

```text
game/          ゲーム（静的ファイル。外部のライブラリと CDN を使わない）
cdk/           CDK アプリ（cdkd でデプロイする）
  lib/game-hosting-stack.ts   S3（非公開）+ CloudFront（OAC、HTTPS、セキュリティヘッダー）
  lib/graph-lab-stack.ts      VPC（NAT なし）+ Neptune Serverless + 集計用 Lambda
  lambda/graph-lab/index.ts   グラフの投入と集計（openCypher）
samples/       Lambda に渡すイベントの例
```

## ゲームだけ試す

`game/index.html` をブラウザで開くと、そのまま遊べます。計算はすべてブラウザの中で行い、データはどこにも送りません。ローカルで HTTP サーバーを使う場合は `python3 -m http.server -d game 8000` で `http://localhost:8000/` を開きます。

## AWS で動かす

### 料金の目安

| リソース | 料金の考え方 |
|---|---|
| Neptune Serverless | 最小 1 NCU。0 まで縮まないので、クラスターがある間は課金が続く。東京で約 0.19 USD/時間（1か月つけっぱなしで約 140 USD）。デプロイ前に AWS Pricing Calculator で単価を確認する |
| S3、CloudFront、Lambda | 検証で触る量ならごくわずか |
| NAT ゲートウェイ | 作らない |

**Neptune のスタック（RandomGraphLabStack）は検証のときだけ作り、終わったらすぐ消してください。**

### 前提

- Node.js 22.12 以上
- AWS CLI と、デプロイ先のアカウントの一時的な認証情報（IAM Identity Center など。アクセスキーを使わない）
- `cdkd bootstrap` を一度実行していること（アカウントとリージョンごとに1回）

### 手順

1. 依存を入れる（版は `package-lock.json` で固定。依存のインストールスクリプトは `.npmrc` で止めている）

   ```bash
   cd cdk
   npm ci
   npx cdkd bootstrap
   ```

2. ゲームを配信する（残してよい）

   ```bash
   npx cdkd deploy RandomGraphGameStack
   ```

   予算アラートを付ける場合は `-c budgetEmail=<通知先>` を付けます（メールアドレスはコマンドにだけ書き、リポジトリに書かない）。予算はタグ `project=randomgraph-research-handson` で絞り込むので、Billing のコスト配分タグで `project` を有効にしてください。

3. Neptune の検証環境を作る

   ```bash
   time npx cdkd deploy RandomGraphLabStack
   ```

4. ゲームで「JSON を書き出す」を押して保存したファイルを、Lambda に入れて集計する

   ```bash
   FN=<出力の QueryFunctionName>
   jq '{action: "load", graph: .}' graph-n60-seed123.json > load.json
   aws lambda invoke --function-name "$FN" --cli-binary-format raw-in-base64-out --payload file://load.json load-out.json
   aws lambda invoke --function-name "$FN" --cli-binary-format raw-in-base64-out --payload file://../samples/analyze.json analyze-out.json
   cat analyze-out.json
   ```

   `analyze` は、VPC とピアリングの数、連結成分の数と大きさ、ピアリングだけで通信できる組み合わせと中継できる場合の組み合わせ、1つ経由すれば届くのに直接のピアリングがない組み合わせの数、次数の分布を返します。

5. 片付ける（必ず実行する）

   ```bash
   time npx cdkd destroy RandomGraphLabStack
   ```

   ゲームの配信も消す場合は `npx cdkd destroy --all` です。

### cdkd について

[cdkd](https://github.com/go-to-k/cdkd)（CDK Direct）は、CloudFormation を通さずに CDK アプリをデプロイする OSS です。作者は、開発や検証には cdkd、本番には AWS CDK CLI を使うよう案内しています。このリポジトリも検証用として使います。

## セキュリティ

- S3 はパブリックアクセスをすべてブロックし、CloudFront の OAC からだけ読める。HTTPS だけで、CSP、HSTS、nosniff、frame-options、referrer-policy のヘッダーを付ける
- Neptune はプライベートサブネットに置き、IAM 認証とストレージの暗号化を有効にする。セキュリティグループは Lambda からの 8182 番だけを許可する
- VPC にはインターネットゲートウェイも NAT ゲートウェイもない。Lambda は Neptune にだけ通信できる
- Lambda には関数 URL を付けない。IAM の権限はこのクラスターへの openCypher の読み書きと削除だけ。入力の JSON は形と範囲を確かめてから使う（VPC は200まで）
- Neptune の削除保護は、学習用で `cdkd destroy` で消すために外している。本番では有効にしてください
- 依存は版を完全に固定し、`package-lock.json` をコミットする
