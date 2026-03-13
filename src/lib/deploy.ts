import { graphqlRequest } from './graphql';

const TEMPLATE_CODE = 'VTZ4FX';

export interface TemplateVariable {
  type: 'DOMAIN' | 'STRING' | 'PASSWORD' | 'AI_HUB_KEY';
  question: string;
  key: string;
  desc: string;
}

const GET_TEMPLATE = `
  query GetTemplate($code: String!) {
    template(code: $code) {
      variables { type question key desc }
    }
  }
`;

const CREATE_AIHUB_KEY = `
  mutation CreateAIHubKey($alias: String) {
    createAIHubKey(alias: $alias) {
      key { keyID alias }
      apiKey
    }
  }
`;

const DEPLOY_TEMPLATE = `
  mutation DeployTemplate($code: String, $variables: Map, $region: String) {
    deployTemplate(code: $code, variables: $variables, region: $region) {
      _id
    }
  }
`;

export async function fetchTemplateVariables(): Promise<TemplateVariable[]> {
  const result = await graphqlRequest<{
    template: { variables: TemplateVariable[] | null };
  }>(GET_TEMPLATE, { code: TEMPLATE_CODE });

  return result.data?.template?.variables ?? [];
}

export async function createAIHubKey(): Promise<string> {
  const result = await graphqlRequest<{
    createAIHubKey: { key: { keyID: string }; apiKey: string };
  }>(CREATE_AIHUB_KEY, { alias: 'openclaw-deploy' });

  if (result.errors?.length) {
    throw new Error(result.errors[0].message);
  }

  return result.data!.createAIHubKey.apiKey;
}

export interface DeployResult {
  projectId: string;
}

export async function deployOpenClaw(
  region: string,
  variables: Record<string, string>,
): Promise<DeployResult> {
  const result = await graphqlRequest<{
    deployTemplate: { _id: string };
  }>(DEPLOY_TEMPLATE, {
    code: TEMPLATE_CODE,
    variables,
    region,
  });

  if (result.errors?.length) {
    throw new Error(result.errors[0].message);
  }

  return { projectId: result.data!.deployTemplate._id };
}
