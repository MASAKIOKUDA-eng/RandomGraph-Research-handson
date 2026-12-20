#!/usr/bin/env bash
# 検証用の小さな町を作る：町の形に合わせた VPC とピアリング
#   hub   ：1リージョン。ハブ1つ＋家3つ、ハブから3本（ピアリングが安い町）
#   mesh  ：1リージョン。家4つをすべてつなぐ6本（運用費を入れると Transit Gateway が安い町）
#   region：2リージョン。それぞれにハブ1つ＋家1つ、ハブ同士をリージョンをまたいでつなぐ（VPC 4つ・3本）
#   ten   ：3リージョン。VPC 10個。ハブ2つ（1つ目と2つ目のリージョン）に家8つ（VPC 10個・9本）
# - サブネット、インターネットゲートウェイ、インスタンスは作らない（通信しない）
# - 作ったものにはすべて Project=peering-finops-verify、RunId、Shape のタグを付ける
# - 使い方：peering-finops フォルダで
#     bash verify/create.sh [リージョン1] [hub|mesh|region|ten] [リージョン2] [リージョン3]
#   既定は ap-northeast-1、hub、ap-northeast-3（大阪）、ap-northeast-2（ソウル）
set -euo pipefail

SHAPE="${2:-hub}"
REGIONS=("${1:-ap-northeast-1}" "${3:-ap-northeast-3}" "${4:-ap-northeast-2}")
TAG_VALUE="peering-finops-verify"
RUN_ID="$(date -u +%Y%m%d%H%M%S)"

# 町の形：VPC の名前、置くリージョン（REGIONS の番号）、つなぐ組み合わせ（VPC の番号の組）
case "$SHAPE" in
  hub)
    NAMES=("hub" "house-a" "house-b" "house-c")
    RIDX=(0 0 0 0)
    PAIRS=("0 1" "0 2" "0 3")
    ;;
  mesh)
    NAMES=("house-a" "house-b" "house-c" "house-d")
    RIDX=(0 0 0 0)
    PAIRS=("0 1" "0 2" "0 3" "1 2" "1 3" "2 3")
    ;;
  region)
    NAMES=("hub-1" "house-a" "hub-2" "house-b")
    RIDX=(0 0 1 1)
    PAIRS=("0 1" "2 3" "0 2")
    ;;
  ten)
    NAMES=("hub-1" "house-a" "house-b" "house-c" "hub-2" "house-d" "house-e" "house-f" "house-g" "house-h")
    RIDX=(0 0 0 0 1 1 1 2 2 2)
    PAIRS=("0 1" "0 2" "0 3" "4 5" "4 6" "4 7" "4 8" "4 9" "0 4")
    ;;
  *)
    echo "町の形は hub、mesh、region、ten のどれかを指定してください: $SHAPE" >&2
    exit 1
    ;;
esac

