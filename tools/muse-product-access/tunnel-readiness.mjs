// Bounded startup readiness is not a session lifetime or an authentication bypass.
export async function waitForTunnelReady({ read, listener, alive, onSnapshot = () => {},
  now = () => performance.now(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  timeoutMs = 20000, pollMs = 1000 }) {
  if (!(timeoutMs > 0 && timeoutMs <= 20000 && pollMs > 0)) throw Error('TUNNEL_READINESS_INVALID');
  const deadline=now()+timeoutMs;
  let timer, cancelled=false;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('TUNNEL_READY_TIMEOUT')),timeoutMs);});
  try {
    const work = async () => {
      while (now() < deadline) {
        if (!alive()) throw Error('TUNNEL_PROCESS_EXITED');
        const listening=await listener();
        if(cancelled || now()>=deadline)throw Error('TUNNEL_READY_TIMEOUT');
        if (!listening) { onSnapshot(false,false); throw Error('GATEWAY_LISTENER_NOT_READY'); }
        const state=await read();
        if (cancelled || now() >= deadline) throw Error('TUNNEL_READY_TIMEOUT');
        if (!alive()) throw Error('TUNNEL_PROCESS_EXITED');
        onSnapshot(state.tunnelConnected===true,true,state);
        if (state.tunnelConnected===true) return state;
        await sleep(Math.min(pollMs,Math.max(0,deadline-now())));
      }
      throw Error('TUNNEL_READY_TIMEOUT');
    };
    return await Promise.race([work(),timeout]);
  } finally { cancelled=true; clearTimeout(timer); }
}
