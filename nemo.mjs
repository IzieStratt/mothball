// nemo (https://nemo.hackclub.com) channel manager api. optional: with no url/key everything here is a no-op.
//   NEMO_API_URL=https://nemo.hackclub.com  NEMO_API_KEY=nemo_live_...   (key from nemo.hackclub.com/settings/keys, channel manager scope)
// confirmed route (it's what publicize uses):  GET /api/v1/channels/{channel}/managers/{user}  ->  { is_manager: bool }
// assumed route, not confirmed until we have a key to try it with:  GET /api/v1/channels/{channel}/managers
//   we accept [ids], { managers: [ids or {user_id|slack_id|id}] }. anything else (or a 404) just means "dont know", never an error
export function nemo(url, key, fetchImpl = fetch) {
  if (!url || !key) return null;
  const base = url.replace(/\/+$/, '');
  const get = async (path) => {
    try {
      const r = await fetchImpl(base + path, { headers: { Authorization: `Bearer ${key}` } });
      return r.ok ? await r.json() : null;
    } catch { return null; }
  };
  return {
    // true / false, or null when nemo doesnt know (not opted in, down, bad key)
    isManager: async (channel, user) => {
      const b = await get(`/api/v1/channels/${encodeURIComponent(channel)}/managers/${encodeURIComponent(user)}`);
      return typeof b?.is_manager === 'boolean' ? b.is_manager : null;
    },
    // array of slack user ids, or null when we cant tell
    managers: async (channel) => {
      const b = await get(`/api/v1/channels/${encodeURIComponent(channel)}/managers`);
      const list = Array.isArray(b) ? b : Array.isArray(b?.managers) ? b.managers : null;
      if (!list) return null;
      return list.map((m) => (typeof m === 'string' ? m : m?.user_id || m?.slack_id || m?.id)).filter(Boolean);
    },
  };
}