COUNT=${#NAMES[@]}
# 使うリージョン（重複なし、REGIONS の順）
USED=()
for r in $(printf '%s\n' "${RIDX[@]}" | sort -un); do USED+=("${REGIONS[$r]}"); done

for r in "${USED[@]}"; do
  if ! [[ "$r" =~ ^[a-z]{2}(-[a-z]+)+-[0-9]{1,2}$ ]]; then
    echo "リージョン名の形式が違います: $r" >&2
    exit 1
  fi
done
if [ "$(printf '%s\n' "${USED[@]}" | sort -u | wc -l)" -ne "${#USED[@]}" ]; then
  echo "町の形 ${SHAPE} では、別々のリージョンを指定してください: ${USED[*]}" >&2
  exit 1
fi

tags() {
  # $1: リソースの種類、$2: Name タグ
  printf 'ResourceType=%s,Tags=[{Key=Project,Value=%s},{Key=RunId,Value=%s},{Key=Shape,Value=%s},{Key=Name,Value=%s}]' \
    "$1" "$TAG_VALUE" "$RUN_ID" "$SHAPE" "$2"
}

# リージョンごとに、前回の検証用が残っていないかと、VPC の数の上限を確かめる
# （上限は既定で1リージョン5つ。デフォルト VPC も数える）
for r in "${USED[@]}"; do
  need=0
  for i in $(seq 0 $((COUNT - 1))); do
    [ "${REGIONS[${RIDX[$i]}]}" = "$r" ] && need=$((need + 1))
  done
  left=$(aws ec2 describe-vpcs --region "$r" \
    --filters "Name=tag:Project,Values=$TAG_VALUE" --query 'length(Vpcs)' --output text)
  if [ "$left" != "0" ]; then
    echo "${r} に検証用の VPC が ${left} 個残っています。先に bash verify/delete.sh ${USED[*]} を実行してください" >&2
    exit 1
  fi
  count=$(aws ec2 describe-vpcs --region "$r" --query 'length(Vpcs)' --output text)
  quota=$(aws service-quotas get-service-quota --region "$r" --service-code vpc \
    --quota-code L-F678F1CE --query 'Quota.Value' --output text 2>/dev/null || echo 5)
  quota=${quota%.*}
  if [ $((count + need)) -gt "$quota" ]; then
    echo "${r} の VPC が上限を超えます（今 ${count} 個、上限 ${quota} 個、追加 ${need} 個）。使っていない VPC を消すか、上限の引き上げを検討してください" >&2
    exit 1
  fi
done

echo "検証用の町（${SHAPE}）を作ります：VPC ${COUNT}個、ピアリング ${#PAIRS[@]}本（RunId=${RUN_ID}）。"
for i in $(seq 0 $((COUNT - 1))); do
  echo "  pfv-${NAMES[$i]}：${REGIONS[${RIDX[$i]}]}、10.250.${i}.0/24"
done
read -r -p "よろしければ yes と入力してください: " answer
if [ "$answer" != "yes" ]; then
  echo "中止しました"
  exit 1
fi

trap 'echo "途中で止まりました。bash verify/delete.sh ${USED[*]} で、作った分を消してください" >&2' ERR

# CIDR はリージョンをまたいでも重ならないように、VPC ごとに 10.250.<番号>.0/24 にする
vpc_ids=()
for i in $(seq 0 $((COUNT - 1))); do
  r="${REGIONS[${RIDX[$i]}]}"
  id=$(aws ec2 create-vpc --region "$r" --cidr-block "10.250.${i}.0/24" \
    --tag-specifications "$(tags vpc "pfv-${NAMES[$i]}")" \
    --query 'Vpc.VpcId' --output text)
  vpc_ids+=("$id")
  echo "VPC を作りました: pfv-${NAMES[$i]}（${r}）"
done
for r in "${USED[@]}"; do
  ids=()
  for i in $(seq 0 $((COUNT - 1))); do
    [ "${REGIONS[${RIDX[$i]}]}" = "$r" ] && ids+=("${vpc_ids[$i]}")
  done
  aws ec2 wait vpc-available --region "$r" --vpc-ids "${ids[@]}"
done

# 組み合わせごとにピアリングを作り、同じアカウントなので自分で承認する
# リージョンをまたぐときは、相手のリージョンで承認し、相手のリージョンでもタグを付ける（タグはリージョンごと）
for pair in "${PAIRS[@]}"; do
  read -r a b <<< "$pair"
  ra="${REGIONS[${RIDX[$a]}]}"
  rb="${REGIONS[${RIDX[$b]}]}"
  name="pfv-${NAMES[$a]}-${NAMES[$b]}"
  if [ "$ra" = "$rb" ]; then
    pcx=$(aws ec2 create-vpc-peering-connection --region "$ra" \
      --vpc-id "${vpc_ids[$a]}" --peer-vpc-id "${vpc_ids[$b]}" \
      --tag-specifications "$(tags vpc-peering-connection "$name")" \
      --query 'VpcPeeringConnection.VpcPeeringConnectionId' --output text)
  else
    pcx=$(aws ec2 create-vpc-peering-connection --region "$ra" \
      --vpc-id "${vpc_ids[$a]}" --peer-vpc-id "${vpc_ids[$b]}" --peer-region "$rb" \
      --tag-specifications "$(tags vpc-peering-connection "$name")" \
      --query 'VpcPeeringConnection.VpcPeeringConnectionId' --output text)
  fi
  aws ec2 wait vpc-peering-connection-exists --region "$rb" --vpc-peering-connection-ids "$pcx"
  # 相手のリージョンに届くまで少し待つ（pending-acceptance になってから承認する）
  for _ in $(seq 1 30); do
    st=$(aws ec2 describe-vpc-peering-connections --region "$rb" --vpc-peering-connection-ids "$pcx" \
      --query 'VpcPeeringConnections[0].Status.Code' --output text)
    [ "$st" = "pending-acceptance" ] && break
    sleep 5
  done
  aws ec2 accept-vpc-peering-connection --region "$rb" --vpc-peering-connection-id "$pcx" >/dev/null
  if [ "$ra" != "$rb" ]; then
    aws ec2 create-tags --region "$rb" --resources "$pcx" \
      --tags "Key=Project,Value=${TAG_VALUE}" "Key=RunId,Value=${RUN_ID}" "Key=Shape,Value=${SHAPE}" "Key=Name,Value=${name}"
  fi
  if [ "$ra" = "$rb" ]; then
    echo "ピアリングを作りました: ${NAMES[$a]} - ${NAMES[$b]}（${ra}）"
  else
    echo "ピアリングを作りました: ${NAMES[$a]} - ${NAMES[$b]}（${ra} と ${rb} をまたぐ）"
  fi
done

trap - ERR
echo
if [ "${#USED[@]}" -eq 1 ]; then
  echo "完了しました。次のコマンドで一覧を取り、アプリで読み込んでください。"
  echo "  aws ec2 describe-vpc-peering-connections --region ${USED[0]} --filters Name=tag:Project,Values=${TAG_VALUE} --output json > peering-verify.json"
else
  echo "完了しました。次のコマンドで、リージョンごとに一覧を取ってください。"
  for r in "${USED[@]}"; do
    echo "  aws ec2 describe-vpc-peering-connections --region ${r} --filters Name=tag:Project,Values=${TAG_VALUE} --output json > peering-verify-${r}.json"
  done
fi
if [ "${#USED[@]}" -gt 1 ]; then
  echo "アプリでは、できた JSON ファイルをまとめて選んで読み込みます（リージョンをまたぐピアリングは両方のファイルに出ますが、1本として数えます）。"
fi
cat <<EOF

確認が終わったら、すぐに消してください。
  bash verify/delete.sh ${USED[*]}
EOF
