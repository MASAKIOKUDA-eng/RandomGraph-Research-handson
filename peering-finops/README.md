# VPC ピアリングの棚卸しと費用の比較

`aws ec2 describe-vpc-peering-connections` の出力を読み込み、次の2つを表示するブラウザのページです。

- 棚卸し：VPC の数、ピアリングの本数、連結成分、同じ連結成分にいるのに直接ピアリングがない組み合わせ（そのうち1つ経由すれば届くもの）、次数の分布、クォータ（既定50、上限125）に近い VPC
- つながり方の図：VPC を点、ピアリングを線で描く（リージョンごとに色分け、リージョンをまたぐピアリングは点線）。点をクリックすると、その VPC から直接通信できる VPC と、同じかたまりにいるのに直接は届かない VPC（赤い枠）を見分けられる。VPC が300個までのときに表示する
- 費用の比較：同じ VPC を Transit Gateway につないだ場合の費用の目安を、今のピアリングと並べる。1時間・1日・1週間・1か月あたりで切り替えられる

環境のデータがなくても、VPC の数と平均のピアリング数からランダムに作って試せます（G(n, p)）。

## 使い方

1. 読み取りだけの権限で、リージョンごとに一覧を取ります（2026年12月時点の AWS CLI v2）

   ```bash
   aws ec2 describe-vpc-peering-connections --region ap-northeast-1 --output json > peering-apne1.json
   ```

2. このフォルダの `index.html` をブラウザで開き、ファイルを選びます。`file://` で開けないブラウザでは、このフォルダで `python3 -m http.server 8000 --bind 127.0.0.1` を実行して `http://127.0.0.1:8000/` を開きます
3. 費用の単価の既定値は、Transit Gateway がアジアパシフィック（東京）の料金ページの値（アタッチメント 0.07 USD／時間、データ処理 0.02 USD／GB、2026年12月16日に確認）、ピアリングの AZ 間転送がドキュメントの例の値（0.01 USD／GB、片方向）です。使うリージョンの値は料金ページか AWS Pricing Calculator で確認して書き換えてください

`sample/peering-sample.json` は架空の ID で作ったサンプルです。

## ピアリングがない環境で試す（検証用の小さな町）

`verify/` のスクリプトで、検証用の VPC とピアリングを作って試せます。AWS CloudShell での実行を想定しています。町の形は4種類から選べます。

| 町の形 | リージョン | 作るもの | 見どころ |
|---|---|---|---|
| `hub`（既定） | 1つ | ハブ1つ＋家3つ、ハブから3本 | ピアリングが安い町（下の「町の形と費用」） |
| `mesh` | 1つ | 家4つをすべてつなぐ6本 | Transit Gateway が安い町（同上） |
| `region` | 2つ | 各リージョンにハブ1つ＋家1つ。ハブ同士をリージョンをまたいでつなぐ（VPC 4つ・3本） | リージョンをまたぐピアリングの棚卸し。家同士は2つ経由しないと届かない |
| `ten` | 3つ | VPC 10個。ハブ2つに家8つ（1つ目のリージョンにハブ＋家3つ、2つ目にハブ＋家2つ、3つ目に家3つ）、9本 | VPC が10個になると、つながっていても届かない組み合わせが8割になる |

`hub` と `mesh` は VPC の数が同じ4つなので、Transit Gateway の月額はどちらの町でも同じです。違いはピアリングの本数だけです。

`region` と `ten` は、2つ目・3つ目のリージョンを既定で大阪（ap-northeast-3）とソウル（ap-northeast-2）にしています。VPC は既定で1リージョン5つまで（デフォルト VPC を含む）なので、`ten` は10個を3つのリージョンに分けています。

CloudShell には、このリポジトリのファイルは入っていません。次の順に進めます。

1. CloudShell でリポジトリを取得し、`peering-finops` フォルダに移ります

   ```bash
   git clone --depth 1 https://github.com/MASAKIOKUDA-eng/RandomGraph-Research-handson.git
   cd RandomGraph-Research-handson/peering-finops
   git rev-parse HEAD                         # 取得したコミットを控えておく
   less verify/create.sh verify/delete.sh     # 実行する前に中身を確認する
   ```

