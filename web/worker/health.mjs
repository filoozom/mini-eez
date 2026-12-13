const r = await fetch('http://127.0.0.1:8081/healthz',{signal:AbortSignal.timeout(3000)})
if (!r.ok) process.exitCode = 1
