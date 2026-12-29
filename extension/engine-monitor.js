// Persist only the check status, never the network response or an error trace.
export function engineMonitor(storage, query, now = Date.now) {
  let active;
  async function run(manual) {
    const {engineAutomatic,engineAttempt} = await storage.get(['engineAutomatic','engineAttempt']);
    const age = now()-engineAttempt;
    if (!manual && (engineAutomatic !== true || (age >= 0 && age < 86400000))) return;
    await storage.set({engineAttempt:now()});
    try {
      const {installed,latest,newer} = await query();
      const engineCheck = {installed,latest,newer,date:now()};
      await storage.set({engineCheck,engineFailed:null});
      return engineCheck;
    } catch (error) {
      await storage.set({engineFailed:now()});
      throw error;
    }
  }
  return function check(manual=false) {
    if (!active) active=run(manual).finally(()=>{active=undefined});
    return active;
  };
}
