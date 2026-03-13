import { graphqlRequest } from './graphql';

const DEFAULT_PROVIDER = 'TENCENT';
const OPENCLAW_SERVER_NAME = 'openclaw-deploy';

export interface Server {
  _id: string;
  name: string;
  provisioningStatus: string;
  status: { isOnline: boolean; totalCPU: number; totalMemory: number } | null;
  providerInfo: { icon: string; name: string } | null;
  continent: string;
  country: string;
  city: string;
}

export interface ServerPlan {
  name: string;
  price: number;
  cpu: number;
  memory: number;
  disk: number;
}

export interface ServerRegion {
  name: string;
  id: string;
  continent: string;
  country: string;
  city: string;
}

const SERVERS_QUERY = `
  query Servers {
    servers {
      _id name provisioningStatus
      status { isOnline totalCPU totalMemory }
      providerInfo { icon name }
      continent country city
    }
  }
`;

const REGIONS_QUERY = `
  query DedicatedServerRegions($provider: String!) {
    dedicatedServerRegions(provider: $provider) {
      name id continent country city
    }
  }
`;

const PLANS_QUERY = `
  query DedicatedServerPlans($provider: String!, $region: String!) {
    dedicatedServerPlans(provider: $provider, region: $region) {
      name price cpu memory disk
    }
  }
`;

const RENT_SERVER_MUTATION = `
  mutation RentServer($provider: String!, $region: String!, $plan: String!) {
    rentServer(provider: $provider, region: $region, plan: $plan) { _id }
  }
`;

const SERVER_STATUS_QUERY = `
  query ServerStatus($serverID: ObjectID!) {
    server(_id: $serverID) {
      _id provisioningStatus
      status { isOnline }
    }
  }
`;

const UPDATE_SERVER_NAME = `
  mutation UpdateServerName($_id: ObjectID!, $name: String!) {
    updateServerName(_id: $_id, name: $name)
  }
`;

export async function fetchServers(): Promise<Server[]> {
  const result = await graphqlRequest<{ servers: Server[] }>(SERVERS_QUERY);
  return result.data?.servers ?? [];
}

export function findOpenClawServer(servers: Server[]): Server | null {
  return servers.find(s => s.name === OPENCLAW_SERVER_NAME) ?? null;
}

async function renameServer(serverId: string, name: string): Promise<void> {
  await graphqlRequest(UPDATE_SERVER_NAME, { _id: serverId, name });
}

export async function fetchRegions(): Promise<ServerRegion[]> {
  const result = await graphqlRequest<{ dedicatedServerRegions: ServerRegion[] }>(
    REGIONS_QUERY,
    { provider: DEFAULT_PROVIDER },
  );
  return result.data?.dedicatedServerRegions ?? [];
}

export async function findJapanRegion(): Promise<ServerRegion | null> {
  const regions = await fetchRegions();
  return regions.find(r =>
    r.country.toLowerCase().includes('japan') ||
    r.city.toLowerCase().includes('tokyo') ||
    r.name.toLowerCase().includes('tokyo') ||
    r.name.toLowerCase().includes('japan')
  ) ?? regions.find(r =>
    r.country === 'JP' || r.continent === 'Asia'
  ) ?? null;
}

export async function fetchPlans(regionId: string): Promise<ServerPlan[]> {
  const result = await graphqlRequest<{ dedicatedServerPlans: ServerPlan[] }>(
    PLANS_QUERY,
    { provider: DEFAULT_PROVIDER, region: regionId },
  );
  return result.data?.dedicatedServerPlans ?? [];
}

export function find2c4gPlan(plans: ServerPlan[]): ServerPlan | null {
  // Find the cheapest plan with at least 2 vCPU and 4 GB RAM
  const suitable = plans
    .filter(p => p.cpu >= 2 && p.memory >= 4)
    .sort((a, b) => a.price - b.price);
  return suitable[0] ?? null;
}

export async function rentServer(regionId: string, planName: string): Promise<string> {
  const result = await graphqlRequest<{ rentServer: { _id: string } }>(
    RENT_SERVER_MUTATION,
    { provider: DEFAULT_PROVIDER, region: regionId, plan: planName },
  );
  if (result.errors?.length) {
    throw new Error(result.errors[0].message);
  }
  const serverId = result.data!.rentServer._id;
  await renameServer(serverId, OPENCLAW_SERVER_NAME);
  return serverId;
}

export async function waitForServerReady(serverId: string): Promise<void> {
  const maxAttempts = 60; // 5 minutes at 5s intervals
  for (let i = 0; i < maxAttempts; i++) {
    const result = await graphqlRequest<{
      server: { _id: string; provisioningStatus: string; status: { isOnline: boolean } | null };
    }>(SERVER_STATUS_QUERY, { serverID: serverId });

    const server = result.data?.server;
    if (server?.provisioningStatus === 'RUNNING' && server?.status?.isOnline) {
      return;
    }

    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error('Server did not become ready within 5 minutes');
}
