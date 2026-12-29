# MTA Stock Flow Scanner

PWA untuk memindai akumulasi, distribusi, dan timing saham Indonesia. Pilih lookback 5 atau 30 sesi, lalu klik **Scan**. Worker mengambil riwayat OHLCV 60 hari kalender dari Yahoo Finance untuk emiten dalam katalog MTA. Jika kalkulasi gagal, checkout tidak dibuat.

## Trial gratis

Saat `APP_TRIAL_MODE=true`, hasil scan langsung terbuka tanpa checkout. Jika riwayat terbaru tidak cukup, Worker menampilkan pesan bahwa data belum tersedia. Trial pasar memindai daftar kode IDX dalam beberapa batch. Daftar `idx-universe.json` berasal dari kolom kode emiten pada daftar yang dipakai MTAUP per 18 Desember 2026. Semua OHLCV berasal dari Yahoo Finance. Hasil menampilkan jumlah saham yang punya histori cukup pada sesi terbaru. Mode pembayaran satu request masih memakai katalog terbatas. Set `APP_TRIAL_MODE=false` untuk mengaktifkan kembali alur pembayaran.

## Alur pembayaran

Checkout Midtrans Snap mengenakan Rp1.900 per scan. Browser dialihkan ke halaman pembayaran Midtrans dan memeriksa status saat kembali. **Cek pembayaran** juga dapat digunakan untuk pembayaran yang belum langsung terkonfirmasi. Server mencocokkan ID pesanan dan nominal dengan status Midtrans sebelum mengirim hasil. Verifikasi saat ini memakai status order langsung dari API Midtrans dan tidak memakai `Signature_Secret_Key`. Sebelum checkout, browser menyimpan hasil terenkripsi. Worker memverifikasi nominal dan status pembayaran sebelum membuka hasil untuk ID pesanan yang sama. Hasil terbuka disimpan di browser untuk pencarian emiten dan ekspor PNG. Gunakan browser yang sama hingga pembayaran terverifikasi. Rotasi Server Key Midtrans membuat hasil terenkripsi yang masih menunggu pembayaran tidak dapat dibuka. Tutup atau kosongkan data situs untuk menghapus salinan browser.

## Pengembangan lokal

Gunakan Deno 2. Untuk lingkungan lokal dengan port 3000:

```sh
export DENO_SERVE_ADDRESS=tcp:127.0.0.1:3000
deno task start
deno test tests/checkout_test.ts
deno check main.ts worker.ts
```

Halaman MTA dapat dibuka tanpa login. Untuk mengaktifkan lagi mode akses privat, set `APP_PRIVATE_ACCESS=true` dan sediakan `APP_ACCESS_CODE` serta `APP_SESSION_SECRET` melalui konfigurasi rahasia server. Berikan `MIDTRANS_SERVER_KEY_MTA` melalui konfigurasi rahasia server. Pembayaran memakai Sandbox secara default.

## Cloudflare Worker

Hasil scan dan data checkout disimpan di browser pelanggan. Pasang `MIDTRANS_SERVER_KEY_MTA` melalui Worker secrets. Konfigurasi Worker menonaktifkan login dengan `APP_PRIVATE_ACCESS=false`. `APP_SESSION_SECRET` hanya diperlukan dalam mode privat. Konfigurasi Worker memilih Production melalui `MIDTRANS_PRODUCTION=true`. Gunakan Server Key Production. Jika layanan di depan Worker mengganti origin, pastikan URL publik diteruskan dengan benar untuk callback checkout dan validasi request.

Jika token deployment bernama `CLOUDFLARE_API_TOKEN2`, petakan ke `CLOUDFLARE_API_TOKEN` saat menjalankan Wrangler. Wrangler membaca ID akun dari `CLOUDFLARE_ACCOUNT_ID`.

Uji awal Production tanpa uang dapat dilakukan dengan `deno run --allow-env=MIDTRANS_SERVER_KEY_MTA --allow-net=api.midtrans.com scripts/check-midtrans-production.ts`. Uji ini hanya membaca status order acak yang belum pernah dibuat. Respons Midtrans `404` untuk order tersebut adalah hasil yang diharapkan. Metode pembayaran yang tersedia bergantung pada konfigurasi merchant dan batas minimal metode Midtrans. Gunakan paket Worker yang mampu menangani jumlah subrequest sumber data, untuk permintaan Yahoo per emiten. Periksa `/health` untuk melihat mode Midtrans dan apakah akses serta checkout telah dikonfigurasi.

## Data emiten dan grafik

`issuers.json` merupakan daftar lokal tanpa permintaan jaringan saat scan. Pembaruan dilakukan manual dari data nama dan fundamental yang terverifikasi. Format entri adalah `"TICKER": {"name":"Nama perusahaan", "band":"purple"}`. Skala MTAUP memakai `purple` (≥80), `green` (≥70), `yellow` (≥45), `orange` (≥30), dan `red` (<30). Hilangkan `band` jika fundamental sumber belum tersedia. Rilis awal memuat nama beberapa emiten. Ticker di luar daftar memakai nama dari provider bila tersedia.

