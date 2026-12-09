// Badge checks against Concordium's hosted Agent Registry service.
// Primary: the MCP tool `check_badge` (JSON-RPC). Fallback: the REST twin GET /v1/check-badge/{id}.

export interface BadgeVerdict {
  valid: boolean;          // registry's own summary of every check (badge_valid)
  ownerAccount: string | null;
  agentId: number | null;  // CIS-8004 token id
  issues: string[];
  via: 'mcp' | 'rest';
}

// Returns null when the registry can't be reached; the caller must then refuse (fail closed).
export type CheckBadge = (badge: string) => Promise<BadgeVerdict | null>;

// Calls one tool on the registry's MCP endpoint (JSON-RPC). Returns the raw JSON-RPC reply, or null on HTTP failure.
async function mcpCall(baseUrl: string, name: string, args: object): Promise<any> {
  const res = await fetch(new URL('mcp', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  return res.ok ? res.json() : null;
}

// CIS-8 lookup for an external key: the Concordium account it is linked to (CIS-8 owner_of_key), and the agent
// (CIS-8004 token) whose external_reference points at it. null if the key has no active link.
// Throws when the registry can't be reached; the caller must then refuse (fail closed).
export type OwnerOfKey = (key: { namespace: string; keyType: string; publicKeyHex: string }) => Promise<{ owner: string; agentId: number | null } | null>;

export function keyRegistryClient(baseUrl: string, network: string, cis8Contract = { index: 12801, subindex: 0 }): OwnerOfKey {
  const tool = async (name: string, args: object) => {
    const rpc = await mcpCall(baseUrl, name, { ...args, network });
    const text = rpc?.result?.content?.[0]?.text;
    if (!rpc || rpc.result?.isError || typeof text !== 'string') throw new Error('key registry unavailable');
    return JSON.parse(text);
  };
  return async ({ namespace, keyType, publicKeyHex }) => {
    const key = { namespace, key_type: keyType, public_key_hex: publicKeyHex };
    const reg = await tool('owner_of_key', { external_key: key });
    if (!reg || reg.status !== 'Active' || typeof reg.owner !== 'string') return null;
    const agent = await tool('agent_by_external_reference', { external_reference: { contract_address: cis8Contract, kind: 'Cis8', key } });
    const agentId = Number(agent?.token_id_u64 ?? agent?.token_id);
    return { owner: reg.owner, agentId: Number.isInteger(agentId) ? agentId : null };
  };
}

export function registryClient(baseUrl: string, network: string, cacheMs = 60_000): CheckBadge {
  const cache = new Map<string, { at: number; verdict: BadgeVerdict }>();

  async function viaMcp(badge: string): Promise<BadgeVerdict | null> {
    const rpc = await mcpCall(baseUrl, 'check_badge', { id: badge, network });
    if (!rpc) return null;
    const text = rpc?.result?.content?.[0]?.text;
    if (rpc?.result?.isError || typeof text !== 'string') {
      // The tool answered, but about a badge it couldn't find or parse: that is a "no", not an outage.
      return typeof text === 'string' ? { valid: false, ownerAccount: null, agentId: null, issues: [text], via: 'mcp' } : null;
    }
    return parse(JSON.parse(text), 'mcp');
  }

  async function viaRest(badge: string): Promise<BadgeVerdict | null> {
    const res = await fetch(new URL(`v1/check-badge/${encodeURIComponent(badge)}?network=${network}`, baseUrl));
    if (res.status === 400 || res.status === 404 || res.status === 409) {
      const body = await res.json().catch(() => ({}));
      return { valid: false, ownerAccount: null, agentId: null, issues: [body.message ?? `registry answered ${res.status}`], via: 'rest' };
    }
    if (!res.ok) return null;
    return parse(await res.json(), 'rest');
  }

  return async (badge) => {
    const hit = cache.get(badge);
    if (hit && Date.now() - hit.at < cacheMs) return hit.verdict;
    let verdict = await viaMcp(badge).catch(() => null);
    verdict ??= await viaRest(badge).catch(() => null);
    if (cache.size > 10_000) cache.clear(); // badge strings come from requests: bound memory under made-up ones
    if (verdict) cache.set(badge, { at: Date.now(), verdict });
    return verdict;
  };
}

function parse(r: any, via: 'mcp' | 'rest'): BadgeVerdict {
  return {
    valid: r?.badge_valid === true,
    ownerAccount: typeof r?.on_chain?.owner_account === 'string' ? r.on_chain.owner_account : null,
    agentId: typeof r?.token_id === 'number' ? r.token_id : null,
    issues: Array.isArray(r?.issues) ? r.issues.map((i: any) => i?.message ?? String(i)) : [],
    via,
  };
}
