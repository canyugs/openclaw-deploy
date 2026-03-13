import { useState, useEffect, useCallback, useRef } from 'react';
import { checkAuth, getToken, setToken, clearToken, type User } from '../lib/auth';
import { fetchServers, findOpenClawServer, findJapanRegion, fetchPlans, find2c4gPlan, rentServer, waitForServerReady, type Server } from '../lib/server';
import { createAIHubKey, deployOpenClaw, fetchTemplateVariables, type TemplateVariable } from '../lib/deploy';
import { fetchBillingInfo, fetchAIHubInfo, formatMillicents } from '../lib/billing';

type Step =
  | 'loading'
  | 'idle'
  | 'checking-billing'
  | 'billing-issue'
  | 'checking-servers'
  | 'selecting-server'
  | 'buying-server'
  | 'configuring'
  | 'deploying'
  | 'done'
  | 'error';

const PERSISTABLE_STEPS: Step[] = [
  'idle', 'billing-issue', 'selecting-server', 'configuring', 'done',
];

const STORAGE_KEY = 'openclaw_deploy_state';

interface PersistedState {
  step: Step;
  selectedServerId: string;
  variableValues: Record<string, string>;
  projectId: string;
}

function saveState(state: PersistedState) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function loadState(): PersistedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedState;
    if (PERSISTABLE_STEPS.includes(parsed.step)) return parsed;
    return null;
  } catch {
    return null;
  }
}

function clearState() {
  localStorage.removeItem(STORAGE_KEY);
}

interface BillingIssue {
  noPaymentMethod: boolean;
  noAIHubBalance: boolean;
  aiHubBalance: number;
}

