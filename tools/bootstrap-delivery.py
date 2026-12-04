"""Prepare or reconcile a RondaMesa environment: python tools/bootstrap-delivery.py testing --apply."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "infra" / "ci"))
sys.dont_write_bytecode = True
from roles import ENVIRONMENTS, REGION, REPO, build


def run(*args, allow_missing=False):
    result = subprocess.run(
        args,
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        cwd=ROOT,
        env={**os.environ, "AWS_PAGER": "", "AWS_CLI_AUTO_PROMPT": "off"},
    )
    if result.returncode:
        if allow_missing and "does not exist" in result.stderr and "ValidationError" in result.stderr:
            return None
        raise RuntimeError(result.stderr.strip() or result.stdout.strip())
    return result.stdout


def aws(*args, **kwargs):
    return run("aws", *args, "--region", REGION, "--output", "json", **kwargs)


def github(path):
    return json.loads(run("gh", "api", f"repos/{REPO}" + path))


def inventory(stage, initial_bootstrap):
    stack = "rondamesa-" + stage
    raw = aws(
        "cloudformation",
        "describe-stacks",
        "--stack-name",
        stack,
        "--query",
        "Stacks[0].StackStatus",
        allow_missing=True,
    )
    if raw is None:
        return {}
    status = json.loads(raw)
    if status not in ["CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"]:
        if initial_bootstrap and status in ["CREATE_IN_PROGRESS", "REVIEW_IN_PROGRESS"]:
            return {}
        raise RuntimeError(
            stack + " in " + status + "; reconcile after the application deployment finishes"
        )
    rows = json.loads(
        aws(
            "cloudformation",
            "list-stack-resources",
            "--stack-name",
            stack,
            "--query",
            "StackResourceSummaries[].[LogicalResourceId,ResourceType,PhysicalResourceId,ResourceStatus]",
        )
    )
    result = {}
    for logical, kind, physical, state in rows:
        if not physical or state == "DELETE_COMPLETE":
            continue
        if kind == "AWS::IAM::Role" and not physical.startswith(stack + "-"):
            raise ValueError("Unexpected runtime role in application stack")
        result[logical] = physical
        result[kind + ":" + logical] = physical
    for key in [
        "SessionsTable",
        "SessionSocket",
        "FrontendDistribution",
        "FrontendAssetsBucket",
        "HostUserPool",
    ]:
        if not result.get(key):
            raise ValueError("Incomplete application inventory: " + key)
    return result


def configure(stage, apply):
    account = json.loads(aws("sts", "get-caller-identity", "--query", "Account"))
    repo = github("")
    subject = github("/actions/oidc/customization/sub")
    prefix = f"repo:{repo['owner']['login']}@{repo['owner']['id']}/{repo['name']}@{repo['id']}"
    if (
        repo["full_name"] != REPO
        or subject.get("use_immutable_subject") is not True
        or subject.get("sub_claim_prefix") != prefix
        or subject.get("use_default") is not True
    ):
        raise ValueError("Unexpected GitHub OIDC subject")
    env = github("/environments/" + stage)
    branches = github("/environments/" + stage + "/deployment-branch-policies")
    if (
        not env.get("deployment_branch_policy", {}).get("custom_branch_policies")
        or [(x["type"], x["name"]) for x in branches["branch_policies"]]
        != [("branch", ENVIRONMENTS[stage])]
        or branches["total_count"] != 1
    ):
        raise ValueError("Unexpected GitHub deployment branch policy")
    provider = "arn:aws:iam::" + account + ":oidc-provider/token.actions.githubusercontent.com"
    if "sts.amazonaws.com" not in json.loads(
        aws(
            "iam",
            "get-open-id-connect-provider",
            "--open-id-connect-provider-arn",
            provider,
            "--query",
            "ClientIDList",
        )
    ):
        raise ValueError("Existing GitHub OIDC provider does not accept STS")
    zones = json.loads(
        aws(
            "route53",
            "list-hosted-zones-by-name",
            "--dns-name",
            "lynxpardelle.com",
            "--query",
            "HostedZones[?Name=='lynxpardelle.com.'].[Id,Config.PrivateZone]",
        )
    )
    public = [z.split("/")[-1] for z, private in zones if not private]
    if len(public) != 1:
        raise ValueError("Expected one authoritative public hosted zone")
    bucket = json.loads(
        aws(
            "cloudformation",
            "describe-stacks",
            "--stack-name",
            "aws-sam-cli-managed-default",
            "--query",
            "Stacks[0].Outputs[?OutputKey=='SourceBucket'].OutputValue | [0]",
        )
    )
    if not bucket:
        raise ValueError("Missing SAM artifact bucket")
    existing = aws(
        "cloudformation",
        "describe-stacks",
        "--stack-name",
        "rondamesa-delivery-" + stage,
        "--query",
        "Stacks[0].StackStatus",
        allow_missing=True,
    )
    resources = inventory(stage, existing is None)
    template = build(stage, account, prefix, public[0], bucket, resources)
    boundary = f"arn:aws:iam::{account}:policy/rondamesa-runtime-{stage}"
    names = [v for k, v in resources.items() if k.startswith("AWS::IAM::Role:")]
    unattached = []
    for name in names:
        role = json.loads(aws("iam", "get-role", "--role-name", name, "--query", "Role"))
        attached = (role.get("PermissionsBoundary") or {}).get("PermissionsBoundaryArn")
        if attached not in [None, boundary]:
            raise ValueError("Role already has a different permissions boundary: " + name)
        if not attached:
            unattached.append(name)
    if not apply:
        print(json.dumps(template, indent=2))
        return
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "bootstrap.json"

        def install():
            path.write_text(json.dumps(template, separators=(",", ":")), encoding="utf-8")
            for entry in template["Resources"].values():
                properties = entry["Properties"]
                documents = [p["PolicyDocument"] for p in properties.get("Policies", [])]
                if "PolicyDocument" in properties:
                    documents.append(properties["PolicyDocument"])
                for policy in documents:
                    policy_path = Path(directory) / "permission-policy.json"
                    policy_path.write_text(json.dumps(policy), encoding="utf-8")
                    findings = json.loads(
                        aws(
                            "accessanalyzer",
                            "validate-policy",
                            "--policy-type",
                            "IDENTITY_POLICY",
                            "--policy-document",
                            "file://" + str(policy_path),
                        )
                    )["findings"]
                    errors = [
                        p["findingDetails"]
                        for p in findings
                        if p["findingType"] in ["ERROR", "SECURITY_WARNING"]
                    ]
                    if errors:
                        raise ValueError("IAM policy validation: " + " / ".join(errors))
                for p in properties.get("Policies", []):
                    n = len(json.dumps(p["PolicyDocument"], separators=(",", ":")))
                    if n > 10240:
                        raise ValueError("Inline role policy exceeds its AWS size limit")
            run(
                "aws",
                "cloudformation",
                "deploy",
                "--region",
                REGION,
                "--template-file",
                str(path),
                "--stack-name",
                "rondamesa-delivery-" + stage,
                "--capabilities",
                "CAPABILITY_NAMED_IAM",
                "--tags",
                "Product=rondamesa",
                "Environment=" + stage,
                "--no-fail-on-empty-changeset",
            )

        if unattached:
            # Activate the boundary before the CloudFormation role can edit runtime inline policies.
            statements = template["Resources"]["CloudFormationRole"]["Properties"]["Policies"][0][
                "PolicyDocument"
            ]["Statement"]
            scoped = next(s for s in statements if s["Sid"] == "UpdateInlineRuntimePolicies")
            statements.remove(scoped)
            install()
            for name in unattached:
                aws(
                    "iam",
                    "put-role-permissions-boundary",
                    "--role-name",
                    name,
                    "--permissions-boundary",
                    boundary,
                )
            statements.append(scoped)
        install()
    variables = {
        "AWS_REGION": REGION,
        "AWS_DEPLOY_ROLE_ARN": f"arn:aws:iam::{account}:role/rondamesa-ci-{stage}",
        "AWS_CFN_ROLE_ARN": f"arn:aws:iam::{account}:role/rondamesa-cfn-{stage}",
        "SAM_ARTIFACT_BUCKET": bucket,
    }
    for key, value in variables.items():
        run("gh", "variable", "set", key, "--env", stage, "--repo", REPO, "--body", value)
        stored = github("/environments/" + stage + "/variables/" + key)
        if stored["value"] != value:
            raise RuntimeError("Environment variable differs: " + key)
    print(
        f"{stage}: roles and GitHub variables verified, {len(names)} application roles bounded, "
        f"{'resource inventory reconciled' if resources else 'waiting for application baseline'}."
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=ENVIRONMENTS)
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Install IAM and environment variables; default prints the reviewed template",
    )
    args = parser.parse_args()
    configure(args.stage, args.apply)
