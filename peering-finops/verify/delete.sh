#!/usr/bin/env bash
# create.sh で作った検証用の VPC とピアリングを消す
# - Project=peering-finops-verify のタグが付いたものだけを対象にする。デフォルト VPC は対象にしない
# - 使い方：peering-finops フォルダで bash verify/delete.sh [リージョン ...]（既定は ap-northeast-1）
#   region・ten の町は複数のリージョンにまたがるので、create.sh の最後に表示されたリージョンをすべて指定する
#   例：bash verify/delete.sh ap-northeast-1 ap-northeast-3 ap-northeast-2
set -euo pipefail

TAG_VALUE="peering-finops-verify"
if [ "$#" -eq 0 ]; then
  REGIONS=("ap-northeast-1")
else
  REGIONS=("$@")
fi

for r in "${REGIONS[@]}"; do
  if ! [[ "$r" =~ ^[a-z]{2}(-[a-z]+)+-[0-9]{1,2}$ ]]; then
    echo "リージョン名の形式が違います: $r" >&2
    exit 1
  fi
done

# リージョンごとに対象を集める
declare -A PCXS VPCS
total_p=0
total_v=0
for r in "${REGIONS[@]}"; do
  PCXS[$r]=$(aws ec2 describe-vpc-peering-connections --region "$r" \
    --filters "Name=tag:Project,Values=$TAG_VALUE" \
              "Name=status-code,Values=active,pending-acceptance,provisioning,initiating-request" \
    --query 'VpcPeeringConnections[].VpcPeeringConnectionId' --output text)
  VPCS[$r]=$(aws ec2 describe-vpcs --region "$r" \
    --filters "Name=tag:Project,Values=$TAG_VALUE" "Name=is-default,Values=false" \
    --query 'Vpcs[].VpcId' --output text)
  read -r -a p <<< "${PCXS[$r]}"
  read -r -a v <<< "${VPCS[$r]}"
  total_p=$((total_p + ${#p[@]}))
  total_v=$((total_v + ${#v[@]}))
done

if [ "$total_p" -eq 0 ] && [ "$total_v" -eq 0 ]; then
  echo "検証用のリソースは残っていません（${REGIONS[*]}）"
  exit 0
fi

echo "検証用リソースを消します（リージョンをまたぐピアリングは、両方のリージョンで数えています）。"
for r in "${REGIONS[@]}"; do
  read -r -a p <<< "${PCXS[$r]}"
  read -r -a v <<< "${VPCS[$r]}"
  echo "  ${r}：ピアリング ${#p[@]} 本、VPC ${#v[@]} 個"
  if [ "${#v[@]}" -gt 0 ]; then
    aws ec2 describe-vpcs --region "$r" --vpc-ids "${v[@]}" \
      --query 'Vpcs[].Tags[?Key==`Name`].Value[]' --output text 2>/dev/null | tr '\t' '\n' | sed 's/^/    /'
  fi
done
read -r -p "よろしければ yes と入力してください: " answer
if [ "$answer" != "yes" ]; then
  echo "中止しました"
  exit 1
fi

# 1. ピアリングを消す。リージョンをまたぐものは片方で消せばよいので、同じ ID は1回だけ消す
declare -A DONE
for r in "${REGIONS[@]}"; do
  read -r -a p <<< "${PCXS[$r]}"
  for id in "${p[@]}"; do
    [ -n "${DONE[$id]:-}" ] && continue
    aws ec2 delete-vpc-peering-connection --region "$r" --vpc-peering-connection-id "$id" >/dev/null
    DONE[$id]=1
  done
done
for r in "${REGIONS[@]}"; do
  read -r -a p <<< "${PCXS[$r]}"
  if [ "${#p[@]}" -gt 0 ]; then
    aws ec2 wait vpc-peering-connection-deleted --region "$r" --vpc-peering-connection-ids "${p[@]}"
  fi
done
[ "${#DONE[@]}" -gt 0 ] && echo "ピアリングを消しました（${#DONE[@]} 本）"

# 2. VPC を消す
for r in "${REGIONS[@]}"; do
  read -r -a v <<< "${VPCS[$r]}"
  for id in "${v[@]}"; do
    aws ec2 delete-vpc --region "$r" --vpc-id "$id"
  done
done
echo "VPC を消しました"

for r in "${REGIONS[@]}"; do
  rest=$(aws ec2 describe-vpcs --region "$r" \
    --filters "Name=tag:Project,Values=$TAG_VALUE" --query 'length(Vpcs)' --output text)
  echo "残っている検証用の VPC（${r}）: ${rest} 個"
done
