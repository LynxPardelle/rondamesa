#!/usr/bin/env bash
set -euo pipefail

stage=${1:?Indica el ambiente}
branch=${GITHUB_REF_NAME:?Falta la rama de entrega}
: "${WEB_HOSTED_ZONE_ID:?Configura la zona publica en el ambiente}"
: "${WEB_CERTIFICATE_ARN:?Configura el certificado ACM en el ambiente}"
: "${AWS_CFN_ROLE_ARN:?Configura el rol de CloudFormation del ambiente}"
: "${SAM_ARTIFACT_BUCKET:?Configura el bucket de artefactos SAM}"
[[ ${AWS_REGION:?Falta la region del ambiente} == us-east-1 ]]
config=$(node tools/check-config.mjs "$branch")
jq -e --arg stage "$stage" '.stage == $stage' <<<"$config" >/dev/null
stack=$(jq -er .stackName <<<"$config")
domain=$(jq -er .webDomainName <<<"$config")

outputs() {
  aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].Outputs' --output json
}
bucket_name() {
  jq -er '.[] | select(.OutputKey == "FrontendAssetsBucketName") | .OutputValue'
}
upload_assets() {
  aws s3 sync web/dist/browser/ "s3://$1/" --only-show-errors \
    --exclude '*.html' --exclude '*.map' --exclude 'runtime-config.json'
}

# En una actualización, los archivos con hash deben existir antes del cambio de HTML.
errors=$(mktemp)
trap 'rm -f "$errors"' EXIT
if previous=$(outputs 2>"$errors"); then
  if bucket=$(bucket_name <<<"$previous"); then upload_assets "$bucket"; fi
elif ! grep -Fq 'does not exist' "$errors"; then
  cat "$errors" >&2
  exit 1
fi

(
  cd infra
  sam build --template-file template.yaml --config-env "$stage"
  sam deploy --template-file .aws-sam/build/template.yaml --config-file ../../samconfig.toml \
    --config-env "$stage" --no-confirm-changeset --no-fail-on-empty-changeset \
    --role-arn "$AWS_CFN_ROLE_ARN" --s3-bucket "$SAM_ARTIFACT_BUCKET" --s3-prefix "rondamesa/$stage" \
    --parameter-overrides "Stage=$stage" "WebDomainName=$domain" \
      "WebHostedZoneId=$WEB_HOSTED_ZONE_ID" "WebCertificateArn=$WEB_CERTIFICATE_ARN"
)
current=$(outputs)
upload_assets "$(bucket_name <<<"$current")"
distribution=$(jq -er '.[] | select(.OutputKey == "FrontendDistributionId") | .OutputValue' <<<"$current")
invalidation=$(aws cloudfront create-invalidation --distribution-id "$distribution" --paths '/*' \
  --query Invalidation.Id --output text)
aws cloudfront wait invalidation-completed --distribution-id "$distribution" --id "$invalidation"
node tools/verify-delivery.mjs "https://$domain" "$stage"