2. 町を作り、一覧を取ります（以降のコマンドはすべて `peering-finops` フォルダで実行します）

   ```bash
   bash verify/create.sh ap-northeast-1 hub    # ハブ型の町を作る（yes で確定）
   # bash verify/create.sh ap-northeast-1 mesh # 全結合の町を作るときはこちら
   aws ec2 describe-vpc-peering-connections --region ap-northeast-1 \
     --filters Name=tag:Project,Values=peering-finops-verify --output json > peering-verify.json
   ```

   `region` と `ten` は、リージョンごとに一覧を取ります（`create.sh` の最後に、取るためのコマンドが表示されます）。

   ```bash
   bash verify/create.sh ap-northeast-1 ten    # 3リージョンに VPC 10個の町を作る（yes で確定）
   # bash verify/create.sh ap-northeast-1 region                # 2リージョンの町（2つ目は既定で大阪）
   # bash verify/create.sh ap-northeast-1 ten us-east-1 us-west-2 # 2つ目・3つ目のリージョンを変えるとき
   for r in ap-northeast-1 ap-northeast-3 ap-northeast-2; do
     aws ec2 describe-vpc-peering-connections --region "$r" \
       --filters Name=tag:Project,Values=peering-finops-verify --output json > "peering-verify-$r.json"
   done
   ```

3. CloudShell の右上の「アクション」→「ファイルのダウンロード」で、`RandomGraph-Research-handson/peering-finops/peering-verify.json`（`region` と `ten` は `peering-verify-<リージョン>.json` をすべて）を PC に保存し、「使い方」の手順2でアプリに読み込みます。複数のファイルはまとめて選びます。リージョンをまたぐピアリングは両方のリージョンのファイルに出ますが、アプリは1本として数えます

4. 確認が終わったら、すぐに町と JSON を消します

   ```bash
   bash verify/delete.sh ap-northeast-1      # 消す（yes で確定）
   rm -f peering-verify.json
   # region と ten は、作ったリージョンをすべて指定する（create.sh の最後に表示されます）
   # bash verify/delete.sh ap-northeast-1 ap-northeast-3 ap-northeast-2
   # rm -f peering-verify-*.json
   ```

   PC に保存した JSON ファイルも消してください（アカウント ID が入っています）。

   もう一方の町を試すときは、先に `delete.sh` で今の町を消してから、手順2からやり直します（町は一度に1つだけ作れます）。

- サブネット、インターネットゲートウェイ、インスタンスは作らず、通信もしません
- 作るものには `Project=peering-finops-verify`、`RunId`、`Shape`（町の形）のタグを付け、消すときはこのタグが付いたもの（デフォルト VPC を除く）だけを対象にします。リージョンをまたぐピアリングは、作るときのタグが相手のリージョン側には付かないため、相手のリージョンでも同じタグを付けます
- VPC は既定で1リージョン5つまで（デフォルト VPC を含む）です。リージョンごとに数え、超える場合は作る前に止まります
- CIDR は VPC ごとに `10.250.<番号>.0/24`（`10.250.0.0/24`〜`10.250.9.0/24`）を使います。リージョンをまたぐピアリングでも重なりません
- VPC とピアリングだけなら料金はかかりません。通信しないので、リージョン間の転送料もかかりません
- 必要な権限：`ec2:CreateVpc`、`ec2:CreateTags`、`ec2:DescribeVpcs`、`ec2:CreateVpcPeeringConnection`、`ec2:AcceptVpcPeeringConnection`、`ec2:DescribeVpcPeeringConnections`、`ec2:DeleteVpcPeeringConnection`、`ec2:DeleteVpc`、`servicequotas:GetServiceQuota`（読めなければ上限を5として扱います）

### 期待する結果

| 項目 | `hub` | `mesh` | `region` | `ten` |
|---|---|---|---|---|
| VPC | 4 | 4 | 4 | 10 |
| ピアリング | 3 | 6 | 3 | 9 |
| 連結成分 | 1 | 1 | 1 | 1 |
| 同じ成分なのに直接ピアリングがない組み合わせ | 3（50.0%） | 0 | 3（50.0%） | 36（80.0%） |
| そのうち1つ経由で届く組み合わせ | 3 | 0 | 2 | 21 |
| いちばん多いピアリング数 | 3 | 3 | 2 | 6 |

