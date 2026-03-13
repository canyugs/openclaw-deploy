import { graphqlRequest } from './graphql';

const GET_BILLING_INFO = `
  query GetUserBillingInfo {
    me {
      credit
      paymentMethod {
        ... on Card { id brand last4 }
        ... on Alipay { id }
      }
      subscription { plan }
    }
  }
`;

const GET_AIHUB_TENANT = `
  query GetAIHubTenant {
    aiHubTenant {
      balance
      keys { keyID alias }
    }
  }
`;

export interface BillingInfo {
  credit: number;
  hasPaymentMethod: boolean;
  plan: string | null;
}

export interface AIHubInfo {
  balance: number; // millicents, 100000 = $1.00
  hasKeys: boolean;
}

export async function fetchBillingInfo(): Promise<BillingInfo> {
  const result = await graphqlRequest<{
    me: {
      credit: number;
      paymentMethod: unknown | null;
      subscription: { plan: string } | null;
    };
  }>(GET_BILLING_INFO);

  const me = result.data?.me;
  return {
    credit: me?.credit ?? 0,
    hasPaymentMethod: me?.paymentMethod != null,
    plan: me?.subscription?.plan ?? null,
  };
}

export async function fetchAIHubInfo(): Promise<AIHubInfo> {
  const result = await graphqlRequest<{
    aiHubTenant: { balance: number; keys: { keyID: string }[] } | null;
  }>(GET_AIHUB_TENANT);

  const tenant = result.data?.aiHubTenant;
  return {
    balance: tenant?.balance ?? 0,
    hasKeys: (tenant?.keys?.length ?? 0) > 0,
  };
}

export function formatMillicents(millicents: number): string {
  return `$${(millicents / 100000).toFixed(2)}`;
}
