#!/usr/bin/env bash
# 検証用の小さな町を作る：VPC 4つ（ハブ1つ＋家3つ）と、ハブから3本のピアリング
# - サブネット、インターネットゲートウェイ、インスタンスは作らない（通信しない）
# - 作ったものにはすべて Project=peering-finops-verify と RunId のタグを付ける
# - 使い方：peering-finops フォルダで bash verify/create.sh [リージョン]（既定は ap-northeast-1）
set -euo pipefail

REGION="${1:-ap-northeast-1}"
TAG_VALUE="peering-finops-verify"
RUN_ID="$(date -u +%Y%m%d%H%M%S)"
CIDRS=("10.250.0.0/24" "10.250.1.0/24" "10.250.2.0/24" "10.250.3.0/24")
NAMES=("hub" "house-a" "house-b" "house-c")

if ! [[ "$REGION" =~ ^[a-z]{2}(-[a-z]+)+-[0-9]{1,2}$ ]]; then
  echo "リージョン名の形式が違います: $REGION" >&2
  exit 1
fi

tags() {
  # $1: リソースの種類、$2: Name タグ
  printf 'ResourceType=%s,Tags=[{Key=Project,Value=%s},{Key=RunId,Value=%s},{Key=Name,Value=%s}]' \
    "$1" "$TAG_VALUE" "$RUN_ID" "$2"
}

# 前回の検証用が残っていたら止める
left=$(aws ec2 describe-vpcs --region "$REGION" \
  --filters "Name=tag:Project,Values=$TAG_VALUE" --query 'length(Vpcs)' --output text)
if [ "$left" != "0" ]; then
  echo "検証用の VPC が ${left} 個残っています。先に bash verify/delete.sh ${REGION} を実行してください" >&2
  exit 1
fi

# VPC の数の上限を確かめる（既定は1リージョン5つ。デフォルト VPC も数える）
count=$(aws ec2 describe-vpcs --region "$REGION" --query 'length(Vpcs)' --output text)
quota=$(aws service-quotas get-service-quota --region "$REGION" --service-code vpc \
  --quota-code L-F678F1CE --query 'Quota.Value' --output text 2>/dev/null || echo 5)
quota=${quota%.*}
if [ $((count + 4)) -gt "$quota" ]; then
  echo "VPC が上限を超えます（今 ${count} 個、上限 ${quota} 個、追加 4 個）。使っていない VPC を消すか、上限の引き上げを検討してください" >&2
  exit 1
fi

echo "リージョン ${REGION} に、検証用の VPC 4つとピアリング 3本を作ります（RunId=${RUN_ID}）。"
echo "CIDR: ${CIDRS[*]}"
read -r -p "よろしければ yes と入力してください: " answer
if [ "$answer" != "yes" ]; then
  echo "中止しました"
  exit 1
fi

trap 'echo "途中で止まりました。bash verify/delete.sh ${REGION} で、作った分を消してください" >&2' ERR

vpc_ids=()
for i in 0 1 2 3; do
  id=$(aws ec2 create-vpc --region "$REGION" --cidr-block "${CIDRS[$i]}" \
    --tag-specifications "$(tags vpc "pfv-${NAMES[$i]}")" \
    --query 'Vpc.VpcId' --output text)
  vpc_ids+=("$id")
  echo "VPC を作りました: pfv-${NAMES[$i]}"
done
aws ec2 wait vpc-available --region "$REGION" --vpc-ids "${vpc_ids[@]}"

# ハブ（0番）から家（1〜3番）へピアリングを作り、同じアカウントなので自分で承認する
for i in 1 2 3; do
  pcx=$(aws ec2 create-vpc-peering-connection --region "$REGION" \
    --vpc-id "${vpc_ids[0]}" --peer-vpc-id "${vpc_ids[$i]}" \
    --tag-specifications "$(tags vpc-peering-connection "pfv-hub-${NAMES[$i]}")" \
    --query 'VpcPeeringConnection.VpcPeeringConnectionId' --output text)
  aws ec2 wait vpc-peering-connection-exists --region "$REGION" --vpc-peering-connection-ids "$pcx"
  aws ec2 accept-vpc-peering-connection --region "$REGION" --vpc-peering-connection-id "$pcx" >/dev/null
  echo "ピアリングを作りました: hub - ${NAMES[$i]}"
done

trap - ERR
cat <<EOF

完了しました。次のコマンドで一覧を取り、アプリで読み込んでください。
  aws ec2 describe-vpc-peering-connections --region ${REGION} --filters Name=tag:Project,Values=${TAG_VALUE} --output json > peering-verify.json

確認が終わったら、すぐに消してください。
  bash verify/delete.sh ${REGION}
EOF
