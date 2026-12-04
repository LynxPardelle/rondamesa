"""IAM for updates to one existing RondaMesa stack. The operator installs the baseline."""

from __future__ import annotations

import re

ENVIRONMENTS = {"development": "development", "testing": "testing", "production": "main"}
REGION = "us-east-1"
REPO = "LynxPardelle/rondamesa"


def doc(statements):
    return {"Version": "2012-10-17", "Statement": statements}


def allow(name, actions, resources, condition=None):
    return {
        "Sid": name,
        "Effect": "Allow",
        "Action": actions,
        "Resource": resources,
        **({"Condition": condition} if condition else {}),
    }


def build(stage, account, prefix, zone, bucket, inventory):
    if stage not in ENVIRONMENTS or not account.isdigit() or len(account) != 12:
        raise ValueError("Invalid AWS account or environment")
    if not re.fullmatch(r"repo:LynxPardelle@\d+/rondamesa@\d+", prefix):
        raise ValueError("Expected the immutable repository subject")
    stack = "rondamesa-" + stage
    region_account = REGION + ":" + account

    def arn(service, resource):
        return f"arn:aws:{service}:{region_account}:{resource}"

    def iam(resource):
        return f"arn:aws:iam::{account}:{resource}"

    tags = [{"Key": "Product", "Value": "rondamesa"}, {"Key": "Environment", "Value": stage}]
    region_only = {"StringEquals": {"aws:RequestedRegion": REGION}}
    stack_arn = arn("cloudformation", "stack/" + stack + "/*")
    transform = f"arn:aws:cloudformation:{REGION}:aws:transform/Serverless-2016-10-31"
    cfn_arn = iam("role/rondamesa-cfn-" + stage)
    boundary = iam("policy/rondamesa-runtime-" + stage)
    artifact_root = "arn:aws:s3:::" + bucket
    object_scope = artifact_root + "/rondamesa/" + stage + "/*"
    logs = [
        arn("logs", "log-group:" + p)
        for p in [f"/aws/lambda/{stack}/*", f"/aws/lambda/{stack}-*", f"{stack}-*"]
    ]
    table = arn("dynamodb", "table/" + inventory.get("SessionsTable", stack + "-SessionsTable-*"))
    socket = inventory.get("SessionSocket")
    runtime = [
        allow(
            "WriteFunctionLogs", ["logs:CreateLogStream", "logs:PutLogEvents"], [g + ":*" for g in logs]
        ),
        allow(
            "ReadAndWriteSessionRecords",
            [
                "dynamodb:GetItem",
                "dynamodb:PutItem",
                "dynamodb:UpdateItem",
                "dynamodb:DeleteItem",
                "dynamodb:ConditionCheckItem",
                "dynamodb:Query",
            ],
            table,
        ),
        allow(
            "ConsumeCommittedEvents",
            ["dynamodb:GetShardIterator", "dynamodb:GetRecords", "dynamodb:DescribeStream"],
            table + "/stream/*",
        ),
        allow("DiscoverStream", ["dynamodb:ListStreams"], "*", region_only),
    ]
    if socket:
        runtime.append(
            allow(
                "SendToAdmittedSockets",
                "execute-api:ManageConnections",
                arn("execute-api", socket + "/" + stage + "/POST/@connections/*"),
            )
        )
    github = [
        allow(
            "ReadOwnStack",
            [
                "cloudformation:DescribeStacks",
                "cloudformation:DescribeStackEvents",
                "cloudformation:ListStackResources",
                "cloudformation:GetTemplate",
                "cloudformation:GetTemplateSummary",
                "cloudformation:DescribeChangeSet",
                "cloudformation:ExecuteChangeSet",
                "cloudformation:DeleteChangeSet",
            ],
            stack_arn,
        ),
        allow(
            "PlanOwnStack",
            "cloudformation:CreateChangeSet",
            stack_arn,
            {"ArnEquals": {"cloudformation:RoleArn": cfn_arn}},
        ),
        allow("UseSamTransform", "cloudformation:CreateChangeSet", transform),
        allow(
            "DelegateOnlyToCloudFormation",
            "iam:PassRole",
            cfn_arn,
            {"StringEquals": {"iam:PassedToService": "cloudformation.amazonaws.com"}},
        ),
        allow("ReadArtifactRegion", "s3:GetBucketLocation", artifact_root),
        allow(
            "ListOwnArtifactPrefix",
            "s3:ListBucket",
            artifact_root,
            {"StringLike": {"s3:prefix": ["rondamesa/" + stage, "rondamesa/" + stage + "/*"]}},
        ),
        allow(
            "PublishPackages",
            [
                "s3:GetObject",
                "s3:GetObjectVersion",
                "s3:PutObject",
                "s3:AbortMultipartUpload",
                "s3:ListMultipartUploadParts",
            ],
            object_scope,
        ),
    ]
    service = [
        allow("ReadPackages", ["s3:GetObject", "s3:GetObjectVersion"], object_scope),
        allow("UseSamTransform", "cloudformation:CreateChangeSet", transform),
    ]

    def physical(type_name):
        return [value for key, value in inventory.items() if key.startswith(type_name + ":")]

    lambda_arns = [arn("lambda", "function:" + f) for f in physical("AWS::Lambda::Function")]
    roles = [iam("role/" + role) for role in physical("AWS::IAM::Role")]
    if lambda_arns:
        service.append(
            allow(
                "UpdateFunctions",
                [
                    "lambda:GetFunction",
                    "lambda:GetFunctionConfiguration",
                    "lambda:ListTags",
                    "lambda:TagResource",
                    "lambda:UntagResource",
                    "lambda:UpdateFunctionCode",
                    "lambda:UpdateFunctionConfiguration",
                    "lambda:GetFunctionUrlConfig",
                    "lambda:UpdateFunctionUrlConfig",
                    "lambda:GetPolicy",
                    "lambda:AddPermission",
                    "lambda:RemovePermission",
                ],
                lambda_arns,
            )
        )
    if roles:
        service.extend(
            [
                allow(
                    "ReadRuntimeRoles",
                    [
                        "iam:GetRole",
                        "iam:GetRolePolicy",
                        "iam:ListRolePolicies",
                        "iam:ListAttachedRolePolicies",
                        "iam:ListRoleTags",
                    ],
                    roles,
                ),
                allow(
                    "PassRuntimeToLambda",
                    "iam:PassRole",
                    roles,
                    {"StringEquals": {"iam:PassedToService": "lambda.amazonaws.com"}},
                ),
                allow(
                    "KeepRuntimeBoundary",
                    "iam:PutRolePermissionsBoundary",
                    roles,
                    {"ArnEquals": {"iam:PermissionsBoundary": boundary}},
                ),
                allow(
                    "UpdateInlineRuntimePolicies",
                    ["iam:PutRolePolicy", "iam:DeleteRolePolicy"],
                    roles,
                    {"ArnEquals": {"iam:PermissionsBoundary": boundary}},
                ),
            ]
        )
    if physical("AWS::Lambda::EventSourceMapping"):
        service.append(
            allow(
                "UpdateStreamMapping",
                ["lambda:GetEventSourceMapping", "lambda:UpdateEventSourceMapping", "lambda:ListTags"],
                [
                    arn("lambda", "event-source-mapping:" + v)
                    for v in physical("AWS::Lambda::EventSourceMapping")
                ],
            )
        )
    if "SessionsTable" in inventory:
        service.append(
            allow(
                "UpdateTableSettings",
                [
                    "dynamodb:DescribeTable",
                    "dynamodb:DescribeTimeToLive",
                    "dynamodb:DescribeContinuousBackups",
                    "dynamodb:ListTagsOfResource",
                    "dynamodb:UpdateTable",
                    "dynamodb:UpdateTimeToLive",
                    "dynamodb:UpdateContinuousBackups",
                    "dynamodb:TagResource",
                    "dynamodb:UntagResource",
                ],
                table,
            )
        )
    distribution = inventory.get("FrontendDistribution")
    if distribution:
        dist = f"arn:aws:cloudfront::{account}:distribution/{distribution}"
        github.append(
            allow(
                "InvalidateOwnDistribution",
                [
                    "cloudfront:CreateInvalidation",
                    "cloudfront:GetInvalidation",
                    "cloudfront:GetDistribution",
                ],
                dist,
            )
        )
        service.append(
            allow(
                "UpdateDistribution",
                [
                    "cloudfront:GetDistribution",
                    "cloudfront:GetDistributionConfig",
                    "cloudfront:UpdateDistribution",
                    "cloudfront:ListTagsForResource",
                    "cloudfront:TagResource",
                    "cloudfront:UntagResource",
                ],
                dist,
            )
        )
    oacs = physical("AWS::CloudFront::OriginAccessControl")
    if oacs:
        service.append(
            allow(
                "UpdateOwnOrigins",
                [
                    "cloudfront:GetOriginAccessControl",
                    "cloudfront:GetOriginAccessControlConfig",
                    "cloudfront:UpdateOriginAccessControl",
                ],
                [f"arn:aws:cloudfront::{account}:origin-access-control/{v}" for v in oacs],
            )
        )
    assets = inventory.get("FrontendAssetsBucket")
    if assets:
        asset_bucket = "arn:aws:s3:::" + assets
        github.extend(
            [
                allow("ListFrontendAssets", ["s3:GetBucketLocation", "s3:ListBucket"], asset_bucket),
                allow(
                    "PublishFrontendAssets",
                    [
                        "s3:GetObject",
                        "s3:PutObject",
                        "s3:AbortMultipartUpload",
                        "s3:ListMultipartUploadParts",
                    ],
                    asset_bucket + "/*",
                ),
            ]
        )
        service.append(
            allow(
                "UpdateFrontendBucket",
                [
                    "s3:GetBucketLocation",
                    "s3:GetBucketPolicy",
                    "s3:PutBucketPolicy",
                    "s3:GetEncryptionConfiguration",
                    "s3:PutEncryptionConfiguration",
                    "s3:GetBucketOwnershipControls",
                    "s3:PutBucketOwnershipControls",
                    "s3:GetBucketPublicAccessBlock",
                    "s3:PutBucketPublicAccessBlock",
                    "s3:GetBucketTagging",
                    "s3:PutBucketTagging",
                ],
                asset_bucket,
            )
        )
    pool = inventory.get("HostUserPool")
    if pool:
        service.append(
            allow(
                "UpdateOwnIdentityPool",
                [
                    "cognito-idp:DescribeUserPool",
                    "cognito-idp:UpdateUserPool",
                    "cognito-idp:DescribeUserPoolClient",
                    "cognito-idp:UpdateUserPoolClient",
                    "cognito-idp:ListTagsForResource",
                    "cognito-idp:TagResource",
                    "cognito-idp:UntagResource",
                ],
                arn("cognito-idp", "userpool/" + pool),
            )
        )
    apis = [f"arn:aws:apigateway:{REGION}::/apis/{v}" for v in physical("AWS::ApiGatewayV2::Api")]
    if apis:
        service.append(
            allow(
                "UpdateOwnApis",
                [
                    "apigateway:GET",
                    "apigateway:PUT",
                    "apigateway:PATCH",
                    "apigateway:POST",
                    "apigateway:DELETE",
                ],
                [r + s for r in apis for s in ("", "/*")],
            )
        )
    if inventory:
        host = ("rondamesa" if stage == "production" else stage + "-rondamesa") + ".lynxpardelle.com"
        service.extend(
            [
                # CloudFormation resolves AWS::Logs::LogGroup.Arn with DescribeLogGroups.
                # This list operation supports no per-group ARN; it cannot read log events.
                allow("ResolveLogGroupArn", "logs:DescribeLogGroups", "*", region_only),
                # Observed when API Gateway applied the stage's existing access-log settings.
                # These delivery permissions are not standalone APIs and have no resource ARN.
                allow(
                    "EnableApiAccessLogDelivery",
                    ["logs:CreateLogDelivery", "logs:ListLogDeliveries", "logs:GetLogDelivery",
                     "logs:UpdateLogDelivery"],
                    "*",
                    region_only,
                ),
                allow(
                    "UpdateRetention",
                    ["logs:PutRetentionPolicy", "logs:ListTagsForResource", "logs:ListTagsLogGroup"],
                    logs,
                ),
                allow(
                    "ReadZone",
                    ["route53:GetHostedZone", "route53:ListResourceRecordSets"],
                    "arn:aws:route53:::hostedzone/" + zone,
                ),
                allow(
                    "UpdateOnlyOwnAliases",
                    "route53:ChangeResourceRecordSets",
                    "arn:aws:route53:::hostedzone/" + zone,
                    {
                        "ForAllValues:StringEquals": {
                            "route53:ChangeResourceRecordSetsNormalizedRecordNames": [host],
                            "route53:ChangeResourceRecordSetsRecordTypes": ["A", "AAAA"],
                        }
                    },
                ),
                allow("ReadDnsChange", "route53:GetChange", "arn:aws:route53:::change/*"),
            ]
        )
    provider = iam("oidc-provider/token.actions.githubusercontent.com")

    def role(name, trust, statements):
        return {
            "Type": "AWS::IAM::Role",
            "Properties": {
                "RoleName": name,
                "MaxSessionDuration": 3600,
                "Tags": tags,
                "AssumeRolePolicyDocument": doc([trust]),
                "Policies": [{"PolicyName": "OwnEnvironment", "PolicyDocument": doc(statements)}],
            },
        }

    return {
        "AWSTemplateFormatVersion": "2010-09-09",
        "Description": "OIDC roles for RondaMesa " + stage,
        "Resources": {
            "RuntimeBoundary": {
                "Type": "AWS::IAM::ManagedPolicy",
                "Properties": {
                    "ManagedPolicyName": "rondamesa-runtime-" + stage,
                    "PolicyDocument": doc(runtime),
                },
            },
            "CloudFormationRole": role(
                "rondamesa-cfn-" + stage,
                {
                    "Effect": "Allow",
                    "Principal": {"Service": "cloudformation.amazonaws.com"},
                    "Action": "sts:AssumeRole",
                },
                service,
            ),
            "GitHubRole": role(
                "rondamesa-ci-" + stage,
                {
                    "Effect": "Allow",
                    "Principal": {"Federated": provider},
                    "Action": "sts:AssumeRoleWithWebIdentity",
                    "Condition": {
                        "StringEquals": {
                            "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
                            "token.actions.githubusercontent.com:sub": prefix + ":environment:" + stage,
                        }
                    },
                },
                github,
            ),
        },
    }