`region` は `hub` と VPC・ピアリングの数が同じですが、つなぎ方が違うため、家同士（house-a と house-b）の1組は2つ経由しないと届きません。

### 町の形と費用

アプリの「費用の比較」に次の値を入れると、町によって安い方が入れ替わります（単価は既定値のまま、東京）。

- VPC 間の通信量：1000 GB／月（既定値）
- そのうち AZ をまたぐ割合：50%（既定値）
- ピアリング1本あたりの運用費：50 USD／月

| 月額 | `hub`（3本） | `mesh`（6本） |
|---|---|---|
| ピアリング | 160.00 USD（転送料 10 ＋ 運用費 150） | 310.00 USD（転送料 10 ＋ 運用費 300） |
| Transit Gateway | 224.40 USD（アタッチメント 204.40 ＋ データ処理 20） | 224.40 USD |
| 安い方 | ピアリング | Transit Gateway |

運用費を 0 にすると、どちらの町でもピアリングが安くなります。1GB あたりの単価はピアリングが最大 0.02 USD（送受信）、Transit Gateway が 0.02 USD で、その上に Transit Gateway にはアタッチメントの時間料金がかかるためです。4 VPC のこの条件では、運用費が1本あたり約 35.7 USD を超えると `mesh` で、約 71.5 USD を超えると `hub` でも Transit Gateway が安くなります。

これらの数字は `test/graph.test.js` で確認しています。

アプリの費用の比較は、同じリージョンの中だけを前提にしています。`region` と `ten` のようにリージョンをまたぐ場合は、ピアリングにリージョン間の転送料がかかり、Transit Gateway もリージョンごとに必要で、Transit Gateway 同士のピアリングも要ります。これらはアプリに入っていないため、`region` と `ten` は棚卸しの確認に使ってください。

## 安全のための設計

- 外部と通信しません。Content Security Policy で `connect-src 'none'` にしていて、外部のライブラリも読み込みません
- VPC ID は読み込んだ時点で番号に置き換え、元の ID は保持しません。アカウント ID、CIDR、タグは読みません。つながり方の図にも、読み込んだ順の番号とリージョン名だけを表示します
- 表示は `textContent` と DOM の組み立てだけで行い、HTML の文字列を使いません
- 1ファイル5MBまで、VPC は3000個までにしています。ブラウザの保存領域（localStorage）も使いません
- 取った JSON ファイルにはアカウント ID や CIDR が入っています。リポジトリやチャットに貼らず、使い終わったら消してください

## 費用の計算

| 構成 | 月額の目安 |
|---|---|
| ピアリング | 通信量 × AZ をまたぐ割合 × AZ 間の転送料 × 2（送信と受信） ＋ ピアリングの本数 × 1本あたりの運用費 |
| Transit Gateway | VPC の数 × アタッチメントの時間料金 × 1か月の時間 ＋ 通信量 × データ処理料 |

- 同じ AZ の中のピアリングの通信は無料です。Transit Gateway を通る同じリージョン内の AZ 間の転送も無料です
- 「1本あたりの運用費」は AWS の料金ではなく、ルートテーブルやセキュリティグループの管理など、ピアリング1本を保つ手間を金額にした見積もりです。既定値は 0 です。自分の組織の工数と単価から決めてください
- 「比べる単位」で1時間・1日・1週間・1か月あたりに切り替えられます。通信量と運用費は1か月あたりの値で入れ、通信と運用の手間が期間の中で均等に起きるとみなして「その単位の時間 ÷ 1か月の時間」を掛けます（1日は24時間、1週間は168時間、1か月は「1か月の時間」の値）。どの項目も時間に比例するので、どちらが安いかは単位を変えても変わりません。グラフの横軸（GB）も同じ単位に換算します
- リージョンをまたぐ通信、Transit Gateway 本体の料金、Transit Gateway を管理する手間は入っていません。請求額の予測ではなく、構成を比べるための目安です

## テスト

依存はありません。このフォルダで、Node.js 22 の標準のテストを実行します。

```bash
node --test
```