export default function DeployFlow() {
  const [step, setStep] = useState<Step>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [servers, setServers] = useState<Server[]>([]);
  const [selectedServerId, setSelectedServerId] = useState('');
  const [templateVars, setTemplateVars] = useState<TemplateVariable[]>([]);
  const [variableValues, setVariableValues] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [projectId, setProjectId] = useState('');
  const [validating, setValidating] = useState(false);
  const [billingIssue, setBillingIssue] = useState<BillingIssue | null>(null);

  const initRan = useRef(false);

  // Persist state on changes
  useEffect(() => {
    if (step === 'loading') return;
    saveState({ step, selectedServerId, variableValues, projectId });
  }, [step, selectedServerId, variableValues, projectId]);

  // On mount: restore state or start fresh
  useEffect(() => {
    if (initRan.current) return;
    initRan.current = true;

    const init = async () => {
      const u = await checkAuth();
      setUser(u);

      if (u) {
        const saved = loadState();
        if (saved) {
          setSelectedServerId(saved.selectedServerId);
          setVariableValues(saved.variableValues ?? {});
          setProjectId(saved.projectId);
          // If restoring to configuring, fetch template vars too
          if (saved.step === 'configuring') {
            try {
              const vars = await fetchTemplateVariables();
              setTemplateVars(vars);
            } catch { /* will show empty form */ }
          }
          setStep(saved.step);
          return;
        }
      }
      setStep('idle');
    };
    init();
  }, []);

  const handleError = useCallback((msg: string) => {
    setError(msg);
    setStep('error');
  }, []);

  const handleSubmitApiKey = useCallback(async () => {
    if (!apiKey.trim()) return;
    setValidating(true);
    setToken(apiKey.trim());
    const u = await checkAuth();
    setValidating(false);
    if (u) {
      setUser(u);
      setStep('checking-billing');
    } else {
      clearToken();
      setError('Invalid API key. Please check and try again.');
    }
  }, [apiKey]);

  const startDeploy = useCallback(() => {
    setStep('checking-billing');
  }, []);

  const handleLogout = useCallback(() => {
    clearToken();
    clearState();
    setUser(null);
    setApiKey('');
    setError('');
    setBillingIssue(null);
    setStep('idle');
  }, []);

  // Check billing & AI Hub balance
  useEffect(() => {
    if (step !== 'checking-billing') return;
    setStatusMessage('Checking billing & AI Hub balance...');

    const check = async () => {
      try {
        const [billing, aiHub] = await Promise.all([
          fetchBillingInfo(),
          fetchAIHubInfo(),
        ]);

        const issues: BillingIssue = {
          noPaymentMethod: !billing.hasPaymentMethod,
          noAIHubBalance: aiHub.balance < 100000,
          aiHubBalance: aiHub.balance,
        };

        if (issues.noPaymentMethod || issues.noAIHubBalance) {
          setBillingIssue(issues);
          setStep('billing-issue');
        } else {
          setStep('checking-servers');
        }
      } catch (e: unknown) {
        handleError(`Failed to check billing: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    check();
  }, [step, handleError]);

  // Check servers
  useEffect(() => {
    if (step !== 'checking-servers') return;
    setStatusMessage('Checking your servers...');

    fetchServers()
      .then(serverList => {
        const ready = serverList.filter(
          s => s.provisioningStatus === 'RUNNING' && s.status?.isOnline,
        );
        setServers(ready);

        const existing = findOpenClawServer(ready);
        if (existing) {
          setSelectedServerId(existing._id);
          setStep('configuring');
        } else if (ready.length > 0) {
          setSelectedServerId(ready[0]._id);
          setStep('selecting-server');
        } else {
          setStep('buying-server');
        }
      })
      .catch(e => handleError(`Failed to fetch servers: ${e.message}`));
  }, [step, handleError]);

  // Buy server
  useEffect(() => {
    if (step !== 'buying-server') return;

    const buy = async () => {
      try {
        setStatusMessage('Finding server plan...');
        const region = await findJapanRegion();
        if (!region) {
          handleError('Could not find Japan region for Tencent Cloud');
          return;
        }

        const plans = await fetchPlans(region.id);
        const plan = find2c4gPlan(plans);
        if (!plan) {
          handleError('No suitable 2vCPU/4GB plan found');
          return;
        }

        setStatusMessage(`Purchasing server (${plan.name}, $${plan.price}/mo)...`);
        const serverId = await rentServer(region.id, plan.name);

        setStatusMessage('Waiting for server to be ready (this may take a few minutes)...');
        await waitForServerReady(serverId);

        setSelectedServerId(serverId);
        setStep('configuring');
      } catch (e: unknown) {
        handleError(`Server purchase failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    buy();
  }, [step, handleError]);

  // Fetch template variables when entering configuring step
  useEffect(() => {
    if (step !== 'configuring') return;
    if (templateVars.length > 0) return; // already fetched

    fetchTemplateVariables()
      .then(vars => setTemplateVars(vars))
      .catch(() => {}); // non-fatal, form will just be empty
  }, [step, templateVars.length]);

  // Deploy
  const handleDeploy = useCallback(async () => {
    setStep('deploying');
    try {
      // Build variables map, auto-fill AI_HUB_KEY types
      const vars: Record<string, string> = { ...variableValues };

      for (const v of templateVars) {
        if (v.type === 'AI_HUB_KEY' && !vars[v.key]) {
          setStatusMessage('Creating AI Hub API key...');
          const aiHubKey = await createAIHubKey();
          vars[v.key] = aiHubKey;
        }
      }

      setStatusMessage('Deploying OpenClaw...');
      const result = await deployOpenClaw(selectedServerId, vars);
      setProjectId(result.projectId);
      setStep('done');
    } catch (e: unknown) {
      handleError(`Deployment failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [variableValues, templateVars, selectedServerId, handleError]);

  const setVarValue = useCallback((key: string, value: string) => {
    setVariableValues(prev => ({ ...prev, [key]: value }));
  }, []);

  if (step === 'loading') {
    return (
      <div className="mx-auto w-full max-w-md">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-md">
      {/* Step: Idle — API Key input or logged-in state */}
      {step === 'idle' && !user && (
        <div className="space-y-4 text-left">
          <div>
            <label className="mb-1 block text-sm font-medium text-zinc-300">
              Zeabur API Key
            </label>
            <input
              type="password"
              placeholder="Paste your Zeabur API key"
              value={apiKey}
              onChange={e => {
                setApiKey(e.target.value);
                setError('');
              }}
              onKeyDown={e => e.key === 'Enter' && handleSubmitApiKey()}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder-zinc-600 focus:border-purple-500 focus:outline-none"
            />
            <p className="mt-1.5 text-xs text-zinc-500">
              Get your API key from{' '}
              <a
                href="https://zeabur.com/account/api-keys"
                target="_blank"
                rel="noopener noreferrer"
                className="text-purple-400 underline hover:text-purple-300"
              >
                Zeabur Dashboard → API Keys
              </a>
            </p>
            {error && (
              <p className="mt-1.5 text-xs text-red-400">{error}</p>
            )}
          </div>
          <button
            onClick={handleSubmitApiKey}
            disabled={!apiKey.trim() || validating}
            className="w-full cursor-pointer rounded-xl bg-purple-600 px-6 py-3 text-lg font-semibold transition-colors hover:bg-purple-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {validating ? 'Validating...' : 'Deploy to Zeabur'}
          </button>
        </div>
      )}

      {step === 'idle' && user && (
        <div className="space-y-4">
          <p className="text-sm text-zinc-500">
            Logged in as <span className="text-zinc-300">{user.name || user.email}</span>
            {' · '}
            <button onClick={handleLogout} className="cursor-pointer text-purple-400 underline hover:text-purple-300">
              Change key
            </button>
          </p>
          <button
            onClick={startDeploy}
            className="w-full cursor-pointer rounded-xl bg-purple-600 px-6 py-3 text-lg font-semibold transition-colors hover:bg-purple-500"
          >
            Deploy to Zeabur
          </button>
        </div>
      )}

      {/* Step: Checking billing / servers / buying */}
      {(step === 'checking-billing' || step === 'checking-servers' || step === 'buying-server') && (
        <div className="space-y-3">
          <Spinner />
          <p className="text-sm text-zinc-400">{statusMessage}</p>
        </div>
      )}

      {/* Step: Billing issue */}
      {step === 'billing-issue' && billingIssue && (
        <div className="space-y-4 text-left">
          <div className="rounded-lg border border-yellow-800 bg-yellow-950 p-4">
            <p className="font-medium text-yellow-400">Before you deploy</p>
            <ul className="mt-2 space-y-2 text-sm text-yellow-300/80">
              {billingIssue.noPaymentMethod && (
                <li>
                  You need a payment method to rent a dedicated server.{' '}
                  <a
                    href="https://zeabur.com/account/billing"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-yellow-300 underline hover:text-yellow-200"
                  >
                    Add payment method
                  </a>
                </li>
              )}
              {billingIssue.noAIHubBalance && (
                <li>
                  AI Hub balance is low ({formatMillicents(billingIssue.aiHubBalance)}).
                  OpenClaw needs AI Hub credits to function.{' '}
                  <a
                    href="https://zeabur.com/ai"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-yellow-300 underline hover:text-yellow-200"
                  >
                    Top up AI Hub balance
                  </a>
                </li>
              )}
            </ul>
          </div>
          <button
            onClick={() => setStep('checking-billing')}
            className="w-full cursor-pointer rounded-lg bg-purple-600 px-4 py-2 font-medium transition-colors hover:bg-purple-500"
          >
            Re-check
          </button>
          {!billingIssue.noPaymentMethod && (
            <button
              onClick={() => setStep('checking-servers')}
              className="w-full cursor-pointer rounded-lg border border-zinc-700 px-4 py-2 text-sm transition-colors hover:bg-zinc-800"
            >
              Continue anyway
            </button>
          )}
        </div>
      )}

      {/* Step: Selecting server */}
      {step === 'selecting-server' && (
        <div className="space-y-4 text-left">
          <label className="block text-sm font-medium text-zinc-300">
            Select a server
          </label>
          <select
            value={selectedServerId}
            onChange={e => setSelectedServerId(e.target.value)}
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white focus:border-purple-500 focus:outline-none"
          >
            {servers.map(s => (
              <option key={s._id} value={s._id}>
                {s.name} — {s.city}, {s.country} ({s.providerInfo?.name})
              </option>
            ))}
          </select>
          <button
            onClick={() => setStep('configuring')}
            className="w-full cursor-pointer rounded-lg bg-purple-600 px-4 py-2 font-medium transition-colors hover:bg-purple-500"
          >
            Continue
          </button>
        </div>
      )}

      {/* Step: Configuring variables */}
      {step === 'configuring' && (
        <div className="space-y-4 text-left">
          {templateVars.length === 0 && (
            <div className="flex justify-center py-2">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-600 border-t-purple-500" />
            </div>
          )}
          {templateVars
            .filter(v => v.type !== 'AI_HUB_KEY') // auto-generated, no input needed
            .map(v => (
            <div key={v.key}>
              <label className="mb-1 block text-sm font-medium text-zinc-300">
                {v.question}
                {v.type === 'DOMAIN' && <span className="text-zinc-600"> (optional)</span>}
              </label>
              <input
                type={v.type === 'PASSWORD' ? 'password' : 'text'}
                placeholder={v.desc}
                value={variableValues[v.key] ?? ''}
                onChange={e => setVarValue(v.key, e.target.value)}
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder-zinc-600 focus:border-purple-500 focus:outline-none"
              />
              {v.desc && (
                <p className="mt-1 text-xs text-zinc-600">{v.desc}</p>
              )}
            </div>
          ))}
          {templateVars.some(v => v.type === 'AI_HUB_KEY') && (
            <p className="text-xs text-zinc-500">
              AI Hub API key will be created automatically.
            </p>
          )}
          <button
            onClick={handleDeploy}
            disabled={templateVars.length === 0}
            className="w-full cursor-pointer rounded-lg bg-purple-600 px-4 py-2 font-medium transition-colors hover:bg-purple-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Deploy OpenClaw
          </button>
        </div>
      )}

      {/* Step: Deploying */}
      {step === 'deploying' && (
        <div className="space-y-3">
          <Spinner />
          <p className="text-sm text-zinc-400">{statusMessage}</p>
        </div>
      )}

      {/* Step: Done */}
      {step === 'done' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-green-800 bg-green-950 p-4">
            <p className="font-medium text-green-400">Deployment started!</p>
            <p className="mt-1 text-sm text-green-300/70">
              OpenClaw is being deployed. It may take a few minutes to fully start.
            </p>
          </div>
          <a
            href={`https://zeabur.com/projects/${projectId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="block w-full rounded-lg bg-purple-600 px-4 py-2 text-center font-medium transition-colors hover:bg-purple-500"
          >
            Open in Zeabur Dashboard
          </a>
          <button
            onClick={() => {
              clearState();
              setProjectId('');
              setSelectedServerId('');
              setVariableValues({});
              setTemplateVars([]);
              setStep('idle');
            }}
            className="w-full cursor-pointer rounded-lg border border-zinc-700 px-4 py-2 text-sm transition-colors hover:bg-zinc-800"
          >
            Deploy another
          </button>
        </div>
      )}

      {/* Step: Error */}
      {step === 'error' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-red-800 bg-red-950 p-4">
            <p className="font-medium text-red-400">Something went wrong</p>
            <p className="mt-1 text-sm text-red-300/70">{error}</p>
          </div>
          <button
            onClick={() => {
              setError('');
              setStep('idle');
            }}
            className="w-full cursor-pointer rounded-lg border border-zinc-700 px-4 py-2 text-sm transition-colors hover:bg-zinc-800"
          >
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

function Spinner() {
  return (
    <div className="flex justify-center">
      <div className="h-6 w-6 animate-spin rounded-full border-2 border-zinc-600 border-t-purple-500" />
    </div>
  );
}
