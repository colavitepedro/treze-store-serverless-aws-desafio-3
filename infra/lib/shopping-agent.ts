import {
  Duration,
  Stack,
  aws_bedrockagentcore as agentcore,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_lambda as lambda,
} from "aws-cdk-lib";
import { Construct } from "constructs";
import { StoreAssistant } from "./store-assistant";

export interface ShoppingAgentProps {
  assetPath: string;
  assistant: StoreAssistant;
  carts: dynamodb.Table;
  orders: dynamodb.Table;
  products: dynamodb.Table;
}

export class ShoppingAgent extends Construct {
  readonly runtime: agentcore.Runtime;

  constructor(scope: Construct, id: string, props: ShoppingAgentProps) {
    super(scope, id);
    const { assistant, carts, orders, products } = props;
    this.runtime = new agentcore.Runtime(this, "Runtime", {
      runtimeName: `${Stack.of(this).stackName.replace(/[^a-zA-Z0-9_]/g, "_")}_agente`,
      description: "Agente de compras da loja Trezê.",
      agentRuntimeArtifact: agentcore.AgentRuntimeArtifact.fromCodeAsset({
        path: props.assetPath,
        runtime: agentcore.AgentCoreRuntime.NODE_22,
        entrypoint: ["agent.js"],
      }),
      networkConfiguration:
        agentcore.RuntimeNetworkConfiguration.usingPublicNetwork(),
      protocolConfiguration: agentcore.ProtocolType.HTTP,
      lifecycleConfiguration: {
        idleRuntimeSessionTimeout: Duration.minutes(5),
        maxLifetime: Duration.hours(1),
      },
      environmentVariables: {
        ...assistant.chatEnvironment(),
        CARTS_TABLE: carts.tableName,
        ORDERS_TABLE: orders.tableName,
        PRODUCTS_TABLE: products.tableName,
        CATALOG_CACHE_TTL_SECONDS: "60",
        STORE_REGION: Stack.of(this).region,
        NODE_ENV: "production",
      },
    });
    const { role } = this.runtime;
    assistant.grantChat(role);
    for (const statement of [
      new iam.PolicyStatement({
        actions: [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
        ],
        resources: [carts.tableArn],
      }),
      new iam.PolicyStatement({
        actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
        resources: [orders.tableArn],
      }),
      new iam.PolicyStatement({
        actions: ["dynamodb:Scan"],
        resources: [products.tableArn],
      }),
    ])
      role.addToPrincipalPolicy(statement);
  }

  grantInvoke(fn: lambda.Function) {
    this.runtime.grantInvokeRuntime(fn);
    fn.addEnvironment("AGENT_RUNTIME_ARN", this.runtime.agentRuntimeArn);
  }
}
