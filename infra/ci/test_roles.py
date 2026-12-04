"""Run offline with python -B -m unittest discover -s infra/ci."""

import json
import unittest

from roles import build

ACCOUNT = "123456789012"
SUB = "repo:LynxPardelle@987/rondamesa@654"
REGION = "us-east-1"


def resources(stage, physical=None):
    return build(stage, ACCOUNT, SUB, "Z123", "sam-source", physical or {})["Resources"]


class DeliveryPolicy(unittest.TestCase):
    def test_environment_roles_cannot_pass_each_other_or_target_other_stacks(self):
        for stage in ["development", "testing", "production"]:
            res = resources(stage)
            github = res["GitHubRole"]["Properties"]
            trust = github["AssumeRolePolicyDocument"]["Statement"][0]["Condition"]["StringEquals"]
            self.assertEqual(trust["token.actions.githubusercontent.com:aud"], "sts.amazonaws.com")
            self.assertEqual(
                trust["token.actions.githubusercontent.com:sub"], SUB + ":environment:" + stage
            )
            policy = {p["Sid"]: p for p in github["Policies"][0]["PolicyDocument"]["Statement"]}
            self.assertTrue({"cloudformation:GetTemplateSummary", "cloudformation:DescribeChangeSet",
                             "cloudformation:DescribeStacks", "cloudformation:DescribeStackEvents"}
                            <= set(policy["ReadOwnStack"]["Action"]))
            self.assertEqual(policy["ReadOwnStack"]["Resource"], policy["PlanOwnStack"]["Resource"])
            role = f"arn:aws:iam::{ACCOUNT}:role/rondamesa-cfn-{stage}"
            self.assertEqual(policy["DelegateOnlyToCloudFormation"]["Resource"], role)
            self.assertEqual(
                policy["PlanOwnStack"]["Condition"]["ArnEquals"]["cloudformation:RoleArn"], role
            )
            self.assertEqual(
                policy["PlanOwnStack"]["Resource"],
                f"arn:aws:cloudformation:{REGION}:{ACCOUNT}:stack/rondamesa-{stage}/*",
            )
            self.assertEqual(
                policy["PublishPackages"]["Resource"],
                "arn:aws:s3:::sam-source/rondamesa/" + stage + "/*",
            )

    def test_changing_an_environment_cannot_create_or_expand_the_deployment_role(self):
        role = "rondamesa-testing-SessionsRole-example"
        values = {
            "AWS::IAM::Role:SessionsRole": role,
            "AWS::Lambda::Function:Sessions": "rondamesa-testing-Sessions-123",
            "SessionSocket": "socket123",
            "FrontendDistribution": "DEMO123",
            "FrontendAssetsBucket": "assets-example",
        }
        res = resources("testing", values)
        policies = res["CloudFormationRole"]["Properties"]["Policies"][0]["PolicyDocument"]["Statement"]
        iam = {
            a: p
            for p in policies
            for a in ([p["Action"]] if isinstance(p["Action"], str) else p["Action"])
            if a.startswith("iam:")
        }
        self.assertNotIn("iam:CreateRole", iam)
        self.assertNotIn("iam:DetachRolePolicy", iam)
        self.assertNotIn("iam:DeleteRolePermissionsBoundary", iam)
        for p in iam.values():
            self.assertEqual(p["Resource"], ["arn:aws:iam::" + ACCOUNT + ":role/" + role])
        cap = res["RuntimeBoundary"]["Properties"]["PolicyDocument"]["Statement"]
        self.assertEqual([p["Action"] for p in cap if p["Resource"] == "*"], [["dynamodb:ListStreams"]])
        for p in policies:
            if p["Resource"] == "*":
                if p["Sid"] == "EnableApiAccessLogDelivery":
                    self.assertEqual(set(p["Action"]), {"logs:CreateLogDelivery","logs:ListLogDeliveries",
                                                         "logs:GetLogDelivery","logs:UpdateLogDelivery"})
                else:
                    self.assertEqual(p["Action"], "logs:DescribeLogGroups")
                self.assertEqual(p["Condition"], {"StringEquals": {"aws:RequestedRegion": REGION}})
        function_access = next(p for p in policies if p["Sid"] == "UpdateFunctions")
        self.assertEqual(
            function_access["Resource"],
            [f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:rondamesa-testing-Sessions-123"],
        )
        self.assertIn("socket123/testing/POST/@connections/*", json.dumps(cap))

    def test_foreign_oidc_subject_is_rejected(self):
        with self.assertRaises(ValueError):
            build("production", ACCOUNT, "repo:*", "Z123", "sam-source", {})


if __name__ == "__main__":
    unittest.main()
