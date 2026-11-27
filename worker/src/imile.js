// iMile: consulta a mesma rota que a pagina publica de rastreio (www.imile.com/track) usa.
// A pagina assina o pedido com a chave RSA publica e o salt abaixo, iguais para todo visitante.
// Cloudflare Workers nao tem RSA PKCS#1 v1.5 nem MD5 no WebCrypto, entao ambos sao feitos aqui em BigInt/JS puro.

export const IMILE_URL = "https://www.imile.com/saastms/mobileWeb/track/query";
const SALT = "imileTrackQuery2024";
const RSA_MODULUS_HEX =
  "ddd14f88a359c2df87a016cf006fedee4642da4de9057d9e0a5e4b7b2796f30a0db845796c0e6407d63d28a4ce42783ad844463cbc22f3809d201f2cdbae658d05226fffe23b78d5ad97ac26e78ee57bbeb3cd2cdd9ffcf6380995e4f55dac0dd46b9b8241973a84f56bbb6f5fcf9a22d906811fffe3c10ba8955550bfb21ac06d5f11633663845b1049350bb001ff7259c0889757a70fad068d98cf5abb1fc3c414a9a9bb2b97b8e5e6a570f11819e9cd78fc2e3e90aaeadc1d0f461863329d44dd1d64fd6e4ef885a4d7e987dd1cf58810f2480391131ca6356fe8a67e6e0e49678b0ae8b915e2fc0e8cf8a38acb611c1bd45e1bb77f284c82fa033bf8f983";
const RSA_EXPONENT = 65537n;
const RSA_BYTES = RSA_MODULUS_HEX.length / 2;

const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5Hex(text) {
  const input = new TextEncoder().encode(text);
  const padded = new Uint8Array(((input.length + 8) >> 6 << 6) + 64);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, (input.length * 8) >>> 0, true);
  view.setUint32(padded.length - 4, Math.floor((input.length * 8) / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let offset = 0; offset < padded.length; offset += 64) {
    const m = Array.from({ length: 16 }, (_, i) => view.getUint32(offset + i * 4, true));
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const sum = (a + f + MD5_K[i] + m[g]) >>> 0;
      const shift = MD5_S[(i >> 4) * 4 + (i % 4)];
      a = d; d = c; c = b;
      b = (b + ((sum << shift) | (sum >>> (32 - shift)))) >>> 0;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((word, i) => out.setUint32(i * 4, word, true));
  return [...new Uint8Array(out.buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  base %= modulus;
  while (exponent > 0n) {
    if (exponent & 1n) result = (result * base) % modulus;
    base = (base * base) % modulus;
    exponent >>= 1n;
  }
  return result;
}

// RSA PKCS#1 v1.5 (tipo 2) com a chave publica da pagina; retorna base64.
export function rsaEncryptBase64(text, random = (bytes) => crypto.getRandomValues(bytes)) {
  const message = new TextEncoder().encode(text);
  if (message.length > RSA_BYTES - 11) throw new Error("mensagem grande demais para RSA");
  const block = new Uint8Array(RSA_BYTES);
  block[1] = 2;
  const padding = random(new Uint8Array(RSA_BYTES - message.length - 3));
  for (let i = 0; i < padding.length; i++) block[2 + i] = padding[i] || 1 + (i % 254);
  block.set(message, RSA_BYTES - message.length);
  const value = BigInt("0x" + [...block].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
  const encrypted = modPow(value, RSA_EXPONENT, BigInt("0x" + RSA_MODULUS_HEX)).toString(16).padStart(RSA_BYTES * 2, "0");
  const bytes = encrypted.match(/../g).map((hex) => parseInt(hex, 16));
  return btoa(String.fromCharCode(...bytes));
}

let lastLookupAt = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A iMile recusa (HTTP 429) consultas com menos de ~1s de intervalo; as nossas esperam a vez.
export async function fetchImile(env, waybill) {
  const wait = lastLookupAt + 1100 - Date.now();
  if (wait > 0) await sleep(wait);
  const url = `${env.IMILE_URL || IMILE_URL}?waybillNo=${encodeURIComponent(waybill)}&code=${md5Hex(waybill + SALT)}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    lastLookupAt = Date.now();
    const response = await fetch(url, { headers: { lang: "en_US", sign: rsaEncryptBase64(waybill) } });
    const text = await response.text();
    if (response.status === 429 && attempt === 0) { await sleep(1500); continue; }
    if (!response.ok) throw new Error(`iMile HTTP ${response.status}: ${text.slice(0, 120)}`);
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(`iMile: resposta JSON invalida: ${text.slice(0, 120)}`); }
    if (data?.status !== "success") throw new Error(`iMile: ${String(data?.message || data?.resultCode || "falha").slice(0, 120)}`);
    return data;
  }
  throw new Error("iMile limitou as consultas (HTTP 429)");
}

const STATUS_PT = {
  "order creation": "Pedido criado",
  received: "Recebido",
  "pick up": "Coletado",
  "in transit": "Em trânsito",
  delivery: "Em entrega",
  delivered: "Entregue",
};

// Frases da iMile (em ingles) -> portugues. O que nao casar continua em ingles.
const DESC_PT = [
  [/^Order submitted, pending to receive\.?$/i, () => "Pedido registrado, aguardando recebimento."],
  [/^Your order has been received\.?$/i, () => "Seu pedido foi recebido."],
  [/^Your order has assigned pickup driver\.?$/i, () => "Motorista de coleta designado."],
  [/^Your order has been picked up\.?$/i, () => "Seu pedido foi coletado."],
  [/^Your order has arrived at (.+?)\.?$/i, (m) => `Seu pedido chegou em ${m[1]}.`],
  [/^Your order has been shipped from (.+?)\.?$/i, (m) => `Seu pedido foi enviado de ${m[1]}.`],
  [/^The driver has arrived at the warehouse\.?$/i, () => "O motorista chegou ao armazém."],
  [/^Your order has assigned delivery dr[a-z]*r\.?$/i, () => "Motorista de entrega designado."],
  [/^Our delivery associate is out for delivery\.?$/i, () => "Saiu para entrega."],
  [/^Your package was received by (.+?)\.(?:\s|$)/i, (m) => `Seu pacote foi recebido por ${m[1]}.`],
];

export function translateImileDesc(text) {
  const plain = String(text || "").replace(/[【】]/g, "").trim();
  for (const [pattern, build] of DESC_PT) {
    const match = plain.match(pattern);
    if (match) return build(match);
  }
  return plain;
}

export function translateImileStatus(text) {
  const status = String(text || "").trim();
  return STATUS_PT[status.toLowerCase()] || status;
}

// `key` guarda o texto original em ingles: e ele que identifica o evento no historico salvo
// (e quem detecta a entrega), para a traducao nao gerar avisos repetidos nem mudar o que ja foi salvo.
export function extractImileEvents(data) {
  const infos = data?.resultObject?.trackInfos;
  if (!Array.isArray(infos)) return [];
  return infos.filter((info) => info && typeof info === "object").map((info) => {
    const time = info.time || "";
    const status = String(info.trackStageTx || "").trim();
    const desc = String(info.content || "").replace(/^【[^】]*】/, "").trim();
    return {
      time,
      status: translateImileStatus(status),
      desc: translateImileDesc(desc),
      deliveryName: "",
      key: `${time}|${status}|${desc}`,
    };
  });
}

// "Undelivered" nao conta: so "delivered" como palavra inteira, no texto original.
export function isImileDelivered(event) {
  return /(^|[^a-z])delivered([^a-z]|$)/.test(String(event.key ?? `${event.status || ""} ${event.desc || ""}`).toLowerCase());
}
