const key = Deno.env.get('MIDTRANS_SERVER_KEY_MTA')?.trim();
if (!key) {
  console.error('MIDTRANS_SERVER_KEY_MTA belum tersedia.');
  Deno.exit(1);
}

const order = 'mta-check-' + crypto.randomUUID();
try {
  const response = await fetch(`https://api.midtrans.com/v2/${order}/status`, {
    headers: { Accept: 'application/json', Authorization: 'Basic ' + btoa(key + ':') },
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json().catch(() => null);
  if ((response.ok || response.status === 404) && String(result?.status_code) === '404') {
    console.log('Midtrans Production merespons. Order uji tidak ditemukan.');
  } else {
    console.error(`Uji status Midtrans belum lulus (HTTP ${response.status}).`);
    Deno.exitCode = 1;
  }
} catch {
  console.error('Uji status Midtrans gagal menghubungi endpoint Production.');
  Deno.exitCode = 1;
}
