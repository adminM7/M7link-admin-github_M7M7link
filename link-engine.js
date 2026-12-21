// =========================================================================
// M7 ULTRA LINK ENGINE v3: Full-Scale Large Payload + Ultra-Short Link
// =========================================================================
const M7_LINK_MAX_EMBED_CHARS = 2400; // Strictly keep URLs short; never dump MBs into hash
const M7_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
const M7_CHUNK_SIZE = 700000;
const M7_UPLOAD_CONCURRENCY = 4;

async function m7CompressStream(str, format) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const input = new TextEncoder().encode(str);
    const cs = new CompressionStream(format);
    const writer = cs.writable.getWriter();
    writer.write(input);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return 'z' + (format === 'gzip' ? 'g' : 'd') + bufferToBase64Url(new Uint8Array(buf));
  } catch (e) {
    return null;
  }
}

async function m7DecompressStream(encoded) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const kind = encoded.charAt(1);
    const format = kind === 'g' ? 'gzip' : 'deflate';
    const bytes = base64UrlToBuffer(encoded.slice(2));
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(ds.readable).arrayBuffer();
    return new TextDecoder().decode(buf);
  } catch (e) {
    return null;
  }
}

async function m7CompressPayloadSmart(str) {
  const gz = await m7CompressStream(str, 'gzip');
  if (gz && gz.length < str.length) return gz;
  const df = await m7CompressStream(str, 'deflate');
  if (df && df.length < str.length) return df;
  return await compressCompactPayload(str);
}

async function m7DecompressPayloadSmart(encoded) {
  if (!encoded) throw new Error('ไม่พบข้อมูลลิงก์');
  if (encoded.startsWith('zg') || encoded.startsWith('zd')) {
    const out = await m7DecompressStream(encoded);
    if (out !== null) return out;
  }
  return await decompressCompactPayload(encoded);
}

function m7SplitChunks(str, chunkSize) {
  const out = [];
  for (let i = 0; i < str.length; i += chunkSize) out.push(str.slice(i, i + chunkSize));
  return out;
}

async function m7UploadSingleChunkWithRetry(chunkStr, retries) {
  const maxRetries = retries || 3;
  const providers = [
    async () => {
      const res = await m7Fetch('https://dpaste.com/api/v2/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ content: chunkStr, expiry_days: '365' }).toString()
      }, 15000);
      if (!res.ok) throw new Error('dpaste');
      const m = (await res.text()).trim().match(/dpaste\.com\/([A-Za-z0-9]+)/);
      if (!m) throw new Error('no match');
      return '3' + m[1];
    },
    async () => {
      const res = await m7Fetch('https://bytebin.lucko.me/post', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: chunkStr
      }, 15000);
      if (!res.ok) throw new Error('bytebin');
      const data = await res.json();
      if (!data || !data.key) throw new Error('no key');
      return '2' + data.key;
    }
  ];
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    for (const fn of providers) {
      try { return await fn(); } catch (e) {}
    }
    await new Promise(r => setTimeout(r, 250 * (attempt + 1)));
  }
  return null;
}

async function m7MapPool(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function runner() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await workerFn(items[idx], idx);
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(concurrency, items.length); i++) workers.push(runner());
  await Promise.all(workers);
  return results;
}

async function m7FetchSingleChunk(cloudCode) {
  const clean = (cloudCode || '').trim();
  const provider = clean.charAt(0);
  const remoteId = clean.slice(1);
  if (provider === '2') {
    return (await (await m7Fetch('https://bytebin.lucko.me/' + encodeURIComponent(remoteId), {}, 15000)).text()).trim();
  }
  if (provider === '3') {
    return (await (await m7Fetch('https://dpaste.com/' + encodeURIComponent(remoteId) + '.txt', {}, 15000)).text()).trim();
  }
  if (provider === '4') {
    return (await (await m7Fetch('https://paste.rs/' + encodeURIComponent(remoteId), {}, 15000)).text()).trim();
  }
  throw new Error('ไม่รองรับรหัสชิ้นส่วน');
}

async function m7UploadLargePayloadChunked(payloadObj) {
  const rawJson = JSON.stringify(payloadObj);
  if (rawJson.length > M7_MAX_PAYLOAD_BYTES) return null;
  const compressed = await m7CompressPayloadSmart(rawJson);

  // Fast path: single short code
  if (compressed.length <= M7_CHUNK_SIZE) {
    const single = await m7UploadSingleChunkWithRetry(compressed, 3);
    if (single) return single;
  }

  // Full-scale parallel chunked upload for huge projects (MBs / tens of MBs)
  const parts = m7SplitChunks(compressed, M7_CHUNK_SIZE);
  if (parts.length > 96) return null;
  const partCodes = await m7MapPool(parts, M7_UPLOAD_CONCURRENCY, async (part) => {
    const code = await m7UploadSingleChunkWithRetry(part, 3);
    if (!code) throw new Error('chunk upload failed');
    return code;
  }).catch(() => null);
  if (!partCodes) return null;

  const manifest = JSON.stringify({ m7c: 3, total: partCodes.length, parts: partCodes });
  const manifestCode = await m7UploadSingleChunkWithRetry(manifest, 3);
  return manifestCode ? ('m' + manifestCode) : null;
}

async function m7FetchCloudPayloadSmart(cloudCode) {
  const clean = (cloudCode || '').trim();
  if (clean.startsWith('m')) {
    const manifestRaw = await m7FetchSingleChunk(clean.slice(1));
    const manifest = JSON.parse(manifestRaw);
    if (!manifest || !Array.isArray(manifest.parts)) throw new Error('manifest เสียหาย');
    const chunks = await m7MapPool(manifest.parts, M7_UPLOAD_CONCURRENCY, async (code) => {
      return await m7FetchSingleChunk(code);
    });
    const joined = chunks.join('');
    return JSON.parse(await m7DecompressPayloadSmart(joined));
  }
  const compressed = await m7FetchSingleChunk(clean);
  return JSON.parse(await m7DecompressPayloadSmart(compressed));
}

async function m7OptimizeImagesInFiles(filesMap, maxWidth, quality) {
  const limitW = maxWidth || 1280;
  const q = quality || 0.75;
  const out = {};
  for (const k of Object.keys(filesMap || {})) {
    const f = filesMap[k];
    if (!f || !f.isBinary || !f.dataUrl || !/^data:image\/(png|jpe?g|webp)/i.test(f.dataUrl)) {
      out[k] = f;
      continue;
    }
    if (f.dataUrl.length < 300000 || typeof document === 'undefined') {
      out[k] = f;
      continue;
    }
    try {
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = rej;
        im.src = f.dataUrl;
      });
      const scale = Math.min(1, limitW / (img.width || limitW));
      const w = Math.max(1, Math.round((img.width || limitW) * scale));
      const h = Math.max(1, Math.round((img.height || limitW) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const webp = canvas.toDataURL('image/webp', q);
      const chosen = (webp.length < f.dataUrl.length) ? webp : f.dataUrl;
      out[k] = Object.assign({}, f, { dataUrl: chosen, mime: chosen.startsWith('data:image/webp') ? 'image/webp' : f.mime });
    } catch (e) {
      out[k] = f;
    }
  }
  return out;
}
