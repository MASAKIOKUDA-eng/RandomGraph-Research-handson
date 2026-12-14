import * as path from "path";
import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as nodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as neptune from "aws-cdk-lib/aws-neptune";
import { Construct } from "constructs";

/**
 * Neptune Serverless の検証環境。検証のときだけ作り、終わったら `cdkd destroy` で消す。
 * - VPC はプライベートサブネットだけ（インターネットゲートウェイも NAT ゲートウェイも作らない）
 * - Neptune は IAM 認証と暗号化を有効にし、Lambda のセキュリティグループからだけ 8182 番を開ける
 * - Lambda は関数 URL を作らない。著者の IAM 権限で `aws lambda invoke` して使う
 */
export class GraphLabStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const vpc = new ec2.Vpc(this, "LabVpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.80.0.0/24"),
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [{ name: "isolated", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 26 }],
      restrictDefaultSecurityGroup: true,
    });

    const lambdaSg = new ec2.SecurityGroup(this, "QuerySg", {
      vpc,
      description: "graph-lab query Lambda",
      allowAllOutbound: false,
    });
    const neptuneSg = new ec2.SecurityGroup(this, "NeptuneSg", {
      vpc,
      description: "Neptune Serverless (graph-lab)",
      allowAllOutbound: false,
    });
    neptuneSg.addIngressRule(lambdaSg, ec2.Port.tcp(8182), "openCypher over HTTPS from the query Lambda");
    lambdaSg.addEgressRule(neptuneSg, ec2.Port.tcp(8182), "to Neptune only");

    const subnetGroup = new neptune.CfnDBSubnetGroup(this, "NeptuneSubnets", {
      dbSubnetGroupDescription: "graph-lab isolated subnets",
      subnetIds: vpc.isolatedSubnets.map((s) => s.subnetId),
    });

    const cluster = new neptune.CfnDBCluster(this, "NeptuneCluster", {
      dbSubnetGroupName: subnetGroup.ref,
      vpcSecurityGroupIds: [neptuneSg.securityGroupId],
      iamAuthEnabled: true,
      storageEncrypted: true,
      // 学習用なので削除保護を外し、スナップショットも残さない（cdkd destroy で全部消すため）
      deletionProtection: false,
      backupRetentionPeriod: 1,
      serverlessScalingConfiguration: { minCapacity: 1, maxCapacity: 2.5 },
    });
    cluster.applyRemovalPolicy(RemovalPolicy.DESTROY);

    const instance = new neptune.CfnDBInstance(this, "NeptuneInstance", {
      dbClusterIdentifier: cluster.ref,
      dbInstanceClass: "db.serverless",
      autoMinorVersionUpgrade: true,
    });
    instance.applyRemovalPolicy(RemovalPolicy.DESTROY);

    const logGroup = new logs.LogGroup(this, "QueryLogs", {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const fn = new nodejs.NodejsFunction(this, "GraphQuery", {
      entry: path.join(__dirname, "..", "..", "lambda", "graph-lab", "index.ts"),
      depsLockFilePath: path.join(__dirname, "..", "..", "package-lock.json"),
      projectRoot: path.join(__dirname, "..", ".."),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(60),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [lambdaSg],
      logGroup,
      environment: {
        NEPTUNE_ENDPOINT: `https://${cluster.attrEndpoint}:${cluster.attrPort}`,
        MAX_NODES: "200",
      },
      bundling: {
        // SDK も含めて版を固定したものを束ねる（ランタイム同梱の SDK に頼らない）
        externalModules: [],
        minify: true,
        sourceMap: false,
        target: "node22",
      },
    });

    // 最小権限：このクラスターへの openCypher の読み書きと削除だけ
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          "neptune-db:ReadDataViaQuery",
          "neptune-db:WriteDataViaQuery",
          "neptune-db:DeleteDataViaQuery",
        ],
        resources: [`arn:${this.partition}:neptune-db:${this.region}:${this.account}:${cluster.attrClusterResourceId}/*`],
      }),
    );

    new CfnOutput(this, "QueryFunctionName", { value: fn.functionName });
  }
}