Skrip menerima ekspor JSON dari endpoint `/fundamental` di MTAUP, atau array dengan satu objek per ticker dengan kolom `ticker`, `name`, `roe`, `roa`, `der`, `yoy`, `cfps`, `eps`, `per`, dan `pbv`. Jalankan `node scripts/update-issuers.mjs sumber-terverifikasi.json > issuers.next.json`, periksa hasilnya, lalu ganti `issuers.json`.

Market Signal menghitung seluruh sinyal dasar. Pareto menambahkan filter konfirmasi. Volume sesi sinyal minimal 1× rata-rata volume dalam lookback sebelum sesi itu, dan perubahan harga penutupan searah sinyal minimal sebesar nilai yang lebih besar antara 0,30% harga penutupan sebelumnya dan 0,35 ATR. Aturan konfirmasi ini juga berlaku saat backtest dan dihitung tanpa data dari sesi setelah sinyal. Untuk masuk Pareto, kandidat perlu setidaknya satu sampel backtest untuk arah sinyal yang sama dalam salah satu horizon T+1, T+3, T+5, atau T+7. Ringkasan di tiap tabel menunjukkan jumlah sinyal dasar, jumlah yang lolos konfirmasi, dan jumlah yang tampil dengan sampel backtest.

BUY diurutkan berdasarkan Timing, lalu Accum dan kategori fundamental. SELL diurutkan berdasarkan kategori fundamental, lalu Timing dan Distrib dalam kategori yang sama. Urutan kategori adalah ungu, hijau, kuning, oranye, merah, lalu tanpa penilaian. Kategori fundamental mengurutkan kandidat yang sudah lolos.

Grafik fase menunjukkan posisi dalam siklus. Backtest per emiten memakai engine walk-forward dengan data yang tersedia dalam snapshot. Grafik BUY dan SELL menampilkan perubahan harga sebelum biaya, dari penutupan sesi sinyal sampai penutupan T+X. Hit rate menunjukkan persentase sampel yang naik untuk BUY atau turun untuk SELL. Horizon tanpa sampel tampil kosong. Pada snapshot lama yang menyimpan return setelah biaya, grafik mengonversi rata-rata return ke perubahan harga dan membiarkan hit rate kosong.

Ref. Resistance pada BUY menunjukkan level untuk menilai breakout. Ref. Support pada SELL menunjukkan level untuk menilai pantulan atau breakdown. Detail emiten memuat kedua level.

### Kalibrasi peluang T+5

Target BUY adalah kenaikan minimal sebesar ATR sesi sinyal. Target SELL adalah penurunan dengan ambang yang sama. Keduanya diukur dari harga pembukaan T+1 ke harga penutupan T+5 sebelum biaya. Studi memakai sinyal yang memenuhi syarat Pareto dan kalender sesi IHSG dari Yahoo Finance. Sampel searah per emiten memakai jendela eksekusi tanpa tumpang tindih. Sampel berasal dari emiten dalam daftar IDX yang tersedia saat studi.

Studi membandingkan tingkat dasar per sisi dan lookback, kelompok Timing, fase, serta konfirmasi OHLCV berdasarkan persistensi harga-volume dan jarak ke level. Data dipisah menurut waktu untuk melatih, memilih, dan menguji metode. Hasil yang melintasi batas periode dibuang. Brier score mengukur selisih antara probabilitas dan hasil aktual, dengan nilai yang lebih kecil lebih baik. Angka hanya tampil bila kelompok yang sesuai atau tingkat dasarnya punya minimal 60 sampel latih, 30 sampel uji, cakupan emiten dan tanggal, serta selisih terhadap hasil uji maksimal 10 poin persentase. Mode scan membaca angka yang sudah diterbitkan di `early-calibration.json`.

Estimasi untuk BUY lookback 30 sesi ditarik setelah audit pada emiten yang disisihkan dari pemilihan aturan. Kelompok dengan estimasi 38,8% mencapai target pada 12 dari 79 sinyal atau 15,2% di uji tersebut. [Studi uji independen](https://github.com/maxtradeadv/MTA/actions/runs/52531254391)

Jalankan workflow **Calibrate MTA early signals offline** melalui GitHub Actions atau jalankan perintah berikut. Periksa laporan uji sebelum memasukkan hasil dari `early-calibration.next.json` ke `early-calibration.json`.

```sh
deno run --allow-net=query1.finance.yahoo.com,query2.finance.yahoo.com scripts/calibrate-early.ts > early-study.json
jq '.model' early-study.json > early-calibration.next.json
```

Ekspor PNG menggunakan html2canvas 1.4.1. Lisensi MIT disertakan di `HTML2CANVAS-LICENSE.md`.
