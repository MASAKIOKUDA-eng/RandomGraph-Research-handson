#!/usr/bin/env bash
# create.sh で作った検証用の VPC とピアリングを消す
# - Project=peering-finops-verify のタグが付いたものだけを対象にする。デフォルト VPC は対象にしない
# - 使い方：peering-finops フォルダで bash verify/delete.sh [リージョン]（既定は ap-northeast-1）
set -euo pipefail

REGION="${1:-ap-northeast-1}"
TAG_VALUE="peering-finops-verify"

if ! [[ "$REGION" =~ ^[a-z]{2}(-[a-z]+)+-[0-9]{1,2}$ ]]; then
  echo "リージョン名の形式が違います: $REGION" >&2
  exit 1
fi

read -r -a pcxs <<< "$(aws ec2 describe-vpc-peering-connections --region "$REGION" \
  --filters "Name=tag:Project,Values=$TAG_VALUE" \
            "Name=status-code,Values=active,pending-acceptance,provisioning,initiating-request" \
  --query 'VpcPeeringConnections[].VpcPeeringConnectionId' --output text)"
read -r -a vpcs <<< "$(aws ec2 describe-vpcs --region "$REGION" \
  --filters "Name=tag:Project,Values=$TAG_VALUE" "Name=is-default,Values=false" \
  --query 'Vpcs[].VpcId' --output text)"

if [ "${#pcxs[@]}" -eq 0 ] && [ "${#vpcs[@]}" -eq 0 ]; then
  echo "検証用のリソースは残っていません（${REGION}）"
  exit 0
fi

echo "リージョン ${REGION} の検証用リソースを消します。"
echo "  ピアリング: ${#pcxs[@]} 本"
echo "  VPC: ${#vpcs[@]} 個"
aws ec2 describe-vpcs --region "$REGION" --vpc-ids "${vpcs[@]}" \
  --query 'Vpcs[].Tags[?Key==`Name`].Value[]' --output text 2>/dev/null | tr '\t' '\n' | sed 's/^/    /'
read -r -p "よろしければ yes と入力してください: " answer
if [ "$answer" != "yes" ]; then
  echo "中止しました"
  exit 1
fi

if [ "${#pcxs[@]}" -gt 0 ]; then
  for p in "${pcxs[@]}"; do
    aws ec2 delete-vpc-peering-connection --region "$REGION" --vpc-peering-connection-id "$p" >/dev/null
  done
  aws ec2 wait vpc-peering-connection-deleted --region "$REGION" --vpc-peering-connection-ids "${pcxs[@]}"
  echo "ピアリングを消しました"
fi

for v in "${vpcs[@]}"; do
  aws ec2 delete-vpc --region "$REGION" --vpc-id "$v"
done
echo "VPC を消しました"

rest=$(aws ec2 describe-vpcs --region "$REGION" \
  --filters "Name=tag:Project,Values=$TAG_VALUE" --query 'length(Vpcs)' --output text)
echo "残っている検証用の VPC: ${rest} 個"
