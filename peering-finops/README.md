# VPC ピアリングの棚卸しと費用の比較

`aws ec2 describe-vpc-peering-connections` の出力を読み込み、次の2つを表示するブラウザのページです。

- 棚卸し：VPC の数、ピアリングの本数、連結成分、同じ連結成分にいるのに直接ピアリングがない組み合わせ（そのうち1つ経由すれば届くもの）、次数の分布、クォータ（既定50、上限125）に近い VPC
- 費用の比較：同じ VPC を Transit Gateway につないだ場合の月額の目安を、今のピアリングと並べる

環境のデータがなくても、VPC の数と平均のピアリング数からランダムに作って試せます（G(n, p)）。

## 使い方

1. 読み取りだけの権限で、リージョンごとに一覧を取ります（2026年12月時点の AWS CLI v2）

   ```bash
   aws ec2 describe-vpc-peering-connections --region ap-northeast-1 --output json > peering-apne1.json
   ```

2. このフォルダの `index.html` をブラウザで開き、ファイルを選びます。`file://` で開けないブラウザでは、このフォルダで `python3 -m http.server 8000 --bind 127.0.0.1` を実行して `http://127.0.0.1:8000/` を開きます
3. 費用の単価は、使うリージョンの値を AWS Pricing Calculator で確認して書き換えます。既定値は料金ページとドキュメントの例の値です

`sample/peering-sample.json` は架空の ID で作ったサンプルです。

## 安全のための設計

- 外部と通信しません。Content Security Policy で `connect-src 'none'` にしていて、外部のライブラリも読み込みません
- VPC ID は読み込んだ時点で番号に置き換え、元の ID は保持しません。アカウント ID、CIDR、タグは読みません
- 表示は `textContent` と DOM の組み立てだけで行い、HTML の文字列を使いません
- 1ファイル5MBまで、VPC は3000個までにしています。ブラウザの保存領域（localStorage）も使いません
- 取った JSON ファイルにはアカウント ID や CIDR が入っています。リポジトリやチャットに貼らず、使い終わったら消してください

## 費用の計算

| 構成 | 月額の目安 |
|---|---|
| ピアリング | 通信量 × AZ をまたぐ割合 × AZ 間の転送料 × 2（送信と受信） |
| Transit Gateway | VPC の数 × アタッチメントの時間料金 × 1か月の時間 ＋ 通信量 × データ処理料 |

- 同じ AZ の中のピアリングの通信は無料です。Transit Gateway を通る同じリージョン内の AZ 間の転送も無料です
- リージョンをまたぐ通信、Transit Gateway 本体の料金、ピアリングを管理する手間は入っていません。請求額の予測ではなく、構成を比べるための目安です

## テスト

依存はありません。このフォルダで、Node.js 22 の標準のテストを実行します。

```bash
node --test
```
