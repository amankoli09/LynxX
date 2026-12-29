/** Server-side Supabase REST helpers. Never expose the service-role key. */
function getSupabaseUrl() { return process.env.SUPABASE_URL || ''; }
function getSupabaseKey() { return process.env.SUPABASE_SERVICE_ROLE_KEY || ''; }
export function isConfigured() { return !!(getSupabaseUrl() && getSupabaseKey()); }
function headers(): Record<string, string> {
  const key = getSupabaseKey();
  return { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${key}` };
}
function endpoint(table: string, params = '') {
  return `${getSupabaseUrl()}/rest/v1/${table}${params}`;
}
export async function getCashtagAddress(handle: string): Promise<string | null> {
  if (!isConfigured()) return null;
  try {
    const res = await fetch(endpoint('cashtags', `?handle=eq.${encodeURIComponent(handle)}&select=stellar_address&limit=1`),
      { headers: headers(), cache: 'no-store' });
    if (!res.ok) return null;
    const rows = await res.json() as { stellar_address: string }[];
    return rows[0]?.stellar_address ?? null;
  } catch { return null; }
}
export async function getCashtagByAddress(address: string): Promise<{ handle: string; domain: string } | null> {
  if (!isConfigured()) return null;
  try {
    const res = await fetch(endpoint('cashtags', `?stellar_address=eq.${encodeURIComponent(address)}&select=handle,domain&limit=1`),
      { headers: headers(), cache: 'no-store' });
    if (!res.ok) return null;
    const rows = await res.json() as { handle: string; domain: string }[];
    return rows[0] ?? null;
  } catch { return null; }
}
export async function insertCashtag(handle: string, stellarAddress: string, domain: string): Promise<void> {
  if (!isConfigured()) throw new Error('Supabase is not configured.');
  const res = await fetch(endpoint('cashtags'), {
    method: 'POST', headers: { ...headers(), Prefer: 'return=minimal' },
    body: JSON.stringify({ handle, stellar_address: stellarAddress, domain }),
  });
  if (res.status === 409) throw new Error('That cashtag is already taken.');
  if (!res.ok) throw new Error('Failed to register cashtag.');
}
export async function registerCashtag(handle: string, stellarAddress: string): Promise<void> {
  const mod = await import('./cashtagClient');
  return mod.registerCashtag(handle, stellarAddress);
}
