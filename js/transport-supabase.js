export function createSupabaseTransport(cfg) {
  let sb = null, offset = 0, code = null;
  let channel = null, pollTimer = null, pingTimer = null, lastKick = 0;

  async function call(body) {
    const { data, error } = await sb.functions.invoke('game', { body });
    if (error) {
      let msg = '연결에 문제가 있습니다.';
      try { msg = (await error.context.json()).error || msg; } catch {}
      throw new Error(msg);
    }
    if (data?.serverNow) offset = data.serverNow - Date.now();
    return data;
  }

  const t = {
    name: 'supabase',
    async init() {
      if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error('config.js에 Supabase 주소와 anon 키를 넣어 주세요.');
      const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2.120.1');
      sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true } });
      const { data } = await sb.auth.getSession();
      if (!data.session) {
        const r = await sb.auth.signInAnonymously();
        if (r.error) throw new Error('익명 로그인을 켜 주세요(Supabase > Authentication > Sign In / Providers > Anonymous).');
      }
    },
    async createRoom(nick, session) { return (await call({ op: 'create', nick, session })).code; },
    async action(c, action) { return (await call({ op: 'action', code: c, action })).view; },
    subscribe(c, onView, onGone) {
      t.unsubscribe();
      code = c;
      let member = false;
      const fetchView = async () => {
        const { data } = await sb.from('player_views').select('view').eq('room_code', code).maybeSingle();
        if (data?.view) { member = true; onView({ ...data.view, serverNow: Date.now() + offset }); return; }
        try { const r = await call({ op: 'view', code }); member = !!r.view?.member; onView(r.view); }
        catch { onGone(); t.unsubscribe(); }
      };
      channel = sb.channel('room-' + code)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'room_signals', filter: `code=eq.${code}` }, fetchView)
        .subscribe();
      fetchView();
      pollTimer = setInterval(fetchView, 8000);
      pingTimer = setInterval(() => { if (member) call({ op: 'action', code, action: { type: 'ping' } }).catch(() => {}); }, 15000);
      return () => t.unsubscribe();
    },
    unsubscribe() {
      if (channel) sb.removeChannel(channel);
      channel = null; clearInterval(pollTimer); clearInterval(pingTimer);
    },
    maybeTick(view, now) {
      const botDue = view.botNextAt && now > view.botNextAt + 300;
      const due = botDue || (view.turn?.deadline && now > view.turn.deadline + 400) || (view.turn?.wrapUntil && now > view.turn.wrapUntil + 400) || (view.phase === 'discussion' && view.discussionEnds && now > view.discussionEnds + 400);
      if (!due || !view.member || Date.now() - lastKick < (botDue ? 1200 : 2000)) return;
      lastKick = Date.now();
      call({ op: 'action', code: view.code, action: { type: 'ping' } }).catch(() => {});
    },
    async cardUrl(view, cardId) { return (await call({ op: 'cardUrl', code: view.code, card: cardId })).url; },
  };
  return t;
}
