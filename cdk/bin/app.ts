#!/usr/bin/env node
import { App, Tags } from "aws-cdk-lib";
import { GameHostingStack } from "../lib/game-hosting-stack";
import { GraphLabStack } from "../lib/graph-lab-stack";

const app = new App();

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION ?? "ap-northeast-1",
};

// 予算アラートの通知先は、コマンドの -c budgetEmail=... でだけ渡す（リポジトリに書かない）
const budgetEmail: string | undefined = app.node.tryGetContext("budgetEmail");

// ゲームの配信（S3 + CloudFront）。費用が小さいので残してよい
new GameHostingStack(app, "RandomGraphGameStack", { env, budgetEmail });

// Neptune Serverless の検証環境。検証のときだけ作り、終わったら cdkd destroy で消す
new GraphLabStack(app, "RandomGraphLabStack", { env });

Tags.of(app).add("project", "randomgraph-research-handson");
